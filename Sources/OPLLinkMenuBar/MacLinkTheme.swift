#if os(macOS)
import AppKit
import SwiftUI

/// Neutral surface hierarchy for the macOS menu bar popover, matching DESIGN.md (no green emphasis).
enum MacLinkTheme {
    static let canvas = adaptive(0xF3F5FA, 0x1C2028)
    static let surface = adaptive(0xFFFFFF, 0x272C36)
    static let inset = adaptive(0xE9EDF4, 0x222731)
    static let accent = adaptive(0x4C65AD, 0xA2BAF2)
    static let onAccent = adaptive(0xFFFFFF, 0x17233B)
    static let attention = adaptive(0x946013, 0xE7B768)
    static let attentionSurface = adaptive(0xFAF0DD, 0x393226)
    static let muted = adaptive(0x5E6572, 0xB5BDCA)
    static let border = Color.primary.opacity(0.08)

    private static func adaptive(_ light: UInt32, _ dark: UInt32) -> Color {
        Color(NSColor(name: nil) { appearance in
            let isDark = appearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua
            let value = isDark ? dark : light
            return NSColor(
                srgbRed: CGFloat((value >> 16) & 255) / 255,
                green: CGFloat((value >> 8) & 255) / 255,
                blue: CGFloat(value & 255) / 255,
                alpha: 1
            )
        })
    }
}

struct MenuBarCard<Content: View>: View {
    var highlight: Bool = false
    @ViewBuilder var content: () -> Content

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            content()
        }
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(
            RoundedRectangle(cornerRadius: 12, style: .continuous)
                .fill(highlight ? MacLinkTheme.attentionSurface : MacLinkTheme.surface)
        )
        .overlay(
            RoundedRectangle(cornerRadius: 12, style: .continuous)
                .strokeBorder(MacLinkTheme.border, lineWidth: 0.75)
        )
    }
}
#endif
