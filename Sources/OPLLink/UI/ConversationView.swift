import SwiftUI

struct ConversationView: View {
    let model: LinkAppModel
    let conversationID: String
    @State private var showingApprovalConfirmation = false
    @State private var pendingApprovalDecision = false

    private var selectedConversation: ConversationSummary? {
        model.conversations.first(where: { $0.id == conversationID })
    }

    var body: some View {
        Group {
            if let selectedConversation {
                if let messages = model.messages[selectedConversation.id] {
                    conversationContent(conversation: selectedConversation, messages: messages)
                } else if model.canSendCommands {
                    ProgressView("正在载入对话")
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                } else {
                    ContentUnavailableView(
                        "暂无本地内容",
                        systemImage: "desktopcomputer.trianglebadge.exclamationmark",
                        description: Text("重新连接桌面后刷新这段对话。")
                    )
                    .padding(.horizontal, LinkTheme.pagePadding)
                }
            } else {
                ContentUnavailableView(
                    "对话不可用",
                    systemImage: "bubble.left.and.exclamationmark.bubble.right",
                    description: Text("返回列表刷新后再试。")
                )
                .padding(.horizontal, LinkTheme.pagePadding)
            }
        }
        .linkPageBackground()
        .navigationTitle(selectedConversation?.title ?? "对话")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItemGroup(placement: .topBarTrailing) {
                Button {
                    Task { await model.refreshCanonicalState() }
                } label: {
                    Image(systemName: "arrow.clockwise")
                }
                .accessibilityLabel("刷新对话")
                .accessibilityIdentifier("conversationRefreshButton")

                if selectedConversation?.status == .running {
                    Button(role: .destructive) {
                        Task { await model.stopTurn(conversationID: conversationID) }
                    } label: {
                        Image(systemName: "stop.fill")
                    }
                    .accessibilityLabel("停止当前运行")
                    .accessibilityIdentifier("stopTurnButton")
                }
            }
        }
        .confirmationDialog(
            "确认审批操作",
            isPresented: $showingApprovalConfirmation,
            titleVisibility: .visible
        ) {
            Button(pendingApprovalDecision ? "允许" : "拒绝", role: pendingApprovalDecision ? nil : .destructive) {
                Task { await model.respondToApproval(conversationID: conversationID, approved: pendingApprovalDecision) }
            }
            Button("取消", role: .cancel) {}
        } message: {
            Text("只允许处理桌面明确投影的低影响或中影响审批。")
        }
        .task(id: model.canSendCommands) {
            if model.canSendCommands, let selectedConversation {
                await model.openConversation(selectedConversation)
            }
        }
    }

    @ViewBuilder
    private func conversationContent(conversation: ConversationSummary, messages: [ConversationMessage]) -> some View {
        ScrollViewReader { proxy in
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 14) {
                    conversationHeader(conversation: conversation)

                    if let approval = model.approvals[conversation.id], approval.impact != .high {
                        ApprovalRow(approval: approval) { approved in
                            pendingApprovalDecision = approved
                            showingApprovalConfirmation = true
                        }
                        .accessibilityIdentifier("approvalRow")
                    }

                    ForEach(messages) { message in
                        MessageRow(message: message)
                            .id(message.id)
                    }
                    Color.clear.frame(height: 1).id("conversationBottom")
                }
                .padding(.horizontal, LinkTheme.pagePadding)
                .padding(.top, 12)
                .padding(.bottom, 18)
            }
            .safeAreaInset(edge: .bottom) {
                ComposerBar(model: model, conversationID: conversation.id)
            }
            .scrollDismissesKeyboard(.interactively)
            .onChange(of: messages.count) { _, _ in
                withAnimation { proxy.scrollTo("conversationBottom", anchor: .bottom) }
            }
        }
    }

    private func conversationHeader(conversation: ConversationSummary) -> some View {
        HStack(spacing: 10) {
            LinkIconTile(systemImage: conversation.status.linkSymbol, tone: conversation.status.linkTone, size: 34)
            VStack(alignment: .leading, spacing: 3) {
                Text(conversation.status.label)
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(conversation.status.linkTone.color)
                Text("来自桌面 OPL App")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
            Spacer()
            if conversation.needsUserAction {
                LinkStatusPill(title: "需要确认", systemImage: "hand.raised.fill", tone: .attention)
            }
        }
        .padding(.bottom, 2)
    }
}

