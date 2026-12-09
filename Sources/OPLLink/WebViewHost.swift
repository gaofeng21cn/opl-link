import SwiftUI
import WebKit
import UIKit

struct WebViewHost: UIViewRepresentable {
    let bootURL: URL
    let bridge: NativeBridge

    func makeCoordinator() -> Coordinator {
        Coordinator(bridge: bridge)
    }

    func makeUIView(context: Context) -> WKWebView {
        let controller = WKUserContentController()
        controller.add(bridge, name: NativeBridge.messageHandlerName)
        controller.addUserScript(bridge.userScript())

        let config = WKWebViewConfiguration()
        config.userContentController = controller
        config.websiteDataStore = .nonPersistent()
        config.defaultWebpagePreferences.allowsContentJavaScript = true

        let webView = WKWebView(frame: .zero, configuration: config)
        webView.navigationDelegate = context.coordinator
        webView.uiDelegate = context.coordinator
        webView.allowsBackForwardNavigationGestures = false
        webView.isOpaque = false
        webView.backgroundColor = .systemBackground
        webView.scrollView.backgroundColor = .systemBackground
        webView.scrollView.contentInsetAdjustmentBehavior = .never

        bridge.webView = webView
        context.coordinator.loadedBootURL = bootURL
        webView.load(URLRequest(url: bootURL))
        return webView
    }

    func updateUIView(_ uiView: WKWebView, context: Context) {
        if context.coordinator.loadedBootURL != bootURL {
            context.coordinator.loadedBootURL = bootURL
            uiView.load(URLRequest(url: bootURL))
        }
    }

    static func dismantleUIView(_ uiView: WKWebView, coordinator: Coordinator) {
        uiView.configuration.userContentController.removeScriptMessageHandler(forName: NativeBridge.messageHandlerName)
    }

    @MainActor
    final class Coordinator: NSObject, WKNavigationDelegate, WKUIDelegate {
        private static let allowedExternalSchemes: Set<String> = ["http", "https", "rustdesk"]
        let bridge: NativeBridge
        var loadedBootURL: URL?

        init(bridge: NativeBridge) {
            self.bridge = bridge
        }

        func webView(
            _ webView: WKWebView,
            decidePolicyFor navigationAction: WKNavigationAction,
            decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
        ) {
            guard let url = navigationAction.request.url else {
                decisionHandler(.cancel)
                return
            }
            if url.host == "127.0.0.1", url.port == Int(bridge.loopbackPort), url.scheme?.lowercased() == "http" {
                decisionHandler(.allow)
                return
            }
            if let scheme = url.scheme?.lowercased(), Self.allowedExternalSchemes.contains(scheme) {
                if navigationAction.targetFrame?.isMainFrame != false || navigationAction.navigationType == .linkActivated || scheme == "rustdesk" {
                    UIApplication.shared.open(url)
                    decisionHandler(.cancel)
                    return
                }
            }
            decisionHandler(.cancel)
        }

        func webView(
            _ webView: WKWebView,
            createWebViewWith configuration: WKWebViewConfiguration,
            for navigationAction: WKNavigationAction,
            windowFeatures: WKWindowFeatures
        ) -> WKWebView? {
            if let url = navigationAction.request.url,
               let scheme = url.scheme?.lowercased(),
               Self.allowedExternalSchemes.contains(scheme) {
                UIApplication.shared.open(url)
            }
            return nil
        }
    }
}
