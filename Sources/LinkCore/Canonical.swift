import Foundation

public enum RunState: String, Codable, Sendable {
    case idle, running, waiting, failed, interrupted
    public var label: String {
        switch self { case .idle: return "已完成"; case .running: return "运行中"; case .waiting: return "等你处理"; case .failed: return "执行失败"; case .interrupted: return "已停止" }
    }
}

public struct Conversation: Identifiable, Equatable, Sendable {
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
    public var isProjectless: Bool { canonicalProjectID == nil && (isTemporaryWorkspace || workspace.isEmpty || Self.isManagedScratch(workspace)) }
    public var projectKey: String { canonicalProjectID.map { "project:\($0)" } ?? (isProjectless ? "projectless" : "workspace:\(workspace)") }
    public var projectName: String { isProjectless ? "临时对话" : projectLabel ?? URL(fileURLWithPath: canonicalProjectID ?? workspace).lastPathComponent }
    public init(_ value: JSONValue) throws {
        guard let id = value["id"].string ?? value["threadId"].string else { throw LinkError.invalidResponse }
        self.id = id
        title = value["name"].string ?? value["title"].string ?? value["summary"].string ?? value["preview"].string ?? "新对话"
        if title.isEmpty { title = "新对话" }
        preview = value["preview"].string ?? value["summary"].string ?? ""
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
        if let last = turns.last, state != .running && state != .waiting {
            if last.status == "failed" { state = .failed }
            if ["interrupted", "cancelled"].contains(last.status) { state = .interrupted }
        }
    }
    public static func directory(_ value: JSONValue) -> [Conversation] {
        let rows = value.array.isEmpty ? value["data"].array : value.array
        var unique: [String: Conversation] = [:]
        var order: [String] = []
        for row in rows {
            guard let thread = try? Conversation(row) else { continue }
            if let previous = unique[thread.id] {
                if thread.updatedAt > previous.updatedAt { unique[thread.id] = thread }
            } else { order.append(thread.id); unique[thread.id] = thread }
        }
        return order.compactMap { unique[$0] }
    }
    private static func isManagedScratch(_ workspace: String) -> Bool {
        // Same legacy scratch locations recognized by Studio's thread directory.
        let normalized = workspace.trimmingCharacters(in: .whitespacesAndNewlines).replacingOccurrences(of: "\\", with: "/").replacingOccurrences(of: #"/{2,}"#, with: "/", options: .regularExpression)
        let patterns = [#"^/Users/[^/]+/Documents/Codex(?:/|$)"#, #"^/home/[^/]+/Documents/Codex(?:/|$)"#, #"^[a-z]:/Users/[^/]+/Documents/Codex(?:/|$)"#, #"^/mnt/[a-z]/Users/[^/]+/Documents/Codex(?:/|$)"#, #"/(?:Library/Application Support/One Person Lab/opl-data|\.opl-app-data)/conversations(?:/[^/]+)*/codex-temp-[^/]+$"#]
        return patterns.contains { normalized.range(of: $0, options: [.regularExpression, .caseInsensitive]) != nil }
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
            let turn = ConversationTurn(p["turn"])
            if let index = turns.firstIndex(where: { $0.id == turn.id }) {
                if !turn.items.isEmpty { turns[index] = turn } else { turns[index].status = turn.status }
            }
            activeTurnID = nil
            state = turn.status == "failed" ? .failed : ["interrupted", "cancelled"].contains(turn.status) ? .interrupted : .idle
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

public struct ConversationTurn: Identifiable, Equatable, Sendable {
    public let id: String
    public var status: String
    public var items: [TimelineItem]
    public init(id: String, status: String, items: [TimelineItem]) { self.id = id; self.status = status; self.items = items }
    public init(_ value: JSONValue) {
        id = value["id"].string ?? UUID().uuidString
        status = value["status"].string ?? "inProgress"
        items = value["items"].array.map(TimelineItem.init)
    }
    public var process: [TimelineItem] { items.filter { $0.kind == .tool || $0.kind == .reasoning || $0.kind == .plan } }
    public var messages: [TimelineItem] { items.filter { $0.kind == .user || $0.kind == .assistant } }
}

public struct FileChange: Equatable, Sendable {
    public let path: String
    public let diff: String?
    public let kind: String
    public init(_ value: JSONValue) { path = value["path"].string ?? ""; diff = value["diff"].string; kind = value["kind"].string ?? value["kind"]["type"].string ?? "修改" }
}
public struct TimelineItem: Identifiable, Equatable, Sendable {
    public enum Kind: String, Sendable { case user, assistant, tool, reasoning, plan }
    public let id: String
    public let kind: Kind
    public var text: String
    public let title: String
    public let status: String
    public let changedPaths: [String]
    public let changes: [FileChange]
    public init(id: String, kind: Kind, text: String, title: String = "", status: String = "", changedPaths: [String] = []) {
        self.id = id; self.kind = kind; self.text = text; self.title = title; self.status = status; self.changedPaths = changedPaths; self.changes = []
    }
    public init(_ value: JSONValue) {
        id = value["id"].string ?? UUID().uuidString
        let type = value["type"].string ?? ""
        status = value["status"].string ?? ""
        changes = type == "fileChange" ? value["changes"].array.map(FileChange.init) : []
        changedPaths = changes.map(\.path)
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
    public var title: String { isQuestion ? "需要你回答" : canApprove ? "需要你确认" : "请在电脑上处理" }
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

public struct ArtifactReference: Identifiable, Equatable, Sendable {
    public enum Kind: Sendable { case referenced, changed }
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
        var seen = Set<String>()
        func relative(_ path: String) -> String? {
            let decoded = path.removingPercentEncoding ?? path
            let candidate: String
            if !conversation.workspace.isEmpty && decoded.hasPrefix(conversation.workspace + "/") { candidate = String(decoded.dropFirst(conversation.workspace.count + 1)) }
            else { candidate = decoded }
            return safeRelativePath(candidate)
        }
        let regex = try? NSRegularExpression(pattern: #"\[[^\]]+\]\(([^\s)]+)\)"#)
        for item in conversation.turns.flatMap(\.items) where item.kind == .assistant {
            let range = NSRange(item.text.startIndex..., in: item.text)
            for match in regex?.matches(in: item.text, range: range) ?? [] {
                guard let r = Range(match.range(at: 1), in: item.text), let path = relative(String(item.text[r])), seen.insert(path).inserted else { continue }
                result.append(ArtifactReference(relativePath: path, kind: .referenced))
            }
        }
        for path in conversation.turns.flatMap(\.items).flatMap(\.changedPaths) {
            guard let path = relative(path), seen.insert(path).inserted else { continue }
            result.append(ArtifactReference(relativePath: path, kind: .changed))
        }
        return result
    }
}

/// Identity uses the complete owner workspace, independently of its short display title.
public struct WorkspaceGroup: Identifiable, Sendable {
    public let id: String
    public let workspace: String
    public let conversations: [Conversation]
    public let title: String
    public let isProjectless: Bool
    public init(workspace: String, conversations: [Conversation], id: String? = nil, title: String? = nil, isProjectless: Bool = false) {
        self.workspace = workspace; self.conversations = conversations; self.id = id ?? workspace
        self.title = title ?? (workspace.isEmpty ? "临时对话" : URL(fileURLWithPath: workspace).lastPathComponent); self.isProjectless = isProjectless
    }
    public static func grouped(_ conversations: [Conversation], pinned: Set<String> = []) -> [WorkspaceGroup] {
        Dictionary(grouping: conversations, by: \.projectKey).map { key, rows in
            let first = rows[0]
            return WorkspaceGroup(workspace: first.isProjectless ? "" : first.workspace, conversations: rows.sorted { a, b in
                let ap = pinned.contains(a.id), bp = pinned.contains(b.id)
                return ap == bp ? (a.updatedAt == b.updatedAt ? a.id < b.id : a.updatedAt > b.updatedAt) : ap
            }, id: key, title: first.projectName, isProjectless: first.isProjectless)
        }.sorted { a, b in
            if a.isProjectless != b.isProjectless { return !a.isProjectless }
            let ad = a.conversations.map(\.updatedAt).max() ?? .distantPast, bd = b.conversations.map(\.updatedAt).max() ?? .distantPast
            return ad == bd ? a.id < b.id : ad > bd
        }
    }
}
