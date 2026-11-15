import Foundation

/// DSH Remote v1 Relay-only client. The scoped token authenticates transport;
/// all HTTP business data, including the desktop claim, stays inside pinned IK.
actor RelayTransport {
    private struct Pending {
        let continuation: CheckedContinuation<JSONValue, Error>
        let timeout: Task<Void, Never>
    }
    private let peer: RemotePeer
    private let accounts: RemoteAccountSession
    private let session: URLSession
    private var socket: URLSessionWebSocketTask?
    private var receiverTask: Task<Void, Never>?
    private var connectTask: Task<Void, Error>?
    private var writer: Task<Void, Error>?
    private var ready: CheckedContinuation<Void, Error>?
    private var readyTimeout: Task<Void, Never>?
    private var epoch = UUID()
    private var identity: RemoteAccount?
    private var connectionID: String?
    private var noise: NoiseChannel?
    private var codec = SecureMessageCodec()
    private var outgoingCounter = 0
    private var incomingCounter = 0
    private var maxControlBytes = 64 * 1024
    private var maxRelayBytes = 1024 * 1024
    private var helloAcknowledged = false
    private var phase = "idle"
    private var pending: [String: Pending] = [:]

    init(peer: RemotePeer, accounts: RemoteAccountSession, session: URLSession) {
        self.peer = peer; self.accounts = accounts; self.session = session
    }
    func connect() async throws {
        if noise?.complete == true, socket != nil { return }
        if let connectTask { return try await connectTask.value }
        let task = Task { try await self.open() }; connectTask = task
        do { try await task.value; connectTask = nil }
        catch { connectTask = nil; throw error }
    }
    private func open() async throws {
        close(reason: LinkError.disconnected)
        let generation = epoch
        let origin = try peer.origin.validated()
        guard try RemoteWire.unbase64URL(peer.accountScope).count == 32, try RemoteWire.unbase64URL(peer.hostIdentityKey).count == 32 else { throw LinkError.invalidResponse }
        let account = try await accounts.authorizedIdentity()
        guard generation == epoch, let credentials = account.credentials else { throw CancellationError() }
        identity = account
        var url = URLComponents(url: origin.url.appendingPathComponent("ws/v1/connect"), resolvingAgainstBaseURL: false)!
        url.scheme = url.scheme == "https" ? "wss" : "ws"
        var request = URLRequest(url: url.url!); request.setValue(peer.accountScope, forHTTPHeaderField: "X-OPL-Account")
        request.timeoutInterval = 20
        let websocket = session.webSocketTask(with: request); websocket.maximumMessageSize = 1024 * 1024
        phase = "websocket"
        socket = websocket; websocket.resume()
        receiverTask = Task { [weak self] in
            do {
                while !Task.isCancelled {
                    let message = try await websocket.receive()
                    guard let self else { return }
                    try await self.receive(message, generation: generation)
                }
            } catch { await self?.failed(error, generation: generation) }
        }
        do {
            try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
                ready = continuation
                readyTimeout = Task { [weak self] in
                    do { try await Task.sleep(for: .seconds(15)); await self?.failed(LinkError.serviceUnavailable, generation: generation) } catch { }
                }
                Task {
                    do { try await self.sendControl("hello", .object(["role": .string("client"), "deviceId": .string(account.deviceID), "accessToken": .string(credentials.accessToken), "protocols": .array([.number(1)]), "capabilities": .array([.string("transport.relay")])]), generation: generation) }
                    catch { self.failed(error, generation: generation) }
                }
            }
        } catch { failed(error, generation: generation); throw error }
    }
    func sessionEpoch() async throws -> UUID { try await connect(); return epoch }
    func rpc(_ method: String, _ params: JSONValue, timeout: Double = 30, session expected: UUID? = nil) async throws -> JSONValue {
        if let expected { guard expected == epoch, noise?.complete == true else { throw LinkError.disconnected } }
        else { try await connect() }
        try Task.checkCancellation()
        let generation = epoch, id = UUID().uuidString
        let bytes = try JSONEncoder().encode(RemoteWire.envelope("rpc.request", .object(["method": .string(method), "params": params]), id: id))
        guard bytes.count <= RemoteWire.maxMessageBytes else { throw LinkError.invalidResponse }
        return try await withTaskCancellationHandler(operation: {
            try await withCheckedThrowingContinuation { continuation in
                let timer = Task { [weak self] in
                    do { try await Task.sleep(for: .seconds(timeout)); await self?.reject(id, error: LinkError.disconnected, generation: generation) } catch { }
                }
                pending[id] = Pending(continuation: continuation, timeout: timer)
                let previous = writer
                let write = Task { [weak self] in
                    do { try await previous?.value; try Task.checkCancellation(); guard let self else { throw LinkError.disconnected }; try await self.sendSecure(bytes, generation: generation) }
                    catch { await self?.failed(error, generation: generation); throw error }
                }
                writer = write
            }
        }, onCancel: { Task { await self.reject(id, error: CancellationError(), generation: generation) } })
    }
    private func sendSecure(_ bytes: Data, generation: UUID) async throws {
        guard generation == epoch, let noise, noise.complete, let socket, let connectionID else { throw LinkError.disconnected }
        for frame in try codec.encode(bytes) {
            guard generation == epoch, outgoingCounter < 9_007_199_254_740_991 else { throw LinkError.disconnected }
            let encrypted = try noise.encrypt(frame)
            let payload: JSONValue = .object(["connectionId": .string(connectionID), "targetDeviceId": .string(peer.hostDeviceID), "counter": .number(Double(outgoingCounter)), "ciphertext": .string(RemoteWire.base64URL(encrypted))])
            let wire = try JSONEncoder().encode(RemoteWire.envelope("relay", payload))
            guard wire.count <= maxRelayBytes, let text = String(data: wire, encoding: .utf8) else { throw LinkError.invalidResponse }
            outgoingCounter += 1
            try await socket.send(.string(text))
            guard generation == epoch else { throw LinkError.disconnected }
        }
    }
    private func sendControl(_ type: String, _ payload: JSONValue, generation: UUID) async throws {
        guard generation == epoch, let socket else { throw LinkError.disconnected }
        let data = try JSONEncoder().encode(RemoteWire.envelope(type, payload))
        guard data.count <= maxControlBytes, let text = String(data: data, encoding: .utf8) else { throw LinkError.invalidResponse }
        try await socket.send(.string(text))
        guard generation == epoch else { throw LinkError.disconnected }
    }
    private func receive(_ message: URLSessionWebSocketTask.Message, generation: UUID) async throws {
        guard generation == epoch else { return }
        guard case .string(let text) = message else { throw LinkError.invalidResponse }
        let data = Data(text.utf8), frame = try RemoteWire.decode(data, maximum: maxRelayBytes)
        let (type, payload) = try RemoteWire.validateEnvelope(frame)
        guard data.count <= (type == "relay" ? maxRelayBytes : maxControlBytes) else { throw LinkError.invalidResponse }
        switch type {
        case "hello.ack":
            guard !helloAcknowledged, payload["protocol"].number == 1, payload["capabilities"].array.contains(.string("transport.relay")) else { throw LinkError.invalidResponse }
            helloAcknowledged = true
            phase = "connect"
            maxControlBytes = try RemoteWire.integer(payload["maxControlFrameBytes"], minimum: 1, maximum: 64 * 1024)
            maxRelayBytes = try RemoteWire.integer(payload["maxRelayFrameBytes"], minimum: 1, maximum: 1024 * 1024)
            try await sendControl("connect.request", .object(["hostDeviceId": .string(peer.hostDeviceID), "preferredTransports": .array([.string("relay")])]), generation: generation)
        case "connect.accepted":
            guard helloAcknowledged, connectionID == nil, let id = payload["connectionId"].string, !id.isEmpty, id.utf8.count <= 128, !id.contains("\0"), let identity, payload["relayEndpoint"] == .null else { throw LinkError.invalidResponse }
            connectionID = id
            phase = "noise"
            let channel = try NoiseChannel(privateKey: identity.privateKey, remoteKey: RemoteWire.unbase64URL(peer.hostIdentityKey), prologue: NoiseChannel.prologue(connection: id, host: peer.hostDeviceID, client: identity.deviceID))
            noise = channel
            try await sendControl("secure.handshake", .object(["connectionId": .string(id), "targetDeviceId": .string(peer.hostDeviceID), "step": .number(1), "data": .string(RemoteWire.base64URL(try channel.writeHandshake()))]), generation: generation)
        case "secure.handshake":
            try validatePeer(payload)
            guard payload["step"].number == 2, let encoded = payload["data"].string, let noise, !noise.complete else { throw LinkError.invalidResponse }
            do { try noise.readHandshake(RemoteWire.unbase64URL(encoded)) } catch { throw LinkError.identityChanged }
            guard noise.complete else { throw LinkError.invalidResponse }
            phase = "ready"
            readyTimeout?.cancel(); readyTimeout = nil; let completed = ready; ready = nil; completed?.resume()
        case "relay":
            try validatePeer(payload)
            guard let noise, noise.complete, let encoded = payload["ciphertext"].string,
                  try RemoteWire.integer(payload["counter"]) == incomingCounter else { throw LinkError.invalidResponse }
            incomingCounter += 1
            let plaintext = try noise.decrypt(RemoteWire.unbase64URL(encoded))
            if let complete = try codec.decode(plaintext) { try receiveRPC(complete) }
        case "ping":
            guard let nonce = payload["nonce"].string, !nonce.isEmpty else { throw LinkError.invalidResponse }
            try await sendControl("pong", payload, generation: generation)
        case "pong", "transport.selected": break
        case "connect.rejected", "error": throw serviceError(payload)
        default: throw LinkError.invalidResponse
        }
    }
    private func validatePeer(_ payload: JSONValue) throws {
        guard let connectionID, let identity, payload["connectionId"].string == connectionID, payload["targetDeviceId"].string == identity.deviceID else { throw LinkError.invalidResponse }
    }
    private func receiveRPC(_ data: Data) throws {
        let (type, payload) = try RemoteWire.validateEnvelope(RemoteWire.decode(data))
        if type == "event" { return } // The product consumes the owner SSE through loopback.
        guard ["rpc.response", "rpc.error"].contains(type), let id = payload["requestId"].string else { throw LinkError.invalidResponse }
        guard let call = pending.removeValue(forKey: id) else { return } // Late/cancelled calls cannot affect a new request.
        call.timeout.cancel()
        if type == "rpc.response" { call.continuation.resume(returning: payload["result"]) }
        else { call.continuation.resume(throwing: serviceError(payload)) }
    }
    private func serviceError(_ payload: JSONValue) -> LinkError {
        let code = payload["code"].string ?? "remote_error"
        if ["HOST_OFFLINE", "DEVICE_OFFLINE", "HOST_UNAVAILABLE"].contains(code) { return .hostOffline }
        if code == "PEER_IDENTITY_MISMATCH" { return .identityChanged }
        if ["UNAUTHORIZED", "AUTH_FAILED", "AUTH_INVALID", "AUTH_REQUIRED", "TOKEN_EXPIRED", "DEVICE_REVOKED", "MEMBERSHIP_REQUIRED", "FORBIDDEN", "AUTHORIZATION_REQUIRED"].contains(code) { return .server(401, code, "连接已失效，请重新扫码连接。") }
        return .server(503, code, "连接服务暂时不可用，请稍后重试。")
    }
    private func reject(_ id: String, error: Error, generation: UUID) {
        guard generation == epoch, let call = pending.removeValue(forKey: id) else { return }
        call.timeout.cancel(); call.continuation.resume(throwing: error)
    }
    private func failed(_ error: Error, generation: UUID) {
        guard epoch == generation else { return }
        let failure: Error
        if error is LinkError || error is CancellationError { failure = error }
        else { failure = LinkError.server(503, "transport_" + phase + "_" + String((error as NSError).code), LinkError.serviceUnavailable.localizedDescription) }
        close(reason: failure)
    }
    func close(reason: Error = LinkError.disconnected) {
        epoch = UUID(); receiverTask?.cancel(); receiverTask = nil; writer?.cancel(); writer = nil
        socket?.cancel(with: .goingAway, reason: nil); socket = nil
        readyTimeout?.cancel(); readyTimeout = nil; let completion = ready; ready = nil; completion?.resume(throwing: reason)
        let calls = pending.values; pending.removeAll(); for call in calls { call.timeout.cancel(); call.continuation.resume(throwing: reason) }
        connectionID = nil; noise = nil; identity = nil; codec = SecureMessageCodec()
        incomingCounter = 0; outgoingCounter = 0; helloAcknowledged = false; maxControlBytes = 64 * 1024; maxRelayBytes = 1024 * 1024
    }
}
