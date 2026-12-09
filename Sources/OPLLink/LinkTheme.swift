import SwiftUI
import LinkCore

/// One Person Lab Swiss Precision theme tokens, expressed through native iOS controls.
enum LinkTheme {
    static let canvas = adaptive(0xF6F7F9, 0x0C0D10)
    static let sidebar = adaptive(0xF8F8F8, 0x101218)
    static let surface = adaptive(0xFFFFFF, 0x161921)
    static let inset = adaptive(0xF0F0F0, 0x1C202B)
    static let border = adaptive(0xE5E5E5, 0x262B36)
    static let userMessage = adaptive(0xEAF5FC, 0x142233)
    static let accent = adaptive(0x0369A1, 0x38BDF8)
    static let accentFill = adaptive(0x0369A1, 0x0284C7)
    static let onAccent = adaptive(0xFFFFFF, 0xFFFFFF)
    static let attention = adaptive(0xB45309, 0xFBBF24)
    static let attentionSurface = adaptive(0xFFFBEB, 0x2B2212)
    static let danger = adaptive(0xB91C1C, 0xF87171)
    static let dangerSurface = adaptive(0xFEF2F2, 0x2D171A)
    static let verified = adaptive(0x15803D, 0x4ADE80)
    static let ink = adaptive(0x171717, 0xF3F4F6)
    static let muted = adaptive(0x575757, 0xB4BAC8)
    static let secondaryMuted = adaptive(0x737373, 0x8B93A6)
    private static func adaptive(_ light: UInt32, _ dark: UInt32) -> Color {
        Color(UIColor { traits in
            let value = traits.userInterfaceStyle == .dark ? dark : light
            return UIColor(red: CGFloat((value >> 16) & 255) / 255, green: CGFloat((value >> 8) & 255) / 255, blue: CGFloat(value & 255) / 255, alpha: 1)
        })
    }
}

/// Interlocked pill rings (-42 deg) representing One Person Lab / Link.
struct OplBrandMark: View {
    var size: CGFloat = 24
    var color: Color = LinkTheme.accent
    var body: some View {
        let strokeWidth = max(1.9, size * 0.115)
        let ringWidth = size * 0.48
        let ringHeight = size * 0.34
        let spread = size * 0.16
        ZStack {
            RoundedRectangle(cornerRadius: ringHeight / 2, style: .continuous)
                .strokeBorder(LinkTheme.ink, lineWidth: strokeWidth)
                .frame(width: ringWidth, height: ringHeight)
                .offset(x: -spread)
            RoundedRectangle(cornerRadius: ringHeight / 2, style: .continuous)
                .strokeBorder(color, lineWidth: strokeWidth)
                .frame(width: ringWidth, height: ringHeight)
                .offset(x: spread)
        }
        .rotationEffect(.degrees(-42))
        .frame(width: size, height: size)
        .accessibilityHidden(true)
    }
}

struct OplBrandLockup: View {
    var compact: Bool = false
    var body: some View {
        HStack(spacing: 8) {
            OplBrandMark(size: compact ? 20 : 24)
            HStack(alignment: .firstTextBaseline, spacing: 5) {
                Text(compact ? "OPL" : "One Person Lab")
                    .font(.system(size: compact ? 14 : 15, weight: .semibold))
                    .foregroundStyle(LinkTheme.ink)
                Text("/")
                    .font(.system(size: compact ? 13 : 14, weight: .regular))
                    .foregroundStyle(LinkTheme.secondaryMuted)
                Text("Link")
                    .font(.system(size: compact ? 14 : 15, weight: .semibold))
                    .foregroundStyle(LinkTheme.accent)
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("One Person Lab Link")
    }
}

struct RunStatusLabel: View {
    let state: RunState
    var body: some View {
        HStack(spacing: 6) {
            if state == .running { ProgressView().controlSize(.mini).tint(.secondary).accessibilityHidden(true) }
            else { Image(systemName: symbol).accessibilityHidden(true) }
            Text(state.label)
        }
        .foregroundStyle(state == .waiting ? LinkTheme.attention : LinkTheme.muted)
        .accessibilityElement(children: .combine)
    }
    private var symbol: String {
        switch state {
        case .idle: return "checkmark.circle"
        case .running: return "circle.dotted"
        case .waiting: return "hand.raised"
        case .failed: return "exclamationmark.circle"
        case .interrupted: return "stop.circle"
        }
    }
}

struct LinkNavigationContext: ViewModifier {
    let title: String
    let subtitle: String
    @ViewBuilder func body(content: Content) -> some View {
        // Older SDKs cannot type-check navigationSubtitle behind a runtime check.
        #if compiler(>=6.2)
        if #available(iOS 26.0, *) {
            content.navigationTitle(title).navigationSubtitle(subtitle).navigationBarTitleDisplayMode(.inline)
        } else {
            legacyNavigation(content: content)
        }
        #else
        legacyNavigation(content: content)
        #endif
    }
    private func legacyNavigation(content: Content) -> some View {
        content.navigationTitle(title).navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .principal) {
                    VStack(spacing: 3) {
                        Text(title).font(.headline).lineLimit(1)
                        Text(subtitle).font(.caption).foregroundStyle(.secondary).lineLimit(1)
                    }
                }
            }
    }
}
