#if os(macOS)
import AppKit
import Darwin
import Foundation

public enum HostProcessSupervisor {
    public static let gatewayWebURL = URL(string: "https://gateway.medopl.com")!

    public static func launchAgentPlistURL() -> URL {
        FileManager.default.homeDirectoryForCurrentUser
            .appendingPathComponent("Library/LaunchAgents/com.onepersonlab.link-host.plist")
    }

    public static func hostLogURL(dataDirectory: URL) -> URL {
        dataDirectory.appendingPathComponent("host.log")
    }

    public static func findInstalledOplApp() -> URL? {
        if let override = ProcessInfo.processInfo.environment["OPL_LINK_OPL_APP_PATH"], !override.isEmpty {
            let url = URL(fileURLWithPath: override)
            if FileManager.default.fileExists(atPath: url.path) { return url }
        }
        let candidates = [
            URL(fileURLWithPath: "/Applications/One Person Lab.app"),
            FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Applications/One Person Lab.app"),
            URL(fileURLWithPath: "/Applications/One Person Lab Nightly.app"),
            FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Applications/One Person Lab Nightly.app"),
        ]
        return candidates.first { FileManager.default.fileExists(atPath: $0.path) }
    }

    public static func openOplApp() {
        guard let appURL = findInstalledOplApp() else { return }
        let config = NSWorkspace.OpenConfiguration()
        config.activates = true
        NSWorkspace.shared.openApplication(at: appURL, configuration: config)
    }

    public static func openGatewayWebPortal() {
        NSWorkspace.shared.open(gatewayWebURL)
    }

    public static func openHostLog(dataDirectory: URL) {
        let logURL = hostLogURL(dataDirectory: dataDirectory)
        if FileManager.default.fileExists(atPath: logURL.path) {
            NSWorkspace.shared.activateFileViewerSelecting([logURL])
        } else {
            NSWorkspace.shared.open(dataDirectory)
        }
    }

    public static func findHostCliPath() -> String? {
        if let override = ProcessInfo.processInfo.environment["OPL_LINK_HOST_CLI"],
           FileManager.default.isReadableFile(atPath: override) {
            return override
        }
        if let bundled = Bundle.main.resourceURL?.appendingPathComponent("host/dist/cli.js").path,
           FileManager.default.isReadableFile(atPath: bundled) {
            return bundled
        }
        // Development tree fallback (walking up from executable or working directory)
        var roots: [URL] = [URL(fileURLWithPath: FileManager.default.currentDirectoryPath)]
        if let execURL = Bundle.main.executableURL {
            roots.append(execURL.deletingLastPathComponent())
        }
        for start in roots {
            var cursor = start
            for _ in 0..<8 {
                let candidate = cursor.appendingPathComponent("host/dist/cli.js").path
                if FileManager.default.isReadableFile(atPath: candidate) {
                    return candidate
                }
                let parent = cursor.deletingLastPathComponent()
                if parent.path == cursor.path { break }
                cursor = parent
            }
        }
        return nil
    }

    public static func findNodeBinary() -> String? {
        var candidates: [String] = []
        if let override = ProcessInfo.processInfo.environment["OPL_LINK_NODE_BIN"], !override.isEmpty {
            candidates.append(override)
        }
        if let bundled = Bundle.main.resourceURL?.appendingPathComponent("runtime/node").path {
            candidates.append(bundled)
        }
        candidates.append(contentsOf: [
            "/opt/homebrew/opt/node@24/bin/node",
            "/opt/homebrew/bin/node",
            "/usr/local/opt/node@24/bin/node",
            "/usr/local/bin/node",
            "/usr/bin/node",
        ])
        if let pathEnv = ProcessInfo.processInfo.environment["PATH"] {
            for dir in pathEnv.split(separator: ":") {
                candidates.append(String(dir) + "/node")
            }
        }

        var seen = Set<String>()
        for candidate in candidates where seen.insert(candidate).inserted {
            guard FileManager.default.isExecutableFile(atPath: candidate) else { continue }
            if isNode24OrNewer(candidate) {
                return candidate
            }
        }
        return nil
    }

