import XCTest
@testable import LinkCore

private final class EvilRelayMemoryStore: RemoteCredentialStore, @unchecked Sendable {
    private let lock = NSLock()
    private var account: RemoteAccount?
    init(_ account: RemoteAccount) { self.account = account }
    func loadAccount(key: String) async -> RemoteAccount? { lock.withLock { account } }
    func saveAccount(_ account: RemoteAccount, key: String) async throws { lock.withLock { self.account = account } }
    func removeAccount(key: String) async { lock.withLock { account = nil } }
}

private final class EvilRelayICEProtocol: URLProtocol, @unchecked Sendable {
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        guard let url = request.url else { return }
        let response = HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: nil)!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(#"{"iceServers":[]}"#.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
}

private final class EvilMITMSocket: RelaySocket, @unchecked Sendable {
    private let stream = AsyncThrowingStream<URLSessionWebSocketTask.Message, Error>.makeStream()
    private let lock = NSLock()
    private var running = false
    private(set) var sentTypes: [String] = []
    private let attacker: RemoteAccount
    private let host: RemoteAccount
    private let phone: RemoteAccount

    init(attacker: RemoteAccount, host: RemoteAccount, phone: RemoteAccount) {
        self.attacker = attacker; self.host = host; self.phone = phone
    }
    var state: URLSessionTask.State { lock.withLock { running ? .running : .completed } }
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
            sentTypes.append(type)
            switch type {
            case "hello":
                let data = try JSONEncoder().encode(RemoteWire.envelope("hello.ack", .object([
                    "protocol": .number(1), "capabilities": .array([.string("transport.relay")]),
                    "maxControlFrameBytes": .number(65536), "maxRelayFrameBytes": .number(1048576),
                    "webrtcEnabled": .bool(false)
                ])))
                stream.continuation.yield(.string(String(decoding: data, as: UTF8.self)))
            case "connect.request":
                let id = UUID().uuidString
                let accepted = try JSONEncoder().encode(RemoteWire.envelope("connect.accepted", .object(["connectionId": .string(id)])))
                stream.continuation.yield(.string(String(decoding: accepted, as: UTF8.self)))
            case "secure.handshake":
                let id = try XCTUnwrap(payload["connectionId"].string)
                // Evil Relay terminates Noise with an attacker static key rather than the pinned host key.
                let channel = try NoiseChannel(
                    privateKey: attacker.privateKey,
                    remoteKey: try RemoteWire.unbase64URL(phone.publicKey),
                    prologue: NoiseChannel.prologue(connection: id, host: host.deviceID, client: phone.deviceID),
                    initiator: false
                )
                _ = try? channel.readHandshake(RemoteWire.unbase64URL(XCTUnwrap(payload["data"].string)))
                let reply = try? channel.writeHandshake()
                let forged = reply ?? Data(repeating: 0xAA, count: 48)
                let frame = try JSONEncoder().encode(RemoteWire.envelope("secure.handshake", .object([
                    "connectionId": .string(id), "targetDeviceId": .string(phone.deviceID),
                    "step": .number(2), "data": .string(RemoteWire.base64URL(forged))
                ])))
                stream.continuation.yield(.string(String(decoding: frame, as: UTF8.self)))
            default: break
            }
        }
    }
}

final class EvilRelayTests: XCTestCase {
    func testNoiseChannelRejectsMITMWrongResponderKeyAndTamperedCiphertext() throws {
        let client = RemoteAccount()
        let realHost = RemoteAccount()
        let attacker = RemoteAccount()
        let prologue = NoiseChannel.prologue(connection: "c1", host: realHost.deviceID, client: client.deviceID)

        let initiator = try NoiseChannel(privateKey: client.privateKey,
                                         remoteKey: try RemoteWire.unbase64URL(realHost.publicKey),
                                         prologue: prologue)
        let evilResponder = try NoiseChannel(privateKey: attacker.privateKey,
                                             remoteKey: try RemoteWire.unbase64URL(client.publicKey),
                                             prologue: prologue, initiator: false)
        let msg1 = try initiator.writeHandshake()
        XCTAssertThrowsError(try evilResponder.readHandshake(msg1))

        let forgedMsg2 = Data(repeating: 7, count: 48)
        XCTAssertThrowsError(try initiator.readHandshake(forgedMsg2))
        XCTAssertFalse(initiator.complete)
    }

