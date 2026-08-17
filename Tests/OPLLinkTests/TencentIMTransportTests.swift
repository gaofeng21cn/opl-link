import XCTest
@testable import OPL_Link

@MainActor
final class TencentIMTransportTests: XCTestCase {
    func testUsesPeerProviderIDForOnlineC2CAndDropsOtherSenders() async throws {
        let client = RecordingTencentIMClient()
        let transport = TencentIMTransport(client: client) {
            XCTFail("refresh should not be called")
            throw RemoteTransportError.credentialsExpired
        }
        var received: [EncryptedEnvelope] = []
        transport.eventHandler = { event in
            if case .encryptedEvent(let envelope) = event { received.append(envelope) }
        }
        let credential = TransportCredential(
            provider: "tencent_cloud_im",
            sdkAppID: 123,
            providerUserID: "ios-user",
            peerProviderUserID: "desktop-user",
            usersig: "sig-1",
            expiresAt: Date().addingTimeInterval(300)
        )
        try await transport.connect(using: credential)

        let envelope = EncryptedEnvelope(pairID: "pair", senderDeviceID: "desktop", recipientDeviceID: "ios", keyEpoch: 1, senderSequence: 1, nonce: "nonce", ciphertext: "cipher")
        try await transport.send(envelope)
        XCTAssertEqual(client.lastSendUserID, "desktop-user")

        let data = try WireJSON.encoder().encode(envelope)
        client.emitMessage(sender: "other-user", data: data)
        client.emitMessage(sender: "desktop-user", data: data)
        XCTAssertEqual(received, [envelope])
    }

    func testRefreshAlwaysCallsBrokerClosureAndReplacesUserSigAndPeer() async throws {
        let client = RecordingTencentIMClient()
        var refreshCount = 0
        let refreshed = TransportCredential(
            provider: "tencent_cloud_im",
            sdkAppID: 123,
            providerUserID: "ios-user",
            peerProviderUserID: "desktop-user-2",
            usersig: "sig-2",
            expiresAt: Date().addingTimeInterval(600)
        )
        let transport = TencentIMTransport(client: client) {
            refreshCount += 1
            return refreshed
        }
        let initial = TransportCredential(
            provider: "tencent_cloud_im",
            sdkAppID: 123,
            providerUserID: "ios-user",
            peerProviderUserID: "desktop-user-1",
            usersig: "sig-1",
            expiresAt: Date().addingTimeInterval(300)
        )
        try await transport.connect(using: initial)
        let result = try await transport.refreshCredentials()

        XCTAssertEqual(refreshCount, 1)
        XCTAssertEqual(result, refreshed)
        XCTAssertEqual(client.loginCalls.map(\.usersig), ["sig-1", "sig-2"])

        let envelope = EncryptedEnvelope(pairID: "pair", senderDeviceID: "ios", recipientDeviceID: "desktop", keyEpoch: 1, senderSequence: 1, nonce: "nonce", ciphertext: "cipher")
        try await transport.send(envelope)
        XCTAssertEqual(client.lastSendUserID, "desktop-user-2")
    }

    func testSendCallbackFailureIsUnknownResultButPreflightDisconnectRemainsDeterministic() async throws {
        let client = RecordingTencentIMClient()
        let transport = TencentIMTransport(client: client) {
            throw RemoteTransportError.credentialsExpired
        }
        let credential = TransportCredential(provider: "tencent_cloud_im", sdkAppID: 123, providerUserID: "ios-user", peerProviderUserID: "desktop-user", usersig: "sig", expiresAt: Date().addingTimeInterval(300))
        try await transport.connect(using: credential)
        let envelope = EncryptedEnvelope(pairID: "pair", senderDeviceID: "ios", recipientDeviceID: "desktop", keyEpoch: 1, senderSequence: 1, nonce: "nonce", ciphertext: "cipher")

        client.nextSendError = RemoteTransportError.unavailable("callback failure")
        do {
            try await transport.send(envelope)
            XCTFail("send should report an unknown result")
        } catch let error as RemoteTransportError {
            XCTAssertEqual(error, .unknownResult)
        }
        XCTAssertEqual(transport.state, .connected)

        await transport.disconnect()
        do {
            try await transport.send(envelope)
            XCTFail("disconnected preflight should fail")
        } catch let error as RemoteTransportError {
            XCTAssertEqual(error, .disconnected)
        }
    }

