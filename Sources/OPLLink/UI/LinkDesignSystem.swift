import SwiftUI
import UIKit

enum LinkTheme {
    static let accent = Color(uiColor: .linkDynamic(
        light: (0.00, 0.43, 0.40),
        dark: (0.34, 0.88, 0.81)
    ))
    static let accentStrong = Color(uiColor: .linkDynamic(
        light: (0.00, 0.30, 0.29),
        dark: (0.22, 0.72, 0.67)
    ))
    static let canvas = Color(uiColor: .linkDynamic(
        light: (0.95, 0.97, 0.96),
        dark: (0.025, 0.045, 0.048)
    ))
    static let surface = Color(uiColor: .linkDynamic(
        light: (1.00, 1.00, 1.00),
        dark: (0.070, 0.105, 0.110)
    ))
    static let surfaceMuted = Color(uiColor: .linkDynamic(
        light: (0.91, 0.94, 0.93),
        dark: (0.105, 0.155, 0.160)
    ))
    static let hairline = Color(uiColor: .separator).opacity(0.45)
    static let positive = Color(uiColor: .linkDynamic(
        light: (0.06, 0.48, 0.32),
        dark: (0.32, 0.82, 0.57)
    ))
    static let attention = Color(uiColor: .linkDynamic(
        light: (0.72, 0.38, 0.00),
        dark: (1.00, 0.69, 0.30)
    ))
    static let danger = Color(uiColor: .systemRed)
    static let neutral = Color.secondary

    static let cornerRadius: CGFloat = 8
    static let pagePadding: CGFloat = 20
    static let sectionSpacing: CGFloat = 16
}

private extension UIColor {
    static func linkDynamic(
        light: (CGFloat, CGFloat, CGFloat),
        dark: (CGFloat, CGFloat, CGFloat)
    ) -> UIColor {
        UIColor { traits in
            let value = traits.userInterfaceStyle == .dark ? dark : light
            return UIColor(red: value.0, green: value.1, blue: value.2, alpha: 1)
        }
    }
}

enum LinkTone {
    case accent
    case positive
    case attention
    case neutral

    var color: Color {
        switch self {
        case .accent: return LinkTheme.accent
        case .positive: return LinkTheme.positive
        case .attention: return LinkTheme.attention
        case .neutral: return LinkTheme.neutral
        }
    }
}

extension PairingState {
    var linkTone: LinkTone {
        switch self {
        case .pairedReady: return .positive
        case .pairedSyncing, .claiming, .provisioningTransport: return .accent
        case .awaitingDesktopConfirmation, .pairedDesktopUnavailable, .staleProjection, .capacityUnavailable:
            return .attention
        default: return .neutral
        }
    }

    var linkSymbol: String {
        switch self {
        case .pairedReady: return "checkmark.circle.fill"
        case .pairedSyncing, .claiming, .provisioningTransport: return "arrow.triangle.2.circlepath"
        case .awaitingDesktopConfirmation: return "checkmark.shield"
        case .pairedDesktopUnavailable: return "desktopcomputer.trianglebadge.exclamationmark"
        case .staleProjection: return "clock.badge.exclamationmark"
        case .readyToScan: return "qrcode.viewfinder"
        case .revoking, .revoked: return "link.badge.minus"
        case .inviteRequired, .inviteRejected, .capacityUnavailable: return "link"
        }
    }
}

extension ConversationStatus {
    var linkTone: LinkTone {
        switch self {
        case .running: return .accent
        case .waitingForUser: return .attention
        case .completed: return .positive
        case .failed: return .attention
        case .queued, .stopped, .unknown: return .neutral
        }
    }

    var linkSymbol: String {
        switch self {
        case .queued: return "clock"
        case .running: return "sparkles"
        case .waitingForUser: return "hand.raised.fill"
        case .completed: return "checkmark"
        case .failed: return "exclamationmark"
        case .stopped: return "stop.fill"
        case .unknown: return "questionmark"
        }
    }
}

struct LinkBrandMark: View {
    var size: CGFloat = 44

    var body: some View {
        ZStack {
            RoundedRectangle(cornerRadius: LinkTheme.cornerRadius, style: .continuous)
                .fill(LinkTheme.accentStrong)
            Text("OPL")
                .font(.system(size: size * 0.28, weight: .black, design: .rounded))
                .foregroundStyle(.white)
                .lineLimit(1)
                .minimumScaleFactor(0.8)
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
    }
}

struct LinkIconTile: View {
    let systemImage: String
    var tone: LinkTone = .accent
    var size: CGFloat = 36

