import Foundation

/// DSH Remote v1 adaptive client. The scoped token authenticates transport;
/// all HTTP business data, including the desktop claim, stays inside pinned IK.
actor RelayTransport {
    private struct RTCUnavailable: Error {}
    private enum Attempt { case direct, turn, relay }
    private var attempt = Attempt.direct
    private var rtc: NativeRTCConnection?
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
    private let session: URLSession
    private var socket: URLSessionWebSocketTask?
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

    init(peer: RemotePeer, accounts: RemoteAccountSession, session: URLSession) {
        self.peer = peer; self.accounts = accounts; self.session = session
    }
    func connect() async throws {
        guard !isShutDown else { throw LinkError.disconnected }
        if noise?.complete == true, socket != nil { return }
        if let connectTask { return try await connectTask.value }
        let task = Task { try await self.open() }; connectTask = task
        do { try await task.value; connectTask = nil }
        catch { connectTask = nil; throw error }
    }
    private func open() async throws {
        directAttempted = false; rtcAttempted = false; relayFallback = false
        #if DEBUG
        let mode = ProcessInfo.processInfo.environment["OPL_LINK_TEST_TRANSPORT"]
        let attempts: [Attempt] = mode == "relay" ? [.relay] : mode == "turn" ? [.turn, .relay] : [.direct, .turn, .relay]
        #else
        let attempts: [Attempt] = [.direct, .turn, .relay]
        #endif
        for candidate in attempts {
            try Task.checkCancellation()
            attempt = candidate
            do { try await openAttempt(); return }
            catch is RTCUnavailable { continue } // No business request has been sent.
        }
        throw LinkError.serviceUnavailable
    }
    private func openAttempt() async throws {
        guard !isShutDown else { throw LinkError.disconnected }
        resetAttempt(reason: LinkError.disconnected)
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
        let websocket = session.webSocketTask(with: request); websocket.maximumMessageSize = 1024 * 1024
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
                readyTimeout = Task { [weak self] in
                    do { try await Task.sleep(for: .seconds(15)); await self?.failed(LinkError.serviceUnavailable, generation: generation) } catch { }
                }
                Task {
                    do { try await self.sendControl("hello", .object(["role": .string("client"), "deviceId": .string(account.deviceID), "accessToken": .string(credentials.accessToken), "protocols": .array([.number(1)]), "capabilities": .array(["transport.lan", "transport.p2p", "transport.turn", "transport.relay"].map(JSONValue.string))]), generation: generation) }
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
        lastControlReceive = .now
        switch type {
        case "hello.ack":
            guard !helloAcknowledged, payload["protocol"].number == 1 else { throw LinkError.invalidResponse }
            negotiated = payload["capabilities"].array.compactMap(\.string)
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
            if attempt != .relay && (payload["webrtcEnabled"].bool == false || available == ["relay"]) { throw RTCUnavailable() }
            if let milliseconds = payload["webrtcFallbackTimeoutMs"].number, milliseconds.isFinite, milliseconds.rounded() == milliseconds, milliseconds > 0 {
                negotiateTimeout = min(12, max(6, milliseconds / 1000))
            }
            try await sendControl("connect.request", .object(["hostDeviceId": .string(peer.hostDeviceID), "preferredTransports": .array(available.map(JSONValue.string))]), generation: generation)
        case "connect.accepted":
            guard helloAcknowledged, connectionID == nil, let id = payload["connectionId"].string, !id.isEmpty, id.utf8.count <= 128, !id.contains("\0"), identity != nil, payload["relayEndpoint"] == .null else { throw LinkError.invalidResponse }
            connectionID = id
            armReadyTimeout(seconds: 40, generation: generation)
            if attempt == .relay { try await startNoise(transport: "relay", generation: generation) }
            else {
                phase = "rtc"
                negotiation = Task { [weak self] in await self?.negotiateRTC(generation: generation) }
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
        case "pong", "transport.selected": break
        case "connect.rejected", "error": throw serviceError(payload)
        default: throw LinkError.invalidResponse
        }
    }
    private func armReadyTimeout(seconds: Double, generation: UUID) {
        readyTimeout?.cancel()
        readyTimeout = Task { [weak self] in
            do { try await Task.sleep(for: .seconds(seconds)); await self?.failed(LinkError.serviceUnavailable, generation: generation) } catch { }
        }
    }
    private func negotiateRTC(generation: UUID) async {
        guard generation == epoch, let connectionID else { return }
        var servers: [RTCIceServer] = []
        do { servers = try await accounts.iceServers(connectionID: connectionID) }
        catch LinkError.server(let status, _, _) where [401, 403].contains(status) { failed(LinkError.server(status, "rtc_authorization", "连接已失效，请重新扫码连接。"), generation: generation); return }
        catch { } // Upstream permits same-LAN host ICE when STUN is unavailable.
        guard generation == epoch, !Task.isCancelled else { return }
        let turn = attempt == .turn
        servers = servers.compactMap { $0.forAttempt(turn: turn) }
        guard !turn || !servers.isEmpty else { failed(RTCUnavailable(), generation: generation); return }
        if !turn { directAttempted = true }
        rtcAttempted = true
        let native = NativeRTCConnection(); rtc = native
        rtcEvents = Task { [weak self] in
            for await event in native.events {
                guard !Task.isCancelled else { return }
                do { try await self?.rtcEvent(event, generation: generation) }
                catch { await self?.failed(error, generation: generation); return }
            }
        }
        do {
            let selected = try await native.connect(servers: servers, turnOnly: turn, timeout: servers.isEmpty ? min(4, negotiateTimeout) : negotiateTimeout)
            guard generation == epoch, !Task.isCancelled else { return }
            guard negotiated.contains("transport." + selected.transport), turn ? selected.transport == "turn" : ["lan", "p2p"].contains(selected.transport) else { throw RTCUnavailable() }
            negotiatedPath = selected
            try await startNoise(transport: selected.transport, generation: generation)
        } catch {
            guard generation == epoch else { return }
            failed(RTCUnavailable(), generation: generation)
        }
    }
    private func startNoise(transport: String, generation: UUID) async throws {
        guard generation == epoch, let id = connectionID, let identity else { throw LinkError.disconnected }
        if transport == "relay" { negotiatedPath = nil }
        selectedTransport = transport; relayFallback = transport == "relay" && rtcAttempted
        try await sendControl("transport.selected", .object(["connectionId": .string(id), "targetDeviceId": .string(peer.hostDeviceID), "transport": .string(transport)]), generation: generation)
        phase = "noise"; armReadyTimeout(seconds: 15, generation: generation)
        let channel = try NoiseChannel(privateKey: identity.privateKey, remoteKey: RemoteWire.unbase64URL(peer.hostIdentityKey), prologue: NoiseChannel.prologue(connection: id, host: peer.hostDeviceID, client: identity.deviceID))
        noise = channel
        try await sendControl("secure.handshake", .object(["connectionId": .string(id), "targetDeviceId": .string(peer.hostDeviceID), "step": .number(1), "data": .string(RemoteWire.base64URL(try channel.writeHandshake()))]), generation: generation)
    }
    private func rtcEvent(_ event: NativeRTCConnection.Event, generation: UUID) async throws {
        guard generation == epoch else { return }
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
            failed(noise?.complete == true ? LinkError.disconnected : RTCUnavailable(), generation: generation)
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
        guard generation == epoch, lastControlReceive.duration(to: .now) >= .seconds(75) else { return }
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
        connectTask?.cancel()
        resetAttempt(reason: LinkError.disconnected)
    }
    private func resetAttempt(reason: Error) {
        epoch = UUID(); negotiation?.cancel(); negotiation = nil; rtcEvents?.cancel(); rtcEvents = nil; rtc?.close(); rtc = nil
        controlWatchdog?.cancel(); controlWatchdog = nil
        selectedTransport = nil; negotiatedPath = nil; bytesSent = 0; bytesReceived = 0; negotiated = []; negotiateTimeout = 12
        earlyCiphertexts.removeAll(); earlyCiphertextBytes = 0
        earlyBufferedCount = 0; earlyFlushedCount = 0; receiveFailure = "none"
        receiverTask?.cancel(); receiverTask = nil; writer?.cancel(); writer = nil
        socket?.cancel(with: .goingAway, reason: nil); socket = nil
        readyTimeout?.cancel(); readyTimeout = nil; let completion = ready; ready = nil; completion?.resume(throwing: reason)
        let calls = pending.values; pending.removeAll(); for call in calls { call.timeout.cancel(); call.continuation.resume(throwing: reason) }
        connectionID = nil; noise = nil; identity = nil; codec = SecureMessageCodec()
        incomingCounter = 0; outgoingCounter = 0; helloAcknowledged = false; maxControlBytes = 64 * 1024; maxRelayBytes = 1024 * 1024
    }
}
