import SwiftUI
import Observation
import LinkCore
import UniformTypeIdentifiers
import os

@MainActor @Observable
final class HostSession {
    let viewID = UUID()
    private(set) var connection: Connection?
    private(set) var needsAuthorization = false
    var projection = SessionProjection()
    var selection: String?
    var showArchived = false
    var demo = false
    var connecting = false
    var sending = false
    var reconnecting = false
    var error: String?
    private(set) var threadReadError: String?
    var loadingThread: Bool { threadReadTask != nil }
    var operationUncertain: Bool {
        get { preferences.uncertainOperations?.contains(draftKey) == true }
        set {
            if newValue { markUncertain(draftKey) }
            else { preferences.uncertainOperations?.remove(draftKey); verifiedUncertain.remove(draftKey); preferences.save() }
        }
    }
    var canAcknowledgeUncertain: Bool { online && verifiedUncertain.contains(draftKey) }
    var capabilities: Set<String> = []
    var attachments: [Attachment] = []
    var phoneContext: PhoneCapabilityContext?
    var phoneCapabilityRunning = false
    var models: [JSONValue] = []
    var selectedModel = ""
    var reasoningEffort = ""
    var pendingRequest: PendingRequest?
    private let storage: LinkPreferences
    private var preferences: LocalPreferences {
        get { storage.value }
        set { storage.value = newValue }
    }
    var transportEvidence: RemoteTransportEvidence?
    var transportUsage: TransportUsage { preferences.transportUsage ?? TransportUsage() }
    private var samplingTransport = false
    private var api: LinkAPI?
    private var composerEpoch = UUID()
    private var activeSendID: UUID?
    private var streamTask: Task<Void, Never>?
    private var modelRefreshTask: Task<Void, Never>?
    private var generation: UUID { projection.epoch }
    private var snapshotRefreshTask: Task<Void, Never>?
    private var snapshotDirty = false
    private var selectionEpoch = UUID()
    private var threadReadTask: Task<Bool, Error>?
    private(set) var suspended = false
    private var ownerConnectionID: String?
    private var verifiedUncertain: Set<String> = []
    private var defaultWorkspace: String?
    private var connectionAttempt = UUID()
    private var inFlightMutations: [UUID: String] = [:]
    private let phoneCapabilities = PhoneCapabilityBroker()
    private let connectionLog = Logger(subsystem: "com.onepersonlab.link", category: "Connection")
    var deviceName: String { connection?.displayName ?? (demo ? "演示 MacBook Pro" : "尚未连接") }
    var connectionStatus: String {
        if demo { return "示例数据，未连接电脑" }
        if online { return "已连接" }
        if connecting { return "正在连接…" }
        if reconnecting { return "正在重新连接…" }
        return "尚未连接"
    }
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
    private var ownerPreferenceKey: String { connection?.remote?.accountKey ?? connection?.id ?? "demo" }
    var draftKey: String { "\(ownerPreferenceKey):\(selection ?? "new")" }
    var draft: String {
        get { preferences.drafts[draftKey] ?? "" }
        set { preferences.drafts[draftKey] = newValue; preferences.save() }
    }
    func groups(matching search: String) -> [WorkspaceGroup] {
        let visible = projection.conversations.filter {
            $0.archived == showArchived && (search.isEmpty || $0.title.localizedCaseInsensitiveContains(search) || $0.preview.localizedCaseInsensitiveContains(search))
        }
        return WorkspaceGroup.grouped(visible, pinned: Set(visible.filter { isPinned($0.id) }.map(\.id)))
    }
    private let vault = DeviceVault()
    private var closing: Task<Void, Never>?

    init(connection: Connection? = nil, storage: LinkPreferences, showArchived: Bool = false) {
        self.connection = connection
        self.storage = storage
        self.showArchived = showArchived
    }

    func setConnection(_ value: Connection) {
        connection = value
        needsAuthorization = false
    }

    func reconnect() async {
        suspend()
        await resume()
    }

