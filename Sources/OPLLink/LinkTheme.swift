import SwiftUI
import LinkCore

/// DSH Go's restrained reading hierarchy, expressed through native iOS controls.
enum LinkTheme {
    static let canvas = adaptive(0xF3F5FA, 0x1C2028)
    static let surface = adaptive(0xFFFFFF, 0x272C36)
    static let inset = adaptive(0xE9EDF4, 0x222731)
    static let userMessage = adaptive(0xE5EBF6, 0x2C3548)
    static let accent = adaptive(0x4C65AD, 0xA2BAF2)
    static let onAccent = adaptive(0xFFFFFF, 0x17233B)
    static let attention = adaptive(0x946013, 0xE7B768)
    static let attentionSurface = adaptive(0xFAF0DD, 0x393226)
    static let ink = Color(uiColor: .label)
    static let muted = adaptive(0x5E6572, 0xB5BDCA)
    private static func adaptive(_ light: UInt32, _ dark: UInt32) -> Color {
        Color(UIColor { traits in
            let value = traits.userInterfaceStyle == .dark ? dark : light
            return UIColor(red: CGFloat((value >> 16) & 255) / 255, green: CGFloat((value >> 8) & 255) / 255, blue: CGFloat(value & 255) / 255, alpha: 1)
        })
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
