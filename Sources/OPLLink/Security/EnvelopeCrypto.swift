import CryptoKit
import Foundation

enum Base64URL {
    static func encode(_ data: Data) -> String {
        data.base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .trimmingCharacters(in: CharacterSet(charactersIn: "="))
    }

    static func decode(_ string: String) -> Data? {
        guard string.range(of: "[^A-Za-z0-9_-]", options: .regularExpression) == nil else { return nil }
        var value = string.replacingOccurrences(of: "-", with: "+")
            .replacingOccurrences(of: "_", with: "/")
        let padding = (4 - value.count % 4) % 4
        value.append(String(repeating: "=", count: padding))
        return Data(base64Encoded: value)
    }
}

struct PendingRevocationReceipt: Codable, Equatable, Sendable {
    let id: String
    let token: String
}

struct PendingIdempotencyOperation: Codable, Equatable, Sendable {
    let idempotencyKey: String
    let requestFingerprint: String

    init(idempotencyKey: String = UUID().uuidString, requestFingerprint: String) {
        self.idempotencyKey = idempotencyKey
        self.requestFingerprint = requestFingerprint
    }
}

struct PairKeyMaterial: Codable, Equatable, Sendable {
    let schemaVersion: Int
    let provider: String
    let pairID: String
    let deviceID: String
    let peerDeviceID: String
    let privateKeyData: Data
    let peerPublicKeyData: Data
    let deviceCredential: Data
    let keyEpoch: UInt64
    var nextOutboundSequence: UInt64
    var lastInboundSequence: UInt64
    let serviceOrigin: URL?
    let contentMetadata: CohortMetadata?
    var pendingRevocationReceipt: PendingRevocationReceipt?
    var pendingRevocationIdempotencyKey: String?
    var pendingRenameOperation: PendingIdempotencyOperation?
    var pendingPushRegistrationOperation: PendingIdempotencyOperation?
    var pendingPushDeletionOperation: PendingIdempotencyOperation?
    var pendingRevocationPushDeletionCompleted: Bool

    init(
        pairID: String,
        deviceID: String,
        peerDeviceID: String,
        privateKeyData: Data,
        peerPublicKeyData: Data,
        deviceCredential: Data,
        keyEpoch: UInt64 = 1,
        nextOutboundSequence: UInt64 = 1,
        lastInboundSequence: UInt64 = 0,
        brokerURL: URL? = nil,
        serviceOrigin: URL? = nil,
        contentMetadata: CohortMetadata? = nil,
        pendingRevocationReceipt: PendingRevocationReceipt? = nil,
        pendingRevocationIdempotencyKey: String? = nil,
        pendingRenameOperation: PendingIdempotencyOperation? = nil,
        pendingPushRegistrationOperation: PendingIdempotencyOperation? = nil,
        pendingPushDeletionOperation: PendingIdempotencyOperation? = nil,
        pendingRevocationPushDeletionCompleted: Bool = false,
        provider: String = "ably",
        schemaVersion: Int = 2
    ) {
        self.schemaVersion = schemaVersion
        self.provider = provider
        self.pairID = pairID
        self.deviceID = deviceID
        self.peerDeviceID = peerDeviceID
        self.privateKeyData = privateKeyData
        self.peerPublicKeyData = peerPublicKeyData
        self.deviceCredential = deviceCredential
        self.keyEpoch = keyEpoch
        self.nextOutboundSequence = nextOutboundSequence
        self.lastInboundSequence = lastInboundSequence
        self.serviceOrigin = serviceOrigin ?? brokerURL
        self.contentMetadata = contentMetadata
        self.pendingRevocationReceipt = pendingRevocationReceipt
        self.pendingRevocationIdempotencyKey = pendingRevocationIdempotencyKey
        self.pendingRenameOperation = pendingRenameOperation
        self.pendingPushRegistrationOperation = pendingPushRegistrationOperation
        self.pendingPushDeletionOperation = pendingPushDeletionOperation
        self.pendingRevocationPushDeletionCompleted = pendingRevocationPushDeletionCompleted
    }

