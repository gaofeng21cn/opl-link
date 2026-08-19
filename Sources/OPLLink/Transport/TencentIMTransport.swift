import Foundation

enum TencentIMConnectionState: Sendable {
    case connecting
    case connected
    case disconnected
    case unavailable
}

enum TencentIMClientEvent: Sendable {
    case connectionChanged(TencentIMConnectionState)
    case userSigExpired
    case kickedOffline
    case failed(code: Int, message: String?)
}

@MainActor
protocol TencentIMClient: AnyObject {
    var messageHandler: ((String, Data) -> Void)? { get set }
    var eventHandler: ((TencentIMClientEvent) -> Void)? { get set }
    func login(sdkAppID: UInt64, userID: String, usersig: String) async throws
    func logout() async
    func sendCustomMessage(to userID: String, data: Data) async throws
    func setAPNSToken(_ token: Data, businessID: Int32) async throws
}

#if canImport(ImSDK_Plus)
import ImSDK_Plus

@MainActor
final class TencentIMSDKClient: NSObject, TencentIMClient, @preconcurrency V2TIMSDKListener, @preconcurrency V2TIMSimpleMsgListener {
    private let manager: V2TIMManager
    private var initializedSDKAppID: UInt64?

    var messageHandler: ((String, Data) -> Void)?
    var eventHandler: ((TencentIMClientEvent) -> Void)?

    override init() {
        guard let manager = V2TIMManager.sharedInstance() else {
            preconditionFailure("Tencent IM SDK manager unavailable")
        }
        self.manager = manager
        super.init()
        manager.addIMSDKListener(listener: self)
        manager.addSimpleMsgListener(listener: self)
    }

    func login(sdkAppID: UInt64, userID: String, usersig: String) async throws {
        guard !userID.isEmpty, !usersig.isEmpty, sdkAppID <= UInt64(Int32.max) else {
            throw RemoteTransportError.unavailable("Tencent IM 登录参数无效")
        }
        if initializedSDKAppID != sdkAppID {
            if initializedSDKAppID != nil {
                manager.unInitSDK()
            }
            let config = V2TIMSDKConfig()
            config.logLevel = V2TIMLogLevel(rawValue: 0)!
            guard manager.initSDK(Int32(sdkAppID), config: config) else {
                throw RemoteTransportError.unavailable("Tencent IM SDK 初始化失败")
            }
            initializedSDKAppID = sdkAppID
        }

        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
            manager.login(
                userID: userID,
                userSig: usersig,
                succ: {
                    continuation.resume()
                },
                fail: { [weak self] code, desc in
                    self?.eventHandler?(.failed(code: Int(code), message: desc))
                    continuation.resume(throwing: Self.mapFailure(code: Int(code), message: desc))
                }
            )
        }
    }

    func logout() async {
        await withCheckedContinuation { continuation in
            manager.logout(
                succ: {
                    continuation.resume()
                },
                fail: { _, _ in
                    continuation.resume()
                }
            )
        }
    }

    func sendCustomMessage(to userID: String, data: Data) async throws {
        guard !userID.isEmpty else { throw RemoteTransportError.unavailable("Tencent IM 对端身份无效") }
        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
            manager.sendC2CCustomMessage(
                customData: data,
                to: userID,
                succ: {
                    continuation.resume(returning: ())
                },
                fail: { code, desc in
                    continuation.resume(throwing: Self.mapFailure(code: Int(code), message: desc))
                }
            )
        }
    }

    func setAPNSToken(_ token: Data, businessID: Int32) async throws {
        let config = V2TIMAPNSConfig()
        config.token = token
        config.businessID = businessID
        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
            manager.setAPNS(
                config: config,
                succ: {
                    continuation.resume(returning: ())
                },
                fail: { code, desc in
                    continuation.resume(throwing: Self.mapFailure(code: Int(code), message: desc))
                }
            )
        }
    }

    func onConnecting() {
        eventHandler?(.connectionChanged(.connecting))
    }

    func onConnectSuccess() {
        eventHandler?(.connectionChanged(.connected))
    }

    func onConnectFailed(_ code: Int32, err: String?) {
        eventHandler?(.failed(code: Int(code), message: err))
    }

    func onKickedOffline() {
        eventHandler?(.kickedOffline)
    }

    func onUserSigExpired() {
        eventHandler?(.userSigExpired)
    }

    func onRecvC2CCustomMessage(msgID: String, sender: V2TIMUserInfo, customData data: Data?) {
        guard let data else { return }
        messageHandler?(sender.userID ?? "", data)
    }

    private static func mapFailure(code: Int, message: String?) -> RemoteTransportError {
        switch code {
        case 6206, 70001, 70101:
            return .credentialsExpired
        case 6208:
            return .kickedOffline
        default:
            let suffix = message.map { ": \($0)" } ?? ""
            return .unavailable("Tencent IM 请求失败（\(code)）\(suffix)")
        }
    }
}
#else

