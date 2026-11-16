import SwiftUI
import LinkCore

struct RootView: View {
    @Bindable var model: AppModel
    @State private var settings = false
    @State private var requests = false
    @State private var renamed: Conversation?
    @State private var renameText = ""
    @State private var archived: Conversation?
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
            List(selection: Binding(get: { model.selection }, set: { id in if let id { Task { await model.open(id) } } })) {
                deviceSection
                if let error = model.error {
                    Section {
                        Label(error, systemImage: "exclamationmark.circle").font(.subheadline).foregroundStyle(.red)
                        Button("重新连接") { Task { await model.connectSelected() } }.disabled(model.connecting || model.demo)
                    }
                }
                if model.demo {
                    Label("演示模式 · 示例数据", systemImage: "play.circle")
                        .font(.caption).foregroundStyle(LinkTheme.muted).listRowSeparator(.hidden)
                }
                if !model.projection.requests.isEmpty {
                    Section {
                        Button { requests = true } label: {
                            HStack {
                                Image(systemName: "hand.raised").foregroundStyle(LinkTheme.attention)
                                Text("待你处理").foregroundStyle(LinkTheme.ink)
                                Spacer(); Text("\(model.projection.requests.count)").foregroundStyle(LinkTheme.muted)
                            }
                        }
                    }
                }
                ForEach(model.groups) { group in
                    Section {
                        ForEach(group.conversations) { conversation in
                            ConversationRow(conversation: conversation, pinned: model.isPinned(conversation.id))
                                .accessibilityIdentifier("thread-\(conversation.id)")
                                .tag(conversation.id)
                                .contextMenu {
                                    Button { model.togglePin(conversation.id) } label: { Label(model.isPinned(conversation.id) ? "取消置顶" : "置顶", systemImage: "pin") }
                                    Button { renamed = conversation; renameText = conversation.title } label: { Label("重命名", systemImage: "pencil") }.disabled(!model.online || model.demo)
                                    Button { archived = conversation } label: { Label(conversation.archived ? "恢复对话" : "归档对话", systemImage: "archivebox") }.disabled(!model.online || model.demo)
                                }
                        }
                    } header: {
                        VStack(alignment: .leading, spacing: 3) {
                            Text(group.title)
                            if model.groups.filter({ $0.title == group.title }).count > 1 { Text(group.workspace).font(.caption2).lineLimit(1) }
                        }.foregroundStyle(LinkTheme.muted)
                    }
                }
                if model.groups.isEmpty, model.connection != nil || model.demo {
                    ContentUnavailableView(model.showArchived ? "暂无归档对话" : "还没有对话", systemImage: "bubble.left.and.bubble.right", description: Text("在这里开始，或继续电脑上的工作。"))
                        .listRowSeparator(.hidden)
                }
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
                    Button { model.newConversation(); compactColumn = .detail; visibility = expanded ? .all : .detailOnly } label: { Image(systemName: "square.and.pencil") }
                        .accessibilityLabel("新对话").accessibilityIdentifier("newConversation")
                }
                ToolbarItem(placement: .bottomBar) {
                    Button { settings = true } label: { Label("设置", systemImage: "gearshape") }
                        .accessibilityIdentifier("settingsButton")
                }
                ToolbarItem(placement: .bottomBar) {
                    Button { model.showArchived.toggle(); Task { await model.refresh() } } label: { Label(model.showArchived ? "最近对话" : "已归档", systemImage: model.showArchived ? "bubble.left" : "archivebox") }
                }
            }
        } detail: {
            if model.connection == nil && !model.demo { ConnectWelcome(model: model) }
            else { ConversationScreen(model: model) }
        }
        .navigationSplitViewStyle(.balanced)
        .background(LinkTheme.canvas)
        .onChange(of: model.selection) { _, selected in if selected != nil { compactColumn = .detail } }
        .onChange(of: model.demo) { _, demo in compactColumn = demo || model.connection != nil ? .sidebar : .detail }
        .onChange(of: model.selectedConnectionID) { _, id in compactColumn = id != nil || model.demo ? .sidebar : .detail }
        .onAppear { compactColumn = model.connection != nil || model.demo ? .sidebar : .detail }
        .sheet(isPresented: $model.connectionSheet) { PairingSheet(model: model) }
        .sheet(isPresented: $settings) { SettingsSheet(model: model) }
        .sheet(isPresented: $requests) {
            NavigationStack {
                List(model.projection.requests) { request in
                    Button {
                        requests = false
                        Task { await model.openRequest(request, afterDismissal: true) }
                    } label: {
                        VStack(alignment: .leading, spacing: 5) {
                            Text(request.title).font(.headline).foregroundStyle(LinkTheme.ink)
                            Text(model.projection.conversations.first(where: { $0.id == request.threadID })?.title ?? "桌面对话").font(.subheadline).foregroundStyle(LinkTheme.muted)
                            Text(request.detail).font(.caption).lineLimit(2).foregroundStyle(LinkTheme.muted)
                        }
                    }
                }
                .navigationTitle("待你处理").toolbar { ToolbarItem(placement: .confirmationAction) { Button("完成") { requests = false } } }
            }.presentationDetents([.medium, .large])
        }
        .sheet(item: $model.pendingRequest) { request in RequestSheet(model: model, request: request) }
        .alert("重命名对话", isPresented: Binding(get: { renamed != nil }, set: { if !$0 { renamed = nil } })) {
            TextField("名称", text: $renameText)
            Button("保存") { if let renamed { Task { await model.rename(renamed, to: renameText) } }; renamed = nil }
            Button("取消", role: .cancel) { renamed = nil }
        }
        .confirmationDialog(archived?.archived == true ? "恢复这段对话？" : "归档这段对话？", isPresented: Binding(get: { archived != nil }, set: { if !$0 { archived = nil } }), titleVisibility: .visible) {
            Button(archived?.archived == true ? "恢复对话" : "归档对话") { if let archived { Task { await model.archive(archived) } }; archived = nil }
        } message: { Text("文件和对话内容会保留在电脑上。") }
        .overlay(alignment: .top) {
            if model.connecting { ProgressView("正在连接电脑…").padding(12).background(.regularMaterial, in: Capsule()).padding() }
        }
    }
    private var deviceSection: some View {
        Section {
            Menu {
                ForEach(model.connections) { device in
                    Button { Task { await model.selectDevice(device.id) } } label: {
                        if device.id == model.selectedConnectionID { Label(device.name, systemImage: "checkmark") } else { Text(device.name) }
                    }
                }
                Button { model.connectionSheet = true } label: { Label("连接另一台电脑", systemImage: "qrcode.viewfinder") }
            } label: {
                HStack(spacing: 12) {
                    Image(systemName: "desktopcomputer").font(.title3)
                    VStack(alignment: .leading, spacing: 4) {
                        Text(model.deviceName).font(.headline).foregroundStyle(LinkTheme.ink)
                        Label(model.demo ? "示例数据，未连接电脑" : model.online ? "已连接" : model.reconnecting ? "正在重新连接…" : "尚未连接", systemImage: model.demo ? "play.circle" : model.online ? "link" : "wifi.slash")
                            .font(.caption).foregroundStyle(LinkTheme.muted)
                    }
                    Spacer(); Image(systemName: "chevron.down").font(.caption).foregroundStyle(LinkTheme.muted)
                }.padding(.vertical, 5).foregroundStyle(LinkTheme.ink)
            }
        }
    }
}

