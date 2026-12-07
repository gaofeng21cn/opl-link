import SwiftUI
import LinkCore

struct RootView: View {
    @Bindable var model: AppModel
    @State private var settings = false
    @State private var requests = false
    @State private var renamed: OwnedConversation?
    @State private var renameText = ""
    @State private var archived: OwnedConversation?
    @State private var newConversationTargetDialog = false
    @State private var visibility = NavigationSplitViewVisibility.all
    @State private var compactColumn = NavigationSplitViewColumn.detail
    @State private var expanded = false
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    var body: some View {
        GeometryReader { geometry in
            navigation
                .onAppear { adapt(to: geometry.size, initial: true) }
                .onChange(of: geometry.size) { _, size in adapt(to: size, initial: false) }
                .onChange(of: dynamicTypeSize) { _, _ in adapt(to: geometry.size, initial: false) }
        }
    }

    private func adapt(to size: CGSize, initial: Bool) {
        let next = size.width >= 840 && !dynamicTypeSize.isAccessibilitySize
        guard initial || expanded != next else { return }
        expanded = next
        if next {
            visibility = .all
        } else {
            visibility = .automatic
            if !initial {
                compactColumn = model.isShowingConversationDetail ? .detail : (model.hasComputers ? .sidebar : .detail)
            }
        }
    }

    private var shouldShowFilterBar: Bool {
        model.agentFilterOptions.count > 1
            || model.harnessFilter != nil
            || model.activeRunningConversationCount > 0
            || model.runningOnlyFilter
    }

    private var shouldShowOverviewEntryInSidebar: Bool {
        guard model.hasComputers else { return false }
        if expanded {
            return model.isShowingConversationDetail
        }
        return model.visibleSessions.count > 1
            || model.activeRunningConversationCount > 0
            || !pendingRequests.isEmpty
            || !model.unreadCompletedOverviewItems.isEmpty
    }

    private var navigation: some View {
        TimelineView(.periodic(from: .now, by: 60)) { timeline in
            let now = timeline.date
            NavigationSplitView(columnVisibility: $visibility, preferredCompactColumn: $compactColumn) {
                List {
                    deviceSection
                    if shouldShowFilterBar {
                        filterBarSection
                    }
                    if shouldShowOverviewEntryInSidebar {
                        overviewEntrySection
                    }
                    if let error = model.error ?? model.gatewayDirectoryError {
                        Section { Label(error, systemImage: "exclamationmark.circle").foregroundStyle(.red) }
                    }
                    if model.pairedSession?.demo == true {
                        Label("演示模式 · 示例数据", systemImage: "play.circle")
                            .font(.caption).foregroundStyle(LinkTheme.muted).listRowSeparator(.hidden)
                    }
                    if !pendingRequests.isEmpty {
                        Section {
                            Button { requests = true } label: {
                                Label("待你处理 · \(pendingRequests.count)", systemImage: "hand.raised")
                                    .foregroundStyle(LinkTheme.attention)
                            }
                        }
                    }
                    if model.gatewayProfile != nil, model.pairedSession?.demo != true {
                        ForEach(model.gatewayHosts.filter { model.computerFilter == nil || $0.id == model.computerFilter }) { host in
                            computer(host, now: now)
                        }
                    }
                    if let session = model.pairedSession, model.computerFilter == nil {
                        directory(session, now: now)
                    }
                }
                .listStyle(.sidebar)
                .scrollContentBackground(.hidden)
                .background(LinkTheme.canvas)
                .navigationSplitViewColumnWidth(min: 240, ideal: 280, max: 320)
                .searchable(text: $model.search, prompt: "搜索已载入的对话")
                .refreshable { await model.refresh(manual: true) }
                .navigationTitle("OPL Link")
                .toolbar {
                    ToolbarItem(placement: .topBarTrailing) {
                        Button { startConversation() } label: { Image(systemName: "square.and.pencil") }
                            .accessibilityLabel("新对话").accessibilityIdentifier("newConversation")
                            .disabled(model.launchTargets.isEmpty)
                    }
                    ToolbarItem(placement: .bottomBar) {
                        Button { settings = true } label: { Label("设置", systemImage: "gearshape") }
                            .accessibilityIdentifier("settingsButton")
                    }
                    ToolbarItem(placement: .bottomBar) {
                        Button { Task { await model.toggleArchive() } } label: { Label(model.showArchived ? "最近对话" : "已归档", systemImage: model.showArchived ? "bubble.left" : "archivebox") }
                    }
                }
            } detail: {
                if let session = model.focusedSession, model.isShowingConversationDetail {
                    ConversationScreen(model: session, onShowOverview: model.hasComputers ? { openOverview() } : nil)
                        .id(session.viewID)
                } else if model.hasComputers {
                    WorkspaceOverviewScreen(
                        model: model,
                        pendingRequests: pendingRequests,
                        now: now,
                        onStartConversation: { startConversation() },
                        onOpenConversation: { session, conversation in
                            openDetail(session)
                            Task { await session.open(conversation) }
                        },
                        onOpenRequest: { item in
                            openDetail(item.session)
                            Task { await item.session.openRequest(item.request) }
                        }
                    )
                } else {
                    ConnectWelcome(model: model)
                }
            }
            .navigationSplitViewStyle(.balanced)
            .background(LinkTheme.canvas)
        }
        .onChange(of: model.hasComputers) { _, available in compactColumn = available ? .sidebar : .detail }
        .onChange(of: model.computerFilter) { _, _ in
            compactColumn = .sidebar
            if let current = model.harnessFilter, !model.agentFilterOptions.contains(where: { $0.id == current }) {
                model.harnessFilter = nil
            }
        }
        .onChange(of: model.gatewayProfile?.id) {
            requests = false
            renamed = nil
            renameText = ""
            archived = nil
            model.harnessFilter = nil
            model.runningOnlyFilter = false
        }
        .onAppear { compactColumn = model.hasComputers ? .sidebar : .detail }
        .sheet(isPresented: $model.connectionSheet) { PairingSheet(model: model) }
        .sheet(isPresented: $model.gatewaySheet) { GatewaySheet(model: model) }
        .sheet(isPresented: $settings) { SettingsSheet(model: model) }
        .sheet(isPresented: $requests) {
            NavigationStack {
                List(pendingRequests) { item in
                    let request = item.request
                    Button {
                        requests = false
                        openDetail(item.session)
                        Task { await item.session.openRequest(request, afterDismissal: true) }
                    } label: {
                        VStack(alignment: .leading, spacing: 5) {
                            Text(request.title).font(.headline).foregroundStyle(LinkTheme.ink)
                            Text("\(model.sessionDisplayName(item.session)) · \(item.session.projection.conversations.first(where: { $0.id == request.threadID })?.title ?? "桌面对话")").font(.subheadline).foregroundStyle(LinkTheme.muted)
                            Text(request.detail).font(.caption).lineLimit(2).foregroundStyle(LinkTheme.muted)
                        }
                    }
                }
                .navigationTitle("待你处理").toolbar { ToolbarItem(placement: .confirmationAction) { Button("完成") { requests = false } } }
            }.presentationDetents([.medium, .large])
        }
        .sheet(item: pendingRequest) { item in RequestSheet(model: item.session, request: item.request) }
        .alert("重命名对话", isPresented: Binding(get: { renamed != nil }, set: { if !$0 { renamed = nil } })) {
            TextField("名称", text: $renameText)
            Button("保存") { if let renamed { let title = renameText; Task { await renamed.session.rename(renamed.conversation, to: title) } }; renamed = nil }
            Button("取消", role: .cancel) { renamed = nil }
        }
        .confirmationDialog(archived?.conversation.archived == true ? "恢复这段对话？" : "归档这段对话？", isPresented: Binding(get: { archived != nil }, set: { if !$0 { archived = nil } }), titleVisibility: .visible) {
            Button(archived?.conversation.archived == true ? "恢复对话" : "归档对话") { if let archived { Task { await archived.session.archive(archived.conversation) } }; archived = nil }
        } message: { Text("文件和对话内容会保留在电脑上。") }
        .confirmationDialog("选择开始新对话的电脑与 Agent", isPresented: $newConversationTargetDialog, titleVisibility: .visible) {
            ForEach(model.launchTargets) { target in
                Button(target.label) { startConversation(on: target.session, harnessID: target.harness.id) }
            }
        }
    }

