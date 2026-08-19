import Foundation

#if canImport(Ably)
import Ably

@MainActor
final class AblyRemoteTransport: RemoteTransport {
    private let credentialRefresher: () async throws -> TransportCredential
    private var realtime: ARTRealtime?
    private var outboundChannel: ARTRealtimeChannel?
    private var inboundChannel: ARTRealtimeChannel?
    private var connectionListener: ARTEventListener?
    private var inboundListener: ARTEventListener?
    private var credential: TransportCredential?
    private var connectContinuation: CheckedContinuation<Void, Error>?
    private(set) var state: TransportConnectionState = .disconnected
    var eventHandler: ((RemoteTransportEvent) -> Void)?

    init(credentialRefresher: @escaping () async throws -> TransportCredential) {
        self.credentialRefresher = credentialRefresher
    }

    func connect(using credential: TransportCredential) async throws {
        guard credential.provider == "ably", credential.isUsable else {
            throw RemoteTransportError.unavailable("Ably transport 凭据无效")
        }
        guard realtime == nil else {
            if state == .connected { return }
            await disconnect()
            return try await connect(using: credential)
        }

        self.credential = credential
        state = .connecting
        eventHandler?(.connectionChanged(.connecting))

        let options = ARTClientOptions()
        options.autoConnect = false
        options.queueMessages = false
        options.echoMessages = false
        options.useTokenAuth = true
        options.clientId = credential.clientID
        options.authCallback = { [weak self] _, callback in
            Task { @MainActor in
                guard let self else {
                    callback(nil, RemoteTransportError.credentialsExpired as NSError)
                    return
                }
                do {
                    let refreshed = try await self.credentialRefresher()
                    guard refreshed.provider == "ably", refreshed.isUsable else {
                        throw RemoteTransportError.credentialsExpired
                    }
                    self.credential = refreshed
                    callback(refreshed.capabilityToken as NSString, nil)
                } catch {
                    callback(nil, error as NSError)
                }
            }
        }

        let realtime = ARTRealtime(options: options)
        self.realtime = realtime
        connectionListener = realtime.connection.on { [weak self] change in
            Task { @MainActor in self?.handleConnectionChange(change) }
        }

        let outbound = realtime.channels.get(credential.outboundChannel)
        let inbound = realtime.channels.get(credential.inboundChannel)
        self.outboundChannel = outbound
        self.inboundChannel = inbound
        inboundListener = inbound.subscribe { [weak self] message in
            Task { @MainActor in self?.receive(message) }
        }

        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
            connectContinuation = continuation
            realtime.connect()
        }
    }

    func disconnect() async {
        connectContinuation?.resume(throwing: RemoteTransportError.disconnected)
        connectContinuation = nil
        inboundChannel?.unsubscribe(inboundListener)
        inboundListener = nil
        connectionListener = nil
        realtime?.close()
        realtime = nil
        outboundChannel = nil
        inboundChannel = nil
        credential = nil
        state = .disconnected
        eventHandler?(.connectionChanged(.disconnected))
    }

    func send(_ envelope: EncryptedEnvelope) async throws {
        guard state == .connected, let outboundChannel else {
            throw RemoteTransportError.disconnected
        }
        let payload = try WireJSON.encoder().encode(envelope)
        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
            // A failed publish does not establish whether the desktop observed it. The
            // caller must refresh the canonical projection and must never resend here.
            outboundChannel.publish(nil, data: payload) { error in
                if error != nil {
                    continuation.resume(throwing: RemoteTransportError.unknownResult)
                } else {
                    continuation.resume(returning: ())
                }
            }
        }
    }

    func refreshCredentials() async throws -> TransportCredential {
        let refreshed = try await credentialRefresher()
        guard refreshed.provider == "ably", refreshed.isUsable else {
            throw RemoteTransportError.credentialsExpired
        }
        credential = refreshed
        return refreshed
    }

    func setPushToken(_ token: Data) async {
        guard !token.isEmpty, let realtime else { return }
        // The APNs token is passed only to the Ably SDK. The Worker receives the
        // opaque push recipient ID from the credential, never this token.
        ARTPush.didRegisterForRemoteNotifications(withDeviceToken: token, realtime: realtime)
    }

    private func handleConnectionChange(_ change: ARTConnectionStateChange) {
        switch change.current {
        case .connecting:
            state = .connecting
            eventHandler?(.connectionChanged(.connecting))
        case .connected:
            state = .connected
            eventHandler?(.connectionChanged(.connected))
            connectContinuation?.resume(returning: ())
            connectContinuation = nil
        case .disconnected, .suspended:
            state = .unavailable
            eventHandler?(.connectionChanged(.unavailable))
            if let continuation = connectContinuation {
                continuation.resume(throwing: RemoteTransportError.unavailable(change.reason?.message ?? "Ably 暂时不可达"))
                connectContinuation = nil
            }
        case .failed:
            state = .unavailable
            let error: RemoteTransportError = change.reason?.code == 40142 ? .credentialsExpired : .unavailable(change.reason?.message ?? "Ably 连接失败")
            eventHandler?(.connectionChanged(.unavailable))
            if let continuation = connectContinuation {
                continuation.resume(throwing: error)
                connectContinuation = nil
            } else {
                eventHandler?(.terminal(error))
            }
        case .closing, .closed, .initialized:
            state = .disconnected
            eventHandler?(.connectionChanged(.disconnected))
        @unknown default:
            state = .unavailable
            eventHandler?(.connectionChanged(.unavailable))
        }
    }

    private func receive(_ message: ARTMessage) {
        guard let payload = message.data as? Data,
              let envelope = try? WireJSON.decoder().decode(EncryptedEnvelope.self, from: payload)
        else {
            eventHandler?(.terminal(.invalidMessage))
            return
        }
        eventHandler?(.encryptedEvent(envelope))
    }
}

#else

@MainActor
final class AblyRemoteTransport: RemoteTransport {
    private let credentialRefresher: () async throws -> TransportCredential
    private(set) var state: TransportConnectionState = .unavailable
    var eventHandler: ((RemoteTransportEvent) -> Void)?

    init(credentialRefresher: @escaping () async throws -> TransportCredential) {
        self.credentialRefresher = credentialRefresher
    }

    func connect(using credential: TransportCredential) async throws {
        throw RemoteTransportError.unavailable("Ably Swift SDK 未链接")
    }

    func disconnect() async { state = .disconnected }

    func send(_ envelope: EncryptedEnvelope) async throws {
        throw RemoteTransportError.unavailable("Ably Swift SDK 未链接")
    }

    func refreshCredentials() async throws -> TransportCredential {
        try await credentialRefresher()
    }

    func setPushToken(_ token: Data) async {}
}

#endif