@MainActor
final class TencentIMSDKClient: TencentIMClient {
    var messageHandler: ((String, Data) -> Void)?
    var eventHandler: ((TencentIMClientEvent) -> Void)?

    func login(sdkAppID: UInt64, userID: String, usersig: String) async throws {
        throw RemoteTransportError.unavailable("Tencent IM SDK 未链接；请使用 CocoaPods workspace 构建")
    }

    func logout() async {}

    func sendCustomMessage(to userID: String, data: Data) async throws {
        throw RemoteTransportError.unavailable("Tencent IM SDK 未链接；请使用 CocoaPods workspace 构建")
    }

    func setAPNSToken(_ token: Data, businessID: Int32) async throws {}
}
#endif

@MainActor
final class TencentIMTransport: RemoteTransport {
    private let client: TencentIMClient
    private let credentialRefresher: () async throws -> TransportCredential
    private var credential: TransportCredential?
    private var peerProviderUserID: String?
    private var pushToken: Data?
    private var configuredPush: PushConfiguration?
    private(set) var state: TransportConnectionState = .disconnected
    var eventHandler: ((RemoteTransportEvent) -> Void)?

    private struct PushConfiguration: Equatable {
        let token: Data
        let businessID: Int32
    }

    init(client: TencentIMClient, credentialRefresher: @escaping () async throws -> TransportCredential) {
        self.client = client
        self.credentialRefresher = credentialRefresher
        client.messageHandler = { [weak self] senderUserID, data in
            guard let self, senderUserID == self.peerProviderUserID else { return }
            do {
                let envelope = try WireJSON.decoder().decode(EncryptedEnvelope.self, from: data)
                self.eventHandler?(.encryptedEvent(envelope))
            } catch {
                self.eventHandler?(.terminal(.invalidMessage))
            }
        }
        client.eventHandler = { [weak self] event in
            self?.handleClientEvent(event)
        }
    }

    func connect(using credential: TransportCredential) async throws {
        guard credential.provider == "tencent_cloud_im" else {
            throw RemoteTransportError.unavailable("不支持的 transport provider")
        }
        guard !credential.providerUserID.isEmpty, !credential.peerProviderUserID.isEmpty else {
            throw RemoteTransportError.unavailable("Tencent IM provider identity 不完整")
        }
        guard credential.expiresAt > Date() else {
            throw RemoteTransportError.credentialsExpired
        }

        self.peerProviderUserID = credential.peerProviderUserID
        state = .connecting
        eventHandler?(.connectionChanged(.connecting))
        do {
            try await client.login(sdkAppID: credential.sdkAppID, userID: credential.providerUserID, usersig: credential.usersig)
            self.credential = credential
            await configurePushIfReady()
            if state != .connected {
                state = .connected
                eventHandler?(.connectionChanged(.connected))
            }
        } catch {
            state = .unavailable
            eventHandler?(.connectionChanged(.unavailable))
            throw error
        }
    }

