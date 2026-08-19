import Foundation
import Observation
import CryptoKit

enum CanonicalRefreshResult: Equatable, Sendable {
    case newData
    case noData
    case failed
}

@MainActor
@Observable
final class LinkAppModel {
    private let environment: AppEnvironment
    private var broker: PairingBroker
    private let secretStore: PairSecretStore
    private let storage: ProtectedAppStorage
    private let transportFactory: (PairKeyMaterial, @escaping () async throws -> TransportCredential) -> RemoteTransport
    private let contentLock: ReleaseContentLock?
    private var pushCoordinator: PushSignalCoordinator?
    private let deviceID: String

    private var stateMachine: PairingStateMachine
    private var session: RemoteSession?
    private var pairingID: String?
    private var authorizationToken: String?
    private var pendingPairing: PendingPairingRecord?
    private var streamingTurns: [String: StreamingTurn] = [:]
    private var started = false
    private var lifecycleTask: Task<Void, Never>?
    private var canonicalRefreshTask: Task<CanonicalRefreshResult, Never>?
    private var pushToken: Data?
    private var activePushRecipientID: String?
    private var registeredPushRecipientID: String?
    private var localRevocationInFlight = false
    private var peerRevocationPending = false

    var pairingState: PairingState
    var conversations: [ConversationSummary] = []
    var selectedConversationID: String?
    var messages: [String: [ConversationMessage]] = [:]
    var approvals: [String: ApprovalRequest] = [:]
    var draft: String = ""
    var authenticationString: String?
    var deviceLabel: String = "我的 iPhone"
    var lastError: String?
    var isBusy = false
    var lastSyncAt: Date?
    var notificationsDenied = false

    init(environment: AppEnvironment) {
        self.environment = environment
        self.broker = environment.broker
        self.secretStore = environment.secretStore
        self.storage = environment.protectedStorage
        self.transportFactory = environment.transportFactory
        self.contentLock = environment.contentLock
        self.pushCoordinator = environment.pushCoordinator
        self.deviceID = "ios-\(UUID().uuidString.lowercased())"
        self.pushToken = environment.pushCoordinator?.deviceToken
        self.stateMachine = PairingStateMachine()
        self.pairingState = .inviteRequired

        if environment.resetLocalState {
            try? secretStore.clear()
            try? storage.clear()
        } else if let snapshot = try? storage.load() {
            conversations = snapshot.conversations
            messages = snapshot.messages
            approvals = snapshot.approvals
            draft = snapshot.draft
        }
        if !environment.resetLocalState, let material = try? secretStore.load() {
            pairingID = material.pairID
            if let route = material.brokerURL, let routeBroker = broker as? BrokerClientFromQR {
                try? routeBroker.restore(route: route)
            }
            let hasPendingRevocation = material.pendingRevocationReceipt != nil
                || material.pendingRevocationIdempotencyKey != nil
                || material.pendingPushDeletionOperation != nil
            let state: PairingState = hasPendingRevocation ? .revoking : .pairedDesktopUnavailable
            stateMachine = PairingStateMachine(state: state)
            pairingState = state
        } else if !environment.resetLocalState,
                  let pending = try? secretStore.loadPending(),
                  pending.expiresAt > Date() {
            pairingID = pending.pairingID
            authorizationToken = pending.authorizationToken
            authenticationString = pending.authenticationString
            pendingPairing = pending
            if let routeBroker = broker as? BrokerClientFromQR {
                try? routeBroker.restore(route: pending.brokerURL)
            }
            let state: PairingState = pending.authorizationToken != nil && pending.authenticationString != nil
                ? .awaitingDesktopConfirmation
                : .readyToScan
            stateMachine = PairingStateMachine(state: state)
            pairingState = state
        } else if !environment.resetLocalState {
            try? secretStore.clearPending()
        }

        bindPushCoordinator()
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

    private struct PendingPairingKeys {
        let brokerURL: URL
        let privateKeyData: Data
        let desktopPublicKeyData: Data
    }

    private struct StreamingTurn {
        let turnID: String
        let messageID: String
    }

    private static let terminalPendingPairingStates: Set<String> = [
        "expired",
        "failed_claim",
        "claim_failed",
        "revoked",
    ]

    private static let terminalPendingPairingErrorCodes: Set<String> = [
        "pairing_expired",
        "pair_revoked",
        "claim_attempts_exhausted",
        "failed_claim",
        "claim_failed",
        "claim_invalid",
    ]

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
        if let lifecycleTask {
            await lifecycleTask.value
            return
        }
        guard !started else { return }
        started = true
        let task = Task { @MainActor [weak self] in
            guard let self else { return }
            await self.startImpl()
        }
        lifecycleTask = task
        await task.value
        lifecycleTask = nil
    }