    enum CodingKeys: String, CodingKey {
        case schemaVersion = "schema_version"
        case provider
        case pairID = "pair_id"
        case deviceID = "device_id"
        case peerDeviceID = "peer_device_id"
        case privateKeyData = "private_key_data"
        case peerPublicKeyData = "peer_public_key_data"
        case deviceCredential = "device_credential"
        case keyEpoch = "key_epoch"
        case nextOutboundSequence = "next_outbound_sequence"
        case lastInboundSequence = "last_inbound_sequence"
        case serviceOrigin = "service_origin"
        case contentMetadata = "content_metadata"
        case pendingRevocationReceipt = "pending_revocation_receipt"
        case pendingRevocationIdempotencyKey = "pending_revocation_idempotency_key"
        case pendingRenameOperation = "pending_rename_operation"
        case pendingPushRegistrationOperation = "pending_push_registration_operation"
        case pendingPushDeletionOperation = "pending_push_deletion_operation"
        case pendingRevocationPushDeletionCompleted = "pending_revocation_push_deletion_completed"
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        schemaVersion = try container.decode(Int.self, forKey: .schemaVersion)
        provider = try container.decode(String.self, forKey: .provider)
        pairID = try container.decode(String.self, forKey: .pairID)
        deviceID = try container.decode(String.self, forKey: .deviceID)
        peerDeviceID = try container.decode(String.self, forKey: .peerDeviceID)
        privateKeyData = try container.decode(Data.self, forKey: .privateKeyData)
        peerPublicKeyData = try container.decode(Data.self, forKey: .peerPublicKeyData)
        deviceCredential = try container.decode(Data.self, forKey: .deviceCredential)
        keyEpoch = try container.decode(UInt64.self, forKey: .keyEpoch)
        nextOutboundSequence = try container.decode(UInt64.self, forKey: .nextOutboundSequence)
        lastInboundSequence = try container.decode(UInt64.self, forKey: .lastInboundSequence)
        serviceOrigin = try container.decodeIfPresent(URL.self, forKey: .serviceOrigin)
        contentMetadata = try container.decodeIfPresent(CohortMetadata.self, forKey: .contentMetadata)
        pendingRevocationReceipt = try container.decodeIfPresent(PendingRevocationReceipt.self, forKey: .pendingRevocationReceipt)
        pendingRevocationIdempotencyKey = try container.decodeIfPresent(String.self, forKey: .pendingRevocationIdempotencyKey)
        pendingRenameOperation = try container.decodeIfPresent(PendingIdempotencyOperation.self, forKey: .pendingRenameOperation)
        pendingPushRegistrationOperation = try container.decodeIfPresent(PendingIdempotencyOperation.self, forKey: .pendingPushRegistrationOperation)
        pendingPushDeletionOperation = try container.decodeIfPresent(PendingIdempotencyOperation.self, forKey: .pendingPushDeletionOperation)
        pendingRevocationPushDeletionCompleted = try container.decodeIfPresent(Bool.self, forKey: .pendingRevocationPushDeletionCompleted) ?? false
        guard schemaVersion == 2, !provider.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            throw EnvelopeCryptoError.invalidKeyEpoch
        }
    }

    var brokerURL: URL? { serviceOrigin }

    /// The broker's active bearer is kept in the existing Keychain credential slot.
    /// It is opaque text, so callers must restore the original string rather than re-encode it.
    var activeCredentialString: String? {
        String(data: deviceCredential, encoding: .utf8)
    }

    static func demo(pairID: String = "demo-pair") -> PairKeyMaterial {
        let iosPrivate = Data(repeating: 0x17, count: 32)
        let desktopPrivate = Data(repeating: 0x26, count: 32)
        let desktopPublic: Data
        do {
            desktopPublic = try Curve25519.KeyAgreement.PrivateKey(rawRepresentation: desktopPrivate)
                .publicKey.rawRepresentation
        } catch {
            preconditionFailure("Demo key material must be valid")
        }
        return PairKeyMaterial(
            pairID: pairID,
            deviceID: "ios-demo-device",
            peerDeviceID: "desktop-demo-device",
            privateKeyData: iosPrivate,
            peerPublicKeyData: desktopPublic,
            deviceCredential: Data("demo-claim-token".utf8),
            serviceOrigin: URL(string: "https://demo.invalid"),
            contentMetadata: CohortMetadata(lock: .demo)
        )
    }
}

