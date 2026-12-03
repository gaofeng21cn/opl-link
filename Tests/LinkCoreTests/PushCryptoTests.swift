import Crypto
import Foundation
import XCTest
@testable import LinkCore

final class PushCryptoTests: XCTestCase {
    private struct Vector: Decodable {
        let version: Int
        let suite: String
        let infoUtf8: String
        let recipientPrivateKeyB64: String
        let recipientPublicKeyB64: String
        let encapsulatedKeyB64: String
        let plaintextUtf8: String
        let ciphertextB64: String
    }

    private func vector() throws -> Vector {
        let root = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .deletingLastPathComponent()
        let data = try Data(contentsOf: root.appendingPathComponent("fixtures/push-hpke-vector.json"))
        return try JSONDecoder().decode(Vector.self, from: data)
    }

    func testOpensNodeRFC9180Vector() throws {
        guard #available(macOS 14, *) else { throw XCTSkip("HPKE requires macOS 14") }
        let vector = try vector()
        XCTAssertEqual(vector.version, 1)
        XCTAssertEqual(vector.suite, "X25519_SHA256_AES_GCM_256")
        XCTAssertEqual(vector.infoUtf8, String(decoding: PushCrypto.info, as: UTF8.self))
        let privateKey = try Curve25519.KeyAgreement.PrivateKey(rawRepresentation: RemoteWire.unbase64(vector.recipientPrivateKeyB64))
        XCTAssertEqual(privateKey.publicKey.rawRepresentation, Data(base64Encoded: vector.recipientPublicKeyB64))
        let plaintext = try PushCrypto.open(
            RemoteWire.unbase64(vector.ciphertextB64),
            encapsulatedKey: RemoteWire.unbase64(vector.encapsulatedKeyB64),
            with: privateKey
        )
        XCTAssertEqual(String(data: plaintext, encoding: .utf8), vector.plaintextUtf8)
        print("HPKE_VECTOR_VERIFIED suite=\(vector.suite) plaintext_bytes=\(plaintext.count)")
    }

    func testSealsOpensAndRejectsTampering() throws {
        guard #available(macOS 14, *) else { throw XCTSkip("HPKE requires macOS 14") }
        let keys = PushCrypto.generateKeyPair()
        let plaintext = Data("push payload".utf8)
        let sealed = try PushCrypto.seal(plaintext, to: keys.publicKey)
        XCTAssertEqual(try PushCrypto.open(sealed.ciphertext, encapsulatedKey: sealed.encapsulatedKey, with: keys.privateKey), plaintext)
        var tampered = sealed.ciphertext
        tampered[tampered.startIndex] ^= 0x01
        XCTAssertThrowsError(try PushCrypto.open(tampered, encapsulatedKey: sealed.encapsulatedKey, with: keys.privateKey))
    }

    func testKeyStoreKeepsTheSameRecipientKey() throws {
        let store = PushKeyStore.shared
        let first = try store.loadOrCreate()
        let second = try store.loadOrCreate()
        XCTAssertEqual(first.rawRepresentation, second.rawRepresentation)
    }
}
