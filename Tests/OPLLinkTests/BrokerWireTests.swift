import XCTest
@testable import OPL_Link

final class BrokerWireTests: XCTestCase {
    func testQRPayloadUsesContractFieldsAndRejectsExpiredPayload() throws {
        let publicKey = Base64URL.encode(Data(repeating: 7, count: 32))
        let qr = PairingQRCode(brokerURL: URL(string: "https://broker.example")!, pairingID: "pair-1", claimSecret: "claim", desktopPublicKey: publicKey, expiresAt: Date().addingTimeInterval(300))
        let encoded = try WireJSON.encoder().encode(qr)
        let decoded = try PairingQRCode(rawPayload: Base64URL.encode(encoded))
        XCTAssertEqual(decoded.protocolVersion, qr.protocolVersion)
        XCTAssertEqual(decoded.brokerURL, qr.brokerURL)
        XCTAssertEqual(decoded.pairingID, qr.pairingID)
        XCTAssertEqual(decoded.claimSecret, qr.claimSecret)
        XCTAssertEqual(decoded.desktopPublicKey, qr.desktopPublicKey)
        XCTAssertEqual(decoded.expiresAt.timeIntervalSince(qr.expiresAt), 0, accuracy: 1.0)
        XCTAssertThrowsError(try PairingQRCode(brokerURL: URL(string: "https://broker.example")!, pairingID: "pair-1", claimSecret: "claim", desktopPublicKey: publicKey, expiresAt: Date().addingTimeInterval(-1)).validate())
    }

    func testQRPayloadRejectsDuplicateQueryKeysWithoutCrashing() {
        let publicKey = Base64URL.encode(Data(repeating: 7, count: 32))
        let raw = "opllink://pair?protocol_version=opl_remote_transport.v1&broker_url=https%3A%2F%2Fbroker.example&pairing_id=pair-1&pairing_id=pair-2&claim_secret=claim&desktop_public_key=\(publicKey)&expires_at=2099-01-01T00%3A00%3A00Z"
        XCTAssertThrowsError(try PairingQRCode(rawPayload: raw)) { error in
            XCTAssertEqual(error as? BrokerClientError, .invalidQRPayload)
        }
    }