    private func startImpl() async {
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
        guard !environment.resetLocalState else { return }
        if await resumePendingRevocationIfNeeded() { return }
        if pairingState == .awaitingDesktopConfirmation {
            await completeDesktopConfirmation()
            return
        }
        guard (try? secretStore.load()) != nil, isPaired else { return }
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
        guard pairingState == .readyToScan, !isBusy else { return }
        guard let lock = contentLock else {
            lastError = "此版本缺少有效的发布配置，无法建立配对。"
            return
        }
        isBusy = true
        defer { isBusy = false }
        do {
            var qr: PairingQRCode
            let pendingKeys: PendingPairingKeys
            let claimedDeviceID: String
            let pending: PendingPairingRecord
            let canonicalMetadata: CohortMetadata

            if let existing = pendingPairing,
               (existing.authorizationToken == nil || existing.authenticationString == nil),
               !existing.claimSecret.isEmpty {
                guard existing.expiresAt > Date() else {
                    clearPendingPairing(lastError: "配对已过期，请重新获取邀请并扫码。")
                    return
                }
                guard lock.matches(existing.metadata, serviceOrigin: existing.brokerURL) else {
                    throw BrokerClientError.metadataMismatch
                }
                let currentMetadata = try await broker.readMetadata(serviceURL: existing.brokerURL)
                guard currentMetadata == existing.metadata else {
                    throw BrokerClientError.metadataMismatch
                }
                qr = try pendingQRCode(from: existing)
                canonicalMetadata = existing.metadata
                pendingKeys = PendingPairingKeys(
                    brokerURL: existing.brokerURL,
                    privateKeyData: existing.privateKeyData,
                    desktopPublicKeyData: existing.desktopPublicKeyData
                )
                claimedDeviceID = existing.deviceID
                pending = existing
            } else {
                if environment.mode != .production && rawCode.trimmingCharacters(in: .whitespacesAndNewlines).uppercased() == "DEMO-PAIR" {
                    qr = demoQRCode()
                } else if let manualCode = PairingQRCode.normalizeManualCode(rawCode) {
                    qr = try await broker.resolveManualCode(manualCode)
                } else {
                    qr = try PairingQRCode(rawPayload: rawCode)
                }
                try qr.validate()
                let currentMetadata = try await broker.readMetadata(serviceURL: qr.serviceURL)
                if let advertisedMetadata = qr.metadata, advertisedMetadata != currentMetadata {
                    throw BrokerClientError.metadataMismatch
                }
                canonicalMetadata = currentMetadata
                qr = qr.withMetadata(currentMetadata)
                try qr.validate()
                guard lock.matches(currentMetadata, serviceOrigin: qr.serviceURL) else {
                    throw BrokerClientError.metadataMismatch
                }
                pendingKeys = try makePendingPairingKeys(qr: qr)
                claimedDeviceID = environment.demoMaterial?.ios.deviceID ?? deviceID
                pending = PendingPairingRecord(
                    operationID: UUID().uuidString,
                    idempotencyKey: UUID().uuidString,
                    pairingID: qr.pairingID,
                    brokerURL: pendingKeys.brokerURL,
                    claimSecret: qr.claimSecret,
                    deviceID: claimedDeviceID,
                    privateKeyData: pendingKeys.privateKeyData,
                    desktopPublicKeyData: pendingKeys.desktopPublicKeyData,
                    authorizationToken: nil,
                    authenticationString: nil,
                    expiresAt: qr.expiresAt,
                    metadata: canonicalMetadata
                )
            }

            try transition(.beginClaim)
            if pendingPairing?.operationID != pending.operationID {
                try secretStore.savePending(pending)
                pendingPairing = pending
            }
            let iosPublicKey = Base64URL.encode(try Curve25519.KeyAgreement.PrivateKey(rawRepresentation: pendingKeys.privateKeyData).publicKey.rawRepresentation)
            let response = try await broker.claim(
                qr: qr,
                iosDeviceID: claimedDeviceID,
                iosDeviceLabel: deviceLabel,
                iosPublicKey: iosPublicKey,
                idempotencyKey: pending.idempotencyKey
            )
            let responseMetadata = response.metadata ?? canonicalMetadata
            guard response.protocolVersion == EncryptedEnvelope.protocolVersion,
                  response.pairingID == qr.pairingID,
                  response.state == "awaiting_desktop_confirmation",
                  !response.iosClaimToken.isEmpty,
                  !response.authenticationString.isEmpty,
                  response.expiresAt > Date(),
                  let lock = contentLock,
                  lock.matches(responseMetadata, serviceOrigin: pendingKeys.brokerURL),
                  responseMetadata == canonicalMetadata
            else { throw BrokerClientError.invalidResponse }
            pairingID = response.pairingID
            authorizationToken = response.iosClaimToken
            authenticationString = response.authenticationString
            let confirmedPending = PendingPairingRecord(
                operationID: pending.operationID,
                idempotencyKey: pending.idempotencyKey,
                pairingID: response.pairingID,
                brokerURL: pendingKeys.brokerURL,
                claimSecret: pending.claimSecret,
                deviceID: claimedDeviceID,
                privateKeyData: pendingKeys.privateKeyData,
                desktopPublicKeyData: pendingKeys.desktopPublicKeyData,
                authorizationToken: response.iosClaimToken,
                authenticationString: response.authenticationString,
                expiresAt: response.expiresAt,
                metadata: responseMetadata
            )
            try secretStore.savePending(confirmedPending)
            pendingPairing = confirmedPending
            try transition(.claimAccepted)
            lastError = nil
        } catch {
            if pairingState == .claiming {
                stateMachine = PairingStateMachine(state: .readyToScan)
                pairingState = .readyToScan
            }
            if isTerminalPendingPairingError(error) {
                clearPendingPairing(lastError: pendingPairingTerminalMessage(for: error))
            } else {
                lastError = display(error)
            }
        }
    }

