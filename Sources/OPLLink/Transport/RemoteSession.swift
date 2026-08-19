import Foundation

@MainActor
final class RemoteSession {
    private var codec: EnvelopeCodec
    private let secretStore: PairSecretStore
    private let transport: RemoteTransport
    private var credentialRefreshInFlight = false
    private var eventDeduplicator = RequestDeduplicator()
    var eventHandler: ((RemoteEvent) -> Void)?
    var unavailableHandler: ((RemoteTransportError) -> Void)?
    var projectionGapHandler: (() -> Void)?
    var credentialsRefreshedHandler: (() async -> Void)?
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
            } catch {
                unavailableHandler?(.invalidMessage)
            }
        case .connectionChanged(.unavailable), .connectionChanged(.disconnected):
            unavailableHandler?(.disconnected)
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
}
