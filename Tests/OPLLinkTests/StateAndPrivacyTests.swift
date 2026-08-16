import XCTest
@testable import OPL_Link

final class StateAndPrivacyTests: XCTestCase {
    func testPairingStateMachineCoversPairAndRevokeLifecycle() throws {
        var machine = PairingStateMachine()
        try machine.apply(.invitationValidated)
        try machine.apply(.beginClaim)
        try machine.apply(.claimAccepted)
        try machine.apply(.desktopConfirmed)
        try machine.apply(.transportUnavailable)
        try machine.apply(.transportConnected)
        try machine.apply(.canonicalRefreshSucceeded)
        XCTAssertEqual(machine.state, .pairedReady)
        try machine.apply(.revokeStarted)
        XCTAssertEqual(machine.state, .revoking)
        try machine.apply(.revokeCompleted)
        XCTAssertEqual(machine.state, .revoked)
        try machine.apply(.requireNewInvitation)
        XCTAssertEqual(machine.state, .inviteRequired)
    }

    func testInvalidStateTransitionDoesNotChangeState() {
        var machine = PairingStateMachine()
        XCTAssertThrowsError(try machine.apply(.canonicalRefreshSucceeded))
        XCTAssertEqual(machine.state, .inviteRequired)
    }

    func testKeychainClearRemovesPairMaterial() throws {
        let keychain = InMemoryKeychainStore()
        let store = PairSecretStore(keychain: keychain)
        let material = DemoPairingMaterial.make().ios
        try store.save(material)
        XCTAssertNotNil(try store.load())
        try store.clear()
        XCTAssertNil(try store.load())
        XCTAssertTrue(keychain.isEmpty)
    }

    func testSensitiveLogFieldsAreNeverReturned() {
        let fields = SensitiveLogPolicy.safeFields([
            "state": "paired_ready",
            "task_text": "private content",
            "workspace_path": "/Users/private",
            "usersig": "secret",
            "request_id": "opaque-id",
        ])
        XCTAssertEqual(fields["state"], "paired_ready")
        XCTAssertEqual(fields["request_id"], "opaque-id")
        XCTAssertNil(fields["task_text"])
        XCTAssertNil(fields["workspace_path"])
        XCTAssertNil(fields["usersig"])
        XCTAssertFalse(SensitiveLogPolicy.event(name: "refresh", state: .pairedReady).contains("private content"))
    }

    func testProtectedProjectionStorageRoundTripAndClear() throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent("opl-link-test-\(UUID().uuidString)")
        let storage = ProtectedAppStorage(directory: directory)
        let snapshot = LocalSnapshot(tasks: [TaskSummary(id: "task", title: "只读投影", status: .completed)], draft: "未发送")
        try storage.save(snapshot)
        let loaded = try storage.load()
        XCTAssertEqual(loaded.draft, snapshot.draft)
        XCTAssertEqual(loaded.tasks.map(\.id), snapshot.tasks.map(\.id))
        XCTAssertEqual(loaded.tasks.map(\.title), snapshot.tasks.map(\.title))
        XCTAssertEqual(loaded.tasks.map(\.status), snapshot.tasks.map(\.status))
        XCTAssertEqual(loaded.tasks[0].updatedAt.timeIntervalSince(snapshot.tasks[0].updatedAt), 0, accuracy: 1.0)
        try storage.clear()
        XCTAssertEqual(try storage.load(), LocalSnapshot())
    }
}
