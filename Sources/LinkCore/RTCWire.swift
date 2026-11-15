import Foundation

/// Payload-free evidence. WSS Relay is distinct from an ICE TURN relay pair.
public struct RemoteTransportEvidence: Codable, Equatable, Sendable {
    public let selectedTransport: String
    public let localCandidateType: String?
    public let remoteCandidateType: String?
    public let candidatePairState: String?
    public let bytesSent: Int
    public let bytesReceived: Int
    public let directAttempted: Bool
    public let relayFallback: Bool
    public func encode(to encoder: Encoder) throws {
        var values = encoder.container(keyedBy: CodingKeys.self)
        try values.encode(selectedTransport, forKey: .selectedTransport)
        try values.encode(localCandidateType, forKey: .localCandidateType)
        try values.encode(remoteCandidateType, forKey: .remoteCandidateType)
        try values.encode(candidatePairState, forKey: .candidatePairState)
        try values.encode(bytesSent, forKey: .bytesSent); try values.encode(bytesReceived, forKey: .bytesReceived)
        try values.encode(directAttempted, forKey: .directAttempted); try values.encode(relayFallback, forKey: .relayFallback)
    }
}

struct RTCIceServer: Sendable {
    let urls: [String]
    let username: String?
    let credential: String?
    init(_ value: JSONValue) throws {
        let values = value["urls"].string.map { [$0] } ?? value["urls"].array.compactMap(\.string)
        guard !values.isEmpty, values.count <= 16, value["urls"].string != nil || values.count == value["urls"].array.count,
              values.allSatisfy({ $0.utf8.count <= 2048 && ["stun", "stuns", "turn", "turns"].contains(String($0.prefix(while: { $0 != ":" }))) }),
              value["username"] == .null || value["username"].string != nil,
              value["credential"] == .null || value["credential"].string != nil else { throw LinkError.invalidResponse }
        urls = values; username = value["username"].string; credential = value["credential"].string
    }
    func forAttempt(turn: Bool) -> RTCIceServer? {
        let filtered = urls.filter { turn ? $0.hasPrefix("turn:") || $0.hasPrefix("turns:") : $0.hasPrefix("stun:") || $0.hasPrefix("stuns:") }
        return filtered.isEmpty ? nil : RTCIceServer(urls: filtered, username: turn ? username : nil, credential: turn ? credential : nil)
    }
    private init(urls: [String], username: String?, credential: String?) { self.urls = urls; self.username = username; self.credential = credential }
}

/// DSH Remote f214c5a rtc-chunking.ts: RTCH, network byte order, 8 KiB chunks.
struct RTCChunkCodec {
    private struct Assembly { let total: Int; var data: Data; var next: Int; var updated: Date }
    private var sequence: UInt32 = 1
    private var assemblies: [UInt32: Assembly] = [:]
    static let chunkBytes = 8192
    static let maxBytes = 4 * 1024 * 1024
    mutating func encode(_ data: Data) throws -> [Data] {
        guard data.count <= Self.maxBytes else { throw LinkError.invalidResponse }
        if data.count <= Self.chunkBytes { return [data] }
        let id = sequence; sequence = id == .max ? 1 : id + 1
        let total = (data.count + Self.chunkBytes - 1) / Self.chunkBytes
        return (0..<total).map { index in
            var frame = Data("RTCH".utf8)
            frame.append(contentsOf: [UInt8(truncatingIfNeeded: id >> 24), UInt8(truncatingIfNeeded: id >> 16), UInt8(truncatingIfNeeded: id >> 8), UInt8(truncatingIfNeeded: id), UInt8(index >> 8), UInt8(index & 255), UInt8(total >> 8), UInt8(total & 255)])
            frame.append(data.subdata(in: (index * Self.chunkBytes)..<min(data.count, (index + 1) * Self.chunkBytes)))
            return frame
        }
    }
    mutating func decode(_ frame: Data, now: Date = Date()) throws -> Data? {
        guard frame.count <= Self.maxBytes else { throw LinkError.invalidResponse }
        guard frame.prefix(4) == Data("RTCH".utf8) else { return frame }
        guard frame.count >= 12 else { throw LinkError.invalidResponse }
        let bytes = [UInt8](frame.prefix(12))
        let id = UInt32(bytes[4]) << 24 | UInt32(bytes[5]) << 16 | UInt32(bytes[6]) << 8 | UInt32(bytes[7])
        let index = Int(bytes[8]) << 8 | Int(bytes[9]), total = Int(bytes[10]) << 8 | Int(bytes[11]), length = frame.count - 12
        guard id != 0, (2...512).contains(total), index < total, length <= Self.chunkBytes,
              index == total - 1 ? length > 0 : length == Self.chunkBytes else { throw LinkError.invalidResponse }
        assemblies = assemblies.filter { now.timeIntervalSince($0.value.updated) <= 30 }
        if assemblies[id] == nil {
            guard index == 0, assemblies.count < 8 else { throw LinkError.invalidResponse }
            assemblies[id] = Assembly(total: total, data: Data(), next: 0, updated: now)
        }
        guard var assembly = assemblies[id], assembly.total == total, assembly.next == index,
              assembly.data.count + length <= Self.maxBytes else { assemblies[id] = nil; throw LinkError.invalidResponse }
        assembly.data.append(frame.dropFirst(12)); assembly.next += 1; assembly.updated = now
        if assembly.next == total { assemblies[id] = nil; return assembly.data }
        assemblies[id] = assembly; return nil
    }
}

