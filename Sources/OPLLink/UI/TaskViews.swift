import SwiftUI

struct TaskListView: View {
    let model: LinkAppModel
    @Binding var selectedTab: LinkTab
    @State private var showingNewTask = false

    var body: some View {
        List {
            if model.pairingState == .staleProjection || model.pairingState == .pairedDesktopUnavailable {
                Section {
                    VStack(alignment: .leading, spacing: 8) {
                        Label(model.connectionDescription, systemImage: "exclamationmark.triangle")
                            .font(.headline)
                        Text("列表仅是桌面最近一次投影。刷新成功前不会推断任务正在运行或已完成。")
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                        Button {
                            Task { await model.refreshCanonicalState() }
                        } label: {
                            Label("刷新桌面状态", systemImage: "arrow.clockwise")
                        }
                        .buttonStyle(.bordered)
                        .accessibilityIdentifier("refreshTasksButton")
                    }
                    .padding(.vertical, 4)
                }
            }

            Section {
                if model.tasks.isEmpty {
                    ContentUnavailableView("还没有任务", systemImage: "checklist", description: Text("从桌面开始一个任务，或使用右上角创建。"))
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
            } header: {
                Text("桌面任务")
            }
        }
        .listStyle(.insetGrouped)
        .navigationTitle("任务")
        .toolbar {
            ToolbarItemGroup(placement: .topBarTrailing) {
                Button {
                    Task { await model.refreshCanonicalState() }
                } label: {
                    Label("刷新", systemImage: "arrow.clockwise")
                }
                .accessibilityIdentifier("toolbarRefreshButton")
                Button {
                    showingNewTask = true
                } label: {
                    Label("新任务", systemImage: "plus")
                }
                .accessibilityIdentifier("newTaskButton")
            }
        }
        .sheet(isPresented: $showingNewTask) {
            NewTaskSheet(model: model)
        }
    }
}

private struct TaskRow: View {
    let task: TaskSummary

    var body: some View {
        HStack(alignment: .top, spacing: 12) {
            Image(systemName: task.needsUserAction ? "hand.raised" : "circle.fill")
                .foregroundStyle(task.needsUserAction ? .orange : .secondary)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 5) {
                Text(task.title)
                    .font(.body.weight(.medium))
                    .foregroundStyle(.primary)
                HStack(spacing: 8) {
                    Text(task.status.label)
                    Text(task.updatedAt, style: .relative)
                }
                .font(.footnote)
                .foregroundStyle(.secondary)
            }
            Spacer(minLength: 4)
            Image(systemName: "chevron.right")
                .font(.footnote.weight(.semibold))
                .foregroundStyle(.tertiary)
                .accessibilityHidden(true)
        }
        .padding(.vertical, 6)
    }
}

private struct NewTaskSheet: View {
    @Environment(\.dismiss) private var dismiss
    let model: LinkAppModel
    @State private var text = ""

    var body: some View {
        NavigationStack {
            Form {
                Section("新任务") {
                    TextField("想让桌面处理什么？", text: $text, axis: .vertical)
                        .lineLimit(3...6)
                        .accessibilityIdentifier("startTaskText")
                }
                Section {
                    Text("任务会使用桌面的默认工作区、模型、权限和 Agent 配置。手机不提供这些编辑器。")
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                }
            }
            .navigationTitle("开始任务")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("取消") { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button {
                        Task {
                            await model.startTask(text: text)
                            dismiss()
                        }
                    } label: {
                        Label("开始", systemImage: "play.fill")
                    }
                    .disabled(text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !model.canSendCommands)
                    .accessibilityIdentifier("startTaskButton")
                }
            }
        }
    }
}

#Preview("任务列表") {
    let environment = AppEnvironment.live(arguments: ["-opl-link-demo"])
    let model = environment.makeModel()
    return TaskListView(model: model, selectedTab: .constant(.tasks))
}
