import SwiftUI
import Observation
import LinkCore
import UniformTypeIdentifiers
import os

struct ExpandedStepDetail: Identifiable, Equatable {
    let id: String
    let title: String
    let status: String
    let text: String
    let truncated: Bool
    let fullBytes: Int?
}

@MainActor @Observable
final class HostSession {
    let viewID = UUID()
    private(set) var connection: Connection?
    private(set) var needsAuthorization = false
    var projection = SessionProjection()
    var orderState = ConversationOrderState()
    var selection: String?
    private var selectedHarnessHint: String?
    var composingNewConversation = false
    var showArchived = false
    var demo = false
    var connecting = false
    var sending = false
    var reconnecting = false
    var error: String?
    var threadLockedConflict = false
    private(set) var threadReadError: String?
    var loadingThread: Bool { threadReadTask != nil }
    var syncingThread = false
    var loadingOlderTurns = false
    var expandingItemIDs: Set<String> = []
    var expandedItemDetail: ExpandedStepDetail?
    var operationUncertain: Bool {
        get { preferences.uncertainOperations?.contains(draftKey) == true }
        set {
            if newValue { markUncertain(draftKey) }
            else { preferences.uncertainOperations?.remove(draftKey); verifiedUncertain.remove(draftKey); preferences.save() }
        }
    }
    var canAcknowledgeUncertain: Bool { online && verifiedUncertain.contains(draftKey) }
    var capabilities: Set<String> = []
    var harnesses: [HarnessInfo] = [.legacyCodex]
    var selectedHarnessID = "codex"
    var attachments: [Attachment] = []
    var phoneContext: PhoneCapabilityContext?
    var phoneCapabilityRunning = false
    var models: [JSONValue] = []
    private(set) var defaultModelID = ""
    private(set) var defaultReasoningEffort = ""
    var selectedModel = ""
    var reasoningEffort = ""
    var pendingRequest: PendingRequest?
    private let storage: LinkPreferences
    private let threadCache: ThreadCache
    private var preferences: LocalPreferences {
        get { storage.value }
        set { storage.value = newValue }
    }
    var transportEvidence: RemoteTransportEvidence?
    var transportUsage: TransportUsage { preferences.transportUsage ?? TransportUsage() }
    private var samplingTransport = false
    private var pendingTransportResample = false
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
    var newConversationCwd: String?
    private var connectionAttempt = UUID()
    private var inFlightMutations: [UUID: String] = [:]
    private let phoneCapabilities = PhoneCapabilityBroker()
    private let connectionLog = Logger(subsystem: "com.onepersonlab.link", category: "Connection")
    var hostPlatformInfo: HostPlatformInfo {
        if let connection { return connection.resolvedPlatform }
        if demo { return HostPlatformInfo.resolve(platform: "darwin", fallbackName: "MacBook Pro") }
        return HostPlatformInfo.resolve(platform: nil, fallbackName: deviceName)
    }
    var deviceName: String { connection?.displayName ?? (demo ? "演示 MacBook Pro" : "尚未连接") }
    var connectionStatus: String {
        if demo { return "示例数据，未连接设备" }
        if online { return "已连接 · \(transportPathLabel)" }
        if connecting { return "正在连接…" }
        if reconnecting { return "正在重新连接…" }
        return "尚未连接"
    }
    var transportPathLabel: String {
        switch transportEvidence?.selectedTransport {
        case "lan": return "局域网直连"
        case "p2p": return "点对点直连"
        case "turn": return "云端安全中转"
        case "relay": return "云端安全中转"
        default: return "正在建立安全通道"
        }
    }
    var online: Bool { demo || projection.isSynchronized }
    var windowingSupported: Bool { capabilities.contains("readThreadWindow") || capabilities.contains("readThreadSlim") }
    var multiHarnessSupported: Bool { capabilities.contains("multiHarness") || harnesses.count > 1 }
    var writableHarnesses: [HarnessInfo] { harnesses.filter { $0.online && !$0.isReadOnly } }
    var activeHarness: HarnessInfo? {
        if let selected = selectedConversation {
            return harness(for: selected)
        }
        return harnesses.first { $0.id == selectedHarnessID } ?? writableHarnesses.first ?? harnesses.first
    }
    var supportsSteer: Bool {
        guard !isSelectedReadOnly else { return false }
        if let activeHarness { return activeHarness.capabilities.contains("steerTurn") }
        return capabilities.contains("steerTurn")
    }
    var supportsModels: Bool {
        guard !isSelectedReadOnly else { return false }
        if multiHarnessSupported, let activeHarness {
            return activeHarness.capabilities.contains("readCodexModels") || activeHarness.capabilities.contains("readModels")
        }
        return !models.isEmpty || capabilities.contains("readCodexModels")
    }
    var isSelectedReadOnly: Bool {
        selectedConversation?.readOnly == true || activeHarness?.isReadOnly == true
    }
    var canHandoffToAgyCLI: Bool {
        isSelectedReadOnly
            && selectedConversation != nil
            && online
            && !demo
            && writableHarnesses.contains(where: { $0.id == "antigravity-cli" && $0.online })
    }
    var canForkLockedConversation: Bool {
        online
            && !demo
            && !isSelectedReadOnly
            && selectedConversation != nil
            && capabilities.contains("forkThread")
            && (selectedConversation?.harnessFilterID ?? "codex") == "codex"
    }
    private func releaseIdleThread(_ threadID: String?, harnessID: String?, using client: LinkAPI? = nil) {
        guard !demo, capabilities.contains("releaseThread"), let targetClient = client ?? api else { return }
        if let harnessID, !harnessID.isEmpty, harnessID != "codex" { return }
        var payload: [String: JSONValue] = [:]
        if let threadID, !threadID.isEmpty { payload["threadId"] = .string(threadID) }
        if multiHarnessSupported { payload["harnessId"] = .string("codex") }
        Task { _ = try? await targetClient.invoke("releaseThread", .object(payload)) }
    }
    func harness(for conversation: Conversation?) -> HarnessInfo? {
        guard let conversation else { return nil }
        if let id = conversation.harnessID, let matched = harnesses.first(where: { $0.id == id }) {
            return matched
        }
        if let kind = conversation.harnessKind, let matched = harnesses.first(where: { $0.kind == kind }) {
            return matched
        }
        return harnesses.first(where: { $0.id == "codex" }) ?? harnesses.first
    }
    func canArchive(_ conversation: Conversation) -> Bool {
        if let harnessID = conversation.harnessID,
           let harness = harnesses.first(where: { $0.id == harnessID }) {
            if harness.capabilities.contains("setArchived") { return harness.online }
            return harnessID == "codex" && harness.online && !harness.isReadOnly && !conversation.readOnly
        }
        guard conversation.harnessID == nil || conversation.harnessID == "codex",
              conversation.harnessKind == nil || conversation.harnessKind == "codex" else { return false }
        let codex = harnesses.first(where: { $0.id == "codex" })
        return !conversation.readOnly && codex?.isReadOnly != true && codex?.online != false
    }
    var canSend: Bool {
        online && !isSelectedReadOnly && !sending && !operationUncertain
            && (!draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !attachments.isEmpty)
    }
    var selectedConversation: Conversation? { projection.selected }
    static func reasoningEffortLabel(_ raw: String) -> String {
        switch raw.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() {
        case "none": return "关闭"
        case "minimal": return "极低"
        case "low": return "低"
        case "medium": return "中"
        case "high": return "高"
        case "xhigh": return "极高"
        case "max": return "最高"
        case "ultra": return "极限"
        default: return raw
        }
    }
    private func modelEntry(_ id: String) -> JSONValue? {
        models.first { $0["id"].string == id || $0["model"].string == id }
    }
    private var defaultModelEntry: JSONValue? {
        if !defaultModelID.isEmpty { return modelEntry(defaultModelID) }
        return models.first { $0["isDefault"].bool == true }
    }
    private var activeModelEntry: JSONValue? {
        selectedModel.isEmpty ? defaultModelEntry : modelEntry(selectedModel)
    }
    var defaultModelDisplayName: String? {
        let entry = defaultModelEntry
        return entry?["displayName"].string ?? entry?["name"].string ?? entry?["model"].string
            ?? entry?["id"].string ?? (defaultModelID.isEmpty ? nil : defaultModelID)
    }
    var selectedModelDisplayName: String? {
        guard !selectedModel.isEmpty else { return nil }
        let entry = modelEntry(selectedModel)
        return entry?["displayName"].string ?? entry?["name"].string ?? entry?["model"].string
            ?? entry?["id"].string ?? selectedModel
    }
    var effectiveDefaultReasoningEffort: String? {
        if !defaultReasoningEffort.isEmpty, supportedReasoningEfforts.contains(where: {
            ($0["reasoningEffort"].string ?? $0["effort"].string ?? $0.string) == defaultReasoningEffort
        }) { return defaultReasoningEffort }
        return activeModelEntry?["defaultReasoningEffort"].string
    }
    var supportedReasoningEfforts: [JSONValue] {
        return (activeModelEntry?["supportedReasoningEfforts"].array ?? []).filter { value in
            !(value["reasoningEffort"].string ?? value["effort"].string ?? value.string ?? "").isEmpty
        }
    }
    var pendingThreadIDs: Set<String> { Set(projection.requests.compactMap(\.threadID)) }
    var selectedCompositeKey: String? {
        if let selected = projection.selected { return selected.compositeKey }
        guard let selection else { return nil }
        return matchingSummary(id: selection, harnessID: selectedHarnessHint)?.compositeKey
    }
    private func matchingSummary(id: String, harnessID: String?) -> Conversation? {
        if let harnessID, !harnessID.isEmpty,
           let exact = projection.conversations.first(where: { $0.id == id && $0.harnessID == harnessID }) {
            return exact
        }
        return projection.conversations.first { $0.id == id }
    }
    func reconcileOrder() {
        orderState.reconcile(
            projection.conversations,
            selectedKey: selectedCompositeKey,
            pendingThreadIDs: pendingThreadIDs
        )
    }
    func isUnreadCompleted(_ conversation: Conversation) -> Bool {
        orderState.isUnreadCompleted(conversation)
    }
    var currentRequests: [PendingRequest] { projection.requests.filter { $0.threadID == selection } }
    private var ownerPreferenceKey: String { connection?.remote?.accountKey ?? connection?.id ?? "demo" }
    var draftKey: String { "\(ownerPreferenceKey):\(selection ?? "new")" }
    var draft: String {
        get { preferences.drafts[draftKey] ?? "" }
        set { preferences.drafts[draftKey] = newValue; preferences.save() }
    }
    func groups(matching search: String, harnessFilter: String? = nil, runningOnly: Bool = false) -> [WorkspaceGroup] {
        let pendingIDs = pendingThreadIDs
        let visible = projection.conversations.filter { conversation in
            guard conversation.archived == showArchived else { return false }
            if let harnessFilter, conversation.harnessFilterID != harnessFilter {
                return false
            }
            if runningOnly {
                let active = conversation.state == .running
                    || conversation.state == .waiting
                    || pendingIDs.contains(conversation.id)
                if !active { return false }
            }
            if search.isEmpty { return true }
            return conversation.title.localizedCaseInsensitiveContains(search)
                || conversation.preview.localizedCaseInsensitiveContains(search)
                || conversation.harnessDisplayName.localizedCaseInsensitiveContains(search)
                || (conversation.harnessName?.localizedCaseInsensitiveContains(search) ?? false)
        }
        let pinnedKeys = Set(visible.filter { isPinned($0) }.map(\.compositeKey))
        return WorkspaceGroup.grouped(
            visible,
            pinned: pinnedKeys,
            orderState: orderState,
            pendingThreadIDs: pendingIDs
        )
    }
    private let vault = DeviceVault()
    private var closing: Task<Void, Never>?

