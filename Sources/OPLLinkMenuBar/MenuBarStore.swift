#if os(macOS)
import AppKit
import Combine
import Foundation
import OPLFleetBridgeKit

@MainActor
public final class MenuBarStore: ObservableObject {
    @Published public var status: HostStatusSnapshot?
    @Published public var visualMode: MenuBarVisualMode = .linkConnecting
    @Published public var runningCount: Int = 0
    @Published public var isStartingHost = false
    @Published public var isMutating = false
    @Published public var errorMessage: String?
    @Published public var pairing: HostPairingPayload?
    @Published public var pairingSecondsRemaining = 0
    @Published public var copiedPairingURL = false
    @Published public var showRecentThreads = false
    @Published public var showSignInForm = false
    @Published public var emailInput = ""
    @Published public var passwordInput = ""
    @Published public var totpCodeInput = ""
    @Published public var pending2FAToken: String?
    @Published public var isIconHidden: Bool
    @Published public var isOplAppInstalled = false
    @Published public private(set) var bridgeYieldedToLeader = false

    private static let hiddenKey = "oplLinkMenuBarIconHidden"
    private let client: ControlSocketClient
    private let autoStart: Bool
    private let fleetBridgeBus: FleetBridgeBus
    private var forceVisibleForPairing = false
    private var pollTask: Task<Void, Never>?
    private var countdownTask: Task<Void, Never>?

    public init(
        client: ControlSocketClient = ControlSocketClient(),
        autoStart: Bool = true,
        fleetBridgeBus: FleetBridgeBus = FleetBridgeBus()
    ) {
        self.client = client
        self.autoStart = autoStart
        self.fleetBridgeBus = fleetBridgeBus
        self.isIconHidden = UserDefaults.standard.bool(forKey: Self.hiddenKey)
    }

    public var shouldInsertMenuBarItem: Bool {
        if isIconHidden { return false }
        if forceVisibleForPairing { return true }
        return !bridgeYieldedToLeader
    }

    public func start() {
        guard pollTask == nil else { return }
        isOplAppInstalled = HostProcessSupervisor.findInstalledOplApp() != nil
        pollTask = Task { [weak self] in
            guard let self else { return }
            if self.autoStart {
                await self.bootDaemon(checkForUpdate: true)
            }
            while !Task.isCancelled {
                await self.refreshOnce(sendHeartbeat: true)
                try? await Task.sleep(nanoseconds: 2_500_000_000)
            }
        }
    }

    public func stop() {
        pollTask?.cancel()
        pollTask = nil
        countdownTask?.cancel()
        countdownTask = nil
        if autoStart {
            fleetBridgeBus.removeSlot(.link)
        }
    }

    public func showMenuBarIcon() {
        isIconHidden = false
        UserDefaults.standard.set(false, forKey: Self.hiddenKey)
        if bridgeYieldedToLeader {
            forceVisibleForPairing = true
        }
        Task { await sendHeartbeatOnly() }
    }

    public func hideMenuBarIcon() {
        isIconHidden = true
        forceVisibleForPairing = false
        UserDefaults.standard.set(true, forKey: Self.hiddenKey)
        Task { await sendHeartbeatOnly() }
    }