struct ConversationRow: View {
    let conversation: Conversation
    let pinned: Bool
    var body: some View {
        HStack(alignment: .top, spacing: 10) {
            VStack(alignment: .leading, spacing: 5) {
                HStack(alignment: .firstTextBaseline) {
                    Text(conversation.title).font(.body.weight(.medium)).lineLimit(2)
                    if pinned { Image(systemName: "pin.fill").font(.caption2).foregroundStyle(LinkTheme.muted) }
                }
                Text(conversation.preview.isEmpty ? conversation.state.label : conversation.preview).font(.caption).foregroundStyle(.secondary).lineLimit(2)
                if conversation.state != .idle { RunStatusLabel(state: conversation.state).font(.caption.weight(.medium)) }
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
                Image(systemName: "link").font(.largeTitle.weight(.semibold)).foregroundStyle(LinkTheme.accent).frame(width: 64, height: 64).accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 12) {
                    Text("离开电脑，\n工作接着来。").font(.system(.largeTitle, design: .rounded, weight: .bold))
                    Text("查看进展、回复请求，\n把电脑上的成果带在身边。")
                        .font(.title3).foregroundStyle(LinkTheme.muted).lineSpacing(5)
                }
                VStack(alignment: .leading, spacing: 20) {
                    WelcomeFeature(symbol: "bubble.left.and.bubble.right", title: "继续同一段对话", detail: "电脑上的上下文、文件和工作环境都在。")
                    WelcomeFeature(symbol: "hand.raised", title: "需要你时，及时回应", detail: "阅读操作说明，确认或回答后继续工作。")
                    WelcomeFeature(symbol: "doc.richtext", title: "随手查看工作成果", detail: "预览报告、演示稿和表格，再用系统分享。")
                }.padding(.vertical, 10)
                if let error = model.error {
                    Label(error, systemImage: "exclamationmark.circle").font(.subheadline).foregroundStyle(.red)
                        .accessibilityIdentifier("connectionError")
                }
                Button { model.connectionSheet = true } label: { Label("扫码连接电脑", systemImage: "qrcode.viewfinder").frame(maxWidth: .infinity).padding(.vertical, 9) }
                    .buttonStyle(.borderedProminent).foregroundStyle(LinkTheme.onAccent).controlSize(.large).buttonBorderShape(.capsule)
                    .accessibilityIdentifier("connectComputer")
                Button("先看看演示") { model.loadDemo() }.frame(maxWidth: .infinity).foregroundStyle(LinkTheme.muted)
            }.padding(28).frame(maxWidth: 560).frame(maxWidth: .infinity)
        }.navigationTitle("OPL Link").navigationBarTitleDisplayMode(.inline)
    }
}
private struct WelcomeFeature: View {
    let symbol: String; let title: String; let detail: String
    var body: some View {
        HStack(alignment: .top, spacing: 14) {
            Image(systemName: symbol).font(.title3).frame(width: 26).padding(.top, 2)
            VStack(alignment: .leading, spacing: 5) { Text(title).font(.headline); Text(detail).font(.subheadline).foregroundStyle(LinkTheme.muted) }
        }
    }
}

