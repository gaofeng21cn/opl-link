import Foundation
import Security

protocol KeychainStore: AnyObject {
    func read(_ key: String) throws -> Data?
    func write(_ data: Data, for key: String) throws
    func delete(_ key: String) throws
}

enum KeychainStoreError: Error, Equatable {
    case unexpectedStatus(OSStatus)
}

final class SystemKeychainStore: KeychainStore {
    private let service: String

    init(service: String = "com.onepersonlab.link") {
        self.service = service
    }

    func read(_ key: String) throws -> Data? {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: key,
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne,
        ]
        var result: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &result)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess else { throw KeychainStoreError.unexpectedStatus(status) }
        return result as? Data
    }

    func write(_ data: Data, for key: String) throws {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: key,
        ]
        let update: [String: Any] = [
            kSecValueData as String: data,
            kSecAttrAccessible as String: kSecAttrAccessibleWhenUnlockedThisDeviceOnly,
        ]
        let status = SecItemUpdate(query as CFDictionary, update as CFDictionary)
        if status == errSecItemNotFound {
            var insert = query
            update.forEach { insert[$0.key] = $0.value }
            let insertStatus = SecItemAdd(insert as CFDictionary, nil)
            guard insertStatus == errSecSuccess else { throw KeychainStoreError.unexpectedStatus(insertStatus) }
        } else if status != errSecSuccess {
            throw KeychainStoreError.unexpectedStatus(status)
        }
    }

    func delete(_ key: String) throws {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: key,
        ]
        let status = SecItemDelete(query as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else {
            throw KeychainStoreError.unexpectedStatus(status)
        }
    }
}

final class InMemoryKeychainStore: KeychainStore {
    private var values: [String: Data] = [:]

    func read(_ key: String) throws -> Data? { values[key] }

    func write(_ data: Data, for key: String) throws { values[key] = data }

    func delete(_ key: String) throws { values.removeValue(forKey: key) }

    var isEmpty: Bool { values.isEmpty }
}

struct PendingPairingRecord: Codable, Equatable, Sendable {
    let pairingID: String
    let brokerURL: URL
    let deviceID: String
    let privateKeyData: Data
    let desktopPublicKeyData: Data
    let authorizationToken: String
    let authenticationString: String
    let expiresAt: Date
}

final class PairSecretStore {
    private let keychain: KeychainStore
    private let materialAccount = "pair.key_material"
    private let pendingAccount = "pair.pending_confirmation"

    init(keychain: KeychainStore) {
        self.keychain = keychain
    }

    func load() throws -> PairKeyMaterial? {
        guard let data = try keychain.read(materialAccount) else { return nil }
        return try WireJSON.decoder().decode(PairKeyMaterial.self, from: data)
    }

    func save(_ material: PairKeyMaterial) throws {
        try keychain.write(WireJSON.encoder().encode(material), for: materialAccount)
    }

    func loadPending() throws -> PendingPairingRecord? {
        guard let data = try keychain.read(pendingAccount) else { return nil }
        return try WireJSON.decoder().decode(PendingPairingRecord.self, from: data)
    }

    func savePending(_ pending: PendingPairingRecord) throws {
        try keychain.write(WireJSON.encoder().encode(pending), for: pendingAccount)
    }

    func clearPending() throws {
        try keychain.delete(pendingAccount)
    }

    func clear() throws {
        try keychain.delete(materialAccount)
        try keychain.delete(pendingAccount)
    }
}
