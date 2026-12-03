import Foundation

/// In-memory presentation of one owner. An epoch invalidates all responses from a previous connection.
public struct SessionProjection: Sendable {
    public let epoch = UUID()
    public var conversations: [Conversation] = []
    public var requests: [PendingRequest] = []
    public var selected: Conversation?
    public var isSynchronized = false
    public private(set) var needsActiveTurnRefresh = false
    public private(set) var needsDirectoryRefresh = false
    public private(set) var lastEventSeq: Int = 0
    public var needsThreadRefresh: Bool { needsActiveTurnRefresh || needsDirectoryRefresh }
    public init() {}
    public init(restoring previous: SessionProjection) {
        conversations = previous.conversations; selected = previous.selected
        lastEventSeq = previous.lastEventSeq
        // Cached reading state survives; request handles and write readiness do not.
    }
    @discardableResult public mutating func replaceDirectory(_ value: JSONValue, epoch responseEpoch: UUID? = nil) -> Bool {
        guard responseEpoch == nil || responseEpoch == epoch else { return false }
        conversations = Conversation.directory(value)
        needsDirectoryRefresh = false
        return true
    }
    @discardableResult public mutating func replaceThread(_ value: JSONValue, epoch responseEpoch: UUID? = nil) throws -> Bool {
        guard responseEpoch == nil || responseEpoch == epoch else { return false }
        selected = try Conversation(value["thread"].object != nil ? value["thread"] : value)
        needsActiveTurnRefresh = false
        return true
    }
    @discardableResult public mutating func mergeThreadWindow(_ value: JSONValue, epoch responseEpoch: UUID? = nil) throws -> Bool {
        guard responseEpoch == nil || responseEpoch == epoch else { return false }
        let payload = value["thread"].object != nil ? value["thread"] : value
        if payload["unchanged"].bool == true {
            let threadID = payload["id"].string ?? payload["threadId"].string
            guard let selected, threadID == nil || threadID == selected.id else { return false }
            self.selected?.revision = payload["revision"].string ?? selected.revision
        } else {
            let decoded = try Conversation(payload)
            if selected?.id == decoded.id {
                selected?.mergeWindow(decoded)
            } else {
                selected = decoded
            }
        }
        updateSelectedSummary()
        needsActiveTurnRefresh = false
        return true
    }
    @discardableResult public mutating func prependOlderTurns(_ value: JSONValue, epoch responseEpoch: UUID? = nil) throws -> Bool {
        guard responseEpoch == nil || responseEpoch == epoch else { return false }
        let page = try Conversation(value["thread"].object != nil ? value["thread"] : value)
        guard selected?.id == page.id else { return false }
        selected?.prependOlderTurns(from: page)
        return true
    }
    @discardableResult public mutating func replaceExpandedItem(_ value: JSONValue, turnID: String?, epoch responseEpoch: UUID? = nil) -> Bool {
        guard responseEpoch == nil || responseEpoch == epoch, let selected else { return false }
        if let threadID = value["threadId"].string, threadID != selected.id { return false }
        if let responseTurnID = value["turnId"].string, let turnID, responseTurnID != turnID { return false }
        let payload = value["item"].object != nil ? value["item"] : value
        guard payload["id"].string != nil else { return false }
        return self.selected?.replaceItem(TimelineItem(payload), turnID: turnID ?? value["turnId"].string) ?? false
    }
    @discardableResult public mutating func replaceRequests(_ value: JSONValue, epoch responseEpoch: UUID? = nil) -> Bool {
        guard responseEpoch == nil || responseEpoch == epoch else { return false }
        requests = (value.object == nil ? value.array : value["requests"].array).map { PendingRequest($0, ownerEpoch: epoch) }; return true
    }
    public mutating func apply(_ event: OwnerEvent) {
        if let seq = event.seq, seq > 0, seq > lastEventSeq { lastEventSeq = seq }
        if event.method == "codex/server-request" {
            let request = PendingRequest(event.params, ownerEpoch: epoch)
            requests.removeAll { $0.id == request.id }; requests.append(request)
        } else if event.method == "codex/server-requests-cleared" { requests.removeAll() }
        if event.method == "host/ready" {
            if event.params["streamReset"].bool == true {
                needsDirectoryRefresh = true
                needsActiveTurnRefresh = true
                if let latest = event.params["latestSeq"].integer, latest >= 0 { lastEventSeq = latest }
            }
            return
        }
        let threadID = event.params["threadId"].string ?? event.params["thread"]["id"].string
        let eventHarnessID = event.params["harnessId"].string ?? event.params["thread"]["harnessId"].string
        let affectsSelection = selected != nil && (threadID == nil || Self.matches(selected, id: threadID, harnessID: eventHarnessID))
        if event.method == "agent/draft" {
            guard let threadID, let turnID = event.params["turnId"].string else { return }
            if affectsSelection {
                selected?.apply(event)
                updateSelectedSummary()
            } else if let index = conversations.firstIndex(where: { Self.matches($0, id: threadID, harnessID: eventHarnessID) }),
                      conversations[index].turns.contains(where: { $0.id == turnID }) {
                conversations[index].apply(event)
            }
            return
        }
        // A queued text delta may already be in a recovery snapshot because the stream has no cursor.
        if event.method.hasSuffix("/delta") || event.method.hasSuffix("Delta") {
            if affectsSelection { needsActiveTurnRefresh = true }
            return
        }
        switch event.method {
        case "turn/completed", "thread/started", "thread/archived", "thread/unarchived", "codex/server-requests-cleared":
            needsDirectoryRefresh = true
        case "turn/started" where !affectsSelection:
            needsDirectoryRefresh = true
        default: break
        }
        if affectsSelection {
            selected?.apply(event)
            updateSelectedSummary()
            if event.method.hasPrefix("item/") || ["turn/started", "turn/completed"].contains(event.method) {
                needsActiveTurnRefresh = true
            }
        } else if event.method == "thread/status/changed",
                  let index = conversations.firstIndex(where: { Self.matches($0, id: threadID, harnessID: eventHarnessID) }) {
            conversations[index].apply(event)
        }
    }
    private static func matches(_ conversation: Conversation?, id: String?, harnessID: String?) -> Bool {
        guard let conversation, let id, conversation.id == id else { return false }
        if let harnessID, !harnessID.isEmpty, let existing = conversation.harnessID, !existing.isEmpty {
            return existing == harnessID
        }
        return true
    }
    private mutating func updateSelectedSummary() {
        guard var summary = selected,
              let index = conversations.firstIndex(where: {
                  $0.compositeKey == summary.compositeKey || Self.matches($0, id: summary.id, harnessID: summary.harnessID)
              }) else { return }
        summary.turns = []
        conversations[index] = summary
    }
    public mutating func disconnected() { isSynchronized = false }
    public func owns(_ request: PendingRequest) -> Bool { request.ownerEpoch == epoch && requests.contains(request) }
    public var canWrite: Bool { isSynchronized }
}
