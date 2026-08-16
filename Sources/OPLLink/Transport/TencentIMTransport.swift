import Foundation

/// The Tencent SDK remains outside this target until its current iOS binary is
/// intentionally admitted. This narrow protocol is the only injection point.
@MainActor
protocol TencentIMClient: AnyObject {
    var messageHandler: ((Data) -> Void)? { get set }
    func login(sdkAppID: UInt64, userID: String, usersig: String) async throws
    func logout() async
    func sendCustomMessage(to userID: String, data: Data) async throws
}

@MainActor
final class UnconfiguredTencentIMClient: TencentIMClient {
    var messageHandler: ((Data) -> Void)?

    func login(sdkAppID: UInt64, userID: String, usersig: String) async throws {
        throw RemoteTransportError.unavailable("Tencent IM SDK 未配置；请注入官方 SDK client")
    }

    func logout() async {}

    func sendCustomMessage(to userID: String, data: Data) async throws {
        throw RemoteTransportError.unavailable("Tencent IM SDK 未配置；请注入官方 SDK client")
    }
}

@MainActor
final class TencentIMTransport: RemoteTransport {
    private let client: TencentIMClient
    private let peerUserID: String
    private var credential: TransportCredential?
    private(set) var state: TransportConnectionState = .disconnected
    var eventHandler: ((RemoteTransportEvent) -> Void)?

    init(client: TencentIMClient, peerUserID: String) {
        self.client = client
        self.peerUserID = peerUserID
        client.messageHandler = { [weak self] data in
            guard let self else { return }
            do {
                let envelope = try WireJSON.decoder().decode(EncryptedEnvelope.self, from: data)
                self.eventHandler?(.encryptedEvent(envelope))
            } catch {
                self.eventHandler?(.terminal(.invalidMessage))
            }
        }
    }

    func connect(using credential: TransportCredential) async throws {
        guard credential.provider == "tencent_cloud_im" else {
            throw RemoteTransportError.unavailable("不支持的 transport provider")
        }
        state = .connecting
        eventHandler?(.connectionChanged(.connecting))
        do {
            try await client.login(sdkAppID: credential.sdkAppID, userID: credential.providerUserID, usersig: credential.usersig)
            self.credential = credential
            state = .connected
            eventHandler?(.connectionChanged(.connected))
        } catch {
            state = .unavailable
            eventHandler?(.connectionChanged(.unavailable))
            throw error
        }
    }

    func disconnect() async {
        await client.logout()
        credential = nil
        state = .disconnected
        eventHandler?(.connectionChanged(.disconnected))
    }

    func send(_ envelope: EncryptedEnvelope) async throws {
        guard state == .connected, credential != nil else { throw RemoteTransportError.disconnected }
        let data = try WireJSON.encoder().encode(envelope)
        try await client.sendCustomMessage(to: peerUserID, data: data)
    }

    func refreshCredentials() async throws -> TransportCredential {
        guard let credential else { throw RemoteTransportError.credentialsExpired }
        return credential
    }
}
