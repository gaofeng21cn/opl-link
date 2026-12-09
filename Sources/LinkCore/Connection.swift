import Foundation
import Crypto

public enum LinkError: LocalizedError, Equatable {
    case invalidEndpoint, invalidPairingLink, insecureEndpoint, invalidResponse, oversizedFile
    case server(Int, String, String), network(Int), disconnected, unknownOutcome, identityChanged, hostOffline, serviceUnavailable
    public static func normalizeTransportError(_ error: Error) -> Error {
        guard !(error is LinkError), !(error is CancellationError) else { return error }
        var current = error as NSError
        var networkCode: Int?
        for _ in 0..<4 {
            if current.domain == NSURLErrorDomain {
                if current.code == URLError.cancelled.rawValue { return CancellationError() }
                if (-1299 ... -1200).contains(current.code) { return LinkError.network(current.code) }
                if networkCode == nil { networkCode = current.code }
            }
            guard let underlying = current.userInfo[NSUnderlyingErrorKey] as? NSError else { break }
            current = underlying
        }
        return networkCode.map(LinkError.network) ?? error
    }
    public var errorDescription: String? {
        switch self {
        case .invalidEndpoint: return "连接地址无效，请重新生成配对二维码。"
        case .invalidPairingLink: return "配对内容无效，请使用新生成的二维码或配对链接。"
        case .insecureEndpoint: return "连接需要使用受信任的 HTTPS 地址。"
        case .invalidResponse: return "设备返回了无法识别的数据，请更新两端后重试。"
        case .oversizedFile: return "每个附件最多 10 MB，每条消息最多 5 个附件。"
        case .server(let status, let code, let message):
            if code.hasPrefix("gateway_") { return message }
            if code == "DEVICE_REVOKED" { return "这台手机的连接授权已被撤销。" }
            if status == 401 || (status == 403 && ["DEVICE_REVOKED", "AUTH_INVALID", "AUTH_REQUIRED"].contains(code)) { return "连接已过期或被撤销，请重新扫码连接。" }
            if ["pairing_expired", "pairing_invalid", "pairing_used", "pairing_not_found"].contains(code.lowercased()) { return "二维码已过期或已使用，请在原设备上重新生成。" }
            return message
        case .network(let code) where (-1299 ... -1200).contains(code):
            return "与连接服务建立 TLS 安全连接失败（错误码 \(code)）。如果启用了 VPN 或代理，请暂时关闭后重试；仍失败时请查看「设置 → 连接诊断」。"
        case .network(let code) where code == URLError.notConnectedToInternet.rawValue:
            return "当前网络不可用，草稿已保留；网络恢复后 OPL Link 会自动重试。"
        case .network(let code) where code == URLError.timedOut.rawValue:
            return "连接服务响应超时（错误码 \(code)）。OPL Link 会自动重试，请确认目标设备保持联网。"
        case .network(let code):
            return "连接服务暂时无法访问（网络错误 \(code)）。草稿已保留，OPL Link 会自动重试。"
        case .disconnected: return "目标设备暂时无法连接。草稿已保留，连接恢复后可继续。"
        case .unknownOutcome: return "操作结果尚未确认。请先查看原设备最新状态，避免重复提交。"
        case .identityChanged: return "目标设备的安全身份已变化，请重新生成二维码并确认连接。"
        case .hostOffline: return "目标设备当前离线。请确认设备已开机、联网并运行 OPL 服务。"
        case .serviceUnavailable: return "连接服务暂时不可用。草稿已保留，稍后会重新连接。"
        }
    }
}

public struct Endpoint: Codable, Equatable, Sendable {
    public let url: URL
    public init(_ raw: String, allowLoopbackHTTP: Bool = false) throws {
        guard var parts = URLComponents(string: raw.trimmingCharacters(in: .whitespacesAndNewlines)),
              let host = parts.host, !host.isEmpty, parts.user == nil, parts.password == nil,
              parts.query == nil, parts.fragment == nil, parts.port != 0,
              !parts.path.split(separator: "/").contains("..") else { throw LinkError.invalidEndpoint }
        let loopback = ["localhost", "127.0.0.1", "::1", "[::1]"].contains(host.lowercased())
        guard parts.scheme?.lowercased() == "https" || (allowLoopbackHTTP && loopback && parts.scheme == "http") else { throw LinkError.insecureEndpoint }
        parts.scheme = parts.scheme?.lowercased()
        parts.path = parts.path.hasSuffix("/") ? parts.path : parts.path + "/"
        guard let url = parts.url else { throw LinkError.invalidEndpoint }
        self.url = url
    }
    public func route(_ component: String) -> URL {
        url.appendingPathComponent("api/link").appendingPathComponent(component)
    }
    public func validated(allowLoopbackHTTP: Bool? = nil) throws -> Endpoint {
        #if DEBUG
        let loopback = allowLoopbackHTTP ?? (ProcessInfo.processInfo.environment["OPL_LINK_ALLOW_LOOPBACK_HTTP"] == "1")
        #else
        let loopback = false
        #endif
        return try Endpoint(url.absoluteString, allowLoopbackHTTP: loopback)
    }
    public var display: String { url.host ?? "设备" }
}

