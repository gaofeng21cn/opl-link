import SwiftUI

struct ConversationView: View {
    let model: LinkAppModel
    @State private var showingApprovalConfirmation = false
    @State private var pendingApprovalDecision = false

    private var selectedTask: TaskSummary? {
        guard let id = model.selectedTaskID else { return nil }
        return model.tasks.first(where: { $0.id == id })
    }

    var body: some View {
        Group {
            if let selectedTask, let messages = model.messages[selectedTask.id] {
                conversation(task: selectedTask, messages: messages)
            } else {
                ContentUnavailableView(
                    "选择一项任务",
                    systemImage: "sparkles",
                    description: Text("在任务页选择桌面任务后继续对话。")
                )
                .padding(.horizontal, LinkTheme.pagePadding)
            }
        }
        .linkPageBackground()
        .navigationTitle(selectedTask?.title ?? "对话")
        .navigationBarTitleDisplayMode(selectedTask == nil ? .large : .inline)
        .toolbar {
            ToolbarItemGroup(placement: .topBarTrailing) {
                Button {
                    Task { await model.refreshCanonicalState() }
                } label: {
                    Image(systemName: "arrow.clockwise")
                }
                .accessibilityLabel("刷新")
                .accessibilityIdentifier("conversationRefreshButton")

                if selectedTask?.status == .running {
                    Button(role: .destructive) {
                        Task { await model.stopTurn() }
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
                Task { await model.respondToApproval(approved: pendingApprovalDecision) }
            }
            Button("取消", role: .cancel) {}
        } message: {
            Text("只允许处理桌面明确投影的低影响或中影响审批。")
        }
    }

    @ViewBuilder
    private func conversation(task: TaskSummary, messages: [ConversationMessage]) -> some View {
        ScrollViewReader { proxy in
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 14) {
                    conversationHeader(task: task)

                    if let approval = model.approvals[task.id], approval.impact != .high {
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
                ComposerBar(model: model)
            }
            .scrollDismissesKeyboard(.interactively)
            .onChange(of: messages.count) { _, _ in
                withAnimation { proxy.scrollTo("conversationBottom", anchor: .bottom) }
            }
        }
    }

    private func conversationHeader(task: TaskSummary) -> some View {
        HStack(spacing: 10) {
            LinkIconTile(systemImage: task.status.linkSymbol, tone: task.status.linkTone, size: 34)
            VStack(alignment: .leading, spacing: 3) {
                Text(task.status.label)
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(task.status.linkTone.color)
                Text("桌面运行状态实时投影")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
            Spacer()
            LinkStatusPill(title: task.status.label, systemImage: task.status.linkSymbol, tone: task.status.linkTone)
        }
        .padding(.bottom, 2)
    }
}

private struct MessageRow: View {
    let message: ConversationMessage

    private var isUser: Bool { message.role == .user }

    var body: some View {
        VStack(alignment: isUser ? .trailing : .leading, spacing: 5) {
            Text(isUser ? "你" : "桌面 AI")
                .font(.caption.weight(.semibold))
                .foregroundStyle(.secondary)

            Text(message.text)
                .frame(maxWidth: isUser ? 320 : .infinity, alignment: isUser ? .leading : .leading)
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
        .accessibilityLabel("\(isUser ? "你" : "桌面 AI")：\(message.text)")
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

private struct ComposerBar: View {
    let model: LinkAppModel
    @FocusState private var composerFocused: Bool

    var body: some View {
        HStack(alignment: .bottom, spacing: 9) {
            TextField("发送给桌面 AI…", text: Binding(
                get: { model.draft },
                set: { model.saveDraft($0) }
            ), axis: .vertical)
            .lineLimit(1...5)
            .focused($composerFocused)
            .accessibilityIdentifier("conversationComposer")

            Button {
                Task { await model.sendText() }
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
    let model = environment.makeModel()
    return ConversationView(model: model)
}
