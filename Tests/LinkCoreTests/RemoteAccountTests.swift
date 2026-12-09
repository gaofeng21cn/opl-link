import XCTest
@testable import LinkCore

private enum TestStoreError: Error { case locked }
private struct GatewayCredentialFixture: GatewaySessionStore {
    func loadGatewaySession() async throws -> GatewaySession? {
        GatewaySession(profile: .init(id: "42", email: "iphone@example.test"),
                       accessToken: "gateway-access-fixture", refreshToken: "gateway-refresh-fixture", expiresAt: nil)
    }
    func saveGatewaySession(_ session: GatewaySession) async throws {}
    func removeGatewaySession() async throws {}
}
private final class CredentialMemory: RemoteCredentialStore, @unchecked Sendable {
    private let lock = NSLock()
    private var value: RemoteAccount?
    let rejectSave: Bool
    init(_ value: RemoteAccount? = nil, rejectSave: Bool = false) { self.value = value; self.rejectSave = rejectSave }
    var snapshot: RemoteAccount? { lock.withLock { value } }
    func loadAccount(key: String) async -> RemoteAccount? { snapshot }
    func saveAccount(_ account: RemoteAccount, key: String) async throws {
        if rejectSave { throw TestStoreError.locked }
        lock.withLock { value = account }
    }
    func removeAccount(key: String) async { lock.withLock { value = nil } }
}
private final class AccountURLProtocol: URLProtocol, @unchecked Sendable {
    static var handler: ((URLRequest) throws -> (Int, JSONValue))?
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        do {
            guard let handler = Self.handler else { throw LinkError.invalidResponse }
            let (status, value) = try handler(request)
            let response = HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: "HTTP/1.1", headerFields: ["Content-Type": "application/json"])!
            client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: try JSONEncoder().encode(value)); client?.urlProtocolDidFinishLoading(self)
        } catch { client?.urlProtocol(self, didFailWithError: error) }
    }
    override func stopLoading() {}
}
final class RemoteAccountTests: XCTestCase {
    private var peer: RemotePeer { get throws { RemotePeer(origin: try RemoteServiceOrigin(RemoteServiceOrigin.production), accountScope: RemoteWire.base64URL(Data(repeating: 3, count: 32)), hostDeviceID: "26fe3c55-eedc-40b5-bf07-5688fe9d3547", hostIdentityKey: "NYBy1jZYgNGu6jKa35EhODhR7SGijjt16WXQ0s0WYlQ") } }
    private func session() -> URLSession { let config = URLSessionConfiguration.ephemeral; config.protocolClasses = [AccountURLProtocol.self]; return URLSession(configuration: config) }
    private func pair(expired: Bool = false) -> JSONValue {
        let now = Date().timeIntervalSince1970 * 1000
        return .object(["accessToken": .string("access-token-public-test-value"), "refreshToken": .string("refresh-token-public-test-value"), "accessTokenExpiresAt": .number((now + (expired ? -1 : 3600000)).rounded()), "refreshTokenExpiresAt": .number((now + 7200000).rounded())])
    }
    override func tearDown() { AccountURLProtocol.handler = nil }

    func testGatewayHostDiscoveryUsesCloudGrantAndReusesIt() async throws {
        let client = GatewayAccountClient(store: GatewayCredentialFixture(), session: session())
        let target = try peer
        var exchanges = 0
        AccountURLProtocol.handler = { request in
            switch request.url?.absoluteString {
            case "https://cloud.medopl.com/api/v2/client/service-grant":
                exchanges += 1
                XCTAssertEqual(request.httpMethod, "POST")
                XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer gateway-access-fixture")
                return (200, .object([
                    "enabled": .bool(true), "actor_id": .string("42"), "service": .string("link_relay"),
                    "origin": .string(RemoteServiceOrigin.production), "grant_token": .string("fixture.link.service-grant"),
                    "expires_at": .string(ISO8601DateFormatter().string(from: Date().addingTimeInterval(300)))
                ]))
            case "https://link.medopl.com/api/v1/link/account/hosts":
                XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer fixture.link.service-grant")
                return (200, .object(["accountScope": .string(target.accountScope), "items": .array([
                    .object(["deviceId": .string(target.hostDeviceID), "name": .string("Studio Mac"), "platform": .string("darwin"), "identityKey": .string(target.hostIdentityKey), "online": .bool(true)])
                ])]))
            default:
                XCTFail("Unexpected credential destination")
                throw LinkError.invalidResponse
            }
        }
        _ = try await client.restore()
        let firstHosts = try await client.hosts()
        XCTAssertEqual(firstHosts.first?.platform, "darwin")
        XCTAssertEqual(firstHosts.first?.resolvedPlatform.label, "Mac")
        _ = try await client.hosts()
        XCTAssertEqual(exchanges, 1)
    }

