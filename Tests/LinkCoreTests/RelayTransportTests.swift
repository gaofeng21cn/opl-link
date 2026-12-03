import XCTest
@testable import LinkCore

private final class FixtureICEProtocol: URLProtocol, @unchecked Sendable {
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        guard let url = request.url, url.path == "/api/v1/turn/credentials" else {
            client?.urlProtocol(self, didFailWithError: LinkError.invalidResponse)
            return
        }
        let response = HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: nil)!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(#"{"iceServers":[]}"#.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
}

private final class FixtureRTC: RelayRTC, @unchecked Sendable {
    private let stream = AsyncStream<NativeRTCConnection.Event>.makeStream()
    private let lock = NSLock()
    private var didClose = false
    private let slow: Bool
    private let path = RTCSelectedPath(transport: "lan", localType: "host", remoteType: "host", state: "succeeded")

    init(slow: Bool) { self.slow = slow }
    var events: AsyncStream<NativeRTCConnection.Event> { stream.stream }
    var closed: Bool { lock.withLock { didClose } }
    func connect(servers: [RTCIceServer], turnOnly: Bool, timeout: Double) async throws -> RTCSelectedPath {
        if slow { try await Task.sleep(for: .seconds(10)) }
        return path
    }
    func answer(_ sdp: String) { XCTFail("Superseded RTC answer reached the active link") }
    func candidate(_ payload: JSONValue) throws { XCTFail("Superseded ICE reached the active link") }
    func send(_ bytes: Data) async throws {}
    func selectedPath() async -> RTCSelectedPath? { path }
    func close() {
        lock.withLock { didClose = true }
        stream.continuation.yield(.closed)
        stream.continuation.finish()
    }
}

private final class FixtureRelaySocket: RelaySocket, @unchecked Sendable {
    private let stream = AsyncThrowingStream<URLSessionWebSocketTask.Message, Error>.makeStream()
    private let lock = NSLock()
    private var running = false
    private var frames: [(String, JSONValue)] = []
    private var lastID: String?
    private let host: RemoteAccount
    private let phone: RemoteAccount
    private let rtcAvailable: Bool
    private let answerPing: Bool
    private let dropReuse: Bool
    private let stallDirectNoise: Bool
    private let rejectRelayNotEntitled: Bool
    private var selectedTransport: String?

    init(host: RemoteAccount, phone: RemoteAccount, rtcAvailable: Bool, answerPing: Bool, dropReuse: Bool, stallDirectNoise: Bool, rejectRelayNotEntitled: Bool = false) {
        self.host = host; self.phone = phone
        self.rtcAvailable = rtcAvailable; self.answerPing = answerPing; self.dropReuse = dropReuse
        self.stallDirectNoise = stallDirectNoise
        self.rejectRelayNotEntitled = rejectRelayNotEntitled
    }
    var state: URLSessionTask.State { lock.withLock { running ? .running : .completed } }
    var types: [String] { lock.withLock { frames.map(\.0) } }
    var preferences: [[String]] {
        lock.withLock { frames.filter { $0.0 == "connect.request" }.map { $0.1["preferredTransports"].array.compactMap(\.string) } }
    }
    func resume() { lock.withLock { running = true } }
    func cancel(with closeCode: URLSessionWebSocketTask.CloseCode, reason: Data?) {
        lock.withLock { running = false }
        stream.continuation.finish(throwing: LinkError.disconnected)
    }
    func receive() async throws -> URLSessionWebSocketTask.Message {
        var iterator = stream.stream.makeAsyncIterator()
        guard let next = try await iterator.next() else { throw LinkError.disconnected }
        return next
    }
    func send(_ message: URLSessionWebSocketTask.Message) async throws {
        guard state == .running, case .string(let text) = message else { throw LinkError.disconnected }
        let (type, payload) = try RemoteWire.validateEnvelope(RemoteWire.decode(Data(text.utf8)))
        try lock.withLock {
            frames.append((type, payload))
            switch type {
            case "hello":
                let caps = rtcAvailable ? ["transport.lan", "transport.p2p", "transport.relay"] : ["transport.relay"]
                try emit("hello.ack", [
                    "protocol": .number(1), "capabilities": .array(caps.map(JSONValue.string)),
                    "maxControlFrameBytes": .number(65536), "maxRelayFrameBytes": .number(1048576),
                    "webrtcEnabled": .bool(rtcAvailable), "webrtcFallbackTimeoutMs": .number(12000)
                ])
            case "connect.request":
                if rejectRelayNotEntitled, payload["preferredTransports"].array.compactMap(\.string) == ["relay"] {
                    try emit("error", ["code": .string("RELAY_NOT_ENTITLED"), "message": .string("Cloud relay forwarding is not enabled."), "retryable": .bool(false)])
                    return
                }
                if let old = lastID {
                    if dropReuse { throw LinkError.disconnected }
                    try emit("error", ["code": .string("CONNECTION_REPLACED"), "connectionId": .string(old)])
                    try emit("signal.answer", ["connectionId": .string(old), "targetDeviceId": .string(phone.deviceID), "sdp": .string("stale")])
                    try emit("connect.rejected", ["connectionId": .string(old)])
                }
                let id = UUID().uuidString
                lastID = id
                try emit("connect.accepted", ["connectionId": .string(id)])
            case "transport.selected":
                selectedTransport = payload["transport"].string
            case "secure.handshake":
                if stallDirectNoise && selectedTransport != "relay" { break }
                let id = try XCTUnwrap(payload["connectionId"].string)
                let remoteKey = try RemoteWire.unbase64URL(phone.publicKey)
                let channel = try NoiseChannel(privateKey: host.privateKey, remoteKey: remoteKey,
                    prologue: NoiseChannel.prologue(connection: id, host: host.deviceID, client: phone.deviceID), initiator: false)
                try channel.readHandshake(RemoteWire.unbase64URL(XCTUnwrap(payload["data"].string)))
                try emit("secure.handshake", ["connectionId": .string(id), "targetDeviceId": .string(phone.deviceID),
                    "step": .number(2), "data": .string(RemoteWire.base64URL(try channel.writeHandshake()))])
            case "ping":
                try emit("pong", ["nonce": .string("unrelated-nonce")])
                if answerPing { try emit("pong", ["nonce": payload["nonce"]]) }
            default: break
            }
        }
    }
    private func emit(_ type: String, _ fields: [String: JSONValue]) throws {
        let data = try JSONEncoder().encode(RemoteWire.envelope(type, .object(fields)))
        stream.continuation.yield(.string(String(decoding: data, as: UTF8.self)))
    }
}

