import CryptoKit
import XCTest
@testable import OPL_Link

@MainActor
final class ModelFlowTests: XCTestCase {
    func testUnknownSendResultRefreshesWithoutClearingDraft() async throws {
        let material = DemoPairingMaterial.make()
        let keychain = InMemoryKeychainStore()
        let secretStore = PairSecretStore(keychain: keychain)
        let storage = ProtectedAppStorage(directory: FileManager.default.temporaryDirectory.appendingPathComponent("opl-link-model-\(UUID().uuidString)"))
        var transport: TestRemoteTransport?
        let environment = AppEnvironment(
            mode: .demo,
            startPaired: true,
            resetLocalState: true,
            broker: DemoPairingBroker(material: material),
            keychain: keychain,
            secretStore: secretStore,
            protectedStorage: storage,
            transportFactory: { _, _ in
                let value = TestRemoteTransport(desktopMaterial: material.desktop)
                transport = value
                return value
            },
            demoMaterial: material
        )
        let model = environment.makeModel()
        await model.start()
        XCTAssertEqual(model.pairingState, .pairedReady)
        model.selectedTaskID = "task-demo-1"
        model.saveDraft("保留这段草稿")
        transport?.nextSendError = .unknownResult

        await model.sendText()

        XCTAssertEqual(model.pairingState, .pairedReady)
        XCTAssertEqual(model.draft, "保留这段草稿")
        XCTAssertEqual(transport?.sendCount, 3, "初始同步、未知发送、刷新各是一条加密 command")
    }

    func testProjectionEventsUseCanonicalPayloadsAndStreamAssistantText() async throws {
        let material = DemoPairingMaterial.make()
        let keychain = InMemoryKeychainStore()
        let secretStore = PairSecretStore(keychain: keychain)
        let storage = ProtectedAppStorage(directory: FileManager.default.temporaryDirectory.appendingPathComponent("opl-link-projection-(UUID().uuidString)"))
        var transport: TestRemoteTransport?
        let environment = AppEnvironment(
            mode: .demo,
            startPaired: true,
            resetLocalState: true,
            broker: DemoPairingBroker(material: material),
            keychain: keychain,
            secretStore: secretStore,
            protectedStorage: storage,
            transportFactory: { _, _ in
                let value = TestRemoteTransport(desktopMaterial: material.desktop)
                transport = value
                return value
            },
            demoMaterial: material
        )
        let model = environment.makeModel()
        await model.start()
        model.selectedTaskID = "task-demo-1"

        let snapshot = TaskSummary(id: "task-snapshot", title: "快照任务", status: .queued, updatedAt: Date(timeIntervalSince1970: 1))
        try transport?.emit(RemoteEvent(eventType: .taskSnapshot, payload: .object(["task": try JSONValue.encoded(snapshot)])))
        XCTAssertEqual(model.tasks.first(where: { $0.id == snapshot.id })?.title, snapshot.title)
        XCTAssertEqual(model.tasks.first(where: { $0.id == snapshot.id })?.status, snapshot.status)

        try transport?.emit(RemoteEvent(eventType: .turnDelta, payload: .object([
            "thread_id": .string("task-demo-1"),
            "turn_id": .string("turn-1"),
            "delta": .string("前"),
        ])))
        try transport?.emit(RemoteEvent(eventType: .turnDelta, payload: .object([
            "thread_id": .string("task-demo-1"),
            "turn_id": .string("turn-1"),
            "delta": .string("后"),
        ])))
        XCTAssertEqual(model.messages["task-demo-1"]?.last?.text, "前后")
        XCTAssertEqual(model.tasks.first(where: { $0.id == "task-demo-1" })?.activeTurnID, "turn-1")

        let approval = ApprovalRequest(id: "approval-1", summary: "确认", impact: .low)
        try transport?.emit(RemoteEvent(eventType: .approvalRequested, payload: .object([
            "thread_id": .string("task-snapshot"),
            "approval": try JSONValue.encoded(approval),
        ])))
        XCTAssertEqual(model.approvals["task-snapshot"], approval)
        try transport?.emit(RemoteEvent(eventType: .approvalResolved, payload: .object([
            "thread_id": .string("task-snapshot"),
            "approval_id": .string(approval.id),
            "decision": .string("approve"),
        ])))
        XCTAssertNil(model.approvals["task-snapshot"])
    }