    private var filterBarSection: some View {
        Section {
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 8) {
                    if model.agentFilterOptions.count > 1 || model.harnessFilter != nil {
                        agentFilterMenu
                    }
                    Spacer(minLength: 0)
                    if model.activeRunningConversationCount > 0 || model.runningOnlyFilter {
                        runningQuickFilterButton
                    }
                }
                VStack(alignment: .leading, spacing: 6) {
                    if model.agentFilterOptions.count > 1 || model.harnessFilter != nil {
                        agentFilterMenu
                    }
                    if model.activeRunningConversationCount > 0 || model.runningOnlyFilter {
                        runningQuickFilterButton
                    }
                }
            }
            .listRowInsets(EdgeInsets(top: 4, leading: 12, bottom: 4, trailing: 12))
            .listRowBackground(Color.clear)
            .listRowSeparator(.hidden)
        }
    }

    private var selectedAgentOption: AppModel.AgentFilterOption? {
        guard let id = model.harnessFilter else { return nil }
        return model.agentFilterOptions.first { $0.id == id }
    }

    private var agentFilterMenu: some View {
        let activeFilter = model.harnessFilter != nil
        let currentTitle = selectedAgentOption?.name
            ?? model.harnessFilter.map { HarnessInfo.canonicalDisplayName(id: $0) }
            ?? "全部 Agent"
        let currentCount = selectedAgentOption?.totalCount ?? model.totalVisibleConversationCount
        return Menu {
            Button {
                model.harnessFilter = nil
            } label: {
                Label(
                    "全部 Agent（\(model.totalVisibleConversationCount)）",
                    systemImage: model.harnessFilter == nil ? "checkmark" : "square.stack.3d.up"
                )
            }
            .accessibilityIdentifier("harnessFilter-all")

            Divider()

            ForEach(model.agentFilterOptions) { option in
                Button {
                    model.harnessFilter = option.id
                } label: {
                    let countSuffix = option.runningCount > 0
                        ? "（\(option.totalCount) · \(option.runningCount) 运行中）"
                        : "（\(option.totalCount)）"
                    Label(
                        "\(option.name)\(countSuffix)",
                        systemImage: model.harnessFilter == option.id ? "checkmark" : "cpu"
                    )
                }
                .accessibilityIdentifier("harnessFilter-\(option.id)")
            }
        } label: {
            HStack(spacing: 6) {
                Text(currentTitle)
                    .lineLimit(1)
                    .truncationMode(.tail)
                Text("\(currentCount)")
                    .font(.caption2.monospacedDigit())
                    .foregroundStyle(activeFilter ? LinkTheme.onAccent.opacity(0.85) : LinkTheme.muted)
                Image(systemName: "chevron.up.chevron.down")
                    .font(.caption2)
                    .foregroundStyle(activeFilter ? LinkTheme.onAccent.opacity(0.85) : LinkTheme.muted)
            }
            .font(.caption.weight(activeFilter ? .semibold : .medium))
            .padding(.horizontal, 12)
            .padding(.vertical, 7)
            .foregroundStyle(activeFilter ? LinkTheme.onAccent : LinkTheme.ink)
            .background(activeFilter ? LinkTheme.accent : LinkTheme.surface, in: Capsule())
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("agentFilterMenu")
    }

    private var runningQuickFilterButton: some View {
        let active = model.runningOnlyFilter
        return Button {
            model.runningOnlyFilter.toggle()
        } label: {
            HStack(spacing: 5) {
                Image(systemName: "circle.dotted")
                    .font(.caption2)
                Text("运行中 \(model.activeRunningConversationCount)")
                    .monospacedDigit()
            }
            .font(.caption.weight(active ? .semibold : .medium))
            .padding(.horizontal, 11)
            .padding(.vertical, 7)
            .foregroundStyle(active ? LinkTheme.onAccent : LinkTheme.ink)
            .background(active ? LinkTheme.accent : LinkTheme.surface, in: Capsule())
            .fixedSize(horizontal: true, vertical: false)
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("runningOnlyFilter")
    }

    private var overviewEntrySection: some View {
        Section {
            Button {
                openOverview()
            } label: {
                HStack(spacing: 10) {
                    Image(systemName: "square.grid.2x2")
                        .foregroundStyle(LinkTheme.accent)
                    Text("工作台总览")
                        .font(.subheadline.weight(.medium))
                        .foregroundStyle(LinkTheme.ink)
                    Spacer()
                    if model.activeRunningConversationCount > 0 {
                        Text("\(model.activeRunningConversationCount) 运行中")
                            .font(.caption)
                            .foregroundStyle(LinkTheme.muted)
                    } else if !model.unreadCompletedOverviewItems.isEmpty {
                        Text("\(model.unreadCompletedOverviewItems.count) 新完成")
                            .font(.caption)
                            .foregroundStyle(LinkTheme.accent)
                    }
                }
            }
            .accessibilityIdentifier("workspaceOverviewButton")
        }
    }

    private var pendingRequests: [OwnedRequest] {
        model.visibleSessions.flatMap { session in
            session.online ? session.projection.requests.map { OwnedRequest(session: session, request: $0) } : []
        }
    }
    private var pendingRequest: Binding<OwnedRequest?> {
        Binding {
            guard let session = model.focusedSession, let request = session.pendingRequest else { return nil }
            return OwnedRequest(session: session, request: request)
        } set: { item in
            if item == nil { model.focusedSession?.pendingRequest = nil }
        }
    }

    private func openDetail(_ session: HostSession) {
        model.focus(session)
        compactColumn = .detail
        visibility = expanded ? .all : .automatic
    }
    private func openOverview() {
        model.showOverview()
        compactColumn = .detail
        visibility = expanded ? .all : .automatic
    }
    private func startConversation() {
        let onlineWritableSessions = model.visibleSessions.filter(\.online)
        if onlineWritableSessions.count == 1, let session = onlineWritableSessions.first,
           let harnessID = model.preferredHarnessID(on: session) ?? (session.writableHarnesses.isEmpty ? "codex" : nil) {
            startConversation(on: session, harnessID: harnessID)
            return
        }
        if let filter = model.harnessFilter {
            let matching = model.launchTargets.filter { $0.harness.filterID == filter }
            if matching.count == 1, let only = matching.first {
                startConversation(on: only.session, harnessID: only.harness.id)
                return
            }
        }
        let targets = model.launchTargets
        if targets.count == 1, let only = targets.first {
            startConversation(on: only.session, harnessID: only.harness.id)
        } else {
            newConversationTargetDialog = true
        }
    }
    private func startConversation(on session: HostSession, harnessID: String, workspace: String? = nil) {
        session.newConversation(harnessID: harnessID, workspace: workspace)
        openDetail(session)
    }
    @ViewBuilder private func computer(_ host: GatewayHost, now: Date) -> some View {
        let session = model.session(for: host)
        let groups = session?.groups(matching: model.search, harnessFilter: model.harnessFilter, runningOnly: model.runningOnlyFilter) ?? []
        if session?.online != true || (groups.isEmpty && model.search.isEmpty && model.harnessFilter == nil && !model.runningOnlyFilter) {
            Section {
                Label(model.computerStatus(host), systemImage: session?.online == true ? "link" : "wifi.slash")
                    .font(.caption).foregroundStyle(LinkTheme.muted)
                    .accessibilityIdentifier("computer-status-\(host.id)")
                if let error = model.connectionError(for: host), session?.online != true {
                    Text(error).font(.caption).foregroundStyle(.red)
                }
                if model.isPaused(host) {
                    Button("扫码重新连接") { model.connectionSheet = true }
                } else if host.online, model.connectionError(for: host) != nil {
                    Button("重新连接") { model.retryComputer(host) }.disabled(model.connecting(to: host))
                }
            } header: { Text(model.gatewayHostDisplayName(host)) }
        }
        if let session { directory(session, groups: groups, now: now) }
    }

    @ViewBuilder private func directory(_ session: HostSession, groups suppliedGroups: [WorkspaceGroup]? = nil, now: Date) -> some View {
        let groups = suppliedGroups ?? session.groups(matching: model.search, harnessFilter: model.harnessFilter, runningOnly: model.runningOnlyFilter)
        if session === model.pairedSession, !session.demo {
            Section {
                Label(session.connectionStatus, systemImage: session.online ? "link" : "wifi.slash")
                if let error = session.error {
                    Text(error).font(.caption).foregroundStyle(.red)
                    Button("重新连接") { Task { await session.reconnect() } }.disabled(session.connecting)
                }
            } header: { Text(session.deviceName) }
        }
        ForEach(groups) { group in
            Section {
                ForEach(group.conversations, id: \.compositeKey) { conversation in
                    Button {
                        openDetail(session)
                        Task { await session.open(conversation) }
                    } label: {
                        ConversationRow(
                            conversation: conversation,
                            pinned: session.isPinned(conversation),
                            unreadCompleted: session.isUnreadCompleted(conversation),
                            harnessFilter: model.harnessFilter,
                            now: now
                        )
                        .foregroundStyle(LinkTheme.ink)
                    }
                    .accessibilityIdentifier("thread-\(conversation.id)")
                    .accessibilityAddTraits(
                        session === model.focusedSession
                            && session.selection == conversation.id
                            && (session.selectedConversation?.compositeKey == nil || session.selectedConversation?.compositeKey == conversation.compositeKey)
                            ? .isSelected
                            : []
                    )
                    .contextMenu {
                        Button { session.togglePin(conversation) } label: { Label(session.isPinned(conversation) ? "取消置顶" : "置顶", systemImage: "pin") }
                        if !conversation.readOnly {
                            Button { renamed = OwnedConversation(session: session, conversation: conversation); renameText = conversation.title } label: { Label("重命名", systemImage: "pencil") }.disabled(!session.online || session.demo)
                        }
                        if session.canArchive(conversation) {
                            Button { archived = OwnedConversation(session: session, conversation: conversation) } label: { Label(conversation.archived ? "恢复对话" : "归档对话", systemImage: "archivebox") }.disabled(!session.online || session.demo)
                        }
                    }
                }
            } header: {
                HStack(alignment: .center, spacing: 8) {
                    VStack(alignment: .leading, spacing: 3) {
                        if model.computerFilter == nil, model.visibleSessions.count > 1 {
                            Text("\(model.sessionDisplayName(session)) · \(group.title)")
                        } else {
                            Text(group.title)
                        }
                        if groups.filter({ $0.title == group.title }).count > 1 { Text(group.workspace).font(.caption2).lineLimit(1) }
                    }
                    Spacer()
                    if group.waitingCount > 0 {
                        Text("\(group.waitingCount) 待处理")
                            .font(.caption2.weight(.medium))
                            .foregroundStyle(LinkTheme.attention)
                    } else if group.runningCount > 0 {
                        Text("\(group.runningCount) 运行中")
                            .font(.caption2.monospacedDigit())
                            .foregroundStyle(LinkTheme.muted)
                    }
                    if !group.isProjectless && !group.workspace.isEmpty && session.online,
                       let targetHarnessID = model.preferredHarnessID(on: session) {
                        Button {
                            startConversation(on: session, harnessID: targetHarnessID, workspace: group.workspace)
                        } label: {
                            Image(systemName: "plus.circle")
                                .font(.body)
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel("在 \(group.title) 新建对话")
                    }
                }.foregroundStyle(LinkTheme.muted)
            }
        }
        if groups.isEmpty, session.online, model.search.isEmpty {
            let emptyTitle = if model.runningOnlyFilter {
                "当前没有运行中的对话"
            } else if model.harnessFilter != nil {
                "该 Agent 暂无对话"
            } else if model.showArchived {
                "暂无归档对话"
            } else {
                "还没有对话"
            }
            ContentUnavailableView(emptyTitle, systemImage: "bubble.left.and.bubble.right")
                .listRowSeparator(.hidden)
        }
    }

    private var deviceSection: some View {
        Section {
            Menu {
                if model.gatewayProfile != nil {
                    Button { model.filterComputers(nil) } label: { Label("全部电脑", systemImage: model.computerFilter == nil ? "checkmark" : "rectangle.2.swap") }
                    ForEach(model.gatewayHosts) { host in
                        Button { model.filterComputers(host.id) } label: {
                            Label(model.gatewayHostDisplayName(host), systemImage: host.id == model.computerFilter ? "checkmark" : "desktopcomputer")
                        }.accessibilityIdentifier("filter-computer-\(host.id)")
                    }
                    Divider()
                }
                if model.gatewayProfile == nil || model.pairedSession != nil {
                    ForEach(model.availablePairings) { device in
                        Button { Task { await model.selectDevice(device.id) } } label: { Text(device.displayName) }
                    }
                }
                Button { model.openGateway() } label: {
                    Label(model.gatewayProfile == nil ? "登录 OPL Gateway" : "账号和电脑", systemImage: "person.crop.circle")
                }
                Button { model.connectionSheet = true } label: { Label("扫码连接电脑", systemImage: "qrcode.viewfinder") }
            } label: {
                HStack(spacing: 12) {
                    Image(systemName: "desktopcomputer").font(.title3)
                    VStack(alignment: .leading, spacing: 4) {
                        if let filtered = model.gatewayHosts.first(where: { $0.id == model.computerFilter }) {
                            Text(model.gatewayHostDisplayName(filtered)).font(.headline)
                            Text(model.computerStatus(filtered)).font(.caption).foregroundStyle(LinkTheme.muted)
                        } else if model.gatewayProfile != nil {
                            Text("全部电脑").font(.headline)
                            Text("\(model.connectedCount) 台已连接").font(.caption).foregroundStyle(LinkTheme.muted)
                        } else {
                            Text(model.pairedSession?.deviceName ?? "尚未连接").font(.headline)
                            Text(model.pairedSession?.connectionStatus ?? "连接电脑").font(.caption).foregroundStyle(LinkTheme.muted)
                        }
                    }
                    Spacer()
                    Image(systemName: "chevron.down").font(.caption).foregroundStyle(LinkTheme.muted)
                }.padding(.vertical, 5).foregroundStyle(LinkTheme.ink)
            }.accessibilityIdentifier("computerFilter")
        }
    }
}

private struct OwnedConversation {
    let session: HostSession
    let conversation: Conversation
}

struct OwnedRequest: Identifiable {
    let session: HostSession
    let request: PendingRequest
    var id: String { "\(request.ownerEpoch?.uuidString ?? "local"):\(request.id)" }
}

struct ConversationRow: View {
    let conversation: Conversation
    let pinned: Bool
    var unreadCompleted: Bool = false
    var harnessFilter: String? = nil
    var now: Date = Date()

    var body: some View {
        HStack(alignment: .top, spacing: 10) {
            VStack(alignment: .leading, spacing: 5) {
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    if unreadCompleted && conversation.state != .running && conversation.state != .waiting {
                        Circle()
                            .fill(LinkTheme.accent)
                            .frame(width: 7, height: 7)
                            .accessibilityHidden(true)
                    }
                    Text(conversation.title)
                        .font(.body.weight(unreadCompleted ? .semibold : .medium))
                        .lineLimit(2)
                    if pinned { Image(systemName: "pin.fill").font(.caption2).foregroundStyle(LinkTheme.muted) }
                }
                HStack(spacing: 8) {
                    if let badge = conversation.sourceBadge(harnessFilter: harnessFilter) {
                        Text(badge)
                            .font(.caption2.weight(.medium))
                            .padding(.horizontal, 6)
                            .padding(.vertical, 2)
                            .foregroundStyle(LinkTheme.muted)
                            .background(LinkTheme.inset, in: Capsule())
                    }
                    if conversation.state != .idle {
                        RunStatusLabel(state: conversation.state).font(.caption.weight(.medium))
                    } else if unreadCompleted {
                        Text("新完成")
                            .font(.caption.weight(.medium))
                            .foregroundStyle(LinkTheme.accent)
                    }
                    Text(Conversation.relativeTimeLabel(for: conversation.updatedAt, now: now))
                        .font(.caption)
                        .foregroundStyle(LinkTheme.muted)
                }
            }
        }
        .padding(.vertical, 5)
        .accessibilityElement(children: .combine)
    }
}

struct WorkspaceOverviewScreen: View {
    @Bindable var model: AppModel
    let pendingRequests: [OwnedRequest]
    let now: Date
    let onStartConversation: () -> Void
    let onOpenConversation: (HostSession, Conversation) -> Void
    let onOpenRequest: (OwnedRequest) -> Void

    private var runningItems: [AppModel.OverviewConversationItem] { model.runningOverviewItems }
    private var unreadItems: [AppModel.OverviewConversationItem] { model.unreadCompletedOverviewItems }
    private var recentItems: [AppModel.OverviewConversationItem] { model.recentOverviewItems }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 24) {
                headerSection
                metricsGrid

                if !pendingRequests.isEmpty {
                    pendingSection
                }
                if !runningItems.isEmpty {
                    conversationSection(
                        title: "正在运行 · \(runningItems.count)",
                        symbol: "circle.dotted",
                        items: runningItems
                    )
                }
                if !unreadItems.isEmpty {
                    conversationSection(
                        title: "刚完成 · \(unreadItems.count)",
                        symbol: "checkmark.circle",
                        items: unreadItems
                    )
                }
                if !recentItems.isEmpty {
                    conversationSection(
                        title: "最近对话",
                        symbol: "clock",
                        items: recentItems
                    )
                }
                if pendingRequests.isEmpty && runningItems.isEmpty && unreadItems.isEmpty && recentItems.isEmpty {
                    quietStateCard
                }
            }
            .padding(.horizontal, 22)
            .padding(.top, 20)
            .padding(.bottom, 28)
            .frame(maxWidth: 760)
            .frame(maxWidth: .infinity)
        }
        .background(LinkTheme.canvas)
        .navigationTitle("工作台总览")
        .navigationBarTitleDisplayMode(.inline)
    }

    private var headerSection: some View {
        HStack(alignment: .center, spacing: 14) {
            VStack(alignment: .leading, spacing: 6) {
                Text(headerTitle)
                    .font(.title2.bold())
                    .foregroundStyle(LinkTheme.ink)
                Text(headerSubtitle)
                    .font(.subheadline)
                    .foregroundStyle(LinkTheme.muted)
            }
            Spacer(minLength: 8)
            if !model.launchTargets.isEmpty {
                Button {
                    onStartConversation()
                } label: {
                    Label("新对话", systemImage: "square.and.pencil")
                        .font(.subheadline.weight(.semibold))
                        .padding(.horizontal, 14)
                        .padding(.vertical, 8)
                }
                .buttonStyle(.borderedProminent)
                .foregroundStyle(LinkTheme.onAccent)
                .buttonBorderShape(.capsule)
                .accessibilityIdentifier("overviewNewConversation")
            }
        }
    }

    private var headerTitle: String {
        if let filtered = model.gatewayHosts.first(where: { $0.id == model.computerFilter }) {
            return model.gatewayHostDisplayName(filtered)
        }
        if model.gatewayProfile != nil {
            return "全部电脑"
        }
        return model.pairedSession?.deviceName ?? "工作台"
    }

    private var headerSubtitle: String {
        let agentScope = model.harnessFilter.map { HarnessInfo.canonicalDisplayName(id: $0) } ?? "全部 Agent"
        if model.gatewayProfile != nil, model.computerFilter == nil {
            return "\(model.connectedCount) 台电脑已连接 · \(agentScope)"
        }
        if let session = model.visibleSessions.first {
            if pendingRequests.isEmpty, runningItems.isEmpty, let preferredID = model.preferredHarnessID(on: session),
               let preferred = session.harnesses.first(where: { $0.id == preferredID }) {
                return "\(session.connectionStatus) · 默认 Agent · \(preferred.executionDisplayName)"
            }
            return "\(session.connectionStatus) · \(agentScope)"
        }
        return agentScope
    }

    private var metricsGrid: some View {
        LazyVGrid(columns: [GridItem(.adaptive(minimum: 150), spacing: 12)], spacing: 12) {
            metricCard(title: "运行中对话", value: "\(runningItems.count)", tint: LinkTheme.ink)
            metricCard(
                title: "待你处理",
                value: "\(pendingRequests.count)",
                tint: pendingRequests.isEmpty ? LinkTheme.muted : LinkTheme.attention
            )
            metricCard(
                title: "新完成未读",
                value: "\(unreadItems.count)",
                tint: unreadItems.isEmpty ? LinkTheme.muted : LinkTheme.accent
            )
            metricCard(
                title: "已载入对话",
                value: "\(model.totalVisibleConversationCount)",
                tint: LinkTheme.muted
            )
        }
    }

    private func metricCard(title: String, value: String, tint: Color) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(title)
                .font(.caption)
                .foregroundStyle(LinkTheme.muted)
            Text(value)
                .font(.title3.weight(.semibold).monospacedDigit())
                .foregroundStyle(tint)
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(LinkTheme.surface, in: RoundedRectangle(cornerRadius: 14))
        .accessibilityElement(children: .combine)
    }

    private var pendingSection: some View {
        VStack(alignment: .leading, spacing: 10) {
            Label("待你处理 · \(pendingRequests.count)", systemImage: "hand.raised")
                .font(.headline)
                .foregroundStyle(LinkTheme.attention)
            ForEach(pendingRequests) { item in
                let threadTitle = item.session.projection.conversations.first(where: { $0.id == item.request.threadID })?.title ?? "桌面对话"
                let hostName = model.sessionDisplayName(item.session)
                Button {
                    onOpenRequest(item)
                } label: {
                    HStack(alignment: .top, spacing: 12) {
                        Image(systemName: item.request.isQuestion ? "questionmark.bubble" : "hand.raised")
                            .font(.body.weight(.semibold))
                            .foregroundStyle(LinkTheme.attention)
                            .padding(.top, 2)
                        VStack(alignment: .leading, spacing: 4) {
                            Text("\(item.request.title) · \(threadTitle)")
                                .font(.subheadline.weight(.semibold))
                                .foregroundStyle(LinkTheme.ink)
                                .lineLimit(2)
                            Text("\(hostName) · \(item.request.detail)")
                                .font(.caption)
                                .foregroundStyle(LinkTheme.muted)
                                .lineLimit(2)
                        }
                        Spacer()
                        Image(systemName: "chevron.right")
                            .font(.caption)
                            .foregroundStyle(LinkTheme.muted)
                    }
                    .padding(14)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(LinkTheme.attentionSurface, in: RoundedRectangle(cornerRadius: 14))
                }
                .buttonStyle(.plain)
                .accessibilityElement(children: .ignore)
                .accessibilityLabel("待处理请求：\(item.request.title)，\(hostName)，\(threadTitle)")
                .accessibilityAddTraits(.isButton)
                .accessibilityIdentifier("overview-request-\(item.request.id)")
            }
        }
    }

    private func conversationSection(
        title: String,
        symbol: String,
        items: [AppModel.OverviewConversationItem]
    ) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            Label(title, systemImage: symbol)
                .font(.headline)
                .foregroundStyle(LinkTheme.ink)
            ForEach(items) { item in
                let hostName = model.sessionDisplayName(item.session)
                let agentName = item.conversation.harnessExecutionName
                Button {
                    onOpenConversation(item.session, item.conversation)
                } label: {
                    HStack(alignment: .center, spacing: 12) {
                        VStack(alignment: .leading, spacing: 5) {
                            HStack(spacing: 6) {
                                if item.unreadCompleted {
                                    Circle()
                                        .fill(LinkTheme.accent)
                                        .frame(width: 7, height: 7)
                                }
                                Text(item.conversation.title)
                                    .font(.subheadline.weight(.semibold))
                                    .foregroundStyle(LinkTheme.ink)
                                    .lineLimit(1)
                            }
                            HStack(spacing: 8) {
                                Text("\(hostName) · \(item.conversation.projectName)")
                                    .lineLimit(1)
                                Text(agentName)
                                    .padding(.horizontal, 6)
                                    .padding(.vertical, 2)
                                    .background(LinkTheme.inset, in: Capsule())
                                Text(Conversation.relativeTimeLabel(for: item.conversation.updatedAt, now: now))
                            }
                            .font(.caption)
                            .foregroundStyle(LinkTheme.muted)
                        }
                        Spacer()
                        if item.conversation.state != .idle {
                            RunStatusLabel(state: item.conversation.state)
                                .font(.caption.weight(.medium))
                        } else if item.unreadCompleted {
                            Text("新完成")
                                .font(.caption.weight(.medium))
                                .foregroundStyle(LinkTheme.accent)
                        }
                        Image(systemName: "chevron.right")
                            .font(.caption)
                            .foregroundStyle(LinkTheme.muted)
                    }
                    .padding(14)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(LinkTheme.surface, in: RoundedRectangle(cornerRadius: 14))
                }
                .buttonStyle(.plain)
                .accessibilityElement(children: .ignore)
                .accessibilityLabel("概览对话：\(hostName)，\(agentName)，\(item.conversation.title)，\(item.unreadCompleted ? "新完成" : item.conversation.state.label)")
                .accessibilityAddTraits(.isButton)
                .accessibilityIdentifier("overview-thread-\(item.conversation.id)")
            }
        }
    }

    private var quietStateCard: some View {
        VStack(alignment: .leading, spacing: 10) {
            Label("当前没有需要立即处理的运行任务", systemImage: "checkmark.circle")
                .font(.headline)
                .foregroundStyle(LinkTheme.ink)
            Text("从左侧目录选择任意历史对话继续跟进，或直接发起一段新的远程对话。")
                .font(.subheadline)
                .foregroundStyle(LinkTheme.muted)
                .lineSpacing(4)
        }
        .padding(18)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(LinkTheme.surface, in: RoundedRectangle(cornerRadius: 16))
    }
}