public struct PairingLink: Equatable, Sendable {
    public let endpoint: Endpoint
    public let code: String
    public let remote: RemotePeer?
    public let enrollmentToken: String?
    public let expiresAt: Date?
    public init(_ raw: String, allowLoopbackHTTP: Bool = false) throws {
        guard let parts = URLComponents(string: raw.trimmingCharacters(in: .whitespacesAndNewlines)),
              raw.utf8.count <= 16384,
              parts.scheme?.lowercased() == "opllink", parts.host == "pair",
              parts.user == nil, parts.password == nil, parts.fragment == nil,
              let fields = parts.queryItems,
              fields.filter({ $0.name == "code" }).count == 1,
              let code = fields.first(where: { $0.name == "code" })?.value,
              (20...256).contains(code.utf8.count), !code.contains(where: { $0.isWhitespace }) else { throw LinkError.invalidPairingLink }
        guard Set(fields.map(\.name)).count == fields.count else { throw LinkError.invalidPairingLink }
        func field(_ name: String) -> String? { fields.first(where: { $0.name == name })?.value }
        if let server = field("serverUrl") {
            let allowed: Set<String> = ["serverUrl", "accountScope", "hostDeviceId", "hostIdentityKey", "enrollmentToken", "code", "expiresAt"]
            guard Set(fields.map(\.name)).isSubset(of: allowed) else { throw LinkError.invalidPairingLink }
            let origin = try RemoteServiceOrigin(server, allowLoopbackHTTP: allowLoopbackHTTP)
            guard let scope = field("accountScope"), try RemoteWire.unbase64URL(scope).count == 32,
                  let host = field("hostDeviceId"), !host.isEmpty, host.utf8.count <= 128, !host.contains("\0"),
                  let key = field("hostIdentityKey"), try RemoteWire.unbase64URL(key).count == 32,
                  let enrollment = field("enrollmentToken"), (16...4096).contains(enrollment.utf8.count),
                  let expiry = field("expiresAt"), let date = Self.date(expiry), date > Date(), date.timeIntervalSinceNow <= 125 else { throw LinkError.invalidPairingLink }
            endpoint = try Endpoint(origin.url.absoluteString, allowLoopbackHTTP: allowLoopbackHTTP)
            remote = RemotePeer(origin: origin, accountScope: scope, hostDeviceID: host, hostIdentityKey: key)
            enrollmentToken = enrollment; expiresAt = date
        } else {
            // Direct loopback is a development fixture only. The shipped app pairs
            // through the managed service without user network configuration.
            guard allowLoopbackHTTP, let address = field("endpoint") else { throw LinkError.invalidPairingLink }
            endpoint = try Endpoint(address, allowLoopbackHTTP: true)
            guard ["localhost", "127.0.0.1", "::1", "[::1]"].contains(endpoint.url.host?.lowercased() ?? "") else { throw LinkError.invalidPairingLink }
            remote = nil; enrollmentToken = nil; expiresAt = nil
        }
        self.code = code
    }
    private static func date(_ raw: String) -> Date? {
        if let milliseconds = Double(raw), milliseconds.isFinite { return Date(timeIntervalSince1970: milliseconds / 1000) }
        let fractional = ISO8601DateFormatter(); fractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return fractional.date(from: raw) ?? ISO8601DateFormatter().date(from: raw)
    }
}

