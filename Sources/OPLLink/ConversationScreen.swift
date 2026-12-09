import SwiftUI
import PhotosUI
import UniformTypeIdentifiers
import QuickLook
import LinkCore

struct ConversationScreen: View {
    @Bindable var model: HostSession
    var onShowOverview: (() -> Void)? = nil
    @State private var following = true
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var photoItems: [PhotosPickerItem] = []
    @State private var fileImporter = false
    @State private var files = false
    @State private var preview: PreviewFile?
    @State private var downloading: String?
    @State private var phoneCapabilities = false
    @State private var showSendingIndicator = false
    private var conversation: Conversation? { model.selectedConversation }
    private var tailSignature: String {
        guard let lastTurn = conversation?.turns.last else { return "" }
        let lastItem = lastTurn.items.last
        return "\(conversation?.turns.count ?? 0)|\(lastTurn.id)|\(lastTurn.status)|\(lastTurn.items.count)|\(lastItem?.id ?? "")|\(lastItem?.text.utf8.count ?? 0)|\(lastItem?.status ?? "")"
    }
    private var navigationSubtitle: String {
        guard model.online else { return "\(model.deviceName) · 连接已断开" }
        let stateLabel = conversation?.state.label ?? "已连接"
        if let conversation, model.multiHarnessSupported || conversation.harnessID != nil {
            let hName = model.harness(for: conversation)?.executionDisplayName ?? conversation.harnessExecutionName
            if conversation.readOnly {
                return "\(model.deviceName) · \(hName) · 只读"
            }
            return "\(model.deviceName) · \(hName) · \(stateLabel)"
        } else if conversation == nil, model.multiHarnessSupported, let active = model.activeHarness {
            return "\(model.deviceName) · \(active.executionDisplayName) · \(stateLabel)"
        }
        return "\(model.deviceName) · \(stateLabel)"
    }
    var body: some View {
        ScrollViewReader { proxy in
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 24) {
                    if model.demo { Label("演示模式 · 示例内容", systemImage: "play.circle").font(.caption).foregroundStyle(LinkTheme.muted) }
                    if model.syncingThread && !(conversation?.turns.isEmpty ?? true) {
                        HStack(spacing: 8) {
                            ProgressView().controlSize(.mini)
                            Text("正在同步最新进度…").font(.caption).foregroundStyle(LinkTheme.muted)
                        }
                    }
                    if let conversation {
                        if conversation.hasOlderTurns && model.windowingSupported && model.online && !model.demo {
                            HStack {
                                Spacer()
                                if model.loadingOlderTurns {
                                    ProgressView("正在载入更早的消息…").font(.caption)
                                } else {
                                    Button {
                                        let anchorID = conversation.turns.first?.id
                                        Task {
                                            await model.loadOlderTurns()
                                            if let anchorID {
                                                proxy.scrollTo(anchorID, anchor: .top)
                                            }
                                        }
                                    } label: {
                                        Label("加载更早的消息", systemImage: "arrow.up.circle")
                                            .font(.subheadline.weight(.medium))
                                    }
                                    .buttonStyle(.bordered)
                                    .accessibilityIdentifier("loadOlderTurns")
                                }
                                Spacer()
                            }
                            .padding(.vertical, 4)
                        }
                        if conversation.turns.isEmpty && model.threadReadError == nil {
                            if model.loadingThread { ProgressView("正在载入对话…") }
                            else { ContentUnavailableView("还没有消息", systemImage: "bubble.left", description: Text("发送消息，让目标设备继续处理。")) }
                        }
                        ForEach(conversation.turns) { turn in
                            TurnView(
                                turn: turn,
                                expandingIDs: model.expandingItemIDs,
                                canExpand: model.online && !model.demo && model.capabilities.contains("readThreadItem"),
                                onExpand: { item in
                                    Task { await model.expandProcessItem(turnID: turn.id, itemID: item.id, fallbackTitle: item.title) }
                                }
                            )
                            .id(turn.id)
                        }
                        if !model.currentRequests.isEmpty {
                            ForEach(model.currentRequests) { request in
                                Button { Task { await model.openRequest(request) } } label: {
                                    HStack(alignment: .top, spacing: 12) {
                                        Image(systemName: request.isQuestion ? "questionmark.bubble" : "hand.raised").font(.title3)
                                        VStack(alignment: .leading, spacing: 5) { Text(request.title).font(.headline); Text(request.detail).font(.subheadline).lineLimit(3) }
                                        Spacer(); Image(systemName: "chevron.right").font(.caption)
                                    }.padding(16).frame(maxWidth: .infinity, alignment: .leading)
                                        .foregroundStyle(LinkTheme.ink).background(LinkTheme.attentionSurface, in: RoundedRectangle(cornerRadius: 14))
                                }.buttonStyle(.plain).accessibilityIdentifier("pendingRequest")
                            }
                        }
                        artifactList(for: conversation)
                    } else { newConversationContent }
                    if let error = model.threadReadError {
                        VStack(alignment: .leading, spacing: 10) {
                            Label(error, systemImage: "exclamationmark.circle").font(.subheadline).foregroundStyle(.red)
                            Button("重新载入对话") { Task { await model.retryThreadRead() } }.font(.subheadline)
                                .disabled(model.loadingThread)
                        }
                    }
                    if model.threadLockedConflict {
                        VStack(alignment: .leading, spacing: 10) {
                            Label("该对话正在原设备或其他客户端打开", systemImage: "lock.circle")
                                .font(.subheadline.weight(.semibold))
                                .foregroundStyle(LinkTheme.ink)
                            Text("草稿与附件已安全保留。关闭另一端窗口后可直接重试，或分叉出新分支继续对话。")
                                .font(.caption)
                                .foregroundStyle(LinkTheme.muted)
                            HStack(spacing: 10) {
                                Button("重试发送") {
                                    following = true
                                    Task { await model.send() }
                                }
                                .buttonStyle(.bordered)
                                .disabled(!model.canSend)
                                .accessibilityIdentifier("retryLockedSend")
                                if model.canForkLockedConversation {
                                    Button("分叉新分支并发送") {
                                        following = true
                                        Task { await model.send(forkLockedThread: true) }
                                    }
                                    .buttonStyle(.borderedProminent)
                                    .tint(LinkTheme.accentFill)
                                    .foregroundStyle(LinkTheme.onAccent)
                                    .disabled(!model.canSend)
                                    .accessibilityIdentifier("forkLockedSend")
                                }
                            }
                            .font(.subheadline.weight(.medium))
                        }
                        .padding(14)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background(LinkTheme.attentionSurface, in: RoundedRectangle(cornerRadius: 14))
                    }
                    if let error = model.error {
                        VStack(alignment: .leading, spacing: 10) {
                            Label(error, systemImage: "exclamationmark.circle").font(.subheadline).foregroundStyle(.red)
                            if model.operationUncertain {
                                Button("我已核对原设备，继续编辑") { model.acknowledgeUncertain() }.font(.subheadline.weight(.medium)).disabled(!model.canAcknowledgeUncertain)
                            } else { Button("刷新状态") { Task { await model.refresh() } }.font(.subheadline) }
                        }.padding(14).frame(maxWidth: .infinity, alignment: .leading).background(LinkTheme.dangerSurface, in: RoundedRectangle(cornerRadius: 14))
                    }
                    Color.clear.frame(height: 1).id("bottom")
                }.padding(.horizontal, 22).padding(.top, 18).padding(.bottom, 16).frame(maxWidth: 760).frame(maxWidth: .infinity)
            }
            .defaultScrollAnchor(.bottom)
            .scrollDismissesKeyboard(.interactively)
            .simultaneousGesture(DragGesture(minimumDistance: 8).onChanged { _ in following = false })
            .onChange(of: tailSignature) { _, _ in if following { withAnimation(reduceMotion ? nil : .easeOut(duration: 0.18)) { proxy.scrollTo("bottom", anchor: .bottom) } } }
            .onChange(of: model.selection) { _, _ in following = true; proxy.scrollTo("bottom", anchor: .bottom) }
            .overlay(alignment: .bottomTrailing) {
                if !following {
                    Button { following = true; withAnimation(reduceMotion ? nil : .easeOut(duration: 0.18)) { proxy.scrollTo("bottom", anchor: .bottom) } } label: { Image(systemName: "arrow.down").padding(13).background(.regularMaterial, in: Circle()) }
                        .accessibilityLabel("回到最新消息").padding(18)
                }
            }
            .safeAreaInset(edge: .bottom, spacing: 0) { composerArea }
        }
        .background(LinkTheme.canvas)
        .modifier(LinkNavigationContext(title: conversation?.title ?? "新对话", subtitle: navigationSubtitle))
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Menu {
                    Label(model.online ? model.transportPathLabel : model.connectionStatus, systemImage: model.hostPlatformInfo.symbolName)
                    Label("端到端加密已启用（Noise_IK）", systemImage: "lock.shield")
                    Button { Task { await model.refresh() } } label: { Label("重新同步", systemImage: "arrow.clockwise") }
                } label: {
                    HStack(spacing: 5) {
                        Circle()
                            .fill(model.online ? LinkTheme.accent : (model.reconnecting ? LinkTheme.attention : LinkTheme.muted))
                            .frame(width: 6, height: 6)
                        Text(model.online ? model.transportPathLabel : (model.reconnecting ? "重连中" : "离线"))
                            .font(.caption.weight(.medium))
                            .foregroundStyle(LinkTheme.ink)
                    }
                    .padding(.horizontal, 9)
                    .padding(.vertical, 5)
                    .background(LinkTheme.surface, in: Capsule())
                }
                .accessibilityLabel("连接路径：\(model.online ? model.transportPathLabel : model.connectionStatus)")
            }
            ToolbarItem(placement: .topBarTrailing) {
                Button { files = true } label: { Label("工作区", systemImage: "folder") }
                    .disabled(conversation == nil || !model.online).accessibilityIdentifier("workspaceFiles")
            }
            ToolbarItem(placement: .topBarTrailing) {
                Menu {
                    Button { Task { await model.refresh() } } label: { Label("刷新对话", systemImage: "arrow.clockwise") }
                    if model.canHandoffToAgyCLI {
                        Button { Task { await model.handoffToAntigravityCLI() } } label: { Label("接力继续对话", systemImage: "arrow.triangle.branch") }
                    }
                    if !model.writableHarnesses.isEmpty {
                        Button { model.newConversation() } label: { Label("新对话", systemImage: "square.and.pencil") }
                    }
                    if let onShowOverview {
                        Button { onShowOverview() } label: { Label("工作台总览", systemImage: "square.grid.2x2") }
                    }
                } label: { Image(systemName: "ellipsis.circle") }.accessibilityLabel("对话操作")
            }
        }
        .fileImporter(isPresented: $fileImporter, allowedContentTypes: [.item], allowsMultipleSelection: true) { result in
            switch result {
            case .success(let urls):
                for url in urls.prefix(max(0, 5 - model.attachments.count)) {
                    let access = url.startAccessingSecurityScopedResource(); defer { if access { url.stopAccessingSecurityScopedResource() } }
                    do { let data = try Data(contentsOf: url); model.addAttachment(name: url.lastPathComponent, mimeType: UTType(filenameExtension: url.pathExtension)?.preferredMIMEType ?? "application/octet-stream", data: data) }
                    catch { model.error = "无法读取附件，请重新选择。" }
                }
            case .failure: model.error = "未能读取选择的文件。"
            }
        }
        .onChange(of: photoItems) { _, items in
            let scope = model.connection?.id, thread = model.selection, epoch = model.projection.epoch
            Task {
                for item in items {
                    if let data = try? await item.loadTransferable(type: Data.self), scope == model.connection?.id, thread == model.selection, epoch == model.projection.epoch {
                        let type = item.supportedContentTypes.first ?? .jpeg
                        model.addAttachment(name: "图片-\(UUID().uuidString.prefix(6)).\(type.preferredFilenameExtension ?? "jpg")", mimeType: type.preferredMIMEType ?? "image/jpeg", data: data)
                    }
                }
                photoItems = []
            }
        }
        .sheet(isPresented: $files) { if let conversation { WorkspaceSheet(model: model, threadID: conversation.id) } }
        .sheet(isPresented: $phoneCapabilities) { PhoneCapabilitiesSheet(model: model) }
        .sheet(item: $preview) { item in FilePreview(file: item) }
        .sheet(item: $model.expandedItemDetail) { detail in StepDetailSheet(detail: detail) }
        .task(id: model.sending) {
            if model.sending {
                do { try await Task.sleep(for: .milliseconds(400)) } catch { return }
                if model.sending { showSendingIndicator = true }
            } else {
                showSendingIndicator = false
            }
        }
    }
    private var newConversationContent: some View {
        VStack(alignment: .leading, spacing: 18) {
            Image(systemName: "sparkle").font(.system(size: 34, weight: .light)).padding(.top, 50)
            Text("接下来，做点什么？").font(.largeTitle.bold())
            Text("沿用当前设备的工作环境。\n你可以发送说明，也可以附上材料。").font(.body).foregroundStyle(LinkTheme.muted).lineSpacing(5)
            VStack(alignment: .leading, spacing: 8) {
                HStack(spacing: 10) {
                    if model.writableHarnesses.count > 1 {
                        Menu {
                            ForEach(model.writableHarnesses) { harness in
                                Button {
                                    model.selectedHarnessID = harness.id
                                } label: {
                                    Label(harness.executionDisplayName, systemImage: model.activeHarness?.id == harness.id ? "checkmark" : "cpu")
                                    Text(harness.supportsModels ? "支持指定模型与思考深度" : harness.modelBehaviorDescription)
                                }
                            }
                        } label: {
                            HStack(spacing: 6) {
                                Image(systemName: model.hostPlatformInfo.symbolName)
                                Text("\(model.deviceName) · \(model.activeHarness?.executionDisplayName ?? "Codex")")
                                    .lineLimit(1)
                                Image(systemName: "chevron.up.chevron.down").font(.caption2)
                            }
                            .font(.subheadline.weight(.medium))
                            .padding(.horizontal, 12)
                            .padding(.vertical, 7)
                            .foregroundStyle(LinkTheme.ink)
                            .background(LinkTheme.surface, in: Capsule())
                        }
                        .accessibilityIdentifier("newConversationAgentPicker")
                    } else if !model.deviceName.isEmpty {
                        let labelText = if model.multiHarnessSupported, let harnessName = model.activeHarness?.executionDisplayName {
                            "\(model.deviceName) · \(harnessName)"
                        } else {
                            model.deviceName
                        }
                        Label(labelText, systemImage: model.hostPlatformInfo.symbolName)
                            .font(.subheadline).foregroundStyle(LinkTheme.muted)
                    }
                    if let cwd = model.newConversationCwd, !cwd.isEmpty {
                        HStack(spacing: 6) {
                            Image(systemName: "folder")
                            Text(URL(fileURLWithPath: cwd).lastPathComponent).lineLimit(1)
                            Button { model.newConversationCwd = nil } label: {
                                Image(systemName: "xmark.circle.fill")
                            }.accessibilityLabel("恢复默认工作目录")
                        }
                        .font(.caption.weight(.medium))
                        .padding(.horizontal, 10)
                        .padding(.vertical, 6)
                        .foregroundStyle(LinkTheme.muted)
                        .background(LinkTheme.inset, in: Capsule())
                    }
                }
                if model.multiHarnessSupported, let active = model.activeHarness, !active.supportsModels {
                    Text(active.modelBehaviorDescription)
                        .font(.caption)
                        .foregroundStyle(LinkTheme.muted)
                }
            }
            .padding(.top, 4)
        }.frame(maxWidth: .infinity, alignment: .leading).padding(.bottom, 48)
    }
    @ViewBuilder private var composerArea: some View {
        if model.isSelectedReadOnly {
            readOnlyFooter
        } else {
            composer
        }
    }
    private var readOnlyFooter: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 10) {
                Image(systemName: "eye").foregroundStyle(LinkTheme.muted)
                VStack(alignment: .leading, spacing: 3) {
                    Text("\(model.activeHarness?.executionDisplayName ?? conversation?.harnessExecutionName ?? "当前工具") 只读会话").font(.subheadline.weight(.medium))
                    Text(model.canHandoffToAgyCLI ? "可实时查看进度与文件产物；如需继续发送消息，可一键接力。" : "可实时查看进度与文件产物。")
                        .font(.caption).foregroundStyle(LinkTheme.muted)
                }
                Spacer()
                if model.canHandoffToAgyCLI {
                    Button {
                        Task { await model.handoffToAntigravityCLI() }
                    } label: {
                        if model.sending { ProgressView().controlSize(.small) }
                        else { Text("接力继续").font(.subheadline.weight(.semibold)) }
                    }
                    .buttonStyle(.borderedProminent)
                    .tint(LinkTheme.accentFill)
                    .foregroundStyle(LinkTheme.onAccent)
                    .disabled(model.sending)
                    .accessibilityIdentifier("handoffToAgyCli")
                }
            }
        }
        .padding(.horizontal, 16).padding(.vertical, 12)
        .frame(maxWidth: 760).frame(maxWidth: .infinity)
        .background(.bar)
    }
    private var composer: some View {
        let isRunning = conversation?.state == .running || conversation?.state == .waiting
        let isSteer = conversation?.activeTurnID != nil && model.supportsSteer
        let sendDisabled = !model.canSend || (isRunning && !isSteer && conversation?.activeTurnID != nil)
        return VStack(spacing: 8) {
            if !model.online {
                Label(model.reconnecting ? "正在重新连接，草稿已保留" : "离线时可编辑草稿，连接后再发送", systemImage: "wifi.slash").font(.caption).foregroundStyle(LinkTheme.muted)
            } else if let conversation, conversation.state == .running || conversation.state == .waiting {
                HStack(spacing: 8) {
                    RunStatusLabel(state: conversation.state).font(.caption.weight(.medium))
                    Spacer()
                    if conversation.activeTurnID != nil { Button("停止") { Task { await model.stopTurn() } }.font(.caption.weight(.semibold)).accessibilityIdentifier("stopTurn") }
                }.padding(.horizontal, 12)
            }
            if model.supportsModels && (!model.models.isEmpty || !model.supportedReasoningEfforts.isEmpty) {
                HStack(spacing: 8) {
                    if !model.models.isEmpty {
                        Menu {
                            Button(model.defaultModelDisplayName.map { "沿用设备默认（\($0)）" } ?? "沿用设备默认") { model.selectedModel = ""; model.reasoningEffort = "" }
                            ForEach(Array(model.models.enumerated()), id: \.offset) { _, entry in
                                let id = entry["id"].string ?? entry["model"].string ?? ""
                                Button(entry["displayName"].string ?? entry["name"].string ?? id) { model.selectedModel = id; model.reasoningEffort = "" }
                            }
                        } label: {
                            HStack(spacing: 4) {
                                Image(systemName: "cpu")
                                Text(model.selectedModelDisplayName ?? model.defaultModelDisplayName.map { "默认 · \($0)" } ?? "沿用设备默认")
                                    .lineLimit(1)
                                Image(systemName: "chevron.up.chevron.down").font(.caption2)
                            }
                            .font(.caption.weight(.medium))
                            .padding(.horizontal, 10)
                            .padding(.vertical, 5)
                            .foregroundStyle(model.selectedModel.isEmpty ? LinkTheme.muted : LinkTheme.accent)
                            .background(LinkTheme.surface, in: Capsule())
                        }
                        .buttonStyle(.plain)
                    }
                    if !model.supportedReasoningEfforts.isEmpty {
                        Menu {
                            Button(model.effectiveDefaultReasoningEffort.map { "沿用设备默认（\(HostSession.reasoningEffortLabel($0))）" } ?? "沿用设备默认") { model.reasoningEffort = "" }
                            ForEach(Array(model.supportedReasoningEfforts.enumerated()), id: \.offset) { _, effort in
                                let value = effort["reasoningEffort"].string ?? effort["effort"].string ?? effort.string ?? ""
                                Button(HostSession.reasoningEffortLabel(value)) { model.reasoningEffort = value }
                            }
                        } label: {
                            HStack(spacing: 4) {
                                Image(systemName: "sparkles")
                                Text(model.reasoningEffort.isEmpty
                                     ? (model.effectiveDefaultReasoningEffort.map { "思考 · 默认(\(HostSession.reasoningEffortLabel($0)))" } ?? "思考 · 默认")
                                     : "思考 · \(HostSession.reasoningEffortLabel(model.reasoningEffort))")
                                    .lineLimit(1)
                                Image(systemName: "chevron.up.chevron.down").font(.caption2)
                            }
                            .font(.caption.weight(.medium))
                            .padding(.horizontal, 10)
                            .padding(.vertical, 5)
                            .foregroundStyle(model.reasoningEffort.isEmpty ? LinkTheme.muted : LinkTheme.accent)
                            .background(LinkTheme.surface, in: Capsule())
                        }
                        .buttonStyle(.plain)
                    }
                    Spacer(minLength: 0)
                }
                .padding(.horizontal, 4)
            }
            if !model.attachments.isEmpty {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack {
                        ForEach(model.attachments) { attachment in
                            HStack { Image(systemName: attachment.mimeType.hasPrefix("image/") ? "photo" : "doc"); Text(attachment.name).lineLimit(1); Button { model.attachments.removeAll { $0.id == attachment.id } } label: { Image(systemName: "xmark.circle.fill") }.accessibilityLabel("移除附件 \(attachment.name)") }
                                .font(.caption).padding(9).background(Color(.tertiarySystemFill), in: Capsule())
                        }
                    }
                }
            }
            HStack(alignment: .bottom, spacing: 10) {
                Menu {
                    if conversation == nil && model.writableHarnesses.count > 1 {
                        Menu("工具") {
                            ForEach(model.writableHarnesses) { harness in
                                Button {
                                    model.selectedHarnessID = harness.id
                                } label: {
                                    if model.activeHarness?.id == harness.id {
                                        Label(harness.executionDisplayName, systemImage: "checkmark")
                                    } else {
                                        Text(harness.executionDisplayName)
                                    }
                                    Text(harness.supportsModels ? "支持指定模型与思考深度" : harness.modelBehaviorDescription)
                                }
                            }
                        }
                    }
                    PhotosPicker(selection: $photoItems, maxSelectionCount: max(1, 5 - model.attachments.count), matching: .images) { Label("照片", systemImage: "photo") }
                    Button { fileImporter = true } label: { Label("文件", systemImage: "doc") }
                    Button { phoneCapabilities = true } label: { Label("手机能力", systemImage: "iphone.gen3") }
                    if model.supportsModels && !model.models.isEmpty {
                        Menu("模型") {
                            Button(model.defaultModelDisplayName.map { "沿用设备默认（\($0)）" } ?? "沿用设备默认") { model.selectedModel = ""; model.reasoningEffort = "" }
                            ForEach(Array(model.models.enumerated()), id: \.offset) { _, entry in
                                let id = entry["id"].string ?? entry["model"].string ?? ""
                                Button(entry["displayName"].string ?? entry["name"].string ?? id) { model.selectedModel = id; model.reasoningEffort = "" }
                            }
                        }
                    }
                    if model.supportsModels && !model.supportedReasoningEfforts.isEmpty {
                        Menu("思考深度") {
                            Button(model.effectiveDefaultReasoningEffort.map { "沿用设备默认（\(HostSession.reasoningEffortLabel($0))）" } ?? "沿用设备默认") { model.reasoningEffort = "" }
                            ForEach(Array(model.supportedReasoningEfforts.enumerated()), id: \.offset) { _, effort in
                                let value = effort["reasoningEffort"].string ?? effort["effort"].string ?? effort.string ?? ""
                                Button(HostSession.reasoningEffortLabel(value)) { model.reasoningEffort = value }
                            }
                        }
                    }
                } label: { Image(systemName: "plus").font(.title3).frame(width: 44, height: 44) }.accessibilityLabel("添加附件与选择模型")
                TextField(composerPlaceholder, text: $model.draft, axis: .vertical)
                    .lineLimit(1...7).padding(.vertical, 10).accessibilityIdentifier("messageComposer")
                Button {
                    following = true
                    Task { await model.send(steer: isSteer) }
                } label: {
                    if showSendingIndicator { ProgressView().frame(width: 44, height: 44) }
                    else { Image(systemName: isSteer ? "arrow.turn.up.right" : "arrow.up").font(.body.weight(.semibold)).foregroundStyle(!sendDisabled ? LinkTheme.onAccent : Color.secondary).frame(width: 44, height: 44).background(!sendDisabled ? LinkTheme.accentFill : LinkTheme.inset, in: Circle()) }
                }.disabled(sendDisabled).accessibilityLabel(isSteer ? "立即补充要求" : "发送").accessibilityIdentifier("sendMessage")
            }.padding(.horizontal, 8).padding(.vertical, 6).background(LinkTheme.surface, in: RoundedRectangle(cornerRadius: 20))
            if !model.selectedModel.isEmpty || !model.reasoningEffort.isEmpty {
                HStack(spacing: 8) {
                    if !model.selectedModel.isEmpty {
                        Button {
                            model.selectedModel = ""
                            model.reasoningEffort = ""
                        } label: {
                            Label("模型：\(model.selectedModelDisplayName ?? model.selectedModel)", systemImage: "xmark.circle.fill")
                                .font(.caption2)
                                .foregroundStyle(LinkTheme.muted)
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel("清除指定模型")
                    }
                    if !model.reasoningEffort.isEmpty {
                        Button {
                            model.reasoningEffort = ""
                        } label: {
                            Label("思考深度：\(HostSession.reasoningEffortLabel(model.reasoningEffort))", systemImage: "xmark.circle.fill")
                                .font(.caption2)
                                .foregroundStyle(LinkTheme.muted)
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel("恢复默认思考深度")
                    }
                    Spacer(minLength: 0)
                }
            }
            if let context = model.phoneContext { Label("本次消息将附带：\(context.module.title)", systemImage: "iphone.gen3").font(.caption2).foregroundStyle(LinkTheme.accent) }
        }.padding(.horizontal, 16).padding(.top, 10).padding(.bottom, 8).frame(maxWidth: 760).frame(maxWidth: .infinity).background(.bar)
    }
    private var composerPlaceholder: String {
        if conversation?.activeTurnID != nil && model.supportsSteer {
            return "任务进行中，输入补充指令…"
        }
        let agentName = model.activeHarness?.executionDisplayName ?? "Codex"
        return "向 \(model.deviceName) 的 \(agentName) 发消息…"
    }
    @ViewBuilder private func artifactList(for conversation: Conversation) -> some View {
        let artifacts = ArtifactReference.collect(conversation)
        if !artifacts.isEmpty {
            VStack(alignment: .leading, spacing: 14) {
                Text("文件与成果").font(.headline)
                ForEach(artifacts) { artifact in
                    Button { open(artifact, thread: conversation.id) } label: {
                        HStack(spacing: 12) {
                            Image(systemName: artifact.symbol).font(.title3).frame(width: 24)
                            VStack(alignment: .leading, spacing: 3) {
                                Text(artifact.name).font(.subheadline.weight(.medium)).lineLimit(2)
                                Text(artifact.kind == .changed ? "改动的文件" : "对话中引用的文件").font(.caption).foregroundStyle(LinkTheme.muted)
                            }
                            Spacer()
                            if downloading == artifact.id { ProgressView() } else { Image(systemName: "arrow.down.circle").foregroundStyle(LinkTheme.muted) }
                        }.foregroundStyle(LinkTheme.ink)
                    }.buttonStyle(.plain).disabled(!model.online || downloading != nil || model.demo)
                }
            }.padding(18).background(LinkTheme.surface, in: RoundedRectangle(cornerRadius: 16))
        }
    }
    private func open(_ artifact: ArtifactReference, thread: String) {
        downloading = artifact.id
        Task {
            do { preview = PreviewFile(url: try await model.download(threadID: thread, artifact: artifact)) }
            catch { model.error = error.localizedDescription }
            downloading = nil
        }
    }
}

