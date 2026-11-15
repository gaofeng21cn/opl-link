import Foundation

/// In-memory presentation of one owner. An epoch invalidates all responses from a previous connection.
public struct SessionProjection: Sendable {
    public let epoch = UUID()
    public var conversations: [Conversation] = []
    public var requests: [PendingRequest] = []
    public var selected: Conversation?
    public var isSynchronized = false
    public private(set) var needsThreadRefresh = false
    public init() {}
    public init(restoring previous: SessionProjection) {
        conversations = previous.conversations; selected = previous.selected
        // Cached reading state survives; request handles and write readiness do not.
    }
    @discardableResult public mutating func replaceDirectory(_ value: JSONValue, epoch responseEpoch: UUID? = nil) -> Bool {
        guard responseEpoch == nil || responseEpoch == epoch else { return false }
        conversations = Conversation.directory(value); return true
    }
    @discardableResult public mutating func replaceThread(_ value: JSONValue, epoch responseEpoch: UUID? = nil) throws -> Bool {
        guard responseEpoch == nil || responseEpoch == epoch else { return false }
        selected = try Conversation(value["thread"].object != nil ? value["thread"] : value)
        needsThreadRefresh = false; return true
    }
    @discardableResult public mutating func replaceRequests(_ value: JSONValue, epoch responseEpoch: UUID? = nil) -> Bool {
        guard responseEpoch == nil || responseEpoch == epoch else { return false }
        requests = (value.object == nil ? value.array : value["requests"].array).map { PendingRequest($0, ownerEpoch: epoch) }; return true
    }
    public mutating func apply(_ event: OwnerEvent) {
        if event.method == "codex/server-request" {
            let request = PendingRequest(event.params, ownerEpoch: epoch)
            requests.removeAll { $0.id == request.id }; requests.append(request)
        } else if event.method == "codex/server-requests-cleared" { requests.removeAll() }
        // The owner stream has no snapshot cursor. A queued text delta might already be in
        // a recovery snapshot, so text deltas invalidate the snapshot instead of appending twice.
        if event.method.hasSuffix("/delta") || event.method.hasSuffix("Delta") {
            needsThreadRefresh = true; return
        }
        selected?.apply(event)
        if let index = conversations.firstIndex(where: { $0.id == selected?.id }), let selected { conversations[index] = selected }
        if event.method.hasPrefix("item/") || event.method.hasPrefix("turn/") { needsThreadRefresh = true }
    }
    public mutating func disconnected() { isSynchronized = false }
    public func owns(_ request: PendingRequest) -> Bool { request.ownerEpoch == epoch && requests.contains(request) }
    public var canWrite: Bool { isSynchronized }
}
