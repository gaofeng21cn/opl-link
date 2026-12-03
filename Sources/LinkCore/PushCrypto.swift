import Crypto
import Foundation
import Security

@available(macOS 14, *)
public enum PushCrypto {
    public static let info = Data("opl-link-push-v1".utf8)
    @available(macOS 14, iOS 17, *)
    public static let ciphersuite = HPKE.Ciphersuite(
        kem: .Curve25519_HKDF_SHA256,
        kdf: .HKDF_SHA256,
        aead: .AES_GCM_256
    )

    public struct KeyPair: Sendable {
        public let privateKey: Curve25519.KeyAgreement.PrivateKey
        public let publicKey: Curve25519.KeyAgreement.PublicKey
    }

    public struct SealedPayload: Sendable {
        public let encapsulatedKey: Data
        public let ciphertext: Data
    }

    @available(macOS 14, iOS 17, *)
    public static func generateKeyPair() -> KeyPair {
        let privateKey = Curve25519.KeyAgreement.PrivateKey()
        return KeyPair(privateKey: privateKey, publicKey: privateKey.publicKey)
    }

    @available(macOS 14, iOS 17, *)
    public static func seal(_ plaintext: Data, to recipientKey: Curve25519.KeyAgreement.PublicKey) throws -> SealedPayload {
        var sender = try HPKE.Sender(recipientKey: recipientKey, ciphersuite: ciphersuite, info: info)
        let ciphertext = try sender.seal(plaintext)
        return SealedPayload(encapsulatedKey: sender.encapsulatedKey, ciphertext: ciphertext)
    }

    @available(macOS 14, iOS 17, *)
    public static func open(
        _ ciphertext: Data,
        encapsulatedKey: Data,
        with privateKey: Curve25519.KeyAgreement.PrivateKey
    ) throws -> Data {
        var recipient = try HPKE.Recipient(
            privateKey: privateKey,
            ciphersuite: ciphersuite,
            info: info,
            encapsulatedKey: encapsulatedKey
        )
        return try recipient.open(ciphertext)
    }
}

public protocol PushKeyStorage: Sendable {
    func load() throws -> Data?
    func save(_ key: Data) throws
}

public final class MemoryPushKeyStorage: PushKeyStorage, @unchecked Sendable {
    private let lock = NSLock()
    private var value: Data?

    public init(value: Data? = nil) { self.value = value }

    public func load() throws -> Data? {
        lock.lock(); defer { lock.unlock() }
        return value
    }

    public func save(_ key: Data) throws {
        lock.lock(); defer { lock.unlock() }
        value = key
    }
}

private final class KeychainPushKeyStorage: PushKeyStorage, @unchecked Sendable {
    private let service = "com.onepersonlab.link.push-key.v1"
    private let account = "recipient-private-key"
    private let lock = NSLock()
    private var fallback: MemoryPushKeyStorage?
    private let accessGroup: String

    init(accessGroup: String) { self.accessGroup = accessGroup }

    func load() throws -> Data? {
        lock.lock(); defer { lock.unlock() }
        if let fallback { return try fallback.load() }
        var query = baseQuery
        query[kSecReturnData as String] = true
        var result: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &result)
        if status == errSecItemNotFound { return nil }
        if status == errSecMissingEntitlement {
            fallback = MemoryPushKeyStorage()
            return nil
        }
        guard status == errSecSuccess, let data = result as? Data else { throw PushKeyStoreError.keychain(status) }
        return data
    }

    func save(_ key: Data) throws {
        lock.lock(); defer { lock.unlock() }
        if let fallback { try fallback.save(key); return }
        let update: [String: Any] = [kSecValueData as String: key,
            kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly]
        let status = SecItemUpdate(baseQuery as CFDictionary, update as CFDictionary)
        if status == errSecItemNotFound {
            let addition = baseQuery.merging(update) { _, new in new }
            let inserted = SecItemAdd(addition as CFDictionary, nil)
            if inserted == errSecMissingEntitlement {
                fallback = MemoryPushKeyStorage(value: key)
            } else if inserted != errSecSuccess {
                throw PushKeyStoreError.keychain(inserted)
            }
        } else if status == errSecMissingEntitlement {
            fallback = MemoryPushKeyStorage(value: key)
        } else if status != errSecSuccess {
            throw PushKeyStoreError.keychain(status)
        }
    }

    private var baseQuery: [String: Any] {
        [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service,
         kSecAttrAccount as String: account, kSecAttrAccessGroup as String: accessGroup,
         kSecUseDataProtectionKeychain as String: true]
    }
}

public final class PushKeyStore: @unchecked Sendable {
    public static let shared: PushKeyStore = {
        // Both processes use the access group resolved at signing in the extension's plist.
        let extensionBundle = Bundle.main.builtInPlugInsURL?
            .appendingPathComponent("OPLLinkNotificationExtension.appex")
        let groupKey = "OPLLinkPushKeychainAccessGroup"
        let resolvedGroup = Bundle.main.object(forInfoDictionaryKey: groupKey)
            ?? extensionBundle.flatMap { Bundle(url: $0)?.object(forInfoDictionaryKey: groupKey) }
        if let group = resolvedGroup as? String,
           group.hasSuffix(".com.onepersonlab.link.shared"), !group.hasPrefix("$(") {
            return PushKeyStore(storage: KeychainPushKeyStorage(accessGroup: group))
        }
        return PushKeyStore(storage: MemoryPushKeyStorage())
    }()
    private let storage: any PushKeyStorage
    private let lock = NSLock()

    public init(storage: any PushKeyStorage) { self.storage = storage }

    public func load() throws -> Curve25519.KeyAgreement.PrivateKey? {
        guard let data = try storage.load() else { return nil }
        return try Curve25519.KeyAgreement.PrivateKey(rawRepresentation: data)
    }

    public func save(_ privateKey: Curve25519.KeyAgreement.PrivateKey) throws {
        try storage.save(privateKey.rawRepresentation)
    }

    public func loadOrCreate() throws -> Curve25519.KeyAgreement.PrivateKey {
        lock.lock(); defer { lock.unlock() }
        if let key = try load() { return key }
        let key = Curve25519.KeyAgreement.PrivateKey()
        try save(key)
        return key
    }
}

public enum PushKeyStoreError: Error {
    case keychain(OSStatus)
}
