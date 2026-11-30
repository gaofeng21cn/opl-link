import Crypto
import Foundation

/// Disposable read-through snapshots. On iOS the cache uses complete file protection.
public actor ThreadCache {
    private let files = FileManager.default
    private let directory: URL
    private let maxBytes: Int
    private let maxThreads: Int

    public init(directory: URL? = nil, maxBytes: Int = 50 * 1024 * 1024, maxThreads: Int = 100) {
        let caches = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first ?? FileManager.default.temporaryDirectory
        self.directory = directory ?? caches.appendingPathComponent("OPLLinkThreadCache", isDirectory: true)
        self.maxBytes = max(0, maxBytes)
        self.maxThreads = max(0, maxThreads)
    }

    public func loadDirectory(ownerKey: String) -> [Conversation]? {
        load([Conversation].self, from: directoryFile(ownerKey))
    }

    public func saveDirectory(_ conversations: [Conversation], ownerKey: String) {
        save(conversations, to: directoryFile(ownerKey))
    }

    public func loadThread(ownerKey: String, threadID: String) -> Conversation? {
        guard maxThreads > 0,
              let thread = load(Conversation.self, from: threadFile(ownerKey, threadID)),
              thread.id == threadID else { return nil }
        return thread
    }

    public func saveThread(_ conversation: Conversation, ownerKey: String) {
        guard maxThreads > 0 else { return }
        save(conversation, to: threadFile(ownerKey, conversation.id))
    }

    public func removeThread(ownerKey: String, threadID: String) {
        try? files.removeItem(at: threadFile(ownerKey, threadID))
    }

    public func clear(ownerKey: String) {
        try? files.removeItem(at: ownerDirectory(ownerKey))
    }

    public func clearAll() {
        for owner in ownerDirectories() { try? files.removeItem(at: owner) }
    }

    public func usageBytes() -> Int {
        entries().reduce(0) { $0 + $1.size }
    }

    private func ownerDirectory(_ key: String) -> URL {
        directory.appendingPathComponent(Self.hash(key), isDirectory: true)
    }

    private func directoryFile(_ ownerKey: String) -> URL {
        ownerDirectory(ownerKey).appendingPathComponent("directory.json")
    }

    private func threadFile(_ ownerKey: String, _ threadID: String) -> URL {
        ownerDirectory(ownerKey).appendingPathComponent(Self.hash(threadID) + ".json")
    }

    private static func hash(_ value: String) -> String {
        SHA256.hash(data: Data(value.utf8)).map { String(format: "%02x", $0) }.joined()
    }

    private static func isDigest(_ name: String) -> Bool {
        name.utf8.count == 64 && name.utf8.allSatisfy { (48...57).contains($0) || (97...102).contains($0) }
    }

    private func load<Value: Decodable>(_ type: Value.Type, from url: URL) -> Value? {
        guard let size = try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize, size <= maxBytes,
              let data = try? Data(contentsOf: url), data.count <= maxBytes,
              let value = try? JSONDecoder().decode(type, from: data) else { return nil }
        try? files.setAttributes([.modificationDate: Date()], ofItemAtPath: url.path)
        return value
    }

    private func save<Value: Encodable>(_ value: Value, to url: URL) {
        guard let data = try? JSONEncoder().encode(value), data.count <= maxBytes else { return }
        #if os(iOS) || os(tvOS) || os(watchOS)
        let options: Data.WritingOptions = [.atomic, .completeFileProtection]
        #else
        let options: Data.WritingOptions = [.atomic]
        #endif
        do {
            try files.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
            try data.write(to: url, options: options)
            evict(keepingRecent: url)
        } catch {
            // A cache miss falls back to the owner. Keep the previous snapshot if an atomic write fails.
        }
    }

    private struct Entry {
        let url: URL
        let size: Int
        let modified: Date
        var isThread: Bool { url.lastPathComponent != "directory.json" }
    }

    private func ownerDirectories() -> [URL] {
        let owners = try? files.contentsOfDirectory(at: directory, includingPropertiesForKeys: [.isDirectoryKey])
        return (owners ?? []).filter { url in
            Self.isDigest(url.lastPathComponent) && (try? url.resourceValues(forKeys: [.isDirectoryKey]).isDirectory) == true
        }
    }

    private func entries() -> [Entry] {
        let keys: Set<URLResourceKey> = [.isRegularFileKey, .fileSizeKey, .contentModificationDateKey]
        return ownerDirectories().flatMap { owner in
            let contents = try? files.contentsOfDirectory(at: owner, includingPropertiesForKeys: Array(keys))
            return (contents ?? []).compactMap { url -> Entry? in
                guard url.pathExtension == "json",
                      url.lastPathComponent == "directory.json" || Self.isDigest(url.deletingPathExtension().lastPathComponent),
                      let values = try? url.resourceValues(forKeys: keys),
                      values.isRegularFile == true, let size = values.fileSize else { return nil }
                return Entry(url: url, size: size, modified: values.contentModificationDate ?? .distantPast)
            }
        }
    }

    private func evict(keepingRecent mostRecent: URL) {
        var oldestFirst = entries().sorted {
            if $0.modified != $1.modified { return $0.modified < $1.modified }
            if $0.url == mostRecent { return false }
            if $1.url == mostRecent { return true }
            return $0.url.path < $1.url.path
        }
        var threadCount = oldestFirst.filter(\.isThread).count
        if threadCount > maxThreads {
            oldestFirst.removeAll { entry in
                guard threadCount > maxThreads, entry.isThread, (try? files.removeItem(at: entry.url)) != nil else { return false }
                threadCount -= 1
                return true
            }
        }
        var bytes = oldestFirst.reduce(0) { $0 + $1.size }
        for entry in oldestFirst where bytes > maxBytes {
            if (try? files.removeItem(at: entry.url)) != nil { bytes -= entry.size }
        }
    }
}