struct ConnectWelcome: View {
    @Bindable var model: AppModel
    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 28) {
                if let profile = model.gatewayProfile {
                    Text("你的电脑").font(.largeTitle.bold()).accessibilityAddTraits(.isHeader)
                    Text(profile.email).font(.subheadline).foregroundStyle(LinkTheme.muted).textSelection(.enabled)
                    GatewayComputers(model: model)
                    Button("管理 OPL Gateway 账号", systemImage: "person.crop.circle") { model.openGateway() }
                } else {
                    Image(systemName: "link").font(.largeTitle.weight(.semibold)).foregroundStyle(LinkTheme.accent).frame(width: 64, height: 64).accessibilityHidden(true)
                    VStack(alignment: .leading, spacing: 12) {
                        Text("离开电脑，\n工作接着来。").font(.system(.largeTitle, design: .rounded, weight: .bold))
                        Text("登录电脑上使用的 OPL Gateway 账号，继续对话、处理请求和查看文件。")
                            .font(.title3).foregroundStyle(LinkTheme.muted).lineSpacing(5)
                    }
                    Button { model.openGateway() } label: {
                        Label("登录 OPL Gateway", systemImage: "person.crop.circle")
                            .frame(maxWidth: .infinity).padding(.vertical, 9)
                    }
                    .buttonStyle(.borderedProminent).foregroundStyle(LinkTheme.onAccent)
                    .controlSize(.large).buttonBorderShape(.capsule)
                    .accessibilityIdentifier("gatewaySignIn")
                }
                if let error = model.error ?? (model.gatewayProfile == nil && !model.gatewaySheet ? model.gatewayError : nil) {
                    Label(error, systemImage: "exclamationmark.circle").font(.subheadline).foregroundStyle(.red)
                        .accessibilityIdentifier("connectionError")
                }
                Button { model.connectionSheet = true } label: {
                    Label("扫码连接电脑", systemImage: "qrcode.viewfinder").frame(maxWidth: .infinity)
                }.accessibilityIdentifier("connectComputer")
                if model.gatewayProfile == nil {
                    Button("先看看演示") { model.loadDemo() }.frame(maxWidth: .infinity).foregroundStyle(LinkTheme.muted)
                }
            }.padding(28).frame(maxWidth: 560).frame(maxWidth: .infinity)
        }
        .refreshable { await model.refreshGatewayHosts(manual: true) }
        .navigationTitle("OPL Link").navigationBarTitleDisplayMode(.inline)
    }
}

