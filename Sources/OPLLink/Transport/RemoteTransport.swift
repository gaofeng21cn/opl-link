import Foundation

struct TransportCredential: Sendable, Equatable {
    let provider: String
    let sdkAppID: UInt64
    let providerUserID: String
    let peerProviderUserID: String
    let usersig: String
    let expiresAt: Date
    let pushBusinessID: Int32?

    init(
        provider: String,
        sdkAppID: UInt64,
        providerUserID: String,
        peerProviderUserID: String,
        usersig: String,
        expiresAt: Date,
        pushBusinessID: Int32? = nil
    ) {
        self.provider = provider
        self.sdkAppID = sdkAppID
        self.providerUserID = providerUserID
        self.peerProviderUserID = peerProviderUserID
        self.usersig = usersig
        self.expiresAt = expiresAt
        self.pushBusinessID = pushBusinessID
    }
}

enum TransportConnectionState: Equatable, Sendable {
    case disconnected
    case connecting
    case connected
    case unavailable
}

enum RemoteTransportError: Error, Equatable, LocalizedError, Sendable {
    case unavailable(String)
    case disconnected
    case unknownResult
    case credentialsExpired
    case kickedOffline
    case invalidMessage
    case revoked

    var errorDescription: String? {
        switch self {
        case .unavailable(let message): return message
        case .disconnected: return "桌面连接已断开"
        case .unknownResult: return "发送结果未知，请先刷新桌面状态"
        case .credentialsExpired: return "连接凭据已过期"
        case .kickedOffline: return "Tencent IM 会话已被另一台设备踢下线"
        case .invalidMessage: return "收到无法识别的 transport 消息"
        case .revoked: return "配对已撤销"
        }
    }
}

enum RemoteTransportEvent: Sendable {
    case connectionChanged(TransportConnectionState)
    case encryptedEvent(EncryptedEnvelope)
    case credentialsExpiring
    case terminal(RemoteTransportError)
}

@MainActor
protocol RemoteTransport: AnyObject {
    var state: TransportConnectionState { get }
    var eventHandler: ((RemoteTransportEvent) -> Void)? { get set }
    func connect(using credential: TransportCredential) async throws
    func disconnect() async
    func send(_ envelope: EncryptedEnvelope) async throws
    func refreshCredentials() async throws -> TransportCredential
    func setPushToken(_ token: Data) async
}

@MainActor
final class UnconfiguredRemoteTransport: RemoteTransport {
    private(set) var state: TransportConnectionState = .unavailable
    var eventHandler: ((RemoteTransportEvent) -> Void)?

    func connect(using credential: TransportCredential) async throws {
        throw RemoteTransportError.unavailable("实时 transport 尚未配置")
    }

    func disconnect() async {
        state = .disconnected
    }

    func send(_ envelope: EncryptedEnvelope) async throws {
        throw RemoteTransportError.unavailable("实时 transport 尚未配置")
    }

    func refreshCredentials() async throws -> TransportCredential {
        throw RemoteTransportError.unavailable("实时 transport 尚未配置")
    }

    func setPushToken(_ token: Data) async {}
}
