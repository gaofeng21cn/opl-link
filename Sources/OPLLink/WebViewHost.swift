import SwiftUI
import WebKit
import UIKit
import LinkCore

final class OPLWebView: WKWebView {
    var onMetricsInvalidated: (() -> Void)?

    override func layoutSubviews() {
        super.layoutSubviews()
        onMetricsInvalidated?()
    }

    override func safeAreaInsetsDidChange() {
        super.safeAreaInsetsDidChange()
        onMetricsInvalidated?()
    }

    func currentTopOcclusionClearance() -> TopOcclusionClearance {
        #if compiler(>=6.4)
        if #available(iOS 27.1, *) {
            let rects = reservedRegions(kind: .occlusion)
                .filter(\.isActive)
                .map { region in
                    OcclusionRect(
                        minX: Double(region.frame.minX),
                        minY: Double(region.frame.minY),
                        maxX: Double(region.frame.maxX),
                        maxY: Double(region.frame.maxY)
                    )
                }
            return LayoutOcclusion.computeTopClearance(
                boundsWidth: Double(bounds.width),
                boundsHeight: Double(bounds.height),
                safeTop: Double(safeAreaInsets.top),
                safeLeft: Double(safeAreaInsets.left),
                safeRight: Double(safeAreaInsets.right),
                occlusions: rects
            )
        }
        #endif
        return .zero
    }
}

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

        let webView = OPLWebView(frame: .zero, configuration: config)
        webView.navigationDelegate = context.coordinator
        webView.uiDelegate = context.coordinator
        webView.allowsBackForwardNavigationGestures = false
        webView.isOpaque = false
        webView.backgroundColor = .systemBackground
        webView.scrollView.backgroundColor = .systemBackground
        webView.scrollView.contentInsetAdjustmentBehavior = .never
        webView.onMetricsInvalidated = { [weak coordinator = context.coordinator, weak webView] in
            guard let coordinator, let webView else { return }
            coordinator.syncOcclusionVars(for: webView)
        }

        bridge.webView = webView
        context.coordinator.loadedBootURL = bootURL
        webView.load(URLRequest(url: bootURL))
        return webView
    }

    func updateUIView(_ uiView: WKWebView, context: Context) {
        if context.coordinator.loadedBootURL != bootURL {
            context.coordinator.loadedBootURL = bootURL
            context.coordinator.resetPageLoadState()
            uiView.load(URLRequest(url: bootURL))
        }
        if let oplWebView = uiView as? OPLWebView {
            context.coordinator.syncOcclusionVars(for: oplWebView)
        }
    }

    static func dismantleUIView(_ uiView: WKWebView, coordinator: Coordinator) {
        if let oplWebView = uiView as? OPLWebView {
            oplWebView.onMetricsInvalidated = nil
        }
        uiView.configuration.userContentController.removeScriptMessageHandler(forName: NativeBridge.messageHandlerName)
    }

    @MainActor
    final class Coordinator: NSObject, WKNavigationDelegate, WKUIDelegate {
        private static let allowedExternalSchemes: Set<String> = ["http", "https", "rustdesk"]
        let bridge: NativeBridge
        var loadedBootURL: URL?
        private var pageLoaded = false
        private var lastAppliedClearance: TopOcclusionClearance?

        init(bridge: NativeBridge) {
            self.bridge = bridge
        }

        func resetPageLoadState() {
            pageLoaded = false
            lastAppliedClearance = nil
        }

        func syncOcclusionVars(for webView: OPLWebView, force: Bool = false) {
            guard pageLoaded else { return }
            let clearance = webView.currentTopOcclusionClearance()
            guard force || clearance != lastAppliedClearance else { return }
            lastAppliedClearance = clearance

            let topPx = Self.formatPx(clearance.top)
            let leftPx = Self.formatPx(clearance.topLeft)
            let rightPx = Self.formatPx(clearance.topRight)
            let script = """
            (function(r){if(!r)return;r.style.setProperty('--opl-occlusion-top','\(topPx)px');r.style.setProperty('--opl-occlusion-top-left','\(leftPx)px');r.style.setProperty('--opl-occlusion-top-right','\(rightPx)px');})(document.documentElement);
            """
            webView.evaluateJavaScript(script, completionHandler: nil)
        }

        private static func formatPx(_ value: Double) -> String {
            if value <= 0 { return "0" }
            if value.rounded() == value {
                return String(Int(value))
            }
            return String(format: "%.1f", locale: Locale(identifier: "en_US_POSIX"), value)
        }

        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            pageLoaded = true
            if let oplWebView = webView as? OPLWebView {
                syncOcclusionVars(for: oplWebView, force: true)
            }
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
