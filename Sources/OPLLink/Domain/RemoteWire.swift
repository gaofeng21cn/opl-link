import Foundation

enum WireJSON {
    static func encoder() -> JSONEncoder {
        let encoder = JSONEncoder()
        encoder.dateEncodingStrategy = .iso8601
        encoder.outputFormatting = [.sortedKeys]
        return encoder
    }

    static func decoder() -> JSONDecoder {
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .custom { decoder in
            let container = try decoder.singleValueContainer()
            let value = try container.decode(String.self)
            guard let date = WireDate.parse(value) else {
                throw DecodingError.dataCorruptedError(in: container, debugDescription: "Invalid RFC3339 date")
            }
            return date
        }
        return decoder
    }
}

enum JSONValue: Codable, Equatable, Hashable, Sendable {
    case string(String)
    case number(Double)
    case boolean(Bool)
    case object([String: JSONValue])
    case array([JSONValue])
    case null

    init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        if container.decodeNil() {
            self = .null
        } else if let value = try? container.decode(Bool.self) {
            self = .boolean(value)
        } else if let value = try? container.decode(Double.self) {
            self = .number(value)
        } else if let value = try? container.decode(String.self) {
            self = .string(value)
        } else if let value = try? container.decode([String: JSONValue].self) {
            self = .object(value)
        } else if let value = try? container.decode([JSONValue].self) {
            self = .array(value)
        } else {
            throw DecodingError.dataCorruptedError(in: container, debugDescription: "Unsupported JSON value")
        }
    }

    func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        switch self {
        case .string(let value): try container.encode(value)
        case .number(let value): try container.encode(value)
        case .boolean(let value): try container.encode(value)
        case .object(let value): try container.encode(value)
        case .array(let value): try container.encode(value)
        case .null: try container.encodeNil()
        }
    }

    static func object(_ values: [(String, JSONValue)]) -> JSONValue {
        .object(Dictionary(uniqueKeysWithValues: values))
    }

    static func encoded<T: Encodable>(_ value: T) throws -> JSONValue {
        try WireJSON.decoder().decode(JSONValue.self, from: WireJSON.encoder().encode(value))
    }

    func decoded<T: Decodable>(_ type: T.Type) throws -> T {
        try WireJSON.decoder().decode(T.self, from: WireJSON.encoder().encode(self))
    }

    var stringValue: String? {
        guard case .string(let value) = self else { return nil }
        return value
    }
}

enum RemoteDirection: String, Codable, CaseIterable, Sendable {
    case iosToDesktop = "ios_to_desktop"
    case desktopToIOS = "desktop_to_ios"
}

struct EncryptedEnvelope: Codable, Equatable, Sendable {
    static let protocolVersion = "opl_remote_transport.v1"

    let protocolVersion: String
    let pairID: String
    let senderDeviceID: String
    let recipientDeviceID: String
    let keyEpoch: UInt64
    let senderSequence: UInt64
    let nonce: String
    let ciphertext: String

    init(
        pairID: String,
        senderDeviceID: String,
        recipientDeviceID: String,
        keyEpoch: UInt64,
        senderSequence: UInt64,
        nonce: String,
        ciphertext: String
    ) {
        self.protocolVersion = Self.protocolVersion
        self.pairID = pairID
        self.senderDeviceID = senderDeviceID
        self.recipientDeviceID = recipientDeviceID
        self.keyEpoch = keyEpoch
        self.senderSequence = senderSequence
        self.nonce = nonce
        self.ciphertext = ciphertext
    }

    enum CodingKeys: String, CodingKey {
        case protocolVersion = "protocol_version"
        case pairID = "pair_id"
        case senderDeviceID = "sender_device_id"
        case recipientDeviceID = "recipient_device_id"
        case keyEpoch = "key_epoch"
        case senderSequence = "sender_sequence"
        case nonce
        case ciphertext
    }
}

enum RemoteAction: String, Codable, CaseIterable, Sendable {
    case taskList = "canonical_task.list"
    case taskRead = "canonical_task.read"
    case taskRefresh = "canonical_task.refresh"
    case taskStart = "canonical_task.start"
    case taskSendText = "canonical_task.send_text"
    case turnStop = "canonical_turn.stop"
    case approvalRespond = "canonical_approval.respond"
    case pairRevoke = "pair.revoke"
}

struct RemoteCommand: Codable, Equatable, Sendable {
    let kind: String
    let requestID: String
    let actionID: RemoteAction
    let canonicalThreadID: String?
    let payload: JSONValue

    init(
        requestID: String = UUID().uuidString,
        actionID: RemoteAction,
        canonicalThreadID: String? = nil,
        payload: JSONValue = .object([:])
    ) {
        self.kind = "command"
        self.requestID = requestID
        self.actionID = actionID
        self.canonicalThreadID = canonicalThreadID
        self.payload = payload
    }

