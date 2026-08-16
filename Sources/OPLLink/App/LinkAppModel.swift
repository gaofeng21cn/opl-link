import Foundation
import Observation
import CryptoKit

@MainActor
@Observable
final class LinkAppModel {
    private let environment: AppEnvironment
    private var broker: PairingBroker
    private let secretStore: PairSecretStore
    private let storage: ProtectedAppStorage
    private let transportFactory: (PairKeyMaterial, @escaping () async throws -> TransportCredential) -> RemoteTransport
    private let deviceID: String

    private var stateMachine: PairingStateMachine
    private var session: RemoteSession?
    private var pairingID: String?
    private var authorizationToken: String?
    private var pendingPairing: PendingPairing?
    private var streamingTurns: [String: StreamingTurn] = [:]
    private var started = false

    var pairingState: PairingState
    var tasks: [TaskSummary] = []
    var selectedTaskID: String?
    var messages: [String: [ConversationMessage]] = [:]
    var approvals: [String: ApprovalRequest] = [:]
    var draft: String = ""
    var authenticationString: String?
    var deviceLabel: String = "我的 iPhone"
    var lastError: String?
    var isBusy = false
    var lastSyncAt: Date?

    init(environment: AppEnvironment) {
        self.environment = environment
        self.broker = environment.broker
        self.secretStore = environment.secretStore
        self.storage = environment.protectedStorage
        self.transportFactory = environment.transportFactory
        self.deviceID = "ios-\(UUID().uuidString.lowercased())"
        self.stateMachine = PairingStateMachine()
        self.pairingState = .inviteRequired

        if environment.resetLocalState {
            try? secretStore.clear()
            try? storage.clear()
        } else if let snapshot = try? storage.load() {
            tasks = snapshot.tasks
            draft = snapshot.draft
        }
        if !environment.resetLocalState, let material = try? secretStore.load() {
            pairingID = material.pairID
            if let route = material.brokerURL, let routeBroker = broker as? BrokerClientFromQR {
                try? routeBroker.restore(route: route)
            }
            let state: PairingState = material.pendingRevocationReceipt == nil ? .pairedDesktopUnavailable : .revoking
            stateMachine = PairingStateMachine(state: state)
            pairingState = state
        }
    }

    var isPaired: Bool {
        switch pairingState {
        case .pairedDesktopUnavailable, .pairedSyncing, .pairedReady, .staleProjection, .revoking:
            return true
        default:
            return false
        }
    }

    var canSendCommands: Bool { pairingState.allowsCommands && !isBusy }

    private struct PendingPairing {
        let pairingID: String
        let brokerURL: URL
        let privateKeyData: Data
        let desktopPublicKeyData: Data
    }

    private struct StreamingTurn {
        let turnID: String
        let messageID: String
    }

    var connectionDescription: String {
        switch pairingState {
        case .pairedReady: return "桌面已同步"
        case .pairedSyncing: return "同步中"
        case .pairedDesktopUnavailable: return "桌面不可达"
        case .staleProjection: return "需要刷新"
        case .revoking: return "撤销中"
        case .revoked: return "已撤销"
        default: return pairingState.userTitle
        }
    }

    func start() async {
        guard !started else { return }
        started = true
        if environment.startPaired, let material = environment.demoMaterial?.ios {
            do {
                try await establishDemoSession(material: material)
                await refreshCanonicalState()
            } catch {
                lastError = display(error)
                pairingState = .pairedDesktopUnavailable
            }
            return
        }
        guard !environment.resetLocalState, (try? secretStore.load()) != nil else { return }
        if await resumePendingRevocationIfNeeded() || !isPaired { return }
        do {
            try await restoreActiveSession()
            await refreshCanonicalState()
        } catch {
            markUnavailableAfterRestoreFailure(error)
        }
    }

    func invitationAccepted() {
        if pairingState == .revoked {
            try? transition(.requireNewInvitation)
        }
        guard pairingState == .inviteRequired || pairingState == .inviteRejected || pairingState == .capacityUnavailable else { return }
        do {
            try transition(.invitationValidated)
            lastError = nil
        } catch { lastError = display(error) }
    }