    func testPairingKeepsClaimedKeyAndRevokesWithActiveClaimToken() async throws {
        let desktopPrivateKey = Data(repeating: 0x31, count: 32)
        let desktopPublicKey = try Curve25519.KeyAgreement.PrivateKey(rawRepresentation: desktopPrivateKey).publicKey.rawRepresentation
        let broker = RecordingPairingBroker(
            pairID: "pair-live-shaped"
        )
        var materialFromActivation: PairKeyMaterial?
        let keychain = InMemoryKeychainStore()
        let secretStore = PairSecretStore(keychain: keychain)
        let storage = ProtectedAppStorage(directory: FileManager.default.temporaryDirectory.appendingPathComponent("opl-link-live-shaped-\(UUID().uuidString)"))
        let environment = AppEnvironment(
            mode: .demo,
            startPaired: false,
            resetLocalState: true,
            broker: broker,
            keychain: keychain,
            secretStore: secretStore,
            protectedStorage: storage,
            transportFactory: { material, _ in
                materialFromActivation = material
                let iosPublicKey = try! Curve25519.KeyAgreement.PrivateKey(rawRepresentation: material.privateKeyData).publicKey.rawRepresentation
                let desktopMaterial = PairKeyMaterial(
                    pairID: material.pairID,
                    deviceID: material.peerDeviceID,
                    peerDeviceID: material.deviceID,
                    privateKeyData: desktopPrivateKey,
                    peerPublicKeyData: iosPublicKey,
                    deviceCredential: Data(repeating: 0x24, count: 32)
                )
                return DeterministicRemoteTransport(desktop: FakeDesktop(material: desktopMaterial))
            },
            demoMaterial: nil
        )
        let model = environment.makeModel()
        let qr = PairingQRCode(
            brokerURL: URL(string: "https://broker.example")!,
            pairingID: "pair-live-shaped",
            claimSecret: "one-time-claim",
            desktopPublicKey: Base64URL.encode(desktopPublicKey),
            expiresAt: Date().addingTimeInterval(300)
        )
        model.invitationAccepted()
        await model.claim(rawCode: Base64URL.encode(try WireJSON.encoder().encode(qr)))
        XCTAssertEqual(model.pairingState, .awaitingDesktopConfirmation)
        XCTAssertEqual(broker.claimedIOSPublicKey?.count, 43)

        await model.completeDesktopConfirmation()
        XCTAssertEqual(model.pairingState, .pairedReady)
        XCTAssertEqual(materialFromActivation?.deviceID, broker.claimedDeviceID)
        XCTAssertEqual(materialFromActivation?.peerDeviceID, "desktop-test-device")
        XCTAssertEqual(materialFromActivation?.peerPublicKeyData, desktopPublicKey)
        XCTAssertEqual(try secretStore.load()?.activeCredentialString, "claim-token")

        await model.revokePairing()
        XCTAssertEqual(model.pairingState, .inviteRequired)
        XCTAssertEqual(broker.revokeAuthorizationToken, "claim-token")
        XCTAssertTrue(keychain.isEmpty)
    }
}

@MainActor
private final class TestRemoteTransport: RemoteTransport {
    private let desktop: FakeDesktop
    private(set) var state: TransportConnectionState = .disconnected
    var eventHandler: ((RemoteTransportEvent) -> Void)?
    var nextSendError: RemoteTransportError?
    private(set) var sendCount = 0

    init(desktopMaterial: PairKeyMaterial) {
        desktop = FakeDesktop(material: desktopMaterial)
    }

    func connect(using credential: TransportCredential) async throws {
        state = .connected
        eventHandler?(.connectionChanged(.connected))
    }

    func disconnect() async { state = .disconnected }

    func send(_ envelope: EncryptedEnvelope) async throws {
        sendCount += 1
        if let nextSendError {
            self.nextSendError = nil
            throw nextSendError
        }
        for response in try desktop.receive(envelope) {
            eventHandler?(.encryptedEvent(response))
        }
    }

    func emit(_ event: RemoteEvent) throws {
        eventHandler?(.encryptedEvent(try desktop.sealEvent(event)))
    }

