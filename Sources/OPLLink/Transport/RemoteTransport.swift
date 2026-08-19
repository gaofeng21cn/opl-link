import Foundation

struct TransportCredential: Sendable, Equatable {
    let provider: String
    let clientID: String
    let outboundChannel: String
    let inboundChannel: String
    let channelEpoch: UInt64
    let capabilityToken: String
    let expiresAt: Date
    let pushRecipientID: String?
    let metadata: CohortMetadata

    init(
        provider: String,
        clientID: String,
        outboundChannel: String,
        inboundChannel: String,
        channelEpoch: UInt64,
        capabilityToken: String,
        expiresAt: Date,
        pushRecipientID: String?,
        metadata: CohortMetadata
    ) {
        self.provider = provider
        self.clientID = clientID
        self.outboundChannel = outboundChannel
        self.inboundChannel = inboundChannel
        self.channelEpoch = channelEpoch
        self.capabilityToken = capabilityToken
        self.expiresAt = expiresAt
        self.pushRecipientID = pushRecipientID
        self.metadata = metadata
    }

    var isUsable: Bool {
        provider == "ably"
            && !clientID.isEmpty
            && !outboundChannel.isEmpty
            && !inboundChannel.isEmpty
            && !capabilityToken.isEmpty
            && expiresAt > Date()
    }
}

enum TransportConnectionState: Equatable, Sendable {
    case disconnected
    case connecting
    case connected
    case unavailable
}

enum RemotePushRegistrationState: Equatable, Sendable {
    case activating
    case active(recipientID: String)
    case inactive
    case unavailable(String)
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
        case .kickedOffline: return "实时连接已被服务端关闭"
        case .invalidMessage: return "收到无法识别的 transport 消息"
        case .revoked: return "配对已撤销"
        }
    }
}

enum RemoteTransportEvent: Sendable {
    case connectionChanged(TransportConnectionState)
    case encryptedEvent(EncryptedEnvelope)
    case credentialsExpiring
    case pushRegistrationChanged(RemotePushRegistrationState)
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
    func setPushRegistrationFailure(_ message: String) async
    func activatePush() async
    func deactivatePush() async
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

    func setPushRegistrationFailure(_ message: String) async {}

    func activatePush() async {}

    func deactivatePush() async {}
}