    func testCloudDenialCannotFallBackToGatewayCredentialsAtRelay() async throws {
        let client = GatewayAccountClient(store: GatewayCredentialFixture(), session: session())
        AccountURLProtocol.handler = { request in
            XCTAssertEqual(request.url?.host, "cloud.medopl.com")
            return (403, .object(["error": .string("service_not_entitled")]))
        }
        _ = try await client.restore()
        do {
            _ = try await client.hosts()
            XCTFail("An account denied by Cloud must not discover computers")
        } catch LinkError.server(let status, let code, _) {
            XCTAssertEqual(status, 403)
            XCTAssertEqual(code, "service_not_entitled")
        }
    }

    func testUnconfiguredCloudCatalogUsesLegacyRelayDuringTransition() async throws {
        let client = GatewayAccountClient(store: GatewayCredentialFixture(), session: session())
        let target = try peer
        for status in [404, 503] {
            AccountURLProtocol.handler = { request in
                switch request.url?.host {
                case "cloud.medopl.com":
                    return (status, .object(["error": .string(status == 404 ? "unknown_service" : "unavailable")]))
                case "link.medopl.com":
                    XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer gateway-access-fixture")
                    return (200, .object(["accountScope": .string(target.accountScope), "items": .array([])]))
                default:
                    XCTFail("Unexpected credential destination")
                    throw LinkError.invalidResponse
                }
            }
            _ = try await client.restore()
            let hosts = try await client.hosts()
            XCTAssertTrue(hosts.isEmpty)
        }
        AccountURLProtocol.handler = { request in
            switch request.url?.host {
            case "cloud.medopl.com":
                throw URLError(.timedOut)
            case "link.medopl.com":
                XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer gateway-access-fixture")
                return (200, .object(["accountScope": .string(target.accountScope), "items": .array([])]))
            default:
                XCTFail("Unexpected credential destination")
                throw LinkError.invalidResponse
            }
        }
        _ = try await client.restore()
        let timeoutHosts = try await client.hosts()
        XCTAssertTrue(timeoutHosts.isEmpty)
    }

