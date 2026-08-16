import Foundation

enum PairingState: String, Codable, CaseIterable, Sendable {
    case inviteRequired = "invite_required"
    case inviteRejected = "invite_rejected"
    case capacityUnavailable = "capacity_unavailable"
    case readyToScan = "ready_to_scan"
    case claiming
    case awaitingDesktopConfirmation = "awaiting_desktop_confirmation"
    case provisioningTransport = "provisioning_transport"
    case pairedDesktopUnavailable = "paired_desktop_unavailable"
    case pairedSyncing = "paired_syncing"
    case pairedReady = "paired_ready"
    case staleProjection = "stale_projection"
    case revoking
    case revoked

    var userTitle: String {
        switch self {
        case .inviteRequired: return "需要邀请"
        case .inviteRejected: return "邀请不可用"
        case .capacityUnavailable: return "暂时无法配对"
        case .readyToScan: return "扫描桌面二维码"
        case .claiming: return "正在请求配对"
        case .awaitingDesktopConfirmation: return "等待桌面确认"
        case .provisioningTransport: return "正在建立连接"
        case .pairedDesktopUnavailable: return "桌面暂时不可达"
        case .pairedSyncing: return "正在同步桌面状态"
        case .pairedReady: return "已连接"
        case .staleProjection: return "显示的是旧状态"
        case .revoking: return "正在撤销配对"
        case .revoked: return "配对已撤销"
        }
    }

    var allowsCommands: Bool { self == .pairedReady }
}

enum PairingEvent: Equatable, Sendable {
    case invitationValidated
    case invitationRejected
    case capacityUnavailable
    case beginClaim
    case claimAccepted
    case desktopConfirmed
    case transportConnected
    case transportUnavailable
    case refreshStarted
    case canonicalRefreshSucceeded
    case canonicalRefreshFailed
    case projectionBecameStale
    case revokeStarted
    case revokeCompleted
    case requireNewInvitation
}

enum PairingTransitionError: Error, Equatable, LocalizedError {
    case invalid(from: PairingState, event: PairingEvent)

    var errorDescription: String? {
        switch self {
        case .invalid(let state, let event):
            return "配对状态 (state.rawValue) 不接受事件 \(event)"
        }
    }
}

struct PairingStateMachine: Equatable, Sendable {
    private(set) var state: PairingState

    init(state: PairingState = .inviteRequired) {
        self.state = state
    }

    mutating func apply(_ event: PairingEvent) throws {
        let next: PairingState?
        switch (state, event) {
        case (.inviteRequired, .invitationValidated): next = .readyToScan
        case (.inviteRequired, .invitationRejected): next = .inviteRejected
        case (.inviteRequired, .capacityUnavailable): next = .capacityUnavailable
        case (.inviteRejected, .invitationValidated): next = .readyToScan
        case (.capacityUnavailable, .invitationValidated): next = .readyToScan
        case (.readyToScan, .beginClaim): next = .claiming
        case (.claiming, .claimAccepted): next = .awaitingDesktopConfirmation
        case (.claiming, .invitationRejected): next = .inviteRejected
        case (.claiming, .capacityUnavailable): next = .capacityUnavailable
        case (.awaitingDesktopConfirmation, .desktopConfirmed): next = .provisioningTransport
        case (.provisioningTransport, .transportConnected): next = .pairedSyncing
        case (.provisioningTransport, .transportUnavailable): next = .pairedDesktopUnavailable
        case (.pairedDesktopUnavailable, .refreshStarted): next = .pairedSyncing
        case (.pairedDesktopUnavailable, .transportConnected): next = .pairedSyncing
        case (.pairedSyncing, .canonicalRefreshSucceeded): next = .pairedReady
        case (.pairedSyncing, .canonicalRefreshFailed): next = .staleProjection
        case (.pairedSyncing, .transportUnavailable): next = .pairedDesktopUnavailable
        case (.pairedReady, .refreshStarted): next = .pairedSyncing
        case (.pairedReady, .projectionBecameStale): next = .staleProjection
        case (.pairedReady, .transportUnavailable): next = .pairedDesktopUnavailable
        case (.staleProjection, .refreshStarted): next = .pairedSyncing
        case (.staleProjection, .transportConnected): next = .pairedSyncing
        case (.inviteRequired, .requireNewInvitation): next = .inviteRequired
        case (.pairedDesktopUnavailable, .requireNewInvitation): next = .inviteRequired
        case (.pairedSyncing, .requireNewInvitation): next = .inviteRequired
        case (.pairedReady, .requireNewInvitation): next = .inviteRequired
        case (.staleProjection, .requireNewInvitation): next = .inviteRequired
        case (.revoked, .requireNewInvitation): next = .inviteRequired
        case (.readyToScan, .requireNewInvitation): next = .inviteRequired
        case (.claiming, .requireNewInvitation): next = .inviteRequired
        case (.awaitingDesktopConfirmation, .requireNewInvitation): next = .inviteRequired
        case (.provisioningTransport, .requireNewInvitation): next = .inviteRequired
        case (_, .revokeStarted) where state != .revoked && state != .revoking:
            next = .revoking
        case (.revoking, .revokeCompleted): next = .revoked
        default: next = nil
        }

        guard let next else { throw PairingTransitionError.invalid(from: state, event: event) }
        state = next
    }
}
