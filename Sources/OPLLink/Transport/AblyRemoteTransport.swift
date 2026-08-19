import Foundation

enum AblyRevocationSignal {
    static func receiptID(data: Any?, extras: Any?) throws -> String {
        guard data == nil || data is NSNull,
              let dictionary = extras as? NSDictionary,
              dictionary.count == 1,
              let value = dictionary["revocation_receipt_id"],
              let receiptID = (value as? String)?.trimmingCharacters(in: .whitespacesAndNewlines),
              !receiptID.isEmpty,
              receiptID.count <= 256
        else { throw RemoteTransportError.invalidMessage }
        return receiptID
    }
}

#if canImport(Ably)
import Ably

private final class AblyPushDelegate: NSObject, ARTPushRegistererDelegate {
    var activated: ((ARTErrorInfo?) -> Void)?
    var deactivated: ((ARTErrorInfo?) -> Void)?
    var updated: ((ARTErrorInfo?) -> Void)?
    var registrationFailed: ((ARTErrorInfo?) -> Void)?

    func didActivateAblyPush(_ error: ARTErrorInfo?) {
        activated?(error)
    }

    func didDeactivateAblyPush(_ error: ARTErrorInfo?) {
        deactivated?(error)
    }

    func didUpdateAblyPush(_ error: ARTErrorInfo?) {
        updated?(error)
    }

    func didAblyPushRegistrationFail(_ error: ARTErrorInfo?) {
        registrationFailed?(error)
    }
}

protocol AblyPushChannelClient: AnyObject {
    func subscribeDevice(_ callback: @escaping (String?) -> Void)
    func unsubscribeDevice()
}

private final class ARTRealtimePushChannelClient: AblyPushChannelClient {
    private let channel: ARTPushChannel

    init(channel: ARTPushChannel) {
        self.channel = channel
    }

    func subscribeDevice(_ callback: @escaping (String?) -> Void) {
        channel.subscribeDevice { error in
            callback(error.map { $0.message.isEmpty ? $0.localizedDescription : $0.message })
        }
    }

    func unsubscribeDevice() {
        channel.unsubscribeDevice()
    }
}

@MainActor
final class AblyPushSubscriptionCoordinator {
    private let channel: AblyPushChannelClient
    private var generation: UInt64 = 0
    private(set) var isSubscribed = false
    private(set) var isSubscriptionInFlight = false
    var successHandler: (() -> Void)?
    var failureHandler: ((String) -> Void)?

    init(channel: AblyPushChannelClient) {
        self.channel = channel
    }

    func subscribeIfNeeded() {
        guard !isSubscribed, !isSubscriptionInFlight else { return }
        isSubscriptionInFlight = true
        let requestGeneration = generation
        channel.subscribeDevice { [weak self] message in
            Task { @MainActor [weak self] in
                guard let self, self.generation == requestGeneration else { return }
                self.isSubscriptionInFlight = false
                if let message {
                    self.failureHandler?(message)
                } else {
                    self.isSubscribed = true
                    self.successHandler?()
                }
            }
        }
    }

    func unsubscribeBestEffort() {
        detach()
        channel.unsubscribeDevice()
    }

    func detach() {
        generation &+= 1
        isSubscriptionInFlight = false
        isSubscribed = false
    }
}

private struct AblyCredentialPayload: Decodable {
    let clientID: String
    let outboundChannel: String
    let inboundChannel: String
    let capabilityToken: String

    enum CodingKeys: String, CodingKey {
        case clientID = "transport_client_id"
        case outboundChannel = "publish_channel"
        case inboundChannel = "subscribe_channel"
        case capabilityToken = "capability_token"
    }
}

@MainActor
final class AblyRemoteTransport: RemoteTransport {
    private let credentialRefresher: () async throws -> TransportCredential
    private var realtime: ARTRealtime?
    private var outboundChannel: ARTRealtimeChannel?
    private var inboundChannel: ARTRealtimeChannel?
    private var connectionListener: ARTEventListener?
    private var inboundListener: ARTEventListener?
    private var credential: TransportCredential?
    private var pushDelegate: AblyPushDelegate?
    private var pushSubscriptionCoordinator: AblyPushSubscriptionCoordinator?
    private var pushDeactivationStarted = false
    private var connectContinuation: CheckedContinuation<Void, Error>?
    private(set) var state: TransportConnectionState = .disconnected
    var eventHandler: ((RemoteTransportEvent) -> Void)?

