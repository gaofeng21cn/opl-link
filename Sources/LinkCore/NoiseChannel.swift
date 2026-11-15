import Foundation
import Crypto
import Noise

/// A narrow fixed-suite binding. Noise owns handshake, key derivation and UInt64
/// nonce state; RelayTransport serializes every write and rejects the session on error.
final class NoiseChannel {
    private var handshake: Noise.HandshakeState?
    private var sender: Noise.CipherState?
    private var receiver: Noise.CipherState?
    init(privateKey: Data, remoteKey: Data, prologue: Data, ephemeralKey: Data? = nil, initiator: Bool = true) throws {
        let remote = try Curve25519.KeyAgreement.PublicKey(rawRepresentation: remoteKey)
        handshake = try Noise.HandshakeState(config: .init(
            cipherSuite: .init(keyCurve: .x25519, cipher: .ChaChaPoly1305, hashFunction: .sha256),
            handshake: initiator ? .IK_Initiator(remoteStatic: remote) : .IK_Responder,
            prologue: Array(prologue), staticKeypair: try .init(rawRepresentation: privateKey),
            ephemeralKeypair: try ephemeralKey.map { try .init(rawRepresentation: $0) }))
        self.initiator = initiator
    }
    private let initiator: Bool
    var complete: Bool { sender != nil && receiver != nil }
    func writeHandshake(_ payload: Data = Data()) throws -> Data {
        guard let handshake else { throw LinkError.invalidResponse }
        let (bytes, c1, c2) = try handshake.writeMessage(payload: Array(payload)); finish(c1, c2)
        return Data(bytes)
    }
    @discardableResult func readHandshake(_ data: Data) throws -> Data {
        guard data.count <= 65535, let handshake else { throw LinkError.invalidResponse }
        let (payload, c1, c2) = try handshake.readMessage(Array(data)); finish(c1, c2)
        return Data(payload)
    }
    private func finish(_ c1: Noise.CipherState?, _ c2: Noise.CipherState?) {
        if let c1, let c2 { sender = initiator ? c1 : c2; receiver = initiator ? c2 : c1; handshake = nil }
    }
    func encrypt(_ data: Data) throws -> Data {
        guard data.count + 16 <= 65535, let sender else { throw LinkError.invalidResponse }
        return Data(try sender.encrypt(plaintext: Array(data)))
    }
    func decrypt(_ data: Data) throws -> Data {
        guard data.count <= 65535, data.count >= 16, let receiver else { throw LinkError.invalidResponse }
        return Data(try receiver.decrypt(ciphertext: Array(data)))
    }
    static func prologue(connection: String, host: String, client: String) -> Data {
        Data("DSH-REMOTE\0v=1\0connection=\(connection)\0host=\(host)\0client=\(client)".utf8)
    }
}
