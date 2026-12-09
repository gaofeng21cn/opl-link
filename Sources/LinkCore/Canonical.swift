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

public struct Conversation: Identifiable, Equatable, Codable, Sendable {
    public let id: String
    public var title: String
    public var preview: String
    public var workspace: String
    public var canonicalProjectID: String?
    public var projectLabel: String?
    public var isTemporaryWorkspace: Bool
    public var updatedAt: Date
    public var archived: Bool
    public var state: RunState
    public var turns: [ConversationTurn]
    public var activeTurnID: String?
    public var revision: String?
    public var totalTurns: Int?
    public var hasOlderTurns: Bool
    public var oldestTurnId: String?
    public var artifactsSummary: [ArtifactReference]?
    public var harnessID: String?
    public var harnessKind: String?
    public var harnessName: String?
    public var readOnly: Bool
    public var harnessFilterID: String {
        HarnessInfo.canonicalFilterID(id: harnessID, kind: harnessKind)
    }
    public var harnessDisplayName: String {
        HarnessInfo.canonicalDisplayName(id: harnessID, kind: harnessKind, fallback: harnessName)
    }
    public var harnessExecutionName: String {
        HarnessInfo.canonicalExecutionName(id: harnessID, kind: harnessKind, fallback: harnessName)
    }
    public var compositeKey: String {
        let rawID = (harnessID ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let scope = rawID.isEmpty ? harnessFilterID : rawID
        return "\(scope)\0\(id)"
    }
    public var isProjectless: Bool { canonicalProjectID == nil && (isTemporaryWorkspace || workspace.isEmpty || Self.isManagedScratch(workspace)) }
    private var normalizedScratchHarnessKey: String {
        harnessFilterID
    }
    public var projectKey: String {
        if isProjectless { return "projectless:\(normalizedScratchHarnessKey)" }
        if let canonicalProjectID { return "project:\(canonicalProjectID)" }
        return "workspace:\(workspace)"
    }
    public var projectName: String {
        if isProjectless {
            let harness = temporaryHarnessLabel
            return harness.isEmpty ? "临时对话" : "临时对话 · \(harness)"
        }
        return projectLabel ?? URL(fileURLWithPath: canonicalProjectID ?? workspace).lastPathComponent
    }
    private var temporaryHarnessLabel: String {
        harnessDisplayName
    }
    public var sourceBadge: String? { sourceBadge(harnessFilter: nil) }
    public func sourceBadge(harnessFilter: String?) -> String? {
        if let harnessFilter {
            if harnessFilter == "antigravity" {
                if harnessID == "antigravity-cli" { return "CLI" }
                if harnessID == "antigravity-desktop" { return "桌面" }
                return nil
            }
            return nil
        }
        let hasExplicitHarness = !(harnessID ?? "").isEmpty || !(harnessKind ?? "").isEmpty || !(harnessName ?? "").isEmpty
        guard hasExplicitHarness else { return nil }
        if harnessID == "antigravity-cli" { return "Antigravity CLI" }
        return harnessDisplayName
    }
    public static func relativeTimeLabel(for date: Date, now: Date = Date()) -> String {
        let elapsed = max(0, Int(now.timeIntervalSince(date)))
        if elapsed < 60 { return "刚刚" }
        if elapsed < 3_600 { return "\(elapsed / 60) 分钟前" }
        if elapsed < 86_400 { return "\(elapsed / 3_600) 小时前" }
        if elapsed < 86_400 * 7 { return "\(elapsed / 86_400) 天前" }
        let calendar = Calendar.current
        let sameYear = calendar.component(.year, from: date) == calendar.component(.year, from: now)
        let components = calendar.dateComponents([.year, .month, .day], from: date)
        if let month = components.month, let day = components.day {
            if sameYear { return "\(month)月\(day)日" }
            if let year = components.year { return "\(year)年\(month)月\(day)日" }
        }
        return ""
    }
    public init(_ value: JSONValue) throws {
        guard let id = value["id"].string ?? value["threadId"].string else { throw LinkError.invalidResponse }
        self.id = id
        let rawTitle = value["name"].string ?? value["title"].string ?? value["summary"].string ?? value["preview"].string ?? ""
        let rawPreview = value["preview"].string ?? value["summary"].string ?? ""
        let cleanTitle = Self.sanitizeDisplayText(rawTitle)
        let cleanPreview = Self.sanitizeDisplayText(rawPreview)
        title = cleanTitle.isEmpty ? (cleanPreview.isEmpty ? "新对话" : cleanPreview) : cleanTitle
        preview = cleanPreview == title ? "" : cleanPreview
        workspace = value["workspace"].string ?? value["cwd"].string ?? ""
        canonicalProjectID = [value["canonicalProjectId"].string, value["canonical_project_id"].string, value["extra"]["canonicalProjectId"].string, value["extra"]["canonical_project_id"].string, value["projectId"].string].compactMap { $0?.trimmingCharacters(in: .whitespacesAndNewlines) }.first { !$0.isEmpty }
        projectLabel = value["projectLabel"].string ?? value["projectName"].string
        isTemporaryWorkspace = [value["isTemporaryWorkspace"].bool, value["is_temporary_workspace"].bool, value["extra"]["isTemporaryWorkspace"].bool, value["extra"]["is_temporary_workspace"].bool].contains(true)
        let timestamp = value["updatedAt"].number ?? 0
        updatedAt = Date(timeIntervalSince1970: timestamp > 10_000_000_000 ? timestamp / 1000 : timestamp)
        archived = value["archived"].bool ?? false
        let status = value["status"]["type"].string ?? value["status"].string ?? value["state"].string ?? "idle"
        let flags = value["status"]["activeFlags"].array.compactMap(\.string)
        state = flags.contains(where: { $0 == "waitingOnApproval" || $0 == "waitingOnUserInput" }) ? .waiting : status == "active" || status == "running" ? .running : status == "systemError" || status == "failed" ? .failed : .idle
        turns = value["turns"].array.map(ConversationTurn.init)
        activeTurnID = turns.last(where: { $0.status == "inProgress" })?.id ?? value["activeTurnId"].string
        revision = value["revision"].string
        totalTurns = try? RemoteWire.integer(value["totalTurns"])
        hasOlderTurns = value["hasOlderTurns"].bool ?? false
        oldestTurnId = value["oldestTurnId"].string
        if case .array(let entries) = value["artifactsSummary"] {
            artifactsSummary = entries.compactMap { entry in
                guard let path = entry["relativePath"].string, let kind = ArtifactReference.Kind(rawValue: entry["kind"].string ?? "") else { return nil }
                return ArtifactReference(relativePath: path, kind: kind)
            }
        }
        harnessID = value["harnessId"].string ?? value["harnessID"].string
        harnessKind = value["harnessKind"].string
        harnessName = value["harnessName"].string
        readOnly = value["readOnly"].bool ?? false
        if let last = turns.last, state != .running && state != .waiting {
            if last.status == "failed" { state = .failed }
            if ["interrupted", "cancelled"].contains(last.status) { state = .interrupted }
        }
    }

    private enum CodingKeys: String, CodingKey {
        case id, title, preview, workspace, canonicalProjectID, projectLabel, isTemporaryWorkspace
        case updatedAt, archived, state, turns, activeTurnID, revision, totalTurns, hasOlderTurns
        case oldestTurnId, artifactsSummary, harnessID, harnessKind, harnessName, readOnly
    }

    public init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        id = try values.decode(String.self, forKey: .id)
        title = try values.decode(String.self, forKey: .title)
        preview = try values.decode(String.self, forKey: .preview)
        workspace = try values.decode(String.self, forKey: .workspace)
        canonicalProjectID = try values.decodeIfPresent(String.self, forKey: .canonicalProjectID)
        projectLabel = try values.decodeIfPresent(String.self, forKey: .projectLabel)
        isTemporaryWorkspace = try values.decode(Bool.self, forKey: .isTemporaryWorkspace)
        updatedAt = try values.decode(Date.self, forKey: .updatedAt)
        archived = try values.decode(Bool.self, forKey: .archived)
        state = try values.decode(RunState.self, forKey: .state)
        turns = try values.decode([ConversationTurn].self, forKey: .turns)
        activeTurnID = try values.decodeIfPresent(String.self, forKey: .activeTurnID)
        revision = try values.decodeIfPresent(String.self, forKey: .revision)
        totalTurns = try values.decodeIfPresent(Int.self, forKey: .totalTurns)
        hasOlderTurns = try values.decodeIfPresent(Bool.self, forKey: .hasOlderTurns) ?? false
        oldestTurnId = try values.decodeIfPresent(String.self, forKey: .oldestTurnId)
        artifactsSummary = try values.decodeIfPresent([ArtifactReference].self, forKey: .artifactsSummary)
        harnessID = try values.decodeIfPresent(String.self, forKey: .harnessID)
        harnessKind = try values.decodeIfPresent(String.self, forKey: .harnessKind)
        harnessName = try values.decodeIfPresent(String.self, forKey: .harnessName)
        readOnly = try values.decodeIfPresent(Bool.self, forKey: .readOnly) ?? false
    }

