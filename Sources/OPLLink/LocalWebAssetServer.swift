import Foundation
import Network
import Security

enum LocalWebAssetServerError: Error {
    case missingBundle
    case listenerFailed
}

final class LocalWebAssetServer: @unchecked Sendable {
    private let rootURL: URL
    private let queue = DispatchQueue(label: "com.onepersonlab.link.local-assets")
    private let lock = NSLock()
    private var listener: NWListener?
    private(set) var port: UInt16 = 0
    let sessionToken: String

    init(rootURL: URL? = Bundle.main.resourceURL?.appendingPathComponent("WebApp", isDirectory: true)) throws {
        guard let rootURL,
              FileManager.default.fileExists(atPath: rootURL.appendingPathComponent("index.html").path) else {
            throw LocalWebAssetServerError.missingBundle
        }
        self.rootURL = rootURL.standardizedFileURL.resolvingSymlinksInPath()
        var bytes = [UInt8](repeating: 0, count: 24)
        let status = SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes)
        if status == errSecSuccess {
            self.sessionToken = bytes.map { String(format: "%02x", $0) }.joined()
        } else {
            self.sessionToken = UUID().uuidString.replacingOccurrences(of: "-", with: "").lowercased()
        }
    }

    func start() async throws -> URL {
        lock.lock()
        if let listener, port != 0 {
            let url = bootURL(for: port)
            lock.unlock()
            return url
        }
        let params = NWParameters.tcp
        params.requiredLocalEndpoint = NWEndpoint.hostPort(host: .ipv4(.loopback), port: .any)
        let newListener = try NWListener(using: params)
        self.listener = newListener
        lock.unlock()

        return try await withCheckedThrowingContinuation { continuation in
            var resumed = false
            let finish: (Result<URL, Error>) -> Void = { result in
                guard !resumed else { return }
                resumed = true
                continuation.resume(with: result)
            }
            newListener.stateUpdateHandler = { [weak self] state in
                guard let self else {
                    finish(.failure(LocalWebAssetServerError.listenerFailed))
                    return
                }
                switch state {
                case .ready:
                    if let assigned = newListener.port?.rawValue, assigned != 0 {
                        self.lock.lock()
                        self.port = assigned
                        self.lock.unlock()
                        finish(.success(self.bootURL(for: assigned)))
                    } else {
                        finish(.failure(LocalWebAssetServerError.listenerFailed))
                    }
                case .failed(let error):
                    finish(.failure(error))
                case .cancelled:
                    finish(.failure(LocalWebAssetServerError.listenerFailed))
                default:
                    break
                }
            }
            newListener.newConnectionHandler = { [weak self] connection in
                self?.handle(connection)
            }
            newListener.start(queue: self.queue)
        }
    }

    func stop() {
        lock.lock()
        let active = listener
        listener = nil
        port = 0
        lock.unlock()
        active?.cancel()
    }

    private func bootURL(for assignedPort: UInt16) -> URL {
        URL(string: "http://127.0.0.1:\(assignedPort)/?opl_boot=\(sessionToken)")!
    }

    private func handle(_ connection: NWConnection) {
        connection.start(queue: queue)
        receiveRequest(on: connection, buffer: Data())
    }

    private func receiveRequest(on connection: NWConnection, buffer: Data) {
        connection.receive(minimumIncompleteLength: 1, maximumLength: 16 * 1024) { [weak self] data, _, isComplete, error in
            guard let self else {
                connection.cancel()
                return
            }
            if error != nil {
                connection.cancel()
                return
            }
            var next = buffer
            if let data { next.append(data) }
            if next.count > 16 * 1024 {
                self.sendResponse(status: "431 Request Header Fields Too Large", contentType: "text/plain; charset=utf-8", body: Data("header too large".utf8), on: connection)
                return
            }
            if let headerEnd = next.range(of: Data("\r\n\r\n".utf8)) {
                let headerData = next.subdata(in: 0..<headerEnd.lowerBound)
                self.dispatchRequest(headerData: headerData, on: connection)
                return
            }
            if isComplete {
                connection.cancel()
                return
            }
            self.receiveRequest(on: connection, buffer: next)
        }
    }

    private func dispatchRequest(headerData: Data, on connection: NWConnection) {
        guard let raw = String(data: headerData, encoding: .utf8) else {
            sendResponse(status: "400 Bad Request", contentType: "text/plain; charset=utf-8", body: Data(), on: connection)
            return
        }
        let lines = raw.components(separatedBy: "\r\n")
        guard let requestLine = lines.first else {
            sendResponse(status: "400 Bad Request", contentType: "text/plain; charset=utf-8", body: Data(), on: connection)
            return
        }
        let parts = requestLine.split(separator: " ", omittingEmptySubsequences: true)
        guard parts.count >= 2 else {
            sendResponse(status: "400 Bad Request", contentType: "text/plain; charset=utf-8", body: Data(), on: connection)
            return
        }
        let method = String(parts[0]).uppercased()
        guard method == "GET" || method == "HEAD" else {
            sendResponse(status: "405 Method Not Allowed", contentType: "text/plain; charset=utf-8", body: Data(), on: connection)
            return
        }

        let target = String(parts[1])
        let components = URLComponents(string: "http://127.0.0.1" + target)
        let rawPath = components?.path ?? "/"
        let queryBoot = components?.queryItems?.first(where: { $0.name == "opl_boot" })?.value
        let cookieHeader = lines.dropFirst().first { $0.lowercased().hasPrefix("cookie:") }
        let hasValidCookie = cookieHeader.map { Self.extractCookie($0, name: "__opl_local") == sessionToken } ?? false
        let hasValidBoot = queryBoot == sessionToken

        guard let resolved = resolveFile(for: rawPath) else {
            sendResponse(status: "404 Not Found", contentType: "text/plain; charset=utf-8", body: Data("not found".utf8), on: connection)
            return
        }

        if resolved.isDocument && !(hasValidBoot || hasValidCookie) {
            sendResponse(status: "403 Forbidden", contentType: "text/plain; charset=utf-8", body: Data("forbidden".utf8), on: connection)
            return
        }

        guard let body = try? Data(contentsOf: resolved.fileURL) else {
            sendResponse(status: "404 Not Found", contentType: "text/plain; charset=utf-8", body: Data("not found".utf8), on: connection)
            return
        }

        var extraHeaders: [(String, String)] = []
        if hasValidBoot {
            extraHeaders.append(("Set-Cookie", "__opl_local=\(sessionToken); Path=/; HttpOnly; SameSite=Strict"))
        }
        let cacheControl = resolved.relativePath.hasPrefix("assets/")
            ? "public, max-age=31536000, immutable"
            : "no-store"
        extraHeaders.append(("Cache-Control", cacheControl))
        sendResponse(
            status: "200 OK",
            contentType: Self.mimeType(for: resolved.fileURL.pathExtension),
            body: method == "HEAD" ? Data() : body,
            contentLengthOverride: body.count,
            extraHeaders: extraHeaders,
            on: connection
        )
    }

    private func resolveFile(for rawPath: String) -> (fileURL: URL, relativePath: String, isDocument: Bool)? {
        if rawPath.contains("\\") || rawPath.contains("\0") { return nil }
        let trimmed = rawPath.hasPrefix("/") ? String(rawPath.dropFirst()) : rawPath
        let segments = trimmed.split(separator: "/", omittingEmptySubsequences: false).map(String.init)
        if segments.contains(where: { $0 == "." || $0 == ".." || $0.hasPrefix(".") }) {
            return nil
        }

        let normalized = trimmed.isEmpty ? "index.html" : trimmed
        let candidate = rootURL.appendingPathComponent(normalized).standardizedFileURL.resolvingSymlinksInPath()
        let rootPrefix = rootURL.path.hasSuffix("/") ? rootURL.path : rootURL.path + "/"
        guard candidate.path == rootURL.path || candidate.path.hasPrefix(rootPrefix) else {
            return nil
        }

        var isDir: ObjCBool = false
        if FileManager.default.fileExists(atPath: candidate.path, isDirectory: &isDir), !isDir.boolValue {
            let isDoc = normalized == "index.html" || candidate.pathExtension.lowercased() == "html"
            return (candidate, normalized, isDoc)
        }

        let hasExtension = !URL(fileURLWithPath: normalized).pathExtension.isEmpty
        if hasExtension || normalized == "assets" || normalized.hasPrefix("assets/") {
            return nil
        }
        let indexURL = rootURL.appendingPathComponent("index.html")
        return (indexURL, "index.html", true)
    }

    private func sendResponse(
        status: String,
        contentType: String,
        body: Data,
        contentLengthOverride: Int? = nil,
        extraHeaders: [(String, String)] = [],
        on connection: NWConnection
    ) {
        var header = "HTTP/1.1 \(status)\r\n"
        header += "Content-Type: \(contentType)\r\n"
        header += "Content-Length: \(contentLengthOverride ?? body.count)\r\n"
        header += "X-Content-Type-Options: nosniff\r\n"
        header += "Connection: close\r\n"
        for (name, value) in extraHeaders {
            header += "\(name): \(value)\r\n"
        }
        header += "\r\n"
        var payload = Data(header.utf8)
        payload.append(body)
        connection.send(content: payload, completion: .contentProcessed { _ in
            connection.cancel()
        })
    }

    private static func extractCookie(_ headerLine: String, name: String) -> String? {
        guard let colon = headerLine.firstIndex(of: ":") else { return nil }
        let raw = headerLine[headerLine.index(after: colon)...]
        for pair in raw.split(separator: ";") {
            let trimmed = pair.trimmingCharacters(in: .whitespaces)
            guard let eq = trimmed.firstIndex(of: "=") else { continue }
            if String(trimmed[..<eq]) == name {
                return String(trimmed[trimmed.index(after: eq)...])
            }
        }
        return nil
    }

    private static func mimeType(for ext: String) -> String {
        switch ext.lowercased() {
        case "html": return "text/html; charset=utf-8"
        case "js", "mjs": return "application/javascript; charset=utf-8"
        case "css": return "text/css; charset=utf-8"
        case "json": return "application/json; charset=utf-8"
        case "webmanifest": return "application/manifest+json; charset=utf-8"
        case "svg": return "image/svg+xml"
        case "png": return "image/png"
        case "webp": return "image/webp"
        case "ico": return "image/x-icon"
        case "woff2": return "font/woff2"
        default: return "application/octet-stream"
        }
    }
}
