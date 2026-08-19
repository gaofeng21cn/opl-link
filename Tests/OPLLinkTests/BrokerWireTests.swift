import XCTest
@testable import OPL_Link

final class BrokerWireTests: XCTestCase {
    func testQRPayloadUsesContractFieldsAndRejectsExpiredPayload() throws {
        let publicKey = Base64URL.encode(Data(repeating: 7, count: 32))
        let qr = PairingQRCode(serviceURL: testServiceURL, pairingID: "pair-1", claimSecret: "claim", desktopPublicKey: publicKey, expiresAt: Date().addingTimeInterval(300), metadata: testMetadata())
        let encoded = try WireJSON.encoder().encode(qr)
        let decoded = try PairingQRCode(rawPayload: Base64URL.encode(encoded))
        XCTAssertEqual(decoded.protocolVersion, qr.protocolVersion)
        XCTAssertEqual(decoded.brokerURL, qr.brokerURL)
        XCTAssertEqual(decoded.pairingID, qr.pairingID)
        XCTAssertEqual(decoded.claimSecret, qr.claimSecret)
        XCTAssertEqual(decoded.desktopPublicKey, qr.desktopPublicKey)
        XCTAssertEqual(decoded.expiresAt.timeIntervalSince(qr.expiresAt), 0, accuracy: 1.0)
        XCTAssertThrowsError(try PairingQRCode(serviceURL: testServiceURL, pairingID: "pair-1", claimSecret: "claim", desktopPublicKey: publicKey, expiresAt: Date().addingTimeInterval(-1), metadata: testMetadata()).validate())
    }

    func testQRPayloadRejectsDuplicateQueryKeysWithoutCrashing() {
        let publicKey = Base64URL.encode(Data(repeating: 7, count: 32))
        let raw = "opllink://pair?protocol_version=opl_remote_transport.v1&service_url=https%3A%2F%2Fbroker.example&pairing_id=pair-1&pairing_id=pair-2&claim_secret=claim&desktop_public_key=\(publicKey)&expires_at=2099-01-01T00%3A00%3A00Z&environment=test&cohort=unit&provider=ably&service_origin=https%3A%2F%2Fbroker.example&config_digest=unit-test"
        XCTAssertThrowsError(try PairingQRCode(rawPayload: raw)) { error in
            XCTAssertEqual(error as? BrokerClientError, .invalidQRPayload)
        }
    }

