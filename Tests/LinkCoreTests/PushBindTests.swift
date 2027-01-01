import Foundation
import XCTest
@testable import LinkCore

private final class PushBindURLProtocol: URLProtocol, @unchecked Sendable {
    static var handler: ((URLRequest) throws -> (Int, Data))?

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        do {
            guard let handler = Self.handler else { throw LinkError.invalidResponse }
            let (status, data) = try handler(request)
            let response = HTTPURLResponse(
                url: request.url!,
                statusCode: status,
                httpVersion: "HTTP/1.1",
                headerFields: ["Content-Type": "application/json"]
            )!
            client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
            if !data.isEmpty {
                client?.urlProtocol(self, didLoad: data)
            }
            client?.urlProtocolDidFinishLoading(self)
        } catch {
            client?.urlProtocol(self, didFailWithError: error)
        }
    }

    override func stopLoading() {}
}

private actor MemoryGatewayStore: GatewaySessionStore {
    var session: GatewaySession?

    init(_ session: GatewaySession) {
        self.session = session
    }

    func loadGatewaySession() async throws -> GatewaySession? { session }
    func saveGatewaySession(_ session: GatewaySession) async throws { self.session = session }
    func removeGatewaySession() async throws { session = nil }
}

private actor MemoryPendingPushStore: PendingPushUnregisterStore {
    var items: [PendingPushUnregistration] = []
    func loadPendingPushUnregistrations() async -> [PendingPushUnregistration] { items }
    func savePendingPushUnregistrations(_ items: [PendingPushUnregistration]) async { self.items = items }
}

private func readBodyData(from request: URLRequest) -> Data {
    if let body = request.httpBody {
        return body
    }
    guard let stream = request.httpBodyStream else { return Data() }
    stream.open()
    defer { stream.close() }
    var data = Data()
    var buffer = [UInt8](repeating: 0, count: 1024)
    while stream.hasBytesAvailable {
        let count = stream.read(&buffer, maxLength: buffer.count)
        if count <= 0 { break }
        data.append(buffer, count: count)
    }
    return data
}

final class PushBindTests: XCTestCase {
    private func mockSession() -> URLSession {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [PushBindURLProtocol.self]
        return URLSession(configuration: config)
    }

    override func tearDown() {
        PushBindURLProtocol.handler = nil
    }

    func testPushBindLinkParsingAndValidation() throws {
        let raw = "opllink://push-bind?endpoint=https%3A%2F%2Fstatus.medopl.com%2Fapi%2Fpush-bind%2Fcomplete&token=qr-bind-secret-token-012345&label=OPL%20Status"
        let link = try PushBindLink(raw)
        XCTAssertEqual(link.endpointURL.absoluteString, "https://status.medopl.com/api/push-bind/complete")
        XCTAssertEqual(link.token, "qr-bind-secret-token-012345")
        XCTAssertEqual(link.label, "OPL Status")

        // Reject HTTP non-loopback endpoint
        XCTAssertThrowsError(try PushBindLink("opllink://push-bind?endpoint=http%3A%2F%2Fstatus.medopl.com%2Fapi%2Fpush-bind%2Fcomplete&token=qr-bind-secret-token-012345"))
        // Reject short token
        XCTAssertThrowsError(try PushBindLink("opllink://push-bind?endpoint=https%3A%2F%2Fstatus.medopl.com%2Fapi%2Fpush-bind%2Fcomplete&token=short"))
        // Reject unknown query param
        XCTAssertThrowsError(try PushBindLink("opllink://push-bind?endpoint=https%3A%2F%2Fstatus.medopl.com%2Fapi%2Fpush-bind%2Fcomplete&token=qr-bind-secret-token-012345&extra=1"))

        // Loopback HTTP allowed only with opt-in
        let local = try PushBindLink("opllink://push-bind?endpoint=http%3A%2F%2F127.0.0.1%3A8787%2Fapi%2Fpush-bind%2Fcomplete&token=qr-bind-secret-token-012345", allowLoopbackHTTP: true)
        XCTAssertEqual(local.label, "127.0.0.1")
    }

