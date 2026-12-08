import Foundation

final class NoRedirectDelegate: NSObject, URLSessionTaskDelegate, @unchecked Sendable {
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        // Pairing and bearer requests never follow redirects, including a proxy login redirect.
        completionHandler(nil)
    }
}

public struct OwnerEvent: Equatable, Sendable {
    public let method: String
    public let params: JSONValue
    public let seq: Int?
    public init(_ value: JSONValue) throws {
        guard let method = value["method"].string else { throw LinkError.invalidResponse }
        self.method = method; self.params = value["params"]; self.seq = value["seq"].integer
    }
}

public struct SSEParser: Sendable {
    private var dataLines: [String] = []
    public init() {}
    public mutating func line(_ line: String) throws -> JSONValue? {
        if line.isEmpty {
            defer { dataLines.removeAll(keepingCapacity: true) }
            guard !dataLines.isEmpty else { return nil }
            return try RemoteWire.decode(Data(dataLines.joined(separator: "\n").utf8), maximum: 8 * 1024 * 1024)
        }
        if line.hasPrefix("data:") {
            let value = line.dropFirst(5)
            dataLines.append(String(value.first == " " ? value.dropFirst() : value))
            guard dataLines.reduce(0, { $0 + $1.utf8.count }) <= 8 * 1024 * 1024 else { throw LinkError.invalidResponse }
        }
        return nil
    }
}

/// AsyncBytes.lines drops empty lines on supported Foundation implementations.
/// SSE needs those blank lines to delimit events, so decode the wire bytes directly.
public struct SSEByteParser: Sendable {
    private var lineBytes = Data()
    private var frames = SSEParser()
    public init() {}
    public mutating func byte(_ byte: UInt8) throws -> JSONValue? {
        guard byte == 10 else {
            lineBytes.append(byte)
            guard lineBytes.count <= 8 * 1024 * 1024 else { throw LinkError.invalidResponse }
            return nil
        }
        if lineBytes.last == 13 { lineBytes.removeLast() }
        guard let line = String(data: lineBytes, encoding: .utf8) else { throw LinkError.invalidResponse }
        lineBytes.removeAll(keepingCapacity: true)
        return try frames.line(line)
    }
}

