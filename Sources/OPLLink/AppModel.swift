import SwiftUI
import Observation
import LinkCore
import UniformTypeIdentifiers
import os

@MainActor @Observable
final class AppModel {
    var connections: [Connection] = []
    var selectedConnectionID: String?
    var projection = SessionProjection()
    var selection: String?
    var search = ""
    var showArchived = false
    var demo = false
    var connecting = false
    var sending = false
    var reconnecting = false
    var error: String?
    var operationUncertain = false
    var capabilities: Set<String> = []
    var attachments: [Attachment] = []
    var models: [JSONValue] = []
    var selectedModel = ""
    var reasoningEffort = ""
    var pendingRequest: PendingRequest?
    var preferences = LocalPreferences.load()
    var connectionSheet = false
    var pairingInput = ""
    private var api: LinkAPI?
    private var composerEpoch = UUID()
    private var activeSendID: UUID?
    private var streamTask: Task<Void, Never>?
    private var generation: UUID { projection.epoch }
    private var snapshotRefreshTask: Task<Void, Never>?
    private var snapshotDirty = false
    private var suspended = false
    private let vault = DeviceVault()
    private let connectionLog = Logger(subsystem: "com.onepersonlab.link", category: "Connection")
    var connection: Connection? { connections.first { $0.id == selectedConnectionID } }
    var deviceName: String { demo ? "演示 MacBook Pro" : connection?.name ?? "尚未连接" }
    var online: Bool { demo || projection.isSynchronized }
    var canSend: Bool { online && !sending && !operationUncertain && (!draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !attachments.isEmpty) }
    var selectedConversation: Conversation? { projection.selected }
    var supportedReasoningEfforts: [JSONValue] {
        let entry = models.first { item in
            if selectedModel.isEmpty { return item["isDefault"].bool == true }
            return (item["id"].string ?? item["model"].string) == selectedModel
        }
        return (entry?["supportedReasoningEfforts"].array ?? []).filter { value in
            !(value["reasoningEffort"].string ?? value["effort"].string ?? value.string ?? "").isEmpty
        }
    }
    var currentRequests: [PendingRequest] { projection.requests.filter { $0.threadID == selection } }
    var draftKey: String { "\(selectedConnectionID ?? "demo"):\(selection ?? "new")" }
    var draft: String {
        get { preferences.drafts[draftKey] ?? "" }
        set { preferences.drafts[draftKey] = newValue; preferences.save() }
    }
    var groups: [WorkspaceGroup] {
        let visible = projection.conversations.filter {
            $0.archived == showArchived && (search.isEmpty || $0.title.localizedCaseInsensitiveContains(search) || $0.preview.localizedCaseInsensitiveContains(search))
        }
        let grouped = Dictionary(grouping: visible, by: \.workspace)
        return grouped.keys.sorted().map { key in
            WorkspaceGroup(workspace: key, conversations: grouped[key]!.sorted { a, b in
                 let ap = isPinned(a.id), bp = isPinned(b.id)
                 return ap == bp ? a.updatedAt > b.updatedAt : ap
             })
        }
    }
    init() {
        do { connections = try vault.load(); selectedConnectionID = connections.first?.id }
        catch { self.error = error.localizedDescription }
    }
    func start() async {
        #if DEBUG
        let env = ProcessInfo.processInfo.environment
        if ProcessInfo.processInfo.arguments.contains("--demo") || env["OPL_LINK_DEMO"] == "1" { loadDemo(); return }
        if let raw = env["OPL_LINK_PAIRING_URL"], !raw.isEmpty { await pair(raw); return }
        #endif
        if selectedConnectionID != nil { await connectSelected() }
    }
    func pair(_ raw: String) async {
        guard !connecting else { return }
        connecting = true; error = nil
        do {
            #if DEBUG
            let allowLoopback = ProcessInfo.processInfo.environment["OPL_LINK_ALLOW_LOOPBACK_HTTP"] == "1"
            #else
            let allowLoopback = false
            #endif
            let pair = try PairingLink(raw, allowLoopbackHTTP: allowLoopback)
            let client = LinkAPI(endpoint: pair.endpoint)
            let connection = try await client.claim(code: pair.code, deviceName: UIDevice.current.name)
            var updated = connections.filter { $0.hostID != connection.hostID || $0.endpoint != connection.endpoint }
            updated.append(connection)
            do { try vault.save(updated) }
            catch {
                let persistenceError = error
                try? await LinkAPI(endpoint: pair.endpoint, token: connection.token).disconnect()
                throw persistenceError
            }
            connections = updated; selectedConnectionID = connection.id; selection = nil; attachments = []; selectedModel = ""; reasoningEffort = ""; connectionSheet = false; pairingInput = ""
            connecting = false
            await connectSelected()
        } catch { self.error = error.localizedDescription; connecting = false }
    }
    func selectDevice(_ id: String) async {
        guard id != selectedConnectionID || demo else { return }
        selectedConnectionID = id; selection = nil; attachments = []; selectedModel = ""; reasoningEffort = ""; await connectSelected()
    }
    func connectSelected() async {
        streamTask?.cancel(); snapshotRefreshTask?.cancel(); snapshotRefreshTask = nil; snapshotDirty = false
        demo = false; projection = SessionProjection(); pendingRequest = nil; resetComposerOperation(); let current = generation
        operationUncertain = false; sending = false; error = nil; models = []; capabilities = []
        guard let connection else { return }
        let client = LinkAPI(endpoint: connection.endpoint, token: connection.token); api = client
        connecting = true
        do {
            let bootstrap = try await client.bootstrap()
            guard generation == current else { return }
            capabilities = Set(bootstrap["capabilities"].array.compactMap(\.string))
            try await refresh(using: client, generation: current)
            if capabilities.contains("readCodexModels") {
                let result = try await client.invoke("readCodexModels")
                guard isCurrent(current, client) else { return }
                models = result["data"].array.isEmpty ? result["models"].array : result["data"].array
            }
            guard isCurrent(current, client) else { return }
            connecting = false
            beginStream(client, generation: current)
        } catch { guard isCurrent(current, client) else { return }; logFailure("setup", error); connecting = false; self.error = error.localizedDescription }
    }
    private func beginStream(_ client: LinkAPI, generation current: UUID) {
        streamTask = Task { [weak self] in
            var delay: UInt64 = 1
            while !Task.isCancelled {
                guard let self, self.generation == current else { return }
                do {
                    for try await event in await client.events() {
                        guard self.generation == current else { return }
                        if event.method == "host/ready" {
                            try await self.refresh(using: client, generation: current)
                            guard self.isCurrent(current, client), !Task.isCancelled else { return }
                            self.projection.isSynchronized = true; self.reconnecting = false; delay = 1
                            self.connectionLog.notice("SSE canonical ready")
                        } else {
                            self.projection.apply(event)
                            if self.projection.needsThreadRefresh || ["thread/started", "thread/archived", "thread/unarchived", "codex/server-requests-cleared"].contains(event.method) {
                                self.scheduleCanonicalRefresh(client, generation: current)
                            }
                        }
                    }
                } catch {
                    if Task.isCancelled || !self.isCurrent(current, client) { return }
                    self.logFailure("stream", error)
                    if case LinkError.server(401, _, _) = error { self.error = error.localizedDescription; self.projection.disconnected(); return }
                }
                guard self.generation == current else { return }
                self.projection.disconnected(); self.reconnecting = true
                try? await Task.sleep(for: .seconds(delay)); delay = min(delay * 2, 20)
            }
        }
    }
    private func isCurrent(_ epoch: UUID, _ client: LinkAPI) -> Bool { generation == epoch && api === client && !demo }
    private func scheduleCanonicalRefresh(_ client: LinkAPI, generation current: UUID) {
        snapshotDirty = true
        guard snapshotRefreshTask == nil else { return }
        snapshotRefreshTask = Task { [weak self] in
            guard let self else { return }
            while self.snapshotDirty && !Task.isCancelled && self.isCurrent(current, client) {
                self.snapshotDirty = false
                try? await Task.sleep(for: .milliseconds(350))
                guard !Task.isCancelled, self.isCurrent(current, client) else { return }
                do { try await self.refresh(using: client, generation: current) }
                catch { if !Task.isCancelled, self.isCurrent(current, client) { self.logFailure("snapshot", error); self.projection.disconnected() } }
            }
            if self.isCurrent(current, client) { self.snapshotRefreshTask = nil }
        }
    }
    private func refresh(using client: LinkAPI, generation current: UUID) async throws {
        guard isCurrent(current, client) else { return }
        let directory = try await client.invoke("listThreads", .object(["archived": .bool(showArchived)]))
        guard isCurrent(current, client) else { return }
        let requests = try await client.invoke("listPendingServerRequests")
        guard isCurrent(current, client) else { return }
        projection.replaceDirectory(directory, epoch: current); projection.replaceRequests(requests, epoch: current)
        if let selection {
            let value = try await client.invoke("readThread", .object(["threadId": .string(selection), "includeTurns": .bool(true)]))
            guard isCurrent(current, client), self.selection == selection else { return }
            try projection.replaceThread(value, epoch: current)
        }
    }
    func refresh() async {
        if demo { return }
        guard let api else { return }; let current = generation
        do { try await refresh(using: api, generation: current) }
        catch { if isCurrent(current, api) { self.error = error.localizedDescription } }
    }
    func open(_ id: String) async {
        guard selection != id else { return }
        selection = id; pendingRequest = nil; resetComposerOperation(); attachments = []; operationUncertain = false; selectedModel = ""; reasoningEffort = ""
        if demo { projection.selected = projection.conversations.first { $0.id == id }; return }
        projection.selected = projection.conversations.first { $0.id == id }
        guard let api else { return }; let current = generation
        do {
            let value = try await api.invoke("readThread", .object(["threadId": .string(id), "includeTurns": .bool(true)]))
            guard isCurrent(current, api), selection == id else { return }; try projection.replaceThread(value, epoch: current)
        } catch { if isCurrent(current, api), selection == id { self.error = error.localizedDescription } }
    }
    private func resetComposerOperation() { composerEpoch = UUID(); activeSendID = nil; sending = false }
    func newConversation() { selection = nil; pendingRequest = nil; resetComposerOperation(); projection.selected = nil; attachments = []; operationUncertain = false; selectedModel = ""; reasoningEffort = "" }
    func openRequest(_ request: PendingRequest, afterDismissal: Bool = false) async {
        let epoch = generation, deviceID = selectedConnectionID
        guard projection.owns(request), let thread = request.threadID else { return }
        await open(thread)
        if afterDismissal { try? await Task.sleep(for: .milliseconds(300)) }
        guard generation == epoch, selectedConnectionID == deviceID, selection == thread, projection.owns(request) else { return }
        pendingRequest = request
    }
    func send(steer: Bool = false) async {
        guard canSend else { return }
        if demo { error = "这是演示模式。连接电脑后可以发送消息和附件。"; return }
        guard let api else { return }
        let submitted = draft, key = draftKey, originSelection = selection, current = generation
        let composer = composerEpoch, sendID = UUID(), submittedIDs = Set(attachments.map(\.id))
        let submittedModel = selectedModel, submittedEffort = reasoningEffort
        var payload: [String: JSONValue] = ["prompt": .string(submitted)]
        if let selection { payload["threadId"] = .string(selection) }
        if !steer && !submittedModel.isEmpty { payload["model"] = .string(submittedModel) }
        if !steer && !submittedEffort.isEmpty { payload["reasoningEffort"] = .string(submittedEffort) }
        if !attachments.isEmpty { payload["attachments"] = .array(attachments.map(\.wire)) }
        if steer, let turnID = selectedConversation?.activeTurnID { payload["expectedTurnId"] = .string(turnID) }
        sending = true; activeSendID = sendID; error = nil
        do {
            let result = try await api.invoke(steer ? "steerTurn" : "startTurn", .object(payload))
            guard isCurrent(current, api) else { return }
            // Clear only the accepted snapshot. The user may already be typing another message.
            if preferences.drafts[key] == submitted { preferences.drafts[key] = "" }
            let stillEditingOrigin = composerEpoch == composer && selection == originSelection
            if stillEditingOrigin {
                attachments.removeAll { submittedIDs.contains($0.id) }
                if let threadID = result["threadId"].string {
                    if originSelection == nil {
                        let remaining = preferences.drafts[key] ?? ""
                        selection = threadID
                        if !remaining.isEmpty { preferences.drafts[draftKey] = remaining; preferences.drafts[key] = "" }
                    }
                    if let id = result["turnId"].string {
                        let empty: JSONValue = .object(["id": .string(threadID), "title": .string(submitted), "turns": .array([.object(["id": .string(id), "status": .string("inProgress"), "items": .array([])])])])
                        if projection.selected?.id != threadID { try projection.replaceThread(empty) }
                        projection.selected?.activeTurnID = id; projection.selected?.state = .running
                    }
                }
                if selectedModel == submittedModel { selectedModel = "" }
                if reasoningEffort == submittedEffort { reasoningEffort = "" }
                if activeSendID == sendID { activeSendID = nil; sending = false }
            }
            preferences.save()
            await refresh()
        } catch {
            guard isCurrent(current, api), composerEpoch == composer, selection == originSelection else { return }
            if activeSendID == sendID { activeSendID = nil; sending = false }
            if let failure = error as? LinkError, case .server(let status, _, _) = failure, status < 500 {
                self.error = error.localizedDescription
            } else {
                operationUncertain = true; self.error = LinkError.unknownOutcome.localizedDescription
                do { try await refresh(using: api, generation: current) } catch { }
            }
        }
    }
    func acknowledgeUncertain() { operationUncertain = false; error = nil }
    func stopTurn() async {
        guard online, let id = selection, let turnID = selectedConversation?.activeTurnID, let api else { return }
        let current = generation
        do { _ = try await api.invoke("interruptTurn", .object(["threadId": .string(id), "turnId": .string(turnID)])); if isCurrent(current, api) { await refresh() } }
        catch { if isCurrent(current, api) { self.error = error.localizedDescription } }
    }
    func respond(_ request: PendingRequest, payload: JSONValue) async -> Bool {
        guard online, let api, !demo else { error = demo ? "演示请求不会发给电脑。" : LinkError.disconnected.localizedDescription; return false }
        guard projection.owns(request), request.threadID == selection, payload["id"] == request.wireID else { error = "这条请求已变化，请重新读取后处理。"; pendingRequest = nil; return false }
        let current = generation
        do {
            _ = try await api.invoke("respondToServerRequest", payload)
            guard isCurrent(current, api) else { return false }
            projection.requests.removeAll { $0 == request }
            if pendingRequest == request { pendingRequest = nil }
            await refresh(); return true
        } catch { if isCurrent(current, api), selection == request.threadID { self.error = error.localizedDescription }; return false }
    }
    func archive(_ conversation: Conversation) async {
        guard online, let api, !demo else { return }
        let current = generation
        do {
            _ = try await api.invoke("setArchived", .object(["threadId": .string(conversation.id), "archived": .bool(!conversation.archived), "confirmed": .bool(true)]))
            guard isCurrent(current, api) else { return }
            if selection == conversation.id { newConversation() }; await refresh()
        } catch { if isCurrent(current, api) { self.error = error.localizedDescription } }
    }
    func rename(_ conversation: Conversation, to name: String) async {
        guard online, let api, !demo else { return }
        let current = generation
        do { _ = try await api.invoke("renameThread", .object(["threadId": .string(conversation.id), "name": .string(name)])); if isCurrent(current, api) { await refresh() } }
        catch { if isCurrent(current, api) { self.error = error.localizedDescription } }
    }
    func isPinned(_ id: String) -> Bool { preferences.pins.contains("\(selectedConnectionID ?? "demo"):\(id)") }
    func togglePin(_ id: String) {
        let key = "\(selectedConnectionID ?? "demo"):\(id)"
        if preferences.pins.contains(key) { preferences.pins.remove(key) } else { preferences.pins.insert(key) }; preferences.save()
    }
    func addAttachment(name: String, mimeType: String, data: Data) {
        do { guard attachments.count < 5 else { throw LinkError.oversizedFile }; attachments.append(try Attachment(name: name, mimeType: mimeType, data: data)) }
        catch { self.error = error.localizedDescription }
    }
    func files(threadID: String, path: String) async throws -> [WorkspaceEntry] {
        guard let api, !demo else { return [] }
        let current = generation
        let result = try await api.invoke("listThreadWorkspace", .object(["threadId": .string(threadID), "relativePath": .string(path)]))
        guard isCurrent(current, api) else { throw CancellationError() }
        return result["entries"].array.compactMap(WorkspaceEntry.init)
    }
    func download(threadID: String, artifact: ArtifactReference) async throws -> URL {
        guard let api, online, !demo else { throw LinkError.disconnected }
        let current = generation
        let downloaded = try await api.download(threadID: threadID, relativePath: artifact.relativePath)
        guard isCurrent(current, api) else { try? FileManager.default.removeItem(at: downloaded); throw CancellationError() }
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent("LinkPreview-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        let path = directory.appendingPathComponent(artifact.name)
        try FileManager.default.moveItem(at: downloaded, to: path)
        try FileManager.default.setAttributes([.protectionKey: FileProtectionType.complete], ofItemAtPath: path.path)
        return path
    }
    func disconnectSelected() async {
        guard let connection = connection, let api else { return }
        let current = generation
        do {
            try await api.disconnect()
            guard isCurrent(current, api) else { return }
            let remaining = connections.filter { $0.id != connection.id }; try vault.save(remaining); connections = remaining
            streamTask?.cancel(); selectedConnectionID = remaining.first?.id; selection = nil; projection = SessionProjection()
            await connectSelected()
        } catch { if isCurrent(current, api) { self.error = "未能在电脑上撤销连接。\(error.localizedDescription)" } }
    }
    private func logFailure(_ phase: String, _ error: Error) {
        if case let LinkError.server(status, code, _) = error { connectionLog.error("Connection \(phase, privacy: .public): HTTP \(status, privacy: .public) code \(code, privacy: .public)") }
        else { let failure = error as NSError; connectionLog.error("Connection \(phase, privacy: .public): \(failure.domain, privacy: .public) \(failure.code, privacy: .public)") }
    }
    func suspend() { pendingRequest = nil; if !demo { suspended = true; connectionLog.notice("Scene suspended"); streamTask?.cancel(); snapshotRefreshTask?.cancel(); snapshotRefreshTask = nil; projection.disconnected() } }
    func resume() async {
        guard suspended else { return }
        suspended = false
        if !demo, connection != nil { await connectSelected() }
    }
    func loadDemo() {
        streamTask?.cancel(); snapshotRefreshTask?.cancel(); snapshotRefreshTask = nil; snapshotDirty = false; demo = true; selection = nil; selectedConnectionID = nil
        projection = DemoContent.projection(); pendingRequest = nil; resetComposerOperation(); capabilities = Set(["startTurn", "listThreadWorkspace", "readCodexModels"]); models = []
        error = nil; connecting = false; attachments = []
    }
}