    func stop() async {
        suspend()
        await closing?.value
    }

    func revoke() async throws {
        guard let api, online else { throw LinkError.disconnected }
        try await api.disconnect()
        await stop()
    }

    func connectSelected() async {
        guard !suspended else { return }
        guard !connecting, !needsAuthorization else { return }
        let attempt = UUID(); connectionAttempt = attempt
        for key in inFlightMutations.values { markUncertain(key) }
        streamTask?.cancel(); modelRefreshTask?.cancel(); snapshotRefreshTask?.cancel(); snapshotRefreshTask = nil; snapshotDirty = false
        projection.disconnected()
        connecting = connection != nil
        if sending { markUncertain(draftKey) }
        let oldClient = api
        api = nil; transportEvidence = nil
        resetThreadRead()
        pendingRequest = nil
        await oldClient?.close()
        await closing?.value
        guard connectionAttempt == attempt, !suspended else { return }
        let restoreReading = !demo && ownerConnectionID == connection?.id
        demo = false; projection = restoreReading ? SessionProjection(restoring: projection) : SessionProjection()
        ownerConnectionID = connection?.id
        resetComposerOperation(); let current = generation
        sending = false; error = operationUncertain ? LinkError.unknownOutcome.localizedDescription : nil; models = []; capabilities = []
        guard let connection else { return }
        let client = LinkAPI(connection: connection, store: vault); api = client
        connecting = true
        do {
            let bootstrap = try await client.bootstrap()
            guard isCurrent(current, client), !Task.isCancelled else { return }
            applyBootstrap(bootstrap)
            beginStream(client, generation: current)
        } catch {
            guard isCurrent(current, client) else { return }
            if await detachRejectedGatewayConnection(error) { return }
            logFailure("setup", error); connecting = false; self.error = error.localizedDescription
            reconnecting = !terminalConnectionError(error)
            if reconnecting { beginStream(client, generation: current, bootstrapRequired: true) }
        }
    }
    private func applyBootstrap(_ bootstrap: JSONValue) {
        capabilities = Set(bootstrap["capabilities"].array.compactMap(\.string))
        defaultWorkspace = bootstrap["cwd"].string ?? bootstrap["workspace"]["cwd"].string ?? bootstrap["host"]["cwd"].string
        connection = connection?.updatingHostName(from: bootstrap)
    }
    private func refreshModels(_ client: LinkAPI, generation current: UUID) {
        modelRefreshTask?.cancel()
        guard capabilities.contains("readCodexModels") else { return }
        modelRefreshTask = Task { [weak self] in
            do {
                let result = try await client.invoke("readCodexModels")
                guard let self, self.isCurrent(current, client), !Task.isCancelled else { return }
                self.models = result["data"].array.isEmpty ? result["models"].array : result["data"].array
            } catch {
                if !Task.isCancelled { self?.logFailure("model catalog", error) }
            }
        }
    }
    private func terminalConnectionError(_ error: Error) -> Bool {
        if case LinkError.server(let status, _, _) = error, status == 401 || status == 403 { return true }
        return [LinkError.identityChanged, .invalidPairingLink, .insecureEndpoint, .invalidEndpoint].contains(error as? LinkError ?? .disconnected)
    }
    private func detachRejectedGatewayConnection(_ failure: Error) async -> Bool {
        guard connection?.gatewayAccountID != nil, terminalConnectionError(failure) else { return false }
        needsAuthorization = true
        error = failure.localizedDescription
        suspend()
        projection = SessionProjection()
        selection = nil
        await closing?.value
        return true
    }
    private func beginStream(_ client: LinkAPI, generation current: UUID, bootstrapRequired: Bool = false) {
        streamTask = Task { [weak self] in
            var delay: UInt64 = 1
            var needsBootstrap = bootstrapRequired
            while !Task.isCancelled {
                guard let self, self.generation == current else { return }
                do {
                    if needsBootstrap {
                        let bootstrap = try await client.bootstrap()
                        guard self.isCurrent(current, client), !Task.isCancelled else { return }
                        self.applyBootstrap(bootstrap)
                    }
                    guard self.isCurrent(current, client), !Task.isCancelled else { return }
                    for try await event in await client.events() {
                        guard self.isCurrent(current, client), !Task.isCancelled else { return }
                        if event.method == "host/ready" {
                            try await self.refresh(using: client, generation: current)
                            guard self.isCurrent(current, client), !Task.isCancelled else { return }
                            self.projection.isSynchronized = true; self.connecting = false; self.reconnecting = false; delay = 1
                            if !self.operationUncertain { self.error = nil }
                            self.connectionLog.notice("SSE canonical ready")
                            self.refreshModels(client, generation: current)
                        } else {
                            self.projection.apply(event)
                            if self.projection.needsThreadRefresh || ["thread/started", "thread/archived", "thread/unarchived", "codex/server-requests-cleared"].contains(event.method) {
                                self.scheduleCanonicalRefresh(client, generation: current)
                            }
                        }
                    }
                } catch {
                    if Task.isCancelled || !self.isCurrent(current, client) { return }
                    if await self.detachRejectedGatewayConnection(error) { return }
                    self.logFailure("stream", error)
                    self.error = error.localizedDescription
                    if self.terminalConnectionError(error) { self.projection.disconnected(); self.connecting = false; self.reconnecting = false; return }
                }
                guard self.isCurrent(current, client), !Task.isCancelled else { return }
                self.modelRefreshTask?.cancel()
                self.projection.disconnected(); self.connecting = false; self.reconnecting = true
                needsBootstrap = true
                try? await Task.sleep(for: .seconds(delay)); delay = min(delay * 2, 20)
            }
        }
    }
    private func isCurrent(_ epoch: UUID, _ client: LinkAPI) -> Bool { generation == epoch && api === client && !demo && !suspended }
    func sampleTransport() async {
        guard !samplingTransport, !demo, let client = api else { return }
        samplingTransport = true; defer { samplingTransport = false }
        let current = generation
        guard let sample = await client.transportUsageSample(), isCurrent(current, client) else { return }
        transportEvidence = sample.evidence
        var usage = transportUsage; usage.record(sample); preferences.transportUsage = usage; preferences.save()
    }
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
                catch {
                    guard !Task.isCancelled, self.isCurrent(current, client) else { return }
                    self.logFailure("snapshot", error)
                    if self.terminalConnectionError(error) {
                        if await self.detachRejectedGatewayConnection(error) { return }
                        self.projection.disconnected(); self.reconnecting = false
                        self.error = error.localizedDescription
                        self.streamTask?.cancel()
                        break
                    }
                    self.snapshotDirty = true
                    do { try await Task.sleep(for: .seconds(2)) } catch { return }
                }
            }
            if self.isCurrent(current, client) { self.snapshotRefreshTask = nil }
        }
    }
    private func refresh(using client: LinkAPI, generation current: UUID) async throws {
        // A refresh triggered by a new event needs a snapshot taken after that event.
        if let threadReadTask { _ = await threadReadTask.result }
        guard isCurrent(current, client), !Task.isCancelled else { return }
        let archived = showArchived
        let directory = try await client.invoke("listThreads", .object(["archived": .bool(archived)]))
        guard isCurrent(current, client), archived == showArchived else { return }
        let requests = try await client.invoke("listPendingServerRequests")
        guard isCurrent(current, client), archived == showArchived else { return }
        projection.replaceDirectory(directory, epoch: current); projection.replaceRequests(requests, epoch: current)
        if let selection {
            guard try await readSelectedThread(selection, using: client, generation: current) else { return }
        }
        if operationUncertain { verifiedUncertain.insert(draftKey) }
    }
    func refresh() async {
        if demo { return }
        guard let api else { return }; let current = generation
        do { try await refresh(using: api, generation: current) }
        catch { if isCurrent(current, api) { self.error = error.localizedDescription } }
    }
    func open(_ id: String) async {
        guard selection != id else { return }
        if sending { markUncertain(draftKey) }
        selection = id; resetThreadRead()
        pendingRequest = nil; resetComposerOperation(); attachments = []; phoneContext = nil; selectedModel = ""; reasoningEffort = ""
        projection.selected = projection.conversations.first { $0.id == id }
        await retryThreadRead()
    }
    func retryThreadRead() async {
        guard let id = selection, let api, !demo else { return }
        let current = generation
        let selectedEpoch = selectionEpoch
        do { _ = try await readSelectedThread(id, using: api, generation: current) }
        catch {
            if isCurrent(current, api), selectionEpoch == selectedEpoch, !Task.isCancelled {
                threadReadError = error.localizedDescription
            }
        }
    }
    private func readSelectedThread(_ id: String, using client: LinkAPI, generation current: UUID) async throws -> Bool {
        guard isCurrent(current, client), selection == id, !Task.isCancelled else { return false }
        if let threadReadTask { return try await threadReadTask.value }
        let selectedEpoch = selectionEpoch
        let read = Task {
            defer { if selectionEpoch == selectedEpoch { threadReadTask = nil } }
            do {
                let value = try await client.invoke("readThread", .object(["threadId": .string(id), "includeTurns": .bool(true)]))
                guard isCurrent(current, client), selectionEpoch == selectedEpoch, !Task.isCancelled else { return false }
                try projection.replaceThread(value, epoch: current)
                threadReadError = nil
                return true
            } catch {
                guard isCurrent(current, client), selectionEpoch == selectedEpoch, !Task.isCancelled else { return false }
                guard (error as? LinkError) == .invalidResponse else { throw error }
                threadReadError = "这条对话暂时无法读取，请重试或在电脑上查看。"
                return false
            }
        }
        threadReadTask = read
        return try await read.value
    }
    private func resetThreadRead() {
        selectionEpoch = UUID()
        threadReadTask?.cancel()
        threadReadTask = nil
        threadReadError = nil
    }
    private func resetComposerOperation() { composerEpoch = UUID(); activeSendID = nil; sending = false }
    func newConversation() {
        if sending { markUncertain(draftKey) }
        selection = nil; resetThreadRead()
        pendingRequest = nil; resetComposerOperation(); projection.selected = nil; attachments = []; phoneContext = nil; selectedModel = ""; reasoningEffort = ""
    }
    func openRequest(_ request: PendingRequest, afterDismissal: Bool = false) async {
        let epoch = generation, deviceID = connection?.id
        guard projection.owns(request), let thread = request.threadID else { return }
        await open(thread)
        if afterDismissal { try? await Task.sleep(for: .milliseconds(300)) }
        guard generation == epoch, connection?.id == deviceID, selection == thread, projection.owns(request) else { return }
        pendingRequest = request
    }
    func send(steer: Bool = false) async {
        guard canSend else { return }
        if demo { error = "这是演示模式。连接电脑后可以发送消息和附件。"; return }
        guard let api else { return }
        let submitted = draft, key = draftKey, originSelection = selection, current = generation
        let composer = composerEpoch, sendID = UUID(), submittedIDs = Set(attachments.map(\.id))
        let submittedModel = selectedModel, submittedEffort = reasoningEffort
        let contextText = phoneContext.map { "\n\n[OPL Link 手机能力，仅本次请求使用]\n\($0.text)\n[/OPL Link 手机能力]" } ?? ""
        var payload: [String: JSONValue] = ["prompt": .string(submitted + contextText)]
        if let selection { payload["threadId"] = .string(selection) }
        if !steer && !submittedModel.isEmpty { payload["model"] = .string(submittedModel) }
        if !steer && !submittedEffort.isEmpty { payload["reasoningEffort"] = .string(submittedEffort) }
        if steer, let turnID = selectedConversation?.activeTurnID { payload["expectedTurnId"] = .string(turnID) }
        sending = true; activeSendID = sendID; error = nil
        var businessStarted = false
        do {
            var uploaded: [JSONValue] = []
            for attachment in attachments.filter({ submittedIDs.contains($0.id) }) {
                let reference = try await api.upload(attachment, threadID: originSelection, cwd: selectedConversation?.workspace ?? defaultWorkspace, requestID: UUID().uuidString)
                guard isCurrent(current, api), composerEpoch == composer, selection == originSelection else { return }
                uploaded.append(reference)
            }
            if !uploaded.isEmpty { payload["attachments"] = .array(uploaded) }
            businessStarted = true
            let result = try await performMutation(api, method: steer ? "steerTurn" : "startTurn", payload: .object(payload), threadID: originSelection)
            Task { for reference in uploaded { if let id = reference["uploadId"].string { try? await api.removeUpload(id) } } }
            guard isCurrent(current, api) else { return }
            // Clear only the accepted snapshot. The user may already be typing another message.
            if preferences.drafts[key] == submitted { preferences.drafts[key] = "" }
            let stillEditingOrigin = composerEpoch == composer && selection == originSelection
            if stillEditingOrigin {
                attachments.removeAll { submittedIDs.contains($0.id) }
                phoneContext = nil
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
            if !businessStarted {
                self.error = error.localizedDescription
            } else if let failure = error as? LinkError, case .server(let status, _, _) = failure, status < 500 {
                self.error = error.localizedDescription
            } else {
                operationUncertain = true; self.error = LinkError.unknownOutcome.localizedDescription
                do { try await refresh(using: api, generation: current) } catch { }
            }
        }
    }
    private func markUncertain(_ key: String) {
        var values = preferences.uncertainOperations ?? []; values.insert(key); preferences.uncertainOperations = values
        verifiedUncertain.remove(key); preferences.save()
    }
    private func performMutation(_ client: LinkAPI, method: String, payload: JSONValue, threadID: String? = nil) async throws -> JSONValue {
        let operation = UUID(), key = "\(ownerPreferenceKey):\(threadID ?? payload["threadId"].string ?? selection ?? "new")"
        inFlightMutations[operation] = key
        defer { inFlightMutations.removeValue(forKey: operation) }
        do { return try await client.invoke(method, payload) }
        catch {
            if case LinkError.server(let status, _, _) = error, status < 500 { }
            else { markUncertain(key) }
            throw error
        }
    }
    func acknowledgeUncertain() { guard canAcknowledgeUncertain else { return }; operationUncertain = false; error = nil }
    func stopTurn() async {
        guard online, !operationUncertain, let id = selection, let turnID = selectedConversation?.activeTurnID, let api else { return }
        let current = generation
        do { _ = try await performMutation(api, method: "interruptTurn", payload: .object(["threadId": .string(id), "turnId": .string(turnID)])); if isCurrent(current, api) { await refresh() } }
        catch { if isCurrent(current, api) { self.error = operationUncertain ? LinkError.unknownOutcome.localizedDescription : error.localizedDescription; await refresh() } }
    }
    func respond(_ request: PendingRequest, payload: JSONValue) async -> Bool {
        guard online, !operationUncertain, let api, !demo else { error = demo ? "演示请求不会发给电脑。" : LinkError.disconnected.localizedDescription; return false }
        guard projection.owns(request), request.threadID == selection, payload["id"] == request.wireID else { error = "这条请求已变化，请重新读取后处理。"; pendingRequest = nil; return false }
        let current = generation
        do {
            _ = try await performMutation(api, method: "respondToServerRequest", payload: payload, threadID: request.threadID)
            guard isCurrent(current, api) else { return false }
            projection.requests.removeAll { $0 == request }
            if pendingRequest == request { pendingRequest = nil }
            await refresh(); return true
        } catch { if isCurrent(current, api), selection == request.threadID { pendingRequest = nil; self.error = operationUncertain ? LinkError.unknownOutcome.localizedDescription : error.localizedDescription; await refresh() }; return false }
    }
    func archive(_ conversation: Conversation) async {
        guard online, let api, !demo else { return }
        let current = generation
        do {
            _ = try await performMutation(api, method: "setArchived", payload: .object(["threadId": .string(conversation.id), "archived": .bool(!conversation.archived), "confirmed": .bool(true)]))
            guard isCurrent(current, api) else { return }
            if selection == conversation.id { newConversation() }; await refresh()
        } catch { if isCurrent(current, api) { self.error = error.localizedDescription } }
    }
    func rename(_ conversation: Conversation, to name: String) async {
        guard online, let api, !demo else { return }
        let current = generation
        do { _ = try await performMutation(api, method: "renameThread", payload: .object(["threadId": .string(conversation.id), "name": .string(name)])); if isCurrent(current, api) { await refresh() } }
        catch { if isCurrent(current, api) { self.error = error.localizedDescription } }
    }
    func isPinned(_ id: String) -> Bool { preferences.pins.contains("\(ownerPreferenceKey):\(id)") }
    func togglePin(_ id: String) {
        let key = "\(ownerPreferenceKey):\(id)"
        if preferences.pins.contains(key) { preferences.pins.remove(key) } else { preferences.pins.insert(key) }; preferences.save()
    }
    func addAttachment(name: String, mimeType: String, data: Data) {
        do { guard attachments.count < 5 else { throw LinkError.oversizedFile }; attachments.append(try Attachment(name: name, mimeType: mimeType, data: data)) }
        catch { self.error = error.localizedDescription }
    }
    func preparePhoneCapability(_ module: PhoneCapabilityModule, action: PhoneCapabilityAction = .read) async {
        guard online, !demo, !phoneCapabilityRunning else { return }
        let current = generation
        phoneCapabilityRunning = true; defer { phoneCapabilityRunning = false }
        do {
            let result = try await phoneCapabilities.perform(module, action: action)
            guard generation == current else { return }
            phoneContext = result; error = nil
        } catch let failure {
            if generation == current { error = failure.localizedDescription }
        }
    }
    func clearPhoneCapability() { phoneContext = nil }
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
    private func logFailure(_ phase: String, _ error: Error) {
        if case let LinkError.server(status, code, _) = error { connectionLog.error("Connection \(phase, privacy: .public): HTTP \(status, privacy: .public) code \(code, privacy: .public)") }
        else if case let LinkError.network(code) = error { connectionLog.error("Connection \(phase, privacy: .public): network \(code, privacy: .public)") }
        else { let failure = error as NSError; connectionLog.error("Connection \(phase, privacy: .public): \(failure.domain, privacy: .public) \(failure.code, privacy: .public)") }
    }
    func suspend() {
        pendingRequest = nil
        guard !demo, !suspended else { return }
        for key in inFlightMutations.values { markUncertain(key) }
        if sending { markUncertain(draftKey) }
        suspended = true
        resetThreadRead()
        connectionAttempt = UUID()
        connecting = false; reconnecting = false
        connectionLog.notice("Scene suspended")
        streamTask?.cancel(); modelRefreshTask?.cancel(); snapshotRefreshTask?.cancel(); snapshotRefreshTask = nil
        projection.disconnected()
        let old = api
        api = nil
        if let old { closing = Task { await old.close() } }
    }
    func resume() async {
        guard suspended else { return }
        suspended = false
        if !demo, connection != nil { await connectSelected() }
    }
    func loadDemo() {
        for key in inFlightMutations.values { markUncertain(key) }
        let previous = api; api = nil; Task { await previous?.close() }
        streamTask?.cancel(); snapshotRefreshTask?.cancel(); snapshotRefreshTask = nil; snapshotDirty = false; demo = true; selection = nil; phoneContext = nil
        resetThreadRead()
        projection = DemoContent.projection(); pendingRequest = nil; resetComposerOperation(); capabilities = Set(["startTurn", "listThreadWorkspace", "readCodexModels"]); models = []
        error = nil; connecting = false; attachments = []
    }
}
