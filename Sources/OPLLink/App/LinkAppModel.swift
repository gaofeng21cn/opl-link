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
    private var pendingRevocationReceipt: (id: String, token: String)?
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
            stateMachine = PairingStateMachine(state: .pairedDesktopUnavailable)
            pairingState = .pairedDesktopUnavailable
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
        let privateKeyData: Data
        let desktopPublicKeyData: Data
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
        guard selectedTaskID != nil else { return }
        await execute(RemoteCommand(actionID: .turnStop))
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
        await refreshCanonicalState()
    }

    func saveDraft(_ value: String) {
        draft = value
        persistProjection()
    }

    func revokePairing() async {
        guard isPaired, let currentPairingID = pairingID else { return }
        guard let material = try? secretStore.load() else {
            lastError = "本地配对凭据不可用，请重新配对。"
            return
        }
        guard let token = material.activeCredentialString else {
            lastError = "本地配对凭据不可用，请重新配对。"
            return
        }
        do {
            try transition(.revokeStarted)
            isBusy = true
            let response = try await broker.revoke(pairingID: currentPairingID, authorizationToken: token)
            pendingRevocationReceipt = (response.revocationReceiptID, response.revocationReceiptToken)
            let status = try await broker.readRevocation(receiptID: response.revocationReceiptID, receiptToken: response.revocationReceiptToken)
            guard status.state == "revoked", status.seatReleased, status.desktopProviderIdentityAbsent, status.iosProviderIdentityAbsent else {
                lastError = "撤销仍在进行，Cloud 尚未确认 provider 身份已清理。"
                isBusy = false
                return
            }
            await session?.disconnect()
            session = nil
            try secretStore.clear()
            try storage.clear()
            tasks = []
            messages = [:]
            approvals = [:]
            self.pairingID = nil
            authorizationToken = nil
            pendingPairing = nil
            pendingRevocationReceipt = nil
            try transition(.revokeCompleted)
            try transition(.requireNewInvitation)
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
                persistProjection()
            }
            lastSyncAt = Date()
            if pairingState == .pairedSyncing || pairingState == .staleProjection { try? transition(.canonicalRefreshSucceeded) }
        case .taskSnapshot:
            if let value = event.payload.objectValue?["task"], let decoded = try? value.decoded(TaskSummary.self) {
                upsertTask(decoded)
                persistProjection()
            }
            lastSyncAt = Date()
            if pairingState == .pairedSyncing || pairingState == .staleProjection { try? transition(.canonicalRefreshSucceeded) }
        case .threadSnapshot:
            guard let object = event.payload.objectValue, let threadID = object["thread_id"]?.stringValue else { return }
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
            let taskIndex = tasks.firstIndex(where: { $0.id == threadID })
            let isSameTurn = taskIndex.flatMap { tasks[$0].activeTurnID } == turnID
            if isSameTurn, let lastAssistantIndex = threadMessages.lastIndex(where: { $0.role == .assistant }) {
                let previous = threadMessages[lastAssistantIndex]
                threadMessages[lastAssistantIndex] = ConversationMessage(id: previous.id, role: .assistant, text: previous.text + delta, createdAt: previous.createdAt)
            } else {
                threadMessages.append(ConversationMessage(role: .assistant, text: delta))
            }
            messages[threadID] = threadMessages
            if let taskIndex {
                tasks[taskIndex].activeTurnID = turnID
                tasks[taskIndex].status = .running
                tasks[taskIndex].updatedAt = Date()
            }
            persistProjection()
        case .turnCompleted, .turnStopped:
            if let threadID = event.payload.objectValue?["thread_id"]?.stringValue, let index = tasks.firstIndex(where: { $0.id == threadID }) {
                tasks[index].status = event.eventType == .turnStopped ? .stopped : .completed
                tasks[index].activeTurnID = nil
                tasks[index].updatedAt = Date()
                persistProjection()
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
        return PendingPairing(pairingID: qr.pairingID, privateKeyData: privateKeyData, desktopPublicKeyData: desktopPublicKey)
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
            deviceCredential: Data(activeCredential.utf8)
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
