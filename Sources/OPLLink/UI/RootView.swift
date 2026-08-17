import SwiftUI

enum LinkTab: Hashable {
    case conversations
    case settings
}

struct RootView: View {
    let model: LinkAppModel

    var body: some View {
        Group {
            if model.isPaired {
                PairedShellView(model: model)
            } else {
                PairingFlowView(model: model)
            }
        }
        .tint(LinkTheme.accent)
        .linkPageBackground()
        .alert("OPL Link", isPresented: Binding(
            get: { model.lastError != nil },
            set: { if !$0 { model.clearError() } }
        )) {
            Button("知道了") { model.clearError() }
        } message: {
            Text(model.lastError ?? "")
        }
    }
}

struct PairedShellView: View {
    let model: LinkAppModel
    @State private var selectedTab: LinkTab = .conversations

    var body: some View {
        TabView(selection: $selectedTab) {
            NavigationStack {
                ConversationListView(model: model)
            }
            .tabItem { Label("对话", systemImage: "bubble.left.and.bubble.right.fill") }
            .tag(LinkTab.conversations)

            NavigationStack {
                SettingsView(model: model)
            }
            .tabItem { Label("设置", systemImage: "gearshape") }
            .tag(LinkTab.settings)
        }
        .accessibilityIdentifier("pairedShell")
    }
}

#Preview("邀请入口") {
    RootView(model: AppEnvironment.live(arguments: []).makeModel())
}
