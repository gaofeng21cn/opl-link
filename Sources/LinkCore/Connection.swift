import Foundation

public enum LinkError: LocalizedError, Equatable {
    case invalidEndpoint, invalidPairingLink, insecureEndpoint, invalidResponse, oversizedFile
    case server(Int, String, String), disconnected, unknownOutcome
    public var errorDescription: String? {
        switch self {
        case .invalidEndpoint: return "连接地址无效，请重新从电脑生成配对二维码。"
        case .invalidPairingLink: return "配对内容无效，请使用电脑上新生成的二维码或配对链接。"
        case .insecureEndpoint: return "连接需要使用受信任的 HTTPS 地址。"
        case .invalidResponse: return "电脑返回了无法识别的数据，请更新两端后重试。"
        case .oversizedFile: return "每个附件最多 10 MB，每条消息最多 5 个附件。"
        case .server(let status, let code, let message):
            if status == 401 { return "连接已过期或被撤销，请重新扫码连接。" }
            if code == "pairing_expired" || code == "pairing_invalid" { return "二维码已过期或已使用，请在电脑上重新生成。" }
            return message
        case .disconnected: return "电脑暂时无法连接。草稿已保留，连接恢复后可继续。"
        case .unknownOutcome: return "操作结果尚未确认。请先查看桌面最新状态，避免重复提交。"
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
    public var display: String { url.host ?? "电脑" }
}

public struct PairingLink: Equatable, Sendable {
    public let endpoint: Endpoint
    public let code: String
    public init(_ raw: String, allowLoopbackHTTP: Bool = false) throws {
        guard let parts = URLComponents(string: raw.trimmingCharacters(in: .whitespacesAndNewlines)),
              parts.scheme?.lowercased() == "opllink", parts.host == "pair",
              parts.user == nil, parts.password == nil, parts.fragment == nil,
              let fields = parts.queryItems,
              fields.filter({ $0.name == "endpoint" }).count == 1,
              fields.filter({ $0.name == "code" }).count == 1,
              let address = fields.first(where: { $0.name == "endpoint" })?.value,
              let code = fields.first(where: { $0.name == "code" })?.value,
              (20...256).contains(code.utf8.count), !code.contains(where: { $0.isWhitespace }) else { throw LinkError.invalidPairingLink }
        endpoint = try Endpoint(address, allowLoopbackHTTP: allowLoopbackHTTP)
        self.code = code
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
    public init(id: String, name: String, hostID: String, endpoint: Endpoint, token: String, expiresAt: String) {
        self.id = id; self.name = name; self.hostID = hostID; self.endpoint = endpoint; self.token = token; self.expiresAt = expiresAt
    }
    public init(claim: JSONValue, endpoint: Endpoint) throws {
        guard claim["schema"].string == "opl_link_studio_wire.v2",
              let id = claim["device"]["id"].string, let token = claim["token"].string,
              !token.isEmpty, let hostID = claim["host"]["id"].string else { throw LinkError.invalidResponse }
        self.init(id: id, name: claim["host"]["name"].string ?? endpoint.display, hostID: hostID,
                  endpoint: endpoint, token: token, expiresAt: claim["expiresAt"].string ?? "")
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
    public var wire: JSONValue { .object(["name": .string(name), "mimeType": .string(mimeType), "base64": .string(data.base64EncodedString())]) }
}