    func testQRPayloadAcceptsWorkerShapeWithoutMetadata() throws {
        let publicKey = Base64URL.encode(Data(repeating: 6, count: 32))
        let data = Data(#"{"protocol_version":"opl_remote_transport.v1","service_url":"https://broker.example","pairing_id":"pair-worker","claim_secret":"claim","desktop_public_key":"\#(publicKey)","expires_at":"2099-01-01T00:00:00Z"}"#.utf8)
        let qr = try PairingQRCode(rawPayload: Base64URL.encode(data))

        XCTAssertNil(qr.metadata)
        XCTAssertNoThrow(try qr.validate())
    }

    func testPreActivePairingStatusAcceptsNullDeviceActivation() throws {
        let data = Data(#"{"protocol_version":"opl_remote_transport.v1","pairing_id":"pair-1","state":"reserved","authentication_string":"","expires_at":"2026-08-18T10:03:04Z","device_activation":null,"metadata":{"environment":"test","cohort":"unit","protocol":"opl_remote_transport.v1","provider":"ably","service_origin":"https://broker.example","config_digest":"unit-test"}}"#.utf8)
        let response = try WireJSON.decoder().decode(BrokerPairingStatus.self, from: data)
        XCTAssertEqual(response.state, "reserved")
        XCTAssertNil(response.deviceActivation)
    }

    func testClaimRequestUsesCanonicalPathAndLowerSnakeBody() async throws {
        let http = RecordingBrokerHTTPClient()
        http.response = BrokerClaimResponse(protocolVersion: EncryptedEnvelope.protocolVersion, pairingID: "pair-1", iosClaimToken: "claim-token", state: "awaiting_desktop_confirmation", authenticationString: "MANGO-ORBIT", expiresAt: Date().addingTimeInterval(300), metadata: testMetadata())
        let client = BrokerClient(baseURL: URL(string: "https://broker.example")!, http: http)
        let qr = PairingQRCode(serviceURL: testServiceURL, pairingID: "pair-1", claimSecret: "claim", desktopPublicKey: Base64URL.encode(Data(repeating: 8, count: 32)), expiresAt: Date().addingTimeInterval(300), metadata: testMetadata())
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
        http.rawResponseData = Data(#"{"protocol_version":"opl_remote_transport.v1","pairing_id":"pair-manual","service_url":"https://broker.example","desktop_public_key":"\#(publicKey)","expires_at":"2099-01-01T00:00:00Z","metadata":{"environment":"test","cohort":"unit","protocol":"opl_remote_transport.v1","provider":"ably","service_origin":"https://broker.example","config_digest":"unit-test"}}"#.utf8)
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

    func testWorkerMetadataEndpointMapsCohortIDAndUsesRootPath() async throws {
        let http = RecordingBrokerHTTPClient()
        http.rawResponseData = Data(#"{"protocol_version":"opl_remote_transport.v1","provider":"ably","environment":"validation","cohort_id":"ably-validation-20260819","service_origin":"https://broker.example","config_digest":"sha256:unit","deployment_state":"not_live_qualified"}"#.utf8)
        let client = BrokerClient(baseURL: testServiceURL, http: http)

        let metadata = try await client.readMetadata(serviceURL: testServiceURL)

        XCTAssertEqual(metadata.cohort, "ably-validation-20260819")
        XCTAssertEqual(metadata.configDigest, "sha256:unit")
        XCTAssertEqual(http.lastRequest?.httpMethod, "GET")
        XCTAssertEqual(http.lastRequest?.url?.path, "/metadata")
        XCTAssertNil(http.lastRequest?.value(forHTTPHeaderField: "Authorization"))
    }

    func testWorkerResponsesWithoutMetadataDecode() throws {
        let claim = try WireJSON.decoder().decode(BrokerClaimResponse.self, from: Data(#"{"protocol_version":"opl_remote_transport.v1","pairing_id":"pair-1","ios_claim_token":"token","state":"awaiting_desktop_confirmation","authentication_string":"AUTH","expires_at":"2099-01-01T00:00:00Z"}"#.utf8))
        XCTAssertNil(claim.metadata)

        let status = try WireJSON.decoder().decode(BrokerPairingStatus.self, from: Data(#"{"protocol_version":"opl_remote_transport.v1","pairing_id":"pair-1","state":"active","authentication_string":"AUTH","expires_at":"2099-01-01T00:00:00Z","device_activation":null}"#.utf8))
        XCTAssertNil(status.metadata)

        let credential = try WireJSON.decoder().decode(BrokerCredentialResponse.self, from: Data(#"{"protocol_version":"opl_remote_transport.v1","transport_provider":"ably","transport_credential":"opaque","key_epoch":1,"credential_expires_at":"2099-01-01T00:00:00Z","push_recipient_id":null}"#.utf8))
        XCTAssertNil(credential.metadata)

        let rename = try WireJSON.decoder().decode(BrokerDeviceRenameResponse.self, from: Data(#"{"protocol_version":"opl_remote_transport.v1","pairing_id":"pair-1","device_id":"ios-1","display_name":"New name"}"#.utf8))
        XCTAssertEqual(rename.deviceLabel, "New name")

        let push = try WireJSON.decoder().decode(BrokerPushRecipientResponse.self, from: Data(#"{"protocol_version":"opl_remote_transport.v1","pairing_id":"pair-1","device_id":"ios-1","push_recipient_id":"recipient","state":"active"}"#.utf8))
        XCTAssertNil(push.metadata)
    }

    func testRenameUsesWorkerDisplayNameWireKeyAndDevicePath() async throws {
        let http = RecordingBrokerHTTPClient()
        http.response = BrokerDeviceRenameResponse(protocolVersion: EncryptedEnvelope.protocolVersion, pairingID: "pair-1", deviceID: "ios-1", deviceLabel: "New name", metadata: nil)
        let client = BrokerClient(baseURL: testServiceURL, http: http)

        _ = try await client.renameDevice(pairingID: "pair-1", deviceID: "ios-1", deviceLabel: "New name", authorizationToken: "claim-token", idempotencyKey: "rename-operation-1")

        XCTAssertEqual(http.lastRequest?.url?.path, "/v1/remote-companion/pairings/pair-1/devices/ios-1")
        XCTAssertEqual(http.lastRequest?.value(forHTTPHeaderField: "Idempotency-Key"), "rename-operation-1")
        let object = try XCTUnwrap(JSONSerialization.jsonObject(with: XCTUnwrap(http.lastRequest?.httpBody)) as? [String: Any])
        XCTAssertEqual(Set(object.keys), ["protocol_version", "display_name"])
        XCTAssertEqual(object["display_name"] as? String, "New name")
        XCTAssertNil(object["device_label"])
    }

    func testPushRegistrationUsesWorkerDevicePathAndBody() async throws {
        let http = RecordingBrokerHTTPClient()
        http.response = BrokerPushRecipientResponse(protocolVersion: EncryptedEnvelope.protocolVersion, pairingID: "pair-1", deviceID: "ios-1", pushRecipientID: "recipient", state: "active", metadata: nil)
        let client = BrokerClient(baseURL: testServiceURL, http: http)

        _ = try await client.registerPushRecipient(pairingID: "pair-1", deviceID: "ios-1", pushRecipientID: "recipient", authorizationToken: "claim-token", idempotencyKey: "push-put-operation-1")

        XCTAssertEqual(http.lastRequest?.url?.path, "/v1/remote-companion/pairings/pair-1/devices/ios-1/push-registration")
        XCTAssertEqual(http.lastRequest?.value(forHTTPHeaderField: "Idempotency-Key"), "push-put-operation-1")
        let object = try XCTUnwrap(JSONSerialization.jsonObject(with: XCTUnwrap(http.lastRequest?.httpBody)) as? [String: Any])
        XCTAssertEqual(Set(object.keys), ["protocol_version", "push_recipient_id"])
        XCTAssertNil(object["device_id"])

        http.rawResponseData = Data("{}".utf8)
        try await client.deletePushRecipient(pairingID: "pair-1", deviceID: "ios-1", authorizationToken: "claim-token", idempotencyKey: "push-delete-operation-1")
        let deleteRequest = try XCTUnwrap(http.lastRequest)
        XCTAssertEqual(deleteRequest.httpMethod, "DELETE")
        XCTAssertEqual(deleteRequest.url?.path, "/v1/remote-companion/pairings/pair-1/devices/ios-1/push-registration")
        XCTAssertEqual(deleteRequest.value(forHTTPHeaderField: "Idempotency-Key"), "push-delete-operation-1")
        let deleteObject = try XCTUnwrap(JSONSerialization.jsonObject(with: XCTUnwrap(deleteRequest.httpBody)) as? [String: Any])
        XCTAssertEqual(Set(deleteObject.keys), ["protocol_version"])
        XCTAssertEqual(deleteObject["protocol_version"] as? String, EncryptedEnvelope.protocolVersion)
    }

    func testRevokeUsesVersionedIdempotentDeleteBody() async throws {
        let http = RecordingBrokerHTTPClient()
        http.rawResponseData = Data(#"{"protocol_version":"opl_remote_transport.v1","pairing_id":"pair-1","state":"revoking","revocation_receipt_id":"receipt-1","revocation_receipt_token":"receipt-token"}"#.utf8)
        let client = BrokerClient(baseURL: testServiceURL, http: http)

        let response = try await client.revoke(pairingID: "pair-1", authorizationToken: "claim-token", idempotencyKey: "revoke-operation-1")

        XCTAssertEqual(response.state, "revoking")
        let request = try XCTUnwrap(http.lastRequest)
        XCTAssertEqual(request.httpMethod, "DELETE")
        XCTAssertEqual(request.url?.path, "/v1/remote-companion/pairings/pair-1")
        XCTAssertEqual(request.value(forHTTPHeaderField: "Idempotency-Key"), "revoke-operation-1")
        XCTAssertFalse(try XCTUnwrap(request.value(forHTTPHeaderField: "Idempotency-Key")).isEmpty)
        let object = try XCTUnwrap(JSONSerialization.jsonObject(with: XCTUnwrap(request.httpBody)) as? [String: Any])
        XCTAssertEqual(Set(object.keys), ["protocol_version"])
        XCTAssertEqual(object["protocol_version"] as? String, EncryptedEnvelope.protocolVersion)
    }

    func testReleaseCohortResourceDecodesCanonicalFieldsAndRejectsDigestMismatch() throws {
        let data = Data(#"""
        {
          "environment": "validation",
          "cohort_id": "ably-validation-20260819",
          "protocol_version": "opl_remote_transport.v1",
          "provider": "ably",
          "service_origin": "https://validation.invalid",
          "config_summary": {
            "active_pair_limit": 20,
            "warning_threshold": 15,
            "pair_ttl_seconds": 300,
            "invitation_default_ttl_seconds": 259200,
            "invitation_max_ttl_seconds": 604800,
            "manual_code_max_attempts": 5,
            "jwt_max_ttl_seconds": 3600,
            "idempotency_response_ttl_seconds": 600,
            "clock_skew_seconds": 30
          },
          "config_digest": "sha256:721fce8b69d45bc311857fe774201427add86e038cf36243d80b3efa673a9718"
        }
        """#.utf8)

        let lock = try XCTUnwrap(ReleaseContentLock.fromCanonicalData(data))
        XCTAssertEqual(lock.environment, "validation")
        XCTAssertEqual(lock.cohort, "ably-validation-20260819")
        XCTAssertEqual(lock.protocolVersion, EncryptedEnvelope.protocolVersion)
        XCTAssertEqual(lock.provider, "ably")
        XCTAssertEqual(lock.serviceOrigin, "https://validation.invalid")
        XCTAssertEqual(lock.configDigest, "sha256:721fce8b69d45bc311857fe774201427add86e038cf36243d80b3efa673a9718")

        var object = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
        object["config_digest"] = "sha256:wrong"
        let tampered = try JSONSerialization.data(withJSONObject: object)
        XCTAssertNil(ReleaseContentLock.fromCanonicalData(tampered))
    }

    func testCredentialResponsesCarryOpaqueTransportPayload() async throws {
        let http = RecordingBrokerHTTPClient()
        let opaquePayload = #"{"transport_client_id":"ios-client","publish_channel":"pair/ios-to-desktop","subscribe_channel":"pair/desktop-to-ios","capability_token":"short-lived-capability"}"#
        http.response = BrokerCredentialResponse(
            protocolVersion: EncryptedEnvelope.protocolVersion,
            transportProvider: "ably",
            transportCredential: opaquePayload,
            keyEpoch: 4,
            credentialExpiresAt: Date().addingTimeInterval(300),
            pushRecipientID: "push-recipient",
            metadata: testMetadata()
        )
        let client = BrokerClient(baseURL: URL(string: "https://broker.example")!, http: http)
        let response = try await client.credentials(pairingID: "pair-1", deviceID: "ios-1", activeCredential: "claim-token")

        XCTAssertEqual(response.transportProvider, "ably")
        XCTAssertEqual(response.transportCredential, opaquePayload)
        XCTAssertEqual(response.keyEpoch, 4)
        XCTAssertEqual(response.pushRecipientID, "push-recipient")
        XCTAssertEqual(http.lastRequest?.value(forHTTPHeaderField: "Authorization"), "Bearer claim-token")
        let body = try XCTUnwrap(http.response.flatMap { try? WireJSON.encoder().encode(AnyEncodable($0)) })
        let object = try XCTUnwrap(JSONSerialization.jsonObject(with: body) as? [String: Any])
        XCTAssertEqual(object["transport_provider"] as? String, "ably")
        XCTAssertEqual(object["transport_credential"] as? String, opaquePayload)
        XCTAssertEqual(object["key_epoch"] as? Int, 4)
        XCTAssertNotNil(object["credential_expires_at"] as? String)
        XCTAssertNil(object["transport_client_id"])
        XCTAssertNil(object["publish_channel"])
        XCTAssertNil(object["subscribe_channel"])
        XCTAssertNil(object["capability_token"])
        XCTAssertNil(object["usersig"])
        XCTAssertNil(object["sdk_app_id"])
    }

    func testOpaqueCredentialUsesProviderWireKeysWithoutParallelFields() throws {
        let opaquePayload = #"{"transport_client_id":"ios-client","publish_channel":"pair/ios-to-desktop","subscribe_channel":"pair/desktop-to-ios","capability_token":"short-lived-capability"}"#
        let response = BrokerCredentialResponse(
            protocolVersion: EncryptedEnvelope.protocolVersion,
            transportProvider: "ably",
            transportCredential: opaquePayload,
            keyEpoch: 4,
            credentialExpiresAt: Date().addingTimeInterval(300),
            pushRecipientID: "push-recipient",
            metadata: testMetadata()
        )
        let encoded = try WireJSON.encoder().encode(response)
        let object = try XCTUnwrap(JSONSerialization.jsonObject(with: encoded) as? [String: Any])
        XCTAssertEqual(object["transport_credential"] as? String, opaquePayload)
        XCTAssertEqual(object["key_epoch"] as? Int, 4)
        XCTAssertEqual(object["push_recipient_id"] as? String, "push-recipient")
        XCTAssertNil(object["transport_client_id"])
        XCTAssertNil(object["publish_channel"])
        XCTAssertNil(object["subscribe_channel"])
        XCTAssertNil(object["channel_epoch"])
        XCTAssertNil(object["capability_token"])
        XCTAssertNil(object["usersig"])
        XCTAssertNil(object["push_business_id"])

        let opaqueObject = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(opaquePayload.utf8)) as? [String: Any])
        XCTAssertEqual(Set(opaqueObject.keys), ["transport_client_id", "publish_channel", "subscribe_channel", "capability_token"])

        let decoded = try WireJSON.decoder().decode(BrokerCredentialResponse.self, from: encoded)
        XCTAssertEqual(decoded.protocolVersion, response.protocolVersion)
        XCTAssertEqual(decoded.transportProvider, response.transportProvider)
        XCTAssertEqual(decoded.transportCredential, response.transportCredential)
        XCTAssertEqual(decoded.keyEpoch, response.keyEpoch)
        XCTAssertEqual(decoded.pushRecipientID, response.pushRecipientID)
        XCTAssertEqual(decoded.metadata, response.metadata)
        XCTAssertEqual(decoded.credentialExpiresAt.timeIntervalSince(response.credentialExpiresAt), 0, accuracy: 1.0)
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

    func testDeviceActivationCarriesOnlyProviderNeutralPeerFields() throws {
        let activation = DeviceActivation(
            deviceID: "ios-1",
            deviceLabel: "我的 iPhone",
            peerDeviceID: "desktop-1",
            peerDeviceLabel: "我的桌面",
            peerPublicKey: "peer-public-key"
        )
        let object = try XCTUnwrap(JSONSerialization.jsonObject(with: WireJSON.encoder().encode(activation)) as? [String: Any])
        XCTAssertEqual(Set(object.keys), [
            "device_id", "device_label", "peer_device_id", "peer_device_label",
            "peer_public_key",
        ])
        XCTAssertNil(object["device_credential"])
        XCTAssertNil(object["ios_public_key"])
    }

    func testDecoderAcceptsRFC3339DatesWithAndWithoutNanoseconds() throws {
        let nanosecondData = Data(#"{"protocol_version":"opl_remote_transport.v1","pairing_id":"pair-1","ios_claim_token":"token","state":"active","authentication_string":"AUTH","expires_at":"2026-08-17T02:03:04.123456789Z","metadata":{"environment":"test","cohort":"unit","protocol":"opl_remote_transport.v1","provider":"ably","service_origin":"https://broker.example","config_digest":"unit-test"}}"#.utf8)
        let nanosecondResponse = try WireJSON.decoder().decode(BrokerClaimResponse.self, from: nanosecondData)
        let nanosecondExpected = try XCTUnwrap(WireDate.parse("2026-08-17T02:03:04.123456789Z"))
        XCTAssertEqual(nanosecondResponse.expiresAt.timeIntervalSince(nanosecondExpected), 0, accuracy: 0.000001)

        let plainData = Data(#"{"protocol_version":"opl_remote_transport.v1","pairing_id":"pair-1","ios_claim_token":"token","state":"active","authentication_string":"AUTH","expires_at":"2026-08-17T10:03:04+08:00","metadata":{"environment":"test","cohort":"unit","protocol":"opl_remote_transport.v1","provider":"ably","service_origin":"https://broker.example","config_digest":"unit-test"}}"#.utf8)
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
            data = try WireJSON.encoder().encode(AnyEncodable(response ?? BrokerClaimResponse(protocolVersion: EncryptedEnvelope.protocolVersion, pairingID: "pair", iosClaimToken: "token", state: "claimed", authenticationString: "AUTH", expiresAt: Date().addingTimeInterval(300), metadata: testMetadata())))
        }
        return (data, HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!)
    }
}

private let testServiceURL = URL(string: "https://broker.example")!

private func testMetadata() -> CohortMetadata {
    CohortMetadata(
        environment: "test",
        cohort: "unit",
        protocolVersion: EncryptedEnvelope.protocolVersion,
        provider: "ably",
        serviceOrigin: testServiceURL.absoluteString,
        configDigest: "unit-test"
    )
}

private struct AnyEncodable: Encodable {
    private let encodeClosure: (Encoder) throws -> Void

    init(_ value: Encodable) {
        encodeClosure = { encoder in try value.encode(to: encoder) }
    }

    func encode(to encoder: Encoder) throws { try encodeClosure(encoder) }
}
