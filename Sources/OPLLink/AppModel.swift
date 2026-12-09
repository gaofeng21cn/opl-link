import SwiftUI
import Observation
import LinkCore
import Network
#if canImport(AuthenticationServices)
import AuthenticationServices
#endif

@MainActor @Observable
final class AppModel {
    private let vault = DeviceVault()
    private let storage = LinkPreferences()
    private let threadCache = ThreadCache()
    @ObservationIgnored private lazy var gateway = GatewayAccountClient(store: vault)
    private let pathMonitor = NWPathMonitor()
    private var networkPath: String?
    private var networkAvailable = true
    private var networkRecovery: Task<Void, Never>?
    private var gatewayEpoch = UUID()
    private var lastGatewayRefresh: ContinuousClock.Instant?
    private var started = false
    private var suspended = false
    #if DEBUG
    private var usesComputerFixture = false
    #endif
    private var connections: [Connection] = []
    private(set) var pairedSession: HostSession?
    private var sessions: [String: HostSession] = [:]
    private var connectionTasks: [String: Task<Void, Never>] = [:]
    private var retiringSessions: [String: Task<Void, Never>] = [:]
    private var hostFailures: [String: LinkError] = [:]
    func connectionError(for host: GatewayHost) -> String? {
        hostFailures[host.id]?.localizedDescription ?? sessions[host.id]?.error
    }

    var error: String?
    var pairing = false
    var pushBinding = false
    var connectionSheet = false
    var pairingInput = ""
    var pairingCandidate: PairingLink?
    var pushBindCandidate: PushBindLink?
    var pushBindSuccessMessage: String?
    private var lastAPNsToken: String?
    var search = ""
    private(set) var showArchived = false
    private(set) var computerFilter: String?
    var harnessFilter: String?
    var runningOnlyFilter = false
    private(set) var focusedHostID: String?

