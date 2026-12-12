import Foundation
import WebKit
import AuthenticationServices
import UserNotifications
import UIKit
import LinkCore

private final class WebSocketTaskObserver: NSObject, URLSessionWebSocketDelegate, @unchecked Sendable {
    var onOpen: (@Sendable (URLSessionWebSocketTask) -> Void)?
    var onClose: (@Sendable (URLSessionWebSocketTask, URLSessionWebSocketTask.CloseCode, Data?) -> Void)?
    var onComplete: (@Sendable (URLSessionWebSocketTask, Error?) -> Void)?

    func urlSession(_ session: URLSession, webSocketTask: URLSessionWebSocketTask, didOpenWithProtocol protocol: String?) {
        onOpen?(webSocketTask)
    }

    func urlSession(_ session: URLSession, webSocketTask: URLSessionWebSocketTask, didCloseWith closeCode: URLSessionWebSocketTask.CloseCode, reason: Data?) {
        onClose?(webSocketTask, closeCode, reason)
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        guard let wsTask = task as? URLSessionWebSocketTask else { return }
        onComplete?(wsTask, error)
    }
}

@MainActor
final class NativeBridge: NSObject, WKScriptMessageHandler, ASWebAuthenticationPresentationContextProviding {
    static let messageHandlerName = "oplLinkNative"

    weak var webView: WKWebView?
    var loopbackPort: UInt16 = 0
    var onOpenPhoneCapabilities: (() -> Void)?

    let gateway: GatewayAccountClient
    private let vault = DeviceVault()
    private let relayDelegate = NoRedirectDelegate()
    private let relaySession: URLSession
    private let wsObserver: WebSocketTaskObserver
    private let wsSession: URLSession

    private var webSockets: [String: URLSessionWebSocketTask] = [:]
    private var socketIDs: [ObjectIdentifier: String] = [:]
    private var closedSocketIDs: Set<String> = []
    private var authSession: ASWebAuthenticationSession?
    private var apnsTokenHex: String?
    private var pushRequested = false
    private var preferences = LocalPreferences.load()

    override init() {
        let observer = WebSocketTaskObserver()
        let wsConfig = URLSessionConfiguration.ephemeral
        wsConfig.httpShouldSetCookies = false
        wsConfig.httpCookieAcceptPolicy = .never
        self.relaySession = Connection.makeNoRedirectSession(relayDelegate, timeout: 15)
        self.wsObserver = observer
        self.wsSession = URLSession(configuration: wsConfig, delegate: observer, delegateQueue: nil)
        self.gateway = GatewayAccountClient(store: vault)
        super.init()
        configureWebSocketCallbacks()
    }

    deinit {
        wsSession.invalidateAndCancel()
        relaySession.invalidateAndCancel()
    }

    var shellInfo: [String: Any] {
        let version = (Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String) ?? "2.1.0"
        return [
            "platform": "ios",
            "version": version,
            "deviceName": UIDevice.current.name,
            "capabilities": [
                "phoneCapabilities": true,
                "appUpdate": false,
                "pushNotifications": true,
                "haptic": true,
                "shareFile": true
            ]
        ]
    }

    func userScript() -> WKUserScript {
        let infoData = (try? JSONSerialization.data(withJSONObject: shellInfo)) ?? Data("{}".utf8)
        let infoJSON = String(decoding: infoData, as: UTF8.self)
        let source = """
        (function() {
          if (window.__OPL_LINK_NATIVE__) return;
          const pending = new Map();
          let seq = 1;
          window.__OPL_LINK_NATIVE__ = {
            info: \(infoJSON),
            invoke: function(method, paramsJson) {
              return new Promise(function(resolve, reject) {
                const id = "ios-" + (seq++);
                pending.set(id, { resolve: resolve, reject: reject });
                try {
                  window.webkit.messageHandlers.\(Self.messageHandlerName).postMessage({
                    id: id,
                    method: String(method || ""),
                    paramsJson: paramsJson === undefined || paramsJson === null ? "" : String(paramsJson)
                  });
                } catch (err) {
                  pending.delete(id);
                  reject(err);
                }
              });
            },
            __resolve: function(id, ok, payloadJson) {
              const entry = pending.get(id);
              if (!entry) return;
              pending.delete(id);
              if (ok) {
                entry.resolve(typeof payloadJson === "string" ? payloadJson : "");
              } else {
                entry.reject(new Error(typeof payloadJson === "string" ? payloadJson : "Native bridge call failed"));
              }
            }
          };
        })();
        """
        return WKUserScript(source: source, injectionTime: .atDocumentStart, forMainFrameOnly: true)
    }

