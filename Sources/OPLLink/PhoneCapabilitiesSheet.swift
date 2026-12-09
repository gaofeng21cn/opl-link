import SwiftUI
import UIKit

struct PhoneCapabilitiesSheet: View {
    let onInsertContext: (String) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var module: PhoneCapabilityModule = .calendar
    @State private var action: Action = .read
    @State private var title = ""
    @State private var query = ""
    @State private var date = Date().addingTimeInterval(3600)
    @State private var running = false
    @State private var errorMessage: String?

    private let broker = PhoneCapabilityBroker()

    private enum Action: String, CaseIterable, Identifiable {
        case read = "读取"
        case create = "新建"
        case search = "搜索"
        var id: String { rawValue }
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    Picker("能力", selection: $module) {
                        ForEach(availableModules) { item in
                            Label(item.title, systemImage: item.symbol).tag(item)
                        }
                    }
                    Text(module.detail).font(.caption).foregroundStyle(.secondary)
                } header: { Text("仅本次消息使用") }

                Section {
                    Picker("操作", selection: $action) {
                        ForEach(actions) { Text($0.rawValue).tag($0) }
                    }.pickerStyle(.segmented)
                    if action == .create {
                        TextField("标题", text: $title)
                        DatePicker("时间", selection: $date)
                    } else if action == .search {
                        TextField("搜索文本", text: $query)
                    }
                }

                if let errorMessage {
                    Section {
                        Label(errorMessage, systemImage: "exclamationmark.circle")
                            .font(.subheadline)
                            .foregroundStyle(.red)
                    }
                }

                Section {
                    Text("照片可直接通过输入框附件按钮选取；手机能力上下文仅加入本次消息，发送后不会跨对话自动继承。")
                        .font(.caption).foregroundStyle(.secondary)
                }
            }
            .navigationTitle("手机能力")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("关闭") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button(running ? "读取中…" : "加入本次消息") { run() }
                        .disabled(running)
                }
            }
            .onChange(of: module) { _, _ in
                errorMessage = nil
                if let fallback = actions.first, !actions.contains(action) {
                    action = fallback
                }
            }
        }
        .presentationDetents([.medium, .large])
    }

    private var availableModules: [PhoneCapabilityModule] {
        PhoneCapabilityModule.allCases.filter { $0 != .photos }
    }

    private var actions: [Action] {
        switch module {
        case .calendar, .reminders, .alarms: return module == .alarms ? [.create] : [.read, .create]
        case .location: return [.read, .search]
        case .music: return [.read, .search]
        case .health: return [.read]
        case .photos: return []
        }
    }

    private func run() {
        let selected: PhoneCapabilityAction
        switch action {
        case .read: selected = .read
        case .create: selected = .create(title: title, date: date)
        case .search: selected = .search(query)
        }
        running = true
        errorMessage = nil
        Task {
            defer { running = false }
            do {
                let context = try await broker.perform(module, action: selected)
                let wrapped = "[手机能力：\(module.title)]\n\(context.text)\n"
                onInsertContext(wrapped)
                dismiss()
            } catch {
                errorMessage = error.localizedDescription
            }
        }
    }
}