    func completeDesktopConfirmation() async {
        guard pairingState == .awaitingDesktopConfirmation,
              let pairingID,
              let token = authorizationToken,
              let pending = pendingPairing
        else { return }
        isBusy = true
        defer { isBusy = false }
        do {
            guard pending.expiresAt > Date() else {
                clearPendingPairing(lastError: "配对已过期，请重新获取邀请并扫码。")
                return
            }
            let status = try await broker.readPairing(pairingID: pairingID, authorizationToken: token)
            let statusMetadata = status.metadata ?? pending.metadata
            guard status.protocolVersion == EncryptedEnvelope.protocolVersion,
                  status.pairingID == pairingID,
                  status.authenticationString == authenticationString,
                  let lock = contentLock,
                  lock.matches(statusMetadata, serviceOrigin: pending.brokerURL)
            else { throw BrokerClientError.invalidResponse }
            if let expiresAt = status.expiresAt, expiresAt <= Date() {
                clearPendingPairing(lastError: "配对已过期，请重新获取邀请并扫码。")
                return
            }
            guard status.state == "active" else {
                if Self.terminalPendingPairingStates.contains(status.state) {
                    clearPendingPairing(lastError: pendingPairingTerminalMessage(for: status.state))
                } else {
                    lastError = "桌面尚未确认，请在桌面端比较认证短语后重试。"
                }
                return
            }
            guard let activation = status.deviceActivation else { throw BrokerClientError.invalidResponse }
            guard activation.deviceID == pending.deviceID,
                  !activation.peerDeviceID.isEmpty
            else { throw BrokerClientError.invalidResponse }
            guard let activeCredential = authorizationToken, !activeCredential.isEmpty else { throw BrokerClientError.invalidResponse }
            let credential = try await broker.credentials(pairingID: pairingID, deviceID: activation.deviceID, activeCredential: activeCredential)
            let transportCredential = try validatedTransportCredential(credential, fallbackMetadata: pending.metadata, serviceOrigin: pending.brokerURL)
            let material = try makeMaterial(pairingID: pairingID, activation: activation, activeCredential: activeCredential)
            try secretStore.save(material)
            try secretStore.clearPending()
            try transition(.desktopConfirmed)
            pendingPairing = nil
            authorizationToken = nil
            authenticationString = nil
            try await attachSession(material: material, credential: transportCredential)
            try transition(.transportConnected)
            await refreshCanonicalState()
            lastError = nil
        } catch {
            if pairingState == .provisioningTransport { try? transition(.transportUnavailable) }
            if isTerminalPendingPairingError(error) {
                clearPendingPairing(lastError: pendingPairingTerminalMessage(for: error))
            } else {
                lastError = display(error)
            }
        }
    }

    func openConversation(_ conversation: ConversationSummary) async {
        selectedConversationID = conversation.id
        guard canSendCommands else { return }
        await execute(RemoteCommand(actionID: .conversationOpen, canonicalThreadID: conversation.id))
    }

