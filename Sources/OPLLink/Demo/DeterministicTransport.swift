import CryptoKit
import Foundation

struct DemoPairingMaterial {
    let ios: PairKeyMaterial
    let desktop: PairKeyMaterial

    static func make(pairID: String = "demo-pair") -> DemoPairingMaterial {
        let iosPrivate = Data(repeating: 0x17, count: 32)
        let desktopPrivate = Data(repeating: 0x26, count: 32)
        do {
            let iosPublic = try Curve25519.KeyAgreement.PrivateKey(rawRepresentation: iosPrivate).publicKey.rawRepresentation
            let desktopPublic = try Curve25519.KeyAgreement.PrivateKey(rawRepresentation: desktopPrivate).publicKey.rawRepresentation
            return DemoPairingMaterial(
                ios: PairKeyMaterial(
                    pairID: pairID,
                    deviceID: "ios-demo-device",
                    peerDeviceID: "desktop-demo-device",
                    privateKeyData: iosPrivate,
                    peerPublicKeyData: desktopPublic,
                    deviceCredential: Data("demo-claim-token".utf8),
                    serviceOrigin: URL(string: "https://demo.invalid"),
                    contentMetadata: CohortMetadata(lock: .demo)
                ),
                desktop: PairKeyMaterial(
                    pairID: pairID,
                    deviceID: "desktop-demo-device",
                    peerDeviceID: "ios-demo-device",
                    privateKeyData: desktopPrivate,
                    peerPublicKeyData: iosPublic,
                    deviceCredential: Data("demo-desktop-token".utf8),
                    serviceOrigin: URL(string: "https://demo.invalid"),
                    contentMetadata: CohortMetadata(lock: .demo)
                )
            )
        } catch {
            preconditionFailure("Demo key material must be valid")
        }
    }
}

@MainActor
final class DeterministicRemoteTransport: RemoteTransport {
    private let desktop: FakeDesktop
    private var credential: TransportCredential?
    private(set) var state: TransportConnectionState = .disconnected
    var eventHandler: ((RemoteTransportEvent) -> Void)?
    var nextSendError: RemoteTransportError?

    init(desktop: FakeDesktop) {
        self.desktop = desktop
    }

    func connect(using credential: TransportCredential) async throws {
        state = .connecting
        eventHandler?(.connectionChanged(.connecting))
        self.credential = credential
        state = .connected
        eventHandler?(.connectionChanged(.connected))
    }

    func disconnect() async {
        credential = nil
        state = .disconnected
        eventHandler?(.connectionChanged(.disconnected))
    }

    func send(_ envelope: EncryptedEnvelope) async throws {
        guard state == .connected else { throw RemoteTransportError.disconnected }
        if let nextSendError {
            self.nextSendError = nil
            throw nextSendError
        }
        let responses = try desktop.receive(envelope)
        responses.forEach { eventHandler?(.encryptedEvent($0)) }
    }

    func refreshCredentials() async throws -> TransportCredential {
        guard let credential else { throw RemoteTransportError.credentialsExpired }
        return credential
    }

    func setPushToken(_ token: Data) async {}

    func setPushRegistrationFailure(_ message: String) async {}

    func activatePush() async {}

    func deactivatePush() async {}
}

@MainActor
final class FakeDesktop {
    private var codec: EnvelopeCodec
    private var deduplicator = RequestDeduplicator()
    private var cachedEvents: [String: [RemoteEvent]] = [:]
    private var conversations: [ConversationSummary]
    private var messages: [String: [ConversationMessage]] = [:]
    private var pendingApprovals: [String: ApprovalRequest] = [:]
    private var revision: UInt64 = 1

    init(material: PairKeyMaterial) {
        do {
            codec = try EnvelopeCodec(material: material)
        } catch {
            preconditionFailure("Demo desktop transport requires valid material")
        }
        conversations = [
            ConversationSummary(id: "thread-demo-1", title: "整理本周研究笔记", status: .waitingForUser, needsUserAction: true),
            ConversationSummary(id: "thread-demo-2", title: "检查 OPL Link 配对边界", status: .running),
        ]
        messages["thread-demo-1"] = [
            ConversationMessage(role: .assistant, text: "桌面已同步这段对话。请继续说明你希望如何处理。"),
        ]
        pendingApprovals["thread-demo-1"] = ApprovalRequest(id: "approval-demo-1", summary: "允许继续生成只读摘要", impact: .low)
    }

    func receive(_ envelope: EncryptedEnvelope) throws -> [EncryptedEnvelope] {
        let command = try codec.openCommand(envelope, direction: .iosToDesktop)
        guard command.kind == "command" else { throw RemoteTransportError.invalidMessage }
        let events: [RemoteEvent]
        if !deduplicator.accept(command.requestID), let cached = cachedEvents[command.requestID] {
            events = cached
        } else {
            events = try dispatch(command)
            cachedEvents[command.requestID] = events
        }
        return try events.map { try codec.sealEvent($0, direction: .desktopToIOS) }
    }

