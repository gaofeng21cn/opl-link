import CryptoKit
import XCTest
@testable import OPL_Link

final class EnvelopeCryptoTests: XCTestCase {
    func testRoundTripUsesLowerSnakeCaseAndUnpaddedBase64URL() throws {
        let pair = DemoPairingMaterial.make()
        var ios = try EnvelopeCodec(material: pair.ios)
        var desktop = try EnvelopeCodec(material: pair.desktop)
        let command = RemoteCommand(requestID: "request-1", actionID: .conversationRefresh)
        let envelope = try ios.sealCommand(command, direction: .iosToDesktop)
        let decoded = try desktop.openCommand(envelope, direction: .iosToDesktop)

        XCTAssertEqual(decoded, command)
        XCTAssertEqual(envelope.senderSequence, 1)
        XCTAssertFalse(envelope.nonce.contains("="))
        XCTAssertFalse(envelope.ciphertext.contains("="))
        let data = try WireJSON.encoder().encode(envelope)
        let object = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
        XCTAssertEqual(Set(object.keys), ["protocol_version", "pair_id", "sender_device_id", "recipient_device_id", "key_epoch", "sender_sequence", "nonce", "ciphertext"])
    }

    func testTamperAndWrongDirectionalKeyAreRejected() throws {
        let pair = DemoPairingMaterial.make()
        var ios = try EnvelopeCodec(material: pair.ios)
        var desktop = try EnvelopeCodec(material: pair.desktop)
        let envelope = try ios.sealCommand(RemoteCommand(actionID: .conversationList), direction: .iosToDesktop)

        var tampered = envelope
        let replacement = envelope.ciphertext.first == "A" ? "B" : "A"
        tampered = EncryptedEnvelope(pairID: envelope.pairID, senderDeviceID: envelope.senderDeviceID, recipientDeviceID: envelope.recipientDeviceID, keyEpoch: envelope.keyEpoch, senderSequence: envelope.senderSequence, nonce: envelope.nonce, ciphertext: replacement + envelope.ciphertext.dropFirst())
        XCTAssertThrowsError(try desktop.openCommand(tampered, direction: .iosToDesktop)) { error in
            XCTAssertEqual(error as? EnvelopeCryptoError, .authenticationFailed)
        }

        XCTAssertThrowsError(try desktop.openCommand(envelope, direction: .desktopToIOS)) { error in
            XCTAssertEqual(error as? EnvelopeCryptoError, .authenticationFailed)
        }
    }

    func testSenderSequenceIsAuthenticatedByTheEnvelope() throws {
        let pair = DemoPairingMaterial.make()
        var ios = try EnvelopeCodec(material: pair.ios)
        var desktop = try EnvelopeCodec(material: pair.desktop)
        let command = RemoteCommand(actionID: .conversationList)
        let envelope = try ios.sealCommand(command, direction: .iosToDesktop)
        let tampered = EncryptedEnvelope(
            pairID: envelope.pairID,
            senderDeviceID: envelope.senderDeviceID,
            recipientDeviceID: envelope.recipientDeviceID,
            keyEpoch: envelope.keyEpoch,
            senderSequence: envelope.senderSequence + 1,
            nonce: envelope.nonce,
            ciphertext: envelope.ciphertext
        )

        XCTAssertThrowsError(try desktop.openCommand(tampered, direction: .iosToDesktop)) { error in
            XCTAssertEqual(error as? EnvelopeCryptoError, .authenticationFailed)
        }
        XCTAssertEqual(try desktop.openCommand(envelope, direction: .iosToDesktop), command)
    }

