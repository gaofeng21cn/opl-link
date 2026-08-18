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
        model.selectedConversationID = "thread-demo-1"
        model.saveDraft("保留这段草稿")
        transport?.nextSendError = .unknownResult

        await model.sendText(conversationID: "thread-demo-1")

        XCTAssertEqual(model.pairingState, .pairedReady)
        XCTAssertEqual(model.draft, "保留这段草稿")
        XCTAssertEqual(transport?.sendCount, 3, "初始同步、未知发送、刷新各是一条加密 command")
    }

    func testGenericPushSignalRefreshesCanonicalProjection() async throws {
        let material = DemoPairingMaterial.make(pairID: "pair-push-signal")
        let coordinator = PushSignalCoordinator()
        let keychain = InMemoryKeychainStore()
        let secretStore = PairSecretStore(keychain: keychain)
        let storage = ProtectedAppStorage(directory: FileManager.default.temporaryDirectory.appendingPathComponent("opl-link-push-signal-\(UUID().uuidString)"))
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
            demoMaterial: material,
            pushCoordinator: coordinator
        )
        let model = environment.makeModel()
        await model.start()
        let initialSendCount = try XCTUnwrap(transport?.sendCount)

        coordinator.receiveGenericSignal()
        for _ in 0..<4 { await Task.yield() }

        XCTAssertEqual(transport?.sendCount, initialSendCount + 1)
        XCTAssertEqual(model.pairingState, .pairedReady)
    }

    func testBackgroundSnapshotCannotRetargetExplicitConversationCommand() async throws {
        let material = DemoPairingMaterial.make()
        let keychain = InMemoryKeychainStore()
        let storage = ProtectedAppStorage(directory: FileManager.default.temporaryDirectory.appendingPathComponent("opl-link-routing-\(UUID().uuidString)"))
        var transport: TestRemoteTransport?
        let environment = AppEnvironment(
            mode: .demo,
            startPaired: true,
            resetLocalState: true,
            broker: DemoPairingBroker(material: material),
            keychain: keychain,
            secretStore: PairSecretStore(keychain: keychain),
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
        model.selectedConversationID = "thread-demo-1"

        try transport?.emit(RemoteEvent(eventType: .conversationSnapshot, payload: .object([
            "thread_id": .string("thread-demo-2"),
            "messages": .array([]),
            "approval": .null,
        ])))
        XCTAssertEqual(model.selectedConversationID, "thread-demo-1")

        model.saveDraft("只发送到第一段对话")
        await model.sendText(conversationID: "thread-demo-1")

        XCTAssertTrue(model.messages["thread-demo-1"]?.contains(where: { $0.role == .user && $0.text == "只发送到第一段对话" }) == true)
        XCTAssertFalse(model.messages["thread-demo-2"]?.contains(where: { $0.role == .user && $0.text == "只发送到第一段对话" }) == true)
    }

    func testProjectionEventsUseCanonicalPayloadsAndStreamAssistantText() async throws {
        let material = DemoPairingMaterial.make()
        let keychain = InMemoryKeychainStore()
        let secretStore = PairSecretStore(keychain: keychain)
        let storage = ProtectedAppStorage(directory: FileManager.default.temporaryDirectory.appendingPathComponent("opl-link-projection-\(UUID().uuidString)"))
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
        model.selectedConversationID = "thread-demo-1"

        let snapshot = ConversationSummary(id: "thread-snapshot", title: "快照对话", status: .queued, updatedAt: Date(timeIntervalSince1970: 1))
        try transport?.emit(try RemoteEvent.makeConversationSummarySnapshot(conversation: snapshot))
        XCTAssertEqual(model.conversations.first(where: { $0.id == snapshot.id })?.title, snapshot.title)
        XCTAssertEqual(model.conversations.first(where: { $0.id == snapshot.id })?.status, snapshot.status)

        let activeSnapshot = ConversationSummary(id: "thread-demo-1", title: "流式对话", status: .running, activeTurnID: "turn-1")
        let historicalAssistant = ConversationMessage(id: "history-1", role: .assistant, text: "历史回答")
        try transport?.emit(try RemoteEvent.makeConversationSummarySnapshot(conversation: activeSnapshot))
        try transport?.emit(RemoteEvent(eventType: .conversationSnapshot, payload: .object([
            "thread_id": .string("thread-demo-1"),
            "messages": try JSONValue.encoded([historicalAssistant]),
            "approval": .null,
        ])))

        try transport?.emit(RemoteEvent(eventType: .conversationTurnDelta, payload: .object([
            "thread_id": .string("thread-demo-1"),
            "turn_id": .string("turn-1"),
            "delta": .string("前"),
        ])))
        try transport?.emit(RemoteEvent(eventType: .conversationSnapshot, payload: .object([
            "thread_id": .string("thread-demo-1"),
            "messages": try JSONValue.encoded([historicalAssistant]),
            "approval": .null,
        ])))
        try transport?.emit(RemoteEvent(eventType: .conversationTurnDelta, payload: .object([
            "thread_id": .string("thread-demo-1"),
            "turn_id": .string("turn-1"),
            "delta": .string("后"),
        ])))
        XCTAssertEqual(model.messages["thread-demo-1"]?.last?.text, "前后")
        XCTAssertEqual(model.messages["thread-demo-1"]?.filter { $0.role == .assistant }.map(\.text), ["历史回答", "前后"])
        XCTAssertEqual(model.conversations.first(where: { $0.id == "thread-demo-1" })?.activeTurnID, "turn-1")

        try transport?.emit(try RemoteEvent.makeConversationSummarySnapshot(
            conversation: ConversationSummary(id: "thread-demo-1", title: "流式对话", status: .running, activeTurnID: "turn-2")
        ))
        try transport?.emit(RemoteEvent(eventType: .conversationTurnStopped, payload: .object([
            "thread_id": .string("thread-demo-1"),
            "turn_id": .string("turn-1"),
        ])))
        XCTAssertEqual(model.conversations.first(where: { $0.id == "thread-demo-1" })?.activeTurnID, "turn-2")
        XCTAssertEqual(model.conversations.first(where: { $0.id == "thread-demo-1" })?.status, .running)
        let messagesBeforeOldDelta = model.messages["thread-demo-1"]
        try transport?.emit(RemoteEvent(eventType: .conversationTurnDelta, payload: .object([
            "thread_id": .string("thread-demo-1"),
            "turn_id": .string("turn-1"),
            "delta": .string("过期"),
        ])))
        XCTAssertEqual(model.messages["thread-demo-1"], messagesBeforeOldDelta)
        XCTAssertEqual(model.conversations.first(where: { $0.id == "thread-demo-1" })?.activeTurnID, "turn-2")

        try transport?.emit(try RemoteEvent.makeConversationSummarySnapshot(
            conversation: ConversationSummary(id: "thread-demo-1", title: "流式对话", status: .running)
        ))
        try transport?.emit(RemoteEvent(eventType: .conversationTurnCompleted, payload: .object([
            "thread_id": .string("thread-demo-1"),
            "turn_id": .string("turn-1"),
        ])))
        XCTAssertEqual(model.conversations.first(where: { $0.id == "thread-demo-1" })?.status, .running)
        XCTAssertNil(model.conversations.first(where: { $0.id == "thread-demo-1" })?.activeTurnID)

        let approval = ApprovalRequest(id: "approval-1", summary: "确认", impact: .low)
        try transport?.emit(RemoteEvent(eventType: .conversationApprovalRequested, payload: .object([
            "thread_id": .string("thread-snapshot"),
            "approval": try JSONValue.encoded(approval),
        ])))
        XCTAssertEqual(model.approvals["thread-snapshot"], approval)
        try transport?.emit(RemoteEvent(eventType: .conversationApprovalResolved, payload: .object([
            "thread_id": .string("thread-snapshot"),
            "approval_id": .string(approval.id),
            "decision": .string("approve"),
        ])))
        XCTAssertNil(model.approvals["thread-snapshot"])
    }

    func testIncompleteConversationDirectoryKeepsTheProjectionReadOnly() async throws {
        let material = DemoPairingMaterial.make()
        let keychain = InMemoryKeychainStore()
        let secretStore = PairSecretStore(keychain: keychain)
        let storage = ProtectedAppStorage(directory: FileManager.default.temporaryDirectory.appendingPathComponent("opl-link-incomplete-list-\(UUID().uuidString)"))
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

        try transport?.emit(try RemoteEvent.makeConversationDirectorySnapshot(conversations: [], complete: false))

        XCTAssertEqual(model.pairingState, .staleProjection)
        XCTAssertFalse(model.canSendCommands)
    }

    func testConcurrentColdStartAndForegroundRestoreOnlyCreateOneSession() async throws {
        let demo = DemoPairingMaterial.make(pairID: "pair-single-flight")
        let material = PairKeyMaterial(
            pairID: demo.ios.pairID,
            deviceID: demo.ios.deviceID,
            peerDeviceID: demo.ios.peerDeviceID,
            privateKeyData: demo.ios.privateKeyData,
            peerPublicKeyData: demo.ios.peerPublicKeyData,
            deviceCredential: Data("claim-token".utf8),
            brokerURL: URL(string: "https://broker.example")
        )
        let broker = RecordingPairingBroker(pairID: material.pairID)
        let keychain = InMemoryKeychainStore()
        let secretStore = PairSecretStore(keychain: keychain)
        try secretStore.save(material)
        let storage = ProtectedAppStorage(directory: FileManager.default.temporaryDirectory.appendingPathComponent("opl-link-single-flight-\(UUID().uuidString)"))
        let desktop = FakeDesktop(material: demo.desktop)
        var transports: [TestRemoteTransport] = []
        let environment = AppEnvironment(
            mode: .production,
            startPaired: false,
            resetLocalState: false,
            broker: broker,
            keychain: keychain,
            secretStore: secretStore,
            protectedStorage: storage,
            transportFactory: { _, _ in
                let value = TestRemoteTransport(desktop: desktop)
                transports.append(value)
                return value
            },
            demoMaterial: nil
        )
        let model = environment.makeModel()

        let coldStart = Task { await model.start() }
        await Task.yield()
        let foreground = Task { await model.foregrounded() }
        await coldStart.value
        await foreground.value

        XCTAssertEqual(broker.credentialsCallCount, 1)
        XCTAssertEqual(transports.count, 1)
        XCTAssertEqual(transports[0].sendCount, 1)
        XCTAssertEqual(model.pairingState, .pairedReady)
    }

    func testActivePairRestoresFreshCredentialsOnColdStartAndForeground() async throws {
        let demo = DemoPairingMaterial.make(pairID: "pair-cold-start")
        let material = PairKeyMaterial(
            pairID: demo.ios.pairID,
            deviceID: demo.ios.deviceID,
            peerDeviceID: demo.ios.peerDeviceID,
            privateKeyData: demo.ios.privateKeyData,
            peerPublicKeyData: demo.ios.peerPublicKeyData,
            deviceCredential: Data("claim-token".utf8),
            brokerURL: URL(string: "https://broker.example")
        )
        let broker = RecordingPairingBroker(pairID: material.pairID)
        let keychain = InMemoryKeychainStore()
        let secretStore = PairSecretStore(keychain: keychain)
        try secretStore.save(material)
        let storage = ProtectedAppStorage(directory: FileManager.default.temporaryDirectory.appendingPathComponent("opl-link-cold-start-\(UUID().uuidString)"))
        let desktop = FakeDesktop(material: demo.desktop)
        var transports: [TestRemoteTransport] = []
        let environment = AppEnvironment(
            mode: .production,
            startPaired: false,
            resetLocalState: false,
            broker: broker,
            keychain: keychain,
            secretStore: secretStore,
            protectedStorage: storage,
            transportFactory: { _, _ in
                let value = TestRemoteTransport(desktop: desktop)
                transports.append(value)
                return value
            },
            demoMaterial: nil
        )
        let model = environment.makeModel()

        await model.start()

        XCTAssertEqual(model.pairingState, .pairedReady)
        XCTAssertEqual(broker.credentialsCallCount, 1)
        XCTAssertEqual(transports.count, 1)
        XCTAssertEqual(transports[0].sendCount, 1)
        XCTAssertEqual(try secretStore.load()?.brokerURL, material.brokerURL)

        await transports[0].disconnect()
        await model.foregrounded()

        XCTAssertEqual(model.pairingState, .pairedReady)
        XCTAssertEqual(broker.credentialsCallCount, 2)
        XCTAssertEqual(transports.count, 2)
        XCTAssertEqual(transports[1].sendCount, 1)
    }

    func testPendingRevocationReceiptResumesAfterRestart() async throws {
        let demo = DemoPairingMaterial.make(pairID: "pair-revoke-restart")
        let material = PairKeyMaterial(
            pairID: demo.ios.pairID,
            deviceID: demo.ios.deviceID,
            peerDeviceID: demo.ios.peerDeviceID,
            privateKeyData: demo.ios.privateKeyData,
            peerPublicKeyData: demo.ios.peerPublicKeyData,
            deviceCredential: Data("claim-token".utf8),
            brokerURL: URL(string: "https://broker.example")
        )
        let broker = RecordingPairingBroker(pairID: material.pairID)
        broker.revocationError = BrokerClientError.unavailable
        let keychain = InMemoryKeychainStore()
        let secretStore = PairSecretStore(keychain: keychain)
        try secretStore.save(material)
        let storage = ProtectedAppStorage(directory: FileManager.default.temporaryDirectory.appendingPathComponent("opl-link-revoke-restart-\(UUID().uuidString)"))
        let environment = AppEnvironment(
            mode: .production,
            startPaired: false,
            resetLocalState: false,
            broker: broker,
            keychain: keychain,
            secretStore: secretStore,
            protectedStorage: storage,
            transportFactory: { _, _ in TestRemoteTransport(desktopMaterial: demo.desktop) },
            demoMaterial: nil
        )

        let model = environment.makeModel()
        await model.revokePairing()

        XCTAssertEqual(model.pairingState, .revoking)
        XCTAssertEqual(broker.revokeCallCount, 1)
        XCTAssertEqual(try secretStore.load()?.pendingRevocationReceipt?.id, "receipt-1")

        broker.revocationError = nil
        broker.revocationStatus = BrokerRevocationStatus(protocolVersion: EncryptedEnvelope.protocolVersion, pairingID: material.pairID, state: "revoked", desktopProviderIdentityAbsent: true, iosProviderIdentityAbsent: true, seatReleased: true)
        let restartedModel = environment.makeModel()
        await restartedModel.start()

        XCTAssertEqual(restartedModel.pairingState, .inviteRequired)
        XCTAssertEqual(broker.readRevocationCallCount, 2)
        XCTAssertTrue(keychain.isEmpty)
    }

    func testShortManualCodeResolvesIntoTheExistingClaimFlow() async throws {
        let broker = RecordingPairingBroker(pairID: "pair-manual-code")
        let keychain = InMemoryKeychainStore()
        let secretStore = PairSecretStore(keychain: keychain)
        let storage = ProtectedAppStorage(directory: FileManager.default.temporaryDirectory.appendingPathComponent("opl-link-manual-code-\(UUID().uuidString)"))
        let environment = AppEnvironment(
            mode: .production,
            startPaired: false,
            resetLocalState: true,
            broker: broker,
            keychain: keychain,
            secretStore: secretStore,
            protectedStorage: storage,
            transportFactory: { material, _ in
                makeRecordingTransport(material: material, desktopPrivateKey: Data(repeating: 0x31, count: 32))
            },
            demoMaterial: nil
        )
        let model = environment.makeModel()

        model.invitationAccepted()
        await model.claim(rawCode: "01ab-cdef-ghjk")

        XCTAssertEqual(model.pairingState, .awaitingDesktopConfirmation)
        XCTAssertEqual(broker.resolvedManualCode, "01ABCDEFGHJK")
        XCTAssertEqual(broker.claimedQR?.pairingID, broker.pairID)
        XCTAssertEqual(broker.claimedQR?.claimSecret, "01ABCDEFGHJK")
        XCTAssertEqual(try secretStore.loadPending()?.pairingID, broker.pairID)
    }

    func testPendingPairingResumesDesktopConfirmationAfterRestart() async throws {
        let desktopPrivateKey = Data(repeating: 0x31, count: 32)
        let desktopPublicKey = try Curve25519.KeyAgreement.PrivateKey(rawRepresentation: desktopPrivateKey).publicKey.rawRepresentation
        let broker = RecordingPairingBroker(pairID: "pair-pending-restart")
        let keychain = InMemoryKeychainStore()
        let secretStore = PairSecretStore(keychain: keychain)
        let storage = ProtectedAppStorage(directory: FileManager.default.temporaryDirectory.appendingPathComponent("opl-link-pending-restart-\(UUID().uuidString)"))
        let transportFactory: (PairKeyMaterial, @escaping () async throws -> TransportCredential) -> RemoteTransport = { material, _ in
            makeRecordingTransport(material: material, desktopPrivateKey: desktopPrivateKey)
        }
        let firstEnvironment = AppEnvironment(
            mode: .production,
            startPaired: false,
            resetLocalState: true,
            broker: broker,
            keychain: keychain,
            secretStore: secretStore,
            protectedStorage: storage,
            transportFactory: transportFactory,
            demoMaterial: nil
        )
        let firstModel = firstEnvironment.makeModel()
        let qr = PairingQRCode(
            brokerURL: URL(string: "https://broker.example")!,
            pairingID: broker.pairID,
            claimSecret: "one-time-claim",
            desktopPublicKey: Base64URL.encode(desktopPublicKey),
            expiresAt: Date().addingTimeInterval(300)
        )
        firstModel.invitationAccepted()
        await firstModel.claim(rawCode: Base64URL.encode(try WireJSON.encoder().encode(qr)))

        XCTAssertEqual(firstModel.pairingState, .awaitingDesktopConfirmation)
        XCTAssertEqual(try secretStore.loadPending()?.pairingID, broker.pairID)

        broker.pairingState = "awaiting_desktop_confirmation"
        await firstModel.completeDesktopConfirmation()

        XCTAssertEqual(firstModel.pairingState, .awaitingDesktopConfirmation)
        XCTAssertNotNil(try secretStore.loadPending())
        XCTAssertEqual(broker.credentialsCallCount, 0)
        broker.pairingState = "active"

        let restartedEnvironment = AppEnvironment(
            mode: .production,
            startPaired: false,
            resetLocalState: false,
            broker: broker,
            keychain: keychain,
            secretStore: secretStore,
            protectedStorage: storage,
            transportFactory: transportFactory,
            demoMaterial: nil
        )
        let restartedModel = restartedEnvironment.makeModel()
        XCTAssertEqual(restartedModel.pairingState, .awaitingDesktopConfirmation)
        XCTAssertEqual(restartedModel.authenticationString, "MANGO-ORBIT-EMBER-NOVA")

        await restartedModel.start()

        XCTAssertEqual(restartedModel.pairingState, .pairedReady)
        XCTAssertNil(try secretStore.loadPending())
        XCTAssertEqual(try secretStore.load()?.activeCredentialString, "claim-token")
        XCTAssertEqual(broker.claimCallCount, 1)
        XCTAssertEqual(broker.readPairingCallCount, 2)
        XCTAssertEqual(broker.credentialsCallCount, 1)
    }

    func testClaimResponseLossRetainsPendingMaterialAndRetriesExactOperationAfterRestart() async throws {
        let desktopPrivateKey = Data(repeating: 0x31, count: 32)
        let desktopPublicKey = try Curve25519.KeyAgreement.PrivateKey(rawRepresentation: desktopPrivateKey).publicKey.rawRepresentation
        let http = RetryingClaimHTTPClient(
            response: BrokerClaimResponse(
                protocolVersion: EncryptedEnvelope.protocolVersion,
                pairingID: "pair-response-lost",
                iosClaimToken: "claim-token",
                state: "awaiting_desktop_confirmation",
                authenticationString: "MANGO-ORBIT-EMBER-NOVA",
                expiresAt: Date().addingTimeInterval(300)
            )
        )
        let broker = BrokerClient(baseURL: URL(string: "https://broker.example")!, http: http)
        let keychain = InMemoryKeychainStore()
        let secretStore = PairSecretStore(keychain: keychain)
        let storage = ProtectedAppStorage(directory: FileManager.default.temporaryDirectory.appendingPathComponent("opl-link-response-lost-\(UUID().uuidString)"))
        let environment = AppEnvironment(
            mode: .production,
            startPaired: false,
            resetLocalState: true,
            broker: broker,
            keychain: keychain,
            secretStore: secretStore,
            protectedStorage: storage,
            transportFactory: { material, _ in
                makeRecordingTransport(material: material, desktopPrivateKey: desktopPrivateKey)
            },
            demoMaterial: nil
        )
        let model = environment.makeModel()
        let qr = PairingQRCode(
            brokerURL: URL(string: "https://broker.example")!,
            pairingID: "pair-response-lost",
            claimSecret: "one-time-claim",
            desktopPublicKey: Base64URL.encode(desktopPublicKey),
            expiresAt: Date().addingTimeInterval(300)
        )
        let rawCode = Base64URL.encode(try WireJSON.encoder().encode(qr))

        model.invitationAccepted()
        await model.claim(rawCode: rawCode)

        XCTAssertEqual(model.pairingState, .readyToScan)
        let firstPending = try XCTUnwrap(secretStore.loadPending())
        XCTAssertNil(firstPending.authorizationToken)
        XCTAssertNil(firstPending.authenticationString)
        XCTAssertEqual(firstPending.claimSecret, "one-time-claim")
        XCTAssertEqual(firstPending.privateKeyData.count, 32)

        let restartedEnvironment = AppEnvironment(
            mode: .production,
            startPaired: false,
            resetLocalState: false,
            broker: broker,
            keychain: keychain,
            secretStore: secretStore,
            protectedStorage: storage,
            transportFactory: { material, _ in
                makeRecordingTransport(material: material, desktopPrivateKey: desktopPrivateKey)
            },
            demoMaterial: nil
        )
        let restartedModel = restartedEnvironment.makeModel()
        XCTAssertEqual(restartedModel.pairingState, .readyToScan)

        await restartedModel.claim(rawCode: rawCode)

        XCTAssertEqual(restartedModel.pairingState, .awaitingDesktopConfirmation)
        let confirmedPending = try XCTUnwrap(secretStore.loadPending())
        XCTAssertEqual(confirmedPending.operationID, firstPending.operationID)
        XCTAssertEqual(confirmedPending.idempotencyKey, firstPending.idempotencyKey)
        XCTAssertEqual(confirmedPending.privateKeyData, firstPending.privateKeyData)
        XCTAssertEqual(confirmedPending.authorizationToken, "claim-token")
        XCTAssertEqual(http.requests.count, 2)
        XCTAssertEqual(http.requests[0].value(forHTTPHeaderField: "Idempotency-Key"), firstPending.idempotencyKey)
        XCTAssertEqual(http.requests[1].value(forHTTPHeaderField: "Idempotency-Key"), firstPending.idempotencyKey)
    }

    func testPendingPairingClearsWhenBrokerReportsExpiry() async throws {
        let desktopPrivateKey = Data(repeating: 0x31, count: 32)
        let desktopPublicKey = try Curve25519.KeyAgreement.PrivateKey(rawRepresentation: desktopPrivateKey).publicKey.rawRepresentation
        let broker = RecordingPairingBroker(pairID: "pair-pending-expired")
        let keychain = InMemoryKeychainStore()
        let secretStore = PairSecretStore(keychain: keychain)
        let storage = ProtectedAppStorage(directory: FileManager.default.temporaryDirectory.appendingPathComponent("opl-link-pending-expired-\(UUID().uuidString)"))
        let environment = AppEnvironment(
            mode: .production,
            startPaired: false,
            resetLocalState: true,
            broker: broker,
            keychain: keychain,
            secretStore: secretStore,
            protectedStorage: storage,
            transportFactory: { material, _ in
                makeRecordingTransport(material: material, desktopPrivateKey: desktopPrivateKey)
            },
            demoMaterial: nil
        )
        let model = environment.makeModel()
        let qr = PairingQRCode(
            brokerURL: URL(string: "https://broker.example")!,
            pairingID: broker.pairID,
            claimSecret: "one-time-claim",
            desktopPublicKey: Base64URL.encode(desktopPublicKey),
            expiresAt: Date().addingTimeInterval(300)
        )

        model.invitationAccepted()
        await model.claim(rawCode: Base64URL.encode(try WireJSON.encoder().encode(qr)))
        broker.pairingState = "expired"
        await model.completeDesktopConfirmation()

        XCTAssertEqual(model.pairingState, .inviteRequired)
        XCTAssertNil(try secretStore.loadPending())
        XCTAssertNil(try secretStore.load())
        XCTAssertEqual(model.lastError, "配对已过期，请重新获取邀请并扫码。")
    }

    func testProvisioningFailureKeepsActiveMaterialForColdStartRecovery() async throws {
        let desktopPrivateKey = Data(repeating: 0x31, count: 32)
        let desktopPublicKey = try Curve25519.KeyAgreement.PrivateKey(rawRepresentation: desktopPrivateKey).publicKey.rawRepresentation
        let broker = RecordingPairingBroker(pairID: "pair-provision-recovery")
        let keychain = InMemoryKeychainStore()
        let secretStore = PairSecretStore(keychain: keychain)
        let storage = ProtectedAppStorage(directory: FileManager.default.temporaryDirectory.appendingPathComponent("opl-link-provision-recovery-\(UUID().uuidString)"))
        var connectionAttempts = 0
        let transportFactory: (PairKeyMaterial, @escaping () async throws -> TransportCredential) -> RemoteTransport = { material, _ in
            connectionAttempts += 1
            return makeRecordingTransport(
                material: material,
                desktopPrivateKey: desktopPrivateKey,
                connectError: connectionAttempts == 1 ? .unavailable("temporary") : nil
            )
        }
        let firstEnvironment = AppEnvironment(
            mode: .production,
            startPaired: false,
            resetLocalState: true,
            broker: broker,
            keychain: keychain,
            secretStore: secretStore,
            protectedStorage: storage,
            transportFactory: transportFactory,
            demoMaterial: nil
        )
        let firstModel = firstEnvironment.makeModel()
        let qr = PairingQRCode(
            brokerURL: URL(string: "https://broker.example")!,
            pairingID: broker.pairID,
            claimSecret: "one-time-claim",
            desktopPublicKey: Base64URL.encode(desktopPublicKey),
            expiresAt: Date().addingTimeInterval(300)
        )
        firstModel.invitationAccepted()
        await firstModel.claim(rawCode: Base64URL.encode(try WireJSON.encoder().encode(qr)))
        await firstModel.completeDesktopConfirmation()

        XCTAssertEqual(firstModel.pairingState, .pairedDesktopUnavailable)
        XCTAssertNotNil(try secretStore.load())
        XCTAssertNil(try secretStore.loadPending())

        let restartedEnvironment = AppEnvironment(
            mode: .production,
            startPaired: false,
            resetLocalState: false,
            broker: broker,
            keychain: keychain,
            secretStore: secretStore,
            protectedStorage: storage,
            transportFactory: transportFactory,
            demoMaterial: nil
        )
        let restartedModel = restartedEnvironment.makeModel()
        await restartedModel.start()

        XCTAssertEqual(restartedModel.pairingState, .pairedReady)
        XCTAssertEqual(connectionAttempts, 2)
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
        XCTAssertEqual(materialFromActivation?.brokerURL, qr.brokerURL)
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
    var connectError: RemoteTransportError?
    private(set) var sendCount = 0

    init(desktopMaterial: PairKeyMaterial) {
        desktop = FakeDesktop(material: desktopMaterial)
    }

    init(desktop: FakeDesktop) {
        self.desktop = desktop
    }

    func connect(using credential: TransportCredential) async throws {
        if let connectError {
            self.connectError = nil
            throw connectError
        }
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

    func setPushToken(_ token: Data) async {}
}

@MainActor
private func makeRecordingTransport(
    material: PairKeyMaterial,
    desktopPrivateKey: Data,
    connectError: RemoteTransportError? = nil
) -> TestRemoteTransport {
    let iosPublicKey = try! Curve25519.KeyAgreement.PrivateKey(rawRepresentation: material.privateKeyData).publicKey.rawRepresentation
    let desktopMaterial = PairKeyMaterial(
        pairID: material.pairID,
        deviceID: material.peerDeviceID,
        peerDeviceID: material.deviceID,
        privateKeyData: desktopPrivateKey,
        peerPublicKeyData: iosPublicKey,
        deviceCredential: Data(repeating: 0x24, count: 32)
    )
    let transport = TestRemoteTransport(desktopMaterial: desktopMaterial)
    transport.connectError = connectError
    return transport
}

private final class RetryingClaimHTTPClient: BrokerHTTPClient {
    let response: BrokerClaimResponse
    private(set) var requests: [URLRequest] = []

    init(response: BrokerClaimResponse) {
        self.response = response
    }

    func data(for request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        requests.append(request)
        if requests.count == 1 {
            throw URLError(.networkConnectionLost)
        }
        let data = try WireJSON.encoder().encode(response)
        return (data, HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!)
    }
}

@MainActor
private final class RecordingPairingBroker: PairingBroker {
    let pairID: String
    var claimedIOSPublicKey: String?
    var claimedDeviceID: String?
    var claimedQR: PairingQRCode?
    var resolvedManualCode: String?
    var revokeAuthorizationToken: String?
    var claimCallCount = 0
    var readPairingCallCount = 0
    var credentialsCallCount = 0
    var revokeCallCount = 0
    var readRevocationCallCount = 0
    var revocationError: Error?
    var revocationStatus: BrokerRevocationStatus
    var pairingState = "active"

    init(pairID: String) {
        self.pairID = pairID
        self.revocationStatus = BrokerRevocationStatus(protocolVersion: EncryptedEnvelope.protocolVersion, pairingID: pairID, state: "revoked", desktopProviderIdentityAbsent: true, iosProviderIdentityAbsent: true, seatReleased: true)
    }

    func createDesktopPairing(invitationCode: String, desktopDeviceID: String, desktopDeviceLabel: String, desktopPublicKey: String) async throws -> BrokerPairingResponse {
        BrokerPairingResponse(protocolVersion: EncryptedEnvelope.protocolVersion, pairingID: pairID, desktopPairToken: "desktop-token", claimSecret: "claim", manualCode: "claim", expiresAt: Date().addingTimeInterval(300), brokerURL: URL(string: "https://broker.example")!)
    }

    func resolveManualCode(_ manualCode: String) async throws -> PairingQRCode {
        resolvedManualCode = manualCode
        let desktopPublicKey = try! Curve25519.KeyAgreement.PrivateKey(rawRepresentation: Data(repeating: 0x31, count: 32)).publicKey.rawRepresentation
        return PairingQRCode(
            brokerURL: URL(string: "https://broker.example")!,
            pairingID: pairID,
            claimSecret: manualCode,
            desktopPublicKey: Base64URL.encode(desktopPublicKey),
            expiresAt: Date().addingTimeInterval(300)
        )
    }

    func claim(qr: PairingQRCode, iosDeviceID: String, iosDeviceLabel: String, iosPublicKey: String, idempotencyKey: String) async throws -> BrokerClaimResponse {
        claimCallCount += 1
        claimedQR = qr
        claimedIOSPublicKey = iosPublicKey
        claimedDeviceID = iosDeviceID
        return BrokerClaimResponse(protocolVersion: EncryptedEnvelope.protocolVersion, pairingID: pairID, iosClaimToken: "claim-token", state: "awaiting_desktop_confirmation", authenticationString: "MANGO-ORBIT-EMBER-NOVA", expiresAt: Date().addingTimeInterval(300))
    }

    func readPairing(pairingID: String, authorizationToken: String) async throws -> BrokerPairingStatus {
        readPairingCallCount += 1
        return BrokerPairingStatus(
            protocolVersion: EncryptedEnvelope.protocolVersion,
            pairingID: pairID,
            state: pairingState,
            authenticationString: "MANGO-ORBIT-EMBER-NOVA",
            expiresAt: Date().addingTimeInterval(300),
            deviceActivation: pairingState == "active" ? DeviceActivation(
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
            ) : nil
        )
    }

    func confirmDesktop(pairingID: String, desktopPairToken: String, authenticationString: String) async throws -> BrokerPairingStatus {
        try await readPairing(pairingID: pairingID, authorizationToken: desktopPairToken)
    }

    func credentials(pairingID: String, deviceID: String, activeCredential: String) async throws -> BrokerCredentialResponse {
        credentialsCallCount += 1
        XCTAssertEqual(activeCredential, "claim-token")
        return BrokerCredentialResponse(protocolVersion: EncryptedEnvelope.protocolVersion, provider: "tencent_cloud_im", sdkAppID: 1, providerUserID: "ios-user", peerProviderUserID: "desktop-user", usersig: "short-lived-usersig", usersigExpiresAt: Date().addingTimeInterval(300))
    }

    func revoke(pairingID: String, authorizationToken: String) async throws -> BrokerRevokeResponse {
        revokeAuthorizationToken = authorizationToken
        revokeCallCount += 1
        return BrokerRevokeResponse(protocolVersion: EncryptedEnvelope.protocolVersion, pairingID: pairID, state: "revoking", revocationReceiptID: "receipt-1", revocationReceiptToken: "receipt-token")
    }

    func readRevocation(receiptID: String, receiptToken: String) async throws -> BrokerRevocationStatus {
        readRevocationCallCount += 1
        if let revocationError { throw revocationError }
        return revocationStatus
    }
}
