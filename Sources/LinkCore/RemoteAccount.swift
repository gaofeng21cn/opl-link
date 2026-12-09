import Foundation
import Crypto

public struct RemoteServiceOrigin: Codable, Equatable, Sendable {
    public static let production = "https://link.medopl.com"
    public let url: URL
    public init(_ raw: String, allowLoopbackHTTP: Bool = false) throws {
        let endpoint = try Endpoint(raw, allowLoopbackHTTP: allowLoopbackHTTP)
        guard endpoint.url.path == "/" else { throw LinkError.invalidEndpoint }
        let loopback = ["127.0.0.1", "localhost", "::1", "[::1]"].contains(endpoint.url.host ?? "")
        guard endpoint.url.absoluteString == Self.production + "/" || (allowLoopbackHTTP && loopback) else { throw LinkError.invalidEndpoint }
        url = endpoint.url
    }
    func validated() throws -> Self {
        #if DEBUG
        let loopback = ProcessInfo.processInfo.environment["OPL_LINK_ALLOW_LOOPBACK_HTTP"] == "1"
        #else
        let loopback = false
        #endif
        return try Self(url.absoluteString, allowLoopbackHTTP: loopback)
    }
}
public struct RemotePeer: Codable, Equatable, Sendable {
    public let origin: RemoteServiceOrigin
    public let accountScope: String
    public let hostDeviceID: String
    public let hostIdentityKey: String
    let gatewayEnrollment: Bool?
    public var accountKey: String { origin.url.absoluteString + "|" + accountScope + "|" + hostDeviceID + (gatewayEnrollment == true ? "|gateway" : "") }
    public var fingerprint: String {
        guard let bytes = try? RemoteWire.unbase64URL(hostIdentityKey) else { return "" }
        let hex = SHA256.hash(data: bytes).prefix(8).map { String(format: "%02X", $0) }.joined()
        return stride(from: 0, to: hex.count, by: 4).map { index in String(hex.dropFirst(index).prefix(4)) }.joined(separator: " ")
    }
    public init(origin: RemoteServiceOrigin, accountScope: String, hostDeviceID: String, hostIdentityKey: String) {
        self.init(origin: origin, accountScope: accountScope, hostDeviceID: hostDeviceID, hostIdentityKey: hostIdentityKey, gatewayEnrollment: nil)
    }
    init(origin: RemoteServiceOrigin, accountScope: String, hostDeviceID: String, hostIdentityKey: String, gatewayEnrollment: Bool?) {
        self.origin = origin; self.accountScope = accountScope; self.hostDeviceID = hostDeviceID; self.hostIdentityKey = hostIdentityKey
        self.gatewayEnrollment = gatewayEnrollment
    }
}
/// One stable phone transport identity per origin, account scope and host grant.
/// Revoking one computer cannot invalidate another computer's phone credential.
public struct RemoteAccount: Codable, Equatable, Sendable {
    public let deviceID: String
    public let privateKey: Data
    public var credentials: RemoteCredentials?
    var pinnedHostKey: String?
    public init() {
        deviceID = UUID().uuidString.lowercased()
        privateKey = Curve25519.KeyAgreement.PrivateKey().rawRepresentation
    }
    public var publicKey: String { get throws { RemoteWire.base64URL(try Curve25519.KeyAgreement.PrivateKey(rawRepresentation: privateKey).publicKey.rawRepresentation) } }
    public func descriptor(name: String) throws -> JSONValue {
        .object(["deviceId": .string(deviceID), "name": .string(String(name.prefix(80))), "role": .string("client"), "platform": .string("ios"), "identityKey": .string(try publicKey), "clientVersion": .string("2.0.0")])
    }
}
public struct RemoteCredentials: Codable, Equatable, Sendable {
    public let accessToken: String
    public let refreshToken: String
    public let accessTokenExpiresAt: Double
    public let refreshTokenExpiresAt: Double
    public init(_ value: JSONValue) throws {
        guard let access = value["accessToken"].string, (16...8192).contains(access.utf8.count), let refresh = value["refreshToken"].string, (16...8192).contains(refresh.utf8.count) else { throw LinkError.invalidResponse }
        accessToken = access; refreshToken = refresh
        accessTokenExpiresAt = Double(try RemoteWire.integer(value["accessTokenExpiresAt"], minimum: 1))
        refreshTokenExpiresAt = Double(try RemoteWire.integer(value["refreshTokenExpiresAt"], minimum: 1))
    }
}
public protocol RemoteCredentialStore: Sendable {
    func loadAccount(key: String) async throws -> RemoteAccount?
    func saveAccount(_ account: RemoteAccount, key: String) async throws
    func removeAccount(key: String) async throws
}

