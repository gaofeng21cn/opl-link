import XCTest
@testable import LinkCore

final class TransportUsageTests: XCTestCase {
    private func sample(_ session: UUID, _ path: String, _ sent: Int, _ received: Int) -> TransportUsageSample {
        TransportUsageSample(session: session, evidence: RemoteTransportEvidence(selectedTransport: path, localCandidateType: nil, remoteCandidateType: nil, candidatePairState: nil, bytesSent: sent, bytesReceived: received, directAttempted: true, relayFallback: path == "relay"))
    }
    func testRepeatedSamplesAndReconnectCountOnlyNewBytes() {
        let first = UUID(), second = UUID(); var usage = TransportUsage()
        usage.record(sample(first, "lan", 100, 50)); usage.record(sample(first, "lan", 100, 50))
        usage.record(sample(first, "lan", 120, 60)); usage.record(sample(second, "turn", 20, 10))
        XCTAssertEqual(usage.totalBytes, 210); XCTAssertEqual(usage.relayedBytes, 30)
        XCTAssertEqual(usage.relayShare!, 30.0 / 210, accuracy: 0.0001)
    }
    func testResetDoesNotRecountTheLiveConnection() {
        let id = UUID(); var usage = TransportUsage()
        usage.record(sample(id, "relay", 100, 50)); usage.reset()
        usage.record(sample(id, "relay", 110, 52))
        XCTAssertEqual(usage.totalBytes, 12)
    }
    func testIceMigrationDoesNotMisattributeInterveningBytes() {
        let id = UUID(); var usage = TransportUsage()
        usage.record(sample(id, "p2p", 100, 50)); usage.record(sample(id, "turn", 120, 60))
        XCTAssertEqual(usage.unclassifiedBytes, 30); XCTAssertEqual(usage.relayedBytes, 0)
        usage.record(sample(id, "turn", 130, 65)); XCTAssertEqual(usage.relayedBytes, 15)
    }
    func testReportPreservesTotalsWithoutLocalSessionIdentity() throws {
        let id = UUID(); var usage = TransportUsage(); usage.record(sample(id, "relay", 20, 10))
        let report = usage.report(); XCTAssertFalse(report.contains(id.uuidString))
        let encoder = JSONEncoder(); let restored = try JSONDecoder().decode(TransportUsage.self, from: encoder.encode(usage))
        XCTAssertEqual(restored.paths, usage.paths); XCTAssertEqual(restored.totalBytes, 30)
    }
    func testInvalidAndRegressingCountersCannotReduceTotals() {
        let id = UUID(); var usage = TransportUsage()
        usage.record(sample(id, "lan", 100, 50)); usage.record(sample(id, "lan", 90, 40))
        usage.record(sample(id, "unsupported", 500, 500)); usage.record(sample(id, "relay", -1, 0))
        XCTAssertEqual(usage.totalBytes, 150)
    }
}
