import Foundation
import Crypto

public struct GatewayAccountProfile: Codable, Equatable, Sendable {
    public let id: String
    public let email: String
    public init(id: String, email: String) {
        self.id = id
        self.email = email
    }
}

public struct GatewayEcosystemOrigins: Equatable, Codable, Sendable {
    public let cloud: URL
    public let gateway: URL
    public let link: URL
    public let status: URL

    public init(cloud: URL, gateway: URL, link: URL, status: URL) {
        self.cloud = cloud
        self.gateway = gateway
        self.link = link
        self.status = status
    }

    public static let production = GatewayEcosystemOrigins(
        cloud: URL(string: "https://cloud.medopl.com")!,
        gateway: URL(string: "https://gateway.medopl.com")!,
        link: URL(string: "https://link.medopl.com")!,
        status: URL(string: "https://status.medopl.com")!
    )
}

public struct GatewayAccountSummary: Equatable, Sendable {
    public let email: String
    public let displayName: String?
    public let role: String?
    public let balanceUSD: Double?
    public let quotaRemainingUSD: Double?
    public let availableGroupCount: Int?
    public let linkServiceEnabled: Bool?
    public let relayDataEnabled: Bool?
    public let turnEnabled: Bool?
    public let origins: GatewayEcosystemOrigins

    public init(
        email: String,
        displayName: String? = nil,
        role: String? = nil,
        balanceUSD: Double? = nil,
        quotaRemainingUSD: Double? = nil,
        availableGroupCount: Int? = nil,
        linkServiceEnabled: Bool? = nil,
        relayDataEnabled: Bool? = nil,
        turnEnabled: Bool? = nil,
        origins: GatewayEcosystemOrigins = .production
    ) {
        self.email = email
        self.displayName = displayName
        self.role = role
        self.balanceUSD = balanceUSD
        self.quotaRemainingUSD = quotaRemainingUSD
        self.availableGroupCount = availableGroupCount
        self.linkServiceEnabled = linkServiceEnabled
        self.relayDataEnabled = relayDataEnabled
        self.turnEnabled = turnEnabled
        self.origins = origins
    }
}

public struct GatewayOidcAuthRequest: Equatable, Sendable {
    public let authorizeURL: URL
    public let callbackScheme: String
    public let redirectURI: String
    public let state: String
    public let codeVerifier: String
    public let clientID: String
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
    let authKind: String?

    init(profile: GatewayAccountProfile, accessToken: String, refreshToken: String, expiresAt: Date?, authKind: String? = nil) {
        self.profile = profile
        self.accessToken = accessToken
        self.refreshToken = refreshToken
        self.expiresAt = expiresAt
        self.authKind = authKind
    }
}

public struct PendingPushUnregistration: Codable, Equatable, Sendable {
    public let actorID: String?
    public let deviceID: String
    public init(actorID: String?, deviceID: String) {
        self.actorID = actorID
        self.deviceID = deviceID
    }
}

public protocol PendingPushUnregisterStore: Sendable {
    func loadPendingPushUnregistrations() async -> [PendingPushUnregistration]
    func savePendingPushUnregistrations(_ items: [PendingPushUnregistration]) async
}