    func testPreActivePairingStatusAcceptsNullDeviceActivation() throws {
        let data = Data(#"{"protocol_version":"opl_remote_transport.v1","pairing_id":"pair-1","state":"reserved","authentication_string":"","expires_at":"2026-08-18T10:03:04Z","device_activation":null}"#.utf8)
        let response = try WireJSON.decoder().decode(BrokerPairingStatus.self, from: data)
        XCTAssertEqual(response.state, "reserved")
        XCTAssertNil(response.deviceActivation)
    }

    func testClaimRequestUsesCanonicalPathAndLowerSnakeBody() async throws {
        let http = RecordingBrokerHTTPClient()
        http.response = BrokerClaimResponse(protocolVersion: EncryptedEnvelope.protocolVersion, pairingID: "pair-1", iosClaimToken: "claim-token", state: "awaiting_desktop_confirmation", authenticationString: "MANGO-ORBIT", expiresAt: Date().addingTimeInterval(300))
        let client = BrokerClient(baseURL: URL(string: "https://broker.example")!, http: http)
        let qr = PairingQRCode(brokerURL: URL(string: "https://broker.example")!, pairingID: "pair-1", claimSecret: "claim", desktopPublicKey: Base64URL.encode(Data(repeating: 8, count: 32)), expiresAt: Date().addingTimeInterval(300))
        _ = try await client.claim(qr: qr, iosDeviceID: "ios-1", iosDeviceLabel: "我的 iPhone", iosPublicKey: "ios-public", idempotencyKey: "claim-operation-1")

        let request = try XCTUnwrap(http.lastRequest)
        XCTAssertEqual(request.httpMethod, "POST")
        XCTAssertEqual(request.url?.path, "/v1/remote-companion/pairings/claim")
        XCTAssertEqual(request.value(forHTTPHeaderField: "Idempotency-Key"), "claim-operation-1")
        let body = try XCTUnwrap(request.httpBody)
        let object = try XCTUnwrap(JSONSerialization.jsonObject(with: body) as? [String: Any])
        XCTAssertEqual(Set(object.keys), ["protocol_version", "pairing_id", "claim_secret_or_manual_code", "ios_device_id", "ios_device_label", "ios_public_key"])
        XCTAssertNil(request.value(forHTTPHeaderField: "Authorization"))
    }

    func testManualCodeResolutionUsesConfiguredServiceAndReturnsCanonicalPairingContext() async throws {
        let http = RecordingBrokerHTTPClient()
        let publicKey = Base64URL.encode(Data(repeating: 9, count: 32))
        http.rawResponseData = Data(#"{"protocol_version":"opl_remote_transport.v1","pairing_id":"pair-manual","broker_url":"https://broker.example","desktop_public_key":"\#(publicKey)","expires_at":"2099-01-01T00:00:00Z"}"#.utf8)
        let client = BrokerClient(baseURL: URL(string: "https://broker.example")!, http: http)

        let resolved = try await client.resolveManualCode("01ab-cdef-ghjk")

        XCTAssertEqual(resolved.pairingID, "pair-manual")
        XCTAssertEqual(resolved.claimSecret, "01ABCDEFGHJK")
        XCTAssertEqual(resolved.desktopPublicKey, publicKey)
        let request = try XCTUnwrap(http.lastRequest)
        XCTAssertEqual(request.httpMethod, "POST")
        XCTAssertEqual(request.url?.path, "/v1/remote-companion/pairings/resolve")
        XCTAssertNil(request.value(forHTTPHeaderField: "Authorization"))
        let object = try XCTUnwrap(JSONSerialization.jsonObject(with: XCTUnwrap(request.httpBody)) as? [String: Any])
        XCTAssertEqual(Set(object.keys), ["protocol_version", "manual_code"])
        XCTAssertEqual(object["manual_code"] as? String, "01ABCDEFGHJK")
    }

    @MainActor
    func testConfiguredLinkServiceURLRequiresAPathlessHTTPSOrigin() {
        XCTAssertEqual(
            AppEnvironment.configuredLinkServiceURL(infoDictionary: ["OPLLinkServiceURL": "https://link.example.test"]),
            URL(string: "https://link.example.test")
        )
        XCTAssertNil(AppEnvironment.configuredLinkServiceURL(infoDictionary: ["OPLLinkServiceURL": "http://link.example.test"]))
        XCTAssertNil(AppEnvironment.configuredLinkServiceURL(infoDictionary: ["OPLLinkServiceURL": "https://link.example.test/path"]))
        XCTAssertNil(AppEnvironment.configuredLinkServiceURL(infoDictionary: ["OPLLinkServiceURL": "$(OPL_LINK_SERVICE_URL)"]))
    }

    func testCredentialResponsesCarryDistinctLocalAndPeerProviderIDs() async throws {
        let http = RecordingBrokerHTTPClient()
        http.response = BrokerCredentialResponse(
            protocolVersion: EncryptedEnvelope.protocolVersion,
            provider: "tencent_cloud_im",
            sdkAppID: 123,
            providerUserID: "ios-user",
            peerProviderUserID: "desktop-user",
            usersig: "short-lived",
            usersigExpiresAt: Date().addingTimeInterval(300)
        )
        let client = BrokerClient(baseURL: URL(string: "https://broker.example")!, http: http)
        let response = try await client.credentials(pairingID: "pair-1", deviceID: "ios-1", activeCredential: "claim-token")

        XCTAssertEqual(response.providerUserID, "ios-user")
        XCTAssertEqual(response.peerProviderUserID, "desktop-user")
        XCTAssertEqual(http.lastRequest?.value(forHTTPHeaderField: "Authorization"), "Bearer claim-token")
        let body = try XCTUnwrap(http.response.flatMap { try? WireJSON.encoder().encode(AnyEncodable($0)) })
        let object = try XCTUnwrap(JSONSerialization.jsonObject(with: body) as? [String: Any])
        XCTAssertEqual(object["peer_provider_user_id"] as? String, "desktop-user")
    }

    func testPushBusinessIDIsOptionalAndUsesTheBrokerWireKey() throws {
        let response = BrokerCredentialResponse(
            protocolVersion: EncryptedEnvelope.protocolVersion,
            provider: "tencent_cloud_im",
            sdkAppID: 123,
            providerUserID: "ios-user",
            peerProviderUserID: "desktop-user",
            usersig: "short-lived",
            usersigExpiresAt: Date().addingTimeInterval(300),
            pushBusinessID: 271
        )
        let encoded = try WireJSON.encoder().encode(response)
        let object = try XCTUnwrap(JSONSerialization.jsonObject(with: encoded) as? [String: Any])
        XCTAssertEqual(object["push_business_id"] as? Int, 271)
        XCTAssertNil(object["pushBusinessID"])

        let decoded = try WireJSON.decoder().decode(BrokerCredentialResponse.self, from: encoded)
        XCTAssertEqual(decoded.pushBusinessID, 271)

        let activation = DeviceActivation(
            deviceID: "ios-1",
            deviceLabel: "我的 iPhone",
            peerDeviceID: "desktop-1",
            peerDeviceLabel: "我的桌面",
            providerUserID: "ios-user",
            peerProviderUserID: "desktop-user",
            peerPublicKey: "peer-public-key",
            sdkAppID: 123,
            usersig: "short-lived",
            usersigExpiresAt: Date().addingTimeInterval(300),
            pushBusinessID: 271
        )
        let activationData = try WireJSON.encoder().encode(activation)
        let decodedActivation = try WireJSON.decoder().decode(DeviceActivation.self, from: activationData)
        XCTAssertEqual(decodedActivation.pushBusinessID, 271)
    }

    func testRemoteProjectionAndCommandFieldsUseCanonicalWireNames() throws {
        let conversation = ConversationSummary(id: "thread-1", title: "标题", status: .running, updatedAt: Date(timeIntervalSince1970: 1), needsUserAction: true, activeTurnID: "turn-1")
        let conversationObject = try XCTUnwrap(JSONSerialization.jsonObject(with: WireJSON.encoder().encode(conversation)) as? [String: Any])
        XCTAssertEqual(Set(conversationObject.keys), ["id", "title", "status", "updated_at", "needs_user_action", "active_turn_id"])

        let message = ConversationMessage(id: "message-1", role: .assistant, text: "正文", createdAt: Date(timeIntervalSince1970: 1))
        let messageObject = try XCTUnwrap(JSONSerialization.jsonObject(with: WireJSON.encoder().encode(message)) as? [String: Any])
        XCTAssertEqual(Set(messageObject.keys), ["id", "role", "text", "created_at"])

        let start = RemoteCommand(actionID: .conversationStart, payload: .object(["text": .string("新对话")]))
        let startObject = try XCTUnwrap(JSONSerialization.jsonObject(with: WireJSON.encoder().encode(start)) as? [String: Any])
        XCTAssertEqual(startObject["action_id"] as? String, "canonical_task.start")
        XCTAssertEqual(Set((startObject["payload"] as? [String: Any] ?? [:]).keys), ["text"])

        let send = RemoteCommand(actionID: .conversationSendText, canonicalThreadID: "thread-1", payload: .object(["text": .string("继续")]))
        let sendObject = try XCTUnwrap(JSONSerialization.jsonObject(with: WireJSON.encoder().encode(send)) as? [String: Any])
        XCTAssertEqual(sendObject["action_id"] as? String, "canonical_task.send_text")
        XCTAssertEqual(Set((sendObject["payload"] as? [String: Any] ?? [:]).keys), ["text"])

        let stop = RemoteCommand(actionID: .conversationTurnStop, canonicalThreadID: "thread-1")
        let stopObject = try XCTUnwrap(JSONSerialization.jsonObject(with: WireJSON.encoder().encode(stop)) as? [String: Any])
        XCTAssertEqual(stopObject["action_id"] as? String, "canonical_turn.stop")
        XCTAssertEqual(stopObject["canonical_thread_id"] as? String, "thread-1")

        let approval = RemoteCommand(actionID: .conversationApprovalRespond, canonicalThreadID: "thread-1", payload: .object([
            "approval_id": .string("approval-1"),
            "decision": .string("approve"),
        ]))
        let approvalObject = try XCTUnwrap(JSONSerialization.jsonObject(with: WireJSON.encoder().encode(approval)) as? [String: Any])
        XCTAssertEqual(approvalObject["action_id"] as? String, "canonical_approval.respond")
        XCTAssertEqual(Set((approvalObject["payload"] as? [String: Any] ?? [:]).keys), ["approval_id", "decision"])

        let directory = try RemoteEvent.makeConversationDirectorySnapshot(conversations: [conversation])
        let directoryObject = try XCTUnwrap(JSONSerialization.jsonObject(with: WireJSON.encoder().encode(directory)) as? [String: Any])
        XCTAssertEqual(directoryObject["event_type"] as? String, "task.list_snapshot")
        let directoryPayload = try XCTUnwrap(directoryObject["payload"] as? [String: Any])
        XCTAssertEqual(Set(directoryPayload.keys), ["complete", "tasks"])
        XCTAssertEqual(directory.completeConversationDirectory, [conversation])

        let summary = try RemoteEvent.makeConversationSummarySnapshot(conversation: conversation)
        let summaryObject = try XCTUnwrap(JSONSerialization.jsonObject(with: WireJSON.encoder().encode(summary)) as? [String: Any])
        XCTAssertEqual(summaryObject["event_type"] as? String, "task.snapshot")
        let summaryPayload = try XCTUnwrap(summaryObject["payload"] as? [String: Any])
        XCTAssertEqual(Set(summaryPayload.keys), ["task"])
        XCTAssertEqual(summary.projectedConversationSummary, conversation)
    }

    func testDeviceActivationUsesPeerIdentityFieldsAndNoIOSPublicKeyAlias() throws {
        let activation = DeviceActivation(
            deviceID: "ios-1",
            deviceLabel: "我的 iPhone",
            peerDeviceID: "desktop-1",
            peerDeviceLabel: "我的桌面",
            providerUserID: "ios-user",
            peerProviderUserID: "desktop-user",
            peerPublicKey: "peer-public-key",
            sdkAppID: 123,
            usersig: "short-lived",
            usersigExpiresAt: Date(timeIntervalSince1970: 1)
        )
        let object = try XCTUnwrap(JSONSerialization.jsonObject(with: WireJSON.encoder().encode(activation)) as? [String: Any])
        XCTAssertEqual(Set(object.keys), [
            "device_id", "device_label", "peer_device_id", "peer_device_label",
            "provider_user_id", "peer_provider_user_id", "peer_public_key", "sdk_app_id", "usersig", "usersig_expires_at",
        ])
        XCTAssertNil(object["device_credential"])
        XCTAssertNil(object["ios_public_key"])
    }

    func testDecoderAcceptsRFC3339DatesWithAndWithoutNanoseconds() throws {
        let nanosecondData = Data(#"{"protocol_version":"opl_remote_transport.v1","pairing_id":"pair-1","ios_claim_token":"token","state":"active","authentication_string":"AUTH","expires_at":"2026-08-17T02:03:04.123456789Z"}"#.utf8)
        let nanosecondResponse = try WireJSON.decoder().decode(BrokerClaimResponse.self, from: nanosecondData)
        let nanosecondExpected = try XCTUnwrap(WireDate.parse("2026-08-17T02:03:04.123456789Z"))
        XCTAssertEqual(nanosecondResponse.expiresAt.timeIntervalSince(nanosecondExpected), 0, accuracy: 0.000001)

        let plainData = Data(#"{"protocol_version":"opl_remote_transport.v1","pairing_id":"pair-1","ios_claim_token":"token","state":"active","authentication_string":"AUTH","expires_at":"2026-08-17T10:03:04+08:00"}"#.utf8)
        let plainResponse = try WireJSON.decoder().decode(BrokerClaimResponse.self, from: plainData)
        XCTAssertEqual(plainResponse.expiresAt.timeIntervalSince(nanosecondExpected), -0.123456789, accuracy: 0.000001)
    }
}

private final class RecordingBrokerHTTPClient: BrokerHTTPClient {
    var lastRequest: URLRequest?
    var response: Encodable?
    var rawResponseData: Data?

    func data(for request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        lastRequest = request
        let data: Data
        if let rawResponseData {
            data = rawResponseData
        } else {
            data = try WireJSON.encoder().encode(AnyEncodable(response ?? BrokerClaimResponse(protocolVersion: EncryptedEnvelope.protocolVersion, pairingID: "pair", iosClaimToken: "token", state: "claimed", authenticationString: "AUTH", expiresAt: Date().addingTimeInterval(300))))
        }
        return (data, HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!)
    }
}

private struct AnyEncodable: Encodable {
    private let encodeClosure: (Encoder) throws -> Void

    init(_ value: Encodable) {
        encodeClosure = { encoder in try value.encode(to: encoder) }
    }

    func encode(to encoder: Encoder) throws { try encodeClosure(encoder) }
}
