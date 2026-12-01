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
                .onAppear { adapt(to: geometry.size) }
                .onChange(of: geometry.size) { _, size in adapt(to: size) }
                .onChange(of: dynamicTypeSize) { _, _ in adapt(to: geometry.size) }
        }
    }
    private func adapt(to size: CGSize) {
        let next = size.width >= 840 && !dynamicTypeSize.isAccessibilitySize
        guard expanded != next else { return }
        expanded = next
        visibility = next ? .all : .automatic
    }
    private var navigation: some View {
        NavigationSplitView(columnVisibility: $visibility, preferredCompactColumn: $compactColumn) {
            List {
                deviceSection
                if model.availableHarnessKinds.count > 1 {
                    harnessFilterSection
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
                        }
                    }
                }
                if model.gatewayProfile != nil, model.pairedSession?.demo != true {
                    ForEach(model.gatewayHosts.filter { model.computerFilter == nil || $0.id == model.computerFilter }) { host in
                        computer(host)
                    }
                }
                if let session = model.pairedSession, model.computerFilter == nil { directory(session) }
            }
            .listStyle(.sidebar)
            .scrollContentBackground(.hidden)
            .background(LinkTheme.canvas)
            .navigationSplitViewColumnWidth(min: 240, ideal: 280, max: 320)
            .searchable(text: $model.search, prompt: "搜索已载入的对话")
            .refreshable { await model.refresh() }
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
            if let session = model.focusedSession {
                ConversationScreen(model: session)
                    .id(session.viewID)
            } else if model.hasComputers {
                ContentUnavailableView("选择对话", systemImage: "bubble.left.and.bubble.right")
            } else {
                ConnectWelcome(model: model)
            }
        }
        .navigationSplitViewStyle(.balanced)
        .background(LinkTheme.canvas)
        .onChange(of: model.hasComputers) { _, available in compactColumn = available ? .sidebar : .detail }
        .onChange(of: model.computerFilter) { _, _ in compactColumn = .sidebar }
        .onChange(of: model.gatewayProfile?.id) {
            requests = false
            renamed = nil
            renameText = ""
            archived = nil
            model.harnessFilter = nil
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
                            Text("\(item.session.deviceName) · \(item.session.projection.conversations.first(where: { $0.id == request.threadID })?.title ?? "桌面对话")").font(.subheadline).foregroundStyle(LinkTheme.muted)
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
        .confirmationDialog("在哪个引擎开始新对话？", isPresented: $newConversationTargetDialog, titleVisibility: .visible) {
            ForEach(model.launchTargets) { target in
                Button(target.label) { startConversation(on: target.session, harnessID: target.harness.id) }
            }
        }
    }

    private var harnessFilterSection: some View {
        Section {
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 8) {
                    harnessChip(title: "全部", kind: nil)
                    ForEach(model.availableHarnessKinds, id: \.self) { kind in
                        harnessChip(title: harnessKindLabel(kind), kind: kind)
                    }
                }
                .padding(.vertical, 2)
            }
            .listRowInsets(EdgeInsets(top: 4, leading: 12, bottom: 4, trailing: 12))
            .listRowBackground(Color.clear)
            .listRowSeparator(.hidden)
        }
    }
    private func harnessChip(title: String, kind: String?) -> some View {
        let selected = model.harnessFilter == kind
        return Button {
            model.harnessFilter = kind
        } label: {
            Text(title)
                .font(.caption.weight(selected ? .semibold : .regular))
                .padding(.horizontal, 12)
                .padding(.vertical, 6)
                .foregroundStyle(selected ? LinkTheme.onAccent : LinkTheme.ink)
                .background(selected ? LinkTheme.accent : LinkTheme.surface, in: Capsule())
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("harnessFilter-\(kind ?? "all")")
    }
    private func harnessKindLabel(_ kind: String) -> String {
        switch kind {
        case "codex": "Codex"
        case "antigravity": "AGY"
        case "dsh": "DSH"
        default: kind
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
        visibility = expanded ? .all : .detailOnly
    }
    private func startConversation() {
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
    @ViewBuilder private func computer(_ host: GatewayHost) -> some View {
        let session = model.session(for: host)
        let groups = session?.groups(matching: model.search, harnessKindFilter: model.harnessFilter) ?? []
        if session?.online != true || (groups.isEmpty && model.search.isEmpty && model.harnessFilter == nil) {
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
        if let session { directory(session, groups: groups) }
    }

    @ViewBuilder private func directory(_ session: HostSession, groups suppliedGroups: [WorkspaceGroup]? = nil) -> some View {
        let groups = suppliedGroups ?? session.groups(matching: model.search, harnessKindFilter: model.harnessFilter)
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
                ForEach(group.conversations) { conversation in
                    Button {
                        openDetail(session)
                        Task { await session.open(conversation.id) }
                    } label: {
                        ConversationRow(
                            conversation: conversation,
                            pinned: session.isPinned(conversation.id),
                            harnessFilter: model.harnessFilter
                        )
                        .foregroundStyle(LinkTheme.ink)
                    }
                    .accessibilityIdentifier("thread-\(conversation.id)")
                    .accessibilityAddTraits(session === model.focusedSession && session.selection == conversation.id ? .isSelected : [])
                    .contextMenu {
                        Button { session.togglePin(conversation.id) } label: { Label(session.isPinned(conversation.id) ? "取消置顶" : "置顶", systemImage: "pin") }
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
                            Text("\(session.deviceName) · \(group.title)")
                        } else {
                            Text(group.title)
                        }
                        if groups.filter({ $0.title == group.title }).count > 1 { Text(group.workspace).font(.caption2).lineLimit(1) }
                    }
                    Spacer()
                    if !group.isProjectless && !group.workspace.isEmpty && session.online,
                       let targetHarnessID = session.writableHarnesses.first(where: { $0.id == session.selectedHarnessID })?.id ?? session.writableHarnesses.first?.id {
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
            ContentUnavailableView(model.showArchived ? "暂无归档对话" : "还没有对话", systemImage: "bubble.left.and.bubble.right")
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

private struct OwnedRequest: Identifiable {
    let session: HostSession
    let request: PendingRequest
    var id: String { "\(request.ownerEpoch?.uuidString ?? "local"):\(request.id)" }
}

struct ConversationRow: View {
    let conversation: Conversation
    let pinned: Bool
    var harnessFilter: String? = nil
    var body: some View {
        HStack(alignment: .top, spacing: 10) {
            VStack(alignment: .leading, spacing: 5) {
                HStack(alignment: .firstTextBaseline) {
                    Text(conversation.title).font(.body.weight(.medium)).lineLimit(2)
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
                    if conversation.state != .idle { RunStatusLabel(state: conversation.state).font(.caption.weight(.medium)) }
                    Text(conversation.updatedAt, style: .relative)
                        .font(.caption)
                        .foregroundStyle(LinkTheme.muted)
                }
            }
        }.padding(.vertical, 5)
        .accessibilityElement(children: .combine)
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
        .refreshable { await model.refreshGatewayHosts() }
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
        Button("刷新电脑", systemImage: "arrow.clockwise") { Task { await model.refreshGatewayHosts() } }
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
                    Text("任务在电脑上的 Codex、Antigravity 或 DSH 中执行。电脑需开机、联网，并运行 OPL Link Host 或 OPL App。")
                    Text("已读过的对话会在手机本地加密缓存以实现秒开，但一切更新与写入仍以在线电脑为唯一权威。")
                    Text("此版本没有远程推送。离开 App 后的进展，回到 App 即可同步查看。")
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
                Section { LabeledContent("OPL Link", value: "2.0 · 通用原生伴侣") }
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
            let key = (harness.id == "antigravity-cli" || harness.id == "antigravity-desktop" || harness.kind == "antigravity") ? "antigravity" : harness.id
            if grouped[key] == nil { order.append(key) }
            grouped[key, default: []].append(harness)
        }
        return order.compactMap { key in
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
