import SwiftUI
import LinkCore

@main
struct OPLLinkApp: App {
    @State private var model = AppModel()
    @Environment(\.scenePhase) private var scenePhase
    var body: some Scene {
        WindowGroup {
            RootView(model: model)
                .tint(LinkTheme.accent)
                .task { await model.start() }
                .task {
                    while !Task.isCancelled {
                        if scenePhase == .active {
                            await model.sampleTransport()
                            await model.refreshGatewayPresence()
                        }
                        do { try await Task.sleep(for: .seconds(5)) } catch { return }
                    }
                }
                .onOpenURL { url in
                    if url.scheme == "opllink", url.host == "pair" { Task { await model.pair(url.absoluteString) } }
                }
                .onChange(of: scenePhase) { old, new in
                    if new == .background { model.suspend() }
                    if old != .active, new == .active { Task { await model.handleForegroundActive() } }
                }
        }
    }
}