    func refreshCredentials() async throws -> TransportCredential {
        TransportCredential(provider: "tencent_cloud_im", sdkAppID: 0, providerUserID: "ios-demo-user", peerProviderUserID: "desktop-demo-user", usersig: "demo-usersig", expiresAt: Date().addingTimeInterval(300))
    }
}

@MainActor
private final class RecordingPairingBroker: PairingBroker {
    let pairID: String
    var claimedIOSPublicKey: String?
    var claimedDeviceID: String?
    var revokeAuthorizationToken: String?

    init(pairID: String) {
        self.pairID = pairID
    }

    func createDesktopPairing(invitationCode: String, desktopDeviceID: String, desktopDeviceLabel: String, desktopPublicKey: String) async throws -> BrokerPairingResponse {
        BrokerPairingResponse(protocolVersion: EncryptedEnvelope.protocolVersion, pairingID: pairID, desktopPairToken: "desktop-token", claimSecret: "claim", manualCode: "claim", expiresAt: Date().addingTimeInterval(300), brokerURL: URL(string: "https://broker.example")!)
    }

    func claim(qr: PairingQRCode, iosDeviceID: String, iosDeviceLabel: String, iosPublicKey: String) async throws -> BrokerClaimResponse {
        claimedIOSPublicKey = iosPublicKey
        claimedDeviceID = iosDeviceID
        return BrokerClaimResponse(protocolVersion: EncryptedEnvelope.protocolVersion, pairingID: pairID, iosClaimToken: "claim-token", state: "awaiting_desktop_confirmation", authenticationString: "MANGO-ORBIT-EMBER-NOVA", expiresAt: Date().addingTimeInterval(300))
    }

    func readPairing(pairingID: String, authorizationToken: String) async throws -> BrokerPairingStatus {
        BrokerPairingStatus(
            protocolVersion: EncryptedEnvelope.protocolVersion,
            pairingID: pairID,
            state: "active",
            authenticationString: "MANGO-ORBIT-EMBER-NOVA",
            expiresAt: Date().addingTimeInterval(300),
            deviceActivation: DeviceActivation(
                deviceID: claimedDeviceID ?? "ios-test-device",
                deviceLabel: "测试 iPhone",
                peerDeviceID: "desktop-test-device",
                peerDeviceLabel: "测试桌面",
                providerUserID: "ios-user",
                peerProviderUserID: "desktop-user",
                peerPublicKey: Base64URL.encode(try! Curve25519.KeyAgreement.PrivateKey(rawRepresentation: Data(repeating: 0x31, count: 32)).publicKey.rawRepresentation),
                sdkAppID: 1,
                usersig: "short-lived-usersig",
                usersigExpiresAt: Date().addingTimeInterval(300)
            )
        )
    }

    func confirmDesktop(pairingID: String, desktopPairToken: String, authenticationString: String) async throws -> BrokerPairingStatus {
        try await readPairing(pairingID: pairingID, authorizationToken: desktopPairToken)
    }

    func credentials(pairingID: String, deviceID: String, activeCredential: String) async throws -> BrokerCredentialResponse {
        XCTAssertEqual(activeCredential, "claim-token")
        return BrokerCredentialResponse(protocolVersion: EncryptedEnvelope.protocolVersion, provider: "tencent_cloud_im", sdkAppID: 1, providerUserID: "ios-user", peerProviderUserID: "desktop-user", usersig: "short-lived-usersig", usersigExpiresAt: Date().addingTimeInterval(300))
    }

    func revoke(pairingID: String, authorizationToken: String) async throws -> BrokerRevokeResponse {
        revokeAuthorizationToken = authorizationToken
        return BrokerRevokeResponse(protocolVersion: EncryptedEnvelope.protocolVersion, pairingID: pairID, state: "revoking", revocationReceiptID: "receipt-1", revocationReceiptToken: "receipt-token")
    }

    func readRevocation(receiptID: String, receiptToken: String) async throws -> BrokerRevocationStatus {
        BrokerRevocationStatus(protocolVersion: EncryptedEnvelope.protocolVersion, pairingID: pairID, state: "revoked", desktopProviderIdentityAbsent: true, iosProviderIdentityAbsent: true, seatReleased: true)
    }
}