    struct AgentFilterOption: Identifiable, Equatable {
        let id: String
        let name: String
        let totalCount: Int
        let runningCount: Int
        let online: Bool
    }
    var agentFilterOptions: [AgentFilterOption] {
        var onlineIDs: Set<String> = []
        var fallbackNames: [String: String] = [:]
        var totalCounts: [String: Int] = [:]
        var runningCounts: [String: Int] = [:]
        for session in visibleSessions {
            let pendingIDs = session.pendingThreadIDs
            for harness in session.harnesses {
                let key = harness.filterID
                if fallbackNames[key] == nil { fallbackNames[key] = harness.displayName }
                if harness.online { onlineIDs.insert(key) }
            }
            for conv in session.projection.conversations where conv.archived == showArchived {
                let key = conv.harnessFilterID
                if fallbackNames[key] == nil { fallbackNames[key] = conv.harnessDisplayName }
                totalCounts[key, default: 0] += 1
                if conv.state == .running || conv.state == .waiting || pendingIDs.contains(conv.id) {
                    runningCounts[key, default: 0] += 1
                }
            }
        }
        let candidateIDs = onlineIDs.union(totalCounts.keys)
        return candidateIDs.compactMap { key -> AgentFilterOption? in
            let total = totalCounts[key, default: 0]
            let isOnline = onlineIDs.contains(key)
            guard isOnline || total > 0 else { return nil }
            let name = HarnessInfo.canonicalDisplayName(id: key, fallback: fallbackNames[key])
            return AgentFilterOption(
                id: key,
                name: name,
                totalCount: total,
                runningCount: runningCounts[key, default: 0],
                online: isOnline
            )
        }.sorted { a, b in
            let ar = HarnessInfo.filterSortRank(a.id), br = HarnessInfo.filterSortRank(b.id)
            if ar != br { return ar < br }
            return a.name.localizedStandardCompare(b.name) == .orderedAscending
        }
    }
    var totalVisibleConversationCount: Int {
        visibleSessions.reduce(0) { sum, session in
            sum + session.projection.conversations.filter { $0.archived == showArchived }.count
        }
    }
    var activeRunningConversationCount: Int {
        visibleSessions.reduce(0) { sum, session in
            let pendingIDs = session.pendingThreadIDs
            return sum + session.projection.conversations.filter { conv in
                guard conv.archived == showArchived else { return false }
                if let harnessFilter, conv.harnessFilterID != harnessFilter { return false }
                return conv.state == .running || conv.state == .waiting || pendingIDs.contains(conv.id)
            }.count
        }
    }
    struct OverviewConversationItem: Identifiable {
        let session: HostSession
        let conversation: Conversation
        let unreadCompleted: Bool
        var id: String { "\(session.viewID.uuidString):\(conversation.compositeKey)" }
    }
    var runningOverviewItems: [OverviewConversationItem] {
        visibleSessions.flatMap { session -> [OverviewConversationItem] in
            let pendingIDs = session.pendingThreadIDs
            return session.projection.conversations.compactMap { conv in
                guard !conv.archived else { return nil }
                if let harnessFilter, conv.harnessFilterID != harnessFilter { return nil }
                let active = conv.state == .running || conv.state == .waiting || pendingIDs.contains(conv.id)
                guard active else { return nil }
                return OverviewConversationItem(session: session, conversation: conv, unreadCompleted: false)
            }
        }.sorted { a, b in
            let pinA = a.session.orderState.activePinSequence(for: a.conversation)
            let pinB = b.session.orderState.activePinSequence(for: b.conversation)
            if a.session === b.session, let pinA, let pinB, pinA != pinB {
                return pinA < pinB
            }
            let ad = a.session.orderState.sortDate(for: a.conversation)
            let bd = b.session.orderState.sortDate(for: b.conversation)
            return ad == bd ? a.id < b.id : ad > bd
        }
    }
    var unreadCompletedOverviewItems: [OverviewConversationItem] {
        visibleSessions.flatMap { session -> [OverviewConversationItem] in
            session.projection.conversations.compactMap { conv in
                guard !conv.archived else { return nil }
                if let harnessFilter, conv.harnessFilterID != harnessFilter { return nil }
                guard session.isUnreadCompleted(conv) else { return nil }
                return OverviewConversationItem(session: session, conversation: conv, unreadCompleted: true)
            }
        }.sorted { a, b in
            let ad = a.session.orderState.sortDate(for: a.conversation)
            let bd = b.session.orderState.sortDate(for: b.conversation)
            return ad == bd ? a.id < b.id : ad > bd
        }
    }
    var recentOverviewItems: [OverviewConversationItem] {
        Array(
            visibleSessions.flatMap { session -> [OverviewConversationItem] in
                let pendingIDs = session.pendingThreadIDs
                return session.projection.conversations.compactMap { conv in
                    guard !conv.archived else { return nil }
                    if let harnessFilter, conv.harnessFilterID != harnessFilter { return nil }
                    let active = conv.state == .running || conv.state == .waiting || pendingIDs.contains(conv.id)
                    guard !active, !session.isUnreadCompleted(conv) else { return nil }
                    return OverviewConversationItem(session: session, conversation: conv, unreadCompleted: false)
                }
            }.sorted { a, b in
                let ad = a.session.orderState.sortDate(for: a.conversation)
                let bd = b.session.orderState.sortDate(for: b.conversation)
                return ad == bd ? a.id < b.id : ad > bd
            }.prefix(6)
        )
    }
    func sessionDisplayName(_ session: HostSession) -> String {
        session.connection?.remote.flatMap { peer in
            discoveredGatewayHosts.first(where: { $0.id == peer.hostDeviceID }).map(gatewayHostDisplayName)
        } ?? session.deviceName
    }
    func sessionPlatform(_ session: HostSession) -> HostPlatformInfo {
        if let peer = session.connection?.remote,
           let host = discoveredGatewayHosts.first(where: { $0.id == peer.hostDeviceID }) {
            return host.resolvedPlatform
        }
        return session.hostPlatformInfo
    }
    func preferredHarnessID(on session: HostSession) -> String? {
        let writable = session.writableHarnesses
        if let harnessFilter, let matched = writable.first(where: { $0.filterID == harnessFilter }) {
            return matched.id
        }
        if let current = writable.first(where: { $0.id == session.selectedHarnessID }) {
            return current.id
        }
        return writable.first?.id
    }
    struct LaunchTarget: Identifiable {
        let session: HostSession
        let harness: HarnessInfo
        let label: String
        var id: String { "\(session.viewID.uuidString):\(harness.id)" }
    }
    var launchTargets: [LaunchTarget] {
        let writable = visibleSessions.filter(\.online)
        let hostCount = writable.count
        return writable.flatMap { session in
            let list = session.writableHarnesses.isEmpty ? [HarnessInfo.legacyCodex] : session.writableHarnesses
            let hostName = sessionDisplayName(session)
            return list.map { harness in
                let label = hostCount > 1 ? "\(hostName) · \(harness.executionDisplayName)" : harness.executionDisplayName
                return LaunchTarget(session: session, harness: harness, label: label)
            }
        }
    }

    var focusedSession: HostSession? {
        if let focusedHostID { return sessions[focusedHostID] }
        return pairedSession
    }
    var isShowingConversationDetail: Bool {
        guard let session = focusedSession else { return false }
        return session.selection != nil || session.composingNewConversation
    }
    func showOverview() {
        focusedSession?.clearSelectionToOverview()
        if gatewayProfile != nil, computerFilter == nil {
            focusedHostID = nil
        }
    }
    var availablePairings: [Connection] {
        connections.filter { $0.gatewayAccountID == nil }
    }
    var activeSessions: [HostSession] { gatewayHosts.compactMap { sessions[$0.id] } + [pairedSession].compactMap { $0 } }
    var visibleSessions: [HostSession] {
        if let computerFilter { return [sessions[computerFilter]].compactMap { $0 } }
        if gatewayProfile == nil || pairedSession?.demo == true { return [pairedSession].compactMap { $0 } }
        return activeSessions
    }
    var hasComputers: Bool { !gatewayHosts.isEmpty || pairedSession != nil }
    var connectedCount: Int { activeSessions.filter(\.online).count }

