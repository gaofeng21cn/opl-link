import Foundation

struct LocalSnapshot: Codable, Equatable, Sendable {
    var conversations: [ConversationSummary]
    var draft: String

    init(conversations: [ConversationSummary] = [], draft: String = "") {
        self.conversations = conversations
        self.draft = draft
    }

    enum CodingKeys: String, CodingKey {
        case conversations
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
        draft = try container.decodeIfPresent(String.self, forKey: .draft) ?? ""
    }
}

final class ProtectedAppStorage {
    private let directory: URL
    private let snapshotURL: URL

    init(directory: URL? = nil) {
        let base = directory ?? FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("OPLLink", isDirectory: true)
        self.directory = base
        self.snapshotURL = base.appendingPathComponent("local-projection.json")
    }

    func load() throws -> LocalSnapshot {
        guard FileManager.default.fileExists(atPath: snapshotURL.path) else { return LocalSnapshot() }
        return try WireJSON.decoder().decode(LocalSnapshot.self, from: Data(contentsOf: snapshotURL))
    }

    func save(_ snapshot: LocalSnapshot) throws {
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        let data = try WireJSON.encoder().encode(snapshot)
        try data.write(to: snapshotURL, options: [.atomic])
        try FileManager.default.setAttributes(
            [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication],
            ofItemAtPath: snapshotURL.path
        )
    }

    func clear() throws {
        guard FileManager.default.fileExists(atPath: snapshotURL.path) else { return }
        try FileManager.default.removeItem(at: snapshotURL)
    }

    var fileURL: URL { snapshotURL }
}