    private static func isNode24OrNewer(_ path: String) -> Bool {
        let process = Process()
        process.executableURL = URL(fileURLWithPath: path)
        process.arguments = ["-p", "Number(process.versions.node.split('.')[0]) >= 24"]
        let pipe = Pipe()
        process.standardOutput = pipe
        process.standardError = FileHandle.nullDevice
        do {
            try process.run()
            process.waitUntilExit()
            guard process.terminationStatus == 0 else { return false }
            let output = String(data: pipe.fileHandleForReading.readDataToEndOfFile(), encoding: .utf8)?
                .trimmingCharacters(in: .whitespacesAndNewlines)
            return output == "true"
        } catch {
            return false
        }
    }

    enum UpdateRestart: Equatable {
        case service, standalone
    }

    static func updateRestart(
        for status: HostStatusSnapshot,
        appVersion: String?,
        appBuild: String?
    ) -> UpdateRestart? {
        guard status.running, let appVersion, let appBuild else { return nil }
        let versionDiffers = status.appVersion.map { $0 != appVersion } ?? false
        let buildDiffers = status.appBuild.map { $0 != appBuild } ?? false
        guard versionDiffers || buildDiffers else { return nil }
        return status.service.installed ? .service : .standalone
    }

    static func restartAfterUpdateIfNeeded(snapshot: HostStatusSnapshot, client: ControlSocketClient) async throws {
        let appVersion = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String
        let appBuild = Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String
        guard let restart = updateRestart(for: snapshot, appVersion: appVersion, appBuild: appBuild) else { return }
        let (cli, node) = try hostExecutables()
        let timeout = ControlSocketError(
            code: "link_host_update_restart_timeout",
            message: "后台服务未能切换到当前应用版本，请点击「查看日志」排查。"
        )
        switch restart {
        case .service:
            let process = Process()
            process.executableURL = URL(fileURLWithPath: node)
            process.arguments = [cli, "service", "restart", "--data-dir", client.dataDirectoryURL.path]
            process.standardInput = FileHandle.nullDevice
            process.standardOutput = FileHandle.nullDevice
            process.standardError = FileHandle.nullDevice
            let exitStatus: Int32 = try await withCheckedThrowingContinuation { continuation in
                process.terminationHandler = { continuation.resume(returning: $0.terminationStatus) }
                do { try process.run() }
                catch { continuation.resume(throwing: error) }
            }
            guard exitStatus == 0 else {
                throw ControlSocketError(
                    code: "link_host_service_restart_failed",
                    message: "无法重新启动后台服务，请点击「查看日志」排查。"
                )
            }
            for _ in 0..<25 {
                if let current = try? await client.status(timeout: 0.6),
                   current.pid != snapshot.pid, current.appVersion == appVersion, current.appBuild == appBuild {
                    return
                }
                try await Task.sleep(nanoseconds: 200_000_000)
            }
            throw timeout
        case .standalone:
            try await client.shutdownHost()
            // The socket can disappear before the old process finishes closing its stores.
            let oldPID = snapshot.pid.flatMap { pid_t(exactly: $0) }.flatMap { $0 > 0 ? $0 : nil }
            for _ in 0..<25 where !hasStopped(pid: oldPID, client: client) {
                try await Task.sleep(nanoseconds: 200_000_000)
            }
            guard hasStopped(pid: oldPID, client: client) else { throw timeout }
            let current = try await ensureDaemonRunning(client: client)
            guard current.pid != snapshot.pid, current.appVersion == appVersion, current.appBuild == appBuild else {
                throw timeout
            }
        }
    }

    private static func hasStopped(pid: pid_t?, client: ControlSocketClient) -> Bool {
        let exited = pid.map { kill($0, 0) == -1 && errno == ESRCH } ?? true
        return exited && !client.isSocketPresent()
    }