enum EnvelopeCryptoError: Error, Equatable, LocalizedError {
    case invalidProtocolVersion
    case invalidRecipient
    case invalidSender
    case invalidKeyEpoch
    case invalidBase64
    case invalidNonce
    case authenticationFailed
    case replayedSequence
    case replayedNonce
    case sequenceOverflow

    var errorDescription: String? {
        switch self {
        case .invalidProtocolVersion: return "不支持的 transport protocol version"
        case .invalidRecipient: return "消息接收方不匹配"
        case .invalidSender: return "消息发送方不匹配"
        case .invalidKeyEpoch: return "key epoch 不匹配"
        case .invalidBase64: return "消息二进制编码无效"
        case .invalidNonce: return "nonce 长度无效"
        case .authenticationFailed: return "消息认证失败"
        case .replayedSequence: return "消息序列已重放或回退"
        case .replayedNonce: return "消息 nonce 已重放"
        case .sequenceOverflow: return "消息序列耗尽"
        }
    }
}

struct SequenceLedger: Sendable {
    private(set) var nextOutboundSequence: UInt64
    private(set) var lastInboundSequence: UInt64
    private var receivedNonces: Set<String>
    private(set) var observedGap: Bool

    init(nextOutboundSequence: UInt64 = 1, lastInboundSequence: UInt64 = 0, receivedNonces: Set<String> = []) {
        self.nextOutboundSequence = nextOutboundSequence
        self.lastInboundSequence = lastInboundSequence
        self.receivedNonces = receivedNonces
        self.observedGap = false
    }

    mutating func takeOutboundSequence() throws -> UInt64 {
        guard nextOutboundSequence > 0 else { throw EnvelopeCryptoError.sequenceOverflow }
        let value = nextOutboundSequence
        guard nextOutboundSequence < UInt64.max else { throw EnvelopeCryptoError.sequenceOverflow }
        nextOutboundSequence += 1
        return value
    }

    func validateInbound(sequence: UInt64, nonce: String) throws {
        guard sequence > lastInboundSequence else { throw EnvelopeCryptoError.replayedSequence }
        guard !receivedNonces.contains(nonce) else { throw EnvelopeCryptoError.replayedNonce }
    }

    mutating func commitInbound(sequence: UInt64, nonce: String) {
        if lastInboundSequence > 0 && sequence > lastInboundSequence + 1 {
            observedGap = true
        }
        lastInboundSequence = sequence
        receivedNonces.insert(nonce)
        if receivedNonces.count > 128 {
            receivedNonces.remove(receivedNonces.first!)
        }
    }

    var recentNonces: Set<String> { receivedNonces }
}

struct RequestDeduplicator: Sendable {
    private var seen: Set<String> = []

    mutating func accept(_ requestID: String) -> Bool {
        guard !seen.contains(requestID) else { return false }
        seen.insert(requestID)
        if seen.count > 256 { seen.remove(seen.first!) }
        return true
    }
}

struct EnvelopeCodec: Sendable {
    private(set) var material: PairKeyMaterial
    private var ledger: SequenceLedger
    private let sharedSecret: SharedSecret