public actor LinkAPI {
    public let endpoint: Endpoint
    private var token: String?
    private let session: URLSession
    private let delegate: NoRedirectDelegate
    private let peer: RemotePeer?
    private let accounts: RemoteAccountSession?
    private let relay: RelayTransport?
    private var legacyLoopbackEpoch: UUID?
    private var closed = false
    deinit { session.invalidateAndCancel() }
    public init(endpoint: Endpoint, token: String? = nil) {
        self.endpoint = endpoint; self.token = token; peer = nil; accounts = nil; relay = nil
        delegate = NoRedirectDelegate()
        session = Self.makeSession(delegate)
    }
    public init(connection: Connection, store: any RemoteCredentialStore) {
        endpoint = connection.endpoint; token = connection.token; peer = connection.remote
        delegate = NoRedirectDelegate(); session = Self.makeSession(delegate)
        if let remote = connection.remote {
            let account = RemoteAccountSession(peer: remote, store: store, session: session)
            accounts = account; relay = RelayTransport(peer: remote, accounts: account, session: session)
        } else { accounts = nil; relay = nil }
    }
    public init(pairing: PairingLink, store: any RemoteCredentialStore) {
        endpoint = pairing.endpoint; token = nil; peer = pairing.remote
        delegate = NoRedirectDelegate(); session = Self.makeSession(delegate)
        if let remote = pairing.remote {
            let account = RemoteAccountSession(peer: remote, store: store, session: session)
            accounts = account; relay = RelayTransport(peer: remote, accounts: account, session: session)
        } else { accounts = nil; relay = nil }
    }
    init(accountPeer: RemotePeer, store: any RemoteCredentialStore, session configuredSession: URLSession? = nil,
         socketFactory: (@Sendable (URLRequest) -> any RelaySocket)? = nil) throws {
        endpoint = try Endpoint(accountPeer.origin.url.absoluteString)
        token = nil
        peer = accountPeer
        delegate = NoRedirectDelegate()
        session = configuredSession ?? Self.makeSession(delegate)
        let account = RemoteAccountSession(peer: accountPeer, store: store, session: session)
        accounts = account
        relay = RelayTransport(peer: accountPeer, accounts: account, session: session, socketFactory: socketFactory)
    }
    static func makeSession(_ delegate: NoRedirectDelegate) -> URLSession {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.httpCookieStorage = nil; configuration.urlCredentialStorage = nil
        configuration.requestCachePolicy = .reloadIgnoringLocalCacheData
        configuration.timeoutIntervalForRequest = 30
        return URLSession(configuration: configuration, delegate: delegate, delegateQueue: nil)
    }
    public func transportEvidence() async -> RemoteTransportEvidence? { await relay?.transportEvidence() }
    public func transportUsageSample() async -> TransportUsageSample? { await relay?.transportUsageSample() }
    public func resumeTransportIfNeeded() async throws { try await relay?.resumeFromBackground() }
    public func enroll(token: String, deviceName: String) async throws {
        guard !closed else { throw LinkError.disconnected }
        guard let accounts else { throw LinkError.invalidPairingLink }
        try await accounts.enroll(token: token, name: deviceName)
    }
    public func claim(code: String, deviceName: String) async throws -> Connection {
        let response = try await json("claim", body: .object(["code": .string(code), "deviceName": .string(deviceName)]))
        try await validateHostIdentity(response)
        let connection = try Connection(claim: response, endpoint: endpoint, remote: peer)
        token = connection.token; return connection
    }
    func claimAccount(_ accountID: String, deviceName: String) async throws -> Connection {
        let response = try await json("account/claim", body: .object(["deviceName": .string(String(deviceName.prefix(80)))]))
        try await validateHostIdentity(response)
        let connection = try Connection(claim: response, endpoint: endpoint, remote: peer, gatewayAccountID: accountID)
        token = connection.token
        return connection
    }
    public func bootstrap() async throws -> JSONValue {
        let response = try await json("bootstrap")
        try await validateHostIdentity(response, required: true)
        guard response["schema"].string == "opl_link_studio_wire.v2" else { throw LinkError.invalidResponse }
        return response
    }
    func validateHostIdentity(_ response: JSONValue, required: Bool = false) async throws {
        guard let peer else { return }
        let hostID = response["host"]["id"].string
        if (required || hostID != nil), hostID != peer.hostDeviceID {
            await close()
            throw LinkError.identityChanged
        }
    }
    public func invoke(_ method: String, _ payload: JSONValue = .object([:]), requestID: String = UUID().uuidString) async throws -> JSONValue {
        let body = JSONValue.object(["method": .string(method), "payload": payload, "requestId": .string(requestID)])
        // The desktop LinkLoopback can stream a whole conversation up to 64 MiB.
        let maximum = method == "readThread" ? 64 * 1024 * 1024 : Self.jsonResponseLimit
        return try await json("invoke", body: body, maximum: maximum)["result"]
    }
    public func registerPush(apnsToken: String, publicKeyBase64: String, sandbox: Bool = false) async throws {
        _ = try await json("push/register", body: .object([
            "apnsToken": .string(apnsToken), "publicKey": .string(publicKeyBase64), "sandbox": .bool(sandbox)
        ]))
    }
    public func unregisterPush() async throws {
        _ = try await json("push/register", method: "DELETE")
    }
    public func disconnect() async throws {
        _ = try await json("disconnect", body: .object([:]))
        await accounts?.removeGrantAfterLocalConfirmation()
        await close()
    }
    public func close() async {
        guard !closed else { return }
        closed = true
        await relay?.close()
        await accounts?.close()
        session.invalidateAndCancel()
    }
    public func inspectUpload(_ id: String) async throws -> JSONValue { try await json("uploads/" + id) }
    public func removeUpload(_ id: String) async throws { _ = try await json("uploads/" + id, method: "DELETE") }

    static func isCompletedUploadStatus(_ status: String?) -> Bool {
        status == "complete" || status == "ready"
    }

    static func uploadPart(_ data: Data, offset: Int, managed: Bool) -> (end: Int, body: JSONValue) {
        // Managed HTTP wraps this base64 JSON in another base64 RPC body. Keep
        // one append within the existing RPC deadline on a TURN connection.
        let end = min(offset + (managed ? 131072 : 524288), data.count)
        return (end, .object(["offset": .number(Double(offset)), "base64": .string(data[offset..<end].base64EncodedString())]))
    }
    public func upload(_ attachment: Attachment, threadID: String?, cwd: String?, requestID: String) async throws -> JSONValue {
        var body: [String: JSONValue] = ["requestId": .string(requestID), "name": .string(attachment.name), "mimeType": .string(attachment.mimeType), "size": .number(Double(attachment.data.count)), "sha256": .string(attachment.sha256)]
        if let threadID { body["threadId"] = .string(threadID) }
        else if let cwd, !cwd.isEmpty { body["cwd"] = .string(cwd) }
        else { throw LinkError.invalidResponse }
        let created = try await json("uploads", body: .object(body))
        guard let id = created["id"].string, UUID(uuidString: id) != nil else { throw LinkError.invalidResponse }
        var offset = try RemoteWire.integer(created["receivedBytes"], maximum: attachment.data.count)
        guard offset == 0 else { throw LinkError.invalidResponse }
        do {
            while offset < attachment.data.count {
                try Task.checkCancellation()
                let (end, part) = Self.uploadPart(attachment.data, offset: offset, managed: relay != nil)
                let receipt = try await json("uploads/" + id, method: "PUT", body: part)
                guard receipt["id"].string == id, try RemoteWire.integer(receipt["receivedBytes"], maximum: attachment.data.count) == end, try RemoteWire.integer(receipt["size"], maximum: 10485760) == attachment.data.count else { throw LinkError.invalidResponse }
                offset = end
                if end == attachment.data.count { guard Self.isCompletedUploadStatus(receipt["status"].string) else { throw LinkError.invalidResponse } }
            }
            if attachment.data.isEmpty { guard Self.isCompletedUploadStatus(created["status"].string) else { throw LinkError.invalidResponse } }
            return .object(["uploadId": .string(id)])
        } catch {
            // Cleanup is not a replay of the turn. Unknown append never advances
            // the local offset, and this upload ID is never sent to startTurn.
            _ = try? await json("uploads/" + id, method: "DELETE")
            throw error
        }
    }
    public func download(threadID: String, relativePath: String) async throws -> URL {
        let file = FileManager.default.temporaryDirectory.appendingPathComponent("LinkDownload-" + UUID().uuidString + ".part")
        guard FileManager.default.createFile(atPath: file.path, contents: nil, attributes: [.protectionKey: FileProtectionType.complete]) else { throw LinkError.invalidResponse }
        let output = try FileHandle(forWritingTo: file)
        var offset = 0, expectedSize: Int?, etag: String?
        do {
            while true {
                try Task.checkCancellation()
                let query = [URLQueryItem(name: "threadId", value: threadID), URLQueryItem(name: "relativePath", value: relativePath), URLQueryItem(name: "offset", value: String(offset)), URLQueryItem(name: "length", value: "524288")]
                let response = try await http("download", query: query, headers: etag.map { ["If-Match": $0] } ?? [:], maximum: 524288)
                try Self.validate(status: response.status, data: response.data)
                guard let newETag = response.headers["etag"], !newETag.isEmpty,
                      let sizeString = response.headers["x-opl-file-size"], let size = Int(sizeString), (0...268435456).contains(size),
                      response.headers["x-opl-file-offset"] == String(offset), let eof = response.headers["x-opl-file-eof"], ["true", "false"].contains(eof),
                      (etag == nil || etag == newETag), (expectedSize == nil || expectedSize == size),
                      response.data.count <= size - offset, (eof == "true") == (offset + response.data.count == size),
                      eof == "true" || !response.data.isEmpty else { throw LinkError.invalidResponse }
                etag = newETag; expectedSize = size
                try output.write(contentsOf: response.data); offset += response.data.count
                if eof == "true" { try output.close(); return file }
            }
        } catch { try? output.close(); try? FileManager.default.removeItem(at: file); throw error }
    }
    public func events(afterSeq: Int? = nil, partial: Bool = false) -> AsyncThrowingStream<OwnerEvent, Error> {
        AsyncThrowingStream { continuation in
            let task = Task {
                do {
                    guard !closed else { throw LinkError.disconnected }
                    let query = Self.eventQuery(afterSeq: afterSeq, partial: partial)
                    if let relay {
                        let generation = try await relay.sessionEpoch(), id = UUID().uuidString
                        do {
                            let head = try await remoteOpen(relay, id: id, generation: generation, path: "events", query: query, method: "GET", body: nil, headers: ["Accept": "text/event-stream"])
                            try Self.validate(status: head.status, data: Data())
                            guard head.headers["content-type"]?.contains("text/event-stream") == true else { throw LinkError.invalidResponse }
                            var parser = SSEByteParser(), length = 0
                            while true {
                                try Task.checkCancellation()
                                let read = try await relay.rpc("loopback.call", .object(["op": .string("http.read"), "id": .string(id)]), timeout: 25, session: generation)
                                guard let encoded = read["data"].string, let done = read["done"].bool else { throw LinkError.invalidResponse }
                                let bytes = try RemoteWire.unbase64(encoded); length += bytes.count
                                guard length <= 64 * 1024 * 1024, bytes.count <= 1024 * 1024 else { throw LinkError.invalidResponse }
                                for byte in bytes { if let value = try parser.byte(byte) { continuation.yield(try OwnerEvent(value)) } }
                                if done { break }
                            }
                        } catch { await remoteClose(relay, id: id, generation: generation); throw error }
                        await remoteClose(relay, id: id, generation: generation)
                    } else {
                        var request = try makeRequest("events", query: query, headers: ["Accept": "text/event-stream"]); request.timeoutInterval = 60
                        let (bytes, response) = try await session.bytes(for: request)
                        try Self.validate(response, data: Data())
                        guard (response as? HTTPURLResponse)?.value(forHTTPHeaderField: "Content-Type")?.contains("text/event-stream") == true else { throw LinkError.invalidResponse }
                        var parser = SSEByteParser(), length = 0
                        do {
                            for try await byte in bytes {
                                try Task.checkCancellation(); length += 1
                                guard length <= 64 * 1024 * 1024 else { throw LinkError.invalidResponse }
                                if let value = try parser.byte(byte) { continuation.yield(try OwnerEvent(value)) }
                            }
                        } catch { throw LinkError.normalizeTransportError(error) }
                    }
                    continuation.finish()
                } catch { continuation.finish(throwing: LinkError.normalizeTransportError(error)) }
            }
            continuation.onTermination = { _ in task.cancel() }
        }
    }
    private struct HTTPResult { let status: Int; let headers: [String: String]; let data: Data }
    private static let jsonResponseLimit = 16 * 1024 * 1024
    private func json(_ path: String, method: String? = nil, body: JSONValue? = nil, maximum: Int = jsonResponseLimit) async throws -> JSONValue {
        let response = try await http(path, method: method ?? (body == nil ? "GET" : "POST"), body: body,
                                      headers: ["Accept-Encoding": "gzip"], maximum: maximum)
        return try Self.decodeJSONResponse(status: response.status, contentEncoding: response.headers["content-encoding"],
                                           data: response.data, maximum: maximum, viaRelay: relay != nil)
    }
    static func decodeJSONResponse(status: Int, contentEncoding: String?, data: Data, maximum: Int, viaRelay: Bool) throws -> JSONValue {
        let gzipped = contentEncoding?.lowercased().contains("gzip") == true
        // URLSession can deliver decoded bytes while retaining the original encoding header.
        let decoded = gzipped && (viaRelay || data.starts(with: [0x1f, 0x8b]))
            ? try Gzip.decompress(data, maximum: maximum)
            : data
        try validate(status: status, data: decoded)
        return try RemoteWire.decode(decoded, maximum: maximum)
    }
    private func http(_ path: String, query: [URLQueryItem] = [], method: String = "GET", body: JSONValue? = nil, headers: [String: String] = [:], maximum: Int) async throws -> HTTPResult {
        guard !closed else { throw LinkError.disconnected }
        if let relay {
            let generation = try await relay.sessionEpoch(), id = UUID().uuidString
            do {
                let head = try await remoteOpen(relay, id: id, generation: generation, path: path, query: query, method: method, body: body, headers: headers)
                var data = Data()
                while true {
                    try Task.checkCancellation()
                    let read = try await relay.rpc("loopback.call", .object(["op": .string("http.read"), "id": .string(id)]), timeout: 25, session: generation)
                    guard let encoded = read["data"].string, let done = read["done"].bool else { throw LinkError.invalidResponse }
                    let part = try RemoteWire.unbase64(encoded)
                    guard part.count <= 1024 * 1024, data.count + part.count <= maximum else { throw LinkError.invalidResponse }
                    data.append(part); if done { break }
                }
                await remoteClose(relay, id: id, generation: generation)
                return HTTPResult(status: head.status, headers: head.headers, data: data)
            } catch { await remoteClose(relay, id: id, generation: generation); throw error }
        }
        let request = try makeRequest(path, query: query, method: method, body: body, headers: headers)
        let data: Data, response: URLResponse
        do { (data, response) = try await session.data(for: request) }
        catch { throw LinkError.normalizeTransportError(error) }
        guard data.count <= maximum, let http = response as? HTTPURLResponse else { throw LinkError.invalidResponse }
        return HTTPResult(status: http.statusCode, headers: Dictionary(uniqueKeysWithValues: http.allHeaderFields.map { (String(describing: $0.key).lowercased(), String(describing: $0.value)) }), data: data)
    }
    private func remoteOpen(_ relay: RelayTransport, id: String, generation: UUID, path: String, query: [URLQueryItem] = [], method: String, body: JSONValue?, headers: [String: String]) async throws -> HTTPResult {
        var requestHeaders = headers
        if let token { requestHeaders["Authorization"] = "Bearer " + token }
        if generation == legacyLoopbackEpoch { requestHeaders.removeValue(forKey: "Accept-Encoding") }
        let (head, legacyHost) = try await Self.openLoopback(headers: requestHeaders) { headers in
            let params = try Self.remoteOpenParameters(id: id, path: path, query: query, method: method, body: body, headers: headers)
            return try await relay.rpc("loopback.call", params, session: generation)
        }
        if legacyHost { legacyLoopbackEpoch = generation }
        let status = try RemoteWire.integer(head["status"], minimum: 100, maximum: 599)
        guard case .array = head["headers"] else { throw LinkError.invalidResponse }
        var resultHeaders: [String: String] = [:]
        for pair in head["headers"].array {
            guard pair.array.count == 2, let name = pair.array[0].string?.lowercased(), let value = pair.array[1].string, !name.isEmpty, resultHeaders[name] == nil, !value.contains("\r"), !value.contains("\n") else { throw LinkError.invalidResponse }
            resultHeaders[name] = value
        }
        // A redirect never leaves the approved virtual origin or consumes credentials.
        guard !(300...399).contains(status) else { throw LinkError.invalidResponse }
        return HTTPResult(status: status, headers: resultHeaders, data: Data())
    }
    static func openLoopback(headers: [String: String], send: ([String: String]) async throws -> JSONValue) async throws -> (head: JSONValue, legacyHost: Bool) {
        do { return (try await send(headers), false) }
        catch let error as LinkError where error == RelayTransport.loopbackHeaderRejection && headers["Accept-Encoding"] != nil {
            // The legacy adapter rejects this header before allocating a handle or invoking the route.
            var fallback = headers
            fallback.removeValue(forKey: "Accept-Encoding")
            return (try await send(fallback), true)
        }
    }
    static func remoteOpenParameters(id: String, path: String, query: [URLQueryItem] = [], method: String, body: JSONValue?, headers: [String: String]) throws -> JSONValue {
        guard !path.contains(".."), !path.hasPrefix("/"), !path.contains("?") else { throw LinkError.invalidEndpoint }
        var components = URLComponents(); components.path = "/api/link/" + path; if !query.isEmpty { components.queryItems = query }
        var requestHeaders = headers; if requestHeaders["Accept"] == nil { requestHeaders["Accept"] = "application/json" }
        var params: [String: JSONValue] = ["op": .string("http.open"), "id": .string(id), "port": .number(43177), "path": .string(components.string!), "method": .string(method)]
        if let body {
            requestHeaders["Content-Type"] = "application/json"
            let encoder = JSONEncoder(); encoder.outputFormatting = .withoutEscapingSlashes
            params["body"] = .string(try encoder.encode(body).base64EncodedString())
        }
        params["headers"] = .array(requestHeaders.sorted { $0.key < $1.key }.map { .array([.string($0.key.lowercased()), .string($0.value)]) })
        return .object(params)
    }
    static func eventQuery(afterSeq: Int? = nil, partial: Bool = false) -> [URLQueryItem] {
        var query: [URLQueryItem] = []
        if partial { query.append(URLQueryItem(name: "partial", value: "1")) }
        if let afterSeq, afterSeq > 0 { query.append(URLQueryItem(name: "afterSeq", value: String(afterSeq))) }
        return query
    }
    private func remoteClose(_ relay: RelayTransport, id: String, generation: UUID) async {
        // Stream cancellation must still release its exact old-session handle.
        // An unstructured cleanup task does not inherit the cancelled consumer.
        await Task { _ = try? await relay.rpc("loopback.call", .object(["op": .string("close"), "id": .string(id)]), timeout: 5, session: generation) }.value
    }
    private func makeRequest(_ path: String, query: [URLQueryItem] = [], method: String = "GET", body: JSONValue? = nil, headers: [String: String] = [:]) throws -> URLRequest {
        #if DEBUG
        let allowLoopback = ProcessInfo.processInfo.environment["OPL_LINK_ALLOW_LOOPBACK_HTTP"] == "1"
        #else
        let allowLoopback = false
        #endif
        let validated = try Endpoint(endpoint.url.absoluteString, allowLoopbackHTTP: allowLoopback)
        guard allowLoopback, ["localhost", "127.0.0.1", "::1", "[::1]"].contains(validated.url.host ?? "") else { throw LinkError.invalidPairingLink }
        var components = URLComponents(url: validated.route(path), resolvingAgainstBaseURL: false)!; if !query.isEmpty { components.queryItems = query }
        var request = URLRequest(url: components.url!); request.httpMethod = method
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        // Suppress URLSession's automatic compression negotiation for SSE and range downloads.
        request.setValue("identity", forHTTPHeaderField: "Accept-Encoding")
        for (key, value) in headers { request.setValue(value, forHTTPHeaderField: key) }
        if let token { request.setValue("Bearer " + token, forHTTPHeaderField: "Authorization") }
        if let body { request.setValue("application/json", forHTTPHeaderField: "Content-Type"); request.httpBody = try JSONEncoder().encode(body) }
        return request
    }
    private static func validate(_ response: URLResponse, data: Data) throws {
        guard let response = response as? HTTPURLResponse else { throw LinkError.invalidResponse }
        try validate(status: response.statusCode, data: data)
    }
    private static func validate(status: Int, data: Data) throws {
        guard (200...299).contains(status) else {
            let error = try? RemoteWire.decode(data)
            throw LinkError.server(status, error?["error"]["code"].string ?? "http_error", error?["error"]["message"].string ?? "连接未完成，请稍后重试。")
        }
    }
}
