import SwiftUI

struct ConversationListView: View {
    let model: LinkAppModel
    @State private var showingNewConversation = false
    @State private var searchText = ""

    var body: some View {
        List {
            Section {
                connectionOverview
                    .listRowInsets(.init(top: 8, leading: 20, bottom: 12, trailing: 20))
                    .listRowSeparator(.hidden)
                    .listRowBackground(Color.clear)
            }

            if model.pairingState == .staleProjection || model.pairingState == .pairedDesktopUnavailable {
                Section {
                    staleProjectionRow
                        .listRowInsets(.init(top: 12, leading: 20, bottom: 12, trailing: 20))
                }
            }

            Section {
                if visibleConversations.isEmpty {
                    ContentUnavailableView(
                        searchText.isEmpty ? "还没有对话" : "没有匹配的对话",
                        systemImage: searchText.isEmpty ? "bubble.left.and.bubble.right" : "magnifyingglass",
                        description: searchText.isEmpty ? Text("从 iPhone 发起一段对话，或在电脑端开始后刷新。") : Text("换个关键词再试。")
                    )
                    .frame(maxWidth: .infinity, minHeight: 260)
                    .listRowSeparator(.hidden)
                    .listRowBackground(Color.clear)
                } else {
                    ForEach(visibleConversations) { conversation in
                        NavigationLink {
                            ConversationView(model: model, conversationID: conversation.id)
                        } label: {
                            ConversationRow(conversation: conversation)
                        }
                        .accessibilityIdentifier("conversationRow-\(conversation.id)")
                    }
                }
            } header: {
                LinkSectionLabel(title: "最近对话", detail: conversationCountLabel)
            }
        }
        .listStyle(.plain)
        .scrollContentBackground(.hidden)
        .refreshable { await model.refreshCanonicalState() }
        .searchable(text: $searchText, prompt: "搜索对话")
        .linkPageBackground()
        .navigationTitle("对话")
        .navigationBarTitleDisplayMode(.large)
        .toolbar {
            ToolbarItemGroup(placement: .topBarTrailing) {
                Button {
                    Task { await model.refreshCanonicalState() }
                } label: {
                    Image(systemName: "arrow.clockwise")
                }
                .accessibilityLabel("刷新对话")
                .accessibilityIdentifier("toolbarRefreshButton")

                Button {
                    showingNewConversation = true
                } label: {
                    Image(systemName: "square.and.pencil")
                }
                .accessibilityLabel("新建对话")
                .accessibilityIdentifier("newConversationButton")
            }
        }
        .sheet(isPresented: $showingNewConversation) {
            NewConversationSheet(model: model)
                .presentationDetents([.medium, .large])
                .presentationDragIndicator(.visible)
        }
    }

    private var visibleConversations: [ConversationSummary] {
        let source = model.conversations.sorted { lhs, rhs in
            if lhs.needsUserAction != rhs.needsUserAction { return lhs.needsUserAction }
            return lhs.updatedAt > rhs.updatedAt
        }
        let query = searchText.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !query.isEmpty else { return source }
        return source.filter { $0.title.localizedCaseInsensitiveContains(query) }
    }

    private var connectionOverview: some View {
        HStack(spacing: 13) {
            LinkBrandMark(size: 42)
            VStack(alignment: .leading, spacing: 3) {
                Text("OPL App")
                    .font(.headline)
                Text(model.pairingState == .pairedReady ? "桌面对话已连接" : model.connectionDescription)
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
            }
            Spacer(minLength: 8)
            LinkStatusPill(
                title: model.connectionDescription,
                systemImage: model.pairingState.linkSymbol,
                tone: model.pairingState.linkTone
            )
        }
    }

    private var staleProjectionRow: some View {
        HStack(alignment: .top, spacing: 12) {
            LinkIconTile(systemImage: model.pairingState.linkSymbol, tone: .attention)
            VStack(alignment: .leading, spacing: 7) {
                Text(model.connectionDescription)
                    .font(.headline)
                Text("当前显示最近一次同步的对话。")
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
                Button {
                    Task { await model.refreshCanonicalState() }
                } label: {
                    Label("重新连接并刷新", systemImage: "arrow.clockwise")
                }
                .linkSecondaryAction()
                .accessibilityIdentifier("refreshConversationsButton")
            }
        }
    }

    private var conversationCountLabel: String {
        let attention = model.conversations.filter(\.needsUserAction).count
        return attention == 0 ? "\(model.conversations.count) 个" : "\(attention) 个待确认"
    }
}

private struct ConversationRow: View {
    let conversation: ConversationSummary

    var body: some View {
        HStack(alignment: .center, spacing: 12) {
            LinkIconTile(
                systemImage: conversation.needsUserAction ? "hand.raised.fill" : conversation.status.linkSymbol,
                tone: conversation.needsUserAction ? .attention : conversation.status.linkTone,
                size: 38
            )
            VStack(alignment: .leading, spacing: 6) {
                Text(conversation.title)
                    .font(.body.weight(.semibold))
                    .foregroundStyle(.primary)
                    .lineLimit(2)
                    .multilineTextAlignment(.leading)
                HStack(spacing: 6) {
                    Label(conversation.status.label, systemImage: conversation.status.linkSymbol)
                        .foregroundStyle(conversation.needsUserAction ? LinkTheme.attention : conversation.status.linkTone.color)
                    Text(conversation.updatedAt, style: .relative)
                        .foregroundStyle(.secondary)
                }
                .font(.caption.weight(.medium))
            }
        }
        .padding(.vertical, 4)
        .accessibilityElement(children: .combine)
    }
}

private struct NewConversationSheet: View {
    @Environment(\.dismiss) private var dismiss
    let model: LinkAppModel
    @State private var text = ""
    @State private var isSubmitting = false
    @FocusState private var conversationFieldFocused: Bool

    var body: some View {
        NavigationStack {
            VStack(alignment: .leading, spacing: 20) {
                TextField("给桌面 OPL App 发送第一条消息", text: $text, axis: .vertical)
                    .lineLimit(4...8)
                    .focused($conversationFieldFocused)
                    .linkInputSurface()
                    .accessibilityIdentifier("startConversationText")

                Spacer(minLength: 0)

                Button(action: startConversation) {
                    Label(isSubmitting ? "正在发送" : "开始对话", systemImage: "arrow.up.circle.fill")
                        .font(.headline)
                        .frame(maxWidth: .infinity, minHeight: 28)
                }
                .controlSize(.large)
                .linkPrimaryAction()
                .disabled(text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !model.canSendCommands || isSubmitting)
                .accessibilityIdentifier("startConversationButton")
            }
            .padding(.horizontal, LinkTheme.pagePadding)
            .padding(.vertical, 20)
            .linkPageBackground()
            .navigationTitle("新建对话")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("取消") { dismiss() }
                }
            }
            .onAppear { conversationFieldFocused = true }
        }
    }

    private func startConversation() {
        Task {
            isSubmitting = true
            if await model.startConversation(text: text) {
                dismiss()
            }
            isSubmitting = false
        }
    }
}

#Preview("对话列表") {
    let environment = AppEnvironment.live(arguments: ["-opl-link-demo"])
    return NavigationStack {
        ConversationListView(model: environment.makeModel())
    }
}
