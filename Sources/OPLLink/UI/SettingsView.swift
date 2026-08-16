import SwiftUI

struct SettingsView: View {
    let model: LinkAppModel
    @State private var showingRevokeConfirmation = false

    var body: some View {
        List {
            Section("连接") {
                LabeledContent("状态") {
                    Text(model.connectionDescription)
                        .foregroundStyle(.secondary)
                }
                LabeledContent("设备") {
                    Text(model.deviceLabel)
                        .foregroundStyle(.secondary)
                }
                if let lastSyncAt = model.lastSyncAt {
                    LabeledContent("最近同步") {
                        Text(lastSyncAt, style: .relative)
                            .foregroundStyle(.secondary)
                    }
                }
            }

            Section("通知") {
                Label("通知权限由系统设置管理", systemImage: "bell")
                Text("未授权通知不会影响前台查看和操作。后台只会发送通用更新信号，不包含任务内容。")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
            }

            Section("隐私") {
                Label("端到端加密", systemImage: "lock.shield")
                Text("任务文本、工作区路径、审批内容和密钥不会写入 provider 或日志。手机只保存受保护的只读投影和未发送草稿。")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
            }

            Section {
                Button(role: .destructive) {
                    showingRevokeConfirmation = true
                } label: {
                    Label("撤销此配对", systemImage: "person.crop.circle.badge.xmark")
                }
                .disabled(!model.isPaired || model.isBusy)
                .accessibilityIdentifier("revokePairingButton")
            } footer: {
                Text("撤销会阻止此设备重新连接；桌面任务不会被删除。再次使用必须重新获得邀请并配对。")
            }

            Section {
                LabeledContent("产品") { Text("OPL Link") }
                LabeledContent("母品牌") { Text("One Person Lab") }
                LabeledContent("客户端") { Text("iOS 17+") }
            } header: {
                Text("关于")
            }
        }
        .listStyle(.insetGrouped)
        .navigationTitle("设置")
        .confirmationDialog("撤销 OPL Link 配对？", isPresented: $showingRevokeConfirmation, titleVisibility: .visible) {
            Button("撤销配对", role: .destructive) {
                Task { await model.revokePairing() }
            }
            Button("取消", role: .cancel) {}
        } message: {
            Text("Cloud 确认 provider 身份和席位已清理后，手机才会删除本地配对密钥。")
        }
    }
}

#Preview("设置") {
    let environment = AppEnvironment.live(arguments: ["-opl-link-demo"])
    return SettingsView(model: environment.makeModel())
}
