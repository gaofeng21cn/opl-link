import SwiftUI
import PhotosUI
import UniformTypeIdentifiers
import UIKit

struct PhoneCapabilitiesSheet: View {
    @Bindable var model: HostSession
    @Environment(\.dismiss) private var dismiss
    @State private var module: PhoneCapabilityModule = .calendar
    @State private var action: Action = .read
    @State private var title = ""
    @State private var query = ""
    @State private var date = Date().addingTimeInterval(3600)
    @State private var photoItems: [PhotosPickerItem] = []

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
                        ForEach(PhoneCapabilityModule.allCases) { item in Label(item.title, systemImage: item.symbol).tag(item) }
                    }
                    Text(module.detail).font(.caption).foregroundStyle(.secondary)
                } header: { Text("仅本次消息使用") }
                if module == .photos {
                    Section("照片") {
                        PhotosPicker(selection: $photoItems, maxSelectionCount: 1, matching: .images) { Label("选择一张照片", systemImage: "photo") }
                        Text("照片会作为普通附件发送；选择完成后本面板自动关闭。")
                            .font(.caption).foregroundStyle(.secondary)
                    }
                } else {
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
                }
                if let context = model.phoneContext {
                    Section("已准备的本次上下文") {
                        Label(context.module.title, systemImage: context.module.symbol)
                        Text(context.text).font(.caption.monospaced()).lineLimit(8).textSelection(.enabled)
                        Button("移除本次上下文", role: .destructive) { model.clearPhoneCapability() }
                    }
                }
                if let error = model.error {
                    Section {
                        Label(error, systemImage: "exclamationmark.circle")
                            .font(.subheadline)
                            .foregroundStyle(LinkTheme.danger)
                    }
                }
                Section {
                    Text("配对和系统权限不会自动开启手机能力。发送成功后，本次上下文会自动清除；下一条消息不会继承。")
                        .font(.caption).foregroundStyle(.secondary)
                }
            }
            .navigationTitle("手机能力")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("关闭") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button(model.phoneCapabilityRunning ? "读取中…" : "加入本次消息") { run() }
                        .disabled(model.phoneCapabilityRunning || module == .photos)
                }
            }
            .onChange(of: module) { _, _ in
                model.error = nil
                if let fallback = actions.first, !actions.contains(action) {
                    action = fallback
                }
            }
            .onChange(of: photoItems) { _, items in
                guard let item = items.first else { return }
                Task {
                    if let data = try? await item.loadTransferable(type: Data.self), let prepared = preparePhoto(data) {
                        model.addAttachment(name: "手机照片-\(UUID().uuidString.prefix(6)).jpg", mimeType: "image/jpeg", data: prepared)
                        dismiss()
                    }
                    photoItems = []
                }
            }
        }
        .presentationDetents([.medium, .large])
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
        Task {
            await model.preparePhoneCapability(module, action: selected)
            if model.phoneContext != nil { dismiss() }
        }
    }

    private func preparePhoto(_ data: Data) -> Data? {
        guard let image = UIImage(data: data) else { return data }
        let longest = max(image.size.width, image.size.height)
        let scale = min(1, 768 / max(longest, 1))
        let size = CGSize(width: image.size.width * scale, height: image.size.height * scale)
        let renderer = UIGraphicsImageRenderer(size: size)
        let resized = renderer.jpegData(withCompressionQuality: 0.78) { _ in image.draw(in: CGRect(origin: .zero, size: size)) }
        if resized.count <= 64 * 1024 { return resized }
        return renderer.jpegData(withCompressionQuality: 0.45) { _ in image.draw(in: CGRect(origin: .zero, size: size)) }
    }
}