    public mutating func mergeWindow(_ newer: Conversation) {
        guard id == newer.id else { return }
        let hadTurns = !turns.isEmpty
        var indices: [String: Int] = [:]
        for (index, turn) in turns.enumerated() where indices[turn.id] == nil {
            indices[turn.id] = index
        }
        for turn in newer.turns {
            if let index = indices[turn.id] {
                turns[index] = turn
            } else {
                indices[turn.id] = turns.count
                turns.append(turn)
            }
        }

        title = newer.title
        preview = newer.preview
        workspace = newer.workspace
        canonicalProjectID = newer.canonicalProjectID
        projectLabel = newer.projectLabel
        isTemporaryWorkspace = newer.isTemporaryWorkspace
        updatedAt = newer.updatedAt
        archived = newer.archived
        state = newer.state
        activeTurnID = newer.activeTurnID
        revision = newer.revision
        totalTurns = newer.totalTurns
        artifactsSummary = newer.artifactsSummary
        harnessID = newer.harnessID
        harnessKind = newer.harnessKind
        harnessName = newer.harnessName
        readOnly = newer.readOnly

        if let totalTurns, turns.count >= totalTurns {
            hasOlderTurns = false
            oldestTurnId = turns.first?.id
        } else if !hadTurns {
            hasOlderTurns = newer.hasOlderTurns
            oldestTurnId = newer.oldestTurnId ?? turns.first?.id
        } else {
            oldestTurnId = oldestTurnId ?? turns.first?.id
        }
    }

