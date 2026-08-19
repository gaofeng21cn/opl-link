import SwiftUI

@main
struct OPLLinkApp: App {
    @UIApplicationDelegateAdaptor(OPLLinkAppDelegate.self) private var appDelegate
    @Environment(\.scenePhase) private var scenePhase
    @State private var model: LinkAppModel

    init() {
        _model = State(initialValue: AppEnvironment.live().makeModel())
    }

    var body: some Scene {
        WindowGroup {
            RootView(model: model)
                .task {
                    model.attachPushCoordinator(appDelegate.pushCoordinator)
                    await model.start()
                }
                .onChange(of: scenePhase) { _, phase in
                    switch phase {
                    case .active:
                        Task { await model.foregrounded() }
                    case .background:
                        Task { await model.backgrounded() }
                    default:
                        break
                    }
                }
        }
    }
}
