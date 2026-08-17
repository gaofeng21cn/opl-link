import SwiftUI

struct TaskListView: View {
    let model: LinkAppModel
    @Binding var selectedTab: LinkTab
    @State private var showingNewTask = false

    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: LinkTheme.sectionSpacing) {
                workspaceHeader

                if model.pairingState == .staleProjection || model.pairingState == .pairedDesktopUnavailable {
                    LinkSurface {
                        HStack(alignment: .top, spacing: 12) {
                            LinkIconTile(systemImage: model.pairingState.linkSymbol, tone: .attention)
                            VStack(alignment: .leading, spacing: 7) {
                                Text(model.connectionDescription)
                                    .font(.headline)
                                Text("当前显示桌面最近一次同步的状态。刷新完成前，任务状态可能已经变化。")
                                    .font(.subheadline)
                                    .foregroundStyle(.secondary)
                                    .fixedSize(horizontal: false, vertical: true)
                                Button {
                                    Task { await model.refreshCanonicalState() }
                                } label: {
                                    Label("刷新桌面状态", systemImage: "arrow.clockwise")
                                }
                                .linkSecondaryAction()
                                .accessibilityIdentifier("refreshTasksButton")
                            }
                        }
                    }
                }

                LinkSectionLabel(title: "最近任务", detail: taskCountLabel)

                if model.tasks.isEmpty {
                    LinkSurface(padding: 24) {
                        ContentUnavailableView(
                            "还没有任务",
                            systemImage: "sparkles",
                            description: Text("从 iPhone 发起任务，桌面端会使用当前工作区和配置开始处理。")
                        )
                    }
                } else {
                    ForEach(model.tasks) { task in
                        Button {
                            Task {
                                await model.selectTask(task)
                                selectedTab = .conversation
                            }
                        } label: {
                            TaskRow(task: task)
                        }
                        .buttonStyle(.plain)
                        .accessibilityIdentifier("taskRow-\(task.id)")
                    }
                }
            }
            .padding(.horizontal, LinkTheme.pagePadding)
            .padding(.top, 12)
            .padding(.bottom, 32)
        }
        .refreshable { await model.refreshCanonicalState() }
        .linkPageBackground()
        .navigationTitle("任务")
        .navigationBarTitleDisplayMode(.large)
        .toolbar {
            ToolbarItemGroup(placement: .topBarTrailing) {
                Button {
                    Task { await model.refreshCanonicalState() }
                } label: {
                    Image(systemName: "arrow.clockwise")
                }
                .accessibilityLabel("刷新")
                .accessibilityIdentifier("toolbarRefreshButton")

                Button {
                    showingNewTask = true
                } label: {
                    Image(systemName: "plus")
                }
                .accessibilityLabel("新任务")
                .accessibilityIdentifier("newTaskButton")
            }
        }
        .sheet(isPresented: $showingNewTask) {
            NewTaskSheet(model: model)
                .presentationDragIndicator(.visible)
        }
    }

    private var workspaceHeader: some View {
        HStack(spacing: 13) {
            LinkBrandMark(size: 42)
            VStack(alignment: .leading, spacing: 3) {
                Text("桌面工作区")
                    .font(.headline)
                Text(model.deviceLabel)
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

    private var taskCountLabel: String {
        let active = model.tasks.filter { $0.status == .running || $0.status == .waitingForUser }.count
        return active == 0 ? "\(model.tasks.count) 项" : "\(active) 项进行中"
    }
}

private struct TaskRow: View {
    let task: TaskSummary

    var body: some View {
        HStack(alignment: .center, spacing: 12) {
            LinkIconTile(
                systemImage: task.needsUserAction ? "hand.raised.fill" : task.status.linkSymbol,
                tone: task.needsUserAction ? .attention : task.status.linkTone,
                size: 38
            )
            VStack(alignment: .leading, spacing: 5) {
                Text(task.title)
                    .font(.body.weight(.semibold))
                    .foregroundStyle(.primary)
                    .lineLimit(2)
                    .multilineTextAlignment(.leading)
                HStack(spacing: 6) {
                    Text(task.status.label)
                        .foregroundStyle(task.needsUserAction ? LinkTheme.attention : task.status.linkTone.color)
                        .fontWeight(.medium)
                    Text("·")
                    Text(task.updatedAt, style: .relative)
                }
                .font(.caption)
                .foregroundStyle(.secondary)
            }
            Spacer(minLength: 4)
            Image(systemName: "chevron.right")
                .font(.footnote.weight(.semibold))
                .foregroundStyle(.tertiary)
                .accessibilityHidden(true)
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(LinkTheme.surface, in: RoundedRectangle(cornerRadius: LinkTheme.cornerRadius, style: .continuous))
        .overlay {
            RoundedRectangle(cornerRadius: LinkTheme.cornerRadius, style: .continuous)
                .stroke(task.needsUserAction ? LinkTheme.attention.opacity(0.35) : LinkTheme.hairline, lineWidth: 1)
        }
        .contentShape(Rectangle())
    }
}

private struct NewTaskSheet: View {
    @Environment(\.dismiss) private var dismiss
    let model: LinkAppModel
    @State private var text = ""
    @FocusState private var taskFieldFocused: Bool

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: LinkTheme.sectionSpacing) {
                    HStack(alignment: .top, spacing: 12) {
                        LinkIconTile(systemImage: "sparkles", size: 42)
                        VStack(alignment: .leading, spacing: 4) {
                            Text("交给桌面 AI 工作台")
                                .font(.headline)
                            Text("任务会使用桌面端当前的工作区、模型和权限配置。")
                                .font(.subheadline)
                                .foregroundStyle(.secondary)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                    }

                    LinkSurface {
                        TextField("描述你想完成的任务", text: $text, axis: .vertical)
                            .lineLimit(3...6)
                            .focused($taskFieldFocused)
                            .accessibilityIdentifier("startTaskText")
                    }

                    Button(action: startTask) {
                        Label("开始任务", systemImage: "play.fill")
                            .font(.headline)
                            .frame(maxWidth: .infinity)
                    }
                    .controlSize(.large)
                    .linkPrimaryAction()
                    .disabled(text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !model.canSendCommands)
                    .accessibilityIdentifier("startTaskButton")
                }
                .padding(.horizontal, LinkTheme.pagePadding)
                .padding(.vertical, 20)
            }
            .scrollDismissesKeyboard(.interactively)
            .linkPageBackground()
            .navigationTitle("新任务")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("取消") { dismiss() }
                }
            }
            .onAppear { taskFieldFocused = true }
        }
    }

    private func startTask() {
        Task {
            await model.startTask(text: text)
            dismiss()
        }
    }
}

#Preview("任务列表") {
    let environment = AppEnvironment.live(arguments: ["-opl-link-demo"])
    let model = environment.makeModel()
    return TaskListView(model: model, selectedTab: .constant(.tasks))
}
