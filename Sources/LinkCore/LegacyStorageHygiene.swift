import Foundation

/// Cleans retired pre-WebView (`v0.2.x`) disk caches and stale temporary transfer files
/// while keeping `DeviceVault` Keychain credentials and `LinkPreferences.json` intact.
public enum LegacyStorageHygiene {
    public static let legacyThreadCacheDirName = "OPLLinkThreadCache"
    public static let shareTempDirName = "opl-share"

    public static func sweepDefaultLocations(
        now: Date = Date(),
        maxTempAge: TimeInterval = 3600
    ) {
        let fm = FileManager.default
        let caches = fm.urls(for: .cachesDirectory, in: .userDomainMask).first
        sweep(
            cachesDirectory: caches,
            temporaryDirectory: fm.temporaryDirectory,
            now: now,
            maxTempAge: maxTempAge
        )
    }

    public static func sweep(
        cachesDirectory: URL?,
        temporaryDirectory: URL?,
        now: Date = Date(),
        maxTempAge: TimeInterval = 3600
    ) {
        let fm = FileManager.default

        if let cachesDirectory {
            let legacyThreadCache = cachesDirectory.appendingPathComponent(legacyThreadCacheDirName, isDirectory: true)
            if fm.fileExists(atPath: legacyThreadCache.path) {
                try? fm.removeItem(at: legacyThreadCache)
            }
        }

        guard let temporaryDirectory else { return }
        if let entries = try? fm.contentsOfDirectory(
            at: temporaryDirectory,
            includingPropertiesForKeys: [.contentModificationDateKey, .isDirectoryKey],
            options: [.skipsHiddenFiles]
        ) {
            for entry in entries {
                let name = entry.lastPathComponent
                if (name.hasPrefix("LinkDownload-") && name.hasSuffix(".part")) || name.hasPrefix("LinkPreview-") {
                    try? fm.removeItem(at: entry)
                }
            }
        }

        let shareDir = temporaryDirectory.appendingPathComponent(shareTempDirName, isDirectory: true)
        if let sharedFiles = try? fm.contentsOfDirectory(
            at: shareDir,
            includingPropertiesForKeys: [.contentModificationDateKey],
            options: [.skipsHiddenFiles]
        ) {
            for file in sharedFiles {
                let values = try? file.resourceValues(forKeys: [.contentModificationDateKey])
                let modified = values?.contentModificationDate ?? .distantPast
                if now.timeIntervalSince(modified) > maxTempAge {
                    try? fm.removeItem(at: file)
                }
            }
        }
    }
}