    func testPushBindClientCompleteAndExpiredTokenError() async throws {
        let link = try PushBindLink("opllink://push-bind?endpoint=https%3A%2F%2Fstatus.medopl.com%2Fapi%2Fpush-bind%2Fcomplete&token=qr-bind-secret-token-012345&label=OPL%20Status")
        let client = PushBindClient(session: mockSession())
        let pubKey = Data(repeating: 7, count: 32).base64EncodedString()
        let apnsToken = String(repeating: "ab", count: 32)

        PushBindURLProtocol.handler = { request in
            XCTAssertEqual(request.httpMethod, "POST")
            XCTAssertEqual(request.url?.absoluteString, "https://status.medopl.com/api/push-bind/complete")
            let decoded = try JSONDecoder().decode([String: JSONValue].self, from: readBodyData(from: request))
            XCTAssertEqual(decoded["token"]?.string, "qr-bind-secret-token-012345")
            XCTAssertEqual(decoded["deviceId"]?.string, "ios-device-1")
            XCTAssertEqual(decoded["name"]?.string, "iPhone 16 Pro")
            XCTAssertEqual(decoded["apnsToken"]?.string, apnsToken)
            XCTAssertEqual(decoded["publicKey"]?.string, pubKey)
            XCTAssertEqual(decoded["sandbox"]?.bool, true)
            let resp = try JSONEncoder().encode([
                "ok": JSONValue.bool(true),
                "id": .string("qr-ios-device-1"),
                "deviceName": .string("iPhone 16 Pro"),
                "label": .string("OPL Status")
            ])
            return (200, resp)
        }

        let result = try await client.complete(
            link: link,
            deviceID: "ios-device-1",
            deviceName: "iPhone 16 Pro",
            apnsToken: String(repeating: "AB", count: 32),
            publicKeyBase64: pubKey,
            sandbox: true
        )
        XCTAssertEqual(result, PushBindResult(id: "qr-ios-device-1", deviceName: "iPhone 16 Pro", label: "OPL Status"))

        // Expired token surfaces friendly error
        PushBindURLProtocol.handler = { _ in
            (401, Data(#"{"error":"bind_token_expired_or_invalid"}"#.utf8))
        }
        do {
            _ = try await client.complete(
                link: link,
                deviceID: "ios-device-1",
                deviceName: "iPhone 16 Pro",
                apnsToken: apnsToken,
                publicKeyBase64: pubKey,
                sandbox: false
            )
            XCTFail("Expected expired bind token error")
        } catch LinkError.server(let status, let code, _) {
            XCTAssertEqual(status, 401)
            XCTAssertEqual(code, "bind_token_expired_or_invalid")
        }
    }

    func testGatewayAccountPushDeviceRegisterRefreshAndUnregister() async throws {
        let store = MemoryGatewayStore(GatewaySession(
            profile: GatewayAccountProfile(id: "42", email: "user@example.test"),
            accessToken: "gw-access-token-initial",
            refreshToken: "gw-refresh-token-initial",
            expiresAt: Date().addingTimeInterval(3600)
        ))
        let pushURL = URL(string: "https://cloud.example.test/api/v2/client/push-devices")!
        let pendingStore = MemoryPendingPushStore()
        let client = GatewayAccountClient(store: store, session: mockSession(), pushDevicesURL: pushURL, pendingPushStore: pendingStore)
        _ = try await client.restore()

        var putAttempts = 0
        var seenMethods: [String] = []
        PushBindURLProtocol.handler = { request in
            seenMethods.append("\(request.httpMethod ?? "") \(request.url?.path ?? "")")
            if request.url?.path == "/api/v2/client/push-devices" && request.httpMethod == "PUT" {
                putAttempts += 1
                if putAttempts == 1 {
                    XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer gw-access-token-initial")
                    return (401, Data(#"{"error":"unauthorized"}"#.utf8))
                }
                XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer gw-access-token-refreshed")
                let body = try JSONDecoder().decode([String: JSONValue].self, from: readBodyData(from: request))
                XCTAssertEqual(body["device_id"]?.string, "iphone-uuid-1")
                XCTAssertEqual(body["sandbox"]?.bool, false)
                return (200, Data(#"{"device_id":"iphone-uuid-1"}"#.utf8))
            }
            if request.url?.path == "/api/v1/auth/refresh" && request.httpMethod == "POST" {
                return (200, Data(#"{"code":0,"data":{"access_token":"gw-access-token-refreshed","refresh_token":"gw-refresh-token-rotated","expires_in":3600}}"#.utf8))
            }
            if request.url?.path == "/api/v2/client/push-devices/iphone-uuid-1" && request.httpMethod == "DELETE" {
                XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer gw-access-token-refreshed")
                return (204, Data())
            }
            XCTFail("Unexpected request: \(request.httpMethod ?? "") \(request.url?.absoluteString ?? "")")
            return (500, Data())
        }

        let pubKey = Data(repeating: 9, count: 32).base64EncodedString()
        try await client.registerAccountPushDevice(
            deviceID: "iphone-uuid-1",
            name: "My iPhone",
            apnsToken: String(repeating: "ef", count: 32),
            publicKeyBase64: pubKey,
            sandbox: false
        )
        await client.unregisterAccountPushDevice(deviceID: "iphone-uuid-1")

        XCTAssertEqual(putAttempts, 2)
        XCTAssertTrue(seenMethods.contains("DELETE /api/v2/client/push-devices/iphone-uuid-1"))
    }

    func testLogoutUnregistersPushDeviceBeforeRevokingSessionAndProceedsOnTransportFailure() async throws {
        let store = MemoryGatewayStore(GatewaySession(
            profile: GatewayAccountProfile(id: "42", email: "user@example.test"),
            accessToken: "gw-active-token",
            refreshToken: "gw-refresh-token",
            expiresAt: Date().addingTimeInterval(3600)
        ))
        let pushURL = URL(string: "https://cloud.example.test/api/v2/client/push-devices")!
        let pendingStore = MemoryPendingPushStore()
        let client = GatewayAccountClient(store: store, session: mockSession(), pushDevicesURL: pushURL, pendingPushStore: pendingStore)
        _ = try await client.restore()

        var callOrder: [String] = []
        var sessionRevoked = false
        PushBindURLProtocol.handler = { request in
            let path = request.url?.path ?? ""
            let method = request.httpMethod ?? ""
            let auth = request.value(forHTTPHeaderField: "Authorization") ?? ""
            callOrder.append("\(method) \(path)")
            if method == "DELETE" && path == "/api/v2/client/push-devices/ios-dev-uuid-9" {
                XCTAssertFalse(sessionRevoked, "Push device unregister must execute while session token is still active")
                XCTAssertEqual(auth, "Bearer gw-active-token")
                return (204, Data())
            }
            if method == "POST" && path == "/api/v1/auth/logout" {
                sessionRevoked = true
                XCTAssertEqual(auth, "Bearer gw-active-token")
                return (200, Data(#"{"code":0}"#.utf8))
            }
            XCTFail("Unexpected request: \(method) \(path)")
            return (500, Data())
        }

        let reply = await client.performBFFRequest(
            method: "POST",
            path: "/api/auth/logout",
            body: nil,
            pushDeviceIDToUnregister: "ios-dev-uuid-9"
        )
        XCTAssertEqual(reply.status, 200)
        XCTAssertEqual(callOrder, [
            "DELETE /api/v2/client/push-devices/ios-dev-uuid-9",
            "POST /api/v1/auth/logout"
        ])
        let remaining = try await store.loadGatewaySession()
        XCTAssertNil(remaining)

        try await store.saveGatewaySession(GatewaySession(
            profile: GatewayAccountProfile(id: "42", email: "user@example.test"),
            accessToken: "gw-active-token-2",
            refreshToken: "gw-refresh-token-2",
            expiresAt: Date().addingTimeInterval(3600)
        ))
        _ = try await client.restore()
        callOrder.removeAll()
        PushBindURLProtocol.handler = { request in
            let path = request.url?.path ?? ""
            let method = request.httpMethod ?? ""
            callOrder.append("\(method) \(path)")
            if method == "DELETE" {
                throw URLError(.timedOut)
            }
            return (200, Data(#"{"code":0}"#.utf8))
        }
        let fallbackReply = await client.performBFFRequest(
            method: "POST",
            path: "/api/auth/logout",
            body: nil,
            pushDeviceIDToUnregister: "ios-dev-uuid-9"
        )
        XCTAssertEqual(fallbackReply.status, 200)
        XCTAssertEqual(callOrder, [
            "DELETE /api/v2/client/push-devices/ios-dev-uuid-9",
            "POST /api/v1/auth/logout"
        ])
        let afterFallback = try await store.loadGatewaySession()
        XCTAssertNil(afterFallback)
        let fallbackJSON = try JSONSerialization.jsonObject(with: fallbackReply.data) as? [String: Any]
        XCTAssertEqual(fallbackJSON?["pushUnregistered"] as? Bool, false)
        let queued = await pendingStore.loadPendingPushUnregistrations()
        XCTAssertEqual(queued, [PendingPushUnregistration(actorID: "42", deviceID: "ios-dev-uuid-9")])

        // Restoring the same account replays the queued push unregister and clears it.
        var replayed = false
        PushBindURLProtocol.handler = { request in
            if request.httpMethod == "DELETE" && request.url?.path == "/api/v2/client/push-devices/ios-dev-uuid-9" {
                replayed = true
                return (204, Data())
            }
            XCTFail("Unexpected request: \(request.httpMethod ?? "") \(request.url?.path ?? "")")
            return (500, Data())
        }
        try await store.saveGatewaySession(GatewaySession(
            profile: GatewayAccountProfile(id: "42", email: "user@example.test"),
            accessToken: "gw-active-token-3",
            refreshToken: "gw-refresh-token-3",
            expiresAt: Date().addingTimeInterval(3600)
        ))
        _ = try await client.restore()
        XCTAssertTrue(replayed)
        let remainingPending = await pendingStore.loadPendingPushUnregistrations()
        XCTAssertTrue(remainingPending.isEmpty)
    }

    func testLogoutRefreshesExpiredTokenBeforeDeletingPushDevice() async throws {
        let store = MemoryGatewayStore(GatewaySession(
            profile: GatewayAccountProfile(id: "42", email: "user@example.test"),
            accessToken: "gw-stale-token",
            refreshToken: "gw-refresh-token",
            expiresAt: Date().addingTimeInterval(3600)
        ))
        let pushURL = URL(string: "https://cloud.example.test/api/v2/client/push-devices")!
        let pendingStore = MemoryPendingPushUnregisterStoreForTest()
        let client = GatewayAccountClient(store: store, session: mockSession(), pushDevicesURL: pushURL, pendingPushStore: pendingStore)
        _ = try await client.restore()

        var sequence: [String] = []
        PushBindURLProtocol.handler = { request in
            let method = request.httpMethod ?? ""
            let path = request.url?.path ?? ""
            let auth = request.value(forHTTPHeaderField: "Authorization") ?? ""
            sequence.append("\(method) \(path) [\(auth)]")
            if method == "DELETE" && path == "/api/v2/client/push-devices/ios-dev-401" {
                return auth == "Bearer gw-stale-token"
                    ? (401, Data(#"{"error":"unauthorized"}"#.utf8))
                    : (204, Data())
            }
            if method == "POST" && path == "/api/v1/auth/refresh" {
                return (200, Data(#"{"code":0,"data":{"access_token":"gw-renewed-token-1","refresh_token":"gw-refresh-token-2","expires_in":3600}}"#.utf8))
            }
            if method == "POST" && path == "/api/v1/auth/logout" {
                return (200, Data(#"{"code":0}"#.utf8))
            }
            XCTFail("Unexpected request: \(method) \(path)")
            return (500, Data())
        }
        let reply = await client.performBFFRequest(
            method: "POST",
            path: "/api/auth/logout",
            body: nil,
            pushDeviceIDToUnregister: "ios-dev-401"
        )
        XCTAssertEqual(reply.status, 200)
        let body = try JSONSerialization.jsonObject(with: reply.data) as? [String: Any]
        XCTAssertEqual(body?["pushUnregistered"] as? Bool, true)
        XCTAssertEqual(sequence, [
            "DELETE /api/v2/client/push-devices/ios-dev-401 [Bearer gw-stale-token]",
            "POST /api/v1/auth/refresh []",
            "DELETE /api/v2/client/push-devices/ios-dev-401 [Bearer gw-renewed-token-1]",
            "POST /api/v1/auth/logout [Bearer gw-renewed-token-1]"
        ])
        let pending = await pendingStore.loadPendingPushUnregistrations()
        XCTAssertTrue(pending.isEmpty)
    }
}

private typealias MemoryPendingPushUnregisterStoreForTest = MemoryPendingPushStore