private final class SocketRecorder: @unchecked Sendable {
    private let lock = NSLock()
    private var sockets: [FixtureRelaySocket] = []
    var snapshot: [FixtureRelaySocket] { lock.withLock { sockets } }
    func add(_ socket: FixtureRelaySocket) -> FixtureRelaySocket {
        lock.withLock { sockets.append(socket) }
        return socket
    }
}

final class RelayTransportTests: XCTestCase {
    private func fixture(
        slowRTC: Bool, rtcAvailable: Bool = true, answerPing: Bool = true, dropReuse: Bool = false,
        stallDirectNoise: Bool = false, rejectRelayNotEntitled: Bool = false
    ) async throws -> (RelayTransport, SocketRecorder, FixtureRTC) {
        let host = RemoteAccount()
        var phone = RemoteAccount()
        phone.credentials = try RemoteCredentials(.object([
            "accessToken": .string("test-access-token-123456789"), "refreshToken": .string("test-refresh-token-123456789"),
            "accessTokenExpiresAt": .number(4_102_444_800_000), "refreshTokenExpiresAt": .number(4_102_444_800_000)
        ]))
        let peer = RemotePeer(origin: try RemoteServiceOrigin(RemoteServiceOrigin.production),
            accountScope: RemoteWire.base64URL(Data(repeating: 5, count: 32)),
            hostDeviceID: host.deviceID, hostIdentityKey: try host.publicKey)
        let store = TestCredentialStore()
        await store.saveAccount(phone, key: peer.accountKey)
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [FixtureICEProtocol.self]
        let session = URLSession(configuration: config)
        let accounts = RemoteAccountSession(peer: peer, store: store, session: session)
        let sockets = SocketRecorder()
        let rtc = FixtureRTC(slow: slowRTC)
        let identity = phone
        let transport = RelayTransport(peer: peer, accounts: accounts, session: session, directNegotiateTimeoutSeconds: 0.075,
            noiseHandshakeTimeoutSeconds: stallDirectNoise ? 0.05 : 15,
            socketFactory: { _ in sockets.add(FixtureRelaySocket(host: host, phone: identity, rtcAvailable: rtcAvailable,
                answerPing: answerPing, dropReuse: dropReuse, stallDirectNoise: stallDirectNoise,
                rejectRelayNotEntitled: rejectRelayNotEntitled)) }, rtcFactory: { rtc })
        return (transport, sockets, rtc)
    }