private struct GatewayComputers: View {
    let model: AppModel

    var body: some View {
        if let error = model.gatewayError ?? model.gatewayDirectoryError {
            Label(error, systemImage: "exclamationmark.circle")
                .font(.subheadline).foregroundStyle(.red)
                .accessibilityIdentifier("gatewayError")
        }
        if model.gatewayHosts.isEmpty {
            if model.gatewayRefreshing {
                ProgressView("正在查找电脑…")
            } else {
                Text("在电脑上启动 OPL Link Host 或打开 OPL App，登录同一账号即可自动发现。")
                    .font(.subheadline).foregroundStyle(LinkTheme.muted)
            }
        }
        Section("电脑") {
            ForEach(model.gatewayHosts) { host in
                HStack(spacing: 8) {
                    Button { model.connectGatewayHost(host) } label: {
                        HStack(spacing: 12) {
                            Image(systemName: "desktopcomputer").accessibilityHidden(true)
                            VStack(alignment: .leading, spacing: 4) {
                                Text(model.gatewayHostDisplayName(host)).font(.headline).foregroundStyle(LinkTheme.ink)
                                if let error = model.connectionError(for: host) {
                                    Text("连接失败").font(.caption.weight(.medium)).foregroundStyle(.red)
                                    Text(error).font(.caption2).foregroundStyle(.red).lineLimit(3)
                                } else {
                                    Text(model.computerStatus(host)).font(.caption).foregroundStyle(LinkTheme.muted)
                                }
                            }
                            Spacer()
                            if model.connecting(to: host) { ProgressView().accessibilityLabel("正在连接") }
                            else if model.computerFilter == host.id { Image(systemName: "checkmark").accessibilityLabel("当前电脑") }
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(.vertical, 4)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .disabled(model.gatewaySigningOut)
                    .accessibilityIdentifier("gatewayHost-\(host.id)")

                    Menu {
                        if host.online {
                            Button("重新连接", systemImage: "arrow.clockwise") { model.retryComputer(host) }
                                .disabled(model.connecting(to: host))
                        }
                        Button("从此 iPhone 移除", systemImage: "eye.slash", role: .destructive) {
                            model.removeGatewayHostFromThisPhone(host)
                        }
                        .accessibilityIdentifier("hideGatewayHost-\(host.id)")
                    } label: {
                        Image(systemName: "ellipsis.circle")
                            .font(.title3)
                            .foregroundStyle(LinkTheme.muted)
                            .padding(.horizontal, 4)
                    }
                    .accessibilityLabel("管理 \(model.gatewayHostDisplayName(host))")
                    .accessibilityIdentifier("manageGatewayHost-\(host.id)")
                }
            }
        }
        if !model.hiddenGatewayHosts.isEmpty {
            Section("已从此 iPhone 移除") {
                Text("这些电脑只从本机列表隐藏，不会关闭电脑或更改 OPL Gateway 登记。")
                    .font(.caption).foregroundStyle(LinkTheme.muted)
                ForEach(model.hiddenGatewayHosts) { host in
                    Button { model.restoreGatewayHostOnThisPhone(host) } label: {
                        Label(model.gatewayHostDisplayName(host), systemImage: "arrow.uturn.backward")
                    }
                    .accessibilityIdentifier("restoreGatewayHost-\(host.id)")
                }
            }
        }
        Button("刷新电脑", systemImage: "arrow.clockwise") { Task { await model.refreshGatewayHosts(manual: true) } }
            .disabled(model.gatewayRefreshing || model.gatewaySigningOut)
    }
}

private struct GatewaySheet: View {
    let model: AppModel
    @Environment(\.dismiss) private var dismiss
    @State private var email = ""
    @State private var password = ""
    @State private var code = ""
    @State private var confirmSignOut = false

    var body: some View {
        NavigationStack {
            Form {
                if let profile = model.gatewayProfile {
                    Section("当前账号") { Text(profile.email).textSelection(.enabled) }
                    Section("电脑") { GatewayComputers(model: model) }
                    Button("退出 OPL Gateway", role: .destructive) { confirmSignOut = true }
                        .disabled(model.gatewaySigningOut)
                } else {
                    signInFields
                }
            }
            .navigationTitle(model.gatewayProfile == nil ? "登录 OPL Gateway" : "OPL Gateway")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("完成") { dismiss() }.disabled(model.gatewaySigningIn || model.gatewaySigningOut)
                }
            }
            .task { await model.refreshGatewayHosts() }
            .interactiveDismissDisabled(model.gatewaySigningIn || model.gatewaySigningOut)
            .onChange(of: model.gatewayVerificationRequired) { _, requested in if requested { password = "" } }
            .confirmationDialog("退出 OPL Gateway？", isPresented: $confirmSignOut, titleVisibility: .visible) {
                Button("退出登录", role: .destructive) { Task { await model.signOutGateway() } }
            }
        }
    }