    func testClosedRelayCannotCreateAWebSocketOnInvalidatedSession() async throws {
        var initial = RemoteAccount()
        initial.credentials = try RemoteCredentials(pair())
        let target = try peer, store = CredentialMemory(initial)
        let session = session()
        let accounts = RemoteAccountSession(peer: target, store: store, session: session)
        let relay = RelayTransport(peer: target, accounts: accounts, session: session)
        await relay.close()
        session.invalidateAndCancel()
        do {
            _ = try await relay.sessionEpoch()
            XCTFail("A permanently closed transport must reject late work")
        } catch {
            XCTAssertEqual(error as? LinkError, .disconnected)
        }
    }
    func testIdentityMustPersistBeforeEnrollmentCanReachNetwork() async throws {
        let store = CredentialMemory(rejectSave: true)
        AccountURLProtocol.handler = { _ in XCTFail("A locked Keychain must prevent enrollment"); throw LinkError.invalidResponse }
        let accounts = try RemoteAccountSession(peer: peer, store: store, session: session())
        do { try await accounts.enroll(token: "public-test-enrollment", name: "Test phone"); XCTFail("Expected Keychain error") }
        catch is TestStoreError { }
        XCTAssertNil(store.snapshot)
    }
    func testRefreshedCredentialMustPersistBeforeUse() async throws {
        var initial = RemoteAccount(); initial.credentials = try RemoteCredentials(pair(expired: true))
        let store = CredentialMemory(initial, rejectSave: true), tokens = pair(), target = try peer
        AccountURLProtocol.handler = { request in
            XCTAssertEqual(request.url?.path, "/api/v1/auth/refresh")
            XCTAssertEqual(request.value(forHTTPHeaderField: "X-OPL-Account"), target.accountScope)
            return (200, tokens)
        }
        let accounts = RemoteAccountSession(peer: target, store: store, session: session())
        do { _ = try await accounts.authorizedIdentity(); XCTFail("Unpersisted refresh must not become usable") }
        catch is TestStoreError { }
        XCTAssertEqual(store.snapshot, initial)
    }
    func testOnlyConfirmedEnrollmentReplacesExplicitlyRevokedIdentity() async throws {
        let old = RemoteAccount(), store = CredentialMemory(old), target = try peer
        var calls = 0
        var response = pair().object!; response["serverUrl"] = .string(RemoteServiceOrigin.production); response["accountScope"] = .string(target.accountScope); response["hostDeviceId"] = .string(target.hostDeviceID)
        let enrolled = JSONValue.object(response)
        AccountURLProtocol.handler = { request in
            calls += 1
            if calls == 1 { return (403, .object(["error": .object(["code": .string("DEVICE_REVOKED"), "message": .string("revoked")])])) }
            XCTAssertNotEqual(store.snapshot?.deviceID, old.deviceID)
            XCTAssertNil(store.snapshot?.credentials, "The replacement identity is saved before its enrollment response exists")
            return (200, enrolled)
        }
        let accounts = RemoteAccountSession(peer: target, store: store, session: session())
        try await accounts.enroll(token: "fresh-user-confirmed-qr", name: "Test phone")
        XCTAssertEqual(calls, 2); XCTAssertNotNil(store.snapshot?.credentials)
    }
    func testHostGrantKeyAndQRRejectMixedOrigin() throws {
        let first = try peer, second = RemotePeer(origin: first.origin, accountScope: first.accountScope, hostDeviceID: "another-host", hostIdentityKey: first.hostIdentityKey)
        XCTAssertNotEqual(first.accountKey, second.accountKey)
        var parts = URLComponents(); parts.scheme = "opllink"; parts.host = "pair"
        parts.queryItems = [URLQueryItem(name: "serverUrl", value: RemoteServiceOrigin.production), URLQueryItem(name: "accountScope", value: first.accountScope), URLQueryItem(name: "hostDeviceId", value: first.hostDeviceID), URLQueryItem(name: "hostIdentityKey", value: first.hostIdentityKey), URLQueryItem(name: "enrollmentToken", value: "public-test-enrollment"), URLQueryItem(name: "code", value: "public-test-claim-secret"), URLQueryItem(name: "expiresAt", value: String(Int(Date().timeIntervalSince1970 * 1000) + 120000))]
        XCTAssertEqual(try PairingLink(parts.string!).remote, first)
        parts.queryItems!.append(URLQueryItem(name: "endpoint", value: "https://untrusted.test"))
        XCTAssertThrowsError(try PairingLink(parts.string!))
        XCTAssertThrowsError(try RemoteServiceOrigin("https://untrusted.test"))
    }
    func testRelayFailureAfterConfirmedLocalRevokeStillClearsHostContext() async throws {
        var initial = RemoteAccount(); initial.credentials = try RemoteCredentials(pair())
        let store = CredentialMemory(initial), target = try peer
        AccountURLProtocol.handler = { request in
            XCTAssertEqual(request.httpMethod, "DELETE")
            XCTAssertEqual(request.url?.path, "/api/v1/link/devices/" + initial.deviceID)
            XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer access-token-public-test-value")
            return (503, .object(["error": .object(["code": .string("UNAVAILABLE")])]))
        }
        let accounts = RemoteAccountSession(peer: target, store: store, session: session())
        await accounts.removeGrantAfterLocalConfirmation()
        XCTAssertNil(store.snapshot)
    }
    func testIceUsesAuthorizedScopedUpstreamConnectionQuery() async throws {
        var initial = RemoteAccount(); initial.credentials = try RemoteCredentials(pair())
        let target = try peer, store = CredentialMemory(initial)
        AccountURLProtocol.handler = { request in
            XCTAssertEqual(request.httpMethod, "GET")
            XCTAssertEqual(request.url?.path, "/api/v1/turn/credentials")
            XCTAssertEqual(URLComponents(url: request.url!, resolvingAgainstBaseURL: false)?.queryItems, [URLQueryItem(name: "connection_id", value: "exact-connection-id")])
            XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer access-token-public-test-value")
            XCTAssertEqual(request.value(forHTTPHeaderField: "X-OPL-Account"), target.accountScope)
            XCTAssertEqual(request.timeoutInterval, 10)
            return (200, .object(["iceServers": .array([.object(["urls": .string("stun:stun.cloudflare.com:3478")])])]))
        }
        let accounts = RemoteAccountSession(peer: target, store: store, session: session())
        let servers = try await accounts.iceServers(connectionID: "exact-connection-id")
        XCTAssertEqual(servers.first?.urls, ["stun:stun.cloudflare.com:3478"])
    }

