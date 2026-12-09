import Foundation

public struct GatewayAccountProfile: Codable, Equatable, Sendable {
    public let id: String
    public let email: String
    public init(id: String, email: String) {
        self.id = id
        self.email = email
    }
}

public enum GatewayLoginResult: Equatable, Sendable {
    case signedIn(GatewayAccountProfile)
    case verificationRequired
}

public struct GatewaySession: Codable, Sendable {
    let profile: GatewayAccountProfile
    let accessToken: String
    let refreshToken: String
    let expiresAt: Date?
}

public protocol GatewaySessionStore: Sendable {
    func loadGatewaySession() async throws -> GatewaySession?
    func saveGatewaySession(_ session: GatewaySession) async throws
    func removeGatewaySession() async throws
}

public struct GatewayHost: Identifiable, Equatable, Sendable {
    public var id: String { peer.hostDeviceID }
    public let name: String
    public let platform: String?
    public let online: Bool
    public let lastSeenAt: Double?
    public let peer: RemotePeer
    public var displayName: String { Connection.displayName(for: name) }
    public var resolvedPlatform: HostPlatformInfo { HostPlatformInfo.resolve(platform: platform, fallbackName: displayName) }
    public init(name: String, platform: String? = nil, online: Bool, lastSeenAt: Double?, peer: RemotePeer) {
        self.name = name
        self.platform = platform
        self.online = online
        self.lastSeenAt = lastSeenAt
        self.peer = peer
    }
}

