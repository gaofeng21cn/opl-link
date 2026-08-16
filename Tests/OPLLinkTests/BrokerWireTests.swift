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

    func testClaimRequestUsesCanonicalPathAndLowerSnakeBody() async throws {
        let http = RecordingBrokerHTTPClient()
        http.response = BrokerClaimResponse(protocolVersion: EncryptedEnvelope.protocolVersion, pairingID: "pair-1", iosClaimToken: "claim-token", state: "awaiting_desktop_confirmation", authenticationString: "MANGO-ORBIT", expiresAt: Date().addingTimeInterval(300))
        let client = BrokerClient(baseURL: URL(string: "https://broker.example")!, http: http)
        let qr = PairingQRCode(brokerURL: URL(string: "https://broker.example")!, pairingID: "pair-1", claimSecret: "claim", desktopPublicKey: Base64URL.encode(Data(repeating: 8, count: 32)), expiresAt: Date().addingTimeInterval(300))
        _ = try await client.claim(qr: qr, iosDeviceID: "ios-1", iosDeviceLabel: "我的 iPhone", iosPublicKey: "ios-public")

        let request = try XCTUnwrap(http.lastRequest)
        XCTAssertEqual(request.httpMethod, "POST")
        XCTAssertEqual(request.url?.path, "/v1/remote-companion/pairings/claim")
        XCTAssertNotNil(request.value(forHTTPHeaderField: "Idempotency-Key"))
        let body = try XCTUnwrap(request.httpBody)
        let object = try XCTUnwrap(JSONSerialization.jsonObject(with: body) as? [String: Any])
        XCTAssertEqual(Set(object.keys), ["protocol_version", "pairing_id", "claim_secret_or_manual_code", "ios_device_id", "ios_device_label", "ios_public_key"])
        XCTAssertNil(request.value(forHTTPHeaderField: "Authorization"))
    }
}

private final class RecordingBrokerHTTPClient: BrokerHTTPClient {
    var lastRequest: URLRequest?
    var response: Encodable?

    func data(for request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        lastRequest = request
        let data = try WireJSON.encoder().encode(AnyEncodable(response ?? BrokerClaimResponse(protocolVersion: EncryptedEnvelope.protocolVersion, pairingID: "pair", iosClaimToken: "token", state: "claimed", authenticationString: "AUTH", expiresAt: Date().addingTimeInterval(300))))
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