    @discardableResult
    func startConversation(text: String) async -> Bool {
        let text = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return false }
        return await execute(RemoteCommand(actionID: .conversationStart, payload: .object(["text": .string(text)])))
    }

    func sendText(conversationID: String) async {
        let text = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return }
        let sent = await execute(RemoteCommand(actionID: .conversationSendText, canonicalThreadID: conversationID, payload: .object(["text": .string(text)])))
        if sent { saveDraft("") }
    }

    func stopTurn(conversationID: String) async {
        await execute(RemoteCommand(actionID: .conversationTurnStop, canonicalThreadID: conversationID))
    }

    func respondToApproval(conversationID: String, approved: Bool) async {
        guard let approval = approvals[conversationID], approval.impact != .high else { return }
        await execute(RemoteCommand(actionID: .conversationApprovalRespond, canonicalThreadID: conversationID, payload: .object(["approval_id": .string(approval.id), "decision": .string(approved ? "approve" : "reject")])))
    }

    @discardableResult
    func refreshCanonicalState() async -> Bool {
        await refreshCanonicalStateResult() == .newData
    }

    @discardableResult
    func refreshCanonicalStateResult() async -> CanonicalRefreshResult {
        if let canonicalRefreshTask {
            return await canonicalRefreshTask.value
        }
        let task = Task { @MainActor [weak self] in
            guard let self else { return CanonicalRefreshResult.failed }
            return await self.performCanonicalRefresh()
        }
        canonicalRefreshTask = task
        let refreshed = await task.value
        canonicalRefreshTask = nil
        return refreshed
    }

    private func performCanonicalRefresh() async -> CanonicalRefreshResult {
        guard let session, isPaired else { return .noData }
        if pairingState == .pairedReady || pairingState == .staleProjection || pairingState == .pairedDesktopUnavailable {
            try? transition(.refreshStarted)
        }
        let command = RemoteCommand(actionID: .conversationRefresh)
        do {
            let event = try await session.sendAndWait(command)
            guard event.eventType == .conversationDirectorySnapshot,
                  event.completeConversationDirectory != nil
            else {
                try? transition(.canonicalRefreshFailed)
                return .failed
            }
            return .newData
        } catch {
            if case RemoteTransportError.unknownResult = error {
                try? transition(.projectionBecameStale)
            } else {
                try? transition(.canonicalRefreshFailed)
                lastError = display(error)
            }
            return .failed
        }
    }

    func foregrounded() async {
        if let lifecycleTask {
            await lifecycleTask.value
            return
        }
        guard isPaired else { return }
        let task = Task { @MainActor [weak self] in
            guard let self else { return }
            await self.foregroundImpl()
        }
        lifecycleTask = task
        await task.value
        lifecycleTask = nil
    }

    func backgrounded() async {
        guard isPaired else { return }
        await session?.disconnect()
        if pairingState == .pairedReady || pairingState == .pairedSyncing {
            try? transition(.transportUnavailable)
        }
    }

    private func foregroundImpl() async {
        if await resumePendingRevocationIfNeeded() || !isPaired { return }
        do {
            if session == nil || session?.connectionState != .connected {
                try await restoreActiveSession()
            }
            if environment.mode == .production {
                await pushCoordinator?.requestAuthorizationAndRegister()
                notificationsDenied = pushCoordinator?.authorizationDenied ?? false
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

    func renameDevice(_ value: String) async {
        let normalized = value.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !normalized.isEmpty, normalized.count <= 64,
              let pairingID,
              var material = try? secretStore.load(),
              let activeCredential = material.activeCredentialString
        else { return }
        isBusy = true
        defer { isBusy = false }
        do {
            let operation: PendingIdempotencyOperation
            if let saved = material.pendingRenameOperation,
               saved.requestFingerprint == normalized {
                operation = saved
            } else {
                operation = PendingIdempotencyOperation(requestFingerprint: normalized)
                material.pendingRenameOperation = operation
                try secretStore.save(material)
            }
            let response = try await broker.renameDevice(
                pairingID: pairingID,
                deviceID: material.deviceID,
                deviceLabel: normalized,
                authorizationToken: activeCredential,
                idempotencyKey: operation.idempotencyKey
            )
            let materialMetadata = material.contentMetadata
            let responseMetadata = response.metadata ?? materialMetadata
            guard let lock = contentLock,
                  let serviceOrigin = material.serviceOrigin,
                  let responseMetadata,
                  lock.matches(responseMetadata, serviceOrigin: serviceOrigin)
            else { throw BrokerClientError.metadataMismatch }
            deviceLabel = response.deviceLabel
            material.pendingRenameOperation = nil
            try secretStore.save(material)
            lastError = nil
        } catch {
            lastError = display(error)
        }
    }

    func revokePairing() async {
        guard isPaired, !isBusy, let currentPairingID = pairingID else { return }
        guard var material = try? secretStore.load() else {
            lastError = "本地配对凭据不可用，请重新配对。"
            return
        }
        guard let token = material.activeCredentialString else {
            lastError = "本地配对凭据不可用，请重新配对。"
            return
        }
        localRevocationInFlight = true
        peerRevocationPending = false
        isBusy = true
        defer {
            isBusy = false
            localRevocationInFlight = false
        }
        do {
            if pairingState != .revoking { try transition(.revokeStarted) }
            if material.pendingRevocationIdempotencyKey == nil {
                material.pendingRevocationIdempotencyKey = UUID().uuidString
                try secretStore.save(material)
            }
            if peerRevocationPending {
                try await finishRevocation()
                lastError = nil
                return
            }

            let receipt: PendingRevocationReceipt
            if let savedReceipt = material.pendingRevocationReceipt {
                receipt = savedReceipt
            } else {
                let response = try await broker.revoke(
                    pairingID: currentPairingID,
                    authorizationToken: token,
                    idempotencyKey: material.pendingRevocationIdempotencyKey!
                )
                receipt = PendingRevocationReceipt(id: response.revocationReceiptID, token: response.revocationReceiptToken)
                material.pendingRevocationReceipt = receipt
                material.pendingRevocationIdempotencyKey = nil
                material.pendingRevocationPushDeletionCompleted = false
                try secretStore.save(material)
            }

            // Revocation is the security boundary: once the Worker accepts it,
            // refresh must be denied even if provider cleanup is slow or stuck.
            await session?.deactivatePush()
            if peerRevocationPending {
                try await finishRevocation()
                lastError = nil
                return
            }

            try await deletePushRecipientForRevocation(
                pairingID: currentPairingID,
                deviceID: material.deviceID,
                authorizationToken: token,
                material: &material
            )
            registeredPushRecipientID = nil

            if peerRevocationPending {
                try await finishRevocation()
                lastError = nil
                return
            }

            let status = try await broker.readRevocation(receiptID: receipt.id, receiptToken: receipt.token)
            guard status.state == "revoked", status.pairAdmissionReleased, status.desktopConnectorDetached, status.deviceAuthorizationRevoked, status.tokenRenewalDenied else {
                lastError = "撤销仍在进行，Link Service 尚未确认 provider 身份已清理。"
                return
            }
            try await finishRevocation()
            lastError = nil
        } catch {
            lastError = display(error)
        }
    }

    private func deletePushRecipientForRevocation(
        pairingID: String,
        deviceID: String,
        authorizationToken: String,
        material: inout PairKeyMaterial
    ) async throws {
        guard !material.pendingRevocationPushDeletionCompleted else { return }
        let operation: PendingIdempotencyOperation
        if let saved = material.pendingPushDeletionOperation,
           saved.requestFingerprint == deviceID {
            operation = saved
        } else {
            operation = PendingIdempotencyOperation(requestFingerprint: deviceID)
            material.pendingPushDeletionOperation = operation
            try secretStore.save(material)
        }
        try await broker.deletePushRecipient(
            pairingID: pairingID,
            deviceID: deviceID,
            authorizationToken: authorizationToken,
            idempotencyKey: operation.idempotencyKey
        )
        material.pendingPushDeletionOperation = nil
        material.pendingRevocationPushDeletionCompleted = true
        try secretStore.save(material)
    }

    func clearError() { lastError = nil }

    func attachPushCoordinator(_ coordinator: PushSignalCoordinator) {
        guard pushCoordinator !== coordinator else { return }
        pushCoordinator = coordinator
        pushToken = coordinator.deviceToken
        bindPushCoordinator()
    }

    private func bindPushCoordinator() {
        pushCoordinator?.tokenHandler = { [weak self] token in
            Task { @MainActor [weak self] in
                await self?.receivePushToken(token)
            }
        }
        pushCoordinator?.registrationFailureHandler = { [weak self] message in
            Task { @MainActor [weak self] in
                await self?.receivePushRegistrationFailure(message)
            }
        }
        pushCoordinator?.signalHandler = { [weak self] in
            guard let self else { return .noData }
            return await self.handleGenericPushSignal()
        }
    }

    private func establishDemoSession(material: PairKeyMaterial) async throws {
        let credential = TransportCredential(provider: "ably", opaquePayload: "demo-opaque-credential", keyEpoch: 1, expiresAt: Date().addingTimeInterval(3600), pushRecipientID: "demo-push-recipient", metadata: CohortMetadata(lock: .demo))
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
        guard let serviceOrigin = material.serviceOrigin,
              let lock = contentLock,
              let materialMetadata = material.contentMetadata,
              lock.matches(materialMetadata, serviceOrigin: serviceOrigin)
        else { throw BrokerClientError.metadataMismatch }
        pairingID = material.pairID
        if let routeBroker = broker as? BrokerClientFromQR {
            try routeBroker.restore(route: serviceOrigin)
        }
        let response = try await broker.credentials(pairingID: material.pairID, deviceID: material.deviceID, activeCredential: activeCredential)
        let credential = try validatedTransportCredential(response, fallbackMetadata: material.contentMetadata, serviceOrigin: material.serviceOrigin)
        await session?.disconnect()
        session = nil
        try await attachSession(material: material, credential: credential)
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
        guard let material = try? secretStore.load(),
              material.pendingRevocationReceipt != nil
                || material.pendingRevocationIdempotencyKey != nil
                || material.pendingPushDeletionOperation != nil
        else { return false }
        await revokePairing()
        return isPaired
    }

    private func finishRevocation() async throws {
        await session?.disconnect()
        session = nil
        try secretStore.clear()
        try storage.clear()
        conversations = []
        selectedConversationID = nil
        messages = [:]
        approvals = [:]
        streamingTurns = [:]
        draft = ""
        pairingID = nil
        authorizationToken = nil
        pendingPairing = nil
        activePushRecipientID = nil
        registeredPushRecipientID = nil
        peerRevocationPending = false
        try transition(.revokeCompleted)
        try transition(.requireNewInvitation)
    }

    private func attachSession(material: PairKeyMaterial, credential: TransportCredential) async throws {
        guard let lock = contentLock,
              let serviceOrigin = material.serviceOrigin,
              lock.matches(credential.metadata, serviceOrigin: serviceOrigin),
              credential.isUsable
        else { throw BrokerClientError.metadataMismatch }
        activePushRecipientID = nil
        registeredPushRecipientID = nil
        let refreshCredentials: () async throws -> TransportCredential = { [weak self] in
            guard let self else { throw RemoteTransportError.credentialsExpired }
            return try await self.refreshBrokerCredential()
        }
        let session = try RemoteSession(material: material, secretStore: secretStore, transport: transportFactory(material, refreshCredentials))
        session.eventHandler = { [weak self] event in self?.handle(event) }
        session.unavailableHandler = { [weak self] error in self?.handleTransportError(error) }
        session.projectionGapHandler = { [weak self] in self?.markStale() }
        session.revocationRequestedHandler = { [weak self] _ in
            Task { @MainActor [weak self] in
                await self?.handlePeerRevocationRequest()
            }
        }
        session.reconnectedHandler = { [weak self] in
            await self?.refreshCanonicalState()
        }
        session.pushRegistrationHandler = { [weak self] state in
            Task { @MainActor [weak self] in
                await self?.handlePushRegistration(state)
            }
        }
        session.credentialsRefreshedHandler = { [weak self] in
            await self?.refreshCanonicalState()
        }
        try await session.connect(using: credential)
        self.session = session
        if let pushToken {
            await session.setPushToken(pushToken)
            await session.activatePush()
        }
        if environment.mode == .production {
            await pushCoordinator?.requestAuthorizationAndRegister()
            notificationsDenied = pushCoordinator?.authorizationDenied ?? false
        }
    }

    private func receivePushToken(_ token: Data) async {
        pushToken = token
        if let session {
            await session.setPushToken(token)
            await session.activatePush()
        }
    }

    private func receivePushRegistrationFailure(_ message: String) async {
        await session?.setPushRegistrationFailure(message)
    }

    private func handlePushRegistration(_ state: RemotePushRegistrationState) async {
        switch state {
        case .activating:
            break
        case .active(let recipientID):
            guard !recipientID.isEmpty else {
                lastError = "Ably Push 未返回有效设备 ID。"
                return
            }
            activePushRecipientID = recipientID
            await registerOpaquePushRecipientIfNeeded()
        case .inactive:
            activePushRecipientID = nil
            registeredPushRecipientID = nil
        case .unavailable(let message):
            lastError = message
        }
    }

    private func registerOpaquePushRecipientIfNeeded() async {
        guard environment.mode == .production,
              let pairingID,
              var material = try? secretStore.load(),
              let token = material.activeCredentialString,
              let pushRecipientID = activePushRecipientID,
              !pushRecipientID.isEmpty,
              registeredPushRecipientID != pushRecipientID
        else { return }
        do {
            let operation: PendingIdempotencyOperation
            if let saved = material.pendingPushRegistrationOperation,
               saved.requestFingerprint == pushRecipientID {
                operation = saved
            } else {
                operation = PendingIdempotencyOperation(requestFingerprint: pushRecipientID)
                material.pendingPushRegistrationOperation = operation
                try secretStore.save(material)
            }
            let response = try await broker.registerPushRecipient(
                pairingID: pairingID,
                deviceID: material.deviceID,
                pushRecipientID: pushRecipientID,
                authorizationToken: token,
                idempotencyKey: operation.idempotencyKey
            )
            guard response.protocolVersion == EncryptedEnvelope.protocolVersion,
                  response.pairingID == pairingID,
                  response.deviceID == material.deviceID,
                  response.pushRecipientID == pushRecipientID
            else { throw BrokerClientError.invalidResponse }
            material.pendingPushRegistrationOperation = nil
            try secretStore.save(material)
            registeredPushRecipientID = pushRecipientID
        } catch {
            lastError = display(error)
        }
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
        case .conversationDirectorySnapshot:
            guard let decoded = event.completeConversationDirectory else {
                if pairingState == .pairedSyncing { try? transition(.canonicalRefreshFailed) }
                else if pairingState == .pairedReady { markStale() }
                return
            }
            conversations = decoded
            for conversation in decoded {
                if let streaming = streamingTurns[conversation.id], streaming.turnID != conversation.activeTurnID {
                    streamingTurns.removeValue(forKey: conversation.id)
                }
            }
            persistProjection()
            lastSyncAt = Date()
            if pairingState == .pairedSyncing || pairingState == .staleProjection { try? transition(.canonicalRefreshSucceeded) }
        case .conversationSummarySnapshot:
            if let decoded = event.projectedConversationSummary {
                if let streaming = streamingTurns[decoded.id], streaming.turnID != decoded.activeTurnID {
                    streamingTurns.removeValue(forKey: decoded.id)
                }
                upsertConversation(decoded)
                persistProjection()
            }
            lastSyncAt = Date()
        case .conversationSnapshot:
            guard let object = event.payload.objectValue, let threadID = object["thread_id"]?.stringValue else { return }
            if let values = object["messages"], let decoded = try? values.decoded([ConversationMessage].self) {
                var merged = decoded
                if let streaming = streamingTurns[threadID],
                   !merged.contains(where: { $0.id == streaming.messageID }),
                   let previous = messages[threadID]?.first(where: { $0.id == streaming.messageID }) {
                    merged.append(previous)
                }
                messages[threadID] = merged
            }
            if let approvalValue = object["approval"], let approval = try? approvalValue.decoded(ApprovalRequest.self) {
                approvals[threadID] = approval
            } else {
                approvals.removeValue(forKey: threadID)
            }
            persistProjection()
        case .conversationTurnDelta:
            guard
                let object = event.payload.objectValue,
                let threadID = object["thread_id"]?.stringValue,
                let turnID = object["turn_id"]?.stringValue,
                let delta = object["delta"]?.stringValue,
                !delta.isEmpty
            else { return }
            if let activeTurnID = conversations.first(where: { $0.id == threadID })?.activeTurnID,
               activeTurnID != turnID {
                return
            }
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
            if let conversationIndex = conversations.firstIndex(where: { $0.id == threadID }) {
                conversations[conversationIndex].activeTurnID = turnID
                conversations[conversationIndex].status = .running
                conversations[conversationIndex].updatedAt = Date()
            }
            persistProjection()
        case .conversationTurnCompleted, .conversationTurnStopped:
            if let object = event.payload.objectValue,
               let threadID = object["thread_id"]?.stringValue {
                let eventTurnID = object["turn_id"]?.stringValue
                let activeTurnID = conversations.first(where: { $0.id == threadID })?.activeTurnID
                if let activeTurnID {
                    guard eventTurnID == activeTurnID else { return }
                } else if let streaming = streamingTurns[threadID] {
                    guard eventTurnID == streaming.turnID else { return }
                } else {
                    return
                }
                streamingTurns.removeValue(forKey: threadID)
                if let index = conversations.firstIndex(where: { $0.id == threadID }) {
                    conversations[index].status = event.eventType == .conversationTurnStopped ? .stopped : .completed
                    conversations[index].activeTurnID = nil
                    conversations[index].updatedAt = Date()
                    persistProjection()
                }
            }
        case .conversationApprovalRequested:
            guard
                let object = event.payload.objectValue,
                let threadID = object["thread_id"]?.stringValue,
                let approvalValue = object["approval"],
                let approval = try? approvalValue.decoded(ApprovalRequest.self)
            else { return }
            approvals[threadID] = approval
            if let index = conversations.firstIndex(where: { $0.id == threadID }) {
                conversations[index].needsUserAction = true
                conversations[index].updatedAt = Date()
            }
            persistProjection()
        case .conversationApprovalResolved:
            guard let threadID = event.payload.objectValue?["thread_id"]?.stringValue else { return }
            approvals.removeValue(forKey: threadID)
            if let index = conversations.firstIndex(where: { $0.id == threadID }) {
                conversations[index].needsUserAction = false
                conversations[index].updatedAt = Date()
            }
            persistProjection()
        case .actionAccepted, .actionRejected, .desktopHeartbeat, .pairRevoked:
            if event.eventType == .pairRevoked { Task { await handlePeerRevocationRequest() } }
        }
    }

    private func handlePeerRevocationRequest() async {
        guard isPaired else { return }
        guard !localRevocationInFlight else {
            peerRevocationPending = true
            return
        }
        await finishPeerRevocation()
    }

    private func finishPeerRevocation() async {
        guard isPaired else { return }
        isBusy = true
        await session?.deactivatePush()
        if pairingState != .revoking { try? transition(.revokeStarted) }
        do {
            try await finishRevocation()
            lastError = nil
        } catch {
            lastError = display(error)
        }
        isBusy = false
    }

    private func handleGenericPushSignal() async -> PushSignalResult {
        guard isPaired, pairingState != .revoking else { return .noData }
        do {
            if session == nil || session?.connectionState != .connected {
                try await restoreActiveSession()
            }
            switch await refreshCanonicalStateResult() {
            case .newData: return .newData
            case .noData: return .noData
            case .failed: return .failed
            }
        } catch {
            markUnavailableAfterRestoreFailure(error)
            return .failed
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
        try? storage.save(LocalSnapshot(conversations: conversations, messages: messages, approvals: approvals, draft: draft))
    }

    private func upsertConversation(_ conversation: ConversationSummary) {
        if let index = conversations.firstIndex(where: { $0.id == conversation.id }) {
            conversations[index] = conversation
        } else {
            conversations.insert(conversation, at: 0)
        }
    }

    private func makePendingPairingKeys(qr: PairingQRCode) throws -> PendingPairingKeys {
        guard let desktopPublicKey = Base64URL.decode(qr.desktopPublicKey), desktopPublicKey.count == 32 else {
            throw BrokerClientError.invalidQRPayload
        }
        let privateKeyData: Data
        if let demo = environment.demoMaterial?.ios {
            privateKeyData = demo.privateKeyData
        } else {
            privateKeyData = Curve25519.KeyAgreement.PrivateKey().rawRepresentation
        }
        return PendingPairingKeys(brokerURL: qr.brokerURL, privateKeyData: privateKeyData, desktopPublicKeyData: desktopPublicKey)
    }

    private func pendingQRCode(from pending: PendingPairingRecord) throws -> PairingQRCode {
        let qr = PairingQRCode(
            serviceURL: pending.brokerURL,
            pairingID: pending.pairingID,
            claimSecret: pending.claimSecret,
            desktopPublicKey: Base64URL.encode(pending.desktopPublicKeyData),
            expiresAt: pending.expiresAt,
            metadata: pending.metadata
        )
        try qr.validate()
        return qr
    }

    private func makeMaterial(pairingID: String, activation: DeviceActivation, activeCredential: String) throws -> PairKeyMaterial {
        guard
            let pending = pendingPairing,
            pending.pairingID == pairingID,
            activation.deviceID == pending.deviceID,
            !activation.deviceID.isEmpty,
            !activation.peerDeviceID.isEmpty,
            !activeCredential.isEmpty,
            let lock = contentLock,
            lock.matches(pending.metadata, serviceOrigin: pending.brokerURL),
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
            serviceOrigin: pending.brokerURL,
            contentMetadata: pending.metadata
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
        return try validatedTransportCredential(response, fallbackMetadata: material.contentMetadata, serviceOrigin: material.serviceOrigin)
    }

    private func validatedTransportCredential(_ response: BrokerCredentialResponse, fallbackMetadata: CohortMetadata? = nil, serviceOrigin: URL? = nil) throws -> TransportCredential {
        let metadata = response.metadata ?? fallbackMetadata
        guard response.protocolVersion == EncryptedEnvelope.protocolVersion,
              !response.transportProvider.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              !response.transportCredential.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              response.keyEpoch > 0,
              response.credentialExpiresAt > Date(),
              let lock = contentLock,
              let metadata,
              let serviceOrigin = serviceOrigin ?? URL(string: metadata.serviceOrigin),
              lock.matches(metadata, serviceOrigin: serviceOrigin)
        else { throw BrokerClientError.invalidResponse }
        return TransportCredential(
            provider: response.transportProvider,
            opaquePayload: response.transportCredential,
            keyEpoch: response.keyEpoch,
            expiresAt: response.credentialExpiresAt,
            pushRecipientID: response.pushRecipientID,
            metadata: metadata
        )
    }

    private func clearPendingPairing(lastError: String) {
        try? secretStore.clearPending()
        pendingPairing = nil
        pairingID = nil
        authorizationToken = nil
        authenticationString = nil
        if pairingState != .inviteRequired {
            try? transition(.requireNewInvitation)
        }
        self.lastError = lastError
    }

    private func isTerminalPendingPairingError(_ error: Error) -> Bool {
        switch error {
        case BrokerClientError.pairingExpired:
            return true
        case BrokerClientError.http(_, let code):
            return Self.terminalPendingPairingErrorCodes.contains(code)
        default:
            return false
        }
    }

    private func pendingPairingTerminalMessage(for state: String) -> String {
        switch state {
        case "expired", "pairing_expired":
            return "配对已过期，请重新获取邀请并扫码。"
        case "failed_claim", "claim_failed", "claim_attempts_exhausted", "claim_invalid":
            return "配对请求已失效，请重新获取邀请并扫码。"
        default:
            return "配对已撤销，请重新获取邀请并扫码。"
        }
    }

    private func pendingPairingTerminalMessage(for error: Error) -> String {
        if case BrokerClientError.http(_, let code) = error {
            return pendingPairingTerminalMessage(for: code)
        }
        return pendingPairingTerminalMessage(for: "expired")
    }

    private func demoQRCode() -> PairingQRCode {
        let material = environment.demoMaterial!
        return PairingQRCode(serviceURL: URL(string: "https://demo.invalid")!, pairingID: material.ios.pairID, claimSecret: "DEMO-PAIR", desktopPublicKey: Base64URL.encode(material.ios.peerPublicKeyData), expiresAt: Date().addingTimeInterval(300), metadata: CohortMetadata(lock: .demo))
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