    init(material: PairKeyMaterial) throws {
        let privateKey = try Curve25519.KeyAgreement.PrivateKey(rawRepresentation: material.privateKeyData)
        let peerKey = try Curve25519.KeyAgreement.PublicKey(rawRepresentation: material.peerPublicKeyData)
        self.material = material
        self.ledger = SequenceLedger(
            nextOutboundSequence: material.nextOutboundSequence,
            lastInboundSequence: material.lastInboundSequence
        )
        self.sharedSecret = try privateKey.sharedSecretFromKeyAgreement(with: peerKey)
    }

    var observedSequenceGap: Bool { ledger.observedGap }

    mutating func sealCommand(_ command: RemoteCommand, direction: RemoteDirection) throws -> EncryptedEnvelope {
        let plaintext = try WireJSON.encoder().encode(command)
        return try seal(plaintext: plaintext, direction: direction)
    }

    mutating func sealEvent(_ event: RemoteEvent, direction: RemoteDirection) throws -> EncryptedEnvelope {
        let plaintext = try WireJSON.encoder().encode(event)
        return try seal(plaintext: plaintext, direction: direction)
    }

    mutating func openCommand(_ envelope: EncryptedEnvelope, direction: RemoteDirection) throws -> RemoteCommand {
        try WireJSON.decoder().decode(RemoteCommand.self, from: open(envelope, direction: direction))
    }

    mutating func openEvent(_ envelope: EncryptedEnvelope, direction: RemoteDirection) throws -> RemoteEvent {
        try WireJSON.decoder().decode(RemoteEvent.self, from: open(envelope, direction: direction))
    }

    mutating func persistableMaterial() -> PairKeyMaterial {
        material.nextOutboundSequence = ledger.nextOutboundSequence
        material.lastInboundSequence = ledger.lastInboundSequence
        return material
    }

    private mutating func seal(plaintext: Data, direction: RemoteDirection) throws -> EncryptedEnvelope {
        let sequence = try ledger.takeOutboundSequence()
        let nonce = AES.GCM.Nonce()
        let nonceData = Data(nonce)
        let aad = associatedData(
            pairID: material.pairID,
            senderDeviceID: material.deviceID,
            recipientDeviceID: material.peerDeviceID,
            keyEpoch: material.keyEpoch,
            senderSequence: sequence,
            direction: direction
        )
        let box: AES.GCM.SealedBox
        do {
            box = try AES.GCM.seal(plaintext, using: directionalKey(for: direction), nonce: nonce, authenticating: aad)
        } catch {
            throw EnvelopeCryptoError.authenticationFailed
        }
        return EncryptedEnvelope(
            pairID: material.pairID,
            senderDeviceID: material.deviceID,
            recipientDeviceID: material.peerDeviceID,
            keyEpoch: material.keyEpoch,
            senderSequence: sequence,
            nonce: Base64URL.encode(nonceData),
            ciphertext: Base64URL.encode(box.ciphertext + box.tag)
        )
    }

