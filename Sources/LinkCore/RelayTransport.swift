import Foundation

protocol RelaySocket: Sendable {
    var state: URLSessionTask.State { get }
    func resume()
    func receive() async throws -> URLSessionWebSocketTask.Message
    func send(_ message: URLSessionWebSocketTask.Message) async throws
    func cancel(with closeCode: URLSessionWebSocketTask.CloseCode, reason: Data?)
}
extension URLSessionWebSocketTask: RelaySocket {}

protocol RelayRTC: AnyObject, Sendable {
    var events: AsyncStream<NativeRTCConnection.Event> { get }
    func connect(servers: [RTCIceServer], turnOnly: Bool, timeout: Double) async throws -> RTCSelectedPath
    func answer(_ sdp: String)
    func candidate(_ payload: JSONValue) throws
    func send(_ bytes: Data) async throws
    func selectedPath() async -> RTCSelectedPath?
    func close()
}
extension NativeRTCConnection: RelayRTC {}

/// DSH Remote v1 adaptive client. The scoped token authenticates transport;
/// all HTTP business data, including the desktop claim, stays inside pinned IK.
actor RelayTransport {
    private struct RTCUnavailable: Error {}
    private enum Attempt { case direct, turn, relay }
    private var attempt = Attempt.direct
    private var automatic = true
    private var reusedForRelay = false
    private var canTryTURN = false
    private var linkRevision = 0
    private var relayRequest: Task<Void, Never>?
    private var rtc: (any RelayRTC)?
    private var rtcEvents: Task<Void, Never>?
    private var negotiation: Task<Void, Never>?
    private var negotiated: [String] = []
    private var negotiateTimeout = 12.0
    private var selectedTransport: String?
    private var negotiatedPath: RTCSelectedPath?
    private var directAttempted = false
    private var rtcAttempted = false
    private var relayFallback = false
    private var bytesSent = 0
    private var bytesReceived = 0
    private var earlyCiphertexts: [Data] = []
    private var earlyCiphertextBytes = 0
    private var earlyBufferedCount = 0
    private var earlyFlushedCount = 0
    private var receiveFailure = "none"
    private var lastControlReceive = ContinuousClock.now
    private var controlWatchdog: Task<Void, Never>?
    private struct Pending {
        let continuation: CheckedContinuation<JSONValue, Error>
        let timeout: Task<Void, Never>
    }
    private let peer: RemotePeer
    private let accounts: RemoteAccountSession
    private let makeSocket: @Sendable (URLRequest) -> any RelaySocket
    private let makeRTC: @Sendable () -> any RelayRTC
    private var socket: (any RelaySocket)?
    private var receiverTask: Task<Void, Never>?
    private var connectTask: Task<Void, Error>?
    private var isShutDown = false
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
    private let directNegotiateTimeoutSeconds: Double
    private let noiseHandshakeTimeoutSeconds: Double
    private struct Probe {
        let nonce: String
        let completion: CheckedContinuation<Void, Error>
        let deadline: Task<Void, Never>
        let send: Task<Void, Never>
    }
    private var probe: Probe?
    private var resumeTask: Task<Void, Error>?
    private var supersededConnectionIDs: [String] = []

    init(
        peer: RemotePeer, accounts: RemoteAccountSession, session: URLSession,
        directNegotiateTimeoutSeconds: Double = 2.5,
        noiseHandshakeTimeoutSeconds: Double = 15,
        socketFactory: (@Sendable (URLRequest) -> any RelaySocket)? = nil,
        rtcFactory: @escaping @Sendable () -> any RelayRTC = { NativeRTCConnection() }
    ) {
        self.peer = peer; self.accounts = accounts
        self.directNegotiateTimeoutSeconds = directNegotiateTimeoutSeconds.isFinite ? max(0, directNegotiateTimeoutSeconds) : 2.5
        self.noiseHandshakeTimeoutSeconds = noiseHandshakeTimeoutSeconds.isFinite ? max(0, noiseHandshakeTimeoutSeconds) : 15
        self.makeRTC = rtcFactory
        self.makeSocket = socketFactory ?? { request in
            let socket = session.webSocketTask(with: request)
            socket.maximumMessageSize = 1024 * 1024
            return socket
        }
    }
    func connect() async throws {
        if let resumeTask { return try await resumeTask.value }
        try await connectIfNeeded()
    }
    private func connectIfNeeded() async throws {
        guard !isShutDown else { throw LinkError.disconnected }
        if let connectTask { return try await connectTask.value }
        if phase == "ready", socket?.state == .running { return }
        let task = Task { try await self.open() }; connectTask = task
        defer { connectTask = nil }
        try await task.value
    }
    func resumeFromBackground(pingTimeoutSeconds: Double = 1.0) async throws {
        guard !isShutDown else { throw LinkError.disconnected }
        if let resumeTask { return try await resumeTask.value }
        guard phase == "ready", noise?.complete == true, socket?.state == .running else {
            try await connectIfNeeded()
            return
        }
        let generation = epoch
        let delay = pingTimeoutSeconds.isFinite ? max(0, pingTimeoutSeconds) : 1.0
        let task = Task {
            do { try await self.probeSocket(generation: generation, timeout: delay) }
            catch {
                try Task.checkCancellation()
                if generation == self.epoch { self.resetAttempt(reason: LinkError.disconnected) }
                try await self.connectIfNeeded()
            }
        }
        resumeTask = task
        defer { resumeTask = nil }
        try await task.value
    }
    private func probeSocket(generation: UUID, timeout: Double) async throws {
        guard generation == epoch, !isShutDown else { throw LinkError.disconnected }
        let nonce = UUID().uuidString
        try await withCheckedThrowingContinuation { (completion: CheckedContinuation<Void, Error>) in
            let deadline = Task { [weak self] in
                do { try await Task.sleep(for: .seconds(timeout)) } catch { return }
                await self?.finishProbe(nonce: nonce, generation: generation, result: .failure(LinkError.disconnected))
            }
            let send = Task {
                do { try await self.sendControl("ping", .object(["nonce": .string(nonce)]), generation: generation) }
                catch { self.finishProbe(nonce: nonce, generation: generation, result: .failure(error)) }
            }
            probe = Probe(nonce: nonce, completion: completion, deadline: deadline, send: send)
        }
    }
    private func finishProbe(nonce: String, generation: UUID, result: Result<Void, Error>) {
        guard generation == epoch, let probe, probe.nonce == nonce else { return }
        self.probe = nil
        probe.deadline.cancel(); probe.send.cancel()
        probe.completion.resume(with: result)
    }
    private func open() async throws {
        directAttempted = false; rtcAttempted = false; relayFallback = false; canTryTURN = false; reusedForRelay = false
        #if DEBUG
        let mode = ProcessInfo.processInfo.environment["OPL_LINK_TEST_TRANSPORT"]
        #else
        let mode: String? = nil
        #endif
        automatic = !["direct", "turn", "relay"].contains(mode ?? "")
        let initial: Attempt = mode == "relay" ? .relay : mode == "turn" ? .turn : .direct
        do { try await openAttempt(initial); return }
        catch {
            try Task.checkCancellation()
            guard !isShutDown else { throw LinkError.disconnected }
            let linkFailure = Self.canFallback(error)
            let retryRelay = automatic && ((attempt == .direct && linkFailure) || (reusedForRelay && linkFailure))
                || initial == .turn && error is RTCUnavailable
            if retryRelay {
                do { try await openAttempt(.relay); return }
                catch {
                    try Task.checkCancellation()
                    guard automatic, canTryTURN, Self.canFallback(error) else { throw error }
                    try await openAttempt(.turn)
                }
            } else { throw error }
        }
    }
    private static func canFallback(_ error: Error) -> Bool {
        if error is RTCUnavailable { return true }
        guard let error = error as? LinkError else { return false }
        switch error {
        case .network, .disconnected, .serviceUnavailable: return true
        case .server(_, let code, _):
            return ["CONNECTION_FAILED", "CONNECTION_NOT_FOUND", "CONNECTION_REPLACED", "NEGOTIATION_FAILED", "ICE_FAILED", "CAPABILITY_NOT_SUPPORTED"].contains(code)
        default: return false
        }
    }
    private func openAttempt(_ strategy: Attempt) async throws {
        guard !isShutDown else { throw LinkError.disconnected }
        resetAttempt(reason: LinkError.disconnected)
        attempt = strategy
        reusedForRelay = false
        let generation = epoch
        let origin = try peer.origin.validated()
        guard try RemoteWire.unbase64URL(peer.accountScope).count == 32, try RemoteWire.unbase64URL(peer.hostIdentityKey).count == 32 else { throw LinkError.invalidResponse }
        let account = try await accounts.authorizedIdentity()
        try Task.checkCancellation()
        guard !isShutDown, generation == epoch, let credentials = account.credentials else { throw CancellationError() }
        identity = account
        var url = URLComponents(url: origin.url.appendingPathComponent("ws/v1/connect"), resolvingAgainstBaseURL: false)!
        url.scheme = url.scheme == "https" ? "wss" : "ws"
        var request = URLRequest(url: url.url!); request.setValue(peer.accountScope, forHTTPHeaderField: "X-OPL-Account")
        request.timeoutInterval = 20
        let websocket = makeSocket(request)
        phase = "websocket"
        socket = websocket; websocket.resume()
        lastControlReceive = .now
        controlWatchdog = Task { [weak self] in
            do {
                while !Task.isCancelled { try await Task.sleep(for: .seconds(5)); await self?.checkControl(generation: generation) }
            } catch { }
        }
        receiverTask = Task { [weak self] in
            do {
                while !Task.isCancelled {
                    let message = try await websocket.receive()
                    guard let self else { return }
                    try await self.receive(message, generation: generation)
                }
        } catch { await self?.failed(LinkError.normalizeTransportError(error), generation: generation) }
        }
        do {
            try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
                ready = continuation
                armReadyTimeout(seconds: 15, generation: generation)
                Task {
                    do { try await self.sendControl("hello", .object(["role": .string("client"), "deviceId": .string(account.deviceID), "accessToken": .string(credentials.accessToken), "protocols": .array([.number(1)]), "capabilities": .array(["transport.lan", "transport.p2p", "transport.turn", "transport.relay"].map(JSONValue.string))]), generation: generation) }
                    catch { self.failed(error, generation: generation) }
                }
            }
        } catch { failed(error, generation: generation); throw error }
    }
    private func resetLink() {
        linkRevision += 1
        negotiation?.cancel(); negotiation = nil
        rtcEvents?.cancel(); rtcEvents = nil; rtc?.close(); rtc = nil
        relayRequest?.cancel(); relayRequest = nil
        selectedTransport = nil; negotiatedPath = nil
        connectionID = nil; noise = nil; codec = SecureMessageCodec()
        incomingCounter = 0; outgoingCounter = 0
        earlyCiphertexts.removeAll(); earlyCiphertextBytes = 0
        earlyBufferedCount = 0; earlyFlushedCount = 0; receiveFailure = "none"
        readyTimeout?.cancel(); readyTimeout = nil
    }
    private func requestLink(_ preferences: [String], generation: UUID) async throws {
        try await sendControl("connect.request", .object([
            "hostDeviceId": .string(peer.hostDeviceID), "preferredTransports": .array(preferences.map(JSONValue.string))
        ]), generation: generation)
    }
    private func fallbackToRelay(generation: UUID, revision: Int) {
        guard generation == epoch, revision == linkRevision, attempt == .direct, phase != "ready" else { return }
        guard automatic, !isShutDown, socket?.state == .running, helloAcknowledged else {
            failed(RTCUnavailable(), generation: generation)
            return
        }
        if let oldID = connectionID {
            supersededConnectionIDs.append(oldID)
            if supersededConnectionIDs.count > 16 { supersededConnectionIDs.removeFirst() }
        }
        resetLink()
        attempt = .relay; reusedForRelay = true; phase = "connect"
        armReadyTimeout(seconds: 15, generation: generation)
        // Run independently of the RTC/deadline task just cancelled by resetLink().
        let revision = linkRevision
        relayRequest = Task { [weak self] in
            guard let self, await self.isCurrentLink(generation: generation, revision: revision) else { return }
            do { try await self.requestLink(["relay"], generation: generation) }
            catch { await self.failed(error, generation: generation) }
        }
    }
    private func isCurrentLink(generation: UUID, revision: Int) -> Bool {
        generation == epoch && revision == linkRevision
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
        guard lastControlReceive.duration(to: .now) < .seconds(75) else { throw LinkError.disconnected }
        for frame in try codec.encode(bytes) {
            guard generation == epoch, outgoingCounter < 9_007_199_254_740_991 else { throw LinkError.disconnected }
            let encrypted = try noise.encrypt(frame)
            if let rtc, selectedTransport != "relay" {
                try await rtc.send(encrypted)
            } else {
                let payload: JSONValue = .object(["connectionId": .string(connectionID), "targetDeviceId": .string(peer.hostDeviceID), "counter": .number(Double(outgoingCounter)), "ciphertext": .string(RemoteWire.base64URL(encrypted))])
                let wire = try JSONEncoder().encode(RemoteWire.envelope("relay", payload))
                guard wire.count <= maxRelayBytes, let text = String(data: wire, encoding: .utf8) else { throw LinkError.invalidResponse }
                outgoingCounter += 1
                try await socket.send(.string(text))
            }
            guard generation == epoch else { throw LinkError.disconnected }
            bytesSent += encrypted.count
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
        if let stale = payload["connectionId"].string,
           stale != connectionID, supersededConnectionIDs.contains(stale),
           ["signal.offer", "signal.answer", "signal.ice", "connect.rejected", "error", "transport.selected", "secure.handshake"].contains(type) {
            return
        }
        lastControlReceive = .now
        switch type {
        case "hello.ack":
            guard !helloAcknowledged, payload["protocol"].number == 1 else { throw LinkError.invalidResponse }
            negotiated = payload["capabilities"].array.compactMap(\.string)
            canTryTURN = canTryTURN || (negotiated.contains("transport.turn") && payload["webrtcEnabled"].bool != false)
            guard negotiated.contains("transport.relay") else { throw LinkError.invalidResponse }
            helloAcknowledged = true
            phase = "connect"
            maxControlBytes = try RemoteWire.integer(payload["maxControlFrameBytes"], minimum: 1, maximum: 64 * 1024)
            maxRelayBytes = try RemoteWire.integer(payload["maxRelayFrameBytes"], minimum: 1, maximum: 1024 * 1024)
            let preferences: [String]
            switch attempt {
            case .direct: preferences = ["lan", "p2p", "relay"]
            case .turn: preferences = ["turn", "relay"]
            case .relay: preferences = ["relay"]
            }
            let available = preferences.filter { negotiated.contains("transport." + $0) }
            if attempt != .relay && (payload["webrtcEnabled"].bool == false || available == ["relay"]) {
                if attempt == .direct && automatic {
                    fallbackToRelay(generation: generation, revision: linkRevision)
                    return
                }
                throw RTCUnavailable()
            }
            if attempt == .direct { negotiateTimeout = directNegotiateTimeoutSeconds }
            else if let milliseconds = payload["webrtcFallbackTimeoutMs"].number, milliseconds.isFinite, milliseconds.rounded() == milliseconds, milliseconds > 0 {
                negotiateTimeout = min(12, max(6, milliseconds / 1000))
            }
            try await requestLink(available, generation: generation)
        case "connect.accepted":
            guard phase == "connect", helloAcknowledged, connectionID == nil, let id = payload["connectionId"].string, !id.isEmpty, id.utf8.count <= 128, !id.contains("\0"), !supersededConnectionIDs.contains(id), identity != nil, payload["relayEndpoint"] == .null else { throw LinkError.invalidResponse }
            connectionID = id
            let revision = linkRevision
            if attempt == .relay { try await startNoise(transport: "relay", generation: generation, revision: revision) }
            else {
                phase = "rtc"
                if attempt == .direct { directAttempted = true; rtcAttempted = true }
                armReadyTimeout(seconds: attempt == .direct ? directNegotiateTimeoutSeconds : 40, generation: generation)
                negotiation = Task { [weak self] in await self?.negotiateRTC(generation: generation, revision: revision) }
            }
        case "signal.answer":
            try validatePeer(payload)
            guard attempt != .relay, let rtc, let sdp = payload["sdp"].string, !sdp.isEmpty else { throw LinkError.invalidResponse }
            rtc.answer(sdp)
        case "signal.ice":
            try validatePeer(payload)
            guard attempt != .relay, let rtc else { throw LinkError.invalidResponse }
            try rtc.candidate(payload["candidate"])
        case "secure.handshake":
            try validatePeer(payload)
            guard payload["step"].number == 2, let encoded = payload["data"].string, let noise, !noise.complete else { throw LinkError.invalidResponse }
            do { try noise.readHandshake(RemoteWire.unbase64URL(encoded)) } catch { throw LinkError.identityChanged }
            guard noise.complete else { throw LinkError.invalidResponse }
            // WSS handshake and UDP DataChannel have independent delivery
            // order. Authenticate the bounded early ciphertexts only now.
            let buffered = earlyCiphertexts; earlyCiphertexts.removeAll(); earlyCiphertextBytes = 0
            for bytes in buffered { earlyFlushedCount += 1; try receiveEncrypted(bytes) }
            phase = "ready"
            readyTimeout?.cancel(); readyTimeout = nil; let completed = ready; ready = nil; completed?.resume()
        case "relay":
            try validatePeer(payload)
            guard selectedTransport == "relay", let noise, noise.complete, let encoded = payload["ciphertext"].string,
                  try RemoteWire.integer(payload["counter"]) == incomingCounter else { throw LinkError.invalidResponse }
            incomingCounter += 1
            try receiveEncrypted(RemoteWire.unbase64URL(encoded))
        case "ping":
            guard let nonce = payload["nonce"].string, !nonce.isEmpty else { throw LinkError.invalidResponse }
            try await sendControl("pong", payload, generation: generation)
        case "pong":
            if let nonce = payload["nonce"].string {
                finishProbe(nonce: nonce, generation: generation, result: .success(()))
            }
        case "transport.selected": break
        case "connect.rejected", "error":
            let error = serviceError(payload)
            if automatic && attempt == .direct && phase != "ready" && Self.canFallback(error) &&
                (payload["connectionId"].string == nil || payload["connectionId"].string == connectionID) {
                fallbackToRelay(generation: generation, revision: linkRevision)
                return
            }
            throw error
        default: throw LinkError.invalidResponse
        }
    }
    private func armReadyTimeout(seconds: Double, generation: UUID) {
        readyTimeout?.cancel()
        let revision = linkRevision
        let strategy = attempt
        readyTimeout = Task { [weak self] in
            do { try await Task.sleep(for: .seconds(seconds)) } catch { return }
            await self?.readyTimedOut(strategy: strategy, generation: generation, revision: revision)
        }
    }
    private func readyTimedOut(strategy: Attempt, generation: UUID, revision: Int) {
        guard !Task.isCancelled, isCurrentLink(generation: generation, revision: revision), ready != nil else { return }
        if strategy == .direct && (phase == "rtc" || phase == "noise") {
            fallbackToRelay(generation: generation, revision: revision)
        } else { failed(LinkError.serviceUnavailable, generation: generation) }
    }
    private func negotiateRTC(generation: UUID, revision: Int) async {
        guard isCurrentLink(generation: generation, revision: revision), let connectionID else { return }
        var servers: [RTCIceServer] = []
        do { servers = try await accounts.iceServers(connectionID: connectionID) }
        catch LinkError.server(let status, _, _) where [401, 403].contains(status) {
            if isCurrentLink(generation: generation, revision: revision) {
                failed(LinkError.server(status, "rtc_authorization", "连接已失效，请重新扫码连接。"), generation: generation)
            }
            return
        }
        catch { } // Upstream permits same-LAN host ICE when STUN is unavailable.
        guard isCurrentLink(generation: generation, revision: revision), !Task.isCancelled else { return }
        let turn = attempt == .turn
        servers = servers.compactMap { $0.forAttempt(turn: turn) }
        guard !turn || !servers.isEmpty else { failed(RTCUnavailable(), generation: generation); return }
        rtcAttempted = true
        let native = makeRTC(); rtc = native
        rtcEvents = Task { [weak self] in
            for await event in native.events {
                guard !Task.isCancelled else { return }
                do { try await self?.rtcEvent(event, generation: generation, revision: revision) }
                catch { await self?.rtcFailed(error, generation: generation, revision: revision); return }
            }
        }
        let selected: RTCSelectedPath
        do {
            selected = try await native.connect(servers: servers, turnOnly: turn, timeout: servers.isEmpty ? min(4, negotiateTimeout) : negotiateTimeout)
            guard isCurrentLink(generation: generation, revision: revision), !Task.isCancelled else { return }
            guard negotiated.contains("transport." + selected.transport), turn ? selected.transport == "turn" : ["lan", "p2p"].contains(selected.transport) else { throw RTCUnavailable() }
        } catch {
            rtcFailed(RTCUnavailable(), generation: generation, revision: revision)
            return
        }
        negotiatedPath = selected
        do { try await startNoise(transport: selected.transport, generation: generation, revision: revision) }
        catch { if isCurrentLink(generation: generation, revision: revision) { failed(error, generation: generation) } }
    }
    private func rtcFailed(_ error: Error, generation: UUID, revision: Int) {
        guard isCurrentLink(generation: generation, revision: revision) else { return }
        if attempt == .direct && phase != "ready" {
            fallbackToRelay(generation: generation, revision: revision)
        } else { failed(error, generation: generation) }
    }
    private func startNoise(transport: String, generation: UUID, revision: Int) async throws {
        guard isCurrentLink(generation: generation, revision: revision), let id = connectionID, let identity else { throw LinkError.disconnected }
        if transport == "relay" { negotiatedPath = nil }
        selectedTransport = transport; relayFallback = transport == "relay" && rtcAttempted
        phase = "noise"; armReadyTimeout(seconds: noiseHandshakeTimeoutSeconds, generation: generation)
        let channel = try NoiseChannel(privateKey: identity.privateKey, remoteKey: RemoteWire.unbase64URL(peer.hostIdentityKey), prologue: NoiseChannel.prologue(connection: id, host: peer.hostDeviceID, client: identity.deviceID))
        noise = channel
        let target: [String: JSONValue] = ["connectionId": .string(id), "targetDeviceId": .string(peer.hostDeviceID)]
        try await sendControl("transport.selected", .object(target.merging(["transport": .string(transport)]) { _, new in new }), generation: generation)
        guard isCurrentLink(generation: generation, revision: revision) else { return }
        try await sendControl("secure.handshake", .object(target.merging(["step": .number(1), "data": .string(RemoteWire.base64URL(try channel.writeHandshake()))]) { _, new in new }), generation: generation)
    }
    private func rtcEvent(_ event: NativeRTCConnection.Event, generation: UUID, revision: Int) async throws {
        guard isCurrentLink(generation: generation, revision: revision) else { return }
        switch event {
        case .signal(let type, let value):
            guard let connectionID, var fields = value.object else { throw LinkError.invalidResponse }
            fields["connectionId"] = .string(connectionID); fields["targetDeviceId"] = .string(peer.hostDeviceID)
            try await sendControl(type, .object(fields), generation: generation)
        case .data(let bytes):
            guard selectedTransport != nil, selectedTransport != "relay" else { throw LinkError.invalidResponse }
            if noise?.complete == true { try receiveEncrypted(bytes) }
            else {
                guard phase == "noise", bytes.count <= 65535, earlyCiphertexts.count < 8, earlyCiphertextBytes + bytes.count <= 512 * 1024 else { throw LinkError.invalidResponse }
                earlyCiphertexts.append(bytes); earlyCiphertextBytes += bytes.count
                earlyBufferedCount += 1
            }
        case .closed:
            rtcFailed(phase == "ready" ? LinkError.disconnected : RTCUnavailable(), generation: generation, revision: revision)
        }
    }
    private func receiveEncrypted(_ bytes: Data) throws {
        guard let noise, noise.complete else { throw LinkError.invalidResponse }
        let plaintext: Data
        do { plaintext = try noise.decrypt(bytes) }
        catch { receiveFailure = "noise_authentication"; throw error }
        bytesReceived += bytes.count
        let complete: Data?
        do { complete = try codec.decode(plaintext) }
        catch { receiveFailure = "secure_fragment"; throw error }
        if let complete {
            do { try receiveRPC(complete) }
            catch { receiveFailure = "rpc_envelope"; throw error }
        }
    }
    static func resolveEvidence(
        noiseComplete: Bool,
        selectedTransport: String?,
        livePath: RTCSelectedPath?,
        negotiatedPath: RTCSelectedPath?,
        bytesSent: Int,
        bytesReceived: Int,
        directAttempted: Bool,
        relayFallback: Bool
    ) -> RemoteTransportEvidence? {
        guard noiseComplete, let selectedTransport else { return nil }
        if selectedTransport == "relay" {
            return RemoteTransportEvidence(selectedTransport: "relay", localCandidateType: nil, remoteCandidateType: nil, candidatePairState: nil, bytesSent: bytesSent, bytesReceived: bytesReceived, directAttempted: directAttempted, relayFallback: relayFallback)
        }
        let selected = livePath ?? negotiatedPath
        return RemoteTransportEvidence(selectedTransport: selected?.transport ?? selectedTransport, localCandidateType: selected?.localType, remoteCandidateType: selected?.remoteType, candidatePairState: selected?.state, bytesSent: bytesSent, bytesReceived: bytesReceived, directAttempted: directAttempted, relayFallback: relayFallback)
    }
    func transportEvidence() async -> RemoteTransportEvidence? {
        let generation = epoch
        guard noise?.complete == true, let selectedTransport else { return nil }
        if selectedTransport == "relay" {
            return Self.resolveEvidence(noiseComplete: true, selectedTransport: selectedTransport, livePath: nil, negotiatedPath: nil, bytesSent: bytesSent, bytesReceived: bytesReceived, directAttempted: directAttempted, relayFallback: relayFallback)
        }
        let live = await rtc?.selectedPath()
        guard generation == epoch else { return nil }
        return Self.resolveEvidence(noiseComplete: noise?.complete == true, selectedTransport: selectedTransport, livePath: live, negotiatedPath: negotiatedPath, bytesSent: bytesSent, bytesReceived: bytesReceived, directAttempted: directAttempted, relayFallback: relayFallback)
    }
    func transportUsageSample() async -> TransportUsageSample? {
        let current = epoch
        guard let evidence = await transportEvidence(), current == epoch else { return nil }
        return TransportUsageSample(session: current, evidence: evidence)
    }
    private func validatePeer(_ payload: JSONValue) throws {
        guard let connectionID, let identity, payload["connectionId"].string == connectionID, payload["targetDeviceId"].string == identity.deviceID else { throw LinkError.invalidResponse }
    }
    private func checkControl(generation: UUID) {
        guard generation == epoch, lastControlReceive.duration(to: .now) >= .seconds(300) else { return }
        failed(LinkError.disconnected, generation: generation)
    }
    private func receiveRPC(_ data: Data) throws {
        let (type, payload) = try RemoteWire.validateEnvelope(RemoteWire.decode(data))
        if type == "event" { return } // The product consumes the owner SSE through loopback.
        guard ["rpc.response", "rpc.error"].contains(type), let id = payload["requestId"].string else { throw LinkError.invalidResponse }
        guard let call = pending.removeValue(forKey: id) else { return } // Late/cancelled calls cannot affect a new request.
        call.timeout.cancel()
        if type == "rpc.response" { call.continuation.resume(returning: payload["result"]) }
        else if payload["code"].string == "INVALID_MESSAGE",
                payload["message"].string == "Unsupported or duplicate request header." {
            call.continuation.resume(throwing: Self.loopbackHeaderRejection)
        } else { call.continuation.resume(throwing: serviceError(payload)) }
    }
    static let loopbackHeaderRejection = LinkError.server(503, "INVALID_MESSAGE", "Unsupported or duplicate request header.")
    private func serviceError(_ payload: JSONValue) -> LinkError {
        let code = payload["code"].string ?? "remote_error"
        if code == "RELAY_NOT_ENTITLED" { return .server(403, code, "直连或 P2P 未能建立，当前账号未开通云端中转（Relay/TURN），请联系管理员开通。") }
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
        #if DEBUG
        if ProcessInfo.processInfo.environment["OPL_LINK_TRACE_RTC"] == "1" {
            let diagnostic: [String: Any] = ["phase": phase, "noiseComplete": noise?.complete == true, "encryptedBytesSent": bytesSent, "encryptedBytesReceived": bytesReceived, "earlyCiphertextBuffered": earlyBufferedCount, "earlyCiphertextFlushed": earlyFlushedCount, "receiveFailure": receiveFailure]
            if let data = try? JSONSerialization.data(withJSONObject: diagnostic, options: [.sortedKeys]) { print("OPL_LINK_SECURE_CLOSED " + String(decoding: data, as: UTF8.self)) }
        }
        #endif
        let normalized = LinkError.normalizeTransportError(error)
        let failure: Error
        if normalized is LinkError || normalized is CancellationError || normalized is RTCUnavailable { failure = normalized }
        else { failure = LinkError.server(503, "transport_" + phase + "_" + String((normalized as NSError).code), LinkError.serviceUnavailable.localizedDescription) }
        resetAttempt(reason: failure)
    }
    func close() {
        isShutDown = true
        connectTask?.cancel(); resumeTask?.cancel()
        resetAttempt(reason: LinkError.disconnected)
    }
    private func resetAttempt(reason: Error) {
        if let probe { finishProbe(nonce: probe.nonce, generation: epoch, result: .failure(reason)) }
        epoch = UUID()
        resetLink()
        phase = "idle"
        controlWatchdog?.cancel(); controlWatchdog = nil
        bytesSent = 0; bytesReceived = 0; negotiated = []; negotiateTimeout = 12
        receiverTask?.cancel(); receiverTask = nil; writer?.cancel(); writer = nil
        socket?.cancel(with: .goingAway, reason: nil); socket = nil
        let completion = ready; ready = nil; completion?.resume(throwing: reason)
        let calls = pending.values; pending.removeAll(); for call in calls { call.timeout.cancel(); call.continuation.resume(throwing: reason) }
        identity = nil
        supersededConnectionIDs.removeAll()
        helloAcknowledged = false; maxControlBytes = 64 * 1024; maxRelayBytes = 1024 * 1024
    }
}
