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
                    brokerURL: URL(string: "https://demo.invalid")
                ),
                desktop: PairKeyMaterial(
                    pairID: pairID,
                    deviceID: "desktop-demo-device",
                    peerDeviceID: "ios-demo-device",
                    privateKeyData: desktopPrivate,
                    peerPublicKeyData: iosPublic,
                    deviceCredential: Data("demo-desktop-token".utf8),
                    brokerURL: URL(string: "https://demo.invalid")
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
}

@MainActor
final class FakeDesktop {
    private var codec: EnvelopeCodec
    private var deduplicator = RequestDeduplicator()
    private var cachedEvents: [String: [RemoteEvent]] = [:]
    private var tasks: [TaskSummary]
    private var messages: [String: [ConversationMessage]] = [:]
    private var pendingApprovals: [String: ApprovalRequest] = [:]
    private var revision: UInt64 = 1

    init(material: PairKeyMaterial) {
        do {
            codec = try EnvelopeCodec(material: material)
        } catch {
            preconditionFailure("Demo desktop transport requires valid material")
        }
        tasks = [
            TaskSummary(id: "task-demo-1", title: "整理本周研究笔记", status: .waitingForUser, needsUserAction: true),
            TaskSummary(id: "task-demo-2", title: "检查 OPL Link 配对边界", status: .running),
        ]
        messages["task-demo-1"] = [
            ConversationMessage(role: .assistant, text: "桌面已同步这项任务。请继续说明你希望如何处理。"),
        ]
        pendingApprovals["task-demo-1"] = ApprovalRequest(id: "approval-demo-1", summary: "允许继续生成只读任务摘要", impact: .low)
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
        case .taskList, .taskRefresh:
            return [taskListEvent(requestID: command.requestID)]
        case .taskRead:
            return [threadEvent(threadID: command.canonicalThreadID ?? "task-demo-1", requestID: command.requestID)]
        case .taskStart:
            let title = command.payload.objectValue?["text"]?.stringValue ?? "新任务"
            let task = TaskSummary(id: "task-\(UUID().uuidString.prefix(8))", title: title, status: .running, activeTurnID: "turn-\(UUID().uuidString.prefix(8))")
            tasks.insert(task, at: 0)
            messages[task.id] = [ConversationMessage(role: .assistant, text: "桌面已开始处理此任务。")]
            revision += 1
            return [taskListEvent(requestID: command.requestID), threadEvent(threadID: task.id, requestID: command.requestID)]
        case .taskSendText:
            let threadID = command.canonicalThreadID ?? "task-demo-1"
            let text = command.payload.objectValue?["text"]?.stringValue ?? ""
            messages[threadID, default: []].append(ConversationMessage(role: .user, text: text))
            messages[threadID, default: []].append(ConversationMessage(role: .assistant, text: "桌面已收到你的消息，正在继续任务。"))
            updateTask(threadID, status: .running, activeTurnID: "turn-\(UUID().uuidString.prefix(8))")
            revision += 1
            return [threadEvent(threadID: threadID, requestID: command.requestID), taskListEvent(requestID: command.requestID)]
        case .turnStop:
            let threadID = command.canonicalThreadID ?? "task-demo-1"
            let turnID = tasks.first(where: { $0.id == threadID })?.activeTurnID ?? "turn-\(threadID)"
            updateTask(threadID, status: .stopped, activeTurnID: nil)
            revision += 1
            return [
                RemoteEvent(requestID: command.requestID, eventType: .turnStopped, canonicalRevision: revision, payload: .object(["thread_id": .string(threadID), "turn_id": .string(turnID)])),
                taskListEvent(requestID: command.requestID),
            ]
        case .approvalRespond:
            let threadID = command.canonicalThreadID ?? "task-demo-1"
            pendingApprovals.removeValue(forKey: threadID)
            return [threadEvent(threadID: threadID, requestID: command.requestID)]
        case .pairRevoke:
            return [RemoteEvent(requestID: command.requestID, eventType: .pairRevoked, canonicalRevision: revision)]
        }
    }

    private func taskListEvent(requestID: String) -> RemoteEvent {
        RemoteEvent(
            requestID: requestID,
            eventType: .taskListSnapshot,
            canonicalRevision: revision,
            payload: .object(["tasks": (try? JSONValue.encoded(tasks)) ?? .array([]), "complete": .boolean(true)])
        )
    }

    private func threadEvent(threadID: String, requestID: String) -> RemoteEvent {
        let approval = pendingApprovals[threadID]
        return RemoteEvent(
            requestID: requestID,
            eventType: .threadSnapshot,
            canonicalRevision: revision,
            payload: .object([
                "thread_id": .string(threadID),
                "messages": (try? JSONValue.encoded(messages[threadID] ?? [])) ?? .array([]),
                "approval": (try? JSONValue.encoded(approval)) ?? .null,
            ])
        )
    }

    private func updateTask(_ taskID: String, status: TaskStatus, activeTurnID: String?) {
        guard let index = tasks.firstIndex(where: { $0.id == taskID }) else { return }
        tasks[index].status = status
        tasks[index].activeTurnID = activeTurnID
        tasks[index].updatedAt = Date()
        tasks[index].needsUserAction = status == .waitingForUser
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

    func createDesktopPairing(invitationCode: String, desktopDeviceID: String, desktopDeviceLabel: String, desktopPublicKey: String) async throws -> BrokerPairingResponse {
        BrokerPairingResponse(protocolVersion: EncryptedEnvelope.protocolVersion, pairingID: material.ios.pairID, desktopPairToken: "demo-desktop-token", claimSecret: "DEMO-PAIR", manualCode: "DEMO-PAIR", expiresAt: Date().addingTimeInterval(300), brokerURL: URL(string: "https://demo.invalid")!)
    }

    func claim(qr: PairingQRCode, iosDeviceID: String, iosDeviceLabel: String, iosPublicKey: String, idempotencyKey: String) async throws -> BrokerClaimResponse {
        claimed = true
        return BrokerClaimResponse(protocolVersion: EncryptedEnvelope.protocolVersion, pairingID: material.ios.pairID, iosClaimToken: "demo-claim-token", state: "awaiting_desktop_confirmation", authenticationString: "MANGO-ORBIT-EMBER-NOVA", expiresAt: Date().addingTimeInterval(300))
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
                providerUserID: "ios-demo-user",
                peerProviderUserID: "desktop-demo-user",
                peerPublicKey: Base64URL.encode(material.ios.peerPublicKeyData),
                sdkAppID: 0,
                usersig: "demo-usersig",
                usersigExpiresAt: Date().addingTimeInterval(3600)
            )
        )
    }

    func confirmDesktop(pairingID: String, desktopPairToken: String, authenticationString: String) async throws -> BrokerPairingStatus {
        try await readPairing(pairingID: pairingID, authorizationToken: desktopPairToken)
    }

    func credentials(pairingID: String, deviceID: String, activeCredential: String) async throws -> BrokerCredentialResponse {
        BrokerCredentialResponse(protocolVersion: EncryptedEnvelope.protocolVersion, provider: "tencent_cloud_im", sdkAppID: 0, providerUserID: "ios-demo-user", peerProviderUserID: "desktop-demo-user", usersig: "demo-usersig", usersigExpiresAt: Date().addingTimeInterval(3600))
    }

    func revoke(pairingID: String, authorizationToken: String) async throws -> BrokerRevokeResponse {
        revoked = true
        return BrokerRevokeResponse(protocolVersion: EncryptedEnvelope.protocolVersion, pairingID: material.ios.pairID, state: "revoking", revocationReceiptID: "demo-receipt", revocationReceiptToken: "demo-receipt-token")
    }

    func readRevocation(receiptID: String, receiptToken: String) async throws -> BrokerRevocationStatus {
        BrokerRevocationStatus(protocolVersion: EncryptedEnvelope.protocolVersion, pairingID: material.ios.pairID, state: "revoked", desktopProviderIdentityAbsent: true, iosProviderIdentityAbsent: true, seatReleased: true)
    }
}