    func testSequenceNonceAndRequestReplayAreRejected() throws {
        let pair = DemoPairingMaterial.make()
        var ios = try EnvelopeCodec(material: pair.ios)
        var desktop = try EnvelopeCodec(material: pair.desktop)
        let envelope = try ios.sealCommand(RemoteCommand(requestID: "same-request", actionID: .conversationList), direction: .iosToDesktop)
        _ = try desktop.openCommand(envelope, direction: .iosToDesktop)
        XCTAssertThrowsError(try desktop.openCommand(envelope, direction: .iosToDesktop)) { error in
            XCTAssertEqual(error as? EnvelopeCryptoError, .replayedSequence)
        }

        var dedupe = RequestDeduplicator()
        XCTAssertTrue(dedupe.accept("same-request"))
        XCTAssertFalse(dedupe.accept("same-request"))
    }

    func testHKDFDirectionalKeysProduceDifferentAuthenticatedChannels() throws {
        let pair = DemoPairingMaterial.make()
        var ios = try EnvelopeCodec(material: pair.ios)
        var desktop = try EnvelopeCodec(material: pair.desktop)
        let event = RemoteEvent(eventType: .desktopHeartbeat)
        let envelope = try desktop.sealEvent(event, direction: .desktopToIOS)
        XCTAssertEqual(try ios.openEvent(envelope, direction: .desktopToIOS), event)
        XCTAssertThrowsError(try ios.openEvent(envelope, direction: .iosToDesktop))
    }

    func testCrossRepositoryFixedAESGCMVector() throws {
        let iosPrivate = Data(hex: "77076d0a7318a57d3c16c17251b26645df4c2f87ebc0992ab177fba51db92c2a")
        let desktopPublic = Data(hex: "de9edb7d7b7dc1b4d35b61c2ece435373f8343c85b78674dadfc7e146f882b4f")
        let material = PairKeyMaterial(
            pairID: "pair-test-001",
            deviceID: "ios-test-device",
            peerDeviceID: "desktop-test-device",
            privateKeyData: iosPrivate,
            peerPublicKeyData: desktopPublic,
            deviceCredential: Data(repeating: 0, count: 32)
        )
        let codec = try EnvelopeCodec(material: material)
        let key = codec.directionalKey(for: .iosToDesktop)
        XCTAssertEqual(Data(key.withUnsafeBytes { Data($0) }).hex, "6017bf36ae1274c1168a217e69737e9792226ab555e0447dddec1b278f15de59")
        let aad = Data("protocol_version=23:opl_remote_transport.v1|pair_id=13:pair-test-001|sender_device_id=15:ios-test-device|recipient_device_id=19:desktop-test-device|key_epoch=1:1|sender_sequence=1:1|channel_direction=14:ios_to_desktop".utf8)
        let nonce = try AES.GCM.Nonce(data: Data(hex: "000102030405060708090a0b"))
        let sealed = try AES.GCM.seal(Data("OPL Link wire vector v1".utf8), using: key, nonce: nonce, authenticating: aad)
        XCTAssertEqual((sealed.ciphertext + sealed.tag).hex, "c90ce480a4b58bf4d5c076ee419a3661510728dcf874430328912093e560fccc293cd3535ea01c")
    }

    func testPairingAuthenticationStringVector() {
        XCTAssertEqual(
            PairingAuthenticationString.derive(
                pairID: "pair-test-001",
                desktopPublicKey: "3p7bfXt9wbTTW2HC7OQ1Nz-DQ8hbeGdNrfx-FG-IK08",
                iosPublicKey: "hSDwCYkwp1R0i33ctD73Wg2_Og0mOBr066SpjqqbTmo"
            ),
            "867 604"
        )
    }
}

private extension Data {
    init(hex: String) {
        var bytes: [UInt8] = []
        let characters = Array(hex.utf8)
        for index in stride(from: 0, to: characters.count, by: 2) {
            let high = Self.hexValue(characters[index])
            let low = Self.hexValue(characters[index + 1])
            bytes.append((high << 4) | low)
        }
        self.init(bytes)
    }

    static func hexValue(_ value: UInt8) -> UInt8 {
        switch value {
        case 48...57: return value - 48
        case 65...70: return value - 55
        default: return value - 87
        }
    }

    var hex: String { map { String(format: "%02x", $0) }.joined() }
}