    func testSDKEventsMapToProviderNeutralTransportEvents() async throws {
        let client = RecordingTencentIMClient()
        let transport = TencentIMTransport(client: client) {
            throw RemoteTransportError.credentialsExpired
        }
        var events: [RemoteTransportEvent] = []
        transport.eventHandler = { events.append($0) }
        let credential = TransportCredential(provider: "tencent_cloud_im", sdkAppID: 123, providerUserID: "ios-user", peerProviderUserID: "desktop-user", usersig: "sig", expiresAt: Date().addingTimeInterval(300))
        try await transport.connect(using: credential)

        client.emit(.userSigExpired)
        XCTAssertTrue(events.contains { if case .credentialsExpiring = $0 { return true }; return false })
        XCTAssertEqual(transport.state, .unavailable)

        client.emit(.kickedOffline)
        XCTAssertTrue(events.contains { if case .terminal(.kickedOffline) = $0 { return true }; return false })
    }

    func testPushTokenConfigurationHandlesEitherArrivalOrderAndDeduplicates() async throws {
        let token = Data(repeating: 0x42, count: 32)
        let credential = TransportCredential(
            provider: "tencent_cloud_im",
            sdkAppID: 123,
            providerUserID: "ios-user",
            peerProviderUserID: "desktop-user",
            usersig: "sig",
            expiresAt: Date().addingTimeInterval(300),
            pushBusinessID: 271
        )

        let tokenFirstClient = RecordingTencentIMClient()
        let tokenFirst = TencentIMTransport(client: tokenFirstClient) {
            throw RemoteTransportError.credentialsExpired
        }
        await tokenFirst.setPushToken(token)
        XCTAssertTrue(tokenFirstClient.apnsCalls.isEmpty)
        try await tokenFirst.connect(using: credential)
        await tokenFirst.setPushToken(token)
        XCTAssertEqual(tokenFirstClient.apnsCalls.count, 1)
        XCTAssertEqual(tokenFirstClient.apnsCalls[0].token, token)
        XCTAssertEqual(tokenFirstClient.apnsCalls[0].businessID, 271)

        let credentialFirstClient = RecordingTencentIMClient()
        let credentialFirst = TencentIMTransport(client: credentialFirstClient) {
            throw RemoteTransportError.credentialsExpired
        }
        try await credentialFirst.connect(using: credential)
        XCTAssertTrue(credentialFirstClient.apnsCalls.isEmpty)
        await credentialFirst.setPushToken(token)
        XCTAssertEqual(credentialFirstClient.apnsCalls.count, 1)
        XCTAssertEqual(credentialFirstClient.apnsCalls[0].token, token)
        XCTAssertEqual(credentialFirstClient.apnsCalls[0].businessID, 271)
    }
}

@MainActor
private final class RecordingTencentIMClient: TencentIMClient {
    struct LoginCall {
        let sdkAppID: UInt64
        let userID: String
        let usersig: String
    }

    var messageHandler: ((String, Data) -> Void)?
    var eventHandler: ((TencentIMClientEvent) -> Void)?
    var loginCalls: [LoginCall] = []
    var lastSendUserID: String?
    var nextSendError: Error?
    var apnsCalls: [(token: Data, businessID: Int32)] = []

    func login(sdkAppID: UInt64, userID: String, usersig: String) async throws {
        loginCalls.append(LoginCall(sdkAppID: sdkAppID, userID: userID, usersig: usersig))
    }

    func logout() async {}

    func sendCustomMessage(to userID: String, data: Data) async throws {
        lastSendUserID = userID
        if let nextSendError {
            self.nextSendError = nil
            throw nextSendError
        }
    }

    func setAPNSToken(_ token: Data, businessID: Int32) async throws {
        apnsCalls.append((token: token, businessID: businessID))
    }

    func emitMessage(sender: String, data: Data) {
        messageHandler?(sender, data)
    }

    func emit(_ event: TencentIMClientEvent) {
        eventHandler?(event)
    }
}