    func sealEvent(_ event: RemoteEvent) throws -> EncryptedEnvelope {
        try codec.sealEvent(event, direction: .desktopToIOS)
    }

    private func dispatch(_ command: RemoteCommand) throws -> [RemoteEvent] {
        switch command.actionID {
        case .conversationList, .conversationRefresh:
            return [try conversationDirectoryEvent(requestID: command.requestID)]
        case .conversationOpen:
            return [conversationEvent(threadID: command.canonicalThreadID ?? "thread-demo-1", requestID: command.requestID)]
        case .conversationStart:
            let title = command.payload.objectValue?["text"]?.stringValue ?? "新对话"
            let conversation = ConversationSummary(id: "thread-\(UUID().uuidString.prefix(8))", title: title, status: .running, activeTurnID: "turn-\(UUID().uuidString.prefix(8))")
            conversations.insert(conversation, at: 0)
            messages[conversation.id] = [ConversationMessage(role: .assistant, text: "桌面已开始处理这段对话。")]
            revision += 1
            return [try conversationDirectoryEvent(requestID: command.requestID), conversationEvent(threadID: conversation.id, requestID: command.requestID)]
        case .conversationSendText:
            let threadID = command.canonicalThreadID ?? "thread-demo-1"
            let text = command.payload.objectValue?["text"]?.stringValue ?? ""
            messages[threadID, default: []].append(ConversationMessage(role: .user, text: text))
            messages[threadID, default: []].append(ConversationMessage(role: .assistant, text: "桌面已收到你的消息，正在继续处理。"))
            updateConversation(threadID, status: .running, activeTurnID: "turn-\(UUID().uuidString.prefix(8))")
            revision += 1
            return [conversationEvent(threadID: threadID, requestID: command.requestID), try conversationDirectoryEvent(requestID: command.requestID)]
        case .conversationTurnStop:
            let threadID = command.canonicalThreadID ?? "thread-demo-1"
            let turnID = conversations.first(where: { $0.id == threadID })?.activeTurnID ?? "turn-\(threadID)"
            updateConversation(threadID, status: .stopped, activeTurnID: nil)
            revision += 1
            return [
                RemoteEvent(requestID: command.requestID, eventType: .conversationTurnStopped, canonicalRevision: revision, payload: .object(["thread_id": .string(threadID), "turn_id": .string(turnID)])),
                try conversationDirectoryEvent(requestID: command.requestID),
            ]
        case .conversationApprovalRespond:
            let threadID = command.canonicalThreadID ?? "thread-demo-1"
            pendingApprovals.removeValue(forKey: threadID)
            return [conversationEvent(threadID: threadID, requestID: command.requestID)]
        case .pairRevoke:
            return [RemoteEvent(requestID: command.requestID, eventType: .pairRevoked, canonicalRevision: revision)]
        }
    }

    private func conversationDirectoryEvent(requestID: String) throws -> RemoteEvent {
        try RemoteEvent.makeConversationDirectorySnapshot(
            requestID: requestID,
            canonicalRevision: revision,
            conversations: conversations
        )
    }

    private func conversationEvent(threadID: String, requestID: String) -> RemoteEvent {
        let approval = pendingApprovals[threadID]
        return RemoteEvent(
            requestID: requestID,
            eventType: .conversationSnapshot,
            canonicalRevision: revision,
            payload: .object([
                "thread_id": .string(threadID),
                "messages": (try? JSONValue.encoded(messages[threadID] ?? [])) ?? .array([]),
                "approval": (try? JSONValue.encoded(approval)) ?? .null,
            ])
        )
    }

    private func updateConversation(_ conversationID: String, status: ConversationStatus, activeTurnID: String?) {
        guard let index = conversations.firstIndex(where: { $0.id == conversationID }) else { return }
        conversations[index].status = status
        conversations[index].activeTurnID = activeTurnID
        conversations[index].updatedAt = Date()
        conversations[index].needsUserAction = status == .waitingForUser
    }
}

private extension JSONValue {
    var objectValue: [String: JSONValue]? {
        guard case .object(let values) = self else { return nil }
        return values
    }
}

@MainActor
final class DemoPairingBroker: PairingBroker {
    private let material: DemoPairingMaterial
    private var claimed = false
    private var revoked = false

    init(material: DemoPairingMaterial) {
        self.material = material
    }

    func readMetadata(serviceURL: URL) async throws -> CohortMetadata {
        guard ReleaseContentLock.canonicalOrigin(serviceURL) == "https://demo.invalid" else {
            throw BrokerClientError.metadataMismatch
        }
        return CohortMetadata(lock: .demo)
    }

    func createDesktopPairing(invitationCode: String, desktopDeviceID: String, desktopDeviceLabel: String, desktopPublicKey: String) async throws -> BrokerPairingResponse {
        BrokerPairingResponse(protocolVersion: EncryptedEnvelope.protocolVersion, pairingID: material.ios.pairID, desktopPairToken: "demo-desktop-token", claimSecret: "DEMO-PAIR", manualCode: "DEMO-PAIR", expiresAt: Date().addingTimeInterval(300), serviceURL: URL(string: "https://demo.invalid")!, metadata: CohortMetadata(lock: .demo))
    }

