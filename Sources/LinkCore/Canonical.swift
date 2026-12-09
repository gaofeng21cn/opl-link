import Foundation

public enum HostPlatformKind: String, Equatable, Sendable {
    case darwin, win32, linux, android, cloud, device
}

public struct HostPlatformInfo: Equatable, Sendable {
    public let kind: HostPlatformKind
    public let label: String
    public let symbolName: String
    public let supportsDesktopBridge: Bool

    public init(kind: HostPlatformKind, label: String, symbolName: String, supportsDesktopBridge: Bool) {
        self.kind = kind
        self.label = label
        self.symbolName = symbolName
        self.supportsDesktopBridge = supportsDesktopBridge
    }

    public static func resolve(platform: String?, fallbackName: String? = nil) -> HostPlatformInfo {
        let raw = (platform ?? "").trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        switch raw {
        case "darwin", "macos", "mac":
            return HostPlatformInfo(kind: .darwin, label: "Mac", symbolName: "laptopcomputer", supportsDesktopBridge: true)
        case "win32", "windows", "win":
            return HostPlatformInfo(kind: .win32, label: "Windows", symbolName: "desktopcomputer", supportsDesktopBridge: true)
        case "linux":
            return HostPlatformInfo(kind: .linux, label: "Linux", symbolName: "server.rack", supportsDesktopBridge: true)
        case "android", "android_tablet", "tablet":
            return HostPlatformInfo(kind: .android, label: "Android 平板", symbolName: "ipad", supportsDesktopBridge: false)
        case "cloud", "docker", "container", "sandbox", "remote-cloud":
            return HostPlatformInfo(kind: .cloud, label: "云端工作空间", symbolName: "cloud", supportsDesktopBridge: false)
        default:
            break
        }
        let name = (fallbackName ?? "").trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        if name.contains("android") || name.contains("pad") || name.contains("tablet") || name.contains("matepad") {
            return HostPlatformInfo(kind: .android, label: "Android 平板", symbolName: "ipad", supportsDesktopBridge: false)
        }
        if name.contains("windows") || name.contains("win11") || name.contains("win10") || name.contains("surface") {
            return HostPlatformInfo(kind: .win32, label: "Windows", symbolName: "desktopcomputer", supportsDesktopBridge: true)
        }
        if name.contains("ubuntu") || name.contains("debian") || name.contains("linux") || name.contains("4090") {
            return HostPlatformInfo(kind: .linux, label: "Linux", symbolName: "server.rack", supportsDesktopBridge: true)
        }
        if name.contains("cloud") || name.contains("docker") {
            return HostPlatformInfo(kind: .cloud, label: "云端工作空间", symbolName: "cloud", supportsDesktopBridge: false)
        }
        if name.contains("mac") {
            return HostPlatformInfo(kind: .darwin, label: "Mac", symbolName: "laptopcomputer", supportsDesktopBridge: true)
        }
        return HostPlatformInfo(kind: .device, label: "设备", symbolName: "desktopcomputer", supportsDesktopBridge: false)
    }
}

public enum RunState: String, Codable, Sendable {
    case idle, running, waiting, failed, interrupted
    public var label: String {
        switch self { case .idle: return "已完成"; case .running: return "运行中"; case .waiting: return "等你处理"; case .failed: return "执行失败"; case .interrupted: return "已停止" }
    }
}

public struct HarnessInfo: Identifiable, Equatable, Codable, Sendable {
    public let id: String
    public let kind: String
    public let name: String
    public let mode: String
    public let online: Bool
    public let statusDetail: String?
    public let capabilities: Set<String>
    public var isReadOnly: Bool { mode == "readonly" }
    public var filterID: String { Self.canonicalFilterID(id: id, kind: kind) }
    public var displayName: String { Self.canonicalDisplayName(id: id, kind: kind, fallback: name) }
    public var executionDisplayName: String { Self.canonicalExecutionName(id: id, kind: kind, fallback: name) }
    public var supportsModels: Bool {
        !isReadOnly && (capabilities.contains("readCodexModels") || capabilities.contains("readModels"))
    }
    public var modelBehaviorDescription: String {
        switch filterID {
        case "antigravity": return "沿用当前设备的 Antigravity 默认模型"
        case "claude": return "沿用当前设备的 Claude Code 默认模型"
        case "dsh": return "沿用当前设备的协作工作台默认配置"
        default: return "沿用当前设备默认模型"
        }
    }