private struct MessageRow: View {
    let message: ConversationMessage

    private var isUser: Bool { message.role == .user }
    private var author: String { isUser ? "你" : "OPL App" }

    var body: some View {
        VStack(alignment: isUser ? .trailing : .leading, spacing: 5) {
            Text(author)
                .font(.caption.weight(.semibold))
                .foregroundStyle(.secondary)

            Text(message.text)
                .frame(maxWidth: isUser ? 320 : .infinity, alignment: .leading)
                .padding(.vertical, 11)
                .padding(.horizontal, 13)
                .background(isUser ? LinkTheme.accentStrong : LinkTheme.surface, in: RoundedRectangle(cornerRadius: LinkTheme.cornerRadius, style: .continuous))
                .overlay {
                    if !isUser {
                        RoundedRectangle(cornerRadius: LinkTheme.cornerRadius, style: .continuous)
                            .stroke(LinkTheme.hairline, lineWidth: 1)
                    }
                }
                .foregroundStyle(isUser ? Color.white : .primary)
                .textSelection(.enabled)
        }
        .frame(maxWidth: .infinity, alignment: isUser ? .trailing : .leading)
        .accessibilityElement(children: .combine)
        .accessibilityLabel("\(author)：\(message.text)")
    }
}

private struct ApprovalRow: View {
    let approval: ApprovalRequest
    let choose: (Bool) -> Void

    var body: some View {
        LinkSurface {
            VStack(alignment: .leading, spacing: 12) {
                HStack(spacing: 10) {
                    LinkIconTile(systemImage: "hand.raised.fill", tone: .attention)
                    VStack(alignment: .leading, spacing: 3) {
                        Text("需要你的确认")
                            .font(.headline)
                        Text(approval.impact.label)
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(LinkTheme.attention)
                    }
                    Spacer()
                }
                Text(approval.summary)
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                LinkGlassActionGroup {
                    HStack(spacing: 10) {
                        Button("允许") { choose(true) }
                            .controlSize(.regular)
                            .linkPrimaryAction()
                        Button("拒绝", role: .destructive) { choose(false) }
                            .controlSize(.regular)
                            .linkSecondaryAction()
                    }
                }
            }
        }
    }
}

private struct ComposerBar: View {
    let model: LinkAppModel
    let conversationID: String
    @FocusState private var composerFocused: Bool

    var body: some View {
        HStack(alignment: .bottom, spacing: 9) {
            TextField("发送给桌面 OPL App", text: Binding(
                get: { model.draft },
                set: { model.saveDraft($0) }
            ), axis: .vertical)
            .lineLimit(1...5)
            .focused($composerFocused)
            .linkInputSurface()
            .accessibilityIdentifier("conversationComposer")

            Button {
                Task { await model.sendText(conversationID: conversationID) }
            } label: {
                Image(systemName: "arrow.up")
                    .font(.body.weight(.bold))
                    .frame(width: 30, height: 30)
            }
            .buttonStyle(.plain)
            .foregroundStyle(.white)
            .background(LinkTheme.accentStrong, in: Circle())
            .disabled(!model.canSendCommands || model.draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            .opacity(!model.canSendCommands || model.draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? 0.45 : 1)
            .accessibilityLabel("发送消息")
            .accessibilityIdentifier("sendTextButton")
        }
        .padding(.horizontal, LinkTheme.pagePadding)
        .padding(.vertical, 10)
        .background(.bar)
        .overlay(alignment: .top) {
            Rectangle()
                .fill(LinkTheme.hairline)
                .frame(height: 1)
        }
        .toolbar {
            ToolbarItemGroup(placement: .keyboard) {
                Spacer()
                Button("完成") { composerFocused = false }
                    .accessibilityIdentifier("dismissKeyboardButton")
            }
        }
    }
}

#Preview("对话") {
    let environment = AppEnvironment.live(arguments: ["-opl-link-demo"])
    return NavigationStack {
        ConversationView(model: environment.makeModel(), conversationID: "thread-demo-1")
    }
}