    func claim(rawCode: String) async {
        guard pairingState == .readyToScan else { return }
        let qr: PairingQRCode
        do {
            if environment.mode != .production && rawCode.trimmingCharacters(in: .whitespacesAndNewlines).uppercased() == "DEMO-PAIR" {
                qr = demoQRCode()
            } else {
                qr = try PairingQRCode(rawPayload: rawCode)
            }
            try qr.validate()
            try transition(.beginClaim)
            isBusy = true
            let pending = try makePendingPairing(qr: qr)
            let iosPublicKey = Base64URL.encode(try Curve25519.KeyAgreement.PrivateKey(rawRepresentation: pending.privateKeyData).publicKey.rawRepresentation)
            let response = try await broker.claim(qr: qr, iosDeviceID: deviceID, iosDeviceLabel: deviceLabel, iosPublicKey: iosPublicKey)
            guard response.pairingID == qr.pairingID else { throw BrokerClientError.invalidResponse }
            pairingID = response.pairingID
            authorizationToken = response.iosClaimToken
            authenticationString = response.authenticationString
            pendingPairing = pending
            try transition(.claimAccepted)
            lastError = nil
        } catch {
            if pairingState == .claiming {
                stateMachine = PairingStateMachine(state: .readyToScan)
                pairingState = .readyToScan
            }
            pendingPairing = nil
            lastError = display(error)
        }
        isBusy = false
    }

    func completeDesktopConfirmation() async {
        guard pairingState == .awaitingDesktopConfirmation, let pairingID, let token = authorizationToken else { return }
        isBusy = true
        do {
            let status = try await broker.readPairing(pairingID: pairingID, authorizationToken: token)
            guard status.state == "active" else {
                lastError = "桌面尚未确认，请在桌面端比较认证短语后重试。"
                isBusy = false
                return
            }
            try transition(.desktopConfirmed)
            guard let activation = status.deviceActivation else { throw BrokerClientError.invalidResponse }
            guard let activeCredential = authorizationToken, !activeCredential.isEmpty else { throw BrokerClientError.invalidResponse }
            let credential = try await broker.credentials(pairingID: pairingID, deviceID: activation.deviceID, activeCredential: activeCredential)
            let material = try makeMaterial(pairingID: pairingID, activation: activation, activeCredential: activeCredential)
            pendingPairing = nil
            try secretStore.save(material)
            authorizationToken = nil
            authenticationString = nil
            try await attachSession(material: material, credential: TransportCredential(provider: credential.provider, sdkAppID: credential.sdkAppID, providerUserID: credential.providerUserID, peerProviderUserID: credential.peerProviderUserID, usersig: credential.usersig, expiresAt: credential.usersigExpiresAt))
            try transition(.transportConnected)
            await refreshCanonicalState()
            lastError = nil
        } catch {
            if pairingState == .provisioningTransport { try? transition(.transportUnavailable) }
            lastError = display(error)
        }
        isBusy = false
    }

    func selectTask(_ task: TaskSummary) async {
        selectedTaskID = task.id
        guard canSendCommands else { return }
        await execute(RemoteCommand(actionID: .taskRead, canonicalThreadID: task.id))
    }

