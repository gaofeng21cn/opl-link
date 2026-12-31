import Crypto
import Foundation
import Testing
@testable import LinkCore

@Suite("PushCrypto RFC 9180 HPKE")
struct PushCryptoTests {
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

    private func loadVector() throws -> Vector {
        let root = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .deletingLastPathComponent()
        let data = try Data(contentsOf: root.appendingPathComponent("fixtures/push-hpke-vector.json"))
        return try JSONDecoder().decode(Vector.self, from: data)
    }

    @Test func opensNodeRFC9180Vector() throws {
        guard #available(macOS 14, *) else { return }
        let vector = try loadVector()
        #expect(vector.version == 1)
        #expect(vector.suite == "X25519_SHA256_AES_GCM_256")
        #expect(vector.infoUtf8 == String(decoding: PushCrypto.info, as: UTF8.self))
        let privateKey = try Curve25519.KeyAgreement.PrivateKey(rawRepresentation: RemoteWire.unbase64(vector.recipientPrivateKeyB64))
        #expect(privateKey.publicKey.rawRepresentation == Data(base64Encoded: vector.recipientPublicKeyB64))
        let plaintext = try PushCrypto.open(
            RemoteWire.unbase64(vector.ciphertextB64),
            encapsulatedKey: RemoteWire.unbase64(vector.encapsulatedKeyB64),
            with: privateKey
        )
        #expect(String(data: plaintext, encoding: .utf8) == vector.plaintextUtf8)
    }

    @Test func sealsOpensAndRejectsTampering() throws {
        guard #available(macOS 14, *) else { return }
        let keys = PushCrypto.generateKeyPair()
        let plaintext = Data("push payload".utf8)
        let sealed = try PushCrypto.seal(plaintext, to: keys.publicKey)
        #expect(try PushCrypto.open(sealed.ciphertext, encapsulatedKey: sealed.encapsulatedKey, with: keys.privateKey) == plaintext)
        var tampered = sealed.ciphertext
        tampered[tampered.startIndex] ^= 0x01
        #expect(throws: (any Error).self) {
            try PushCrypto.open(tampered, encapsulatedKey: sealed.encapsulatedKey, with: keys.privateKey)
        }
    }

    @Test func keyStoreKeepsTheSameRecipientKey() throws {
        let store = PushKeyStore.shared
        let first = try store.loadOrCreate()
        let second = try store.loadOrCreate()
        #expect(first.rawRepresentation == second.rawRepresentation)
    }
}
