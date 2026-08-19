import Foundation

@MainActor
final class RemoteSession {
    private var codec: EnvelopeCodec
    private let secretStore: PairSecretStore
    private let transport: RemoteTransport
    private var credentialRefreshInFlight = false
    private var eventDeduplicator = RequestDeduplicator()
    private var responseWaiters: [String: AsyncStream<RemoteEvent>.Continuation] = [:]
    private var hasConnectedOnce = false
    var eventHandler: ((RemoteEvent) -> Void)?
    var unavailableHandler: ((RemoteTransportError) -> Void)?
    var projectionGapHandler: (() -> Void)?
    var revocationRequestedHandler: ((String) -> Void)?
    var credentialsRefreshedHandler: (() async -> Void)?
    var reconnectedHandler: (() async -> Void)?
    var pushRegistrationHandler: ((RemotePushRegistrationState) -> Void)?

    var connectionState: TransportConnectionState { transport.state }

    init(material: PairKeyMaterial, secretStore: PairSecretStore, transport: RemoteTransport) throws {
        self.codec = try EnvelopeCodec(material: material)
        self.secretStore = secretStore
        self.transport = transport
        transport.eventHandler = { [weak self] event in
            self?.receive(event)
        }
    }

    func connect(using credential: TransportCredential) async throws {
        try await transport.connect(using: credential)
    }

    func disconnect() async {
        await transport.disconnect()
    }

    func send(_ command: RemoteCommand) async throws {
        let envelope = try codec.sealCommand(command, direction: .iosToDesktop)
        try secretStore.save(codec.persistableMaterial())
        try await transport.send(envelope)
    }

    /// Sends a refresh command and waits for the matching canonical event. The
    /// caller owns any timeout; cancellation removes the waiter without
    /// resending the command.
    func sendAndWait(_ command: RemoteCommand) async throws -> RemoteEvent {
        let envelope = try codec.sealCommand(command, direction: .iosToDesktop)
        try secretStore.save(codec.persistableMaterial())
        let stream = AsyncStream<RemoteEvent> { continuation in
            responseWaiters[command.requestID] = continuation
        }
        do {
            return try await withTaskCancellationHandler {
                try await transport.send(envelope)
                var iterator = stream.makeAsyncIterator()
                guard let event = await iterator.next() else { throw CancellationError() }
                return event
            } onCancel: {
                Task { @MainActor [weak self] in
                    self?.finishResponseWaiter(requestID: command.requestID)
                }
            }
        } catch {
            finishResponseWaiter(requestID: command.requestID)
            throw error
        }
    }

    func refreshCredential() async throws -> TransportCredential {
        try await transport.refreshCredentials()
    }

    func setPushToken(_ token: Data) async {
        await transport.setPushToken(token)
    }

    func setPushRegistrationFailure(_ message: String) async {
        await transport.setPushRegistrationFailure(message)
    }

    func activatePush() async {
        await transport.activatePush()
    }

    func deactivatePush() async {
        await transport.deactivatePush()
    }

    private func receive(_ transportEvent: RemoteTransportEvent) {
        switch transportEvent {
        case .encryptedEvent(let envelope):
            do {
                let event = try codec.openEvent(envelope, direction: .desktopToIOS)
                try secretStore.save(codec.persistableMaterial())
                if codec.observedSequenceGap { projectionGapHandler?() }
                let eventKey = event.eventID.isEmpty ? (event.requestID ?? envelope.nonce) : event.eventID
                guard eventDeduplicator.accept(eventKey) else { return }
                eventHandler?(event)
                if let requestID = event.requestID,
                   let continuation = responseWaiters.removeValue(forKey: requestID) {
                    continuation.yield(event)
                    continuation.finish()
                }
            } catch let error as EnvelopeCryptoError {
                // Ably may redeliver an already authenticated message after a
                // reconnect. It is a harmless duplicate, not a broken session.
                guard error != .replayedSequence, error != .replayedNonce else { return }
                unavailableHandler?(.invalidMessage)
            } catch {
                unavailableHandler?(.invalidMessage)
            }
        case .revocationRequested(let receiptID):
            revocationRequestedHandler?(receiptID)
        case .connectionChanged(.unavailable), .connectionChanged(.disconnected):
            unavailableHandler?(.disconnected)
        case .connectionChanged(.connected):
            let isReconnect = hasConnectedOnce
            hasConnectedOnce = true
            if isReconnect {
                Task { @MainActor [weak self] in
                    await self?.reconnectedHandler?()
                }
            }
        case .connectionChanged:
            break
        case .credentialsExpiring:
            guard !credentialRefreshInFlight else { return }
            credentialRefreshInFlight = true
            Task { [weak self] in
                guard let self else { return }
                do {
                    _ = try await self.transport.refreshCredentials()
                    await self.credentialsRefreshedHandler?()
                } catch let error as RemoteTransportError {
                    self.unavailableHandler?(error)
                } catch {
                    self.unavailableHandler?(.credentialsExpired)
                }
                self.credentialRefreshInFlight = false
            }
        case .pushRegistrationChanged(let state):
            pushRegistrationHandler?(state)
        case .terminal(let error):
            unavailableHandler?(error)
        }
    }

    private func finishResponseWaiter(requestID: String) {
        responseWaiters.removeValue(forKey: requestID)?.finish()
    }
}