    enum CodingKeys: String, CodingKey {
        case kind
        case requestID = "request_id"
        case actionID = "action_id"
        case canonicalThreadID = "canonical_thread_id"
        case payload
    }
}

enum RemoteEventType: String, Codable, Sendable {
    case taskSnapshot = "task.snapshot"
    case taskListSnapshot = "task.list_snapshot"
    case threadSnapshot = "thread.snapshot"
    case turnDelta = "turn.delta"
    case turnCompleted = "turn.completed"
    case turnStopped = "turn.stopped"
    case approvalRequested = "approval.requested"
    case approvalResolved = "approval.resolved"
    case actionAccepted = "action.accepted"
    case actionRejected = "action.rejected"
    case desktopHeartbeat = "desktop.heartbeat"
    case pairRevoked = "pair.revoked"
}

struct RemoteEvent: Codable, Equatable, Sendable {
    let kind: String
    let eventID: String
    let requestID: String?
    let eventType: RemoteEventType
    let canonicalRevision: UInt64?
    let payload: JSONValue

    init(
        eventID: String = UUID().uuidString,
        requestID: String? = nil,
        eventType: RemoteEventType,
        canonicalRevision: UInt64? = nil,
        payload: JSONValue = .object([:])
    ) {
        self.kind = "event"
        self.eventID = eventID
        self.requestID = requestID
        self.eventType = eventType
        self.canonicalRevision = canonicalRevision
        self.payload = payload
    }

    enum CodingKeys: String, CodingKey {
        case kind
        case eventID = "event_id"
        case requestID = "request_id"
        case eventType = "event_type"
        case canonicalRevision = "canonical_revision"
        case payload
    }
}

enum TaskStatus: String, Codable, CaseIterable, Sendable {
    case queued
    case running
    case waitingForUser = "waiting_for_user"
    case completed
    case failed
    case stopped
    case unknown

    var label: String {
        switch self {
        case .queued: return "排队中"
        case .running: return "运行中"
        case .waitingForUser: return "等待你的操作"
        case .completed: return "已完成"
        case .failed: return "失败"
        case .stopped: return "已停止"
        case .unknown: return "状态未知"
        }
    }
}

struct TaskSummary: Codable, Equatable, Identifiable, Sendable {
    let id: String
    var title: String
    var status: TaskStatus
    var updatedAt: Date
    var needsUserAction: Bool
    var activeTurnID: String?

    init(id: String, title: String, status: TaskStatus, updatedAt: Date = Date(), needsUserAction: Bool = false, activeTurnID: String? = nil) {
        self.id = id
        self.title = title
        self.status = status
        self.updatedAt = updatedAt
        self.needsUserAction = needsUserAction
        self.activeTurnID = activeTurnID
    }

    enum CodingKeys: String, CodingKey {
        case id
        case title
        case status
        case updatedAt = "updated_at"
        case needsUserAction = "needs_user_action"
        case activeTurnID = "active_turn_id"
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        id = try container.decode(String.self, forKey: .id)
        title = try container.decode(String.self, forKey: .title)
        status = try container.decode(TaskStatus.self, forKey: .status)
        updatedAt = try container.decode(Date.self, forKey: .updatedAt)
        needsUserAction = try container.decode(Bool.self, forKey: .needsUserAction)
        activeTurnID = try container.decodeIfPresent(String.self, forKey: .activeTurnID)
    }

    func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(id, forKey: .id)
        try container.encode(title, forKey: .title)
        try container.encode(status, forKey: .status)
        try container.encode(updatedAt, forKey: .updatedAt)
        try container.encode(needsUserAction, forKey: .needsUserAction)
        try container.encode(activeTurnID, forKey: .activeTurnID)
    }
}

enum MessageRole: String, Codable, Sendable {
    case user
    case assistant
    case system
}

struct ConversationMessage: Codable, Equatable, Identifiable, Sendable {
    let id: String
    let role: MessageRole
    let text: String
    let createdAt: Date

    init(id: String = UUID().uuidString, role: MessageRole, text: String, createdAt: Date = Date()) {
        self.id = id
        self.role = role
        self.text = text
        self.createdAt = createdAt
    }

    enum CodingKeys: String, CodingKey {
        case id
        case role
        case text
        case createdAt = "created_at"
    }
}

enum ApprovalImpact: String, Codable, Sendable {
    case low
    case medium
    case high

    var label: String {
        switch self {
        case .low: return "低影响"
        case .medium: return "中影响"
        case .high: return "高影响"
        }
    }
}

struct ApprovalRequest: Codable, Equatable, Identifiable, Sendable {
    let id: String
    let summary: String
    let impact: ApprovalImpact
}