    func handleAPNsToken(_ hex: String) {
        apnsTokenHex = hex
        syncPushRegistrationIfPossible()
    }

    func insertComposerContext(_ context: FormattedPhoneCapability) {
        emitEvent("composer:insert", payload: [
            "text": context.blockText,
            "phoneContext": [
                "module": context.module,
                "title": context.title,
                "summary": context.summary,
                "lines": context.lines
            ]
        ])
    }

    func insertComposerContext(_ text: String) {
        emitEvent("composer:insert", payload: ["text": text])
    }

    func notifyForeground() {
        emitEvent("app:foreground", payload: [:])
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.name == Self.messageHandlerName,
              let body = message.body as? [String: Any],
              let id = body["id"] as? String,
              let method = body["method"] as? String else { return }

        guard message.frameInfo.isMainFrame,
              message.frameInfo.securityOrigin.protocol.lowercased() == "http",
              message.frameInfo.securityOrigin.host == "127.0.0.1",
              loopbackPort != 0,
              message.frameInfo.securityOrigin.port == Int(loopbackPort),
              webView?.url?.host == "127.0.0.1" else {
            resolveCall(id: id, ok: false, payload: "Untrusted caller origin")
            return
        }

        let params = parseObject(body["paramsJson"] as? String)
        Task { @MainActor [weak self] in
            guard let self else { return }
            do {
                let resultJSON = try await self.dispatch(method: method, params: params)
                self.resolveCall(id: id, ok: true, payload: resultJSON)
            } catch {
                self.resolveCall(id: id, ok: false, payload: error.localizedDescription)
            }
        }
    }

