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
    let operationID: String
    let idempotencyKey: String
    let pairingID: String
    let brokerURL: URL
    let claimSecret: String
    let deviceID: String
    let privateKeyData: Data
    let desktopPublicKeyData: Data
    let authorizationToken: String?
    let authenticationString: String?
    let expiresAt: Date

    private enum CodingKeys: String, CodingKey {
        case operationID
        case idempotencyKey
        case pairingID
        case brokerURL
        case claimSecret
        case deviceID
        case privateKeyData
        case desktopPublicKeyData
        case authorizationToken
        case authenticationString
        case expiresAt
    }

    init(
        operationID: String,
        idempotencyKey: String,
        pairingID: String,
        brokerURL: URL,
        claimSecret: String,
        deviceID: String,
        privateKeyData: Data,
        desktopPublicKeyData: Data,
        authorizationToken: String?,
        authenticationString: String?,
        expiresAt: Date
    ) {
        self.operationID = operationID
        self.idempotencyKey = idempotencyKey
        self.pairingID = pairingID
        self.brokerURL = brokerURL
        self.claimSecret = claimSecret
        self.deviceID = deviceID
        self.privateKeyData = privateKeyData
        self.desktopPublicKeyData = desktopPublicKeyData
        self.authorizationToken = authorizationToken
        self.authenticationString = authenticationString
        self.expiresAt = expiresAt
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        pairingID = try container.decode(String.self, forKey: .pairingID)
        brokerURL = try container.decode(URL.self, forKey: .brokerURL)
        deviceID = try container.decode(String.self, forKey: .deviceID)
        privateKeyData = try container.decode(Data.self, forKey: .privateKeyData)
        desktopPublicKeyData = try container.decode(Data.self, forKey: .desktopPublicKeyData)
        expiresAt = try container.decode(Date.self, forKey: .expiresAt)
        operationID = try container.decodeIfPresent(String.self, forKey: .operationID) ?? pairingID
        idempotencyKey = try container.decodeIfPresent(String.self, forKey: .idempotencyKey) ?? operationID
        claimSecret = try container.decodeIfPresent(String.self, forKey: .claimSecret) ?? ""
        authorizationToken = try container.decodeIfPresent(String.self, forKey: .authorizationToken)
        authenticationString = try container.decodeIfPresent(String.self, forKey: .authenticationString)
    }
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
