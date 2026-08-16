import Foundation

struct LocalSnapshot: Codable, Equatable, Sendable {
    var tasks: [TaskSummary]
    var draft: String

    init(tasks: [TaskSummary] = [], draft: String = "") {
        self.tasks = tasks
        self.draft = draft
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