    func testRelayTransportAbortsMITMHandshakeBeforeSendingEncryptedRPC() async throws {
        let host = RemoteAccount()
        let attacker = RemoteAccount()
        var phone = RemoteAccount()
        phone.credentials = try RemoteCredentials(.object([
            "accessToken": .string("secret-access-token"), "refreshToken": .string("secret-refresh-token"),
            "accessTokenExpiresAt": .number(4_102_444_800_000), "refreshTokenExpiresAt": .number(4_102_444_800_000)
        ]))
        let peer = RemotePeer(origin: try RemoteServiceOrigin(RemoteServiceOrigin.production),
                              accountScope: RemoteWire.base64URL(Data(repeating: 8, count: 32)),
                              hostDeviceID: host.deviceID, hostIdentityKey: try host.publicKey)
        let store = EvilRelayMemoryStore(phone)
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [EvilRelayICEProtocol.self]
        let session = URLSession(configuration: config)
        let accounts = RemoteAccountSession(peer: peer, store: store, session: session)
        let socket = EvilMITMSocket(attacker: attacker, host: host, phone: phone)
        let transport = RelayTransport(peer: peer, accounts: accounts, session: session,
                                       directNegotiateTimeoutSeconds: 0.05, noiseHandshakeTimeoutSeconds: 0.05,
                                       socketFactory: { _ in socket })

        do {
            try await transport.connect()
            XCTFail("MITM Noise responder must never complete connect()")
        } catch {
            // Expected fail-closed handshake rejection.
        }
        XCTAssertFalse(socket.sentTypes.contains("secure.message"))
        await transport.close()
    }

    func testLinkAPIRecognizesHostIdentityMismatchAndSanitizesBootstrapNames() async throws {
        let host = RemoteAccount()
        var phone = RemoteAccount()
        phone.credentials = try RemoteCredentials(.object([
            "accessToken": .string("secret-access-token"), "refreshToken": .string("secret-refresh-token"),
            "accessTokenExpiresAt": .number(4_102_444_800_000), "refreshTokenExpiresAt": .number(4_102_444_800_000)
        ]))
        let immutablePhone = phone
        let peer = RemotePeer(origin: try RemoteServiceOrigin(RemoteServiceOrigin.production),
                              accountScope: RemoteWire.base64URL(Data(repeating: 3, count: 32)),
                              hostDeviceID: "pinned-host-id",
                              hostIdentityKey: try host.publicKey)
        let api = try LinkAPI(accountPeer: peer, store: EvilRelayMemoryStore(immutablePhone), socketFactory: { _ in
            EvilMITMSocket(attacker: RemoteAccount(), host: host, phone: immutablePhone)
        })

        do {
            try await api.validateHostIdentity(.object(["host": .object(["id": .string("evil-host-id")])]), required: true)
            XCTFail("Expected identityChanged error on mismatched host.id")
        } catch {
            XCTAssertEqual(error as? LinkError, .identityChanged)
        }

        let cleanApi = try LinkAPI(accountPeer: peer, store: EvilRelayMemoryStore(phone))
        do {
            try await cleanApi.validateHostIdentity(.object([:]), required: true)
            XCTFail("Expected identityChanged error when host.id is missing on required bootstrap")
        } catch {
            XCTAssertEqual(error as? LinkError, .identityChanged)
        }
        try await LinkAPI(accountPeer: peer, store: EvilRelayMemoryStore(phone)).validateHostIdentity(
            .object(["host": .object(["id": .string("pinned-host-id")])]), required: true
        )

        let endpoint = try Endpoint("https://relay.example.test")
        let saved = Connection(id: "dev", name: "Trusted Mac", hostID: "legacy-companion-id",
                               endpoint: endpoint, token: "tok", expiresAt: "", remote: peer)
        let controlChars = saved.updatingHostName(from: .object(["host": .object(["id": .string("pinned-host-id"), "name": .string("Bad\nMac")])]))
        XCTAssertEqual(controlChars.name, "Trusted Mac")
        let oversized = saved.updatingHostName(from: .object(["host": .object(["id": .string("pinned-host-id"), "name": .string(String(repeating: "A", count: 129))])]))
        XCTAssertEqual(oversized.name, "Trusted Mac")
        let upgraded = saved.updatingHostName(from: .object(["host": .object(["id": .string("pinned-host-id"), "name": .string("Verified Mac")])]))
        XCTAssertEqual(upgraded.hostID, "pinned-host-id")
        XCTAssertEqual(upgraded.name, "Verified Mac")
    }
}
