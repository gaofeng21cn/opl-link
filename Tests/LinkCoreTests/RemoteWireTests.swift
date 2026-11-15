import XCTest
@testable import LinkCore

final class RemoteWireTests: XCTestCase {
    func testUpstreamFullNoiseIKVector() throws {
        let fixture = try JSONValue.decode(Data(contentsOf: Bundle.module.url(forResource: "noise-ik", withExtension: "json", subdirectory: "Fixtures")!))["vectors"].array[0]
        func bytes(_ value: JSONValue) throws -> Data { try RemoteWire.unbase64URL(XCTUnwrap(value.string)) }
        let initiator = try NoiseChannel(privateKey: bytes(fixture["staticKeys"]["initiator"]["privateKey"]), remoteKey: bytes(fixture["staticKeys"]["responder"]["publicKey"]), prologue: bytes(fixture["prologue"]["bytes"]), ephemeralKey: bytes(fixture["ephemeralPrivateKeys"]["initiator"]))
        let responder = try NoiseChannel(privateKey: bytes(fixture["staticKeys"]["responder"]["privateKey"]), remoteKey: bytes(fixture["staticKeys"]["initiator"]["publicKey"]), prologue: bytes(fixture["prologue"]["bytes"]), ephemeralKey: bytes(fixture["ephemeralPrivateKeys"]["responder"]), initiator: false)
        let message1 = try initiator.writeHandshake(bytes(fixture["handshake"]["message1"]["payload"]))
        XCTAssertEqual(message1, try bytes(fixture["handshake"]["message1"]["message"]))
        XCTAssertEqual(try responder.readHandshake(message1), try bytes(fixture["handshake"]["message1"]["payload"]))
        let message2 = try responder.writeHandshake(bytes(fixture["handshake"]["message2"]["payload"]))
        XCTAssertEqual(message2, try bytes(fixture["handshake"]["message2"]["message"]))
        XCTAssertEqual(try initiator.readHandshake(message2), try bytes(fixture["handshake"]["message2"]["payload"]))
        XCTAssertTrue(initiator.complete); XCTAssertTrue(responder.complete)
        for vector in fixture["transport"].array {
            let from = vector["sender"].string == "initiator" ? initiator : responder
            let to = vector["sender"].string == "initiator" ? responder : initiator
            let ciphertext = try from.encrypt(bytes(vector["plaintext"]))
            XCTAssertEqual(ciphertext, try bytes(vector["ciphertext"]))
            XCTAssertEqual(try to.decrypt(ciphertext), try bytes(vector["plaintext"]))
        }
        var bad = try initiator.encrypt(Data("must authenticate".utf8)); bad[0] ^= 1
        XCTAssertThrowsError(try responder.decrypt(bad))
    }
    func testStrictJSONAndCanonicalBase64() throws {
        for wire in [#"{"deviceId":"a","deviceId":"b"}"#, #"{"deviceId":"a","\u0064eviceId":"b"}"#, #"{"nested":{"x":1,"x":2}}"#, "[1,]", "{\"x\":NaN}"] {
            XCTAssertThrowsError(try RemoteWire.decode(Data(wire.utf8)), wire)
        }
        XCTAssertThrowsError(try RemoteWire.decode(Data([0x22,0xff,0x22])))
        XCTAssertEqual(try RemoteWire.unbase64URL("AQI"), Data([1,2]))
        for value in ["AR", "AQI=", "AQ+", "A", ""] { XCTAssertThrowsError(try RemoteWire.unbase64URL(value)) }
        XCTAssertThrowsError(try RemoteWire.integer(.number(9_007_199_254_740_992)))
        XCTAssertThrowsError(try RemoteWire.integer(.number(1.5)))
        XCTAssertThrowsError(try RemoteWire.integer(.number(-1)))
    }
    func testFragmentsMatchUpstreamBoundsAndRejectReplayOrder() throws {
        let source = Data((0..<(512 * 1024)).map { UInt8($0 % 251) })
        var encoder = SecureMessageCodec(), decoder = SecureMessageCodec()
        let frames = try encoder.encode(source)
        XCTAssertEqual(frames[0].prefix(17), Data([68,83,72,70,1,0,0,0,1,0,0,0,11,0,8,0,0]))
        for frame in frames.dropLast() { XCTAssertNil(try decoder.decode(frame)) }
        XCTAssertEqual(try decoder.decode(frames.last!), source)
        var bad = SecureMessageCodec(); XCTAssertThrowsError(try bad.decode(frames[1]))
        var replay = SecureMessageCodec(); _ = try replay.decode(frames[0]); XCTAssertThrowsError(try replay.decode(frames[0]))
        XCTAssertThrowsError(try encoder.encode(Data(count: RemoteWire.maxMessageBytes + 1)))
        var truncated = frames[0]; truncated.removeLast(); XCTAssertThrowsError(try decoder.decode(truncated))
    }
    func testReconnectRetainsReadingButRequiresFreshApprovalAuthority() throws {
        var old = SessionProjection()
        old.replaceDirectory(try JSONValue.decode(Data(#"[{"id":"thread","cwd":"/work","turns":[]}]"#.utf8)))
        try old.replaceThread(JSONValue.decode(Data(#"{"id":"thread","cwd":"/work","turns":[]}"#.utf8)))
        old.replaceRequests(try JSONValue.decode(Data(#"[{"id":1,"method":"item/commandExecution/requestApproval","params":{"threadId":"thread"}}]"#.utf8)))
        old.isSynchronized = true
        let pending = try XCTUnwrap(old.requests.first), restored = SessionProjection(restoring: old)
        XCTAssertEqual(restored.selected?.id, old.selected?.id)
        XCTAssertEqual(restored.conversations.map(\.id), old.conversations.map(\.id))
        XCTAssertNotEqual(restored.epoch, old.epoch); XCTAssertFalse(restored.canWrite)
        XCTAssertTrue(restored.requests.isEmpty); XCTAssertFalse(restored.owns(pending))
    }
}
