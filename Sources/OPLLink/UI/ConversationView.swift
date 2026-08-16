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
                ContentUnavailableView("选择一项任务", systemImage: "bubble.left.and.bubble.right", description: Text("在任务页选择桌面任务后继续对话。"))
            }
        }
        .navigationTitle(selectedTask?.title ?? "对话")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItemGroup(placement: .topBarTrailing) {
                Button {
                    Task { await model.refreshCanonicalState() }
                } label: {
                    Label("刷新", systemImage: "arrow.clockwise")
                }
                .accessibilityIdentifier("conversationRefreshButton")
                if selectedTask?.status == .running {
                    Button(role: .destructive) {
                        Task { await model.stopTurn() }
                    } label: {
                        Label("停止", systemImage: "stop.circle")
                    }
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
                .padding(.horizontal, 16)
                .padding(.vertical, 20)
            }
            .safeAreaInset(edge: .bottom) {
                ComposerBar(model: model)
            }
            .onChange(of: messages.count) { _, _ in
                withAnimation { proxy.scrollTo("conversationBottom", anchor: .bottom) }
            }
        }
    }
}

private struct MessageRow: View {
    let message: ConversationMessage

    var body: some View {
        VStack(alignment: message.role == .user ? .trailing : .leading, spacing: 4) {
            Text(message.role == .user ? "你" : "桌面")
                .font(.caption.weight(.semibold))
                .foregroundStyle(.secondary)
            Text(message.text)
                .frame(maxWidth: .infinity, alignment: message.role == .user ? .trailing : .leading)
                .padding(.vertical, 8)
                .padding(.horizontal, 10)
                .background(message.role == .user ? Color.accentColor.opacity(0.12) : Color.secondary.opacity(0.10))
                .clipShape(RoundedRectangle(cornerRadius: 8))
                .textSelection(.enabled)
        }
        .frame(maxWidth: .infinity, alignment: message.role == .user ? .trailing : .leading)
        .accessibilityElement(children: .combine)
        .accessibilityLabel("\(message.role == .user ? "你" : "桌面")：\(message.text)")
    }
}

private struct ApprovalRow: View {
    let approval: ApprovalRequest
    let choose: (Bool) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Label("需要你的确认 · \(approval.impact.label)", systemImage: "hand.raised")
                .font(.headline)
            Text(approval.summary)
                .foregroundStyle(.secondary)
            HStack {
                Button("允许") { choose(true) }
                    .buttonStyle(.borderedProminent)
                Button("拒绝", role: .destructive) { choose(false) }
                    .buttonStyle(.bordered)
            }
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color.orange.opacity(0.10))
        .clipShape(RoundedRectangle(cornerRadius: 8))
    }
}

private struct ComposerBar: View {
    let model: LinkAppModel
    @FocusState private var composerFocused: Bool

    var body: some View {
        HStack(alignment: .bottom, spacing: 8) {
            TextField("发送给桌面…", text: Binding(
                get: { model.draft },
                set: { model.saveDraft($0) }
            ), axis: .vertical)
            .lineLimit(1...5)
            .textFieldStyle(.roundedBorder)
            .focused($composerFocused)
            .accessibilityIdentifier("conversationComposer")
            Button {
                Task { await model.sendText() }
            } label: {
                Image(systemName: "arrow.up.circle.fill")
                    .font(.title2)
            }
            .buttonStyle(.borderless)
            .disabled(!model.canSendCommands || model.draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            .accessibilityLabel("发送消息")
            .accessibilityIdentifier("sendTextButton")
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .background(.bar)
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
