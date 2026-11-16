import Foundation
import Security
import LinkCore
import os

struct DeviceVault: RemoteCredentialStore, @unchecked Sendable {
    private let service = "com.onepersonlab.link.v2"
    private let logger = Logger(subsystem: "com.onepersonlab.link", category: "DeviceVault")
    func load() throws -> [Connection] {
        let query: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service,
                                   kSecAttrAccount as String: "connections", kSecReturnData as String: true]
        var value: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &value)
        if status == errSecItemNotFound { return [] }
        guard status == errSecSuccess, let data = value as? Data else { throw VaultError(status) }
        return try JSONDecoder().decode([Connection].self, from: data)
    }
    func save(_ connections: [Connection]) throws {
        let query: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service, kSecAttrAccount as String: "connections"]
        let data = try JSONEncoder().encode(connections)
        let update: [String: Any] = [kSecValueData as String: data, kSecAttrAccessible as String: kSecAttrAccessibleWhenUnlockedThisDeviceOnly]
        let status = SecItemUpdate(query as CFDictionary, update as CFDictionary)
        if status == errSecItemNotFound {
            let addition = query.merging(update) { _, new in new }
            let inserted = SecItemAdd(addition as CFDictionary, nil)
            guard inserted == errSecSuccess else { logger.error("Keychain insert failed: \(inserted, privacy: .public)"); throw VaultError(inserted) }
        } else if status != errSecSuccess { logger.error("Keychain update failed: \(status, privacy: .public)"); throw VaultError(status) }
    }
    func loadAccount(key: String) async throws -> RemoteAccount? {
        let query: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service,
                                   kSecAttrAccount as String: "remote:" + key, kSecReturnData as String: true]
        var result: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &result)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess, let data = result as? Data else { throw VaultError(status) }
        return try JSONDecoder().decode(RemoteAccount.self, from: data)
    }
    func saveAccount(_ account: RemoteAccount, key: String) async throws {
        let query: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service,
                                   kSecAttrAccount as String: "remote:" + key]
        let update: [String: Any] = [kSecValueData as String: try JSONEncoder().encode(account), kSecAttrAccessible as String: kSecAttrAccessibleWhenUnlockedThisDeviceOnly]
        let status = SecItemUpdate(query as CFDictionary, update as CFDictionary)
        if status == errSecItemNotFound {
            let inserted = SecItemAdd(query.merging(update) { _, new in new } as CFDictionary, nil)
            guard inserted == errSecSuccess else { throw VaultError(inserted) }
        } else if status != errSecSuccess { throw VaultError(status) }
    }
    func removeAccount(key: String) async throws {
        let query: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service, kSecAttrAccount as String: "remote:" + key]
        let status = SecItemDelete(query as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else { throw VaultError(status) }
    }
}
struct VaultError: LocalizedError {
    let status: OSStatus
    init(_ status: OSStatus) { self.status = status }
    var errorDescription: String? { "无法安全保存设备连接，请解锁 iPhone 后重试。" }
}

/// Drafts, display preferences and payload-free traffic totals. Credentials remain in DeviceVault.
struct LocalPreferences: Codable {
    var pins: Set<String> = []
    var drafts: [String: String] = [:]
    var uncertainOperations: Set<String>?
    var transportUsage: TransportUsage?
    static var fileURL: URL {
        let root = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        return root.appendingPathComponent("LinkPreferences.json")
    }
    static func load() -> Self {
        guard let data = try? Data(contentsOf: fileURL), let value = try? JSONDecoder().decode(Self.self, from: data) else { return Self() }
        return value
    }
    func save() {
        do {
            try FileManager.default.createDirectory(at: Self.fileURL.deletingLastPathComponent(), withIntermediateDirectories: true)
            try JSONEncoder().encode(self).write(to: Self.fileURL, options: [.atomic, .completeFileProtection])
        } catch { /* The current in-memory draft remains available. No credential is written here. */ }
    }
}
