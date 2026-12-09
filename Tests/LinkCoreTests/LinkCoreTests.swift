import XCTest
@testable import LinkCore

final class LinkCoreTests: XCTestCase {
    func testDecodedEndpointIsRevalidatedBeforeRequest() throws {
        let endpoint = try Endpoint("http://127.0.0.1:8787/", allowLoopbackHTTP: true)
        XCTAssertEqual(endpoint.route("claim").absoluteString, "http://127.0.0.1:8787/api/link/claim")
        XCTAssertThrowsError(try endpoint.validated(allowLoopbackHTTP: false)) { error in
            XCTAssertEqual(error as? LinkError, .insecureEndpoint)
        }
        #if DEBUG
        let verified = try endpoint.validated(allowLoopbackHTTP: true)
        XCTAssertEqual(verified.url, endpoint.url)
        #else
        XCTAssertThrowsError(try endpoint.validated(allowLoopbackHTTP: true)) { error in
            XCTAssertEqual(error as? LinkError, .insecureEndpoint)
        }
        #endif

        let production = try Endpoint("https://link.medopl.com/")
        XCTAssertEqual(try production.validated().url, production.url)

        let decodedOrigin = try JSONDecoder().decode(
            RemoteServiceOrigin.self,
            from: Data(#"{"url":"http://127.0.0.1:8787/"}"#.utf8)
        )
        XCTAssertThrowsError(try decodedOrigin.validated()) { error in
            XCTAssertEqual(error as? LinkError, .insecureEndpoint)
        }
    }

    func testGatewayBFFParityRoutes() async throws {
        final class MemoryGatewayStore: GatewaySessionStore, @unchecked Sendable {
            var session: GatewaySession? = GatewaySession(
                profile: .init(id: "42", email: "user@example.test"),
                accessToken: "bff-access-token-value",
                refreshToken: "bff-refresh-token-value",
                expiresAt: nil
            )
            func loadGatewaySession() async throws -> GatewaySession? { session }
            func saveGatewaySession(_ session: GatewaySession) async throws { self.session = session }
            func removeGatewaySession() async throws { session = nil }
        }
        final class BFFURLProtocol: URLProtocol, @unchecked Sendable {
            static var handler: ((URLRequest) throws -> (Int, JSONValue))?
            override class func canInit(with request: URLRequest) -> Bool { true }
            override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
            override func startLoading() {
                do {
                    guard let handler = Self.handler else { throw LinkError.invalidResponse }
                    let (status, payload) = try handler(request)
                    let resp = HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: "HTTP/1.1", headerFields: ["Content-Type": "application/json"])!
                    client?.urlProtocol(self, didReceive: resp, cacheStoragePolicy: .notAllowed)
                    client?.urlProtocol(self, didLoad: try JSONEncoder().encode(payload))
                    client?.urlProtocolDidFinishLoading(self)
                } catch {
                    client?.urlProtocol(self, didFailWithError: error)
                }
            }
            override func stopLoading() {}
        }

        let cfg = URLSessionConfiguration.ephemeral
        cfg.protocolClasses = [BFFURLProtocol.self]
        let store = MemoryGatewayStore()
        let scope = RemoteWire.base64URL(Data(repeating: 9, count: 32))
        let hostID = "26fe3c55-eedc-40b5-bf07-5688fe9d3547"
        let clientID = "37fe3c55-eedc-40b5-bf07-5688fe9d3548"
        let hostKey = "NYBy1jZYgNGu6jKa35EhODhR7SGijjt16WXQ0s0WYlQ"
        defer { BFFURLProtocol.handler = nil }

        BFFURLProtocol.handler = { req in
            switch req.url?.absoluteString {
            case "https://cloud.medopl.com/api/v2/client/account-summary":
                return (200, .object([
                    "account": .object(["actorId": .string("42"), "email": .string("user@example.test")]),
                    "origins": .object(["cloud": .string("https://cloud.medopl.com")]),
                    "entitlements": .object([:])
                ]))
            case "https://cloud.medopl.com/api/v2/client/service-grant":
                return (200, .object([
                    "enabled": .bool(true), "actor_id": .string("42"), "service": .string("link_relay"),
                    "origin": .string(RemoteServiceOrigin.production), "grant_token": .string("grant.token.value.fixture"),
                    "expires_at": .string(ISO8601DateFormatter().string(from: Date().addingTimeInterval(300)))
                ]))
            case "https://link.medopl.com/api/v1/link/account/hosts":
                return (200, .object(["accountScope": .string(scope), "items": .array([
                    .object(["deviceId": .string(hostID), "name": .string("Studio Mac"), "platform": .string("darwin"), "identityKey": .string(hostKey), "online": .bool(true)])
                ])]))
            case "https://link.medopl.com/api/v1/link/account/enroll":
                return (200, .object([
                    "serverUrl": .string(RemoteServiceOrigin.production),
                    "accountScope": .string(scope),
                    "hostDeviceId": .string(hostID),
                    "accessToken": .string("relay-access-token-fixture"),
                    "refreshToken": .string("relay-refresh-token-fixture"),
                    "accessTokenExpiresAt": .number(4_000_000_000_000),
                    "refreshTokenExpiresAt": .number(4_000_003_600_000)
                ]))
            case "https://link.medopl.com/api/v1/link/account/session/\(clientID)":
                return (200, .object(["revoked": .bool(true)]))
            case "https://gateway.medopl.com/api/v1/auth/logout":
                return (200, .object(["code": .number(0), "data": .object([:])]))
            default:
                XCTFail("Unexpected URL \(String(describing: req.url))")
                return (404, .object([:]))
            }
        }

        let gateway = GatewayAccountClient(store: store, session: URLSession(configuration: cfg))
        let me = await gateway.performBFFRequest(method: "GET", path: "/api/auth/me")
        XCTAssertEqual(me.status, 200)
        XCTAssertTrue(String(decoding: me.data, as: UTF8.self).contains("user@example.test"))

        let summary = await gateway.performBFFRequest(method: "GET", path: "/api/account/summary")
        XCTAssertEqual(summary.status, 200)
        let summaryJSON = try RemoteWire.decode(summary.data)
        XCTAssertEqual(summaryJSON["relayOrigin"].string, "https://link.medopl.com")

        let hosts = await gateway.performBFFRequest(method: "GET", path: "/api/hosts")
        XCTAssertEqual(hosts.status, 200)
        XCTAssertTrue(String(decoding: hosts.data, as: UTF8.self).contains(hostID))

        let enrollBody = Data(#"{"hostDeviceId":"26fe3c55-eedc-40b5-bf07-5688fe9d3547","device":{"deviceId":"37fe3c55-eedc-40b5-bf07-5688fe9d3548","name":"iPhone","role":"client","platform":"ios","identityKey":"NYBy1jZYgNGu6jKa35EhODhR7SGijjt16WXQ0s0WYlQ","clientVersion":"0.5.0"}}"#.utf8)
        let enroll = await gateway.performBFFRequest(method: "POST", path: "/api/enroll", body: enrollBody)
        XCTAssertEqual(enroll.status, 200)
        XCTAssertTrue(String(decoding: enroll.data, as: UTF8.self).contains("relay-access-token-fixture"))

        let logout = await gateway.performBFFRequest(method: "POST", path: "/api/auth/logout", body: Data("{}".utf8))
        XCTAssertEqual(logout.status, 200)
        let afterLogout = await gateway.performBFFRequest(method: "GET", path: "/api/auth/me")
        XCTAssertEqual(afterLogout.status, 401)
    }

    func testAttachmentBoundAndBasename() throws {
        XCTAssertThrowsError(try Attachment(name: "too-big", mimeType: "image/png", data: Data(count: 10 * 1024 * 1024 + 1)))
        let file = try Attachment(name: "/tmp/photo.png", mimeType: "image/png", data: Data([1, 2]))
        XCTAssertEqual(file.name, "photo.png")
    }

    func testPushBindLinkValidationAndRejection() throws {
        let valid = "opllink://push-bind?endpoint=https%3A%2F%2Fstatus.medopl.com%2Fapi%2Fpush%2Fbind&token=secret-bind-token-1234&label=Prod"
        let parsed = try PushBindLink(valid)
        XCTAssertEqual(parsed.label, "Prod")
        XCTAssertEqual(parsed.endpointURL.host, "status.medopl.com")

        let insecure = "opllink://push-bind?endpoint=http%3A%2F%2Fstatus.medopl.com%2Fapi%2Fpush%2Fbind&token=secret-bind-token-1234"
        XCTAssertThrowsError(try PushBindLink(insecure)) { error in
            XCTAssertEqual(error as? LinkError, .insecureEndpoint)
        }
    }

    func testCanonicalHarnessAndHostPlatformInfo() {
        XCTAssertEqual(HarnessInfo.canonicalDisplayName(id: "codex", kind: "codex"), "Codex")
        XCTAssertEqual(HarnessInfo.canonicalDisplayName(id: "antigravity-cli", kind: "antigravity"), "Antigravity")
        XCTAssertEqual(HarnessInfo.canonicalDisplayName(id: "dsh", kind: "dsh"), "协作工作台")
        let mac = HostPlatformInfo.resolve(platform: "darwin", fallbackName: "Studio Mac")
        XCTAssertEqual(mac.kind, .darwin)
        XCTAssertEqual(mac.label, "Mac")
        XCTAssertEqual(HostPlatformInfo.resolve(platform: "android", fallbackName: "Pad").label, "Android 平板")
        XCTAssertEqual(HostPlatformInfo.resolve(platform: "cloud", fallbackName: "Workspace").label, "云端工作空间")
    }

    func testLegacyStorageHygieneRemovesRetiredCachesAndStaleShareFiles() throws {
        let fm = FileManager.default
        let root = fm.temporaryDirectory.appendingPathComponent("OPLLinkHygieneTest-\(UUID().uuidString)", isDirectory: true)
        let caches = root.appendingPathComponent("Caches", isDirectory: true)
        let temp = root.appendingPathComponent("tmp", isDirectory: true)
        defer { try? fm.removeItem(at: root) }

        let legacyCache = caches.appendingPathComponent("OPLLinkThreadCache/hostA", isDirectory: true)
        let activeCache = caches.appendingPathComponent("WebKit", isDirectory: true)
        try fm.createDirectory(at: legacyCache, withIntermediateDirectories: true)
        try fm.createDirectory(at: activeCache, withIntermediateDirectories: true)
        try Data("cached".utf8).write(to: legacyCache.appendingPathComponent("thread.json"))

        try fm.createDirectory(at: temp, withIntermediateDirectories: true)
        let legacyPart = temp.appendingPathComponent("LinkDownload-123.part")
        let legacyPreview = temp.appendingPathComponent("LinkPreview-456", isDirectory: true)
        try Data("part".utf8).write(to: legacyPart)
        try fm.createDirectory(at: legacyPreview, withIntermediateDirectories: true)

        let shareDir = temp.appendingPathComponent("opl-share", isDirectory: true)
        try fm.createDirectory(at: shareDir, withIntermediateDirectories: true)
        let staleShare = shareDir.appendingPathComponent("old-report.pdf")
        let freshShare = shareDir.appendingPathComponent("new-report.pdf")
        try Data("old".utf8).write(to: staleShare)
        try Data("new".utf8).write(to: freshShare)

        let now = Date()
        try fm.setAttributes([.modificationDate: now.addingTimeInterval(-7200)], ofItemAtPath: staleShare.path)
        try fm.setAttributes([.modificationDate: now.addingTimeInterval(-60)], ofItemAtPath: freshShare.path)

        LegacyStorageHygiene.sweep(cachesDirectory: caches, temporaryDirectory: temp, now: now, maxTempAge: 3600)

        XCTAssertFalse(fm.fileExists(atPath: caches.appendingPathComponent("OPLLinkThreadCache").path))
        XCTAssertTrue(fm.fileExists(atPath: activeCache.path))
        XCTAssertFalse(fm.fileExists(atPath: legacyPart.path))
        XCTAssertFalse(fm.fileExists(atPath: legacyPreview.path))
        XCTAssertFalse(fm.fileExists(atPath: staleShare.path))
        XCTAssertTrue(fm.fileExists(atPath: freshShare.path))
    }
}