struct RTCSelectedPath: Equatable, Sendable {
    let transport: String
    let localType: String
    let remoteType: String
    let state: String

    /// Reports are reduced here and addresses never leave this function.
    static func inspect(_ entries: [JSONValue]) -> RTCSelectedPath? {
        var byID: [String: JSONValue] = [:]
        for entry in entries { if let id = entry["id"].string { byID[id] = entry } }
        let selected = entries.filter { $0["type"].string == "transport" }.compactMap { $0["selectedCandidatePairId"].string }.compactMap { byID[$0] }
        let nominated = entries.filter { $0["type"].string == "candidate-pair" && ($0["nominated"].bool == true || $0["selected"].bool == true) }
        for pair in selected + nominated {
            guard pair["state"].string == "succeeded", let localID = pair["localCandidateId"].string, let remoteID = pair["remoteCandidateId"].string,
                  let local = byID[localID], let remote = byID[remoteID], let lt = local["candidateType"].string, let rt = remote["candidateType"].string,
                  ["host", "srflx", "prflx", "relay"].contains(lt), ["host", "srflx", "prflx", "relay"].contains(rt) else { continue }
            let ls = scope(local["address"].string ?? local["ip"].string), rs = scope(remote["address"].string ?? remote["ip"].string)
            let localScopes = ["private", "link-local", "loopback"]
            let nonLan = ["public", "cgnat", "reserved"]
            let hostPair = lt == "host" && rt == "host" && !nonLan.contains(ls) && !nonLan.contains(rs)
            let lanPair = ["host", "prflx"].contains(lt) && ["host", "prflx"].contains(rt) && ((localScopes.contains(ls) && localScopes.contains(rs)) || (lt == "host" && localScopes.contains(ls) && rt == "prflx" && rs == "unknown") || (rt == "host" && localScopes.contains(rs) && lt == "prflx" && ls == "unknown"))
            return Self(transport: lt == "relay" || rt == "relay" ? "turn" : hostPair || lanPair ? "lan" : "p2p", localType: lt, remoteType: rt, state: "succeeded")
        }
        return nil
    }
    private static func scope(_ raw: String?) -> String {
        guard let raw, !raw.isEmpty else { return "unknown" }
        let value = raw.lowercased()
        if value.hasSuffix(".local") { return "unknown" }
        let parts = value.split(separator: ".").compactMap { Int($0) }
        if parts.count == 4, parts.allSatisfy({ (0...255).contains($0) }) {
            if parts[0] == 0 || parts[0] >= 224 { return "reserved" }
            if parts[0] == 127 { return "loopback" }
            if parts[0] == 169 && parts[1] == 254 { return "link-local" }
            if parts[0] == 100 && (64...127).contains(parts[1]) { return "cgnat" }
            if parts[0] == 10 || (parts[0] == 172 && (16...31).contains(parts[1])) || (parts[0] == 192 && parts[1] == 168) { return "private" }
            return "public"
        }
        if value == "::1" { return "loopback" }
        if value.hasPrefix("fe80:") { return "link-local" }
        if value.hasPrefix("fd7a:115c:a1e0:") { return "cgnat" }
        if value.hasPrefix("fc") || value.hasPrefix("fd") { return "private" }
        if value.hasPrefix("ff") { return "reserved" }
        return value.contains(":") ? "public" : "unknown"
    }
}