    init(credentialRefresher: @escaping () async throws -> TransportCredential) {
        self.credentialRefresher = credentialRefresher
    }

    func connect(using credential: TransportCredential) async throws {
        guard credential.provider == "ably", credential.isUsable,
              let payload = decodeCredential(credential)
        else {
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
        options.clientId = payload.clientID
        let pushDelegate = AblyPushDelegate()
        pushDelegate.activated = { [weak self] error in
            Task { @MainActor [weak self] in
                self?.handlePushActivation(error)
            }
        }
        pushDelegate.deactivated = { [weak self] error in
            Task { @MainActor [weak self] in
                self?.handlePushDeactivation(error)
            }
        }
        pushDelegate.updated = { [weak self] error in
            Task { @MainActor [weak self] in
                self?.handlePushUpdate(error)
            }
        }
        pushDelegate.registrationFailed = { [weak self] error in
            Task { @MainActor [weak self] in
                self?.handlePushRegistrationFailure(error)
            }
        }
        options.pushRegistererDelegate = pushDelegate
        self.pushDelegate = pushDelegate
        options.authCallback = { [weak self] _, callback in
            Task { @MainActor in
                guard let self else {
                    callback(nil, RemoteTransportError.credentialsExpired as NSError)
                    return
                }
                do {
                    let refreshed = try await self.credentialRefresher()
                    guard refreshed.provider == "ably", refreshed.isUsable,
                          let payload = self.decodeCredential(refreshed)
                    else {
                        throw RemoteTransportError.credentialsExpired
                    }
                    self.credential = refreshed
                    callback(payload.capabilityToken as NSString, nil)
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

        let outbound = realtime.channels.get(payload.outboundChannel)
        let inbound = realtime.channels.get(payload.inboundChannel)
        self.outboundChannel = outbound
        self.inboundChannel = inbound
        pushSubscriptionCoordinator = AblyPushSubscriptionCoordinator(
            channel: ARTRealtimePushChannelClient(channel: inbound.push)
        )
        pushSubscriptionCoordinator?.successHandler = { [weak self] in
            self?.emitActivePushRegistration()
        }
        pushSubscriptionCoordinator?.failureHandler = { [weak self] message in
            self?.eventHandler?(.pushRegistrationChanged(.unavailable(message)))
        }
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
        // A realtime disconnect also happens when the app enters background.
        // Keep the server-side device activation and channel push subscription;
        // only revoke or explicit pairing removal may unsubscribe/deactivate it.
        pushSubscriptionCoordinator?.detach()
        pushSubscriptionCoordinator = nil
        inboundChannel?.unsubscribe(inboundListener)
        inboundListener = nil
        connectionListener = nil
        realtime?.close()
        realtime = nil
        outboundChannel = nil
        inboundChannel = nil
        credential = nil
        pushDelegate = nil
        state = .disconnected
        eventHandler?(.connectionChanged(.disconnected))
    }

    func send(_ envelope: EncryptedEnvelope) async throws {
        guard state == .connected, let outboundChannel else {
            throw RemoteTransportError.disconnected
        }
        let payload = try WireJSON.encoder().encode(envelope)
        guard let text = String(data: payload, encoding: .utf8) else {
            throw RemoteTransportError.invalidMessage
        }
        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
            // A failed publish does not establish whether the desktop observed it. The
            // caller must refresh the canonical projection and must never resend here.
            // Keep the wire body as UTF-8 JSON text. Ably's JS and Cocoa SDKs
            // otherwise negotiate different runtime types for the same envelope.
            outboundChannel.publish(nil, data: text) { error in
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
        guard refreshed.provider == "ably", refreshed.isUsable, decodeCredential(refreshed) != nil else {
            throw RemoteTransportError.credentialsExpired
        }
        credential = refreshed
        return refreshed
    }

    func setPushToken(_ token: Data) async {
        guard !token.isEmpty, let realtime else { return }
        // The APNs token is passed only to the Ably SDK. The Worker receives the
        // opaque Ably device ID after activation, never this token.
        ARTPush.didRegisterForRemoteNotifications(withDeviceToken: token, realtime: realtime)
    }

    func setPushRegistrationFailure(_ message: String) async {
        guard let realtime else { return }
        let error = NSError(
            domain: "OPLLink.Push",
            code: 1,
            userInfo: [NSLocalizedDescriptionKey: message]
        )
        ARTPush.didFailToRegisterForRemoteNotificationsWithError(error, realtime: realtime)
    }

    func activatePush() async {
        guard let realtime else { return }
        pushDeactivationStarted = false
        eventHandler?(.pushRegistrationChanged(.activating))
        // Ably reports the result through ARTPushRegistererDelegate. Returning
        // here keeps a provider callback or network request from blocking the
        // app's revoke path indefinitely.
        realtime.push.activate()
    }

    func deactivatePush() async {
        guard let realtime else {
            eventHandler?(.pushRegistrationChanged(.inactive))
            return
        }
        pushSubscriptionCoordinator?.unsubscribeBestEffort()
        pushDeactivationStarted = true
        // Deactivation is best effort. The SDK starts its DELETE request here;
        // completion is reported asynchronously by the delegate.
        realtime.push.deactivate()
    }

    private func handlePushActivation(_ error: ARTErrorInfo?) {
        guard !pushDeactivationStarted else { return }
        guard error == nil else {
            eventHandler?(.pushRegistrationChanged(.unavailable(pushErrorMessage(error!))))
            return
        }
        pushDeactivationStarted = false
        pushSubscriptionCoordinator?.subscribeIfNeeded()
        if pushSubscriptionCoordinator == nil {
            eventHandler?(.pushRegistrationChanged(.unavailable("Ably Push channel 尚未建立")))
        } else if pushSubscriptionCoordinator?.isSubscribed == true {
            emitActivePushRegistration()
        }
    }

    private func handlePushUpdate(_ error: ARTErrorInfo?) {
        handlePushActivation(error)
    }

    private func handlePushDeactivation(_ error: ARTErrorInfo?) {
        if let error {
            eventHandler?(.pushRegistrationChanged(.unavailable(pushErrorMessage(error))))
        } else {
            eventHandler?(.pushRegistrationChanged(.inactive))
        }
    }

    private func handlePushRegistrationFailure(_ error: ARTErrorInfo?) {
        eventHandler?(.pushRegistrationChanged(.unavailable(error.map(pushErrorMessage) ?? "Ably Push 注册失败")))
    }

    private func pushErrorMessage(_ error: ARTErrorInfo) -> String {
        let message = error.message.trimmingCharacters(in: .whitespacesAndNewlines)
        return message.isEmpty ? error.localizedDescription : message
    }

    private func emitActivePushRegistration() {
        guard let realtime, !realtime.device.id.isEmpty else {
            eventHandler?(.pushRegistrationChanged(.unavailable("Ably Push 未返回设备 ID")))
            return
        }
        eventHandler?(.pushRegistrationChanged(.active(recipientID: realtime.device.id)))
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
        if message.name == "pair.revocation_requested" {
            do {
                let receiptID = try AblyRevocationSignal.receiptID(data: message.data, extras: message.extras)
                eventHandler?(.revocationRequested(receiptID: receiptID))
            } catch {
                eventHandler?(.terminal(.invalidMessage))
            }
            return
        }
        guard let payload = messagePayload(message.data),
              let envelope = try? WireJSON.decoder().decode(EncryptedEnvelope.self, from: payload)
        else {
            eventHandler?(.terminal(.invalidMessage))
            return
        }
        eventHandler?(.encryptedEvent(envelope))
    }

    private func messagePayload(_ value: Any?) -> Data? {
        if let text = value as? String { return Data(text.utf8) }
        if let text = value as? NSString { return Data((text as String).utf8) }
        if let data = value as? Data { return data }
        if let bytes = value as? [UInt8] { return Data(bytes) }
        return nil
    }

    private func decodeCredential(_ credential: TransportCredential) -> AblyCredentialPayload? {
        guard credential.provider == "ably",
              let data = credential.opaquePayload.data(using: .utf8),
              let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              Set(object.keys) == ["transport_client_id", "publish_channel", "subscribe_channel", "capability_token"],
              object.values.allSatisfy({ ($0 as? String)?.isEmpty == false })
        else { return nil }
        return try? WireJSON.decoder().decode(AblyCredentialPayload.self, from: data)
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

    func setPushRegistrationFailure(_ message: String) async {}

    func activatePush() async {}

    func deactivatePush() async {}
}

#endif