    func startTask(text: String) async {
        let text = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return }
        await execute(RemoteCommand(actionID: .taskStart, payload: .object(["text": .string(text)])))
    }

    func sendText() async {
        let text = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty, let selectedTaskID else { return }
        let sent = await execute(RemoteCommand(actionID: .taskSendText, canonicalThreadID: selectedTaskID, payload: .object(["text": .string(text)])))
        if sent { saveDraft("") }
    }

    func stopTurn() async {
        guard let selectedTaskID else { return }
        await execute(RemoteCommand(actionID: .turnStop, canonicalThreadID: selectedTaskID))
    }

    func respondToApproval(approved: Bool) async {
        guard let selectedTaskID, let approval = approvals[selectedTaskID], approval.impact != .high else { return }
        await execute(RemoteCommand(actionID: .approvalRespond, canonicalThreadID: selectedTaskID, payload: .object(["approval_id": .string(approval.id), "decision": .string(approved ? "approve" : "reject")])))
    }

    func refreshCanonicalState() async {
        guard let session, isPaired else { return }
        if pairingState == .pairedReady || pairingState == .staleProjection || pairingState == .pairedDesktopUnavailable {
            try? transition(.refreshStarted)
        }
        do {
            try await session.send(RemoteCommand(actionID: .taskRefresh))
        } catch {
            if case RemoteTransportError.unknownResult = error {
                try? transition(.projectionBecameStale)
            } else {
                try? transition(.canonicalRefreshFailed)
                lastError = display(error)
            }
        }
    }

    func foregrounded() async {
        guard isPaired else { return }
        if await resumePendingRevocationIfNeeded() || !isPaired { return }
        do {
            if session == nil || session?.connectionState != .connected {
                try await restoreActiveSession()
            }
            await refreshCanonicalState()
        } catch {
            markUnavailableAfterRestoreFailure(error)
        }
    }

    func saveDraft(_ value: String) {
        draft = value
        persistProjection()
    }

    func revokePairing() async {
        guard isPaired, let currentPairingID = pairingID else { return }
        guard var material = try? secretStore.load() else {
            lastError = "本地配对凭据不可用，请重新配对。"
            return
        }
        guard let token = material.activeCredentialString else {
            lastError = "本地配对凭据不可用，请重新配对。"
            return
        }
        do {
            if pairingState != .revoking { try transition(.revokeStarted) }
            isBusy = true
            let receipt: PendingRevocationReceipt
            if let savedReceipt = material.pendingRevocationReceipt {
                receipt = savedReceipt
            } else {
                let response = try await broker.revoke(pairingID: currentPairingID, authorizationToken: token)
                receipt = PendingRevocationReceipt(id: response.revocationReceiptID, token: response.revocationReceiptToken)
                material.pendingRevocationReceipt = receipt
                try secretStore.save(material)
            }
            let status = try await broker.readRevocation(receiptID: receipt.id, receiptToken: receipt.token)
            guard status.state == "revoked", status.seatReleased, status.desktopProviderIdentityAbsent, status.iosProviderIdentityAbsent else {
                lastError = "撤销仍在进行，Cloud 尚未确认 provider 身份已清理。"
                isBusy = false
                return
            }
            try await finishRevocation()
            lastError = nil
        } catch {
            lastError = display(error)
        }
        isBusy = false
    }

    func clearError() { lastError = nil }

    private func establishDemoSession(material: PairKeyMaterial) async throws {
        let credential = TransportCredential(provider: "tencent_cloud_im", sdkAppID: 0, providerUserID: "ios-demo-user", peerProviderUserID: "desktop-demo-user", usersig: "demo-usersig", expiresAt: Date().addingTimeInterval(3600))
        stateMachine = PairingStateMachine(state: .pairedSyncing)
        pairingState = .pairedSyncing
        pairingID = material.pairID
        authorizationToken = "demo-claim-token"
        try secretStore.save(material)
        try await attachSession(material: material, credential: credential)
    }

    private func restoreActiveSession() async throws {
        guard let material = try secretStore.load(), let activeCredential = material.activeCredentialString else {
            throw BrokerClientError.invalidResponse
        }
        guard let brokerURL = material.brokerURL else { throw BrokerClientError.unavailable }
        pairingID = material.pairID
        if let routeBroker = broker as? BrokerClientFromQR {
            try routeBroker.restore(route: brokerURL)
        }
        let response = try await broker.credentials(pairingID: material.pairID, deviceID: material.deviceID, activeCredential: activeCredential)
        await session?.disconnect()
        session = nil
        try await attachSession(
            material: material,
            credential: TransportCredential(
                provider: response.provider,
                sdkAppID: response.sdkAppID,
                providerUserID: response.providerUserID,
                peerProviderUserID: response.peerProviderUserID,
                usersig: response.usersig,
                expiresAt: response.usersigExpiresAt
            )
        )
        if pairingState == .pairedDesktopUnavailable || pairingState == .staleProjection {
            try transition(.transportConnected)
        }
    }

    private func markUnavailableAfterRestoreFailure(_ error: Error) {
        lastError = display(error)
        if pairingState == .pairedReady || pairingState == .pairedSyncing {
            try? transition(.transportUnavailable)
        }
    }

    private func resumePendingRevocationIfNeeded() async -> Bool {
        guard let material = try? secretStore.load(), let receipt = material.pendingRevocationReceipt else { return false }
        isBusy = true
        do {
            let status = try await broker.readRevocation(receiptID: receipt.id, receiptToken: receipt.token)
            guard status.state == "revoked", status.seatReleased, status.desktopProviderIdentityAbsent, status.iosProviderIdentityAbsent else {
                lastError = "撤销仍在进行，Cloud 尚未确认 provider 身份已清理。"
                isBusy = false
                return true
            }
            try await finishRevocation()
            lastError = nil
        } catch {
            lastError = display(error)
        }
        isBusy = false
        return (try? secretStore.load())?.pendingRevocationReceipt != nil
    }

    private func finishRevocation() async throws {
        await session?.disconnect()
        session = nil
        try secretStore.clear()
        try storage.clear()
        tasks = []
        messages = [:]
        approvals = [:]
        streamingTurns = [:]
        pairingID = nil
        authorizationToken = nil
        pendingPairing = nil
        try transition(.revokeCompleted)
        try transition(.requireNewInvitation)
    }

    private func attachSession(material: PairKeyMaterial, credential: TransportCredential) async throws {
        let refreshCredentials: () async throws -> TransportCredential = { [weak self] in
            guard let self else { throw RemoteTransportError.credentialsExpired }
            return try await self.refreshBrokerCredential()
        }
        let session = try RemoteSession(material: material, secretStore: secretStore, transport: transportFactory(material, refreshCredentials))
        session.eventHandler = { [weak self] event in self?.handle(event) }
        session.unavailableHandler = { [weak self] error in self?.handleTransportError(error) }
        session.projectionGapHandler = { [weak self] in self?.markStale() }
        try await session.connect(using: credential)
        self.session = session
    }

    @discardableResult
    private func execute(_ command: RemoteCommand) async -> Bool {
        guard canSendCommands, let session else {
            lastError = "桌面状态尚未刷新，暂时不能发送。"
            return false
        }
        isBusy = true
        do {
            try await session.send(command)
            lastError = nil
            isBusy = false
            return true
        } catch RemoteTransportError.unknownResult {
            // The command is never resent. A fresh canonical refresh is the only recovery.
            markStale()
            await refreshCanonicalState()
            isBusy = false
            return false
        } catch {
            lastError = display(error)
            if case RemoteTransportError.disconnected = error { markStale() }
            isBusy = false
            return false
        }
    }

    private func handle(_ event: RemoteEvent) {
        switch event.eventType {
        case .taskListSnapshot:
            if let values = event.payload.objectValue?["tasks"], let decoded = try? values.decoded([TaskSummary].self) {
                tasks = decoded
                streamingTurns.removeAll(keepingCapacity: true)
                persistProjection()
            }
            lastSyncAt = Date()
            if pairingState == .pairedSyncing || pairingState == .staleProjection { try? transition(.canonicalRefreshSucceeded) }
        case .taskSnapshot:
            if let value = event.payload.objectValue?["task"], let decoded = try? value.decoded(TaskSummary.self) {
                streamingTurns.removeValue(forKey: decoded.id)
                upsertTask(decoded)
                persistProjection()
            }
            lastSyncAt = Date()
            if pairingState == .pairedSyncing || pairingState == .staleProjection { try? transition(.canonicalRefreshSucceeded) }
        case .threadSnapshot:
            guard let object = event.payload.objectValue, let threadID = object["thread_id"]?.stringValue else { return }
            streamingTurns.removeValue(forKey: threadID)
            if let values = object["messages"], let decoded = try? values.decoded([ConversationMessage].self) { messages[threadID] = decoded }
            if let approvalValue = object["approval"], let approval = try? approvalValue.decoded(ApprovalRequest.self) {
                approvals[threadID] = approval
            } else {
                approvals.removeValue(forKey: threadID)
            }
            selectedTaskID = threadID
            persistProjection()
        case .turnDelta:
            guard
                let object = event.payload.objectValue,
                let threadID = object["thread_id"]?.stringValue,
                let turnID = object["turn_id"]?.stringValue,
                let delta = object["delta"]?.stringValue,
                !delta.isEmpty
            else { return }
            var threadMessages = messages[threadID] ?? []
            if let streaming = streamingTurns[threadID], streaming.turnID == turnID, let messageIndex = threadMessages.firstIndex(where: { $0.id == streaming.messageID }) {
                let previous = threadMessages[messageIndex]
                threadMessages[messageIndex] = ConversationMessage(id: previous.id, role: .assistant, text: previous.text + delta, createdAt: previous.createdAt)
            } else {
                let message = ConversationMessage(role: .assistant, text: delta)
                threadMessages.append(message)
                streamingTurns[threadID] = StreamingTurn(turnID: turnID, messageID: message.id)
            }
            messages[threadID] = threadMessages
            if let taskIndex = tasks.firstIndex(where: { $0.id == threadID }) {
                tasks[taskIndex].activeTurnID = turnID
                tasks[taskIndex].status = .running
                tasks[taskIndex].updatedAt = Date()
            }
            persistProjection()
        case .turnCompleted, .turnStopped:
            if let threadID = event.payload.objectValue?["thread_id"]?.stringValue {
                streamingTurns.removeValue(forKey: threadID)
                if let index = tasks.firstIndex(where: { $0.id == threadID }) {
                    tasks[index].status = event.eventType == .turnStopped ? .stopped : .completed
                    tasks[index].activeTurnID = nil
                    tasks[index].updatedAt = Date()
                    persistProjection()
                }
            }
        case .approvalRequested:
            guard
                let object = event.payload.objectValue,
                let threadID = object["thread_id"]?.stringValue,
                let approvalValue = object["approval"],
                let approval = try? approvalValue.decoded(ApprovalRequest.self)
            else { return }
            approvals[threadID] = approval
            if let index = tasks.firstIndex(where: { $0.id == threadID }) {
                tasks[index].needsUserAction = true
                tasks[index].updatedAt = Date()
            }
            persistProjection()
        case .approvalResolved:
            guard let threadID = event.payload.objectValue?["thread_id"]?.stringValue else { return }
            approvals.removeValue(forKey: threadID)
            if let index = tasks.firstIndex(where: { $0.id == threadID }) {
                tasks[index].needsUserAction = false
                tasks[index].updatedAt = Date()
            }
            persistProjection()
        case .actionAccepted, .actionRejected, .desktopHeartbeat, .pairRevoked:
            if event.eventType == .pairRevoked { Task { await revokePairing() } }
        }
    }

    private func handleTransportError(_ error: RemoteTransportError) {
        if case .disconnected = error { markStale() } else { lastError = display(error) }
    }

    private func markStale() {
        try? transition(.projectionBecameStale)
    }

    private func transition(_ event: PairingEvent) throws {
        try stateMachine.apply(event)
        pairingState = stateMachine.state
    }

    private func persistProjection() {
        try? storage.save(LocalSnapshot(tasks: tasks, draft: draft))
    }

    private func upsertTask(_ task: TaskSummary) {
        if let index = tasks.firstIndex(where: { $0.id == task.id }) {
            tasks[index] = task
        } else {
            tasks.insert(task, at: 0)
        }
    }

    private func makePendingPairing(qr: PairingQRCode) throws -> PendingPairing {
        guard let desktopPublicKey = Base64URL.decode(qr.desktopPublicKey), desktopPublicKey.count == 32 else {
            throw BrokerClientError.invalidQRPayload
        }
        let privateKeyData: Data
        if let demo = environment.demoMaterial?.ios {
            privateKeyData = demo.privateKeyData
        } else {
            privateKeyData = Curve25519.KeyAgreement.PrivateKey().rawRepresentation
        }
        return PendingPairing(pairingID: qr.pairingID, brokerURL: qr.brokerURL, privateKeyData: privateKeyData, desktopPublicKeyData: desktopPublicKey)
    }

    private func makeMaterial(pairingID: String, activation: DeviceActivation, activeCredential: String) throws -> PairKeyMaterial {
        guard
            let pending = pendingPairing,
            pending.pairingID == pairingID,
            !activation.deviceID.isEmpty,
            !activation.peerDeviceID.isEmpty,
            !activeCredential.isEmpty,
            let peerPublicKey = Base64URL.decode(activation.peerPublicKey),
            peerPublicKey.count == 32,
            peerPublicKey == pending.desktopPublicKeyData
        else {
            throw BrokerClientError.invalidResponse
        }
        return PairKeyMaterial(
            pairID: pairingID,
            deviceID: activation.deviceID,
            peerDeviceID: activation.peerDeviceID,
            privateKeyData: pending.privateKeyData,
            peerPublicKeyData: peerPublicKey,
            deviceCredential: Data(activeCredential.utf8),
            brokerURL: pending.brokerURL
        )
    }

    private func refreshBrokerCredential() async throws -> TransportCredential {
        guard let pairingID, let material = try? secretStore.load(), let activeCredential = material.activeCredentialString else {
            throw RemoteTransportError.credentialsExpired
        }
        let response = try await broker.credentials(
            pairingID: pairingID,
            deviceID: material.deviceID,
            activeCredential: activeCredential
        )
        return TransportCredential(
            provider: response.provider,
            sdkAppID: response.sdkAppID,
            providerUserID: response.providerUserID,
            peerProviderUserID: response.peerProviderUserID,
            usersig: response.usersig,
            expiresAt: response.usersigExpiresAt
        )
    }

    private func demoQRCode() -> PairingQRCode {
        let material = environment.demoMaterial!
        return PairingQRCode(brokerURL: URL(string: "https://demo.invalid")!, pairingID: material.ios.pairID, claimSecret: "DEMO-PAIR", desktopPublicKey: Base64URL.encode(material.ios.peerPublicKeyData), expiresAt: Date().addingTimeInterval(300))
    }

    private func display(_ error: Error) -> String {
        if let localized = error as? LocalizedError, let message = localized.errorDescription { return message }
        return "操作未完成，请稍后重试。"
    }
}

private extension JSONValue {
    var objectValue: [String: JSONValue]? {
        guard case .object(let values) = self else { return nil }
        return values
    }
}
