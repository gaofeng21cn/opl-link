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
    @Environment(\.scenePhase) private var scenePhase

    @State private var assetServer: LocalWebAssetServer?
    @State private var bootURL: URL?
    @State private var bootError: String?
    @State private var showPhoneCapabilities = false
    @State private var pushBindNotice: String?
    @State private var bridge = NativeBridge()

    var body: some Scene {
        WindowGroup {
            Group {
                if let bootURL {
                    WebViewHost(bootURL: bootURL, bridge: bridge)
                        .ignoresSafeArea()
                } else if let bootError {
                    ContentUnavailableView {
                        Label("OPL Link 无法启动", systemImage: "exclamationmark.triangle")
                    } description: {
                        Text(bootError)
                    }
                } else {
                    ProgressView("正在加载 OPL Link…")
                }
            }
            .preferHorizontalSystemBarsIfAvailable()
            .task {
                Task.detached(priority: .utility) {
                    LegacyStorageHygiene.sweepDefaultLocations()
                }
                PushTokenRelay.shared.onToken = { hex in
                    bridge.handleAPNsToken(hex)
                }
                if let existing = PushTokenRelay.shared.tokenHex {
                    bridge.handleAPNsToken(existing)
                }
                bridge.onOpenPhoneCapabilities = {
                    showPhoneCapabilities = true
                }
                if bootURL == nil {
                    do {
                        let server = try LocalWebAssetServer()
                        let url = try await server.start()
                        bridge.loopbackPort = server.port
                        assetServer = server
                        bootURL = url
                    } catch {
                        bootError = "未找到内置 WebApp 资源包或本地环回服务启动失败。"
                    }
                }
            }
            .onChange(of: scenePhase) { oldPhase, newPhase in
                if oldPhase != .active && newPhase == .active {
                    bridge.notifyForeground()
                }
            }
            .onOpenURL { url in
                guard url.scheme?.lowercased() == "opllink", url.host == "push-bind" else { return }
                Task {
                    await handlePushBind(url: url)
                }
            }
            .sheet(isPresented: $showPhoneCapabilities) {
                PhoneCapabilitiesSheet { context in
                    bridge.insertComposerContext(context)
                }
            }
            .alert("系统状态通知绑定", isPresented: Binding(
                get: { pushBindNotice != nil },
                set: { if !$0 { pushBindNotice = nil } }
            )) {
                Button("好", role: .cancel) { pushBindNotice = nil }
            } message: {
                Text(pushBindNotice ?? "")
            }
        }
    }

    private func handlePushBind(url: URL) async {
        do {
            let link = try PushBindLink(url.absoluteString)
            guard let token = PushTokenRelay.shared.tokenHex, !token.isEmpty else {
                pushBindNotice = "请先在系统设置开启通知权限，再扫码绑定。"
                return
            }
            var prefs = LocalPreferences.load()
            let deviceID = prefs.resolvedPushDeviceID()
            let key = try PushKeyStore.shared.loadOrCreate()
            let publicKey = Data(key.publicKey.rawRepresentation).base64EncodedString()
            #if DEBUG
            let sandbox = true
            #else
            let sandbox = false
            #endif
            let result = try await PushBindClient().complete(
                link: link,
                deviceID: deviceID,
                deviceName: UIDevice.current.name,
                apnsToken: token,
                publicKeyBase64: publicKey,
                sandbox: sandbox
            )
            pushBindNotice = "已绑定「\(result.label)」状态通知推送。"
        } catch {
            pushBindNotice = error.localizedDescription
        }
    }
}

private extension View {
    @ViewBuilder
    func preferHorizontalSystemBarsIfAvailable() -> some View {
        #if compiler(>=6.4)
        if #available(iOS 27.1, *) {
            self.toolbarVerticalBehavior(.disabled)
        } else {
            self
        }
        #else
        self
        #endif
    }
}