    func testSlowDirectReusesSocketAndIgnoresSupersededFrames() async throws {
        let (transport, sockets, rtc) = try await fixture(slowRTC: true)
        let start = ContinuousClock.now
        try await transport.connect()
        XCTAssertLessThan(start.duration(to: .now), .seconds(2))
        XCTAssertEqual(sockets.snapshot.count, 1)
        XCTAssertEqual(sockets.snapshot.first?.preferences, [["lan", "p2p", "relay"], ["relay"]])
        XCTAssertEqual(sockets.snapshot.first?.types.filter { $0 == "hello" }.count, 1)
        XCTAssertTrue(rtc.closed)
        let evidence = await transport.transportEvidence()
        XCTAssertEqual(evidence?.selectedTransport, "relay")
        XCTAssertEqual(evidence?.relayFallback, true)
        await transport.close()
    }

    func testFastDirectCompletesNoiseWithoutRelayRequest() async throws {
        let (transport, sockets, rtc) = try await fixture(slowRTC: false)
        try await transport.connect()
        XCTAssertEqual(sockets.snapshot.count, 1)
        XCTAssertEqual(sockets.snapshot.first?.preferences, [["lan", "p2p", "relay"]])
        XCTAssertFalse(rtc.closed)
        let evidence = await transport.transportEvidence()
        XCTAssertEqual(evidence?.selectedTransport, "lan")
        await transport.close()
    }

    func testDirectNoiseTimeoutReusesSocketAndFallsBackToRelay() async throws {
        let (transport, sockets, rtc) = try await fixture(slowRTC: false, stallDirectNoise: true)
        try await transport.connect()
        XCTAssertEqual(sockets.snapshot.count, 1)
        XCTAssertEqual(sockets.snapshot.first?.preferences, [["lan", "p2p", "relay"], ["relay"]])
        XCTAssertEqual(sockets.snapshot.first?.types.filter { $0 == "secure.handshake" }.count, 2)
        XCTAssertTrue(rtc.closed)
        let evidence = await transport.transportEvidence()
        XCTAssertEqual(evidence?.selectedTransport, "relay")
        await transport.close()
    }

    func testFailedSocketReuseRedialsRelayOnce() async throws {
        let (transport, sockets, _) = try await fixture(slowRTC: true, dropReuse: true)
        try await transport.connect()
        XCTAssertEqual(sockets.snapshot.count, 2)
        XCTAssertEqual(sockets.snapshot.first?.state, .completed)
        XCTAssertEqual(sockets.snapshot.last?.preferences, [["relay"]])
        await transport.close()
    }

    func testMatchingPongPreservesEpochAndSocket() async throws {
        let (transport, sockets, _) = try await fixture(slowRTC: false, rtcAvailable: false)
        let original = try await transport.sessionEpoch()
        try await transport.resumeFromBackground(pingTimeoutSeconds: 0.1)
        let resumed = try await transport.sessionEpoch()
        XCTAssertEqual(resumed, original)
        XCTAssertEqual(sockets.snapshot.count, 1)
        XCTAssertEqual(sockets.snapshot.first?.types.filter { $0 == "ping" }.count, 1)
        await transport.close()
    }

    func testUnrelatedPongTimesOutAndReconnectsAfterClosingOldSocket() async throws {
        let (transport, sockets, _) = try await fixture(slowRTC: false, rtcAvailable: false, answerPing: false)
        let original = try await transport.sessionEpoch()
        try await transport.resumeFromBackground(pingTimeoutSeconds: 0.025)
        let resumed = try await transport.sessionEpoch()
        XCTAssertNotEqual(resumed, original)
        XCTAssertEqual(sockets.snapshot.count, 2)
        XCTAssertEqual(sockets.snapshot.first?.state, .completed)
        XCTAssertEqual(sockets.snapshot.first?.types.filter { $0 == "ping" }.count, 1)
        await transport.close()
    }

    func testRelayNotEntitledStopsFallbackWithClearMessage() async throws {
        let (transport, sockets, _) = try await fixture(slowRTC: true, rejectRelayNotEntitled: true)
        do {
            _ = try await transport.sessionEpoch()
            XCTFail("Expected RELAY_NOT_ENTITLED error")
        } catch let error as LinkError {
            XCTAssertEqual(
                error,
                .server(403, "RELAY_NOT_ENTITLED", "直连或 P2P 未能建立，当前账号未开通云端中转（Relay/TURN），请联系管理员开通。")
            )
        }
        XCTAssertEqual(sockets.snapshot.count, 1)
        await transport.close()
    }
}
