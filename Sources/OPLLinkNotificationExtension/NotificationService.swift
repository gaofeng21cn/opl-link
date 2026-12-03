import Foundation
import UserNotifications
import LinkCore

final class NotificationService: UNNotificationServiceExtension {
    private let lock = NSLock()
    private var contentHandler: ((UNNotificationContent) -> Void)?
    private var originalContent: UNNotificationContent?

    override func didReceive(
        _ request: UNNotificationRequest,
        withContentHandler contentHandler: @escaping (UNNotificationContent) -> Void
    ) {
        lock.lock()
        self.contentHandler = contentHandler
        originalContent = request.content
        lock.unlock()
        let bestAttemptContent = decryptedContent(request.content)
        finish(bestAttemptContent)
    }

    override func serviceExtensionTimeWillExpire() { finish() }

    private func decryptedContent(_ original: UNNotificationContent) -> UNNotificationContent? {
        guard let content = original.mutableCopy() as? UNMutableNotificationContent,
              let opl = original.userInfo["opl"] as? [String: Any],
              let version = opl["v"] as? Int, version == 1,
              let encapsulated = opl["enc"] as? String,
              let ciphertext = opl["ct"] as? String,
              let enc = Self.decode(encapsulated), enc.count == 32,
              let ct = Self.decode(ciphertext), ct.count >= 16,
              let privateKey = try? PushKeyStore.shared.load(),
              let plaintext = try? PushCrypto.open(ct, encapsulatedKey: enc, with: privateKey),
              let payload = try? RemoteWire.decode(plaintext, maximum: 2800),
              payload["v"].number == 1,
              let title = payload["title"].string,
              let body = payload["body"].string,
              let threadId = payload["threadId"].string, !threadId.isEmpty,
              let hostId = payload["hostId"].string, !hostId.isEmpty else { return nil }
        content.title = title
        content.body = body
        content.threadIdentifier = threadId
        content.userInfo["threadId"] = threadId
        content.userInfo["hostId"] = hostId
        return content
    }

    private func finish(_ bestAttemptContent: UNNotificationContent? = nil) {
        lock.lock()
        let handler = contentHandler
        let content = bestAttemptContent ?? originalContent
        self.contentHandler = nil
        originalContent = nil
        lock.unlock()
        if let content { handler?(content) }
    }

    private static func decode(_ value: String) -> Data? {
        (try? RemoteWire.unbase64(value)) ?? (try? RemoteWire.unbase64URL(value))
    }
}