    @ViewBuilder private var signInFields: some View {
        Section {
            if model.gatewayVerificationRequired {
                TextField("动态验证码", text: $code)
                    .textContentType(.oneTimeCode).keyboardType(.numberPad)
                    .accessibilityIdentifier("gatewayVerificationCode")
            } else {
                TextField("邮箱", text: $email)
                    .textContentType(.username).keyboardType(.emailAddress)
                    .textInputAutocapitalization(.never).autocorrectionDisabled()
                    .accessibilityIdentifier("gatewayEmail")
                SecureField("密码", text: $password).textContentType(.password)
                    .accessibilityIdentifier("gatewayPassword")
            }
        }
        if let error = model.gatewayError {
            Label(error, systemImage: "exclamationmark.circle").font(.subheadline).foregroundStyle(.red)
        }
        Button {
            let submittedPassword = password
            password = ""
            Task { await model.signInGateway(email: email, password: submittedPassword, code: code) }
        } label: {
            if model.gatewaySigningIn { ProgressView("正在登录…") }
            else { Text(model.gatewayVerificationRequired ? "验证并登录" : "登录") }
        }
        .disabled(model.gatewaySigningIn || (model.gatewayVerificationRequired ? code.isEmpty : email.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || password.isEmpty))
        .accessibilityIdentifier("gatewaySubmitSignIn")
    }
}

