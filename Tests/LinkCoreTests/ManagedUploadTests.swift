import XCTest
@testable import LinkCore

final class ManagedUploadTests: XCTestCase {
    func testManagedAppendBudgetAndMultipartIntegrityThroughActualWireCodecs() throws {
        // Include slash-only base64: escaping those slashes in the inner JSON
        // would otherwise double its size before the second base64 layer.
        let length = 1024 * 1024 + 117
        for source in [Data((0..<length).map { UInt8($0 % 251) }), Data(repeating: 255, count: length)] {
            let phone = RemoteAccount(), host = RemoteAccount()
            let prologue = NoiseChannel.prologue(connection: UUID().uuidString, host: host.deviceID, client: phone.deviceID)
            let sender = try NoiseChannel(privateKey: phone.privateKey, remoteKey: RemoteWire.unbase64URL(host.publicKey), prologue: prologue)
            let receiver = try NoiseChannel(privateKey: host.privateKey, remoteKey: RemoteWire.unbase64URL(phone.publicKey), prologue: prologue, initiator: false)
            try receiver.readHandshake(sender.writeHandshake())
            try sender.readHandshake(receiver.writeHandshake())
            var secureOut = SecureMessageCodec(), secureIn = SecureMessageCodec()
            var rtcOut = RTCChunkCodec(), rtcIn = RTCChunkCodec()
            var restored = Data(), offset = 0, count = 0, maximumWireBytes = 0
            while offset < source.count {
                let (end, part) = LinkAPI.uploadPart(source, offset: offset, managed: true)
                let params = try LinkAPI.remoteOpenParameters(id: UUID().uuidString, path: "uploads/" + UUID().uuidString, method: "PUT", body: part, headers: ["Authorization": "Bearer " + String(repeating: "x", count: 1024)])
                let envelope = RemoteWire.envelope("rpc.request", .object(["method": .string("loopback.call"), "params": params]))
                let bytes = try JSONEncoder().encode(envelope)
                XCTAssertLessThan(bytes.count, 256 * 1024)
                var received: Data?, wireBytes = 0
                for frame in try secureOut.encode(bytes) {
                    for chunk in try rtcOut.encode(sender.encrypt(frame)) {
                        wireBytes += chunk.count
                        if let ciphertext = try rtcIn.decode(chunk), let message = try secureIn.decode(receiver.decrypt(ciphertext)) { received = message }
                    }
                }
                XCTAssertLessThan(wireBytes, 256 * 1024)
                maximumWireBytes = max(maximumWireBytes, wireBytes)
                let decoded = try RemoteWire.decode(XCTUnwrap(received))
                let encodedBody = try XCTUnwrap(decoded["payload"]["params"]["body"].string)
                let body = try RemoteWire.decode(RemoteWire.unbase64(encodedBody))
                XCTAssertEqual(try RemoteWire.integer(body["offset"]), restored.count)
                let appended = try RemoteWire.unbase64(XCTUnwrap(body["base64"].string))
                XCTAssertLessThanOrEqual(appended.count, 131072)
                XCTAssertEqual(appended.count, end - offset)
                restored.append(appended); offset = end; count += 1
            }
            XCTAssertEqual(count, 9)
            XCTAssertEqual(restored, source)
            let original = try Attachment(name: "source.bin", mimeType: "application/octet-stream", data: source)
            let uploaded = try Attachment(name: "uploaded.bin", mimeType: "application/octet-stream", data: restored)
            XCTAssertEqual(uploaded.sha256, original.sha256)
            print("OPL_LINK_MANAGED_UPLOAD_BUDGET maxWireBytes=\(maximumWireBytes) parts=\(count) sourceBytes=\(source.count)")
        }
    }

    func testDirectUploadRetainsServerMaximumChunk() throws {
        let source = Data(repeating: 255, count: 524288 + 117)
        let first = LinkAPI.uploadPart(source, offset: 0, managed: false)
        let last = LinkAPI.uploadPart(source, offset: first.end, managed: false)
        XCTAssertEqual(first.end, 524288)
        XCTAssertEqual(try RemoteWire.unbase64(XCTUnwrap(first.body["base64"].string)), source.prefix(524288))
        XCTAssertEqual(try RemoteWire.integer(last.body["offset"]), 524288)
        XCTAssertEqual(try RemoteWire.unbase64(XCTUnwrap(last.body["base64"].string)), source.suffix(117))
        XCTAssertEqual(last.end, source.count)
    }

    func testCompletedUploadStatusAcceptsCompleteAndLegacyReady() {
        XCTAssertTrue(LinkAPI.isCompletedUploadStatus("complete"))
        XCTAssertTrue(LinkAPI.isCompletedUploadStatus("ready"))
        XCTAssertFalse(LinkAPI.isCompletedUploadStatus("uploading"))
        XCTAssertFalse(LinkAPI.isCompletedUploadStatus("failed"))
        XCTAssertFalse(LinkAPI.isCompletedUploadStatus(""))
        XCTAssertFalse(LinkAPI.isCompletedUploadStatus(nil))
    }
}