    func session(for host: GatewayHost) -> HostSession? { sessions[host.id] }
    func connecting(to host: GatewayHost) -> Bool { connectionTasks[host.id] != nil || sessions[host.id]?.connecting == true }
    func computerStatus(_ host: GatewayHost) -> String {
        if isPaused(host) { return "此设备已撤销连接" }
        if !host.online { return "设备离线" }
        if let session = sessions[host.id], session.online { return session.connectionStatus }
        if connecting(to: host) { return "正在连接…" }
        if sessions[host.id]?.reconnecting == true { return "正在重新连接…" }
        if connectionError(for: host) != nil { return "连接失败" }
        return "尚未连接"
    }
    func isPaused(_ host: GatewayHost) -> Bool { storage.value.pausedComputers?.contains(host.peer.accountKey) == true }

    func gatewayHostDisplayName(_ host: GatewayHost) -> String {
        let name = host.displayName
        let matches = discoveredGatewayHosts.filter { $0.displayName.localizedStandardCompare(name) == .orderedSame }
        guard matches.count > 1 else { return name }
        let suffix = String(host.id.filter(\.isHexDigit).suffix(8)).uppercased()
        return "\(name) · \(suffix)"
    }

    func removeGatewayHostFromThisPhone(_ host: GatewayHost) {
        guard discoveredGatewayHosts.contains(where: { $0.id == host.id }),
              let accountID = gatewayProfile?.id else { return }
        var hidden = storage.value.hiddenGatewayHostKeys ?? []
        guard hidden.insert(gatewayHostPreferenceKey(accountID: accountID, hostID: host.id)).inserted else { return }
        storage.value.hiddenGatewayHostKeys = hidden
        storage.value.save()
        gatewayHosts.removeAll { $0.id == host.id }
        hiddenGatewayHosts = discoveredGatewayHosts.filter { isGatewayHostHidden($0) }
        connectionTasks.removeValue(forKey: host.id)?.cancel()
        hostFailures.removeValue(forKey: host.id)
        if let session = sessions.removeValue(forKey: host.id) {
            session.suspend()
            Task { await session.stop() }
        }
        if computerFilter == host.id { computerFilter = nil }
        if focusedHostID == host.id { focusedHostID = nil }
    }

    func restoreGatewayHostOnThisPhone(_ host: GatewayHost) {
        guard let accountID = gatewayProfile?.id else { return }
        var hidden = storage.value.hiddenGatewayHostKeys ?? []
        hidden.remove(gatewayHostPreferenceKey(accountID: accountID, hostID: host.id))
        storage.value.hiddenGatewayHostKeys = hidden
        storage.value.save()
        hiddenGatewayHosts = discoveredGatewayHosts.filter { isGatewayHostHidden($0) }
        gatewayHosts = discoveredGatewayHosts.filter { !isGatewayHostHidden($0) }
        startOnlineComputers()
    }

    private func gatewayHostPreferenceKey(accountID: String, hostID: String) -> String {
        "\(accountID)|\(hostID)"
    }

    private func isGatewayHostHidden(_ host: GatewayHost) -> Bool {
        guard let accountID = gatewayProfile?.id else { return false }
        return storage.value.hiddenGatewayHostKeys?.contains(gatewayHostPreferenceKey(accountID: accountID, hostID: host.id)) == true
    }

    func filterComputers(_ hostID: String?) {
        computerFilter = hostID
        if let hostID { focusedHostID = hostID }
    }

    func focus(_ session: HostSession) {
        if session === pairedSession {
            if gatewayProfile != nil { computerFilter = nil }
            focusedHostID = nil
        } else {
            focusedHostID = sessions.first(where: { $0.value === session })?.key
        }
    }

    func sampleTransport() async {
        await withTaskGroup(of: Void.self) { group in
            for session in activeSessions { group.addTask { await session.sampleTransport() } }
        }
    }
    var transportUsage: TransportUsage { storage.value.transportUsage ?? TransportUsage() }
    func resetTransportUsage() { var usage = transportUsage; usage.reset(); storage.value.transportUsage = usage; storage.value.save() }

    func refresh(manual: Bool = false) async {
        await withTaskGroup(of: Void.self) { group in
            group.addTask { await self.refreshGatewayHosts(manual: manual) }
            for session in visibleSessions { group.addTask { await session.refresh() } }
        }
    }
    func toggleArchive() async {
        showArchived.toggle()
        let current = activeSessions
        for session in current { session.showArchived = showArchived }
        await withTaskGroup(of: Void.self) { group in
            for session in current { group.addTask { await session.refresh() } }
        }
    }