    func testOidcPkceSignInAndFailOpenAccountSummary() async throws {
        let store = GatewayCredentialFixture()
        final class EmptyStore: GatewaySessionStore, @unchecked Sendable {
            var saved: GatewaySession?
            func loadGatewaySession() async throws -> GatewaySession? { saved }
            func saveGatewaySession(_ session: GatewaySession) async throws { saved = session }
            func removeGatewaySession() async throws { saved = nil }
        }
        let oidcStore = EmptyStore()
        let authReq = try GatewayAccountClient.beginOidcAuthorization()
        XCTAssertEqual(authReq.callbackScheme, "opllink")
        XCTAssertTrue(authReq.authorizeURL.absoluteString.contains("code_challenge_method=S256"))
        AccountURLProtocol.handler = { request in
            switch request.url?.absoluteString {
            case "https://cloud.medopl.com/oauth2/token":
                return (200, .object([
                    "access_token": .string("oidc-access-token-fixture-value"),
                    "refresh_token": .string("oidc-refresh-token-fixture-value"),
                    "expires_in": .number(900)
                ]))
            case "https://cloud.medopl.com/oauth2/userinfo":
                XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer oidc-access-token-fixture-value")
                return (200, .object(["sub": .string("99"), "email": .string("oidc@example.test")]))
            case "https://cloud.medopl.com/api/v2/client/account-summary":
                return (200, .object([
                    "account": .object(["actorId": .string("99"), "email": .string("oidc@example.test"), "name": .string("Owner"), "role": .string("owner")]),
                    "origins": .object(["cloud": .string("https://cloud.medopl.com"), "gateway": .string("https://gateway.medopl.com"), "link": .string("https://link.medopl.com"), "status": .string("https://status.medopl.com")]),
                    "entitlements": .object([
                        "linkRemote": .object(["available": .bool(true), "enabled": .bool(true)]),
                        "linkRelay": .object(["available": .bool(true), "enabled": .bool(true), "turnEnabled": .bool(true)])
                    ])
                ]))
            default:
                XCTFail("Unexpected URL \(String(describing: request.url))")
                throw LinkError.invalidResponse
            }
        }
        let client = GatewayAccountClient(store: oidcStore, session: session())
        let callbackURL = URL(string: "opllink://oauth/callback?code=sample-code&state=\(authReq.state)")!
        let profile = try await client.completeOidcSignIn(callbackURL: callbackURL, request: authReq)
        XCTAssertEqual(profile, GatewayAccountProfile(id: "99", email: "oidc@example.test"))
        let summary = await client.accountSummary()
        XCTAssertEqual(summary?.email, "oidc@example.test")
        XCTAssertEqual(summary?.displayName, "Owner")
        XCTAssertEqual(summary?.origins.link, URL(string: "https://link.medopl.com")!)
        XCTAssertEqual(summary?.relayDataEnabled, true)

        let failOpenClient = GatewayAccountClient(store: store, session: session())
        _ = try await failOpenClient.restore()
        AccountURLProtocol.handler = { _ in (503, .object(["error": .string("down")])) }
        let degraded = await failOpenClient.accountSummary()
        XCTAssertEqual(degraded?.email, "iphone@example.test")
        XCTAssertEqual(degraded?.origins.cloud, URL(string: "https://cloud.medopl.com")!)
    }
}