/// The fixed OPL Cloud endpoint exchanges the Gateway session for a Link Relay grant.
/// Business requests still use a scoped per-host connection over Noise.
public actor GatewayAccountClient {
    static let gateway = URL(string: "https://gateway.medopl.com/")!
    private static let cloudGrantURL = URL(string: "https://cloud.medopl.com/api/v2/client/service-grant")!
    private static let cloudPushDevicesURL = URL(string: "https://cloud.medopl.com/api/v2/client/push-devices")!
    private let origin: RemoteServiceOrigin
    private let store: any GatewaySessionStore
    private let session: URLSession
    private let pushDevicesURL: URL
    private var current: GatewaySession?
    private var pendingVerification: String?
    private var generation = UUID()
    private var signingOut = false
    private var renewal: Task<GatewaySession, Error>?
    private var enrollments: Set<String> = []
    private var relayGrant: (token: String, expiresAt: Date)?

    public init(store: any GatewaySessionStore) {
        self.init(store: store, session: LinkAPI.makeSession(NoRedirectDelegate()))
    }

    init(store: any GatewaySessionStore, session: URLSession, pushDevicesURL: URL = GatewayAccountClient.cloudPushDevicesURL) {
        self.store = store
        self.session = session
        self.pushDevicesURL = pushDevicesURL
        origin = try! RemoteServiceOrigin(RemoteServiceOrigin.production)
    }

    deinit { session.invalidateAndCancel() }

    public func restore() async throws -> GatewayAccountProfile? {
        let attempt = generation
        if let current { return current.profile }
        let saved = try await store.loadGatewaySession()
        try check(attempt)
        current = saved
        return saved?.profile
    }

    public func login(email: String, password: String) async throws -> GatewayLoginResult {
        guard !signingOut, current == nil else { throw Self.signInFailure("请先退出当前 OPL Cloud 账号。") }
        let attempt = UUID()
        generation = attempt
        pendingVerification = nil
        let value = try await gatewayRequest("auth/login", method: "POST", body: .object([
            "email": .string(email.trimmingCharacters(in: .whitespacesAndNewlines)), "password": .string(password)
        ]), signingIn: true)
        try check(attempt)
        if value["requires_2fa"].bool == true {
            guard let token = value["temp_token"].string, (1...8192).contains(token.utf8.count) else { throw LinkError.invalidResponse }
            pendingVerification = token
            return .verificationRequired
        }
        return .signedIn(try await finishLogin(value, attempt: attempt))
    }

    public func verify(code: String) async throws -> GatewayAccountProfile {
        guard !signingOut, let pendingVerification else { throw Self.signInFailure("请重新登录 OPL Cloud 账号。") }
        let attempt = generation
        let value = try await gatewayRequest("auth/login/2fa", method: "POST", body: .object([
            "temp_token": .string(pendingVerification), "totp_code": .string(code)
        ]), signingIn: true)
        return try await finishLogin(value, attempt: attempt)
    }

    public func hosts() async throws -> [GatewayHost] {
        let attempt = generation
        let value = try await exchange("link/account/hosts", attempt: attempt)
        guard let scope = value["accountScope"].string, try RemoteWire.unbase64URL(scope).count == 32,
              case .array(let entries) = value["items"] else { throw LinkError.invalidResponse }
        var identities = Set<String>()
        return try entries.map { entry in
            guard let id = entry["deviceId"].string, UUID(uuidString: id) != nil, identities.insert(id).inserted,
                  let name = entry["name"].string, !name.isEmpty, name.utf8.count <= 320,
                  let key = entry["identityKey"].string, try RemoteWire.unbase64URL(key).count == 32,
                  let online = entry["online"].bool else { throw LinkError.invalidResponse }
            let peer = RemotePeer(origin: origin, accountScope: scope, hostDeviceID: id, hostIdentityKey: key, gatewayEnrollment: true)
            return GatewayHost(name: name, platform: entry["platform"].string, online: online, lastSeenAt: entry["lastSeenAt"].number, peer: peer)
        }
    }

    public func connect(to host: GatewayHost, deviceName: String, store: any RemoteCredentialStore, previous: Connection? = nil) async throws -> Connection {
        guard let profile = current?.profile else { throw Self.sessionExpired }
        let attempt = generation
        let peer = host.peer
        guard enrollments.insert(peer.accountKey).inserted else { throw LinkError.disconnected }
        defer { enrollments.remove(peer.accountKey) }
        var identity = try await store.loadAccount(key: peer.accountKey) ?? RemoteAccount()
        try check(attempt)
        if let knownKey = identity.pinnedHostKey, knownKey != peer.hostIdentityKey { throw LinkError.identityChanged }
        if previous?.remote?.hostDeviceID == peer.hostDeviceID, previous?.remote?.hostIdentityKey != peer.hostIdentityKey { throw LinkError.identityChanged }
        identity.pinnedHostKey = peer.hostIdentityKey
        // Save the stable identity before enrollment so cancellation cannot mint a replacement on retry.
        try await store.saveAccount(identity, key: peer.accountKey)
        let value = try await exchange("link/account/enroll", method: "POST", body: .object([
            "hostDeviceId": .string(peer.hostDeviceID), "device": try identity.descriptor(name: deviceName)
        ]), attempt: attempt, scope: peer.accountScope, reconcileResult: true)
        guard value["serverUrl"].string == RemoteServiceOrigin.production,
              value["accountScope"].string == peer.accountScope,
              value["hostDeviceId"].string == peer.hostDeviceID else { throw LinkError.identityChanged }
        identity.credentials = try RemoteCredentials(value)
        try await store.saveAccount(identity, key: peer.accountKey)
        do {
            try check(attempt)
            let client = try LinkAPI(accountPeer: peer, store: store)
            do {
                let connection = try await client.claimAccount(profile.id, deviceName: deviceName)
                try check(attempt)
                await client.close()
                return connection
            } catch {
                await client.close()
                throw error
            }
        } catch is CancellationError {
            await endLinkSession(peer, store: store)
            throw CancellationError()
        }
    }

    public func signOut(connections: [Connection], store remoteStore: any RemoteCredentialStore) async throws {
        guard !signingOut else { return }
        signingOut = true
        defer { signingOut = false }
        let previous = current
        generation = UUID()
        current = nil
        relayGrant = nil
        pendingVerification = nil
        renewal?.cancel()
        renewal = nil
        try await store.removeGatewaySession()
        await withTaskGroup(of: Void.self) { group in
            for connection in connections where connection.gatewayAccountID == previous?.profile.id {
                if let peer = connection.remote, peer.gatewayEnrollment == true {
                    group.addTask { await self.endLinkSession(peer, store: remoteStore) }
                }
            }
            if let previous {
                group.addTask {
                    _ = try? await self.gatewayRequest("auth/logout", method: "POST", body: .object([
                        "refresh_token": .string(previous.refreshToken)
                    ]), bearer: previous.accessToken)
                }
            }
        }
    }

    private func endLinkSession(_ peer: RemotePeer, store: any RemoteCredentialStore) async {
        guard var account = try? await store.loadAccount(key: peer.accountKey), account.credentials != nil else { return }
        let scoped = RemoteAccountSession(peer: peer, store: store, session: session)
        if let authorized = try? await scoped.authorizedIdentity(), let access = authorized.credentials?.accessToken {
            _ = try? await request(origin.url, path: "link/account/session/" + account.deviceID, method: "DELETE", token: access, scope: peer.accountScope)
        }
        account.credentials = nil
        try? await store.saveAccount(account, key: peer.accountKey)
    }

    private func finishLogin(_ value: JSONValue, attempt: UUID) async throws -> GatewayAccountProfile {
        try check(attempt)
        let access = try Self.token(value["access_token"])
        let identity = try await gatewayRequest("auth/me", bearer: access)
        let id = try RemoteWire.integer(identity["id"], minimum: 1)
        guard identity["status"].string == "active", let email = identity["email"].string,
              !email.isEmpty, ["user", "admin"].contains(identity["role"].string ?? "") else { throw Self.sessionExpired }
        let profile = GatewayAccountProfile(id: String(id), email: email)
        let next = try Self.credentials(value, profile: profile)
        try check(attempt)
        try await store.saveGatewaySession(next)
        try check(attempt)
        current = next
        pendingVerification = nil
        return profile
    }

    private func exchange(_ path: String, method: String = "GET", body: JSONValue? = nil, attempt: UUID, scope: String? = nil, reconcileResult: Bool = false) async throws -> JSONValue {
        guard let current else { throw Self.sessionExpired }
        try check(attempt)
        let token = try await linkGrant(for: current, attempt: attempt)
        try check(attempt)
        let value = try await request(origin.url, path: path, method: method, body: body, token: token, scope: scope)
        if !reconcileResult { try check(attempt) }
        return value
    }

    private func linkGrant(for session: GatewaySession, attempt: UUID) async throws -> String {
        if let relayGrant, relayGrant.expiresAt.timeIntervalSinceNow > 30 { return relayGrant.token }
        let active = try await validSession(session, attempt: attempt)
        let value: JSONValue?
        do {
            value = try await requestLinkGrant(accessToken: active.accessToken)
        } catch LinkError.server(401, _, _) {
            let fresh = try await refresh(active, attempt: attempt)
            do { value = try await requestLinkGrant(accessToken: fresh.accessToken) }
            catch LinkError.server(401, _, _) { throw Self.sessionExpired }
        }
        try check(attempt)
        guard let value else {
            // The managed Relay accepts legacy clients until the Cloud catalog entry goes live.
            return current?.accessToken ?? active.accessToken
        }
        guard value["service"].string == "link_relay", value["enabled"].bool == true,
              value["actor_id"].string == session.profile.id, value["origin"].string == RemoteServiceOrigin.production,
              let expiration = value["expires_at"].string,
              let expiresAt = ISO8601DateFormatter().date(from: expiration), expiresAt > Date() else {
            throw LinkError.invalidResponse
        }
        let token = try Self.token(value["grant_token"])
        relayGrant = (token, expiresAt)
        return token
    }

    private func requestLinkGrant(accessToken: String) async throws -> JSONValue? {
        do {
            return try await request(Self.cloudGrantURL, method: "POST", body: .object([
                "service": .string("link_relay"), "scope": .string("device:enroll")
            ]), token: accessToken)
        } catch let error as LinkError {
            switch error {
            case .server(401, _, _):
                throw error
            case .server(403, _, _):
                throw LinkError.server(403, "service_not_entitled", "此 OPL 账号尚未开通 OPL Link 远程访问。")
            case .server(let status, _, _) where (400..<500).contains(status) && status != 404 && status != 408 && status != 429:
                throw error
            default:
                return nil
            }
        } catch is CancellationError {
            throw CancellationError()
        } catch {
            return nil
        }
    }

    private func validSession(_ session: GatewaySession, attempt: UUID) async throws -> GatewaySession {
        if let expiresAt = session.expiresAt, expiresAt.timeIntervalSinceNow < 60 {
            return try await refresh(session, attempt: attempt)
        }
        return session
    }

    private func refresh(_ expired: GatewaySession, attempt: UUID) async throws -> GatewaySession {
        try check(attempt)
        if let current, current.accessToken != expired.accessToken { return current }
        if let renewal { return try await renewal.value }
        let task = Task {
            let value = try await gatewayRequest("auth/refresh", method: "POST", body: .object(["refresh_token": .string(expired.refreshToken)]))
            let next = try Self.credentials(value, profile: expired.profile)
            try check(attempt)
            try await store.saveGatewaySession(next)
            try check(attempt)
            current = next
            return next
        }
        renewal = task
        defer { if generation == attempt { renewal = nil } }
        return try await task.value
    }

    private func check(_ attempt: UUID) throws {
        try Task.checkCancellation()
        guard generation == attempt, !signingOut else { throw CancellationError() }
    }

    private func gatewayRequest(_ path: String, method: String = "GET", body: JSONValue? = nil, bearer: String? = nil, signingIn: Bool = false) async throws -> JSONValue {
        let envelope: JSONValue
        do { envelope = try await request(Self.gateway, path: path, method: method, body: body, token: bearer) }
        catch LinkError.server(let status, _, _) where (400...499).contains(status) && status != 429 {
            if signingIn { throw Self.signInFailure(path.hasSuffix("2fa") ? "验证码无效，请确认后重试。" : "无法登录 OPL Cloud，请核对账号、密码和登录验证要求。") }
            throw Self.sessionExpired
        }
        guard envelope["code"].number == 0, let body = envelope["data"].object else { throw LinkError.invalidResponse }
        return .object(body)
    }

    private func request(_ base: URL, path: String, method: String, body: JSONValue? = nil, token: String? = nil, scope: String? = nil) async throws -> JSONValue {
        try await request(base.appendingPathComponent("api/v1/" + path), method: method, body: body, token: token, scope: scope)
    }

    private func request(_ url: URL, method: String, body: JSONValue? = nil, token: String? = nil, scope: String? = nil) async throws -> JSONValue {
        var request = URLRequest(url: url)
        request.httpMethod = method
        request.timeoutInterval = 12
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        if let token { request.setValue("Bearer " + token, forHTTPHeaderField: "Authorization") }
        if let scope { request.setValue(scope, forHTTPHeaderField: "X-OPL-Account") }
        if let body {
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try JSONEncoder().encode(body)
        }
        let data: Data
        let response: URLResponse
        do { (data, response) = try await session.data(for: request) }
        catch { throw LinkError.normalizeTransportError(error) }
        guard let http = response as? HTTPURLResponse else { throw LinkError.invalidResponse }
        guard (200...299).contains(http.statusCode) else {
            let value = try? RemoteWire.decode(data, maximum: 64 * 1024)
            let code = value?["error"]["code"].string ?? value?["error"].string ?? "service_error"
            if code == "HOST_OFFLINE" { throw LinkError.hostOffline }
            let message = code == "DEVICE_REVOKED" ? "当前手机的连接授权已撤销。" : "连接服务暂时无法完成请求，请稍后再试。"
            throw LinkError.server(http.statusCode, code, message)
        }
        if http.statusCode == 204 && data.isEmpty {
            return .object([:])
        }
        return try RemoteWire.decode(data, maximum: 256 * 1024)
    }

    public func registerAccountPushDevice(
        deviceID: String,
        name: String,
        apnsToken: String,
        publicKeyBase64: String,
        sandbox: Bool
    ) async throws {
        guard !signingOut, var sessionState = current else { return }
        let attempt = generation
        sessionState = try await validSession(sessionState, attempt: attempt)
        let body: JSONValue = .object([
            "device_id": .string(deviceID),
            "name": .string(name),
            "apns_token": .string(apnsToken.lowercased()),
            "public_key": .string(publicKeyBase64),
            "sandbox": .bool(sandbox)
        ])
        do {
            _ = try await request(pushDevicesURL, method: "PUT", body: body, token: sessionState.accessToken)
        } catch LinkError.server(401, _, _) {
            let renewed = try await refresh(sessionState, attempt: attempt)
            _ = try await request(pushDevicesURL, method: "PUT", body: body, token: renewed.accessToken)
        }
    }

    public func unregisterAccountPushDevice(deviceID: String) async {
        guard let sessionState = current else { return }
        let cleanID = deviceID.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !cleanID.isEmpty else { return }
        let targetURL = pushDevicesURL.appendingPathComponent(cleanID)
        _ = try? await request(targetURL, method: "DELETE", token: sessionState.accessToken)
    }

    private static func credentials(_ value: JSONValue, profile: GatewayAccountProfile) throws -> GatewaySession {
        let expiresAt = value["expires_in"].number.flatMap { duration in
            duration.isFinite && duration > 0 ? Date().addingTimeInterval(duration) : nil
        }
        return try GatewaySession(profile: profile, accessToken: token(value["access_token"]),
                                  refreshToken: token(value["refresh_token"]), expiresAt: expiresAt)
    }

    private static func token(_ value: JSONValue) throws -> String {
        guard let token = value.string, (16...8192).contains(token.utf8.count),
              token.utf8.allSatisfy({ (33...126).contains($0) }) else { throw LinkError.invalidResponse }
        return token
    }

    private static func signInFailure(_ message: String) -> LinkError { .server(400, "gateway_login_failed", message) }
    private static var sessionExpired: LinkError { .server(401, "gateway_session_expired", "OPL 账号登录已失效，请重新登录。") }
}
