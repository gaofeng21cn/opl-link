import SwiftUI

@main
struct OPLLinkApp: App {
    @Environment(\.scenePhase) private var scenePhase
    @State private var model: LinkAppModel

    init() {
        _model = State(initialValue: AppEnvironment.live().makeModel())
    }

    var body: some Scene {
        WindowGroup {
            RootView(model: model)
                .task { await model.start() }
                .onChange(of: scenePhase) { _, phase in
                    guard phase == .active else { return }
                    Task { await model.foregrounded() }
                }
        }
    }
}