    var gatewaySheet = false
    private(set) var gatewayProfile: GatewayAccountProfile?
    private(set) var gatewayAccountSummary: GatewayAccountSummary?
    private(set) var gatewayHosts: [GatewayHost] = []
    private(set) var hiddenGatewayHosts: [GatewayHost] = []
    private var discoveredGatewayHosts: [GatewayHost] = []
    private var gatewayDirectoryFailures = 0
    private(set) var gatewayError: String?
    private(set) var gatewayDirectoryError: String?
    private(set) var gatewaySigningIn = false
    private(set) var gatewaySigningOut = false
    private(set) var gatewayVerificationRequired = false
    private(set) var gatewayRefreshing = false
    var cloudPortalURL: URL { gatewayAccountSummary?.origins.cloud ?? GatewayEcosystemOrigins.production.cloud }
    var gatewayPortalURL: URL { gatewayAccountSummary?.origins.gateway ?? GatewayEcosystemOrigins.production.gateway }
    var statusPortalURL: URL { gatewayAccountSummary?.origins.status ?? GatewayEcosystemOrigins.production.status }
    func isEntitlementError(_ message: String?) -> Bool {
        guard let message else { return false }
        return message.contains("尚未开通") || message.contains("未开通") || message.contains("未启用")
    }
    func start() async {
        guard !started else { return }
        started = true
        #if DEBUG
        if ProcessInfo.processInfo.arguments.contains("--demo-computers") {
            loadComputerFixture()
            return
        }
        #endif
        monitorNetwork()
        #if DEBUG
        let env = ProcessInfo.processInfo.environment
        if ProcessInfo.processInfo.arguments.contains("--demo") || env["OPL_LINK_DEMO"] == "1" { loadDemo(); return }
        if let raw = env["OPL_LINK_PAIRING_URL"], !raw.isEmpty { await pair(raw); return }
        #endif
        let epoch = gatewayEpoch
        do {
            connections = try vault.load()
            let profile = try await gateway.restore()
            guard epoch == gatewayEpoch else { return }
            gatewayProfile = profile
        } catch {
            guard epoch == gatewayEpoch else { return }
            gatewayError = error.localizedDescription
        }
        if storage.value.gatewayLogoutPending == true, gatewayProfile != nil {
            await signOutGateway()
            return
        }
        if gatewayProfile != nil {
            await refreshGatewayHosts()
            await syncAccountPushDevice()
            gatewayAccountSummary = await gateway.accountSummary()
        } else if pairedSession == nil, let existing = availablePairings.first {
            await selectDevice(existing.id)
        }
    }
    func openGateway() {
        gatewayError = nil
        gatewayVerificationRequired = false
        gatewaySheet = true
    }
    func cancelGatewayVerification() {
        gatewayVerificationRequired = false
        gatewayError = nil
    }
    func signInGateway(email: String, password: String, code: String) async {
        guard !gatewaySigningIn, !gatewaySigningOut, !pairing, gatewayProfile == nil else { return }
        gatewaySigningIn = true
        gatewayError = nil
        let epoch = UUID()
        gatewayEpoch = epoch
        defer { gatewaySigningIn = false }
        do {
            let profile: GatewayAccountProfile
            if gatewayVerificationRequired {
                profile = try await gateway.verify(code: code)
            } else {
                switch try await gateway.login(email: email.trimmingCharacters(in: .whitespacesAndNewlines), password: password) {
                case .verificationRequired:
                    guard epoch == gatewayEpoch else { return }
                    gatewayVerificationRequired = true
                    return
                case .signedIn(let signedIn): profile = signedIn
                }
            }
            guard epoch == gatewayEpoch else { return }
            let previous = pairedSession
            pairedSession = nil
            focusedHostID = nil
            computerFilter = nil
            gatewaySheet = false
            gatewayProfile = profile
            gatewayVerificationRequired = false
            gatewayHosts = []
            gatewayDirectoryError = nil
            await previous?.stop()
            await refreshGatewayHosts()
            await syncAccountPushDevice()
            gatewayAccountSummary = await gateway.accountSummary()
        } catch {
            guard epoch == gatewayEpoch else { return }
            gatewayError = error.localizedDescription
        }
    }

    func refreshGatewayAccountSummary() async {
        guard gatewayProfile != nil else { return }
        gatewayAccountSummary = await gateway.accountSummary()
    }

    func signInWithOidc() async {
        guard !gatewaySigningIn, !gatewaySigningOut, !pairing, gatewayProfile == nil else { return }
        #if canImport(AuthenticationServices) && os(iOS)
        gatewaySigningIn = true
        gatewayError = nil
        let epoch = UUID()
        gatewayEpoch = epoch
        defer { gatewaySigningIn = false }
        do {
            let authReq = try GatewayAccountClient.beginOidcAuthorization()
            let callbackURL = try await Self.presentOidcSession(url: authReq.authorizeURL, callbackScheme: authReq.callbackScheme)
            let profile = try await gateway.completeOidcSignIn(callbackURL: callbackURL, request: authReq)
            guard epoch == gatewayEpoch else { return }
            let previous = pairedSession
            pairedSession = nil
            focusedHostID = nil
            computerFilter = nil
            gatewaySheet = false
            gatewayProfile = profile
            gatewayVerificationRequired = false
            gatewayHosts = []
            gatewayDirectoryError = nil
            await previous?.stop()
            await refreshGatewayHosts()
            await syncAccountPushDevice()
            gatewayAccountSummary = await gateway.accountSummary()
        } catch {
            guard epoch == gatewayEpoch else { return }
            if let asErr = error as? ASWebAuthenticationSessionError, asErr.code == .canceledLogin {
                return
            }
            gatewayError = error.localizedDescription
        }
        #else
        gatewayError = "当前系统环境不支持网页单点登录，请使用账号密码登录。"
        #endif
    }

