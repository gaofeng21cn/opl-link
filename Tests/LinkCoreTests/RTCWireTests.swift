import XCTest
@testable import LinkCore

final class RTCWireTests: XCTestCase {
    func testIPv6LinkLocalIceCandidateIsIgnoredWithoutRejectingOtherCandidates() {
        XCTAssertTrue(NativeRTCConnection.isIgnoredCandidate("candidate:1 1 UDP 2122260223 fe80::1 53421 typ host"))
        XCTAssertTrue(NativeRTCConnection.isIgnoredCandidate("candidate:1 1 UDP 2122260223 FE80::abcd%en0 53421 typ host"))
        XCTAssertFalse(NativeRTCConnection.isIgnoredCandidate("candidate:1 1 UDP 2122260223 fd7a:115c:a1e0::1 53421 typ host"))
        XCTAssertFalse(NativeRTCConnection.isIgnoredCandidate("candidate:1 1 UDP 2122260223 192.168.1.2 53421 typ host"))
        XCTAssertFalse(NativeRTCConnection.isIgnoredCandidate("candidate malformed fe80::1"))
    }

    func testRTCHMatchesUpstreamNetworkOrderAndRejectsReorderedChunks() throws {
        let source = Data((0..<49185).map { UInt8($0 % 251) })
        var encoder = RTCChunkCodec(), decoder = RTCChunkCodec()
        let frames = try encoder.encode(source)
        XCTAssertEqual(frames.count, 7)
        XCTAssertEqual(Array(frames[0].prefix(12)), [82, 84, 67, 72, 0, 0, 0, 1, 0, 0, 0, 7])
        XCTAssertEqual(Array(frames[6].prefix(12)), [82, 84, 67, 72, 0, 0, 0, 1, 0, 6, 0, 7])
        for frame in frames.dropLast() { XCTAssertNil(try decoder.decode(frame)) }
        XCTAssertEqual(try decoder.decode(frames.last!), source)
        XCTAssertThrowsError(try decoder.decode(frames[1]))
        XCTAssertNil(try decoder.decode(frames[0]))
        XCTAssertThrowsError(try decoder.decode(frames[0]))
        XCTAssertThrowsError(try decoder.decode(Data("RTCH".utf8)))
        XCTAssertThrowsError(try encoder.encode(Data(count: RTCChunkCodec.maxBytes + 1)))
        var unchunked = RTCChunkCodec()
        XCTAssertEqual(try unchunked.encode(Data([1, 2])), [Data([1, 2])])
        XCTAssertEqual(try unchunked.decode(Data([1, 2])), Data([1, 2]))
    }
    func testRTCHBoundsInFlightAndStaleAssemblies() throws {
        var sender = RTCChunkCodec(), receiver = RTCChunkCodec()
        let now = Date(), payload = Data(count: 8193)
        var first: [Data] = []
        for _ in 0..<8 { let frames = try sender.encode(payload); first = frames; XCTAssertNil(try receiver.decode(frames[0], now: now)) }
        let ninth = try sender.encode(payload)
        XCTAssertThrowsError(try receiver.decode(ninth[0], now: now))
        XCTAssertThrowsError(try receiver.decode(first[1], now: now.addingTimeInterval(31)))
        XCTAssertNil(try receiver.decode(ninth[0], now: now.addingTimeInterval(31)))
    }
    private func stats(local: String = "host", remote: String = "host", localAddress: String? = "192.168.1.2", remoteAddress: String? = "192.168.1.3", state: String = "succeeded", nominated: Bool = true) -> [JSONValue] {
        [.object(["id": .string("l"), "type": .string("local-candidate"), "candidateType": .string(local), "address": localAddress.map(JSONValue.string) ?? .null]),
         .object(["id": .string("r"), "type": .string("remote-candidate"), "candidateType": .string(remote), "address": remoteAddress.map(JSONValue.string) ?? .null]),
         .object(["id": .string("pair"), "type": .string("candidate-pair"), "localCandidateId": .string("l"), "remoteCandidateId": .string("r"), "state": .string(state), "nominated": .bool(nominated)])]
    }
    func testPathRequiresRealSelectedSucceededPairAndDistinguishesTurnFromRelay() throws {
        XCTAssertEqual(RTCSelectedPath.inspect(stats())?.transport, "lan")
        XCTAssertEqual(RTCSelectedPath.inspect(stats(remote: "prflx", remoteAddress: nil))?.transport, "lan")
        XCTAssertEqual(RTCSelectedPath.inspect(stats(localAddress: "100.100.1.2"))?.transport, "p2p")
        XCTAssertEqual(RTCSelectedPath.inspect(stats(localAddress: "fd7a:115c:a1e0::1"))?.transport, "p2p")
        XCTAssertEqual(RTCSelectedPath.inspect(stats(local: "srflx", localAddress: "203.0.113.3"))?.transport, "p2p")
        XCTAssertEqual(RTCSelectedPath.inspect(stats(remote: "relay"))?.transport, "turn")
        XCTAssertNil(RTCSelectedPath.inspect(stats(state: "in-progress")))
        XCTAssertNil(RTCSelectedPath.inspect(stats(nominated: false)))
        let selected = stats(nominated: false) + [.object(["id": .string("transport"), "type": .string("transport"), "selectedCandidatePairId": .string("pair")])]
        XCTAssertEqual(RTCSelectedPath.inspect(selected)?.transport, "lan")
        let relay = RemoteTransportEvidence(selectedTransport: "relay", localCandidateType: nil, remoteCandidateType: nil, candidatePairState: nil, bytesSent: 42, bytesReceived: 43, directAttempted: true, relayFallback: true)
        let encoded = try JSONValue.decode(JSONEncoder().encode(relay))
        XCTAssertEqual(encoded.object?.count, 8)
        XCTAssertEqual(encoded["candidatePairState"], .null)
        XCTAssertNil(encoded.object?["address"])
    }
    func testIceAttemptFilteringDoesNotLeakTurnCredentialsIntoDirectAttempt() throws {
        let config = try RTCIceServer(.object(["urls": .array([.string("stun:stun.example.test:3478"), .string("turns:turn.example.test:5349")]), "username": .string("ephemeral-test"), "credential": .string("ephemeral-secret")]))
        XCTAssertEqual(config.forAttempt(turn: false)?.urls, ["stun:stun.example.test:3478"])
        XCTAssertNil(config.forAttempt(turn: false)?.credential)
        XCTAssertEqual(config.forAttempt(turn: true)?.urls, ["turns:turn.example.test:5349"])
        XCTAssertEqual(config.forAttempt(turn: true)?.username, "ephemeral-test")
        XCTAssertThrowsError(try RTCIceServer(.object(["urls": .array([.string("stun:valid.test"), .number(1)])])))
        XCTAssertThrowsError(try RTCIceServer(.object(["urls": .string("https://invalid.test")])) )
    }
    func testRelayTransportEvidenceUsesCachedPathFallbackWithoutDroppingSelection() {
        XCTAssertNil(RelayTransport.resolveEvidence(noiseComplete: false, selectedTransport: "lan", livePath: nil, negotiatedPath: nil, bytesSent: 0, bytesReceived: 0, directAttempted: true, relayFallback: false))
        let negotiated = RTCSelectedPath(transport: "lan", localType: "host", remoteType: "host", state: "succeeded")
        let fallback = RelayTransport.resolveEvidence(noiseComplete: true, selectedTransport: "lan", livePath: nil, negotiatedPath: negotiated, bytesSent: 10, bytesReceived: 20, directAttempted: true, relayFallback: false)
        XCTAssertEqual(fallback?.selectedTransport, "lan")
        XCTAssertEqual(fallback?.candidatePairState, "succeeded")
        let relay = RelayTransport.resolveEvidence(noiseComplete: true, selectedTransport: "relay", livePath: negotiated, negotiatedPath: negotiated, bytesSent: 1, bytesReceived: 2, directAttempted: true, relayFallback: true)
        XCTAssertEqual(relay?.selectedTransport, "relay")
        XCTAssertNil(relay?.candidatePairState)
    }
}
