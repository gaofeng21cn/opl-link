import CryptoKit
import Foundation

struct LocalSnapshot: Codable, Equatable, Sendable {
    var conversations: [ConversationSummary]
    var messages: [String: [ConversationMessage]]
    var approvals: [String: ApprovalRequest]
    var draft: String

    init(
        conversations: [ConversationSummary] = [],
        messages: [String: [ConversationMessage]] = [:],
        approvals: [String: ApprovalRequest] = [:],
        draft: String = ""
    ) {
        self.conversations = conversations
        self.messages = messages
        self.approvals = approvals
        self.draft = draft
    }

    enum CodingKeys: String, CodingKey {
        case conversations
        case messages
        case approvals
        case draft
    }

    private enum LegacyCodingKeys: String, CodingKey {
        case tasks
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        if let current = try container.decodeIfPresent([ConversationSummary].self, forKey: .conversations) {
            conversations = current
        } else {
            let legacy = try decoder.container(keyedBy: LegacyCodingKeys.self)
            conversations = try legacy.decodeIfPresent([ConversationSummary].self, forKey: .tasks) ?? []
        }
        messages = try container.decodeIfPresent([String: [ConversationMessage]].self, forKey: .messages) ?? [:]
        approvals = try container.decodeIfPresent([String: ApprovalRequest].self, forKey: .approvals) ?? [:]
        draft = try container.decodeIfPresent(String.self, forKey: .draft) ?? ""
    }
}

private struct ProtectedSnapshotEnvelope: Codable {
    let version: Int
    let nonce: String
    let ciphertext: String
}

final class ProtectedAppStorage {
    private let directory: URL
    private let snapshotURL: URL
    private let legacySnapshotURL: URL
    private let keychain: KeychainStore
    private let keyAccount = "cache.projection_encryption_key"
    private let associatedData = Data("opl-link.cache.v1".utf8)

    init(directory: URL? = nil, keychain: KeychainStore = SystemKeychainStore()) {
        let base = directory ?? FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("OPLLink", isDirectory: true)
        self.directory = base
        self.snapshotURL = base.appendingPathComponent("local-projection.bin")
        self.legacySnapshotURL = base.appendingPathComponent("local-projection.json")
        self.keychain = keychain
    }

    func load() throws -> LocalSnapshot {
        if FileManager.default.fileExists(atPath: snapshotURL.path) {
            let envelope = try WireJSON.decoder().decode(ProtectedSnapshotEnvelope.self, from: Data(contentsOf: snapshotURL))
            guard envelope.version == 1,
                  let nonceData = Base64URL.decode(envelope.nonce),
                  let combined = Base64URL.decode(envelope.ciphertext),
                  combined.count >= 16
            else { throw ProtectedStorageError.invalidEnvelope }
            let box = try AES.GCM.SealedBox(
                nonce: try AES.GCM.Nonce(data: nonceData),
                ciphertext: combined.dropLast(16),
                tag: combined.suffix(16)
            )
            let plaintext = try AES.GCM.open(box, using: try encryptionKey(), authenticating: associatedData)
            return try WireJSON.decoder().decode(LocalSnapshot.self, from: plaintext)
        }

        guard FileManager.default.fileExists(atPath: legacySnapshotURL.path) else { return LocalSnapshot() }
        let legacyData = try Data(contentsOf: legacySnapshotURL)
        let snapshot = try WireJSON.decoder().decode(LocalSnapshot.self, from: legacyData)
        try save(snapshot)
        try FileManager.default.removeItem(at: legacySnapshotURL)
        return snapshot
    }

    func save(_ snapshot: LocalSnapshot) throws {
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        let nonce = AES.GCM.Nonce()
        let plaintext = try WireJSON.encoder().encode(snapshot)
        let box = try AES.GCM.seal(plaintext, using: try encryptionKey(), nonce: nonce, authenticating: associatedData)
        let envelope = ProtectedSnapshotEnvelope(
            version: 1,
            nonce: Base64URL.encode(Data(nonce)),
            ciphertext: Base64URL.encode(box.ciphertext + box.tag)
        )
        let data = try WireJSON.encoder().encode(envelope)
        try data.write(to: snapshotURL, options: [.atomic])
        try FileManager.default.setAttributes(
            [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication],
            ofItemAtPath: snapshotURL.path
        )
    }

    func clear() throws {
        for url in [snapshotURL, legacySnapshotURL] {
            guard FileManager.default.fileExists(atPath: url.path) else { continue }
            try FileManager.default.removeItem(at: url)
        }
    }

    var fileURL: URL { snapshotURL }

    private func encryptionKey() throws -> SymmetricKey {
        if let data = try keychain.read(keyAccount) {
            guard data.count == 32 else { throw ProtectedStorageError.invalidKey }
            return SymmetricKey(data: data)
        }
        let data = SymmetricKey(size: .bits256).withUnsafeBytes { Data($0) }
        try keychain.write(data, for: keyAccount)
        return SymmetricKey(data: data)
    }
}

enum ProtectedStorageError: Error, Equatable {
    case invalidEnvelope
    case invalidKey
}