struct SettingsSheet: View {
    @Bindable var model: AppModel
    @Environment(\.dismiss) private var dismiss
    @State private var revoke: HostSession?
    var body: some View {
        NavigationStack {
            List {
                Section("当前连接") {
                    ForEach(model.activeSessions.filter { $0.connection != nil }, id: \.viewID) { session in
                        LabeledContent(session.deviceName, value: session.connectionStatus)
                        if let peer = session.connection?.remote { LabeledContent("电脑身份", value: peer.fingerprint).font(.subheadline.monospaced()) }
                        if session.multiHarnessSupported {
                            ForEach(unifiedHarnesses(for: session), id: \.id) { item in
                                LabeledContent("  \(item.name)", value: item.badge).font(.subheadline)
                            }
                        }
                        Button("撤销与\(session.deviceName)的连接", role: .destructive) { revoke = session }
                            .disabled(!session.online)
                    }
                    Button(model.gatewayProfile == nil ? "登录 OPL Gateway" : "账号和电脑") {
                        dismiss()
                        Task { try? await Task.sleep(for: .milliseconds(300)); model.openGateway() }
                    }
                    Button("扫码连接电脑") { dismiss(); Task { try? await Task.sleep(for: .milliseconds(300)); model.connectionSheet = true } }
                }
                Section("使用说明") {
                    Text("任务在电脑上的 Codex、Claude Code、Antigravity、DeepSeek Harness 等 Agent 中执行。电脑需开机、联网，并运行 OPL Link Host 或 OPL App。")
                    Text("已读过的对话会在手机本地加密缓存以实现秒开，但一切更新与写入仍以在线电脑为唯一权威。")
                    Text("离开 App 后的进展，回到 App 即可自动同步查看。")
                }.font(.subheadline).foregroundStyle(LinkTheme.muted)
                Section {
                    Text("连接诊断").font(.headline).accessibilityIdentifier("transportDiagnosticsTitle")
                    LabeledContent("当前路径", value: diagnosticPath)
                        .accessibilityIdentifier("transportPath")
                    ForEach(["lan", "p2p", "turn", "relay"], id: \.self) { path in
                        LabeledContent(pathLabel(path), value: ByteCountFormatter.string(fromByteCount: Int64(model.transportUsage.paths[path]?.total ?? 0), countStyle: .file))
                    }
                    if model.transportUsage.unclassifiedBytes > 0 {
                        LabeledContent("切换间隔未分类", value: ByteCountFormatter.string(fromByteCount: Int64(model.transportUsage.unclassifiedBytes), countStyle: .file))
                    }
                    if let share = model.transportUsage.relayShare { LabeledContent("已分类流量中继占比", value: share.formatted(.percent.precision(.fractionLength(1)))) }
                    Text("本机已观测的加密业务流量，包含发送与接收；不含信令和网络开销，不代表服务器账单。断线前未采样的流量可能缺失。")
                        .font(.caption).foregroundStyle(LinkTheme.muted)
                    ShareLink(item: model.transportUsage.report()) { Label("分享流量统计", systemImage: "square.and.arrow.up") }
                    Button("清除流量统计") { model.resetTransportUsage() }
                }
                Section {
                    if model.pairedSession?.demo == true { Button("退出演示") { model.exitDemo(); dismiss() } }
                    else if model.gatewayProfile == nil { Button("查看演示") { model.loadDemo(); dismiss() } }
                }
                Section {
                    Link("隐私政策", destination: URL(string: "https://github.com/gaofeng21cn/opl-link/blob/main/docs/privacy-policy.md")!)
                    Link("技术支持与反馈", destination: URL(string: "https://github.com/gaofeng21cn/opl-link/blob/main/docs/ios-support.md")!)
                    LabeledContent("OPL Link", value: "2.0 · 通用原生伴侣")
                }
            }
            .navigationTitle("设置").navigationBarTitleDisplayMode(.inline)
            .task { await model.sampleTransport() }
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("完成") { dismiss() } } }
            .confirmationDialog("撤销这台手机的连接？", isPresented: Binding(get: { revoke != nil }, set: { if !$0 { revoke = nil } }), titleVisibility: .visible) {
                Button("撤销连接", role: .destructive) { if let revoke { Task { await model.disconnect(revoke) } } }
            } message: { Text("电脑上的对话和文件会保留。") }
        }
    }
    private var diagnosticPath: String {
        if let session = model.focusedSession ?? model.visibleSessions.first, model.visibleSessions.count <= 1 || model.focusedSession != nil {
            return session.online && !session.demo ? pathLabel(session.transportEvidence?.selectedTransport) : session.connectionStatus
        }
        return model.activeSessions.isEmpty ? "尚未连接" : "\(model.connectedCount) 台已连接"
    }
    private func unifiedHarnesses(for session: HostSession) -> [(id: String, name: String, badge: String)] {
        var order: [String] = []
        var grouped: [String: [HarnessInfo]] = [:]
        for harness in session.harnesses {
            let key = harness.filterID
            if grouped[key] == nil { order.append(key) }
            grouped[key, default: []].append(harness)
        }
        return order.sorted { a, b in
            let ar = HarnessInfo.filterSortRank(a), br = HarnessInfo.filterSortRank(b)
            return ar == br ? a < b : ar < br
        }.compactMap { key in
            guard let items = grouped[key], let first = items.first else { return nil }
            let onlineItems = items.filter(\.online)
            let badge: String = if onlineItems.isEmpty {
                first.statusDetail ?? "未运行"
            } else if onlineItems.allSatisfy(\.isReadOnly) {
                "只读监控"
            } else {
                "可操作"
            }
            return (id: key, name: first.displayName, badge: badge)
        }
    }
    private func pathLabel(_ path: String?) -> String {
        switch path {
        case "lan": "局域网直连"
        case "p2p": "互联网直连"
        case "turn": "TURN 中继"
        case "relay": "兼容中继"
        default: "正在确认"
        }
    }
}