/// This record is persisted only in the iOS Keychain, never in preferences or diagnostics.
public struct Connection: Codable, Identifiable, Equatable, Sendable {
    public let id: String
    public let name: String
    public let hostID: String
    public let endpoint: Endpoint
    public let token: String
    public let expiresAt: String
    public let remote: RemotePeer?
    public let gatewayAccountID: String?
    public let platform: String?
    public init(id: String, name: String, hostID: String, endpoint: Endpoint, token: String, expiresAt: String, remote: RemotePeer? = nil, gatewayAccountID: String? = nil, platform: String? = nil) {
        self.id = id; self.name = name; self.hostID = hostID; self.endpoint = endpoint; self.token = token; self.expiresAt = expiresAt
        self.remote = remote
        self.gatewayAccountID = gatewayAccountID
        self.platform = platform
    }
    public init(claim: JSONValue, endpoint: Endpoint, remote: RemotePeer? = nil, gatewayAccountID: String? = nil) throws {
        guard claim["schema"].string == "opl_link_studio_wire.v2",
              let id = claim["device"]["id"].string, let token = claim["token"].string,
              !token.isEmpty, let hostID = claim["host"]["id"].string else { throw LinkError.invalidResponse }
        self.init(id: id, name: Self.validHostName(claim["host"]["name"].string) ?? endpoint.display, hostID: hostID,
                  endpoint: endpoint, token: token, expiresAt: claim["expiresAt"].string ?? "", remote: remote, gatewayAccountID: gatewayAccountID, platform: claim["host"]["platform"].string)
    }
    public var displayName: String { Self.displayName(for: name) }
    public var resolvedPlatform: HostPlatformInfo { HostPlatformInfo.resolve(platform: platform, fallbackName: displayName) }
    static func displayName(for name: String) -> String {
        let suffix = ".localdomain"
        if name.count > suffix.count, name.lowercased().hasSuffix(suffix) { return String(name.dropLast(suffix.count)) }
        return name
    }
    public func updatingHostName(from bootstrap: JSONValue) -> Connection {
        let host = bootstrap["host"]
        let verifiedID = remote?.hostDeviceID ?? hostID
        guard host["id"].string == verifiedID else { return self }
        let verifiedName = Self.validHostName(host["name"].string) ?? name
        let verifiedPlatform = host["platform"].string?.trimmingCharacters(in: .whitespacesAndNewlines)
        let resolvedPlatform = verifiedPlatform?.isEmpty == false ? verifiedPlatform : platform
        guard verifiedName != name || verifiedID != hostID || resolvedPlatform != platform else { return self }
        return Connection(id: id, name: verifiedName, hostID: verifiedID, endpoint: endpoint, token: token, expiresAt: expiresAt, remote: remote, gatewayAccountID: gatewayAccountID, platform: resolvedPlatform)
    }
    private static func validHostName(_ value: String?) -> String? {
        guard let value, value.rangeOfCharacter(from: .controlCharacters) == nil else { return nil }
        let name = value.trimmingCharacters(in: .whitespacesAndNewlines)
        return !name.isEmpty && name.utf8.count <= 128 ? name : nil
    }
}

public struct Attachment: Identifiable, Sendable, Equatable {
    public let id: UUID
    public let name: String
    public let mimeType: String
    public let data: Data
    public init(name: String, mimeType: String, data: Data) throws {
        guard data.count <= 10 * 1024 * 1024 else { throw LinkError.oversizedFile }
        id = UUID(); self.name = URL(fileURLWithPath: name).lastPathComponent; self.mimeType = mimeType; self.data = data
    }
    public var sha256: String { SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined() }
}

public struct PushBindLink: Equatable, Sendable {
    public let endpointURL: URL
    public let token: String
    public let label: String

    public init(_ raw: String, allowLoopbackHTTP: Bool = false) throws {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, trimmed.utf8.count <= 4096,
              let parts = URLComponents(string: trimmed),
              parts.scheme?.lowercased() == "opllink", parts.host == "push-bind",
              parts.user == nil, parts.password == nil, parts.fragment == nil,
              let fields = parts.queryItems else { throw LinkError.invalidPairingLink }
        let names = fields.map(\.name)
        guard Set(names).count == names.count,
              Set(names).isSubset(of: ["endpoint", "token", "label"]) else { throw LinkError.invalidPairingLink }
        func field(_ name: String) -> String? { fields.first(where: { $0.name == name })?.value }

        guard let rawEndpoint = field("endpoint")?.trimmingCharacters(in: .whitespacesAndNewlines),
              !rawEndpoint.isEmpty,
              var endpointParts = URLComponents(string: rawEndpoint),
              let host = endpointParts.host, !host.isEmpty,
              endpointParts.user == nil, endpointParts.password == nil,
              endpointParts.query == nil, endpointParts.fragment == nil,
              endpointParts.port != 0,
              !endpointParts.path.split(separator: "/").contains("..") else { throw LinkError.invalidEndpoint }

        let scheme = endpointParts.scheme?.lowercased() ?? ""
        let loopback = ["localhost", "127.0.0.1", "::1", "[::1]"].contains(host.lowercased())
        guard scheme == "https" || (allowLoopbackHTTP && loopback && scheme == "http") else {
            throw LinkError.insecureEndpoint
        }
        endpointParts.scheme = scheme
        guard let url = endpointParts.url else { throw LinkError.invalidEndpoint }

        guard let token = field("token")?.trimmingCharacters(in: .whitespacesAndNewlines),
              (16...512).contains(token.utf8.count),
              !token.contains(where: { $0.isWhitespace || $0.isNewline }) else { throw LinkError.invalidPairingLink }

        let rawLabel = field("label")?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let cleanLabel = rawLabel.isEmpty ? (url.host ?? "OPL Status") : String(rawLabel.prefix(80))

        self.endpointURL = url
        self.token = token
        self.label = cleanLabel
    }
}