    public func bootDaemon(checkForUpdate: Bool = false) async {
        guard !isStartingHost else { return }
        isStartingHost = true
        updateVisualMode()
        defer {
            isStartingHost = false
            updateVisualMode()
        }
        do {
            let snapshot = try await HostProcessSupervisor.ensureDaemonRunning(client: client)
            if checkForUpdate {
                try await HostProcessSupervisor.restartAfterUpdateIfNeeded(snapshot: snapshot, client: client)
            }
            errorMessage = nil
            await refreshOnce(sendHeartbeat: true)
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    public func refreshOnce(sendHeartbeat: Bool = false) async {
        isOplAppInstalled = HostProcessSupervisor.findInstalledOplApp() != nil
        if autoStart {
            drainFleetBridgeActions()
        }
        do {
            if sendHeartbeat {
                let cooperation = status?.config.singleIconCooperation ?? true
                try? await client.sendMenuBarHeartbeat(singleIconCooperation: cooperation, hidden: isIconHidden)
            }
            let snapshot = try await client.status(timeout: 2.5)
            status = snapshot
            errorMessage = nil
            runningCount = snapshot.oplApp?.connected == true ? snapshot.oplApp?.runningCount ?? 0 : 0
            if !snapshot.remoteEnabled {
                clearPairing()
            }
        } catch {
            if !isStartingHost {
                status = nil
                runningCount = 0
            }
        }
        updateVisualMode()
        if autoStart {
            syncFleetBridgeSlotAndElection()
        }
    }

    private func drainFleetBridgeActions() {
        for cmd in fleetBridgeBus.drainActions(for: .link) {
            switch cmd.action {
            case "open_opl_app":
                openOplApp()
            case "toggle_opl_app_window":
                let visible = status?.oplApp?.windowVisible == true
                triggerOplAppAction(visible ? "hideWindow" : "showWindow")
            case "new_opl_task":
                if status?.oplApp?.connected == true {
                    triggerOplAppAction("newTask")
                } else {
                    openOplApp()
                }
            case "set_remote_enabled":
                let enabled = cmd.arguments["enabled"] == "true"
                toggleRemote(enabled)
            case "open_link_pairing":
                forceVisibleForPairing = true
                isIconHidden = false
                UserDefaults.standard.set(false, forKey: Self.hiddenKey)
                createPairing()
            default:
                break
            }
        }
    }

    private func syncFleetBridgeSlotAndElection() {
        let devices = status?.devices ?? []
        let connectedCount = devices.filter(\.isConnected).count
        let rows = MenuBarStatusLogic.displayHarnesses(from: status?.harnesses ?? [])
        let onlineHarnesses = rows.filter { $0.isEnabled && $0.online }.count

        let linkPayload = FleetLinkSlotPayload(
            remoteEnabled: status?.remoteEnabled ?? false,
            relayStatus: status?.relay.status ?? "stopped",
            connectedDevices: connectedCount,
            pairedDevices: status?.pairedDevices ?? devices.count,
            oplAppConnected: status?.oplApp?.connected ?? false,
            oplAppWindowVisible: status?.oplApp?.windowVisible ?? false,
            oplAppRunningCount: runningCount,
            onlineHarnesses: onlineHarnesses
        )

        try? fleetBridgeBus.publishSlot(
            FleetBridgeSlotEnvelope(
                slotId: .link,
                appName: "OPL Link",
                link: linkPayload
            )
        )

        let globalCoop = UserDefaults.standard.object(forKey: FleetBridgeElection.cooperationDefaultsKey) as? Bool ?? true
        let cooperation = globalCoop && singleIconCooperation
        let activeSlots = fleetBridgeBus.readActiveSlots()
        let evaluated = FleetBridgeElection.evaluate(
            selfSlot: .link,
            cooperationEnabled: cooperation,
            slots: activeSlots
        )
        bridgeYieldedToLeader = !evaluated.shouldShowStatusItem
    }

    private func sendHeartbeatOnly() async {
        let cooperation = status?.config.singleIconCooperation ?? true
        try? await client.sendMenuBarHeartbeat(singleIconCooperation: cooperation, hidden: isIconHidden)
    }

    private func updateVisualMode() {
        visualMode = MenuBarStatusLogic.deriveVisualMode(
            status: status,
            isStarting: isStartingHost,
            lastError: errorMessage
        )
    }

    public var singleIconCooperation: Bool {
        status?.config.singleIconCooperation ?? true
    }

    public var computerName: String {
        let hostName = status?.hostName?.trimmingCharacters(in: .whitespacesAndNewlines)
        if let hostName, !hostName.isEmpty {
            return hostName
        }
        return Host.current().localizedName ?? "此电脑"
    }

    public var toolTipText: String {
        MenuBarStatusLogic.menuBarToolTip(mode: visualMode, runningCount: runningCount)
    }

    public func toggleRemote(_ enabled: Bool) {
        mutate {
            if enabled {
                if self.status == nil {
                    try await HostProcessSupervisor.ensureDaemonRunning(client: self.client)
                }
                try await self.client.enableRemote()
            } else {
                self.clearPairing()
                try await self.client.disableRemote()
            }
        }
    }

    public func reconnectRemote() {
        mutate {
            if self.status == nil {
                try await HostProcessSupervisor.ensureDaemonRunning(client: self.client)
            }
            try await self.client.reconnectRemote()
        }
    }

    public func toggleHarness(_ id: String, enabled: Bool) {
        toggleHarnesses([id], enabled: enabled)
    }

    public func toggleHarnesses(_ ids: [String], enabled: Bool) {
        mutate {
            let current = self.status?.config.enabledHarnesses ?? ["codex", "antigravity-cli", "antigravity-desktop", "dsh"]
            var next: [String]
            if enabled {
                next = current
                for id in ids where !next.contains(id) {
                    next.append(id)
                }
            } else {
                let removeSet = Set(ids)
                next = current.filter { !removeSet.contains($0) }
            }
            try await self.client.setHarnesses(next)
        }
    }

    public func toggleSingleIconCooperation(_ enabled: Bool) {
        UserDefaults.standard.set(enabled, forKey: FleetBridgeElection.cooperationDefaultsKey)
        if enabled {
            forceVisibleForPairing = false
        }
        mutate {
            try await self.client.setPreferences(singleIconCooperation: enabled)
            try? await self.client.sendMenuBarHeartbeat(singleIconCooperation: enabled, hidden: self.isIconHidden)
        }
    }

    public func toggleLaunchAtLogin(_ enabled: Bool) {
        mutate {
            try await self.client.serviceAction(enabled ? "install" : "uninstall")
        }
    }

    public func createPairing() {
        mutate {
            let payload = try await self.client.pair()
            self.pairing = payload
            self.copiedPairingURL = false
            self.startPairingCountdown(expiresAt: payload.expiresAt)
        }
    }

    public func clearPairing() {
        pairing = nil
        pairingSecondsRemaining = 0
        copiedPairingURL = false
        forceVisibleForPairing = false
        countdownTask?.cancel()
        countdownTask = nil
    }

    public func copyPairingURL() {
        guard let url = pairing?.pairingURL else { return }
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(url, forType: .string)
        copiedPairingURL = true
    }

    public func revokeDevice(_ id: String) {
        mutate {
            try await self.client.revokeDevice(id: id)
        }
    }

    public func reuseOplAccount() {
        mutate {
            try await self.client.reuseOplAccount()
            self.resetSignInForm()
        }
    }

    public func submitSignIn() {
        let email = emailInput.trimmingCharacters(in: .whitespacesAndNewlines)
        let password = passwordInput
        let code = totpCodeInput.trimmingCharacters(in: .whitespacesAndNewlines)
        if let pendingToken = pending2FAToken {
            guard !code.isEmpty else {
                errorMessage = "请输入双重验证码。"
                return
            }
            mutate {
                _ = try await self.client.verifyGateway2FA(tempToken: pendingToken, code: code)
                self.resetSignInForm()
            }
            return
        }
        guard !email.isEmpty, !password.isEmpty else {
            errorMessage = "请输入 OPL 账号邮箱与密码。"
            return
        }
        mutate {
            let result = try await self.client.loginGateway(email: email, password: password)
            if result.status == "verification_required", let tempToken = result.tempToken {
                self.pending2FAToken = tempToken
                self.passwordInput = ""
                self.totpCodeInput = ""
                self.errorMessage = nil
            } else {
                self.resetSignInForm()
            }
        }
    }

    public func signOutAccount() {
        mutate {
            self.clearPairing()
            try await self.client.signOutAccount()
        }
    }

    public func resetSignInForm() {
        showSignInForm = false
        emailInput = ""
        passwordInput = ""
        totpCodeInput = ""
        pending2FAToken = nil
    }

    public func triggerOplAppAction(_ action: String, threadId: String? = nil) {
        mutate {
            try await self.client.sendOplAppAction(action, threadId: threadId)
        }
    }

    public func openOplApp() {
        HostProcessSupervisor.openOplApp()
    }

    public func openGatewayPortal() {
        HostProcessSupervisor.openGatewayWebPortal()
    }

    public func openHostLogs() {
        HostProcessSupervisor.openHostLog(dataDirectory: client.dataDirectoryURL)
    }

    public func restartDaemon() {
        mutate {
            if self.status?.service.installed == true {
                try await self.client.serviceAction("restart")
            } else {
                try? await self.client.shutdownHost()
                try? await Task.sleep(nanoseconds: 500_000_000)
                try await HostProcessSupervisor.ensureDaemonRunning(client: self.client)
            }
        }
    }

    public func quitEverything() {
        Task {
            isMutating = true
            if status?.service.installed == true {
                try? await client.serviceAction("stop")
            }
            try? await client.shutdownHost()
            stop()
            NSApplication.shared.terminate(nil)
        }
    }

    private func mutate(_ work: @escaping () async throws -> Void) {
        guard !isMutating else { return }
        isMutating = true
        errorMessage = nil
        Task {
            defer { self.isMutating = false }
            do {
                try await work()
                await self.refreshOnce(sendHeartbeat: true)
            } catch {
                self.errorMessage = error.localizedDescription
                await self.refreshOnce(sendHeartbeat: false)
            }
        }
    }

    private func startPairingCountdown(expiresAt: String) {
        countdownTask?.cancel()
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let targetDate = formatter.date(from: expiresAt)
            ?? ISO8601DateFormatter().date(from: expiresAt)
            ?? Date().addingTimeInterval(120)

        let update = { [weak self] in
            guard let self else { return }
            let remaining = max(0, Int(ceil(targetDate.timeIntervalSinceNow)))
            self.pairingSecondsRemaining = remaining
            if remaining == 0 {
                self.clearPairing()
            }
        }
        update()
        countdownTask = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(nanoseconds: 1_000_000_000)
                await MainActor.run { update() }
                if self?.pairing == nil { break }
            }
        }
    }
}
#endif