actor RemoteAccountSession {
    let peer: RemotePeer
    let store: any RemoteCredentialStore
    let session: URLSession
    var account: RemoteAccount?
    private var closed = false
    init(peer: RemotePeer, store: any RemoteCredentialStore, session: URLSession) { self.peer = peer; self.store = store; self.session = session }
    func close() { closed = true }
    func identity() async throws -> RemoteAccount {
        if let account { return account }
        if let stored = try await store.loadAccount(key: peer.accountKey) { account = stored; return stored }
        let created = RemoteAccount(); try await store.saveAccount(created, key: peer.accountKey)
        account = created; return created
    }
    func enroll(token: String, name: String) async throws {
        var current = try await identity()
        let value: JSONValue
        do { value = try await request("api/v1/link/enroll", body: .object(["enrollmentToken": .string(token), "device": try current.descriptor(name: name)])) }
        catch LinkError.server(403, "DEVICE_REVOKED", _) {
            // This entry is called only after the user confirms a fresh desktop QR.
            // A revoked identity is never regenerated by authorizedIdentity/reconnect.
            current = RemoteAccount(); try await store.saveAccount(current, key: peer.accountKey); account = current
            value = try await request("api/v1/link/enroll", body: .object(["enrollmentToken": .string(token), "device": try current.descriptor(name: name)]))
        }
        guard value["serverUrl"].string == peer.origin.url.absoluteString.trimmingCharacters(in: CharacterSet(charactersIn: "/")), value["accountScope"].string == peer.accountScope, value["hostDeviceId"].string == peer.hostDeviceID else { throw LinkError.identityChanged }
        current.credentials = try RemoteCredentials(value)
        try await store.saveAccount(current, key: peer.accountKey); account = current
    }
    func authorizedIdentity() async throws -> RemoteAccount {
        var current = try await identity()
        guard let credentials = current.credentials else { throw LinkError.server(401, "reauth_required", "请重新扫码连接设备。") }
        let now = Date().timeIntervalSince1970 * 1000
        if credentials.accessTokenExpiresAt > now + 30_000 { return current }
        guard credentials.refreshTokenExpiresAt > now else { throw LinkError.server(401, "reauth_required", "请重新扫码连接设备。") }
        let refreshed = try await request("api/v1/auth/refresh", body: .object(["deviceId": .string(current.deviceID), "refreshToken": .string(credentials.refreshToken)]))
        current.credentials = try RemoteCredentials(refreshed)
        try await store.saveAccount(current, key: peer.accountKey); account = current; return current
    }
    func removeGrantAfterLocalConfirmation() async {
        // Local owner acknowledgment has already revoked business access. A Relay
        // outage cannot undo that result or force replay of the local mutation.
        do {
            let current = try await authorizedIdentity()
            if let credentials = current.credentials { _ = try await request("api/v1/link/devices/" + current.deviceID, method: "DELETE", bearer: credentials.accessToken) }
        } catch { }
        if peer.gatewayEnrollment == true, var retained = account {
            retained.credentials = nil
            try? await store.saveAccount(retained, key: peer.accountKey)
        } else {
            try? await store.removeAccount(key: peer.accountKey)
        }
        account = nil
    }
    func iceServers(connectionID: String) async throws -> [RTCIceServer] {
        let current = try await authorizedIdentity()
        guard let token = current.credentials?.accessToken else { throw LinkError.disconnected }
        let value = try await request("api/v1/turn/credentials", method: "GET", bearer: token, query: [URLQueryItem(name: "connection_id", value: connectionID)], timeout: 10)
        guard case .array(let entries) = value["iceServers"], entries.count <= 32 else { throw LinkError.invalidResponse }
        return try entries.map(RTCIceServer.init)
    }
    private func request(_ path: String, method: String = "POST", body: JSONValue? = nil, bearer: String? = nil, query: [URLQueryItem] = [], timeout: Double = 30) async throws -> JSONValue {
        guard !closed else { throw LinkError.disconnected }
        try Task.checkCancellation()
        let origin = try peer.origin.validated()
        var components = URLComponents(url: origin.url.appendingPathComponent(path), resolvingAgainstBaseURL: false)!
        if !query.isEmpty { components.queryItems = query }
        var request = URLRequest(url: components.url!); request.httpMethod = method; request.timeoutInterval = timeout
        request.setValue(peer.accountScope, forHTTPHeaderField: "X-OPL-Account")
        if let bearer { request.setValue("Bearer " + bearer, forHTTPHeaderField: "Authorization") }
        if let body { request.setValue("application/json", forHTTPHeaderField: "Content-Type"); request.httpBody = try JSONEncoder().encode(body) }
        let data: Data, response: URLResponse
        do { (data, response) = try await session.data(for: request) }
        catch { throw LinkError.normalizeTransportError(error) }
        guard data.count <= 64 * 1024, let http = response as? HTTPURLResponse else { throw LinkError.invalidResponse }
        let value = data.isEmpty && http.statusCode == 204 ? JSONValue.object([:]) : try RemoteWire.decode(data, maximum: 64 * 1024)
        guard (200...299).contains(http.statusCode) else { throw LinkError.server(http.statusCode, value["error"]["code"].string ?? "service_error", value["error"]["message"].string ?? "连接服务暂时不可用。") }
        return value
    }
}
