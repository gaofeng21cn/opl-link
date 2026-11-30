import SwiftUI
import PhotosUI
import UniformTypeIdentifiers
import QuickLook
import LinkCore

struct ConversationScreen: View {
    @Bindable var model: HostSession
    @State private var following = true
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var photoItems: [PhotosPickerItem] = []
    @State private var fileImporter = false
    @State private var files = false
    @State private var preview: PreviewFile?
    @State private var downloading: String?
    @State private var phoneCapabilities = false
    private var conversation: Conversation? { model.selectedConversation }
    private var signature: String { conversation?.turns.flatMap(\.items).map { "\($0.id):\($0.text.utf8.count):\($0.status)" }.joined(separator: "|") ?? "" }
    var body: some View {
        ScrollViewReader { proxy in
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 24) {
                    if model.demo { Label("演示模式 · 示例内容", systemImage: "play.circle").font(.caption).foregroundStyle(LinkTheme.muted) }
                    if let conversation {
                        if conversation.turns.isEmpty && model.threadReadError == nil {
                            if model.loadingThread { ProgressView("正在载入对话…") }
                            else { ContentUnavailableView("还没有消息", systemImage: "bubble.left", description: Text("发送消息，让电脑继续处理。")) }
                        }
                        ForEach(conversation.turns) { turn in
                            TurnView(turn: turn)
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
                    if let error = model.error {
                        VStack(alignment: .leading, spacing: 10) {
                            Label(error, systemImage: "exclamationmark.circle").font(.subheadline).foregroundStyle(.red)
                            if model.operationUncertain {
                                Button("我已核对桌面，继续编辑") { model.acknowledgeUncertain() }.font(.subheadline.weight(.medium)).disabled(!model.canAcknowledgeUncertain)
                            } else { Button("刷新状态") { Task { await model.refresh() } }.font(.subheadline) }
                        }.padding(14).frame(maxWidth: .infinity, alignment: .leading).background(Color.red.opacity(0.05), in: RoundedRectangle(cornerRadius: 14))
                    }
                    Color.clear.frame(height: 1).id("bottom")
                }.padding(.horizontal, 22).padding(.top, 18).padding(.bottom, 16).frame(maxWidth: 760).frame(maxWidth: .infinity)
            }
            .defaultScrollAnchor(.bottom)
            .scrollDismissesKeyboard(.interactively)
            .simultaneousGesture(DragGesture(minimumDistance: 8).onChanged { _ in following = false })
            .onChange(of: signature) { _, _ in if following { withAnimation(reduceMotion ? nil : .easeOut(duration: 0.18)) { proxy.scrollTo("bottom", anchor: .bottom) } } }
            .onChange(of: model.selection) { _, _ in following = true; proxy.scrollTo("bottom", anchor: .bottom) }
            .overlay(alignment: .bottomTrailing) {
                if !following {
                    Button { following = true; withAnimation(reduceMotion ? nil : .easeOut(duration: 0.18)) { proxy.scrollTo("bottom", anchor: .bottom) } } label: { Image(systemName: "arrow.down").padding(13).background(.regularMaterial, in: Circle()) }
                        .accessibilityLabel("回到最新消息").padding(18)
                }
            }
            .safeAreaInset(edge: .bottom, spacing: 0) { composer }
        }
        .background(LinkTheme.canvas)
        .modifier(LinkNavigationContext(title: conversation?.title ?? "新对话", subtitle: "\(model.deviceName) · \(model.online ? conversation?.state.label ?? "已连接" : "连接已断开")"))
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Button { files = true } label: { Label("文件", systemImage: "folder") }
                    .disabled(conversation == nil || !model.online).accessibilityIdentifier("workspaceFiles")
            }
            ToolbarItem(placement: .topBarTrailing) {
                Menu {
                    Button { Task { await model.refresh() } } label: { Label("刷新对话", systemImage: "arrow.clockwise") }
                    Button { model.newConversation() } label: { Label("新对话", systemImage: "square.and.pencil") }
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
    }
    private var newConversationContent: some View {
        VStack(alignment: .leading, spacing: 18) {
            Image(systemName: "sparkle").font(.system(size: 34, weight: .light)).padding(.top, 50)
            Text("接下来，做点什么？").font(.largeTitle.bold())
            Text("沿用电脑当前的工作环境。\n你可以发送说明，也可以附上材料。").font(.body).foregroundStyle(LinkTheme.muted).lineSpacing(5)
            if !model.deviceName.isEmpty { Label(model.deviceName, systemImage: "desktopcomputer").font(.subheadline).foregroundStyle(LinkTheme.muted).padding(.top, 4) }
        }.frame(maxWidth: .infinity, alignment: .leading).padding(.bottom, 48)
    }
    private var composer: some View {
        VStack(spacing: 8) {
            if !model.online {
                Label(model.reconnecting ? "正在重新连接，草稿已保留" : "离线时可编辑草稿，连接后再发送", systemImage: "wifi.slash").font(.caption).foregroundStyle(LinkTheme.muted)
            } else if let conversation, conversation.state == .running || conversation.state == .waiting {
                HStack(spacing: 8) {
                    RunStatusLabel(state: conversation.state).font(.caption.weight(.medium))
                    Spacer()
                    if conversation.activeTurnID != nil { Button("停止") { Task { await model.stopTurn() } }.font(.caption.weight(.semibold)).accessibilityIdentifier("stopTurn") }
                }.padding(.horizontal, 12)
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
                    PhotosPicker(selection: $photoItems, maxSelectionCount: max(1, 5 - model.attachments.count), matching: .images) { Label("照片", systemImage: "photo") }
                    Button { fileImporter = true } label: { Label("文件", systemImage: "doc") }
                    Button { phoneCapabilities = true } label: { Label("手机能力", systemImage: "iphone.gen3") }
                    if !model.models.isEmpty {
                        Menu("模型") {
                            Button("沿用电脑设置") { model.selectedModel = ""; model.reasoningEffort = "" }
                            ForEach(Array(model.models.enumerated()), id: \.offset) { _, entry in
                                let id = entry["id"].string ?? entry["model"].string ?? ""
                                Button(entry["displayName"].string ?? entry["name"].string ?? id) { model.selectedModel = id; model.reasoningEffort = "" }
                            }
                        }
                    }
                    if !model.supportedReasoningEfforts.isEmpty {
                        Menu("思考深度") {
                            Button("沿用电脑设置") { model.reasoningEffort = "" }
                            ForEach(Array(model.supportedReasoningEfforts.enumerated()), id: \.offset) { _, effort in
                                let value = effort["reasoningEffort"].string ?? effort["effort"].string ?? effort.string ?? ""
                                Button(effort["description"].string ?? value) { model.reasoningEffort = value }
                            }
                        }
                    }
                } label: { Image(systemName: "plus").font(.title3).frame(width: 44, height: 44) }.accessibilityLabel("添加附件与选择模型")
                TextField("给电脑上的 OPL App 发消息…", text: $model.draft, axis: .vertical)
                    .lineLimit(1...7).padding(.vertical, 10).accessibilityIdentifier("messageComposer")
                Button {
                    following = true
                    Task { await model.send(steer: conversation?.activeTurnID != nil) }
                } label: {
                    if model.sending { ProgressView().frame(width: 44, height: 44) }
                    else { Image(systemName: conversation?.activeTurnID != nil ? "arrow.turn.up.right" : "arrow.up").font(.body.weight(.semibold)).foregroundStyle(model.canSend ? LinkTheme.onAccent : Color.secondary).frame(width: 44, height: 44).background(model.canSend ? LinkTheme.accent : LinkTheme.inset, in: Circle()) }
                }.disabled(!model.canSend).accessibilityLabel(conversation?.activeTurnID != nil ? "立即补充要求" : "发送").accessibilityIdentifier("sendMessage")
            }.padding(.horizontal, 8).padding(.vertical, 6).background(LinkTheme.surface, in: RoundedRectangle(cornerRadius: 20))
            if !model.selectedModel.isEmpty { Text("本次使用 \(model.selectedModel)").font(.caption2).foregroundStyle(LinkTheme.muted) }
            if !model.reasoningEffort.isEmpty { Text("思考深度：\(model.reasoningEffort)").font(.caption2).foregroundStyle(LinkTheme.muted) }
            if let context = model.phoneContext { Label("本次消息将附带：\(context.module.title)", systemImage: "iphone.gen3").font(.caption2).foregroundStyle(LinkTheme.accent) }
        }.padding(.horizontal, 16).padding(.top, 10).padding(.bottom, 8).frame(maxWidth: 760).frame(maxWidth: .infinity).background(.bar)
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
                                HStack { Image(systemName: step.kind == .reasoning ? "sparkle" : "terminal"); Text(step.title).font(.subheadline.weight(.medium)); Spacer(); if step.status == "inProgress" { ProgressView() } }
                                if !step.text.isEmpty { Text(step.text).font(.system(.caption, design: step.kind == .tool ? .monospaced : .default)).foregroundStyle(LinkTheme.muted).lineLimit(12).textSelection(.enabled) }
                            }
                        }
                    }.padding(.top, 12).padding(.leading, 6)
                } label: {
                    Label("\(turn.status == "inProgress" ? "执行中" : "过程") · \(turn.process.count) 步", systemImage: turn.status == "inProgress" ? "circle.dotted" : "checkmark.circle")
                        .font(.subheadline).foregroundStyle(LinkTheme.muted)
                }.tint(LinkTheme.muted)
            }
            ForEach(turn.items.filter { $0.kind == .assistant }) { item in MarkdownText(text: item.text) }
            if turn.status == "failed" { Label("这次执行未完成，可查看过程或继续提问。", systemImage: "exclamationmark.circle").font(.subheadline).foregroundStyle(.red) }
        }
    }
}
