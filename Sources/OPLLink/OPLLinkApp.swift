import SwiftUI
import UIKit
import LinkCore

@MainActor
final class PushTokenRelay {
    static let shared = PushTokenRelay()
    private(set) var tokenHex: String?
    var onToken: ((String) -> Void)?

    func update(_ hex: String) {
        tokenHex = hex
        onToken?(hex)
    }
}

final class LinkAppDelegate: NSObject, UIApplicationDelegate {
    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        let hex = deviceToken.map { String(format: "%02x", $0) }.joined()
        Task { @MainActor in PushTokenRelay.shared.update(hex) }
    }
}

@main
struct OPLLinkApp: App {
    @UIApplicationDelegateAdaptor(LinkAppDelegate.self) private var appDelegate
    @State private var model = AppModel()
    @AppStorage("opl.link.appearance") private var appearanceMode = "system"
    @Environment(\.scenePhase) private var scenePhase
    private var preferredScheme: ColorScheme? {
        switch appearanceMode {
        case "light": return .light
        case "dark": return .dark
        default: return nil
        }
    }
    var body: some Scene {
        WindowGroup {
            RootView(model: model)
                .tint(LinkTheme.accent)
                .preferredColorScheme(preferredScheme)
                .task {
                    PushTokenRelay.shared.onToken = { hex in
                        Task { await model.registerPushToken(hex) }
                    }
                    if let existing = PushTokenRelay.shared.tokenHex {
                        Task { await model.registerPushToken(existing) }
                    }
                    await model.start()
                }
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
                    if url.scheme?.lowercased() == "opllink", url.host == "pair" || url.host == "push-bind" {
                        Task { await model.pair(url.absoluteString) }
                    }
                }
                .onChange(of: scenePhase) { old, new in
                    if new == .background { model.suspend() }
                    if old != .active, new == .active { Task { await model.handleForegroundActive() } }
                }
        }
    }
}