    var body: some View {
        Image(systemName: systemImage)
            .font(.system(size: size * 0.42, weight: .semibold))
            .foregroundStyle(tone.color)
            .frame(width: size, height: size)
            .background(tone.color.opacity(0.12), in: RoundedRectangle(cornerRadius: LinkTheme.cornerRadius, style: .continuous))
            .accessibilityHidden(true)
    }
}

struct LinkStatusPill: View {
    let title: String
    let systemImage: String
    var tone: LinkTone = .neutral

    private var label: some View {
        Label(title, systemImage: systemImage)
            .font(.caption.weight(.semibold))
            .foregroundStyle(tone.color)
            .lineLimit(1)
            .padding(.horizontal, 10)
            .padding(.vertical, 7)
    }

    @ViewBuilder
    var body: some View {
        if #available(iOS 26.0, *) {
            label
                .glassEffect(.regular.tint(tone.color.opacity(0.14)), in: .capsule)
        } else {
            label
                .background(tone.color.opacity(0.10), in: Capsule())
                .overlay(Capsule().stroke(tone.color.opacity(0.18), lineWidth: 1))
        }
    }
}

struct LinkSurface<Content: View>: View {
    private let content: Content
    var padding: CGFloat = 16

    init(padding: CGFloat = 16, @ViewBuilder content: () -> Content) {
        self.padding = padding
        self.content = content()
    }

    var body: some View {
        content
            .padding(padding)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(LinkTheme.surface, in: RoundedRectangle(cornerRadius: LinkTheme.cornerRadius, style: .continuous))
            .overlay {
                RoundedRectangle(cornerRadius: LinkTheme.cornerRadius, style: .continuous)
                    .stroke(LinkTheme.hairline, lineWidth: 1)
            }
    }
}

struct LinkSectionLabel: View {
    let title: String
    var detail: String?

    var body: some View {
        HStack(alignment: .firstTextBaseline) {
            Text(title)
                .font(.headline)
                .foregroundStyle(.primary)
            Spacer(minLength: 8)
            if let detail {
                Text(detail)
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
        }
        .textCase(nil)
    }
}

struct LinkGlassActionGroup<Content: View>: View {
    private let content: Content

    init(@ViewBuilder content: () -> Content) {
        self.content = content()
    }

    @ViewBuilder
    var body: some View {
        if #available(iOS 26.0, *) {
            GlassEffectContainer(spacing: 10) {
                content
            }
        } else {
            content
        }
    }
}

private struct LinkPrimaryActionModifier: ViewModifier {
    @ViewBuilder
    func body(content: Content) -> some View {
        if #available(iOS 26.0, *) {
            content
                .buttonStyle(.glassProminent)
                .tint(LinkTheme.accentStrong)
        } else {
            content
                .buttonStyle(.borderedProminent)
                .tint(LinkTheme.accentStrong)
        }
    }
}

private struct LinkSecondaryActionModifier: ViewModifier {
    @ViewBuilder
    func body(content: Content) -> some View {
        if #available(iOS 26.0, *) {
            content
                .buttonStyle(.glass)
                .tint(LinkTheme.accent)
        } else {
            content
                .buttonStyle(.bordered)
                .tint(LinkTheme.accentStrong)
        }
    }
}

private struct LinkInputSurfaceModifier: ViewModifier {
    @ViewBuilder
    func body(content: Content) -> some View {
        if #available(iOS 26.0, *) {
            content
                .padding(.horizontal, 12)
                .padding(.vertical, 10)
                .glassEffect(.regular.interactive(), in: .rect(cornerRadius: LinkTheme.cornerRadius))
        } else {
            content
                .padding(.horizontal, 12)
                .padding(.vertical, 10)
                .background(.thinMaterial, in: RoundedRectangle(cornerRadius: LinkTheme.cornerRadius, style: .continuous))
                .overlay {
                    RoundedRectangle(cornerRadius: LinkTheme.cornerRadius, style: .continuous)
                        .stroke(LinkTheme.hairline, lineWidth: 1)
                }
        }
    }
}

extension View {
    func linkPrimaryAction() -> some View {
        modifier(LinkPrimaryActionModifier())
    }

    func linkSecondaryAction() -> some View {
        modifier(LinkSecondaryActionModifier())
    }

    func linkInputSurface() -> some View {
        modifier(LinkInputSurfaceModifier())
    }

    func linkPageBackground() -> some View {
        background(LinkTheme.canvas.ignoresSafeArea())
    }
}