    private mutating func open(_ envelope: EncryptedEnvelope, direction: RemoteDirection) throws -> Data {
        guard envelope.protocolVersion == EncryptedEnvelope.protocolVersion else { throw EnvelopeCryptoError.invalidProtocolVersion }
        guard envelope.pairID == material.pairID else { throw EnvelopeCryptoError.invalidKeyEpoch }
        guard envelope.senderDeviceID == material.peerDeviceID else { throw EnvelopeCryptoError.invalidSender }
        guard envelope.recipientDeviceID == material.deviceID else { throw EnvelopeCryptoError.invalidRecipient }
        guard envelope.keyEpoch == material.keyEpoch else { throw EnvelopeCryptoError.invalidKeyEpoch }
        guard let nonceData = Base64URL.decode(envelope.nonce), nonceData.count == 12 else { throw EnvelopeCryptoError.invalidNonce }
        guard let combinedCiphertext = Base64URL.decode(envelope.ciphertext), combinedCiphertext.count >= 16 else { throw EnvelopeCryptoError.invalidBase64 }
        try ledger.validateInbound(sequence: envelope.senderSequence, nonce: envelope.nonce)
        let ciphertext = combinedCiphertext.dropLast(16)
        let tag = combinedCiphertext.suffix(16)
        let box: AES.GCM.SealedBox
        do {
            box = try AES.GCM.SealedBox(
                nonce: try AES.GCM.Nonce(data: nonceData),
                ciphertext: ciphertext,
                tag: tag
            )
            let plaintext = try AES.GCM.open(
                box,
                using: directionalKey(for: direction),
                authenticating: associatedData(
                    pairID: envelope.pairID,
                    senderDeviceID: envelope.senderDeviceID,
                    recipientDeviceID: envelope.recipientDeviceID,
                    keyEpoch: envelope.keyEpoch,
                    senderSequence: envelope.senderSequence,
                    direction: direction
                )
            )
            ledger.commitInbound(sequence: envelope.senderSequence, nonce: envelope.nonce)
            return plaintext
        } catch let error as EnvelopeCryptoError {
            throw error
        } catch {
            throw EnvelopeCryptoError.authenticationFailed
        }
    }

    func directionalKey(for direction: RemoteDirection) -> SymmetricKey {
        let info = Data("opl_remote_transport.v1|key_epoch=\(material.keyEpoch)|direction=\(direction.rawValue)".utf8)
        return sharedSecret.hkdfDerivedSymmetricKey(
            using: SHA256.self,
            salt: Data(material.pairID.utf8),
            sharedInfo: info,
            outputByteCount: 32
        )
    }

    private func associatedData(
        pairID: String,
        senderDeviceID: String,
        recipientDeviceID: String,
        keyEpoch: UInt64,
        senderSequence: UInt64,
        direction: RemoteDirection
    ) -> Data {
        let fields = [
            ("protocol_version", EncryptedEnvelope.protocolVersion),
            ("pair_id", pairID),
            ("sender_device_id", senderDeviceID),
            ("recipient_device_id", recipientDeviceID),
            ("key_epoch", String(keyEpoch)),
            ("sender_sequence", String(senderSequence)),
            ("channel_direction", direction.rawValue),
        ]
        let normalized = fields.map { name, value in
            let byteCount = value.lengthOfBytes(using: .utf8)
            return "\(name)=\(byteCount):\(value)"
        }.joined(separator: "|")
        return Data(normalized.utf8)
    }
}

enum PairingAuthenticationString {
    static func derive(pairID: String, desktopPublicKey: String, iosPublicKey: String) -> String {
        let fields = [
            ("pair_id", pairID),
            ("desktop_public_key", desktopPublicKey),
            ("ios_public_key", iosPublicKey),
        ]
        let input = fields.map { name, value in
            "\(name)=\(value.lengthOfBytes(using: .utf8)):\(value)"
        }.joined(separator: "|")
        let digest = SHA256.hash(data: Data(input.utf8))
        let value = digest.prefix(4).reduce(UInt32(0)) { partial, byte in
            (partial << 8) | UInt32(byte)
        } % 1_000_000
        let digits = String(format: "%06u", value)
        return "\(digits.prefix(3)) \(digits.suffix(3))"
    }
}

enum SensitiveLogPolicy {
    static let forbiddenFields: Set<String> = [
        "conversation_content", "conversation_text", "task_content", "task_text", "workspace_path", "invitation_code", "claim_secret", "manual_code",
        "desktop_pair_token", "ios_claim_token", "device_credential", "private_key", "pair_master_key",
        "usersig", "tencent_sdkapp_secret", "capability_token", "ably_api_key", "jwt", "refresh_token"
    ]

    static func safeFields(_ fields: [String: String]) -> [String: String] {
        fields.filter { !forbiddenFields.contains($0.key.lowercased()) }
    }

    static func event(name: String, state: PairingState) -> String {
        "opl_link event=\(name) state=\(state.rawValue)"
    }
}