    init(connection: Connection? = nil, storage: LinkPreferences, threadCache: ThreadCache = ThreadCache(), showArchived: Bool = false) {
        self.connection = connection
        self.storage = storage
        self.threadCache = threadCache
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
        if !demo {
            await threadCache.clear(ownerKey: ownerPreferenceKey)
        }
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
        if !restoreReading { orderState = ConversationOrderState() }
        ownerConnectionID = connection?.id
        resetComposerOperation(); let current = generation
        sending = false; error = operationUncertain ? LinkError.unknownOutcome.localizedDescription : nil; models = []; defaultModelID = ""; defaultReasoningEffort = ""; capabilities = []
        guard let connection else { return }
        if !restoreReading, projection.conversations.isEmpty {
            let key = ownerPreferenceKey
            if let cachedDirectory = await threadCache.loadDirectory(ownerKey: key), generation == current, !suspended {
                projection.conversations = cachedDirectory
                reconcileOrder()
            }
        }
        let client = LinkAPI(connection: connection, store: vault); api = client
        connecting = true
        do {
            let bootstrap = try await client.bootstrap()
            guard isCurrent(current, client), !Task.isCancelled else { return }
            applyBootstrap(bootstrap)
            Task { await self.sampleTransport() }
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
        let parsedHarnesses = bootstrap["harnesses"].array.map(HarnessInfo.init).filter { !$0.id.isEmpty }
        harnesses = parsedHarnesses.isEmpty ? [.legacyCodex] : parsedHarnesses
        if !writableHarnesses.contains(where: { $0.id == selectedHarnessID }), let first = writableHarnesses.first {
            selectedHarnessID = first.id
        }
        connection = connection?.updatingHostName(from: bootstrap)
        if let token = PushTokenRelay.shared.tokenHex {
            Task { await self.registerPushIfSupported(token) }
        }
    }
    private func refreshModels(_ client: LinkAPI, generation current: UUID) {
        modelRefreshTask?.cancel()
        guard capabilities.contains("readCodexModels") || harnesses.contains(where: { $0.online && ($0.capabilities.contains("readCodexModels") || $0.capabilities.contains("readModels")) }) else { return }
        modelRefreshTask = Task { [weak self] in
            do {
                let result = try await client.invoke("readCodexModels")
                guard let self, self.isCurrent(current, client), !Task.isCancelled else { return }
                self.models = result["data"].array.isEmpty ? result["models"].array : result["data"].array
                self.defaultModelID = result["defaultModel"].string ?? ""
                self.defaultReasoningEffort = result["defaultReasoningEffort"].string ?? ""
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
        orderState = ConversationOrderState()
        selection = nil
        selectedHarnessHint = nil
        composingNewConversation = false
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
                        Task { await self.sampleTransport() }
                    }
                    guard self.isCurrent(current, client), !Task.isCancelled else { return }
                    let initialAfterSeq = (self.capabilities.contains("resumableEvents") && self.projection.lastEventSeq > 0) ? self.projection.lastEventSeq : nil
                    let usePartial = self.capabilities.contains("streamingDrafts")
                    for try await event in await client.events(afterSeq: initialAfterSeq, partial: usePartial) {
                        guard self.isCurrent(current, client), !Task.isCancelled else { return }
                        if event.method == "host/ready" {
                            if let readyHarnesses = event.params["harnesses"].array.nilIfEmpty {
                                let parsed = readyHarnesses.map(HarnessInfo.init).filter { !$0.id.isEmpty }
                                if !parsed.isEmpty { self.harnesses = parsed }
                            }
                            if let readyCaps = event.params["capabilities"].array.compactMap(\.string).nilIfEmpty {
                                self.capabilities.formUnion(readyCaps)
                            }
                            try await self.refresh(using: client, generation: current)
                            guard self.isCurrent(current, client), !Task.isCancelled else { return }
                            self.projection.isSynchronized = true; self.connecting = false; self.reconnecting = false; delay = 1
                            if !self.operationUncertain { self.error = nil }
                            self.connectionLog.notice("SSE canonical ready")
                            self.refreshModels(client, generation: current)
                            Task { await self.sampleTransport() }
                        } else {
                            self.projection.apply(event)
                            self.reconcileOrder()
                            if self.projection.needsDirectoryRefresh || self.projection.needsActiveTurnRefresh {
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
        guard !demo, let client = api else { return }
        if samplingTransport {
            pendingTransportResample = true
            return
        }
        samplingTransport = true; defer { samplingTransport = false }
        repeat {
            pendingTransportResample = false
            let current = generation
            guard let sample = await client.transportUsageSample(), isCurrent(current, client) else { return }
            transportEvidence = sample.evidence
            var usage = transportUsage; usage.record(sample); preferences.transportUsage = usage; preferences.save()
        } while pendingTransportResample && !Task.isCancelled && api === client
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
                do {
                    if self.projection.isSynchronized && !self.projection.needsDirectoryRefresh && self.windowingSupported, let selection = self.selection {
                        _ = try await self.refreshActiveTurn(selection, using: client, generation: current)
                    } else {
                        try await self.refresh(using: client, generation: current)
                    }
                } catch {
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
        if let threadReadTask { _ = await threadReadTask.result }
        guard isCurrent(current, client), !Task.isCancelled else { return }
        let archived = showArchived
        let directory = try await client.invoke("listThreads", .object(["archived": .bool(archived)]))
        guard isCurrent(current, client), archived == showArchived else { return }
        let requests = try await client.invoke("listPendingServerRequests")
        guard isCurrent(current, client), archived == showArchived else { return }
        projection.replaceDirectory(directory, epoch: current); projection.replaceRequests(requests, epoch: current)
        reconcileOrder()
        if !archived {
            await threadCache.saveDirectory(projection.conversations, ownerKey: ownerPreferenceKey)
        }
        if let selection {
            guard try await readSelectedThread(selection, using: client, generation: current, preferWindow: true) else { return }
        }
        if operationUncertain { verifiedUncertain.insert(draftKey) }
    }
    func refresh() async {
        if demo { return }
        guard let api else { return }; let current = generation
        do { try await refresh(using: api, generation: current) }
        catch { if isCurrent(current, api) { self.error = error.localizedDescription } }
    }
    func open(_ conversation: Conversation) async {
        await open(conversation.id, harnessID: conversation.harnessID)
    }
    func open(_ id: String, harnessID: String? = nil) async {
        if selection == id, !composingNewConversation,
           harnessID == nil || projection.selected?.harnessID == harnessID {
            if let summary = matchingSummary(id: id, harnessID: harnessID) {
                orderState.markRead(summary.compositeKey)
            }
            return
        }
        if let prev = selection, prev != id {
            releaseIdleThread(prev, harnessID: projection.selected?.harnessID ?? selectedHarnessHint)
        }
        if sending { markUncertain(draftKey) }
        threadLockedConflict = false
        composingNewConversation = false
        selection = id; selectedHarnessHint = harnessID; newConversationCwd = nil; resetThreadRead()
        pendingRequest = nil; resetComposerOperation(); attachments = []; phoneContext = nil; selectedModel = ""; reasoningEffort = ""
        let summary = matchingSummary(id: id, harnessID: harnessID)
        if let summary {
            orderState.markRead(summary.compositeKey)
        }
        projection.selected = summary
        if !demo {
            let epoch = generation
            let selectedEpoch = selectionEpoch
            if let cached = await threadCache.loadThread(ownerKey: ownerPreferenceKey, threadID: id),
               generation == epoch, selectionEpoch == selectedEpoch, selection == id,
               harnessID == nil || cached.harnessID == nil || cached.harnessID == harnessID {
                projection.selected = cached
            }
        }
        await retryThreadRead()
    }
    func retryThreadRead() async {
        guard let id = selection, let api, !demo else { return }
        let current = generation
        let selectedEpoch = selectionEpoch
        do { _ = try await readSelectedThread(id, using: api, generation: current, preferWindow: true) }
        catch {
            if isCurrent(current, api), selectionEpoch == selectedEpoch, !Task.isCancelled {
                threadReadError = error.localizedDescription
            }
        }
    }
    private func refreshActiveTurn(_ id: String, using client: LinkAPI, generation current: UUID) async throws -> Bool {
        guard let existing = projection.selected, existing.id == id else {
            return try await readSelectedThread(id, using: client, generation: current, preferWindow: true)
        }
        guard threadReadTask == nil, isCurrent(current, client), !Task.isCancelled else { return false }
        let selectedEpoch = selectionEpoch
        let tailAnchor = existing.turns.last?.id
        var payload: [String: JSONValue] = [
            "threadId": .string(id),
            "includeTurns": .bool(true),
            "slim": .bool(true)
        ]
        if let tailAnchor, !tailAnchor.isEmpty {
            payload["afterTurnId"] = .string(tailAnchor)
        } else {
            payload["tailTurns"] = .number(2)
        }
        if let rev = existing.revision, !rev.isEmpty {
            payload["ifRevision"] = .string(rev)
        }
        if let harnessID = existing.harnessID ?? activeHarness?.id, multiHarnessSupported {
            payload["harnessId"] = .string(harnessID)
        }
        let value = try await client.invoke("readThread", .object(payload))
        guard isCurrent(current, client), selectionEpoch == selectedEpoch, !Task.isCancelled else { return false }
        try projection.mergeThreadWindow(value, epoch: current)
        if let updated = projection.selected {
            await threadCache.saveThread(updated, ownerKey: ownerPreferenceKey)
        }
        threadReadError = nil
        return true
    }
    private func readSelectedThread(_ id: String, using client: LinkAPI, generation current: UUID, preferWindow: Bool) async throws -> Bool {
        guard isCurrent(current, client), selection == id, !Task.isCancelled else { return false }
        if let threadReadTask { return try await threadReadTask.value }
        let selectedEpoch = selectionEpoch
        let useWindow = preferWindow && windowingSupported
        let existing = projection.selected?.id == id ? projection.selected : nil
        let cachedRevision = existing?.turns.isEmpty == false ? existing?.revision : nil
        let harnessID = existing?.harnessID ?? selectedHarnessHint ?? matchingSummary(id: id, harnessID: selectedHarnessHint)?.harnessID
        let read = Task {
            defer {
                if selectionEpoch == selectedEpoch {
                    threadReadTask = nil
                    syncingThread = false
                }
            }
            if existing?.turns.isEmpty == false { syncingThread = true }
            do {
                var payload: [String: JSONValue] = ["threadId": .string(id), "includeTurns": .bool(true)]
                if useWindow {
                    payload["slim"] = .bool(true)
                    payload["tailTurns"] = .number(12)
                    if let cachedRevision, !cachedRevision.isEmpty {
                        payload["ifRevision"] = .string(cachedRevision)
                    }
                }
                if let harnessID, multiHarnessSupported {
                    payload["harnessId"] = .string(harnessID)
                }
                let value = try await client.invoke("readThread", .object(payload))
                guard isCurrent(current, client), selectionEpoch == selectedEpoch, !Task.isCancelled else { return false }
                if useWindow {
                    try projection.mergeThreadWindow(value, epoch: current)
                } else {
                    try projection.replaceThread(value, epoch: current)
                }
                if let selected = projection.selected {
                    await threadCache.saveThread(selected, ownerKey: ownerPreferenceKey)
                }
                threadReadError = nil
                return true
            } catch {
                guard isCurrent(current, client), selectionEpoch == selectedEpoch, !Task.isCancelled else { return false }
                guard (error as? LinkError) == .invalidResponse else { throw error }
                threadReadError = "这条对话暂时无法读取，请重试或在原设备上查看。"
                return false
            }
        }
        threadReadTask = read
        return try await read.value
    }
    func loadOlderTurns() async {
        guard online, !demo, !loadingOlderTurns, windowingSupported,
              let api, let selected = selectedConversation, selected.hasOlderTurns,
              let beforeTurnID = selected.oldestTurnId ?? selected.turns.first?.id else { return }
        let current = generation
        let selectedEpoch = selectionEpoch
        loadingOlderTurns = true
        defer { loadingOlderTurns = false }
        var payload: [String: JSONValue] = [
            "threadId": .string(selected.id),
            "includeTurns": .bool(true),
            "slim": .bool(true),
            "tailTurns": .number(15),
            "beforeTurnId": .string(beforeTurnID)
        ]
        if let harnessID = selected.harnessID, multiHarnessSupported {
            payload["harnessId"] = .string(harnessID)
        }
        do {
            let page = try await api.invoke("readThread", .object(payload))
            guard isCurrent(current, api), selectionEpoch == selectedEpoch, !Task.isCancelled else { return }
            try projection.prependOlderTurns(page, epoch: current)
            if let updated = projection.selected {
                await threadCache.saveThread(updated, ownerKey: ownerPreferenceKey)
            }
        } catch {
            if isCurrent(current, api), selectionEpoch == selectedEpoch {
                self.error = error.localizedDescription
            }
        }
    }
    func expandProcessItem(turnID: String, itemID: String, fallbackTitle: String) async {
        guard let item = await fetchFullItem(turnID: turnID, itemID: itemID) else { return }
        expandedItemDetail = ExpandedStepDetail(
            id: item.id,
            title: item.title.isEmpty ? fallbackTitle : item.title,
            status: item.status,
            text: item.text,
            truncated: item.truncated,
            fullBytes: item.fullBytes
        )
    }
    @discardableResult
    func fetchFullItem(turnID: String, itemID: String) async -> TimelineItem? {
        guard online, !demo, let api, let selected = selectedConversation,
              capabilities.contains("readThreadItem") else { return nil }
        guard !expandingItemIDs.contains(itemID) else { return nil }
        let current = generation
        let selectedEpoch = selectionEpoch
        expandingItemIDs.insert(itemID)
        defer { expandingItemIDs.remove(itemID) }
        var payload: [String: JSONValue] = [
            "threadId": .string(selected.id),
            "turnId": .string(turnID),
            "itemId": .string(itemID)
        ]
        if let harnessID = selected.harnessID, multiHarnessSupported {
            payload["harnessId"] = .string(harnessID)
        }
        do {
            let result = try await api.invoke("readThreadItem", .object(payload))
            guard isCurrent(current, api), selectionEpoch == selectedEpoch else { return nil }
            let rawItem = result["item"].object != nil ? result["item"] : result
            var parsed = TimelineItem(rawItem)
            parsed.truncated = result["truncated"].bool ?? parsed.truncated
            if let bytes = result["fullBytes"].number, bytes >= 0, bytes <= Double(Int.max) {
                parsed.fullBytes = Int(bytes)
            }
            _ = projection.replaceExpandedItem(result, turnID: turnID, epoch: current)
            if let updated = projection.selected {
                await threadCache.saveThread(updated, ownerKey: ownerPreferenceKey)
            }
            return parsed
        } catch {
            if isCurrent(current, api), selectionEpoch == selectedEpoch {
                self.error = error.localizedDescription
            }
            return nil
        }
    }
    private func resetThreadRead() {
        selectionEpoch = UUID()
        threadReadTask?.cancel()
        threadReadTask = nil
        threadReadError = nil
        syncingThread = false
        loadingOlderTurns = false
        expandingItemIDs.removeAll()
        expandedItemDetail = nil
    }
    private func resetComposerOperation() { composerEpoch = UUID(); activeSendID = nil; sending = false }
    func clearSelectionToOverview() {
        if let prev = selection {
            releaseIdleThread(prev, harnessID: projection.selected?.harnessID ?? selectedHarnessHint)
        }
        threadLockedConflict = false
        composingNewConversation = false
        selection = nil
        selectedHarnessHint = nil
        resetThreadRead()
        pendingRequest = nil
        projection.selected = nil
    }
    func newConversation(harnessID: String? = nil, workspace: String? = nil) {
        if let prev = selection {
            releaseIdleThread(prev, harnessID: projection.selected?.harnessID ?? selectedHarnessHint)
        }
        if sending { markUncertain(draftKey) }
        threadLockedConflict = false
        if let harnessID { selectedHarnessID = harnessID }
        composingNewConversation = true
        newConversationCwd = workspace
        selection = nil; selectedHarnessHint = nil; resetThreadRead()
        pendingRequest = nil; resetComposerOperation(); projection.selected = nil; attachments = []; phoneContext = nil; selectedModel = ""; reasoningEffort = ""
    }
    func openRequest(_ request: PendingRequest, afterDismissal: Bool = false) async {
        let epoch = generation, deviceID = connection?.id
        guard projection.owns(request), let thread = request.threadID else { return }
        await open(thread, harnessID: request.params["harnessId"].string)
        if afterDismissal { try? await Task.sleep(for: .milliseconds(300)) }
        guard generation == epoch, connection?.id == deviceID, selection == thread, projection.owns(request) else { return }
        pendingRequest = request
    }
    func handoffToAntigravityCLI() async {
        guard canHandoffToAgyCLI, let source = selectedConversation, let api else { return }
        let current = generation
        sending = true; error = nil
        defer { if isCurrent(current, api) { sending = false } }
        let recent = source.turns.suffix(4).flatMap(\.items).filter { $0.kind == .user || $0.kind == .assistant }.map { item in
            let prefix = item.kind == .user ? "User" : "Assistant"
            return "\(prefix): \(String(item.text.prefix(1000)))"
        }.joined(separator: "\n\n")
        let handoffPrompt = "Continuing work from Antigravity Desktop conversation \"\(source.title)\" (id: \(source.id)).\nWorkspace: \(source.workspace.isEmpty ? "(unspecified)" : source.workspace)\n\nRecent context:\n\(recent)"
        var payload: [String: JSONValue] = [
            "harnessId": .string("antigravity-cli"),
            "prompt": .string(handoffPrompt),
            "handoffFrom": .object(["harnessId": .string(source.harnessID ?? "antigravity-desktop"), "threadId": .string(source.id)])
        ]
        if !source.workspace.isEmpty { payload["cwd"] = .string(source.workspace) }
        do {
            let result = try await performMutation(api, method: "startTurn", payload: .object(payload))
            guard isCurrent(current, api), let newThreadID = result["threadId"].string else { return }
            selectedHarnessID = "antigravity-cli"
            orderState.promote("antigravity-cli\0\(newThreadID)", at: Date(), active: true)
            await refresh()
            await open(newThreadID, harnessID: "antigravity-cli")
        } catch {
            if isCurrent(current, api) { self.error = error.localizedDescription }
        }
    }
    func send(steer: Bool = false, forkLockedThread: Bool = false) async {
        guard canSend else { return }
        if demo { error = "这是演示模式。连接设备后可以发送消息和附件。"; return }
        guard let api else { return }
        let effectiveSteer = steer && !forkLockedThread
        let submitted = draft, key = draftKey, originSelection = selection, current = generation
        let composer = composerEpoch, sendID = UUID(), submittedIDs = Set(attachments.map(\.id))
        let submittedModel = selectedModel, submittedEffort = reasoningEffort
        let targetHarnessID = selectedConversation?.harnessID ?? selectedHarnessID
        let contextText = phoneContext.map { "\n\n[OPL Link 手机能力，仅本次请求使用]\n\($0.text)\n[/OPL Link 手机能力]" } ?? ""
        var payload: [String: JSONValue] = ["prompt": .string(submitted + contextText)]
        if forkLockedThread, let originSelection {
            payload["forkFromThreadId"] = .string(originSelection)
        } else if let selection {
            payload["threadId"] = .string(selection)
        } else if let targetCwd = newConversationCwd ?? defaultWorkspace, !targetCwd.isEmpty {
            payload["cwd"] = .string(targetCwd)
        }
        if multiHarnessSupported { payload["harnessId"] = .string(targetHarnessID) }
        if !effectiveSteer && !submittedModel.isEmpty { payload["model"] = .string(submittedModel) }
        if !effectiveSteer && !submittedEffort.isEmpty { payload["reasoningEffort"] = .string(submittedEffort) }
        if effectiveSteer, let turnID = selectedConversation?.activeTurnID { payload["expectedTurnId"] = .string(turnID) }
        sending = true; activeSendID = sendID; error = nil; threadLockedConflict = false
        var businessStarted = false
        var uploaded: [JSONValue] = []
        do {
            for attachment in attachments.filter({ submittedIDs.contains($0.id) }) {
                let reference = try await api.upload(attachment, threadID: originSelection, cwd: selectedConversation?.workspace ?? newConversationCwd ?? defaultWorkspace, requestID: UUID().uuidString)
                guard isCurrent(current, api), composerEpoch == composer, selection == originSelection else { return }
                uploaded.append(reference)
            }
            if !uploaded.isEmpty { payload["attachments"] = .array(uploaded) }
            businessStarted = true
            let result = try await performMutation(api, method: effectiveSteer ? "steerTurn" : "startTurn", payload: .object(payload), threadID: originSelection)
            Task { for reference in uploaded { if let id = reference["uploadId"].string { try? await api.removeUpload(id) } } }
            guard isCurrent(current, api) else { return }
            if preferences.drafts[key] == submitted { preferences.drafts[key] = "" }
            let stillEditingOrigin = composerEpoch == composer && selection == originSelection
            if stillEditingOrigin {
                attachments.removeAll { submittedIDs.contains($0.id) }
                phoneContext = nil
                if let threadID = result["threadId"].string {
                    let promotedScope = multiHarnessSupported ? targetHarnessID : (selectedConversation?.harnessFilterID ?? "codex")
                    orderState.promote("\(promotedScope)\0\(threadID)", at: Date(), active: true)
                    composingNewConversation = false
                    if originSelection == nil || (forkLockedThread && threadID != originSelection) {
                        let remaining = preferences.drafts[key] ?? ""
                        selection = threadID
                        selectedHarnessHint = multiHarnessSupported ? targetHarnessID : nil
                        newConversationCwd = nil
                        if !remaining.isEmpty { preferences.drafts[draftKey] = remaining; preferences.drafts[key] = "" }
                    }
                    if let id = result["turnId"].string {
                        var empty: [String: JSONValue] = ["id": .string(threadID), "title": .string(submitted), "turns": .array([.object(["id": .string(id), "status": .string("inProgress"), "items": .array([])])])]
                        if multiHarnessSupported, let harness = activeHarness {
                            empty["harnessId"] = .string(harness.id)
                            empty["harnessKind"] = .string(harness.kind)
                            empty["harnessName"] = .string(harness.name)
                        }
                        if projection.selected?.id != threadID { try projection.replaceThread(.object(empty)) }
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
            } else if let failure = error as? LinkError, case .server(let status, let code, _) = failure, status < 500 {
                let refs = uploaded
                Task { for reference in refs { if let id = reference["uploadId"].string { try? await api.removeUpload(id) } } }
                if !forkLockedThread, originSelection != nil,
                   code == "link_thread_locked" || failure.localizedDescription.localizedCaseInsensitiveContains("already has an active writer") {
                    threadLockedConflict = true
                    self.error = nil
                } else {
                    self.error = error.localizedDescription
                }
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
        let operation = UUID(), key = "\(ownerPreferenceKey):\(threadID ?? payload["threadId"].string ?? payload["forkFromThreadId"].string ?? selection ?? "new")"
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
        var payload: [String: JSONValue] = ["threadId": .string(id), "turnId": .string(turnID)]
        if let harnessID = selectedConversation?.harnessID, multiHarnessSupported { payload["harnessId"] = .string(harnessID) }
        do { _ = try await performMutation(api, method: "interruptTurn", payload: .object(payload)); if isCurrent(current, api) { await refresh() } }
        catch { if isCurrent(current, api) { self.error = operationUncertain ? LinkError.unknownOutcome.localizedDescription : error.localizedDescription; await refresh() } }
    }
    func respond(_ request: PendingRequest, payload: JSONValue) async -> Bool {
        guard online, !operationUncertain, let api, !demo else { error = demo ? "演示请求不会发给设备。" : LinkError.disconnected.localizedDescription; return false }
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
        guard online, let api, !demo, canArchive(conversation) else { return }
        let current = generation
        var payload: [String: JSONValue] = ["threadId": .string(conversation.id), "archived": .bool(!conversation.archived), "confirmed": .bool(true)]
        if let harnessID = conversation.harnessID, multiHarnessSupported { payload["harnessId"] = .string(harnessID) }
        do {
            _ = try await performMutation(api, method: "setArchived", payload: .object(payload))
            guard isCurrent(current, api) else { return }
            if selection == conversation.id { clearSelectionToOverview() }; await refresh()
        } catch { if isCurrent(current, api) { self.error = error.localizedDescription } }
    }
    func rename(_ conversation: Conversation, to name: String) async {
        guard online, let api, !demo, !conversation.readOnly else { return }
        let current = generation
        var payload: [String: JSONValue] = ["threadId": .string(conversation.id), "name": .string(name)]
        if let harnessID = conversation.harnessID, multiHarnessSupported { payload["harnessId"] = .string(harnessID) }
        do { _ = try await performMutation(api, method: "renameThread", payload: .object(payload)); if isCurrent(current, api) { await refresh() } }
        catch { if isCurrent(current, api) { self.error = error.localizedDescription } }
    }
    func isPinned(_ id: String) -> Bool { preferences.pins.contains("\(ownerPreferenceKey):\(id)") }
    func isPinned(_ conversation: Conversation) -> Bool {
        preferences.pins.contains("\(ownerPreferenceKey):\(conversation.compositeKey)")
            || preferences.pins.contains("\(ownerPreferenceKey):\(conversation.id)")
    }
    func togglePin(_ id: String) {
        let key = "\(ownerPreferenceKey):\(id)"
        if preferences.pins.contains(key) { preferences.pins.remove(key) } else { preferences.pins.insert(key) }; preferences.save()
    }
    func togglePin(_ conversation: Conversation) {
        let composite = "\(ownerPreferenceKey):\(conversation.compositeKey)"
        let legacy = "\(ownerPreferenceKey):\(conversation.id)"
        if preferences.pins.contains(composite) || preferences.pins.contains(legacy) {
            preferences.pins.remove(composite)
            preferences.pins.remove(legacy)
        } else {
            preferences.pins.insert(composite)
            orderState.markRead(conversation.compositeKey)
        }
        preferences.save()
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
        var payload: [String: JSONValue] = ["threadId": .string(threadID), "relativePath": .string(path)]
        if let harnessID = selectedConversation?.harnessID ?? projection.conversations.first(where: { $0.id == threadID })?.harnessID, multiHarnessSupported {
            payload["harnessId"] = .string(harnessID)
        }
        let result = try await api.invoke("listThreadWorkspace", .object(payload))
        guard isCurrent(current, api) else { throw CancellationError() }
        return result["entries"].array.compactMap(WorkspaceEntry.init)
    }
    func workspaceGit(threadID: String) async throws -> WorkspaceGitSummary {
        guard let api, !demo else {
            return WorkspaceGitSummary(branch: demo ? "main (demo)" : nil, summary: "", diff: "", files: [], available: !demo, reason: demo ? "演示模式暂不提供 Git 实时变更" : nil)
        }
        let current = generation
        var payload: [String: JSONValue] = ["threadId": .string(threadID)]
        if let harnessID = selectedConversation?.harnessID ?? projection.conversations.first(where: { $0.id == threadID })?.harnessID, multiHarnessSupported {
            payload["harnessId"] = .string(harnessID)
        }
        let result = try await api.invoke("readThreadWorkspaceGit", .object(payload))
        guard isCurrent(current, api) else { throw CancellationError() }
        return WorkspaceGitSummary(result)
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
        threadLockedConflict = false
        let activeThread = selection
        let activeHarnessID = projection.selected?.harnessID ?? selectedHarnessHint
        let shouldRelease = capabilities.contains("releaseThread") && (activeHarnessID == nil || activeHarnessID == "codex")
        let includeHarness = multiHarnessSupported
        suspended = true
        resetThreadRead()
        connectionAttempt = UUID()
        connecting = false; reconnecting = false
        connectionLog.notice("Scene suspended")
        streamTask?.cancel(); modelRefreshTask?.cancel(); snapshotRefreshTask?.cancel(); snapshotRefreshTask = nil
        projection.disconnected()
        let old = api
        api = nil
        if let old {
            closing = Task {
                if shouldRelease {
                    var payload: [String: JSONValue] = [:]
                    if let activeThread, !activeThread.isEmpty { payload["threadId"] = .string(activeThread) }
                    if includeHarness { payload["harnessId"] = .string("codex") }
                    _ = try? await old.invoke("releaseThread", .object(payload))
                }
                await old.close()
            }
        }
    }
    func resume() async {
        guard suspended else { return }
        suspended = false
        if !demo, connection != nil { await connectSelected() }
    }
    func resumeFromForeground() async {
        if suspended {
            await resume()
            return
        }
        guard !demo, connection != nil, let api else { return }
        do {
            try await api.resumeTransportIfNeeded()
            try? await refresh(using: api, generation: generation)
        } catch {
            await reconnect()
        }
    }
    func registerPushIfSupported(_ apnsToken: String?) async {
        guard let apnsToken, !apnsToken.isEmpty, capabilities.contains("e2eePush"),
              !demo, let api,
              let privateKey = try? PushKeyStore.shared.loadOrCreate() else { return }
        let publicKey = privateKey.publicKey.rawRepresentation.base64EncodedString()
        #if DEBUG
        let sandbox = true
        #else
        let sandbox = false
        #endif
        try? await api.registerPush(apnsToken: apnsToken, publicKeyBase64: publicKey, sandbox: sandbox)
    }
    func loadDemo() {
        for key in inFlightMutations.values { markUncertain(key) }
        let previous = api; api = nil; Task { await previous?.close() }
        streamTask?.cancel(); snapshotRefreshTask?.cancel(); snapshotRefreshTask = nil; snapshotDirty = false; demo = true; selection = nil; selectedHarnessHint = nil; composingNewConversation = false; phoneContext = nil
        resetThreadRead()
        projection = DemoContent.projection(); orderState = ConversationOrderState(); reconcileOrder()
        pendingRequest = nil; resetComposerOperation()
        harnesses = [.legacyCodex]
        selectedHarnessID = "codex"
        capabilities = Set(["startTurn", "listThreadWorkspace", "readCodexModels", "steerTurn", "readThreadItem"])
        models = []
        error = nil; connecting = false; attachments = []
    }
}

private extension Array {
    var nilIfEmpty: [Element]? { isEmpty ? nil : self }
}