public struct PushBindResult: Equatable, Sendable {
    public let id: String
    public let deviceName: String
    public let label: String

    public init(id: String, deviceName: String, label: String) {
        self.id = id
        self.deviceName = deviceName
        self.label = label
    }
}

public final class NoRedirectDelegate: NSObject, URLSessionTaskDelegate, @unchecked Sendable {
    public func urlSession(
        _ session: URLSession,
        task: URLSessionTask,
        willPerformHTTPRedirection response: HTTPURLResponse,
        newRequest request: URLRequest,
        completionHandler: @escaping (URLRequest?) -> Void
    ) {
        completionHandler(nil)
    }
}

public extension Connection {
    static func makeNoRedirectSession(_ delegate: URLSessionDelegate, timeout: TimeInterval = 30) -> URLSession {
        let config = URLSessionConfiguration.ephemeral
        config.httpShouldSetCookies = false
        config.httpCookieAcceptPolicy = .never
        config.timeoutIntervalForRequest = timeout
        return URLSession(configuration: config, delegate: delegate, delegateQueue: nil)
    }
}

public final class PushBindClient: Sendable {
    private let session: URLSession
    private let delegate: NoRedirectDelegate?
    private let ownsSession: Bool

    public init() {
        let delegate = NoRedirectDelegate()
        self.delegate = delegate
        self.session = Connection.makeNoRedirectSession(delegate)
        self.ownsSession = true
    }

    init(session: URLSession) {
        self.delegate = nil
        self.session = session
        self.ownsSession = false
    }

    public func complete(
        link: PushBindLink,
        deviceID: String,
        deviceName: String,
        apnsToken: String,
        publicKeyBase64: String,
        sandbox: Bool
    ) async throws -> PushBindResult {
        defer {
            if ownsSession {
                session.invalidateAndCancel()
            }
        }
        var request = URLRequest(url: link.endpointURL)
        request.httpMethod = "POST"
        request.timeoutInterval = 12
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        let payload: JSONValue = .object([
            "token": .string(link.token),
            "deviceId": .string(deviceID),
            "name": .string(deviceName),
            "apnsToken": .string(apnsToken.lowercased()),
            "publicKey": .string(publicKeyBase64),
            "sandbox": .bool(sandbox)
        ])
        request.httpBody = try JSONEncoder().encode(payload)

        let data: Data
        let response: URLResponse
        do {
            (data, response) = try await session.data(for: request)
        } catch {
            throw LinkError.normalizeTransportError(error)
        }
        guard let http = response as? HTTPURLResponse else { throw LinkError.invalidResponse }
        guard (200...299).contains(http.statusCode) else {
            let value = try? RemoteWire.decode(data, maximum: 64 * 1024)
            let code = value?["error"].string ?? "push_bind_failed"
            if http.statusCode == 401 || http.statusCode == 409 ||
                ["bind_token_expired_or_invalid", "bind_token_already_consumed", "invalid_bind_token"].contains(code) {
                throw LinkError.server(http.statusCode, code, "扫码绑定二维码已过期或已使用，请在服务管理页面重新生成。")
            }
            if http.statusCode == 400 {
                throw LinkError.server(http.statusCode, code, "手机推送凭证校验失败，请确认已开启通知权限后重试。")
            }
            throw LinkError.server(http.statusCode, code, "绑定服务返回异常（HTTP \(http.statusCode)），请稍后再试。")
        }
        let body = try RemoteWire.decode(data, maximum: 64 * 1024)
        return PushBindResult(
            id: body["id"].string ?? "qr-bound",
            deviceName: body["deviceName"].string ?? deviceName,
            label: body["label"].string ?? link.label
        )
    }
}