struct SettingsSheet: View {
    @Bindable var model: AppModel
    @Environment(\.dismiss) private var dismiss
    @State private var revoke = false
    var body: some View {
        NavigationStack {
            List {
                Section("当前连接") {
                    Label(model.deviceName, systemImage: "desktopcomputer")
                    if let connection = model.connection {
                        if let peer = connection.remote { LabeledContent("电脑身份", value: peer.fingerprint).font(.subheadline.monospaced()) }
                        Button("撤销这台手机的连接", role: .destructive) { revoke = true }
                    }
                    Button("连接另一台电脑") { dismiss(); Task { try? await Task.sleep(for: .milliseconds(300)); model.connectionSheet = true } }
                }
                Section("使用说明") {
                    Text("工作在电脑上执行。电脑需要开机、联网，并运行 OPL App。")
                    Text("返回前台时会重新读取最新状态。离线时保留草稿，不会替你排队发送命令。")
                    Text("此版本没有远程推送。离开 App 后的进展，回到 App 即可同步查看。")
                }.font(.subheadline).foregroundStyle(LinkTheme.muted)
                Section {
                    Text("连接诊断").font(.headline).accessibilityIdentifier("transportDiagnosticsTitle")
                    LabeledContent("当前路径", value: model.online ? pathLabel(model.transportEvidence?.selectedTransport) : "尚未连接")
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
                    if model.demo { Button("退出演示") { model.demo = false; model.projection = SessionProjection(); dismiss() } }
                    else { Button("查看演示") { model.loadDemo(); dismiss() } }
                }
                Section { LabeledContent("OPL Link", value: "2.0 · 原生 iOS 伴侣") }
            }
            .navigationTitle("设置").navigationBarTitleDisplayMode(.inline)
            .task { await model.sampleTransport() }
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("完成") { dismiss() } } }
            .confirmationDialog("撤销这台手机的连接？", isPresented: $revoke, titleVisibility: .visible) {
                Button("撤销连接", role: .destructive) { Task { await model.disconnectSelected(); if model.connection == nil { dismiss() } } }
            } message: { Text("撤销后需要重新扫码。电脑上的对话和文件会保留。") }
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
