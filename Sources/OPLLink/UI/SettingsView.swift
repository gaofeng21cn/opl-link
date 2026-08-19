import SwiftUI

struct SettingsView: View {
    let model: LinkAppModel
    @State private var showingRevokeConfirmation = false
    @State private var editingDeviceLabel = ""

    var body: some View {
        List {
            Section {
                connectionOverview
                    .listRowInsets(.init(top: 12, leading: 16, bottom: 12, trailing: 16))
                    .listRowBackground(LinkTheme.surface)
            }

            Section("连接") {
                SettingsValueRow(
                    title: "设备",
                    value: model.deviceLabel,
                    systemImage: "iphone"
                )
                HStack(spacing: 10) {
                    TextField("设备名称", text: $editingDeviceLabel)
                        .textInputAutocapitalization(.words)
                        .autocorrectionDisabled()
                        .accessibilityIdentifier("deviceLabelField")
                        .linkInputSurface()
                    Button {
                        Task { await model.renameDevice(editingDeviceLabel) }
                    } label: {
                        Image(systemName: "checkmark")
                            .frame(width: 30, height: 30)
                    }
                    .buttonStyle(.borderedProminent)
                    .accessibilityLabel("保存设备名称")
                    .accessibilityIdentifier("saveDeviceLabelButton")
                    .disabled(editingDeviceLabel.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || model.isBusy)
                }
                if let lastSyncAt = model.lastSyncAt {
                    HStack(spacing: 12) {
                        LinkIconTile(systemImage: "clock.arrow.circlepath", tone: .neutral, size: 32)
                        Text("最近同步")
                        Spacer()
                        Text(lastSyncAt, style: .relative)
                            .foregroundStyle(.secondary)
                    }
                }
            }

            Section("隐私与通知") {
                SettingsDetailRow(
                    title: "端到端加密",
                    detail: "对话内容只在这台 iPhone 与已配对桌面之间解密。",
                    systemImage: "lock.shield.fill",
                    tone: .positive
                )
                SettingsDetailRow(
                    title: "隐私通知",
                    detail: "后台更新不包含对话文本、路径、审批内容或密钥。",
                    systemImage: "bell.badge",
                    tone: .accent
                )
                if model.notificationsDenied {
                    SettingsDetailRow(
                        title: "通知未开启",
                        detail: "你仍可在打开 OPL Link 后刷新对话。若要接收更新提醒，请在系统设置中允许通知。",
                        systemImage: "bell.slash",
                        tone: .attention
                    )
                }
            }

            Section {
                Button(role: .destructive) {
                    showingRevokeConfirmation = true
                } label: {
                    Label("撤销此配对", systemImage: "link.badge.minus")
                }
                .disabled(!model.isPaired || model.isBusy)
                .accessibilityIdentifier("revokePairingButton")
            } footer: {
                Text("撤销后，这台 iPhone 将无法访问桌面对话；电脑上的对话不会被删除。")
            }

            Section("关于") {
                SettingsValueRow(title: "产品", value: "OPL Link", systemImage: "app.fill")
                SettingsValueRow(title: "母品牌", value: "One Person Lab", systemImage: "building.2.fill")
                SettingsValueRow(title: "兼容", value: "iOS 17 及以上", systemImage: "checkmark.seal.fill")
            }
        }
        .listStyle(.insetGrouped)
        .scrollContentBackground(.hidden)
        .linkPageBackground()
        .navigationTitle("设置")
        .navigationBarTitleDisplayMode(.large)
        .onAppear { editingDeviceLabel = model.deviceLabel }
        .confirmationDialog("撤销 OPL Link 配对？", isPresented: $showingRevokeConfirmation, titleVisibility: .visible) {
            Button("撤销配对", role: .destructive) {
                Task { await model.revokePairing() }
            }
            Button("取消", role: .cancel) {}
        } message: {
            Text("Link Service 确认连接身份和席位已清理后，手机才会删除本地配对密钥。")
        }
    }

    private var connectionOverview: some View {
        HStack(spacing: 13) {
            LinkBrandMark(size: 46)
            VStack(alignment: .leading, spacing: 4) {
                Text("OPL Link")
                    .font(.headline)
                Text("桌面 OPL App 的安全对话入口")
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            Spacer(minLength: 8)
            LinkStatusPill(
                title: model.connectionDescription,
                systemImage: model.pairingState.linkSymbol,
                tone: model.pairingState.linkTone
            )
        }
        .padding(.vertical, 2)
    }
}

private struct SettingsValueRow: View {
    let title: String
    let value: String
    let systemImage: String

    var body: some View {
        HStack(spacing: 12) {
            LinkIconTile(systemImage: systemImage, tone: .neutral, size: 32)
            Text(title)
            Spacer(minLength: 12)
            Text(value)
                .foregroundStyle(.secondary)
                .multilineTextAlignment(.trailing)
        }
    }
}

private struct SettingsDetailRow: View {
    let title: String
    let detail: String
    let systemImage: String
    let tone: LinkTone

    var body: some View {
        HStack(alignment: .top, spacing: 12) {
            LinkIconTile(systemImage: systemImage, tone: tone, size: 32)
            VStack(alignment: .leading, spacing: 4) {
                Text(title)
                    .font(.body.weight(.medium))
                Text(detail)
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .padding(.vertical, 2)
    }
}

#Preview("设置") {
    let environment = AppEnvironment.live(arguments: ["-opl-link-demo"])
    return SettingsView(model: environment.makeModel())
}