    func disconnect() async {
        await client.logout()
        credential = nil
        peerProviderUserID = nil
        configuredPush = nil
        state = .disconnected
        eventHandler?(.connectionChanged(.disconnected))
    }

    func send(_ envelope: EncryptedEnvelope) async throws {
        guard state == .connected, credential != nil, let peerProviderUserID else {
            throw RemoteTransportError.disconnected
        }
        let data = try WireJSON.encoder().encode(envelope)
        do {
            try await client.sendCustomMessage(to: peerProviderUserID, data: data)
        } catch {
            // Tencent's callback failure does not prove whether the desktop received the envelope.
            throw RemoteTransportError.unknownResult
        }
    }

    func refreshCredentials() async throws -> TransportCredential {
        let refreshed = try await credentialRefresher()
        guard refreshed.provider == "tencent_cloud_im",
              !refreshed.providerUserID.isEmpty,
              !refreshed.peerProviderUserID.isEmpty,
              !refreshed.usersig.isEmpty,
              refreshed.expiresAt > Date()
        else {
            throw RemoteTransportError.credentialsExpired
        }

        self.peerProviderUserID = refreshed.peerProviderUserID
        do {
            try await client.login(sdkAppID: refreshed.sdkAppID, userID: refreshed.providerUserID, usersig: refreshed.usersig)
            credential = refreshed
            await configurePushIfReady()
            state = .connected
            eventHandler?(.connectionChanged(.connected))
            return refreshed
        } catch {
            state = .unavailable
            eventHandler?(.connectionChanged(.unavailable))
            throw error
        }
    }

    func setPushToken(_ token: Data) async {
        guard !token.isEmpty else { return }
        pushToken = token
        await configurePushIfReady()
    }

    func setPushRegistrationFailure(_ message: String) async {}

    func activatePush() async {}

    func deactivatePush() async {
        configuredPush = nil
    }

    private func configurePushIfReady() async {
        guard let pushToken,
              let credential,
              let businessID = credential.pushBusinessID
        else { return }
        let configuration = PushConfiguration(token: pushToken, businessID: businessID)
        guard configuredPush != configuration else { return }
        do {
            try await client.setAPNSToken(pushToken, businessID: businessID)
            configuredPush = configuration
        } catch {
            // Push is optional; foreground transport remains usable when APNs is unavailable.
        }
    }

    private func handleClientEvent(_ event: TencentIMClientEvent) {
        switch event {
        case .connectionChanged(.connecting):
            state = .connecting
            eventHandler?(.connectionChanged(.connecting))
        case .connectionChanged(.connected):
            state = .connected
            eventHandler?(.connectionChanged(.connected))
        case .connectionChanged(.disconnected):
            state = .disconnected
            eventHandler?(.connectionChanged(.disconnected))
        case .connectionChanged(.unavailable):
            state = .unavailable
            eventHandler?(.connectionChanged(.unavailable))
        case .userSigExpired:
            state = .unavailable
            eventHandler?(.connectionChanged(.unavailable))
            eventHandler?(.credentialsExpiring)
        case .kickedOffline:
            state = .unavailable
            eventHandler?(.connectionChanged(.unavailable))
            eventHandler?(.terminal(.kickedOffline))
        case .failed(let code, let message):
            let error = mapFailure(code: code, message: message)
            state = .unavailable
            eventHandler?(.connectionChanged(.unavailable))
            if error == .credentialsExpired {
                eventHandler?(.credentialsExpiring)
            } else {
                eventHandler?(.terminal(error))
            }
        }
    }

    private func mapFailure(code: Int, message: String?) -> RemoteTransportError {
        switch code {
        case 6206, 70001, 70101:
            return .credentialsExpired
        case 6208:
            return .kickedOffline
        default:
            let suffix = message.map { ": \($0)" } ?? ""
            return .unavailable("Tencent IM 请求失败（\(code)）\(suffix)")
        }
    }
}
