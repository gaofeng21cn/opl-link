#if os(macOS)
import AppKit
import OPLMacMenuBarKit
import SwiftUI

final class MenuBarAppDelegate: NSObject, NSApplicationDelegate {
    weak var store: MenuBarStore?

    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApp.setActivationPolicy(.accessory)
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        Task { @MainActor in
            store?.showMenuBarIcon()
        }
        return true
    }

    func application(_ application: NSApplication, open urls: [URL]) {
        if urls.contains(where: { $0.scheme == "opllink-menubar" }) {
            Task { @MainActor in
                store?.showMenuBarIcon()
            }
        }
    }

    func applicationWillTerminate(_ notification: Notification) {
        Task { @MainActor in
            store?.stop()
        }
    }
}

@main
@MainActor
struct OPLLinkMenuBarApp: App {
    @NSApplicationDelegateAdaptor(MenuBarAppDelegate.self) private var delegate
    @StateObject private var store: MenuBarStore
    @StateObject private var updater = AppUpdater()

    init() {
        let store = MenuBarStore()
        _store = StateObject(wrappedValue: store)
        delegate.store = store
        store.start()
    }

    var body: some Scene {
        MenuBarExtra(
            isInserted: Binding(
                get: { store.shouldInsertMenuBarItem },
                set: { inserted in
                    if inserted { store.showMenuBarIcon() }
                    else { store.hideMenuBarIcon() }
                }
            )
        ) {
            MenuBarPanelView(store: store, updater: updater)
                .oplMenuBarSurface()
        } label: {
            OPLMenuBarBadgedLabel(hasUpdate: updater.hasAvailableUpdate) {
                HStack(spacing: 4) {
                    Image(nsImage: MenuBarIconRenderer.render(mode: store.visualMode))
                    if store.visualMode == .appAndLinkActive && store.runningCount > 0 {
                        Text("\(store.runningCount)")
                            .font(.caption.monospacedDigit())
                    }
                }
            }
            .accessibilityLabel(updater.tooltip(base: store.toolTipText))
        }
        .menuBarExtraStyle(.window)
    }
}
#endif