    private static func hostExecutables() throws -> (cli: String, node: String) {
        guard let cli = findHostCliPath() else {
            throw ControlSocketError(
                code: "link_host_cli_missing",
                message: "未找到后台组件（host/dist/cli.js）。请通过安装包或 scripts/build-macos-app.sh 启动。"
            )
        }
        guard let node = findNodeBinary() else {
            throw ControlSocketError(
                code: "link_node_missing",
                message: "需要 Node.js 24 或打包内置运行时才能启动远程后台。"
            )
        }
        return (cli, node)
    }

    /// Ensures `opl-link-host` is reachable on `control.sock`, spawning it detached if needed.
    @discardableResult
    public static func ensureDaemonRunning(client: ControlSocketClient) async throws -> HostStatusSnapshot {
        if let status = try? await client.status(timeout: 1.5) {
            return status
        }
        let (cli, node) = try hostExecutables()
        let dir = client.dataDirectoryURL
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])

        let logPath = hostLogURL(dataDirectory: dir).path
        if !FileManager.default.fileExists(atPath: logPath) {
            FileManager.default.createFile(atPath: logPath, contents: nil, attributes: [.posixPermissions: 0o600])
        } else if let attrs = try? FileManager.default.attributesOfItem(atPath: logPath),
                  let size = attrs[.size] as? NSNumber,
                  size.int64Value > 5 * 1024 * 1024 {
            try? Data().write(to: URL(fileURLWithPath: logPath))
        }

        let process = Process()
        process.executableURL = URL(fileURLWithPath: node)
        process.arguments = [cli, "start", "--data-dir", dir.path]
        let cliURL = URL(fileURLWithPath: cli)
        process.currentDirectoryURL = FileManager.default.homeDirectoryForCurrentUser
        var env = ProcessInfo.processInfo.environment
        let nodeDir = URL(fileURLWithPath: node).deletingLastPathComponent().path
        env["PATH"] = buildDaemonPATH(nodeBinary: node, basePath: env["PATH"])
        _ = nodeDir // keep explicit intent clear in buildDaemonPATH call
        if env["OPL_LINK_HOST_CLI"] == nil {
            env["OPL_LINK_HOST_CLI"] = cliURL.path
        }
        process.environment = env
        process.standardInput = FileHandle.nullDevice
        if let logHandle = FileHandle(forWritingAtPath: logPath) {
            _ = try? logHandle.seekToEnd()
            process.standardOutput = logHandle
            process.standardError = logHandle
        } else {
            process.standardOutput = FileHandle.nullDevice
            process.standardError = FileHandle.nullDevice
        }
        try process.run()

        for _ in 0..<25 {
            if let status = try? await client.status(timeout: 0.6) {
                return status
            }
            try await Task.sleep(nanoseconds: 200_000_000)
        }
        throw ControlSocketError(code: "link_host_start_timeout", message: "后台服务启动超时，请点击「查看日志」排查。")
    }

    public static func buildDaemonPATH(
        nodeBinary: String,
        basePath: String?,
        homeDirectory: String = FileManager.default.homeDirectoryForCurrentUser.path
    ) -> String {
        let nodeDir = URL(fileURLWithPath: nodeBinary).deletingLastPathComponent().path
        let preferred = [
            nodeDir,
            URL(fileURLWithPath: homeDirectory).appendingPathComponent(".local/bin").path,
            "/opt/homebrew/bin",
            "/usr/local/bin",
        ]
        let inherited = (basePath ?? "")
            .split(separator: ":")
            .map(String.init)
            .filter { !$0.isEmpty }
        let systemFallback = ["/usr/bin", "/bin", "/usr/sbin", "/sbin"]
        var seen = Set<String>()
        var result: [String] = []
        for entry in preferred + inherited + systemFallback where !entry.isEmpty {
            if seen.insert(entry).inserted {
                result.append(entry)
            }
        }
        return result.joined(separator: ":")
    }
}
#endif