    func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
        UIApplication.shared.connectedScenes
            .compactMap { $0 as? UIWindowScene }
            .flatMap(\.windows)
            .first(where: \.isKeyWindow) ?? ASPresentationAnchor()
    }

    private func dispatch(method: String, params: [String: Any]) async throws -> String {
        switch method {
        case "getInfo":
            return jsonString(shellInfo)

        case "apiRequest":
            let path = (params["path"] as? String) ?? ""
            let httpMethod = ((params["method"] as? String) ?? "GET").uppercased()
            let bodyData: Data?
            if let bodyObj = params["body"], !(bodyObj is NSNull) {
                bodyData = try JSONSerialization.data(withJSONObject: bodyObj)
            } else {
                bodyData = nil
            }
            let cleanPath = path.split(separator: "?", maxSplits: 1, omittingEmptySubsequences: false).first.map(String.init) ?? path
            let logoutPushDeviceID: String?
            if httpMethod == "POST", cleanPath == "/api/auth/logout", let token = apnsTokenHex, !token.isEmpty {
                logoutPushDeviceID = "ios-\(preferences.resolvedPushDeviceID())"
            } else {
                logoutPushDeviceID = nil
            }
            let reply = await gateway.performBFFRequest(
                method: httpMethod,
                path: path,
                body: bodyData,
                pushDeviceIDToUnregister: logoutPushDeviceID
            )
            return jsonString([
                "status": reply.status,
                "text": String(decoding: reply.data, as: UTF8.self)
            ])

        case "startOidcLogin":
            return await runOidcLogin()

        case "relayFetch":
            return try await handleRelayFetch(params)

        case "wsOpen":
            try handleWebSocketOpen(params)
            return jsonString(["ok": true])

        case "wsSend":
            try handleWebSocketSend(params)
            return jsonString(["ok": true])

        case "wsClose":
            handleWebSocketClose(params)
            return jsonString(["ok": true])

        case "openExternalUrl":
            guard let raw = params["url"] as? String,
                  let url = URL(string: raw),
                  let scheme = url.scheme?.lowercased(),
                  scheme == "https" || scheme == "http" else {
                throw LinkError.invalidEndpoint
            }
            await MainActor.run {
                UIApplication.shared.open(url)
            }
            return jsonString(["ok": true])

        case "haptic":
            let kind = (params["kind"] as? String) ?? "light"
            triggerHapticFeedback(kind)
            return jsonString(["ok": true])

        case "checkAppUpdate":
            return jsonString([
                "supported": false,
                "status": "app_store",
                "message": "iOS 版本请通过 App Store 或 TestFlight 更新"
            ])

        case "openPhoneCapabilities":
            onOpenPhoneCapabilities?()
            return jsonString(["ok": true])

        case "registerPush":
            await requestPushRegistration()
            return jsonString(["ok": true])

        case "shareFile":
            try handleShareFile(params)
            return jsonString(["ok": true])

        default:
            throw NSError(domain: "OPLLink.NativeBridge", code: 404, userInfo: [
                NSLocalizedDescriptionKey: "Unsupported native method: \(method)"
            ])
        }
    }

    private func runOidcLogin() async -> String {
        do {
            let request = try GatewayAccountClient.beginOidcAuthorization(
                clientID: GatewayAccountClient.defaultOidcClientID,
                redirectURI: GatewayAccountClient.defaultOidcRedirectURI
            )
            let callbackURL: URL = try await withCheckedThrowingContinuation { continuation in
                let session = ASWebAuthenticationSession(
                    url: request.authorizeURL,
                    callbackURLScheme: request.callbackScheme
                ) { url, error in
                    Task { @MainActor in
                        self.authSession = nil
                    }
                    if let url {
                        continuation.resume(returning: url)
                    } else {
                        continuation.resume(throwing: error ?? LinkError.disconnected)
                    }
                }
                session.presentationContextProvider = self
                session.prefersEphemeralWebBrowserSession = false
                self.authSession = session
                if !session.start() {
                    self.authSession = nil
                    continuation.resume(throwing: LinkError.disconnected)
                }
            }
            let profile = try await gateway.completeOidcSignIn(callbackURL: callbackURL, request: request)
            return jsonString(["status": "signed_in", "email": profile.email])
        } catch let error as LinkError {
            return jsonString(["status": "error", "code": error.localizedDescription])
        } catch {
            let nsErr = error as NSError
            let code = (nsErr.domain == ASWebAuthenticationSessionErrorDomain && nsErr.code == ASWebAuthenticationSessionError.canceledLogin.rawValue)
                ? "cancelled"
                : "oidc_login_failed"
            return jsonString(["status": "error", "code": code])
        }
    }

    private func handleRelayFetch(_ params: [String: Any]) async throws -> String {
        guard let rawURL = params["url"] as? String,
              let parsed = URLComponents(string: rawURL),
              parsed.scheme?.lowercased() == "https",
              parsed.host?.lowercased() == "link.medopl.com",
              parsed.port == nil || parsed.port == 443,
              parsed.user == nil, parsed.password == nil,
              !parsed.path.split(separator: "/").contains(".."),
              parsed.path.hasPrefix("/api/v1/"),
              let url = parsed.url else {
            throw LinkError.invalidEndpoint
        }

        let method = ((params["method"] as? String) ?? "GET").uppercased()
        guard ["GET", "POST", "PUT", "DELETE"].contains(method) else {
            throw LinkError.invalidResponse
        }

        var req = URLRequest(url: url)
        req.httpMethod = method
        req.timeoutInterval = 15

        if let rawHeaders = params["headers"] as? [String: Any] {
            for (k, v) in rawHeaders {
                guard let value = v as? String else { continue }
                let lower = k.lowercased()
                if ["authorization", "x-opl-account", "accept", "content-type"].contains(lower) {
                    req.setValue(value, forHTTPHeaderField: k)
                }
            }
        }
        if let bodyStr = params["body"] as? String, !bodyStr.isEmpty {
            if req.value(forHTTPHeaderField: "Content-Type") == nil {
                req.setValue("application/json; charset=utf-8", forHTTPHeaderField: "Content-Type")
            }
            req.httpBody = Data(bodyStr.utf8)
        }

        let (data, response) = try await relaySession.data(for: req)
        guard let http = response as? HTTPURLResponse, data.count <= 2 * 1024 * 1024 else {
            throw LinkError.invalidResponse
        }
        return jsonString([
            "status": http.statusCode,
            "text": String(decoding: data, as: UTF8.self)
        ])
    }

    private func handleWebSocketOpen(_ params: [String: Any]) throws {
        guard let id = params["id"] as? String, !id.isEmpty,
              let rawURL = params["url"] as? String,
              let parts = URLComponents(string: rawURL),
              parts.scheme?.lowercased() == "wss",
              parts.host?.lowercased() == "link.medopl.com",
              parts.port == nil || parts.port == 443,
              parts.user == nil, parts.password == nil,
              parts.query == nil, parts.fragment == nil,
              parts.path == "/ws/v1/connect",
              let url = parts.url else {
            throw LinkError.invalidEndpoint
        }

        if let existing = webSockets.removeValue(forKey: id) {
            socketIDs.removeValue(forKey: ObjectIdentifier(existing))
            existing.cancel(with: .normalClosure, reason: nil)
        }
        closedSocketIDs.remove(id)

        let protocols = (params["protocols"] as? [String])?.filter { !$0.isEmpty } ?? []
        let task: URLSessionWebSocketTask
        if protocols.isEmpty {
            task = wsSession.webSocketTask(with: url)
        } else {
            task = wsSession.webSocketTask(with: url, protocols: protocols)
        }
        task.maximumMessageSize = 4 * 1024 * 1024
        webSockets[id] = task
        socketIDs[ObjectIdentifier(task)] = id
        task.resume()
        listenSocket(task, id: id)
    }

    private func handleWebSocketSend(_ params: [String: Any]) throws {
        guard let id = params["id"] as? String,
              let task = webSockets[id],
              let kind = params["kind"] as? String,
              let data = params["data"] as? String else { return }
        if kind == "binary" {
            guard let raw = Data(base64Encoded: data) else { return }
            task.send(.data(raw)) { _ in }
        } else {
            task.send(.string(data)) { _ in }
        }
    }

    private func handleWebSocketClose(_ params: [String: Any]) {
        guard let id = params["id"] as? String else { return }
        let codeValue = (params["code"] as? Int) ?? 1000
        let reasonText = (params["reason"] as? String) ?? ""
        if let task = webSockets.removeValue(forKey: id) {
            socketIDs.removeValue(forKey: ObjectIdentifier(task))
            let closeCode = URLSessionWebSocketTask.CloseCode(rawValue: codeValue) ?? .normalClosure
            task.cancel(with: closeCode, reason: reasonText.isEmpty ? nil : Data(reasonText.utf8))
        }
        emitCloseOnce(id: id, code: codeValue, reason: reasonText)
    }

    private func configureWebSocketCallbacks() {
        wsObserver.onOpen = { [weak self] task in
            Task { @MainActor [weak self] in
                guard let self, let id = self.socketIDs[ObjectIdentifier(task)] else { return }
                self.emitEvent("ws:open", payload: ["id": id])
            }
        }
        wsObserver.onClose = { [weak self] task, code, reason in
            Task { @MainActor [weak self] in
                guard let self, let id = self.socketIDs.removeValue(forKey: ObjectIdentifier(task)) else { return }
                self.webSockets.removeValue(forKey: id)
                let text = reason.flatMap { String(data: $0, encoding: .utf8) } ?? ""
                self.emitCloseOnce(id: id, code: code.rawValue, reason: text)
            }
        }
        wsObserver.onComplete = { [weak self] task, error in
            Task { @MainActor [weak self] in
                guard let self, let id = self.socketIDs.removeValue(forKey: ObjectIdentifier(task)) else { return }
                self.webSockets.removeValue(forKey: id)
                if let error {
                    self.emitEvent("ws:error", payload: ["id": id, "message": error.localizedDescription])
                    self.emitCloseOnce(id: id, code: 1006, reason: error.localizedDescription)
                } else {
                    self.emitCloseOnce(id: id, code: 1000, reason: "")
                }
            }
        }
    }

    private func listenSocket(_ task: URLSessionWebSocketTask, id: String) {
        task.receive { [weak self] result in
            Task { @MainActor [weak self] in
                guard let self else { return }
                switch result {
                case .success(let message):
                    switch message {
                    case .string(let text):
                        self.emitEvent("ws:message", payload: ["id": id, "kind": "text", "data": text])
                    case .data(let data):
                        self.emitEvent("ws:message", payload: ["id": id, "kind": "binary", "data": data.base64EncodedString()])
                    @unknown default:
                        break
                    }
                    if self.webSockets[id] === task {
                        self.listenSocket(task, id: id)
                    }
                case .failure(let error):
                    self.socketIDs.removeValue(forKey: ObjectIdentifier(task))
                    if self.webSockets[id] === task {
                        self.webSockets.removeValue(forKey: id)
                    }
                    if !self.closedSocketIDs.contains(id) {
                        self.emitEvent("ws:error", payload: ["id": id, "message": error.localizedDescription])
                        self.emitCloseOnce(id: id, code: 1006, reason: error.localizedDescription)
                    }
                }
            }
        }
    }

    private func emitCloseOnce(id: String, code: Int, reason: String) {
        guard closedSocketIDs.insert(id).inserted else { return }
        emitEvent("ws:close", payload: ["id": id, "code": code, "reason": reason])
    }

    private func handleShareFile(_ params: [String: Any]) throws {
        guard let b64 = params["base64"] as? String,
              let data = Data(base64Encoded: b64),
              !data.isEmpty,
              data.count <= 20 * 1024 * 1024 else {
            throw LinkError.oversizedFile
        }
        let rawName = (params["filename"] as? String) ?? "download"
        let baseName = URL(fileURLWithPath: rawName).lastPathComponent
        let cleanName = (baseName.isEmpty || baseName == "." || baseName == "..") ? "download" : baseName
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("opl-share", isDirectory: true)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let targetURL = dir.appendingPathComponent("\(UUID().uuidString.prefix(8))-\(cleanName)")
        try data.write(to: targetURL, options: [.atomic, .completeFileProtection])

        guard let scene = UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene }).first,
              let rootVC = scene.windows.first(where: \.isKeyWindow)?.rootViewController ?? scene.windows.first?.rootViewController else {
            throw LinkError.unknownOutcome
        }
        var topVC = rootVC
        while let presented = topVC.presentedViewController {
            topVC = presented
        }
        let activity = UIActivityViewController(activityItems: [targetURL], applicationActivities: nil)
        if let popover = activity.popoverPresentationController {
            popover.sourceView = topVC.view
            popover.sourceRect = CGRect(x: topVC.view.bounds.midX, y: topVC.view.bounds.midY, width: 1, height: 1)
            popover.permittedArrowDirections = []
        }
        topVC.present(activity, animated: true)
    }

    private func triggerHapticFeedback(_ kind: String) {
        switch kind {
        case "medium":
            UIImpactFeedbackGenerator(style: .medium).impactOccurred()
        case "success":
            UINotificationFeedbackGenerator().notificationOccurred(.success)
        case "warning":
            UINotificationFeedbackGenerator().notificationOccurred(.warning)
        default:
            UIImpactFeedbackGenerator(style: .light).impactOccurred()
        }
    }

    private func requestPushRegistration() async {
        pushRequested = true
        let granted = (try? await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound, .badge])) ?? false
        guard granted else { return }
        UIApplication.shared.registerForRemoteNotifications()
        syncPushRegistrationIfPossible()
    }

    private func syncPushRegistrationIfPossible() {
        guard pushRequested, let hex = apnsTokenHex, !hex.isEmpty else { return }
        guard let privateKey = try? PushKeyStore.shared.loadOrCreate() else { return }
        let publicKeyBase64 = Data(privateKey.publicKey.rawRepresentation).base64EncodedString()
        let deviceID = "ios-" + preferences.resolvedPushDeviceID()
        let deviceName = UIDevice.current.name
        #if DEBUG
        let sandbox = true
        #else
        let sandbox = false
        #endif
        Task {
            try? await gateway.registerAccountPushDevice(
                deviceID: deviceID,
                name: deviceName,
                apnsToken: hex,
                publicKeyBase64: publicKeyBase64,
                sandbox: sandbox
            )
        }
    }

    private func resolveCall(id: String, ok: Bool, payload: String) {
        guard let webView else { return }
        let idLiteral = jsStringLiteral(id)
        let payloadLiteral = jsStringLiteral(payload)
        let script = "window.__OPL_LINK_NATIVE__&&window.__OPL_LINK_NATIVE__.__resolve(\(idLiteral),\(ok ? "true" : "false"),\(payloadLiteral));"
        webView.evaluateJavaScript(script, completionHandler: nil)
    }

    private func emitEvent(_ name: String, payload: [String: Any]) {
        guard let webView else { return }
        let nameLiteral = jsStringLiteral(name)
        let payloadLiteral = jsStringLiteral(jsonString(payload))
        let script = "window.__OPL_LINK_NATIVE_EMIT__&&window.__OPL_LINK_NATIVE_EMIT__(\(nameLiteral),\(payloadLiteral));"
        webView.evaluateJavaScript(script, completionHandler: nil)
    }

    private func parseObject(_ raw: String?) -> [String: Any] {
        guard let raw, !raw.isEmpty,
              let data = raw.data(using: .utf8),
              let dict = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return [:] }
        return dict
    }

    private func jsonString(_ object: Any) -> String {
        guard let data = try? JSONSerialization.data(withJSONObject: object),
              let text = String(data: data, encoding: .utf8) else { return "{}" }
        return text
    }

    private func jsStringLiteral(_ value: String) -> String {
        guard let data = try? JSONSerialization.data(withJSONObject: [value]),
              let array = String(data: data, encoding: .utf8),
              array.count >= 2 else { return "\"\"" }
        return String(array.dropFirst().dropLast())
    }
}
