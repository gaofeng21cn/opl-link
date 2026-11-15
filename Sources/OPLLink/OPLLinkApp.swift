import SwiftUI
import LinkCore

@main
struct OPLLinkApp: App {
    @State private var model = AppModel()
    @Environment(\.scenePhase) private var scenePhase
    var body: some Scene {
        WindowGroup {
            RootView(model: model)
                .tint(.primary)
                .task { await model.start() }
                .onOpenURL { url in
                    if url.scheme == "opllink", url.host == "pair" { Task { await model.pair(url.absoluteString) } }
                }
                .onChange(of: scenePhase) { old, new in
                    if new == .background { model.suspend() }
                    if old == .background, new == .active { Task { await model.resume() } }
                }
        }
    }
}
