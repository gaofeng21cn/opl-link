#if os(macOS)
import SwiftUI

struct MenuBarPanelView: View {
    @ObservedObject var store: MenuBarStore
    @ObservedObject var updater: AppUpdater

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            headerSection

            if let error = store.errorMessage, !error.isEmpty {
                errorBanner(error)
            }

            if let oplApp = store.status?.oplApp, oplApp.connected {
                oplAppSection(oplApp)
            }

            accountSection
            harnessesSection
            pairingAndDevicesSection
            footerSection
        }
        .padding(14)
        .frame(width: 368, alignment: .topLeading)
        .fixedSize(horizontal: false, vertical: true)
        .background(MacLinkTheme.canvas)
    }

    private var headerSection: some View {
        HStack(alignment: .center, spacing: 10) {
            Image(nsImage: MenuBarIconRenderer.render(mode: store.visualMode))
                .resizable()
                .frame(width: 20, height: 20)
                .padding(7)
                .background(MacLinkTheme.surface, in: RoundedRectangle(cornerRadius: 9, style: .continuous))
                .overlay(
                    RoundedRectangle(cornerRadius: 9, style: .continuous)
                        .strokeBorder(MacLinkTheme.border, lineWidth: 0.75)
                )

            VStack(alignment: .leading, spacing: 2) {
                Text(store.computerName)
                    .font(.headline)
                    .lineLimit(1)
                Text(MenuBarStatusLogic.statusSummary(status: store.status, isStarting: store.isStartingHost))
                    .font(.caption)
                    .foregroundStyle(store.visualMode == .linkAttention ? MacLinkTheme.attention : MacLinkTheme.muted)
                    .fixedSize(horizontal: false, vertical: true)
            }

            Spacer(minLength: 8)

            Toggle(isOn: Binding(
                get: { store.status?.remoteEnabled ?? false },
                set: { store.toggleRemote($0) }
            )) {
                EmptyView()
            }
            .toggleStyle(.switch)
            .labelsHidden()
            .disabled(store.isMutating || store.isStartingHost)
            .help("开启或暂停手机远程访问")
        }
    }

    private func errorBanner(_ message: String) -> some View {
        HStack(alignment: .top, spacing: 8) {
            Image(systemName: "exclamationmark.triangle.fill")
                .foregroundStyle(MacLinkTheme.attention)
                .font(.caption)
                .padding(.top, 2)
            Text(message)
                .font(.caption)
                .foregroundStyle(.primary)
                .fixedSize(horizontal: false, vertical: true)
            Spacer()
            Button {
                store.errorMessage = nil
            } label: {
                Image(systemName: "xmark")
                    .font(.caption2)
            }
            .buttonStyle(.plain)
            .foregroundStyle(MacLinkTheme.muted)
        }
        .padding(10)
        .background(MacLinkTheme.attentionSurface, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
    }

    private func oplAppSection(_ oplApp: HostOplAppSummary) -> some View {
        MenuBarCard {
            HStack(spacing: 8) {
                Image(systemName: "macwindow")
                    .foregroundStyle(MacLinkTheme.accent)
                VStack(alignment: .leading, spacing: 1) {
                    Text("One Person Lab 正在运行")
                        .font(.subheadline.weight(.semibold))
                    Text(oplApp.runningCount > 0 ? "运行中任务：\(oplApp.runningCount)" : (oplApp.windowVisible ? "主窗口已显示" : "主窗口已隐藏到菜单栏"))
                        .font(.caption)
                        .foregroundStyle(MacLinkTheme.muted)
                }
                Spacer()
                Menu {
                    Button("打开运行状态") { store.triggerOplAppAction("openRuntime") }
                    Button("打开 OPL Link 设置") { store.triggerOplAppAction("openLinkSettings") }
                    Button("检查更新") { store.triggerOplAppAction("checkForUpdates") }
                    Divider()
                    Button("重新启动 One Person Lab") { store.triggerOplAppAction("restart") }
                    Button("退出 One Person Lab（保留手机远程）") { store.triggerOplAppAction("quit") }
                } label: {
                    Image(systemName: "ellipsis.circle")
                        .font(.body)
                        .foregroundStyle(MacLinkTheme.muted)
                }
                .menuStyle(.borderlessButton)
                .fixedSize()
            }

            HStack(spacing: 6) {
                Button {
                    store.triggerOplAppAction(oplApp.windowVisible ? "hideWindow" : "showWindow")
                } label: {
                    Label(oplApp.windowVisible ? "隐藏窗口" : "显示窗口", systemImage: oplApp.windowVisible ? "eye.slash" : "macwindow")
                        .frame(maxWidth: .infinity)
                }
                .buttonStyle(.bordered)
                .controlSize(.small)

                Button {
                    store.triggerOplAppAction("newTask")
                } label: {
                    Label("新建任务", systemImage: "plus")
                        .frame(maxWidth: .infinity)
                }
                .buttonStyle(.borderedProminent)
                .tint(MacLinkTheme.accent)
                .controlSize(.small)

                Button {
                    store.triggerOplAppAction("openRuntime")
                } label: {
                    Label("状态", systemImage: "waveform.path.ecg")
                        .frame(maxWidth: .infinity)
                }
                .buttonStyle(.bordered)
                .controlSize(.small)
            }
            .disabled(store.isMutating)

            if !oplApp.recentThreads.isEmpty {
                DisclosureGroup(
                    isExpanded: $store.showRecentThreads,
                    content: {
                        VStack(alignment: .leading, spacing: 4) {
                            ForEach(oplApp.recentThreads.prefix(4)) { thread in
                                Button {
                                    store.triggerOplAppAction("openThread", threadId: thread.id)
                                } label: {
                                    HStack(spacing: 6) {
                                        Image(systemName: thread.status == "running" ? "circle.dotted" : "bubble.left")
                                            .font(.caption2)
                                            .foregroundStyle(MacLinkTheme.accent)
                                        Text(thread.displayTitle)
                                            .font(.caption)
                                            .lineLimit(1)
                                        Spacer()
                                        Image(systemName: "arrow.up.forward")
                                            .font(.caption2)
                                            .foregroundStyle(MacLinkTheme.muted)
                                    }
                                    .padding(.vertical, 3)
                                    .contentShape(Rectangle())
                                }
                                .buttonStyle(.plain)
                            }
                        }
                        .padding(.top, 4)
                    },
                    label: {
                        Text("最近任务（\(oplApp.recentThreads.count)）")
                            .font(.caption.weight(.medium))
                            .foregroundStyle(MacLinkTheme.muted)
                    }
                )
            }
        }
    }

    @ViewBuilder
    private var accountSection: some View {
        let account = store.status?.account
        let relayStatus = store.status?.relay.status ?? "stopped"
        let needsAuth = relayStatus == "account_required" || (account?.signedIn == false && (store.status?.pairedDevices ?? 0) == 0)

        MenuBarCard(highlight: relayStatus == "account_required" && (store.status?.remoteEnabled ?? false)) {
            if account?.signedIn == true && !store.showSignInForm {
                HStack(spacing: 8) {
                    Image(systemName: "person.crop.circle")
                        .foregroundStyle(MacLinkTheme.accent)
                    VStack(alignment: .leading, spacing: 1) {
                        Text(account?.email ?? "OPL 账号已授权")
                            .font(.subheadline.weight(.medium))
                            .lineLimit(1)
                        Text(relayStatusText(relayStatus, reasonCode: store.status?.relay.reasonCode))
                            .font(.caption)
                            .foregroundStyle(MacLinkTheme.muted)
                    }
                    Spacer()
                    if relayStatus != "ready" {
                        Button {
                            store.reconnectRemote()
                        } label: {
                            Image(systemName: "arrow.clockwise")
                        }
                        .buttonStyle(.bordered)
                        .controlSize(.small)
                        .disabled(store.isMutating)
                        .help("立即重连中继服务")
                    }
                    Menu {
                        Button("在浏览器打开 OPL 账号中心") { store.openGatewayPortal() }
                        Button("更换账号（退出当前授权）", role: .destructive) { store.signOutAccount() }
                    } label: {
                        Image(systemName: "ellipsis")
                            .foregroundStyle(MacLinkTheme.muted)
                    }
                    .menuStyle(.borderlessButton)
                    .fixedSize()
                }
            } else {
                VStack(alignment: .leading, spacing: 8) {
                    HStack {
                        Label("OPL 账号发现（推荐）", systemImage: "person.crop.circle.badge.checkmark")
                            .font(.subheadline.weight(.semibold))
                        Spacer()
                        if store.status == nil && !store.isStartingHost {
                            Button("启动后台") {
                                Task { await store.bootDaemon() }
                            }
                            .buttonStyle(.borderedProminent)
                            .tint(MacLinkTheme.accent)
                            .controlSize(.small)
                        }
                    }

                    if needsAuth {
                        Text("绑定同一个 OPL 账号后，手机打开 OPL Link 就能自动找到这台电脑。")
                            .font(.caption)
                            .foregroundStyle(MacLinkTheme.muted)
                            .fixedSize(horizontal: false, vertical: true)
                    }

                    if !store.showSignInForm {
                        HStack(spacing: 6) {
                            if account?.oplCliAvailable == true {
                                Button("复用本机 OPL 账号") {
                                    store.reuseOplAccount()
                                }
                                .buttonStyle(.borderedProminent)
                                .tint(MacLinkTheme.accent)
                                .controlSize(.small)
                                .disabled(store.isMutating)
                            }
                            Button("账号密码登录") {
                                store.showSignInForm = true
                            }
                            .buttonStyle(.bordered)
                            .controlSize(.small)
                            .disabled(store.isMutating || store.status == nil)

                            Button("注册/管理") {
                                store.openGatewayPortal()
                            }
                            .buttonStyle(.borderless)
                            .controlSize(.small)
                        }
                    } else {
                        AccountSignInCard(store: store)
                    }
                }
            }
        }
    }

    private var harnessesSection: some View {
        let rows = MenuBarStatusLogic.displayHarnesses(from: store.status?.harnesses ?? [])
        return MenuBarCard {
            HStack {
                Text("可远程访问的工具")
                    .font(.subheadline.weight(.semibold))
                Spacer()
                if !rows.isEmpty {
                    let total = rows.filter { $0.isEnabled && $0.online }.count
                    Text("\(total) 个在线")
                        .font(.caption)
                        .foregroundStyle(MacLinkTheme.muted)
                }
            }

            if !rows.isEmpty {
                VStack(spacing: 8) {
                    ForEach(rows) { item in
                        HStack(spacing: 8) {
                            VStack(alignment: .leading, spacing: 1) {
                                HStack(spacing: 6) {
                                    Text(item.name)
                                        .font(.subheadline)
                                    if item.isReadOnly {
                                        Text("只读")
                                            .font(.caption2.weight(.medium))
                                            .foregroundStyle(MacLinkTheme.muted)
                                            .padding(.horizontal, 5)
                                            .padding(.vertical, 1)
                                            .background(MacLinkTheme.inset, in: Capsule())
                                    }
                                }
                                Text(item.statusLabel)
                                    .font(.caption2)
                                    .foregroundStyle(item.online ? MacLinkTheme.accent : MacLinkTheme.muted)
                                    .lineLimit(1)
                            }
                            Spacer()
                            Toggle(isOn: Binding(
                                get: { item.isEnabled },
                                set: { store.toggleHarnesses(item.harnessIDs, enabled: $0) }
                            )) {
                                EmptyView()
                            }
                            .toggleStyle(.switch)
                            .controlSize(.mini)
                            .labelsHidden()
                            .disabled(store.isMutating)
                        }
                    }
                }
            } else {
                Text("正在检测本机 Codex、Antigravity 与 DSH 环境…")
                    .font(.caption)
                    .foregroundStyle(MacLinkTheme.muted)
            }
        }
    }

    private var pairingAndDevicesSection: some View {
        let devices = store.status?.devices ?? []
        let onlineCount = devices.filter(\.isConnected).count
        let subtitle: String = if devices.isEmpty {
            "当前无已连接设备 · 同账号登录自动发现，免登录时可扫码"
        } else if onlineCount == devices.count {
            "当前在线 \(onlineCount) 台设备 · 同账号自动发现，免登录时可扫码"
        } else if onlineCount > 0 {
            "当前在线 \(onlineCount) 台（共 \(devices.count) 台已授权）· 同账号自动发现，免登录时可扫码"
        } else {
            "当前无在线设备（\(devices.count) 台已授权）· 同账号自动发现，免登录时可扫码"
        }
        return MenuBarCard {
            HStack {
                VStack(alignment: .leading, spacing: 2) {
                    Text("设备与临时配对")
                        .font(.subheadline.weight(.semibold))
                    Text(subtitle)
                        .font(.caption)
                        .foregroundStyle(MacLinkTheme.muted)
                        .fixedSize(horizontal: false, vertical: true)
                }
                Spacer()
                Button {
                    if store.pairing != nil {
                        store.clearPairing()
                    } else {
                        store.createPairing()
                    }
                } label: {
                    Label(store.pairing == nil ? "配对二维码" : "关闭码", systemImage: "qrcode")
                }
                .buttonStyle(.borderedProminent)
                .tint(MacLinkTheme.accent)
                .controlSize(.small)
                .disabled(store.isMutating || store.status?.remoteEnabled != true || store.status?.relay.status != "ready")
            }

            if let pairing = store.pairing {
                QRCodeCardView(
                    pairing: pairing,
                    secondsRemaining: store.pairingSecondsRemaining,
                    copied: store.copiedPairingURL,
                    onCopy: { store.copyPairingURL() },
                    onRefresh: { store.createPairing() },
                    onClose: { store.clearPairing() }
                )
            }

            if !devices.isEmpty {
                Divider()
                if devices.count > 5 {
                    ScrollView {
                        deviceRows(devices)
                    }
                    .frame(height: 220)
                } else {
                    deviceRows(devices)
                }
            }
        }
    }

    private func deviceRows(_ devices: [HostPairedDevice]) -> some View {
        let sorted = devices.sorted { a, b in
            if a.isConnected != b.isConnected { return a.isConnected }
            return a.lastSeenAt > b.lastSeenAt
        }
        return VStack(spacing: 6) {
            ForEach(sorted) { device in
                let isWeb = device.name.localizedCaseInsensitiveContains("web")
                HStack(spacing: 8) {
                    Image(systemName: isWeb ? "globe" : "iphone")
                        .foregroundStyle(device.isConnected ? MacLinkTheme.accent : MacLinkTheme.muted)
                    VStack(alignment: .leading, spacing: 1) {
                        Text(device.name)
                            .font(.caption.weight(.medium))
                            .lineLimit(1)
                        Text(device.isConnected ? "在线" : "上次连接：" + Self.relativeDate(device.lastSeenAt))
                            .font(.caption2)
                            .foregroundStyle(device.isConnected ? MacLinkTheme.accent : MacLinkTheme.muted)
                    }
                    Spacer()
                    Button(device.isConnected ? "断开" : "移除") {
                        store.revokeDevice(device.id)
                    }
                    .buttonStyle(.bordered)
                    .controlSize(.mini)
                    .disabled(store.isMutating)
                }
            }
        }
    }

    private var footerSection: some View {
        HStack(spacing: 8) {
            Toggle("登录时自动启动", isOn: Binding(
                get: { store.status?.service.installed ?? false },
                set: { store.toggleLaunchAtLogin($0) }
            ))
            .toggleStyle(.checkbox)
            .font(.caption)
            .disabled(store.isMutating)

            if let label = updater.availableUpdateDisplayLabel {
                Button("有新版本 \(label)") {
                    updater.checkForUpdates()
                }
                .buttonStyle(.borderless)
                .font(.caption.weight(.semibold))
                .foregroundStyle(MacLinkTheme.accent)
            }

            Spacer()

            if store.isOplAppInstalled && store.status?.oplApp?.connected != true {
                Button("打开 OPL App") {
                    store.openOplApp()
                }
                .buttonStyle(.bordered)
                .controlSize(.small)
            }

            Menu {
                if store.status?.oplApp?.connected == true {
                    Button("打开 OPL App 远程设置") {
                        store.triggerOplAppAction("openLinkSettings")
                    }
                    Toggle("与 OPL App 共用状态栏图标", isOn: Binding(
                        get: { store.singleIconCooperation },
                        set: { store.toggleSingleIconCooperation($0) }
                    ))
                    Divider()
                } else {
                    Toggle("运行 OPL App 时合并为单图标", isOn: Binding(
                        get: { store.singleIconCooperation },
                        set: { store.toggleSingleIconCooperation($0) }
                    ))
                }
                Button("隐藏状态栏图标（后台继续运行）") {
                    store.hideMenuBarIcon()
                }
                if updater.isConfigured {
                    Button("检查更新…") {
                        updater.checkForUpdates()
                    }
                    .disabled(!updater.canCheckForUpdates)
                }
                Button("查看诊断日志") {
                    store.openHostLogs()
                }
                Button("重启远程后台") {
                    store.restartDaemon()
                }
                Divider()
                Button("退出 OPL Link", role: .destructive) {
                    store.quitEverything()
                }
            } label: {
                Image(systemName: "gearshape")
                    .font(.body)
            }
            .menuStyle(.borderlessButton)
            .fixedSize()
        }
        .padding(.top, 2)
    }

    private func relayStatusText(_ status: String, reasonCode: String?) -> String {
        if reasonCode == "CONNECTION_REPLACED" { return "连接被新进程替换，可重连" }
        switch status {
        case "ready": return "中继连接就绪（直连优先 · E2EE）"
        case "connecting": return "正在连接中继服务…"
        case "reconnecting": return "正在自动恢复连接…"
        case "disabled": return "手机访问已暂停"
        case "account_required": return "需要授权或登录"
        default: return "连接异常"
        }
    }

    private static func relativeDate(_ iso: String) -> String {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        guard let date = formatter.date(from: iso) ?? ISO8601DateFormatter().date(from: iso) else {
            return iso
        }
        let rel = RelativeDateTimeFormatter()
        rel.locale = Locale(identifier: "zh_CN")
        rel.unitsStyle = .short
        return rel.localizedString(for: date, relativeTo: Date())
    }
}
#endif