public actor UserDefaultsPendingPushUnregisterStore: PendingPushUnregisterStore {
    private let key = "opl.link.pending_push_unregistrations.v1"
    public init() {}
    public func loadPendingPushUnregistrations() async -> [PendingPushUnregistration] {
        guard let data = UserDefaults.standard.data(forKey: key),
              let decoded = try? JSONDecoder().decode([PendingPushUnregistration].self, from: data) else {
            return []
        }
        return decoded
    }
    public func savePendingPushUnregistrations(_ items: [PendingPushUnregistration]) async {
        if items.isEmpty {
            UserDefaults.standard.removeObject(forKey: key)
        } else if let encoded = try? JSONEncoder().encode(items) {
            UserDefaults.standard.set(encoded, forKey: key)
        }
    }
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

public struct GatewayBFFResponse: Sendable {
    public let status: Int
    public let data: Data

    public init(status: Int, data: Data) {
        self.status = status
        self.data = data
    }
}

/// The fixed OPL Cloud endpoint exchanges the Gateway session for a Link Relay grant.
/// Business requests still use a scoped per-host connection over Noise.
public actor GatewayAccountClient {
    static let gateway = URL(string: "https://gateway.medopl.com/")!
    private static let cloudGrantURL = URL(string: "https://cloud.medopl.com/api/v2/client/service-grant")!
    private static let cloudSummaryURL = URL(string: "https://cloud.medopl.com/api/v2/client/account-summary")!
    private static let cloudPushDevicesURL = URL(string: "https://cloud.medopl.com/api/v2/client/push-devices")!
    private static let oidcAuthorizeURL = URL(string: "https://cloud.medopl.com/oauth2/authorize")!
    private static let oidcTokenURL = URL(string: "https://cloud.medopl.com/oauth2/token")!
    private static let oidcUserInfoURL = URL(string: "https://cloud.medopl.com/oauth2/userinfo")!
    public static let defaultOidcClientID = "opl-link-ios"
    public static let defaultOidcRedirectURI = "opllink://oauth/callback"
    private let origin: RemoteServiceOrigin
    private let store: any GatewaySessionStore
    private let session: URLSession
    private let pushDevicesURL: URL
    private let accountSummaryURL: URL
    private let oidcTokenEndpoint: URL
    private let pendingPushStore: any PendingPushUnregisterStore
    private var current: GatewaySession?
    private var pendingVerification: String?
    private var generation = UUID()
    private var signingOut = false
    private var renewal: Task<GatewaySession, Error>?
    private var enrollments: Set<String> = []
    private var relayGrant: (token: String, expiresAt: Date)?

    public init(store: any GatewaySessionStore) {
        self.init(
            store: store,
            session: Connection.makeNoRedirectSession(NoRedirectDelegate()),
            pendingPushStore: UserDefaultsPendingPushUnregisterStore()
        )
    }

    init(
        store: any GatewaySessionStore,
        session: URLSession,
        pushDevicesURL: URL = GatewayAccountClient.cloudPushDevicesURL,
        accountSummaryURL: URL = GatewayAccountClient.cloudSummaryURL,
        oidcTokenEndpoint: URL = GatewayAccountClient.oidcTokenURL,
        pendingPushStore: any PendingPushUnregisterStore = UserDefaultsPendingPushUnregisterStore()
    ) {
        self.store = store
        self.session = session
        self.pushDevicesURL = pushDevicesURL
        self.accountSummaryURL = accountSummaryURL
        self.oidcTokenEndpoint = oidcTokenEndpoint
        self.pendingPushStore = pendingPushStore
        origin = try! RemoteServiceOrigin(RemoteServiceOrigin.production)
    }

    public static func beginOidcAuthorization(
        clientID: String = defaultOidcClientID,
        redirectURI: String = defaultOidcRedirectURI,
        authorizeEndpoint: URL? = nil
    ) throws -> GatewayOidcAuthRequest {
        var stateBytes = Data(count: 24)
        let stateStatus = stateBytes.withUnsafeMutableBytes { SecRandomCopyBytes(kSecRandomDefault, 24, $0.baseAddress!) }
        var verifierBytes = Data(count: 32)
        let verifierStatus = verifierBytes.withUnsafeMutableBytes { SecRandomCopyBytes(kSecRandomDefault, 32, $0.baseAddress!) }
        guard stateStatus == errSecSuccess, verifierStatus == errSecSuccess else {
            throw Self.signInFailure("无法生成安全登录状态，请稍后重试。")
        }
        let state = RemoteWire.base64URL(stateBytes)
        let codeVerifier = RemoteWire.base64URL(verifierBytes)
        let challenge = RemoteWire.base64URL(Data(SHA256.hash(data: Data(codeVerifier.utf8))))
        guard var components = URLComponents(url: authorizeEndpoint ?? oidcAuthorizeURL, resolvingAgainstBaseURL: false),
              let callbackScheme = URL(string: redirectURI)?.scheme else {
            throw LinkError.invalidEndpoint
        }
        components.queryItems = [
            URLQueryItem(name: "response_type", value: "code"),
            URLQueryItem(name: "client_id", value: clientID),
            URLQueryItem(name: "redirect_uri", value: redirectURI),
            URLQueryItem(name: "scope", value: "openid profile email offline_access"),
            URLQueryItem(name: "state", value: state),
            URLQueryItem(name: "code_challenge", value: challenge),
            URLQueryItem(name: "code_challenge_method", value: "S256")
        ]
        guard let url = components.url else { throw LinkError.invalidEndpoint }
        return GatewayOidcAuthRequest(
            authorizeURL: url,
            callbackScheme: callbackScheme,
            redirectURI: redirectURI,
            state: state,
            codeVerifier: codeVerifier,
            clientID: clientID
        )
    }

    public func completeOidcSignIn(
        callbackURL: URL,
        request authReq: GatewayOidcAuthRequest,
        tokenEndpoint: URL? = nil,
        userInfoEndpoint: URL? = nil
    ) async throws -> GatewayAccountProfile {
        guard !signingOut, current == nil else { throw Self.signInFailure("请先退出当前 OPL Cloud 账号。") }
        guard let components = URLComponents(url: callbackURL, resolvingAgainstBaseURL: false) else {
            throw Self.signInFailure("登录回调链接无效，请重试。")
        }
        let items = components.queryItems ?? []
        if let errCode = items.first(where: { $0.name == "error" })?.value, !errCode.isEmpty {
            throw Self.signInFailure("已取消 OPL Cloud 登录授权。")
        }
        guard let code = items.first(where: { $0.name == "code" })?.value, !code.isEmpty,
              let state = items.first(where: { $0.name == "state" })?.value, state == authReq.state else {
            throw Self.signInFailure("登录状态校验失败，请重新发起登录。")
        }
        let attempt = UUID()
        generation = attempt
        pendingVerification = nil
        let tokenURL = tokenEndpoint ?? oidcTokenEndpoint
        let tokenValue = try await postForm(tokenURL, params: [
            ("grant_type", "authorization_code"),
            ("code", code),
            ("redirect_uri", authReq.redirectURI),
            ("client_id", authReq.clientID),
            ("code_verifier", authReq.codeVerifier)
        ])
        try check(attempt)
        let access = try Self.token(tokenValue["access_token"])
        let refreshTok = (try? Self.token(tokenValue["refresh_token"])) ?? ""
        let expiresAt = tokenValue["expires_in"].number.flatMap { duration in
            duration.isFinite && duration > 0 ? Date().addingTimeInterval(duration) : nil
        }
        let userInfo = try await request(userInfoEndpoint ?? Self.oidcUserInfoURL, method: "GET", token: access)
        try check(attempt)
        guard let actorID = userInfo["sub"].string?.trimmingCharacters(in: .whitespacesAndNewlines), !actorID.isEmpty,
              let email = userInfo["email"].string?.trimmingCharacters(in: .whitespacesAndNewlines), !email.isEmpty else {
            throw Self.signInFailure("未能获取 OPL Cloud 账号邮箱，请确认账号已激活。")
        }
        let profile = GatewayAccountProfile(id: actorID, email: email)
        let next = GatewaySession(profile: profile, accessToken: access, refreshToken: refreshTok, expiresAt: expiresAt, authKind: "oidc")
        try await store.saveGatewaySession(next)
        try check(attempt)
        current = next
        await flushPendingPushUnregistrations()
        return profile
    }

    public func accountSummary() async -> GatewayAccountSummary? {
        guard let sessionState = current else { return nil }
        let attempt = generation
        let active = (try? await validSession(sessionState, attempt: attempt)) ?? sessionState

        let cloudData = try? await request(accountSummaryURL, method: "GET", token: active.accessToken)
        let origins = Self.parseEcosystemOrigins(cloudData?["origins"])
        let rawAccount = cloudData?["account"]
        let entitlements = cloudData?["entitlements"]
        let linkServiceEnabled = entitlements?["linkRemote"]["enabled"].bool
        let relayDataEnabled = entitlements?["linkRelay"]["enabled"].bool
            ?? cloudData?["oplLimits"]["relay_data_enabled"].bool
        let turnEnabled = entitlements?["linkRelay"]["turnEnabled"].bool
            ?? cloudData?["oplLimits"]["turn_enabled"].bool

        var displayName = rawAccount?["name"].string?.trimmingCharacters(in: .whitespacesAndNewlines)
        if displayName?.isEmpty == true { displayName = nil }
        var role = rawAccount?["role"].string?.trimmingCharacters(in: .whitespacesAndNewlines)
        if role?.isEmpty == true { role = nil }
        var balanceUSD: Double?
        var quotaRemainingUSD: Double?
        var availableGroupCount: Int?

        if active.authKind != "oidc" {
            if let profileResp = try? await gatewayRequest("user/profile", method: "GET", bearer: active.accessToken) {
                if displayName == nil {
                    let name = profileResp["name"].string?.trimmingCharacters(in: .whitespacesAndNewlines)
                    displayName = (name?.isEmpty == false) ? name : nil
                }
                balanceUSD = profileResp["balance"].number
                quotaRemainingUSD = profileResp["quota_remaining"].number ?? profileResp["quota"].number
            }
            if let statsResp = try? await gatewayRequest("usage/dashboard/stats", method: "GET", bearer: active.accessToken) {
                if balanceUSD == nil { balanceUSD = statsResp["balance"].number }
                if quotaRemainingUSD == nil { quotaRemainingUSD = statsResp["quota_remaining"].number }
            }
            if let groupsResp = try? await gatewayRequest("groups/available", method: "GET", bearer: active.accessToken) {
                let items = groupsResp["items"].array
                if !items.isEmpty { availableGroupCount = items.count }
                else if !groupsResp.array.isEmpty { availableGroupCount = groupsResp.array.count }
            }
        }

        let summaryEmail = rawAccount?["email"].string?.trimmingCharacters(in: .whitespacesAndNewlines)
        return GatewayAccountSummary(
            email: (summaryEmail?.isEmpty == false ? summaryEmail : nil) ?? active.profile.email,
            displayName: displayName,
            role: role,
            balanceUSD: balanceUSD,
            quotaRemainingUSD: quotaRemainingUSD,
            availableGroupCount: availableGroupCount,
            linkServiceEnabled: linkServiceEnabled,
            relayDataEnabled: relayDataEnabled,
            turnEnabled: turnEnabled,
            origins: origins
        )
    }

    deinit { session.invalidateAndCancel() }

    public func restore() async throws -> GatewayAccountProfile? {
        let attempt = generation
        if let current { return current.profile }
        let saved = try await store.loadGatewaySession()
        try check(attempt)
        current = saved
        if saved != nil {
            await flushPendingPushUnregistrations()
        }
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

    public func performBFFRequest(
        method: String,
        path: String,
        body: Data? = nil,
        pushDeviceIDToUnregister: String? = nil
    ) async -> GatewayBFFResponse {
        let cleanMethod = method.uppercased()
        let cleanPath = path.split(separator: "?", maxSplits: 1, omittingEmptySubsequences: false).first.map(String.init) ?? path
        do {
            if cleanMethod == "POST" && cleanPath == "/api/auth/logout" {
                var pushUnregistered = true
                if let rawPushID = pushDeviceIDToUnregister?.trimmingCharacters(in: .whitespacesAndNewlines),
                   !rawPushID.isEmpty {
                    if current == nil {
                        _ = try? await restore()
                    }
                    pushUnregistered = await unregisterAccountPushDevice(deviceID: rawPushID)
                }
                if let body, !body.isEmpty,
                   let obj = try? JSONSerialization.jsonObject(with: body) as? [String: Any],
                   let deviceId = obj["clientDeviceId"] as? String,
                   let scope = obj["accountScope"] as? String,
                   let token = obj["accessToken"] as? String,
                   !deviceId.isEmpty, !scope.isEmpty, !token.isEmpty {
                    _ = try? await request(origin.url, path: "link/account/session/" + deviceId, method: "DELETE", token: token, scope: scope)
                }
                let previous = current
                generation = UUID()
                current = nil
                relayGrant = nil
                pendingVerification = nil
                renewal?.cancel()
                renewal = nil
                try? await store.removeGatewaySession()
                if let previous, !previous.refreshToken.isEmpty {
                    _ = try? await gatewayRequest("auth/logout", method: "POST", body: .object([
                        "refresh_token": .string(previous.refreshToken)
                    ]), bearer: previous.accessToken)
                }
                return Self.bffJSON(200, ["signedIn": false, "pushUnregistered": pushUnregistered])
            }

            if cleanMethod == "POST" && cleanPath == "/api/session/revoke" {
                guard let body,
                      let obj = try? JSONSerialization.jsonObject(with: body) as? [String: Any],
                      let deviceId = obj["clientDeviceId"] as? String, UUID(uuidString: deviceId) != nil,
                      let scope = obj["accountScope"] as? String, (try? RemoteWire.unbase64URL(scope).count) == 32,
                      let token = obj["accessToken"] as? String, (16...8192).contains(token.utf8.count) else {
                    return Self.bffJSON(400, ["error": "invalid_revocation"])
                }
                do {
                    _ = try await request(origin.url, path: "link/account/session/" + deviceId, method: "DELETE", token: token, scope: scope)
                    return Self.bffJSON(200, ["revoked": true])
                } catch LinkError.server(let status, let code, let message) {
                    return Self.bffJSON(status, ["error": code, "message": message])
                }
            }

            if current == nil {
                _ = try? await restore()
            }
            guard let sessionState = current else {
                return Self.bffJSON(401, ["error": "session_required"])
            }

            if cleanMethod == "GET" && cleanPath == "/api/auth/me" {
                return Self.bffJSON(200, [
                    "signedIn": true,
                    "email": sessionState.profile.email,
                    "relayOrigin": RemoteServiceOrigin.production
                ])
            }

            if cleanMethod == "GET" && cleanPath == "/api/account/summary" {
                let attempt = generation
                let active = (try? await validSession(sessionState, attempt: attempt)) ?? sessionState
                var rawData: Data?
                var rawStatus = 500
                if let (data, status) = await fetchRawJSON(url: accountSummaryURL, token: active.accessToken) {
                    if status == 401, let renewed = try? await refresh(active, attempt: attempt),
                       let retry = await fetchRawJSON(url: accountSummaryURL, token: renewed.accessToken) {
                        rawData = retry.0
                        rawStatus = retry.1
                    } else {
                        rawData = data
                        rawStatus = status
                    }
                }
                if (200...299).contains(rawStatus), let rawData,
                   var dict = (try? JSONSerialization.jsonObject(with: rawData)) as? [String: Any],
                   dict["account"] != nil {
                    dict["relayOrigin"] = RemoteServiceOrigin.production
                    if let normalized = try? JSONSerialization.data(withJSONObject: dict, options: [.withoutEscapingSlashes]) {
                        return GatewayBFFResponse(status: 200, data: normalized)
                    }
                }
                return Self.bffJSON(200, Self.fallbackAccountSummaryDict(for: active.profile))
            }

            if cleanMethod == "GET" && cleanPath == "/api/hosts" {
                let attempt = generation
                let value = try await exchange("link/account/hosts", attempt: attempt)
                guard let scope = value["accountScope"].string, try RemoteWire.unbase64URL(scope).count == 32,
                      case .array(let entries) = value["items"] else {
                    return Self.bffJSON(502, ["error": "invalid_relay_directory"])
                }
                let items: [[String: Any]] = entries.compactMap { entry in
                    guard let id = entry["deviceId"].string, UUID(uuidString: id) != nil,
                          let name = entry["name"].string,
                          let key = entry["identityKey"].string, (try? RemoteWire.unbase64URL(key).count) == 32,
                          let online = entry["online"].bool else { return nil }
                    var item: [String: Any] = [
                        "deviceId": id,
                        "name": name,
                        "identityKey": key,
                        "online": online
                    ]
                    if let platform = entry["platform"].string?.trimmingCharacters(in: .whitespacesAndNewlines), !platform.isEmpty {
                        item["platform"] = platform
                    }
                    item["lastSeenAt"] = entry["lastSeenAt"].number ?? NSNull()
                    return item
                }
                return Self.bffJSON(200, [
                    "accountScope": scope,
                    "relayOrigin": RemoteServiceOrigin.production,
                    "items": items
                ])
            }

            if cleanMethod == "POST" && cleanPath == "/api/enroll" {
                guard let body,
                      let payload = try? RemoteWire.decode(body, maximum: 64 * 1024),
                      let hostDeviceId = payload["hostDeviceId"].string, UUID(uuidString: hostDeviceId) != nil,
                      case .object = payload["device"],
                      let clientDeviceId = payload["device"]["deviceId"].string, UUID(uuidString: clientDeviceId) != nil else {
                    return Self.bffJSON(400, ["error": "invalid_enrollment"])
                }
                let attempt = generation
                let value = try await exchange("link/account/enroll", method: "POST", body: payload, attempt: attempt)
                guard value["serverUrl"].string == RemoteServiceOrigin.production,
                      value["hostDeviceId"].string == hostDeviceId,
                      let accountScope = value["accountScope"].string, (try? RemoteWire.unbase64URL(accountScope).count) == 32 else {
                    return Self.bffJSON(502, ["error": "invalid_relay_enrollment"])
                }
                let creds = try RemoteCredentials(value)
                return Self.bffJSON(200, [
                    "deviceId": clientDeviceId,
                    "hostDeviceId": hostDeviceId,
                    "serverUrl": RemoteServiceOrigin.production,
                    "accountScope": accountScope,
                    "accessToken": creds.accessToken,
                    "refreshToken": creds.refreshToken,
                    "accessTokenExpiresAt": Int64(creds.accessTokenExpiresAt),
                    "refreshTokenExpiresAt": Int64(creds.refreshTokenExpiresAt)
                ])
            }

            return Self.bffJSON(404, ["error": "not_found"])
        } catch LinkError.server(let status, let code, let message) {
            if status == 401 && code == "gateway_session_expired" {
                current = nil
                relayGrant = nil
                try? await store.removeGatewaySession()
            }
            return Self.bffJSON(status, ["error": code, "message": message])
        } catch {
            return Self.bffJSON(502, ["error": "upstream_unavailable", "message": error.localizedDescription])
        }
    }

    private func fetchRawJSON(url: URL, token: String) async -> (Data, Int)? {
        var req = URLRequest(url: url)
        req.httpMethod = "GET"
        req.timeoutInterval = 12
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        req.setValue("Bearer " + token, forHTTPHeaderField: "Authorization")
        guard let (data, response) = try? await session.data(for: req),
              let http = response as? HTTPURLResponse else { return nil }
        return (data, http.statusCode)
    }

    private static func fallbackAccountSummaryDict(for profile: GatewayAccountProfile) -> [String: Any] {
        [
            "account": [
                "actorId": profile.id,
                "email": profile.email
            ],
            "oplLimits": [String: Any](),
            "origins": [
                "cloud": GatewayEcosystemOrigins.production.cloud.absoluteString,
                "gateway": GatewayEcosystemOrigins.production.gateway.absoluteString,
                "link": GatewayEcosystemOrigins.production.link.absoluteString,
                "status": GatewayEcosystemOrigins.production.status.absoluteString
            ],
            "entitlements": [
                "linkRemote": ["available": true, "enabled": true],
                "linkRelay": ["available": true, "enabled": true, "turnEnabled": true]
            ],
            "gateway": ["available": false],
            "cloudWorkspaces": ["available": false, "items": [Any]()],
            "relayOrigin": RemoteServiceOrigin.production
        ]
    }

    private static func bffJSON(_ status: Int, _ dict: [String: Any]) -> GatewayBFFResponse {
        let data = (try? JSONSerialization.data(withJSONObject: dict, options: [.withoutEscapingSlashes])) ?? Data("{}".utf8)
        return GatewayBFFResponse(status: status, data: data)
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
                throw LinkError.server(403, "service_not_entitled", "此 OPL Cloud 账号尚未开通 OPL Link 跨设备连接服务。")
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
            let next: GatewaySession
            if expired.authKind == "oidc" {
                guard !expired.refreshToken.isEmpty else { throw Self.sessionExpired }
                let tokenValue = try await postForm(oidcTokenEndpoint, params: [
                    ("grant_type", "refresh_token"),
                    ("refresh_token", expired.refreshToken),
                    ("client_id", Self.defaultOidcClientID)
                ])
                let access = try Self.token(tokenValue["access_token"])
                let rotatedRefresh = (try? Self.token(tokenValue["refresh_token"])) ?? expired.refreshToken
                let expiresAt = tokenValue["expires_in"].number.flatMap { duration in
                    duration.isFinite && duration > 0 ? Date().addingTimeInterval(duration) : nil
                }
                next = GatewaySession(profile: expired.profile, accessToken: access, refreshToken: rotatedRefresh, expiresAt: expiresAt, authKind: "oidc")
            } else {
                let value = try await gatewayRequest("auth/refresh", method: "POST", body: .object(["refresh_token": .string(expired.refreshToken)]))
                next = try Self.credentials(value, profile: expired.profile)
            }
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
        await removePendingPushUnregistration(actorID: sessionState.profile.id, deviceID: deviceID)
    }

    @discardableResult
    public func unregisterAccountPushDevice(deviceID: String) async -> Bool {
        let cleanID = deviceID.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !cleanID.isEmpty else { return true }
        guard var sessionState = current else {
            await recordPendingPushUnregistration(actorID: nil, deviceID: cleanID)
            return false
        }
        let actorID = sessionState.profile.id
        let attempt = generation
        if let valid = try? await validSession(sessionState, attempt: attempt) {
            sessionState = valid
        }
        let targetURL = pushDevicesURL.appendingPathComponent(cleanID)
        do {
            _ = try await request(targetURL, method: "DELETE", token: sessionState.accessToken)
            await removePendingPushUnregistration(actorID: actorID, deviceID: cleanID)
            return true
        } catch LinkError.server(404, _, _) {
            await removePendingPushUnregistration(actorID: actorID, deviceID: cleanID)
            return true
        } catch LinkError.server(401, _, _) {
            do {
                let renewed = try await refresh(sessionState, attempt: attempt)
                _ = try await request(targetURL, method: "DELETE", token: renewed.accessToken)
                await removePendingPushUnregistration(actorID: actorID, deviceID: cleanID)
                return true
            } catch LinkError.server(404, _, _) {
                await removePendingPushUnregistration(actorID: actorID, deviceID: cleanID)
                return true
            } catch {
                await recordPendingPushUnregistration(actorID: actorID, deviceID: cleanID)
                return false
            }
        } catch {
            await recordPendingPushUnregistration(actorID: actorID, deviceID: cleanID)
            return false
        }
    }

    public func flushPendingPushUnregistrations() async {
        guard var sessionState = current else { return }
        let items = await pendingPushStore.loadPendingPushUnregistrations()
        guard !items.isEmpty else { return }
        let actorID = sessionState.profile.id
        let attempt = generation
        var remaining: [PendingPushUnregistration] = []
        for item in items {
            if let itemActor = item.actorID, itemActor != actorID {
                remaining.append(item)
                continue
            }
            if let valid = try? await validSession(sessionState, attempt: attempt) {
                sessionState = valid
            }
            let targetURL = pushDevicesURL.appendingPathComponent(item.deviceID)
            do {
                _ = try await request(targetURL, method: "DELETE", token: sessionState.accessToken)
            } catch LinkError.server(404, _, _) {
                continue
            } catch {
                remaining.append(item)
            }
        }
        await pendingPushStore.savePendingPushUnregistrations(remaining)
    }

    private func recordPendingPushUnregistration(actorID: String?, deviceID: String) async {
        var items = await pendingPushStore.loadPendingPushUnregistrations()
        let entry = PendingPushUnregistration(actorID: actorID, deviceID: deviceID)
        if !items.contains(entry) {
            items.append(entry)
            await pendingPushStore.savePendingPushUnregistrations(items)
        }
    }

    private func removePendingPushUnregistration(actorID: String?, deviceID: String) async {
        let items = await pendingPushStore.loadPendingPushUnregistrations()
        guard !items.isEmpty else { return }
        let filtered = items.filter { !($0.deviceID == deviceID && ($0.actorID == nil || actorID == nil || $0.actorID == actorID)) }
        if filtered.count != items.count {
            await pendingPushStore.savePendingPushUnregistrations(filtered)
        }
    }

    private func postForm(_ url: URL, params: [(String, String)]) async throws -> JSONValue {
        var components = URLComponents()
        components.queryItems = params.map { URLQueryItem(name: $0.0, value: $0.1) }
        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.timeoutInterval = 12
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        request.setValue("application/x-www-form-urlencoded; charset=utf-8", forHTTPHeaderField: "Content-Type")
        request.httpBody = Data((components.percentEncodedQuery ?? "").utf8)
        let data: Data
        let response: URLResponse
        do { (data, response) = try await session.data(for: request) }
        catch { throw LinkError.normalizeTransportError(error) }
        guard let http = response as? HTTPURLResponse else { throw LinkError.invalidResponse }
        guard (200...299).contains(http.statusCode) else {
            throw Self.signInFailure("OPL Cloud 登录授权未完成，请重试。")
        }
        return try RemoteWire.decode(data, maximum: 256 * 1024)
    }

    private static func parseEcosystemOrigins(_ raw: JSONValue?) -> GatewayEcosystemOrigins {
        let fallback = GatewayEcosystemOrigins.production
        func validHTTPS(_ candidate: String?) -> URL? {
            guard let text = candidate?.trimmingCharacters(in: .whitespacesAndNewlines),
                  let parsed = URL(string: text),
                  parsed.scheme?.lowercased() == "https",
                  let host = parsed.host, !host.isEmpty else { return nil }
            return parsed
        }
        return GatewayEcosystemOrigins(
            cloud: validHTTPS(raw?["cloud"].string) ?? fallback.cloud,
            gateway: validHTTPS(raw?["gateway"].string) ?? fallback.gateway,
            link: validHTTPS(raw?["link"].string) ?? fallback.link,
            status: validHTTPS(raw?["status"].string) ?? fallback.status
        )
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
