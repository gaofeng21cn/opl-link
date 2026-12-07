import Foundation
import Observation
import Security
import LinkCore
import os

struct DeviceVault: RemoteCredentialStore, GatewaySessionStore, @unchecked Sendable {
    private let service = "com.onepersonlab.link.v2"
    private let logger = Logger(subsystem: "com.onepersonlab.link", category: "DeviceVault")
    func load() throws -> [Connection] { try read([Connection].self, account: "connections") ?? [] }
    func save(_ connections: [Connection]) throws { try write(connections, account: "connections") }
    func loadAccount(key: String) async throws -> RemoteAccount? { try read(RemoteAccount.self, account: "remote:" + key) }
    func saveAccount(_ account: RemoteAccount, key: String) async throws { try write(account, account: "remote:" + key) }
    func removeAccount(key: String) async throws { try remove(account: "remote:" + key) }
    func loadGatewaySession() async throws -> GatewaySession? { try read(GatewaySession.self, account: "gateway-session") }
    func saveGatewaySession(_ session: GatewaySession) async throws { try write(session, account: "gateway-session") }
    func removeGatewaySession() async throws { try remove(account: "gateway-session") }

    private func query(account: String) -> [String: Any] {
        [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service,
         kSecAttrAccount as String: account]
    }
    private func read<Value: Decodable>(_ type: Value.Type, account: String) throws -> Value? {
        var query = query(account: account)
        query[kSecReturnData as String] = true
        var value: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &value)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess, let data = value as? Data else { throw VaultError(status) }
        return try JSONDecoder().decode(type, from: data)
    }
    private func write<Value: Encodable>(_ value: Value, account: String) throws {
        let query = query(account: account)
        let data = try JSONEncoder().encode(value)
        let update: [String: Any] = [kSecValueData as String: data, kSecAttrAccessible as String: kSecAttrAccessibleWhenUnlockedThisDeviceOnly]
        let status = SecItemUpdate(query as CFDictionary, update as CFDictionary)
        if status == errSecItemNotFound {
            let addition = query.merging(update) { _, new in new }
            let inserted = SecItemAdd(addition as CFDictionary, nil)
            guard inserted == errSecSuccess else { logger.error("Keychain insert failed: \(inserted, privacy: .public)"); throw VaultError(inserted) }
        } else if status != errSecSuccess { logger.error("Keychain update failed: \(status, privacy: .public)"); throw VaultError(status) }
    }
    private func remove(account: String) throws {
        let status = SecItemDelete(query(account: account) as CFDictionary)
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
    var gatewayLogoutPending: Bool?
    var pausedComputers: Set<String>?
    var hiddenGatewayHostKeys: Set<String>?
    var pushDeviceID: String?
    mutating func resolvedPushDeviceID() -> String {
        if let existing = pushDeviceID?.trimmingCharacters(in: .whitespacesAndNewlines), !existing.isEmpty {
            return existing
        }
        let fresh = UUID().uuidString.lowercased()
        pushDeviceID = fresh
        save()
        return fresh
    }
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

@MainActor @Observable
final class LinkPreferences {
    var value = LocalPreferences.load()
}