private struct TurnView: View {
    let turn: ConversationTurn
    let expandingIDs: Set<String>
    let canExpand: Bool
    let onExpand: (TimelineItem) -> Void
    @State private var expanded = false
    var body: some View {
        VStack(alignment: .leading, spacing: 18) {
            ForEach(turn.items.filter { $0.kind == .user }) { item in
                HStack { Spacer(minLength: 35); Text(item.text).font(.body).textSelection(.enabled).padding(.horizontal, 16).padding(.vertical, 12).background(LinkTheme.userMessage, in: RoundedRectangle(cornerRadius: 18)) }
            }
            if !turn.process.isEmpty {
                DisclosureGroup(isExpanded: $expanded) {
                    VStack(alignment: .leading, spacing: 14) {
                        ForEach(turn.process) { step in
                            VStack(alignment: .leading, spacing: 7) {
                                HStack {
                                    Image(systemName: step.kind == .reasoning ? "sparkle" : step.kind == .plan ? "list.bullet.clipboard" : "terminal")
                                    Text(step.title).font(.subheadline.weight(.medium))
                                    Spacer()
                                    if step.status == "inProgress" { ProgressView() }
                                }
                                if !step.text.isEmpty {
                                    Text(step.text)
                                        .font(.system(.caption, design: step.kind == .tool ? .monospaced : .default))
                                        .foregroundStyle(LinkTheme.muted)
                                        .lineLimit(12)
                                        .textSelection(.enabled)
                                }
                                if step.truncated {
                                    if expandingIDs.contains(step.id) {
                                        ProgressView("正在载入完整内容…").font(.caption)
                                    } else if canExpand {
                                        Button {
                                            onExpand(step)
                                        } label: {
                                            let sizeNote = step.fullBytes.map { " (" + ByteCountFormatter.string(fromByteCount: Int64($0), countStyle: .file) + ")" } ?? ""
                                            Label("查看完整内容\(sizeNote)", systemImage: "arrow.up.left.and.arrow.down.right")
                                                .font(.caption.weight(.medium))
                                        }
                                        .buttonStyle(.bordered)
                                    }
                                }
                            }
                        }
                    }.padding(.top, 12).padding(.leading, 6)
                } label: {
                    Label("\(turn.status == "inProgress" ? "执行中" : "过程") · \(turn.process.count) 步", systemImage: turn.status == "inProgress" ? "circle.dotted" : "checkmark.circle")
                        .font(.subheadline).foregroundStyle(LinkTheme.muted)
                }.tint(LinkTheme.muted)
            }
            ForEach(turn.items.filter { $0.kind == .assistant }) { item in
                VStack(alignment: .trailing, spacing: 6) {
                    MarkdownText(text: item.text)
                    if turn.status != "inProgress" && !item.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                        Button {
                            UIPasteboard.general.string = item.text
                        } label: {
                            Label("复制", systemImage: "doc.on.doc")
                                .font(.caption)
                                .foregroundStyle(LinkTheme.muted)
                        }
                        .buttonStyle(.plain)
                        .frame(minHeight: 32)
                        .accessibilityLabel("复制回复内容")
                    }
                }
            }
            if turn.status == "failed" {
                let rawHint = turn.failure?.hint.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
                let failureMessage = rawHint.isEmpty ? "这次执行未完成，可查看过程或继续提问。" : rawHint
                Label(failureMessage, systemImage: "exclamationmark.circle").font(.subheadline).foregroundStyle(.red)
            }
        }
    }
}

private struct StepDetailSheet: View {
    let detail: ExpandedStepDetail
    @Environment(\.dismiss) private var dismiss
    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 12) {
                    if let fullBytes = detail.fullBytes {
                        Text("完整大小：\(ByteCountFormatter.string(fromByteCount: Int64(fullBytes), countStyle: .file))\(detail.truncated ? "（已按服务端上限截断）" : "")")
                            .font(.caption)
                            .foregroundStyle(LinkTheme.muted)
                    }
                    Text(detail.text.isEmpty ? "（无文本输出）" : detail.text)
                        .font(.system(.footnote, design: .monospaced))
                        .textSelection(.enabled)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
                .padding(20)
            }
            .background(LinkTheme.canvas)
            .navigationTitle(detail.title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("完成") { dismiss() } }
                ToolbarItem(placement: .primaryAction) { ShareLink(item: detail.text) { Image(systemName: "square.and.arrow.up") }.accessibilityLabel("分享内容") }
            }
        }
    }
}