    public mutating func prependOlderTurns(from page: Conversation) {
        guard id == page.id else { return }
        var knownIDs = Set(turns.map(\.id))
        let older = page.turns.filter { knownIDs.insert($0.id).inserted }
        turns.insert(contentsOf: older, at: 0)
        hasOlderTurns = page.hasOlderTurns
        oldestTurnId = page.oldestTurnId ?? turns.first?.id
        totalTurns = page.totalTurns ?? totalTurns
        revision = page.revision ?? revision
    }

    @discardableResult public mutating func replaceItem(_ fullItem: TimelineItem, turnID: String?) -> Bool {
        for index in turns.indices where turnID == nil || turns[index].id == turnID {
            if let itemIndex = turns[index].items.firstIndex(where: { $0.id == fullItem.id }) {
                turns[index].items[itemIndex] = fullItem
                return true
            }
        }
        return false
    }

    public static func directory(_ value: JSONValue) -> [Conversation] {
        let rows = value.array.isEmpty ? value["data"].array : value.array
        var unique: [String: Conversation] = [:]
        var order: [String] = []
        for row in rows {
            guard let thread = try? Conversation(row) else { continue }
            let key = thread.compositeKey
            if let previous = unique[key] {
                var primary = thread.updatedAt > previous.updatedAt ? thread : previous
                let secondary = thread.updatedAt > previous.updatedAt ? previous : thread
                if (primary.title.isEmpty || primary.title == "新对话"),
                   !secondary.title.isEmpty, secondary.title != "新对话" {
                    primary.title = secondary.title
                }
                if primary.preview.isEmpty, !secondary.preview.isEmpty, secondary.preview != primary.title {
                    primary.preview = secondary.preview
                }
                if primary.workspace.isEmpty, !secondary.workspace.isEmpty {
                    primary.workspace = secondary.workspace
                }
                if primary.canonicalProjectID == nil, let projectID = secondary.canonicalProjectID {
                    primary.canonicalProjectID = projectID
                }
                if primary.projectLabel == nil, let label = secondary.projectLabel {
                    primary.projectLabel = label
                }
                unique[key] = primary
            } else {
                order.append(key)
                unique[key] = thread
            }
        }
        return order.compactMap { unique[$0] }
    }
    private static func isManagedScratch(_ workspace: String) -> Bool {
        // Same legacy scratch locations recognized by Studio's thread directory.
        let normalized = workspace.trimmingCharacters(in: .whitespacesAndNewlines).replacingOccurrences(of: "\\", with: "/").replacingOccurrences(of: #"/{2,}"#, with: "/", options: .regularExpression)
        let patterns = [
            #"^(?:/private)?/tmp(?:/|$)"#,
            #"/(?:\.opl-scratch|scratch)(?:/|$)"#,
            #"^/Users/[^/]+/Documents/Codex(?:/|$)"#,
            #"^/home/[^/]+/Documents/Codex(?:/|$)"#,
            #"^[a-z]:/Users/[^/]+/Documents/Codex(?:/|$)"#,
            #"^/mnt/[a-z]/Users/[^/]+/Documents/Codex(?:/|$)"#,
            #"/(?:Library/Application Support/One Person Lab/opl-data|\.opl-app-data)/conversations(?:/[^/]+)*/codex-temp-[^/]+$"#,
            #"antigravity-(?:probe|real-chain|chain-smoke|installed-recovery)-"#,
            #"agy-route-check"#,
        ]
        return patterns.contains { normalized.range(of: $0, options: [.regularExpression, .caseInsensitive]) != nil }
    }
    public static func sanitizeDisplayText(_ raw: String) -> String {
        guard !raw.isEmpty else { return "" }
        var text = raw.replacingOccurrences(of: "\r\n", with: "\n").replacingOccurrences(of: "\r", with: "\n")
        if let regex = try? NSRegularExpression(pattern: #"<USER_REQUEST>\s*([\s\S]*?)\s*</USER_REQUEST>"#, options: [.caseInsensitive]),
           let match = regex.firstMatch(in: text, range: NSRange(text.startIndex..., in: text)),
           let range = Range(match.range(at: 1), in: text) {
            text = String(text[range])
        }
        let hiddenTags = ["system-reminder", "available_skills", "skill_content", "ADDITIONAL_METADATA", "USER_SETTINGS_CHANGE", "CONTEXT_SUMMARY", "SYSTEM_MESSAGE", "proposed_plan", "task_notification"]
        for tag in hiddenTags {
            let blockPattern = "<\(tag)\\b[^>]*>[\\s\\S]*?</\(tag)>"
            let tailPattern = "<\(tag)\\b[^>]*>[\\s\\S]*$"
            text = text.replacingOccurrences(of: blockPattern, with: "", options: [.regularExpression, .caseInsensitive])
            text = text.replacingOccurrences(of: tailPattern, with: "", options: [.regularExpression, .caseInsensitive])
        }
        let strayPattern = "</?(?:USER_REQUEST|\(hiddenTags.joined(separator: "|")))[^>]*>"
        text = text.replacingOccurrences(of: strayPattern, with: "", options: [.regularExpression, .caseInsensitive])
        let lineNoisePatterns = [
            #"(?im)^.*(?:The current local time is:|The user changed setting\b|Time sampled while preparing turn\b|Browser time zone for this request:|Elapsed since the preceding model-visible message:)[^\n]*$"#,
            #"(?im)^(?:(?:user|用户)\s*[:：]\s*)?\[model changed:[^\]]*\]\s*$"#,
            #"(?im)^(?:以下是先前会话记录.*|The following information describes your current session:.*|Current working directory:.*|Current DSH .*|Current DeepSeek Harness .*|Approval prompts are disabled.*|You are the root agent.*|To message other agents.*|Use list_agents.*|Instructions from:.*|A skill is a reusable set of.*)$"#,
        ]
        for pattern in lineNoisePatterns {
            text = text.replacingOccurrences(of: pattern, with: "", options: .regularExpression)
        }
        let boilerplateLinePattern = #"^(?:#{1,6}\s*)?(?:user\s+prompt|user\s+request|会话上下文|context\s+summary|当前用户请求|current\s+user\s+request)\s*[:：]?$"#
        let punctuationOnlyPattern = #"^["'“”‘’.,:;!?-]+$"#
        for rawLine in text.split(separator: "\n", omittingEmptySubsequences: false) {
            let line = String(rawLine)
                .replacingOccurrences(of: #"^(?:user|assistant|用户)\s*[:：]\s*"#, with: "", options: [.regularExpression, .caseInsensitive])
                .replacingOccurrences(of: #"^#+\s*"#, with: "", options: .regularExpression)
                .replacingOccurrences(of: #"\s+"#, with: " ", options: .regularExpression)
                .trimmingCharacters(in: .whitespacesAndNewlines)
            if line.isEmpty { continue }
            if line.range(of: boilerplateLinePattern, options: [.regularExpression, .caseInsensitive]) != nil { continue }
            if line.range(of: punctuationOnlyPattern, options: .regularExpression) != nil { continue }
            return line
        }
        return ""
    }
    public mutating func apply(_ event: OwnerEvent) {
        let p = event.params
        guard p["threadId"].string == id || p["thread"]["id"].string == id else { return }
        switch event.method {
        case "turn/started":
            let turn = ConversationTurn(p["turn"])
            activeTurnID = turn.id; state = .running
            if !turns.contains(where: { $0.id == turn.id }) { turns.append(turn) }
        case "turn/completed":
            var turn = ConversationTurn(p["turn"])
            if let failure = TurnFailure(p["failure"]) { turn.failure = failure }
            let targetID = p["turn"].object == nil ? p["turnId"].string : turn.id
            if let index = turns.firstIndex(where: { $0.id == (targetID ?? turn.id) }) {
                if !turn.items.isEmpty || p["turn"].object != nil { turns[index] = turn }
                else { turns[index].status = p["status"].string ?? turn.status; turns[index].failure = turn.failure }
            }
            activeTurnID = nil
            state = turn.status == "failed" ? .failed : ["interrupted", "cancelled"].contains(turn.status) ? .interrupted : .idle
        case "turn/stalled":
            let turnID = p["turnId"].string ?? activeTurnID
            guard let turnID else { return }
            ensureTurn(turnID)
            if let index = turns.firstIndex(where: { $0.id == turnID }), let failure = TurnFailure(p["failure"]) {
                turns[index].failure = failure
            }
        case "agent/draft":
            guard let turnID = p["turnId"].string else { return }
            ensureTurn(turnID)
            guard let index = turns.firstIndex(where: { $0.id == turnID }) else { return }
            turns[index].applyStreamingDraft(itemID: p["itemId"].string,
                                             text: p["text"].string ?? "",
                                             reasoning: p["reasoning"].string ?? "",
                                             clear: p["clear"].bool == true)
        case "item/started", "item/completed":
            let turnID = p["turnId"].string ?? activeTurnID ?? "live"
            let item = TimelineItem(p["item"])
            ensureTurn(turnID)
            if let ti = turns.firstIndex(where: { $0.id == turnID }) {
                if let index = turns[ti].items.firstIndex(where: { $0.id == item.id }) { turns[ti].items[index] = item }
                else { turns[ti].items.append(item) }
            }
        case "item/agentMessage/delta", "item/reasoning/textDelta", "item/reasoning/summaryTextDelta", "item/commandExecution/outputDelta":
            guard let delta = p["delta"].string, let itemID = p["itemId"].string else { return }
            let turnID = p["turnId"].string ?? activeTurnID ?? "live"
            ensureTurn(turnID)
            if let ti = turns.firstIndex(where: { $0.id == turnID }) {
                if let ii = turns[ti].items.firstIndex(where: { $0.id == itemID }) { turns[ti].items[ii].text += delta }
                else {
                    let kind: TimelineItem.Kind = event.method == "item/agentMessage/delta" ? .assistant : event.method.contains("reasoning") ? .reasoning : .tool
                    turns[ti].items.append(TimelineItem(id: itemID, kind: kind, text: delta))
                }
            }
        case "thread/status/changed":
            let flags = p["status"]["activeFlags"].array.compactMap(\.string)
            if !flags.isEmpty { state = .waiting }
            else { state = p["status"]["type"].string == "active" ? .running : .idle }
        default: break
        }
    }
    private mutating func ensureTurn(_ id: String) {
        if !turns.contains(where: { $0.id == id }) { turns.append(ConversationTurn(id: id, status: "inProgress", items: [])) }
    }
}

public struct TurnFailure: Codable, Hashable, Sendable {
    public let kind: String
    public let hint: String
    public let detail: String?
    public let recoverable: Bool?

    public init(kind: String, hint: String, detail: String? = nil, recoverable: Bool? = nil) {
        self.kind = kind; self.hint = hint; self.detail = detail; self.recoverable = recoverable
    }
    public init?(_ value: JSONValue) {
        guard let kind = value["kind"].string, !kind.isEmpty else { return nil }
        self.init(kind: kind, hint: value["hint"].string ?? "", detail: value["detail"].string, recoverable: value["recoverable"].bool)
    }
}

public struct ConversationTurn: Identifiable, Equatable, Codable, Sendable {
    public let id: String
    public var status: String
    public var items: [TimelineItem]
    public var failure: TurnFailure?
    public var streamingDraftText: String = ""
    public var streamingDraftReasoning: String = ""
    private var streamingDraftOriginalText: [String: String] = [:]
    private var streamingDraftItemIDs: Set<String> = []
    private var streamingDraftReasoningIDs: Set<String> = []

    public init(id: String, status: String, items: [TimelineItem], failure: TurnFailure? = nil) {
        self.id = id; self.status = status; self.items = items; self.failure = failure
    }
    public init(_ value: JSONValue) {
        id = value["id"].string ?? UUID().uuidString
        status = value["status"].string ?? "inProgress"
        items = value["items"].array.map(TimelineItem.init)
        failure = TurnFailure(value["failure"])
    }
    private enum CodingKeys: String, CodingKey { case id, status, items, failure }
    public init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        id = try values.decode(String.self, forKey: .id)
        status = try values.decode(String.self, forKey: .status)
        items = try values.decode([TimelineItem].self, forKey: .items)
        failure = try values.decodeIfPresent(TurnFailure.self, forKey: .failure)
    }
    public func encode(to encoder: Encoder) throws {
        var values = encoder.container(keyedBy: CodingKeys.self)
        try values.encode(id, forKey: .id); try values.encode(status, forKey: .status); try values.encode(items, forKey: .items)
        try values.encodeIfPresent(failure, forKey: .failure)
    }
    public mutating func applyStreamingDraft(itemID: String?, text: String, reasoning: String, clear: Bool) {
        if clear {
            for (id, original) in streamingDraftOriginalText {
                if let index = items.firstIndex(where: { $0.id == id }) { items[index].text = original }
            }
            items.removeAll { streamingDraftItemIDs.contains($0.id) || streamingDraftReasoningIDs.contains($0.id) }
            streamingDraftOriginalText.removeAll(); streamingDraftItemIDs.removeAll(); streamingDraftReasoningIDs.removeAll()
            streamingDraftText = ""; streamingDraftReasoning = ""
            return
        }
        streamingDraftText = text; streamingDraftReasoning = reasoning
        if !text.isEmpty {
            let targetID = (itemID?.isEmpty == false ? itemID! : id + ":draft")
            if let index = items.firstIndex(where: { $0.id == targetID }) {
                if streamingDraftOriginalText[targetID] == nil { streamingDraftOriginalText[targetID] = items[index].text }
                items[index].text = text
            } else {
                items.append(TimelineItem(id: targetID, kind: .assistant, text: text)); streamingDraftItemIDs.insert(targetID)
            }
        }
        if !reasoning.isEmpty {
            let reasoningID = (itemID.map { $0 + ":reasoning" }) ?? (id + ":reasoning")
            if let index = items.firstIndex(where: { $0.id == reasoningID }) {
                if streamingDraftOriginalText[reasoningID] == nil { streamingDraftOriginalText[reasoningID] = items[index].text }
                items[index].text = reasoning
            } else {
                items.append(TimelineItem(id: reasoningID, kind: .reasoning, text: reasoning, title: "思考")); streamingDraftReasoningIDs.insert(reasoningID)
            }
        }
    }
    public var process: [TimelineItem] { items.filter { $0.kind == .tool || $0.kind == .reasoning || $0.kind == .plan } }
    public var messages: [TimelineItem] { items.filter { $0.kind == .user || $0.kind == .assistant } }
}

public struct FileChange: Equatable, Codable, Sendable {
    public let path: String
    public let diff: String?
    public let kind: String
    public init(_ value: JSONValue) { path = value["path"].string ?? ""; diff = value["diff"].string; kind = value["kind"].string ?? value["kind"]["type"].string ?? "修改" }
}
public struct TimelineItem: Identifiable, Equatable, Codable, Sendable {
    public enum Kind: String, Codable, Sendable { case user, assistant, tool, reasoning, plan }
    public let id: String
    public let kind: Kind
    public var text: String
    public let title: String
    public let status: String
    public let changedPaths: [String]
    public let changes: [FileChange]
    public var truncated: Bool
    public var fullBytes: Int?
    public init(id: String, kind: Kind, text: String, title: String = "", status: String = "", changedPaths: [String] = [], truncated: Bool = false, fullBytes: Int? = nil) {
        self.id = id; self.kind = kind; self.text = text; self.title = title; self.status = status; self.changedPaths = changedPaths; self.changes = []
        self.truncated = truncated
        self.fullBytes = fullBytes
    }
    public init(_ value: JSONValue) {
        id = value["id"].string ?? UUID().uuidString
        let type = value["type"].string ?? ""
        status = value["status"].string ?? ""
        changes = type == "fileChange" ? value["changes"].array.map(FileChange.init) : []
        changedPaths = changes.map(\.path)
        truncated = value["truncated"].bool ?? false
        fullBytes = try? RemoteWire.integer(value["fullBytes"])
        switch type {
        case "userMessage":
            kind = .user; title = "你"
            text = value["content"].array.map { part in
                part["text"].string ?? (part["type"].string == "image" || part["type"].string == "localImage" ? "[图片]" : part["path"].string ?? "[附件]")
            }.joined(separator: "\n")
        case "agentMessage": kind = .assistant; title = ""; text = value["text"].string ?? ""
        case "reasoning":
            kind = .reasoning; title = "思考"
            text = (value["summary"].array + value["content"].array).compactMap { $0["text"].string }.joined(separator: "\n")
        case "plan":
            kind = .plan; title = "计划"; text = value["text"].string ?? value["plan"].display
        case "commandExecution":
            kind = .tool; title = "执行命令"; text = [value["command"].string, value["aggregatedOutput"].string].compactMap { $0 }.joined(separator: "\n\n")
        case "fileChange":
            kind = .tool; title = "修改文件"; text = value["changes"].array.map { $0["path"].string ?? "" }.joined(separator: "\n")
        case "mcpToolCall":
            kind = .tool; title = value["tool"].string ?? "调用工具"
            text = value["result"]["content"].array.compactMap { $0["text"].string }.joined(separator: "\n")
            if text.isEmpty { text = value["arguments"].display }
        default:
            kind = .tool; title = type == "webSearch" ? "搜索" : type == "imageGeneration" ? "生成图片" : "执行步骤"
            text = value["text"].string ?? value["query"].string ?? value["description"].string ?? ""
        }
    }

    private enum CodingKeys: String, CodingKey {
        case id, kind, text, title, status, changedPaths, changes, truncated, fullBytes
    }

    public init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        id = try values.decode(String.self, forKey: .id)
        kind = try values.decode(Kind.self, forKey: .kind)
        text = try values.decode(String.self, forKey: .text)
        title = try values.decode(String.self, forKey: .title)
        status = try values.decode(String.self, forKey: .status)
        changedPaths = try values.decode([String].self, forKey: .changedPaths)
        changes = try values.decode([FileChange].self, forKey: .changes)
        truncated = try values.decodeIfPresent(Bool.self, forKey: .truncated) ?? false
        fullBytes = try values.decodeIfPresent(Int.self, forKey: .fullBytes)
    }
}

public struct PendingRequest: Identifiable, Equatable, Sendable {
    public let ownerEpoch: UUID?
    public let wireID: JSONValue
    public let method: String
    public let params: JSONValue
    public var id: String { wireID.identifier ?? wireID.display }
    public var threadID: String? { params["threadId"].string }
    public var isQuestion: Bool { method == "item/tool/requestUserInput" }
    public var canAccept: Bool { supports("accept") }
    public var canDecline: Bool { supports("decline") }
    public var canApprove: Bool { canAccept || canDecline }
    private func supports(_ decision: String) -> Bool {
        guard ["item/commandExecution/requestApproval", "item/fileChange/requestApproval"].contains(method) else { return false }
        if params["availableDecisions"] == .null { return true }
        return params["availableDecisions"].array.compactMap(\.string).contains(decision)
    }
    public func scopedChanges(in conversation: Conversation?) -> [FileChange] {
        guard method == "item/fileChange/requestApproval", let conversation, conversation.id == threadID,
              let itemID = params["itemId"].string else { return [] }
        let turnID = params["turnId"].string
        return conversation.turns.filter { turnID == nil || $0.id == turnID }.flatMap(\.items).first { $0.id == itemID }?.changes ?? []
    }
    public var title: String { isQuestion ? "需要你回答" : canApprove ? "需要你确认" : "请在原设备上处理" }
    public var detail: String { params["reason"].string ?? params["command"].string ?? method }
    public init(_ value: JSONValue, ownerEpoch: UUID? = nil) { self.ownerEpoch = ownerEpoch; wireID = value["id"]; method = value["method"].string ?? ""; params = value["params"] }
    public func decision(_ accepted: Bool) -> JSONValue {
        .object(["id": wireID, "response": .object(["result": .object(["decision": .string(accepted ? "accept" : "decline")])])])
    }
    public func answers(_ answers: [String: [String]]) -> JSONValue {
        .object(["id": wireID, "response": .object(["result": .object(["answers": .object(answers.mapValues { .object(["answers": .array($0.map(JSONValue.string))]) })])])])
    }
}

public struct WorkspaceEntry: Identifiable, Equatable, Sendable {
    public let name: String
    public let relativePath: String
    public let kind: String
    public let sizeBytes: Double?
    public var id: String { relativePath }
    public var isDirectory: Bool { kind == "directory" }
    public init?(_ value: JSONValue) {
        guard let name = value["name"].string, let path = value["relativePath"].string,
              ArtifactReference.safeRelativePath(path) != nil else { return nil }
        self.name = name; relativePath = path; kind = value["kind"].string ?? "file"; sizeBytes = value["sizeBytes"].number
    }
}

public struct WorkspaceGitFile: Identifiable, Equatable, Sendable {
    public let path: String
    public let status: String
    public var id: String { path }
    public init?(_ value: JSONValue) {
        guard let path = value["path"].string, !path.isEmpty else { return nil }
        self.path = path
        self.status = value["status"].string ?? "M"
    }
}

public struct WorkspaceGitSummary: Equatable, Sendable {
    public let branch: String?
    public let summary: String
    public let diff: String
    public let files: [WorkspaceGitFile]
    public let available: Bool
    public let reason: String?

    public init(branch: String? = nil, summary: String = "", diff: String = "", files: [WorkspaceGitFile] = [], available: Bool = true, reason: String? = nil) {
        self.branch = branch
        self.summary = summary
        self.diff = diff
        self.files = files
        self.available = available
        self.reason = reason
    }

    public init(_ value: JSONValue) {
        let parsedBranch = value["branch"].string
        let parsedSummary = value["summary"].string ?? ""
        let parsedDiff = value["diff"].string ?? ""
        let parsedFiles = value["files"].array.compactMap(WorkspaceGitFile.init)
        branch = parsedBranch
        summary = parsedSummary
        diff = parsedDiff
        files = parsedFiles
        available = value["available"].bool ?? (!parsedDiff.isEmpty || !parsedFiles.isEmpty || !(parsedBranch ?? "").isEmpty)
        reason = value["reason"].string
    }
}

public struct ArtifactReference: Identifiable, Equatable, Codable, Sendable {
    public enum Kind: String, Codable, Sendable { case referenced, changed }
    public let relativePath: String
    public let kind: Kind
    public var id: String { relativePath }
    public var name: String { URL(fileURLWithPath: relativePath).lastPathComponent }
    public var symbol: String {
        switch URL(fileURLWithPath: name).pathExtension.lowercased() {
        case "pdf": return "doc.richtext"
        case "xlsx", "xls", "csv", "tsv": return "tablecells"
        case "pptx", "ppt", "key": return "rectangle.stack"
        case "png", "jpg", "jpeg", "webp", "heic": return "photo"
        default: return "doc.text"
        }
    }
    public init(relativePath: String, kind: Kind) { self.relativePath = relativePath; self.kind = kind }
    public static func safeRelativePath(_ path: String) -> String? {
        guard !path.isEmpty, !path.hasPrefix("/"), !path.contains("\\"), !path.contains("\0"),
              !path.contains(":"), !path.split(separator: "/").contains("..") else { return nil }
        return path.hasPrefix("./") ? String(path.dropFirst(2)) : path
    }
    public static func collect(_ conversation: Conversation) -> [ArtifactReference] {
        var result: [ArtifactReference] = []
        var indices: [String: Int] = [:]
        func record(_ path: String, kind: Kind) {
            guard !path.isEmpty else { return }
            if let index = indices[path] {
                if conversation.artifactsSummary != nil && kind == .changed {
                    result[index] = ArtifactReference(relativePath: path, kind: kind)
                }
            } else {
                indices[path] = result.count
                result.append(ArtifactReference(relativePath: path, kind: kind))
            }
        }
        for artifact in conversation.artifactsSummary ?? [] {
            if let path = safeRelativePath(artifact.relativePath) { record(path, kind: artifact.kind) }
        }
        func relative(_ path: String) -> String? {
            let decoded = path.removingPercentEncoding ?? path
            let candidate: String
            if !conversation.workspace.isEmpty && decoded.hasPrefix(conversation.workspace + "/") { candidate = String(decoded.dropFirst(conversation.workspace.count + 1)) }
            else { candidate = decoded }
            return safeRelativePath(candidate)
        }
        let regex = try? NSRegularExpression(pattern: #"\[[^\]]+\]\(([^\s)]+)\)"#)
        let items = conversation.turns.flatMap(\.items)
        for item in items where item.kind == .assistant {
            let range = NSRange(item.text.startIndex..., in: item.text)
            for match in regex?.matches(in: item.text, range: range) ?? [] {
                guard let r = Range(match.range(at: 1), in: item.text), let path = relative(String(item.text[r])) else { continue }
                record(path, kind: .referenced)
            }
        }
        for path in items.flatMap(\.changedPaths) {
            if let path = relative(path) { record(path, kind: .changed) }
        }
        return result
    }
}

/// Stabilizes directory and project-group ordering while concurrent conversations stream updates.
public struct ConversationOrderState: Sendable, Equatable {
    public struct Entry: Sendable, Equatable {
        public var sortAt: Date
        public var lastObservedUpdatedAt: Date
        public var activePinSeq: Int?
        public var lastActive: Bool
        public var unreadCompleted: Bool
        public init(
            sortAt: Date,
            lastObservedUpdatedAt: Date? = nil,
            activePinSeq: Int? = nil,
            lastActive: Bool,
            unreadCompleted: Bool = false
        ) {
            self.sortAt = sortAt
            self.lastObservedUpdatedAt = lastObservedUpdatedAt ?? sortAt
            self.activePinSeq = activePinSeq
            self.lastActive = lastActive
            self.unreadCompleted = unreadCompleted
        }
    }

    public private(set) var entries: [String: Entry] = [:]
    private var nextSeq: Int = 0

    public init() {}

    public mutating func reconcile(
        _ conversations: [Conversation],
        selectedKey: String? = nil,
        pendingThreadIDs: Set<String> = []
    ) {
        let initialHydration = entries.isEmpty && !conversations.isEmpty
        let ordered = initialHydration
            ? conversations.sorted { $0.updatedAt == $1.updatedAt ? $0.compositeKey < $1.compositeKey : $0.updatedAt > $1.updatedAt }
            : conversations
        for conversation in ordered {
            let key = conversation.compositeKey
            let active = conversation.state == .running
                || conversation.state == .waiting
                || pendingThreadIDs.contains(conversation.id)
            let isSelected = (selectedKey != nil && selectedKey == key)
            if var existing = entries[key] {
                if active {
                    if existing.activePinSeq == nil {
                        nextSeq += 1
                        existing.activePinSeq = nextSeq
                    }
                    existing.unreadCompleted = false
                } else {
                    existing.activePinSeq = nil
                    if existing.lastActive {
                        existing.unreadCompleted = !isSelected
                    } else {
                        if conversation.updatedAt > existing.lastObservedUpdatedAt {
                            existing.sortAt = conversation.updatedAt
                        }
                        if isSelected {
                            existing.unreadCompleted = false
                        }
                    }
                }
                if conversation.updatedAt > existing.lastObservedUpdatedAt {
                    existing.lastObservedUpdatedAt = conversation.updatedAt
                }
                existing.lastActive = active
                entries[key] = existing
            } else {
                let seq: Int?
                if active {
                    nextSeq += 1
                    seq = nextSeq
                } else {
                    seq = nil
                }
                entries[key] = Entry(
                    sortAt: conversation.updatedAt,
                    lastObservedUpdatedAt: conversation.updatedAt,
                    activePinSeq: seq,
                    lastActive: active,
                    unreadCompleted: false
                )
            }
        }
    }

    public mutating func markRead(_ compositeKey: String) {
        entries[compositeKey]?.unreadCompleted = false
    }

    public mutating func promote(_ compositeKey: String, at date: Date = Date(), active: Bool? = nil) {
        let isNowActive = active ?? true
        if var existing = entries[compositeKey] {
            if date > existing.sortAt { existing.sortAt = date }
            if date > existing.lastObservedUpdatedAt { existing.lastObservedUpdatedAt = date }
            existing.unreadCompleted = false
            if let active { existing.lastActive = active }
            if isNowActive, existing.activePinSeq == nil {
                nextSeq += 1
                existing.activePinSeq = nextSeq
            }
            entries[compositeKey] = existing
        } else {
            let seq: Int?
            if isNowActive {
                nextSeq += 1
                seq = nextSeq
            } else {
                seq = nil
            }
            entries[compositeKey] = Entry(
                sortAt: date,
                lastObservedUpdatedAt: date,
                activePinSeq: seq,
                lastActive: isNowActive,
                unreadCompleted: false
            )
        }
    }

    public func sortDate(for conversation: Conversation) -> Date {
        entries[conversation.compositeKey]?.sortAt ?? conversation.updatedAt
    }

    public func activePinSequence(for conversation: Conversation) -> Int? {
        entries[conversation.compositeKey]?.activePinSeq
    }

    public func isUnreadCompleted(_ conversation: Conversation) -> Bool {
        entries[conversation.compositeKey]?.unreadCompleted == true
    }

    public var unreadCompletedCount: Int {
        entries.values.filter(\.unreadCompleted).count
    }
}

/// Identity uses the complete owner workspace, independently of its short display title.
public struct WorkspaceGroup: Identifiable, Sendable {
    public let id: String
    public let workspace: String
    public let conversations: [Conversation]
    public let title: String
    public let isProjectless: Bool
    public let runningCount: Int
    public let waitingCount: Int
    public var activeCount: Int { runningCount + waitingCount }

    public init(
        workspace: String,
        conversations: [Conversation],
        id: String? = nil,
        title: String? = nil,
        isProjectless: Bool = false,
        pendingThreadIDs: Set<String> = []
    ) {
        self.workspace = workspace
        self.conversations = conversations
        self.id = id ?? workspace
        self.title = title ?? (workspace.isEmpty ? "临时对话" : URL(fileURLWithPath: workspace).lastPathComponent)
        self.isProjectless = isProjectless
        var running = 0
        var waiting = 0
        for conv in conversations {
            if conv.state == .waiting || pendingThreadIDs.contains(conv.id) {
                waiting += 1
            } else if conv.state == .running {
                running += 1
            }
        }
        self.runningCount = running
        self.waitingCount = waiting
    }

    public static func grouped(
        _ conversations: [Conversation],
        pinned: Set<String> = [],
        orderState: ConversationOrderState? = nil,
        pendingThreadIDs: Set<String> = []
    ) -> [WorkspaceGroup] {
        Dictionary(grouping: conversations, by: \.projectKey).map { key, rows in
            let first = rows[0]
            return WorkspaceGroup(
                workspace: first.isProjectless ? "" : first.workspace,
                conversations: rows.sorted { a, b in
                    let ap = pinned.contains(a.compositeKey) || pinned.contains(a.id)
                    let bp = pinned.contains(b.compositeKey) || pinned.contains(b.id)
                    if ap != bp { return ap }
                    let aPending = a.state == .waiting || pendingThreadIDs.contains(a.id)
                    let bPending = b.state == .waiting || pendingThreadIDs.contains(b.id)
                    if aPending != bPending { return aPending }
                    let ad = orderState?.sortDate(for: a) ?? a.updatedAt
                    let bd = orderState?.sortDate(for: b) ?? b.updatedAt
                    return ad == bd ? a.compositeKey < b.compositeKey : ad > bd
                },
                id: key,
                title: first.projectName,
                isProjectless: first.isProjectless,
                pendingThreadIDs: pendingThreadIDs
            )
        }.sorted { a, b in
            let rank: (WorkspaceGroup) -> Int = { $0.isProjectless ? 1 : 0 }
            let ar = rank(a), br = rank(b)
            if ar != br { return ar < br }
            let ad = a.conversations.map { orderState?.sortDate(for: $0) ?? $0.updatedAt }.max() ?? .distantPast
            let bd = b.conversations.map { orderState?.sortDate(for: $0) ?? $0.updatedAt }.max() ?? .distantPast
            return ad == bd ? a.id < b.id : ad > bd
        }
    }
}
