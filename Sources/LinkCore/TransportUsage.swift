import Foundation

/// The ID is local to this process and is never included in an exported report.
public struct TransportUsageSample: Sendable {
    public let session: UUID
    public let evidence: RemoteTransportEvidence
    public init(session: UUID, evidence: RemoteTransportEvidence) { self.session = session; self.evidence = evidence }
}

public struct TransportByteCount: Codable, Equatable, Sendable {
    public var sent: Int = 0
    public var received: Int = 0
    public var total: Int { sent + received }
    public init(sent: Int = 0, received: Int = 0) { self.sent = sent; self.received = received }
}

/// Observed Noise payload bytes, not wire overhead or provider-billed traffic.
public struct TransportUsage: Codable, Sendable {
    public private(set) var startedAt: Date = Date()
    public private(set) var paths: [String: TransportByteCount] = [:]
    public private(set) var lastObservedAt: Date?
    private var session: UUID?
    private var previous = TransportByteCount()
    private var previousPath: String?
    private enum CodingKeys: String, CodingKey { case startedAt, paths, lastObservedAt }
    public init() {}
    public var totalBytes: Int { paths.values.reduce(0) { $0 + $1.total } }
    public var relayedBytes: Int { (paths["turn"]?.total ?? 0) + (paths["relay"]?.total ?? 0) }
    public var unclassifiedBytes: Int { paths["unclassified"]?.total ?? 0 }
    public var relayShare: Double? {
        let classified = totalBytes - unclassifiedBytes
        return classified > 0 ? Double(relayedBytes) / Double(classified) : nil
    }
    public mutating func record(_ sample: TransportUsageSample, at date: Date = Date()) {
        let e = sample.evidence
        guard ["lan", "p2p", "turn", "relay"].contains(e.selectedTransport), e.bytesSent >= 0, e.bytesReceived >= 0 else { return }
        if sample.session != session { session = sample.session; previous = TransportByteCount(); previousPath = nil }
        let delta = TransportByteCount(sent: max(0, e.bytesSent - previous.sent), received: max(0, e.bytesReceived - previous.received))
        // An ICE migration between samples cannot attribute the intervening bytes.
        let path = previousPath == nil || previousPath == e.selectedTransport ? e.selectedTransport : "unclassified"
        var count = paths[path] ?? TransportByteCount(); count.sent += delta.sent; count.received += delta.received; paths[path] = count
        previous.sent = max(previous.sent, e.bytesSent); previous.received = max(previous.received, e.bytesReceived)
        previousPath = e.selectedTransport; lastObservedAt = date
    }
    public mutating func reset() {
        // Preserve the current baseline so the next poll cannot recount old bytes.
        paths = [:]; startedAt = Date(); lastObservedAt = nil
    }
    public func report() -> String {
        let encoder = JSONEncoder(); encoder.outputFormatting = [.prettyPrinted, .sortedKeys]; encoder.dateEncodingStrategy = .iso8601
        return (try? String(decoding: encoder.encode(self), as: UTF8.self)) ?? "{}"
    }
}
