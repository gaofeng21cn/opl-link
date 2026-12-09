import SwiftUI
import MarkdownUI

/// GFM reading uses a native renderer; wide tables and code scroll independently.
struct MarkdownText: View {
    let text: String
    @ScaledMetric(relativeTo: .body) private var bodySize: CGFloat = 17
    var body: some View {
        Markdown(text)
            .markdownBlockStyle(\.codeBlock) { configuration in
                VStack(alignment: .leading, spacing: 10) {
                    HStack {
                        Text(configuration.language ?? "代码").font(.caption).foregroundStyle(LinkTheme.muted)
                        Spacer()
                        Button { UIPasteboard.general.string = configuration.content } label: { Image(systemName: "doc.on.doc") }
                            .accessibilityLabel("复制代码")
                            .frame(minWidth: 44, minHeight: 44)
                    }
                    ScrollView(.horizontal) {
                        configuration.label.markdownTextStyle { FontFamilyVariant(.monospaced); FontSize(.em(0.85)) }
                            .fixedSize(horizontal: true, vertical: false)
                    }
                }
                .padding(14)
                .background(LinkTheme.inset, in: RoundedRectangle(cornerRadius: 14))
            }
            .markdownBlockStyle(\.table) { configuration in
                ScrollView(.horizontal) { configuration.label.fixedSize(horizontal: true, vertical: false) }
            }
            .markdownTextStyle(\.text) { FontSize(bodySize); ForegroundColor(LinkTheme.ink) }
            .markdownTextStyle(\.link) { ForegroundColor(LinkTheme.accent) }
            .markdownTheme(.gitHub)
            .textSelection(.enabled)
            .frame(maxWidth: .infinity, alignment: .leading)
    }
}