    private static let canonicalFilterOrder = [
        "codex", "claude", "antigravity", "dsh",
        "gemini", "cursor", "opencode", "copilot", "kimi", "qwen"
    ]

    public static func canonicalFilterID(id: String?, kind: String? = nil) -> String {
        let rawID = (id ?? "").trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        if rawID == "antigravity-cli" || rawID == "antigravity-desktop" || rawID == "antigravity" {
            return "antigravity"
        }
        if !rawID.isEmpty { return rawID }
        let rawKind = (kind ?? "").trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        if rawKind == "antigravity" { return "antigravity" }
        if !rawKind.isEmpty { return rawKind }
        return "codex"
    }

    public static func canonicalDisplayName(id: String?, kind: String? = nil, fallback: String? = nil) -> String {
        let key = canonicalFilterID(id: id, kind: kind)
        switch key {
        case "codex": return "Codex"
        case "claude": return "Claude Code"
        case "antigravity": return "Antigravity"
        case "dsh": return "协作工作台"
        case "opencode": return "OpenCode"
        case "cursor": return "Cursor"
        case "copilot": return "Copilot CLI"
        case "kimi": return "Kimi"
        case "qwen": return "Qwen Code"
        case "gemini": return "Gemini CLI"
        default:
            let trimmed = (fallback ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            if !trimmed.isEmpty, trimmed.uppercased() != "AGY", trimmed.uppercased() != "DSH" {
                return trimmed
            }
            return key.isEmpty ? "Codex" : key
        }
    }

    public static func canonicalExecutionName(id: String?, kind: String? = nil, fallback: String? = nil) -> String {
        let rawID = (id ?? "").trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        if rawID == "antigravity-cli" { return "Antigravity CLI" }
        if rawID == "antigravity-desktop" { return "Antigravity 桌面版" }
        return canonicalDisplayName(id: id, kind: kind, fallback: fallback)
    }

    public static func formatHostDirectoryError(_ error: Error) -> String {
        if case let LinkError.server(_, code, message) = error {
            if code == "relay_request_failed" || message == "relay_request_failed" {
                return "云端目录同步暂时失败，正在自动重试"
            }
            if code == "upstream_unavailable" || message == "upstream_unavailable" {
                return "云端连接服务暂时不可达，正在自动重试"
            }
        }
        let raw = error.localizedDescription.trimmingCharacters(in: .whitespacesAndNewlines)
        if raw == "relay_request_failed" { return "云端目录同步暂时失败，正在自动重试" }
        if raw == "upstream_unavailable" { return "云端连接服务暂时不可达，正在自动重试" }
        return raw.isEmpty ? "读取设备目录失败" : raw
    }

    public static func filterSortRank(_ filterID: String) -> Int {
        canonicalFilterOrder.firstIndex(of: filterID) ?? 99
    }

    public init(id: String, kind: String, name: String, mode: String, online: Bool, statusDetail: String? = nil, capabilities: Set<String>) {
        self.id = id
        self.kind = kind
        self.name = name
        self.mode = mode
        self.online = online
        self.statusDetail = statusDetail
        self.capabilities = capabilities
    }

    public init(_ value: JSONValue) {
        let id = value["id"].string ?? ""
        self.init(id: id, kind: value["kind"].string ?? id, name: value["name"].string ?? id,
                  mode: value["mode"].string ?? "readonly", online: value["online"].bool ?? false,
                  statusDetail: value["statusDetail"].string, capabilities: Set(value["capabilities"].array.compactMap(\.string)))
    }

    public static let legacyCodex = HarnessInfo(
        id: "codex", kind: "codex", name: "Codex", mode: "readwrite", online: true, statusDetail: nil,
        capabilities: ["listThreads", "readThread", "readThreadItem", "startTurn", "steerTurn", "interruptTurn",
                       "listPendingServerRequests", "respondToServerRequest", "readCodexModels", "listThreadWorkspace",
                       "readThreadWorkspaceFile", "readThreadWorkspaceGit", "renameThread", "setArchived"]
    )
}
