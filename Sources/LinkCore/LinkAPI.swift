import Foundation

private final class NoRedirectDelegate: NSObject, URLSessionTaskDelegate, @unchecked Sendable {
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        // Pairing and bearer requests never follow redirects, including a proxy login redirect.
        completionHandler(nil)
    }
}

public struct OwnerEvent: Equatable, Sendable {
    public let method: String
    public let params: JSONValue
    public init(_ value: JSONValue) throws {
        guard let method = value["method"].string else { throw LinkError.invalidResponse }
        self.method = method; self.params = value["params"]
    }
}

public struct SSEParser: Sendable {
    private var dataLines: [String] = []
    public init() {}
    public mutating func line(_ line: String) throws -> JSONValue? {
        if line.isEmpty {
            defer { dataLines.removeAll(keepingCapacity: true) }
            guard !dataLines.isEmpty else { return nil }
            return try JSONValue.decode(Data(dataLines.joined(separator: "\n").utf8))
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
    private let token: String?
    private let session: URLSession
    private let delegate: NoRedirectDelegate
    public init(endpoint: Endpoint, token: String? = nil) {
        self.endpoint = endpoint; self.token = token
        delegate = NoRedirectDelegate()
        let configuration = URLSessionConfiguration.ephemeral
        configuration.httpCookieStorage = nil; configuration.urlCredentialStorage = nil
        configuration.requestCachePolicy = .reloadIgnoringLocalCacheData
        configuration.timeoutIntervalForRequest = 30
        session = URLSession(configuration: configuration, delegate: delegate, delegateQueue: nil)
    }
    public func claim(code: String, deviceName: String) async throws -> Connection {
        let response = try await json("claim", body: .object(["code": .string(code), "deviceName": .string(deviceName)]))
        return try Connection(claim: response, endpoint: endpoint)
    }
    public func bootstrap() async throws -> JSONValue {
        let response = try await json("bootstrap")
        guard response["schema"].string == "opl_link_studio_wire.v2" else { throw LinkError.invalidResponse }
        return response
    }
    public func invoke(_ method: String, _ payload: JSONValue = .object([:]), requestID: String = UUID().uuidString) async throws -> JSONValue {
        try await json("invoke", body: .object(["method": .string(method), "payload": payload, "requestId": .string(requestID)]))["result"]
    }
    public func disconnect() async throws { _ = try await json("disconnect", body: .object([:])) }
    public func download(threadID: String, relativePath: String) async throws -> URL {
        let request = try makeRequest("download", body: .object(["threadId": .string(threadID), "relativePath": .string(relativePath)]))
        let (location, response) = try await session.download(for: request)
        do {
            let attributes = try FileManager.default.attributesOfItem(atPath: location.path)
            let size = (attributes[.size] as? NSNumber)?.int64Value ?? 0
            guard size <= 256 * 1024 * 1024 else { throw LinkError.oversizedFile }
            if let http = response as? HTTPURLResponse, !(200...299).contains(http.statusCode) {
                let errorData = size <= 65536 ? try Data(contentsOf: location) : Data()
                try Self.validate(response, data: errorData)
            }
            try Self.validate(response, data: Data())
            return location
        } catch { try? FileManager.default.removeItem(at: location); throw error }
    }
    public func events() -> AsyncThrowingStream<OwnerEvent, Error> {
        AsyncThrowingStream { continuation in
            let task = Task {
                do {
                    var request = try makeRequest("events")
                    request.setValue("text/event-stream", forHTTPHeaderField: "Accept")
                    request.timeoutInterval = 60
                    let (bytes, response) = try await session.bytes(for: request)
                    try Self.validate(response, data: Data())
                    guard (response as? HTTPURLResponse)?.value(forHTTPHeaderField: "Content-Type")?.contains("text/event-stream") == true else { throw LinkError.invalidResponse }
                    var parser = SSEByteParser()
                    for try await byte in bytes {
                        try Task.checkCancellation()
                        if let value = try parser.byte(byte) { continuation.yield(try OwnerEvent(value)) }
                    }
                    continuation.finish()
                } catch { continuation.finish(throwing: error) }
            }
            continuation.onTermination = { _ in task.cancel() }
        }
    }
    private func json(_ path: String, body: JSONValue? = nil) async throws -> JSONValue {
        let request = try makeRequest(path, body: body)
        let (data, response) = try await session.data(for: request)
        try Self.validate(response, data: data)
        guard data.count <= 16 * 1024 * 1024 else { throw LinkError.invalidResponse }
        return try JSONValue.decode(data)
    }
    private func makeRequest(_ path: String, body: JSONValue? = nil) throws -> URLRequest {
        // Revalidate persisted/decoded endpoints under this process's build policy.
        // A Debug loopback connection in Keychain never enables HTTP in Release.
        #if DEBUG
        let allowLoopback = ProcessInfo.processInfo.environment["OPL_LINK_ALLOW_LOOPBACK_HTTP"] == "1"
        #else
        let allowLoopback = false
        #endif
        let validated = try Endpoint(endpoint.url.absoluteString, allowLoopbackHTTP: allowLoopback)
        var request = URLRequest(url: validated.route(path))
        request.httpMethod = body == nil ? "GET" : "POST"
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        if let token { request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization") }
        if let body {
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try JSONEncoder().encode(body)
        }
        return request
    }
    private static func validate(_ response: URLResponse, data: Data) throws {
        guard let response = response as? HTTPURLResponse else { throw LinkError.invalidResponse }
        guard (200...299).contains(response.statusCode) else {
            let error = try? JSONValue.decode(data)
            throw LinkError.server(response.statusCode, error?["error"]["code"].string ?? "http_error", error?["error"]["message"].string ?? "连接未完成，请稍后重试。")
        }
    }
}