    #if canImport(AuthenticationServices) && os(iOS)
    private final class WebAuthAnchorProvider: NSObject, ASWebAuthenticationPresentationContextProviding {
        func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
            UIApplication.shared.connectedScenes
                .compactMap { $0 as? UIWindowScene }
                .flatMap(\.windows)
                .first { $0.isKeyWindow }
                ?? UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first?.windows.first
                ?? ASPresentationAnchor()
        }
    }

    private static func presentOidcSession(url: URL, callbackScheme: String) async throws -> URL {
        let provider = WebAuthAnchorProvider()
        return try await withCheckedThrowingContinuation { continuation in
            let session = ASWebAuthenticationSession(url: url, callbackURLScheme: callbackScheme) { callbackURL, error in
                if let error {
                    continuation.resume(throwing: error)
                } else if let callbackURL {
                    continuation.resume(returning: callbackURL)
                } else {
                    continuation.resume(throwing: LinkError.invalidResponse)
                }
            }
            session.presentationContextProvider = provider
            session.prefersEphemeralWebBrowserSession = false
            if !session.start() {
                continuation.resume(throwing: LinkError.serviceUnavailable)
            }
        }
    }
    #endif

    func pair(_ raw: String, confirmed: Bool = false) async {
        guard !pairing, !pushBinding, !gatewaySigningOut else { return }
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.hasPrefix("opllink://push-bind?") {
            error = nil
            pushBindSuccessMessage = nil
            do {
                #if DEBUG
                let allowLoopback = ProcessInfo.processInfo.environment["OPL_LINK_ALLOW_LOOPBACK_HTTP"] == "1"
                #else
                let allowLoopback = false
                #endif
                let link = try PushBindLink(trimmed, allowLoopbackHTTP: allowLoopback)
                pairingCandidate = nil
                pushBindCandidate = link
                pairingInput = trimmed
                if !confirmed {
                    connectionSheet = true
                    return
                }
                await confirmPushBind()
            } catch {
                self.error = error.localizedDescription
            }
            return
        }
        pushBindCandidate = nil
        pushBindSuccessMessage = nil
        pairing = true; error = nil
        defer { pairing = false }
        let accountEpoch = gatewayEpoch
        var claimStarted = false
        var pairingClient: LinkAPI?
        do {
            #if DEBUG
            let allowLoopback = ProcessInfo.processInfo.environment["OPL_LINK_ALLOW_LOOPBACK_HTTP"] == "1"
            #else
            let allowLoopback = false
            #endif
            let pair = try PairingLink(raw, allowLoopbackHTTP: allowLoopback)
            if pair.remote != nil && !confirmed {
                pairingCandidate = pair; pairingInput = raw; connectionSheet = true; pairing = false; return
            }
            if let peer = pair.remote,
               connections.contains(where: { $0.remote?.accountKey == peer.accountKey && $0.remote?.hostDeviceID == peer.hostDeviceID && $0.remote?.hostIdentityKey != peer.hostIdentityKey }) {
                // The explicit identity confirmation is the only place a changed
                // pin can replace a previous authorization.
                guard confirmed else { throw LinkError.identityChanged }
            }
            let client = LinkAPI(pairing: pair, store: vault)
            pairingClient = client
            if let enrollment = pair.enrollmentToken { try await client.enroll(token: enrollment, deviceName: UIDevice.current.name) }
            guard accountEpoch == gatewayEpoch else { await client.close(); return }
            claimStarted = true
            let connection = try await client.claim(code: pair.code, deviceName: UIDevice.current.name)
            guard accountEpoch == gatewayEpoch else { await client.close(); return }
            claimStarted = false
            var updated = connections.filter { existing in
                if existing.gatewayAccountID != nil { return true }
                if let remote = connection.remote { return existing.remote?.accountKey != remote.accountKey }
                return existing.hostID != connection.hostID || existing.endpoint != connection.endpoint
            }
            updated.append(connection)
            do { try vault.save(updated) }
            catch {
                let persistenceError = error
                try? await client.disconnect()
                throw persistenceError
            }
            if let remote = connection.remote {
                storage.value.pausedComputers?.remove(remote.accountKey)
                storage.value.save()
            }
            connections = updated
            await client.close()
            guard accountEpoch == gatewayEpoch else { return }
            connectionSheet = false; pairingInput = ""; pairingCandidate = nil
            pairing = false
            await selectDevice(connection.id)
        } catch {
            await pairingClient?.close()
            guard accountEpoch == gatewayEpoch else { return }
            if claimStarted {
                pairingCandidate = nil; pairingInput = ""
                if case LinkError.server(let status, _, _) = error, status < 500 { self.error = error.localizedDescription }
                else { self.error = "设备授权结果尚未确认，请在原设备上重新生成二维码再连接。" }
            } else { self.error = error.localizedDescription }
            pairing = false
        }
    }

    func refreshGatewayHosts(manual: Bool = false) async {
        #if DEBUG
        if usesComputerFixture { return }
        #endif
        guard gatewayProfile != nil, !suspended, !gatewaySigningOut,
              storage.value.gatewayLogoutPending != true, !gatewayRefreshing else { return }
        gatewayRefreshing = true
        lastGatewayRefresh = .now
        let epoch = gatewayEpoch
        defer { if epoch == gatewayEpoch { gatewayRefreshing = false } }
        do {
            let hosts = try await gateway.hosts()
            guard epoch == gatewayEpoch, !suspended, !Task.isCancelled else { return }
            discoveredGatewayHosts = hosts.sorted {
                let order = $0.displayName.localizedStandardCompare($1.displayName)
                return order == .orderedSame ? $0.id < $1.id : order == .orderedAscending
            }
            hiddenGatewayHosts = discoveredGatewayHosts.filter { isGatewayHostHidden($0) }
            gatewayHosts = discoveredGatewayHosts.filter { !isGatewayHostHidden($0) }
            gatewayDirectoryFailures = 0
            gatewayDirectoryError = nil
            let current = Dictionary(uniqueKeysWithValues: hosts.map { ($0.id, $0) })
            for (id, session) in sessions {
                if current[id]?.peer != session.connection?.remote {
                    sessions.removeValue(forKey: id)
                    retiringSessions[id] = Task { await session.stop() }
                } else if current[id]?.online == false {
                    session.suspend()
                }
            }
            if let computerFilter, current[computerFilter] == nil { self.computerFilter = nil }
            if let focusedHostID, current[focusedHostID] == nil { self.focusedHostID = nil }
            hostFailures = hostFailures.filter { _, failure in
                switch failure {
                case .identityChanged: return true
                case .server(let status, _, _): return status == 401 || status == 403
                default: return false
                }
            }
            startOnlineComputers()
        } catch {
            guard epoch == gatewayEpoch, !Task.isCancelled else { return }
            if await processExpiredGatewaySession(error) { return }
            gatewayDirectoryFailures += 1
            if !manual && connectedCount > 0 && gatewayDirectoryFailures < 3 {
                return
            }
            gatewayDirectoryError = HarnessInfo.formatHostDirectoryError(error)
        }
    }
    func refreshGatewayPresence() async {
        if let lastGatewayRefresh, lastGatewayRefresh.duration(to: .now) < .seconds(15) { return }
        await refreshGatewayHosts(manual: false)
    }

    private func startOnlineComputers() {
        guard networkAvailable else { return }
        // Limit concurrent enrollment requests. Established transports run independently.
        for host in gatewayHosts where host.online && connectionTasks.count < 4 {
            guard !isPaused(host), sessions[host.id]?.needsAuthorization != true, hostFailures[host.id] == nil else { continue }
            startComputer(host)
        }
    }
    func connectGatewayHost(_ host: GatewayHost) {
        filterComputers(host.id)
        gatewaySheet = false
    }
    func retryComputer(_ host: GatewayHost) {
        guard host.online, connectionTasks[host.id] == nil else { return }
        guard !isPaused(host) else { return }
        hostFailures.removeValue(forKey: host.id)
        startComputer(host, explicit: true)
    }
    private func startComputer(_ host: GatewayHost, explicit: Bool = false) {
        guard let profile = gatewayProfile, !suspended, !gatewaySigningOut,
              connectionTasks[host.id] == nil else { return }
        let session = sessions[host.id]
        if let session, !explicit, !session.suspended { return }
        let epoch = gatewayEpoch
        connectionTasks[host.id] = Task { [weak self] in
            guard let self else { return }
            defer {
                self.connectionTasks.removeValue(forKey: host.id)
                if epoch == self.gatewayEpoch { self.startOnlineComputers() }
            }
            await self.retiringSessions[host.id]?.value
            self.retiringSessions.removeValue(forKey: host.id)
            guard self.canConnect(host, epoch: epoch) else { return }
            if let session, !session.needsAuthorization {
                if explicit { await session.reconnect() }
                else { await session.resume() }
                return
            }
            let existing = self.connections.first { $0.gatewayAccountID == profile.id && $0.remote?.hostDeviceID == host.id }
            do {
                if let existing, existing.remote != host.peer { throw LinkError.identityChanged }
                let connection: Connection
                if let existing, !explicit {
                    connection = existing
                } else {
                    connection = try await self.gateway.connect(to: host, deviceName: UIDevice.current.name, store: self.vault, previous: existing)
                    guard epoch == self.gatewayEpoch else { return }
                    let updated = self.connections.filter { $0.id != existing?.id } + [connection]
                    try self.vault.save(updated)
                    self.connections = updated
                }
                guard self.canConnect(host, epoch: epoch) else { return }
                let next = session ?? HostSession(connection: connection, storage: self.storage, threadCache: self.threadCache, showArchived: self.showArchived)
                next.setConnection(connection)
                self.sessions[host.id] = next
                if next.suspended { await next.resume() }
                else { await next.connectSelected() }
            } catch {
                guard epoch == self.gatewayEpoch, !Task.isCancelled else { return }
                // The directory refresh handles expired Gateway sessions outside any enrollment.
                self.hostFailures[host.id] = error as? LinkError ?? .serviceUnavailable
            }
        }
    }
    private func canConnect(_ host: GatewayHost, epoch: UUID) -> Bool {
        epoch == gatewayEpoch && !suspended && networkAvailable && !Task.isCancelled && !isPaused(host)
            && gatewayHosts.contains { $0.id == host.id && $0.peer == host.peer && $0.online }
    }
    private func processExpiredGatewaySession(_ failure: Error) async -> Bool {
        guard case let LinkError.server(_, code, _) = failure, code == "gateway_session_expired" else { return false }
        await signOutGateway()
        if gatewayProfile == nil { gatewayError = "登录已过期，请重新登录 OPL Cloud。" }
        return true
    }
    func signOutGateway() async {
        #if DEBUG
        if usesComputerFixture { return }
        #endif
        guard let profile = gatewayProfile, !gatewaySigningOut else { return }
        gatewaySigningOut = true
        storage.value.gatewayLogoutPending = true
        storage.value.save()
        gatewayEpoch = UUID()
        gatewayRefreshing = false
        gatewayError = nil
        gatewayDirectoryError = nil
        let current = Array(sessions.values) + [pairedSession].compactMap { $0 }
        pairedSession = nil
        let pending = Array(connectionTasks.values)
        let retiring = Array(retiringSessions.values)
        pending.forEach { $0.cancel() }
        current.forEach { $0.suspend() }
        sessions.removeAll()
        hostFailures.removeAll()
        focusedHostID = nil
        computerFilter = nil
        gatewayHosts.removeAll()
        hiddenGatewayHosts.removeAll()
        discoveredGatewayHosts.removeAll()
        defer { gatewaySigningOut = false }
        for task in pending + retiring { await task.value }
        retiringSessions.removeAll()
        for session in current { await session.stop() }
        let managed = connections.filter { $0.gatewayAccountID == profile.id }
        let deviceID = storage.value.resolvedPushDeviceID()
        await gateway.unregisterAccountPushDevice(deviceID: deviceID)
        do {
            try await gateway.signOut(connections: managed, store: vault)
            gatewayProfile = nil
            gatewayAccountSummary = nil
            gatewaySheet = false
            connections.removeAll { $0.gatewayAccountID == profile.id }
            storage.value.gatewayLogoutPending = nil
            storage.value.pausedComputers = nil
            storage.value.save()
            try vault.save(connections)
            await threadCache.clearAll()
        } catch {
            gatewayError = error.localizedDescription
        }
    }

    func selectDevice(_ id: String) async {
        guard let connection = availablePairings.first(where: { $0.id == id }) else { return }
        if pairedSession?.connection?.id == id { focusedHostID = nil; computerFilter = nil; return }
        let old = pairedSession
        old?.suspend()
        let next = HostSession(connection: connection, storage: storage, threadCache: threadCache, showArchived: showArchived)
        pairedSession = next
        focusedHostID = nil
        computerFilter = nil
        await old?.stop()
        guard pairedSession === next else { return }
        if suspended { next.suspend(); return }
        await next.connectSelected()
    }
    func disconnect(_ session: HostSession) async {
        guard let connection = session.connection else { return }
        do {
            try await session.revoke()
            if let peer = connection.remote, connection.gatewayAccountID != nil {
                storage.value.pausedComputers = (storage.value.pausedComputers ?? []).union([peer.accountKey])
                storage.value.save()
                sessions.removeValue(forKey: peer.hostDeviceID)
            } else if pairedSession === session {
                pairedSession = nil
            }
            connections.removeAll { $0.id == connection.id }
            try vault.save(connections)
            if focusedSession == nil { focusedHostID = nil }
        } catch {
            session.error = "未能在设备上撤销连接。\(error.localizedDescription)"
        }
    }

    private func monitorNetwork() {
        pathMonitor.pathUpdateHandler = { [weak self] path in
            let types: [NWInterface.InterfaceType] = [.wifi, .cellular, .wiredEthernet, .loopback, .other]
            let signature = "\(path.status)-\(types.filter { path.usesInterfaceType($0) })-\(path.supportsIPv4)-\(path.supportsIPv6)"
            let available = path.status == .satisfied
            Task { @MainActor [weak self] in
                guard let self else { return }
                let previous = self.networkPath
                self.networkPath = signature
                self.networkAvailable = available
                guard previous != nil, previous != signature, !self.suspended else { return }
                self.networkRecovery?.cancel()
                self.activeSessions.forEach { $0.suspend() }
                guard available else { return }
                self.networkRecovery = Task { [weak self] in
                    do { try await Task.sleep(for: .milliseconds(300)) } catch { return }
                    guard let self, !self.suspended else { return }
                    self.startOnlineComputers()
                    async let paired: Void? = self.pairedSession?.resume()
                    await self.refreshGatewayHosts()
                    _ = await paired
                }
            }
        }
        pathMonitor.start(queue: DispatchQueue(label: "com.onepersonlab.link.network"))
    }
    func suspend() {
        suspended = true
        networkRecovery?.cancel()
        activeSessions.forEach { $0.suspend() }
    }
    func resume() async {
        guard suspended else { return }
        suspended = false
        startOnlineComputers()
        async let paired: Void? = pairedSession?.resume()
        await refreshGatewayHosts()
        _ = await paired
    }
    func handleForegroundActive() async {
        if suspended {
            await resume()
            return
        }
        for session in activeSessions {
            await session.resumeFromForeground()
        }
    }
    func registerPushToken(_ apnsToken: String) async {
        lastAPNsToken = apnsToken
        await syncAccountPushDevice()
        for session in activeSessions {
            await session.registerPushIfSupported(apnsToken)
        }
    }

    func syncAccountPushDevice() async {
        guard gatewayProfile != nil else { return }
        guard let apnsToken = lastAPNsToken ?? PushTokenRelay.shared.tokenHex, !apnsToken.isEmpty,
              let privateKey = try? PushKeyStore.shared.loadOrCreate() else { return }
        let deviceID = storage.value.resolvedPushDeviceID()
        let publicKey = privateKey.publicKey.rawRepresentation.base64EncodedString()
        #if DEBUG
        let sandbox = true
        #else
        let sandbox = false
        #endif
        try? await gateway.registerAccountPushDevice(
            deviceID: deviceID,
            name: UIDevice.current.name,
            apnsToken: apnsToken,
            publicKeyBase64: publicKey,
            sandbox: sandbox
        )
    }

    func confirmPushBind() async {
        guard !pushBinding, let candidate = pushBindCandidate else { return }
        pushBinding = true
        error = nil
        defer { pushBinding = false }
        guard let apnsToken = lastAPNsToken ?? PushTokenRelay.shared.tokenHex, !apnsToken.isEmpty else {
            error = "手机推送凭证尚未就绪，请在系统设置中允许 OPL Link 接收通知后重试。"
            return
        }
        guard let privateKey = try? PushKeyStore.shared.loadOrCreate() else {
            error = "无法生成本机推送加密密钥，请稍后重试。"
            return
        }
        let deviceID = storage.value.resolvedPushDeviceID()
        let publicKey = privateKey.publicKey.rawRepresentation.base64EncodedString()
        #if DEBUG
        let sandbox = true
        #else
        let sandbox = false
        #endif
        do {
            let result = try await PushBindClient().complete(
                link: candidate,
                deviceID: deviceID,
                deviceName: UIDevice.current.name,
                apnsToken: apnsToken,
                publicKeyBase64: publicKey,
                sandbox: sandbox
            )
            pushBindCandidate = nil
            pairingInput = ""
            pushBindSuccessMessage = "已绑定「\(result.label)」推送接收"
        } catch {
            self.error = error.localizedDescription
        }
    }
    func loadDemo() {
        guard gatewayProfile == nil else { return }
        let previous = pairedSession
        let next = HostSession(storage: storage, threadCache: threadCache)
        next.loadDemo()
        pairedSession = next
        previous?.suspend()
    }
    func exitDemo() { if pairedSession?.demo == true { pairedSession = nil } }

    #if DEBUG
    private func loadComputerFixture() {
        usesComputerFixture = true
        gatewayProfile = GatewayAccountProfile(id: "fixture", email: "fixture@example.test")
        guard let origin = try? RemoteServiceOrigin(RemoteServiceOrigin.production),
              let endpoint = try? Endpoint(RemoteServiceOrigin.production) else { return }
        for (index, name, title) in [(1, "研究工作站", "研究对话"), (2, "便携电脑", "旅行对话")] {
            let id = "f8db4175-eb02-4a97-9fea-00000000000\(index)"
            let peer = RemotePeer(
                origin: origin, accountScope: RemoteWire.base64URL(Data(repeating: 2, count: 32)),
                hostDeviceID: id, hostIdentityKey: RemoteWire.base64URL(Data(repeating: UInt8(index), count: 32))
            )
            let connection = Connection(id: id, name: name, hostID: id, endpoint: endpoint, token: "", expiresAt: "", remote: peer, gatewayAccountID: "fixture")
            let session = HostSession(connection: connection, storage: storage, threadCache: threadCache)
            session.demo = true
            let thread: JSONValue = .object([
                "id": .string("same-thread-id"), "title": .string(title), "workspace": .string("/fixture/project")
            ])
            session.projection.replaceDirectory(.object(["data": .array([thread])]))
            session.reconcileOrder()
            gatewayHosts.append(GatewayHost(name: name, platform: index == 1 ? "linux" : "darwin", online: true, lastSeenAt: nil, peer: peer))
            sessions[id] = session
        }
        gatewayHosts[0] = GatewayHost(name: "Gaofeng-Mini", platform: "darwin", online: true, lastSeenAt: nil, peer: gatewayHosts[0].peer)
        gatewayHosts[1] = GatewayHost(name: "Gaofeng-Mini", platform: "darwin", online: true, lastSeenAt: nil, peer: gatewayHosts[1].peer)
        let failedID = "f8db4175-eb02-4a97-9fea-000000000003"
        let failedPeer = RemotePeer(
            origin: origin, accountScope: RemoteWire.base64URL(Data(repeating: 2, count: 32)),
            hostDeviceID: failedID, hostIdentityKey: RemoteWire.base64URL(Data(repeating: 3, count: 32))
        )
        gatewayHosts.append(GatewayHost(name: "Gaofeng-Mini", platform: "darwin", online: true, lastSeenAt: nil, peer: failedPeer))
        hostFailures[failedID] = .hostOffline
        discoveredGatewayHosts = gatewayHosts
    }
    #endif
}