    func resolveManualCode(_ manualCode: String) async throws -> PairingQRCode {
        let compact = manualCode.uppercased().filter { !$0.isWhitespace && $0 != "-" }
        guard compact == "DEMOPAIR" else {
            throw BrokerClientError.invalidQRPayload
        }
        return PairingQRCode(
            serviceURL: URL(string: "https://demo.invalid")!,
            pairingID: material.ios.pairID,
            claimSecret: "DEMO-PAIR",
            desktopPublicKey: Base64URL.encode(material.ios.peerPublicKeyData),
            expiresAt: Date().addingTimeInterval(300),
            metadata: CohortMetadata(lock: .demo)
        )
    }

    func claim(qr: PairingQRCode, iosDeviceID: String, iosDeviceLabel: String, iosPublicKey: String, idempotencyKey: String) async throws -> BrokerClaimResponse {
        claimed = true
        return BrokerClaimResponse(protocolVersion: EncryptedEnvelope.protocolVersion, pairingID: material.ios.pairID, iosClaimToken: "demo-claim-token", state: "awaiting_desktop_confirmation", authenticationString: "MANGO-ORBIT-EMBER-NOVA", expiresAt: Date().addingTimeInterval(300), metadata: CohortMetadata(lock: .demo))
    }

    func readPairing(pairingID: String, authorizationToken: String) async throws -> BrokerPairingStatus {
        BrokerPairingStatus(
            protocolVersion: EncryptedEnvelope.protocolVersion,
            pairingID: material.ios.pairID,
            state: revoked ? "revoked" : (claimed ? "active" : "awaiting_desktop_confirmation"),
            authenticationString: "MANGO-ORBIT-EMBER-NOVA",
            expiresAt: Date().addingTimeInterval(300),
            deviceActivation: DeviceActivation(
                deviceID: material.ios.deviceID,
                deviceLabel: "我的 iPhone",
                peerDeviceID: material.ios.peerDeviceID,
                peerDeviceLabel: "我的桌面",
                peerPublicKey: Base64URL.encode(material.ios.peerPublicKeyData)
            ),
            metadata: CohortMetadata(lock: .demo)
        )
    }

    func confirmDesktop(pairingID: String, desktopPairToken: String, authenticationString: String) async throws -> BrokerPairingStatus {
        try await readPairing(pairingID: pairingID, authorizationToken: desktopPairToken)
    }

    func credentials(pairingID: String, deviceID: String, activeCredential: String) async throws -> BrokerCredentialResponse {
        BrokerCredentialResponse(protocolVersion: EncryptedEnvelope.protocolVersion, transportProvider: "ably", transportCredential: "demo-opaque-credential", keyEpoch: 1, credentialExpiresAt: Date().addingTimeInterval(3600), pushRecipientID: "demo-push-recipient", metadata: CohortMetadata(lock: .demo))
    }

    func renameDevice(pairingID: String, deviceID: String, deviceLabel: String, authorizationToken: String, idempotencyKey: String) async throws -> BrokerDeviceRenameResponse {
        BrokerDeviceRenameResponse(protocolVersion: EncryptedEnvelope.protocolVersion, pairingID: pairingID, deviceID: deviceID, deviceLabel: deviceLabel, metadata: CohortMetadata(lock: .demo)
        )
    }

    func registerPushRecipient(pairingID: String, deviceID: String, pushRecipientID: String, authorizationToken: String, idempotencyKey: String) async throws -> BrokerPushRecipientResponse {
        BrokerPushRecipientResponse(protocolVersion: EncryptedEnvelope.protocolVersion, pairingID: pairingID, deviceID: deviceID, pushRecipientID: pushRecipientID, state: "active", metadata: CohortMetadata(lock: .demo))
    }

    func deletePushRecipient(pairingID: String, deviceID: String, authorizationToken: String, idempotencyKey: String) async throws {}

    func revoke(pairingID: String, authorizationToken: String, idempotencyKey: String) async throws -> BrokerRevokeResponse {
        revoked = true
        _ = idempotencyKey
        return BrokerRevokeResponse(protocolVersion: EncryptedEnvelope.protocolVersion, pairingID: material.ios.pairID, state: "revoking", revocationReceiptID: "demo-receipt", revocationReceiptToken: "demo-receipt-token")
    }

    func readRevocation(receiptID: String, receiptToken: String) async throws -> BrokerRevocationStatus {
        BrokerRevocationStatus(protocolVersion: EncryptedEnvelope.protocolVersion, pairingID: material.ios.pairID, state: "revoked", deviceAuthorizationRevoked: true, tokenRenewalDenied: true, desktopConnectorDetached: true, pairAdmissionReleased: true)
    }
}
