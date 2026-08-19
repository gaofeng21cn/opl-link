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
            "conversation_text": "private content",
            "task_text": "private content",
            "workspace_path": "/Users/private",
            "usersig": "secret",
            "request_id": "opaque-id",
        ])
        XCTAssertEqual(fields["state"], "paired_ready")
        XCTAssertEqual(fields["request_id"], "opaque-id")
        XCTAssertNil(fields["conversation_text"])
        XCTAssertNil(fields["task_text"])
        XCTAssertNil(fields["workspace_path"])
        XCTAssertNil(fields["usersig"])
        XCTAssertFalse(SensitiveLogPolicy.event(name: "refresh", state: .pairedReady).contains("private content"))
    }

    func testProtectedProjectionStorageRoundTripAndClear() throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent("opl-link-test-\(UUID().uuidString)")
        let storage = ProtectedAppStorage(directory: directory, keychain: InMemoryKeychainStore())
        let snapshot = LocalSnapshot(conversations: [ConversationSummary(id: "thread", title: "只读投影", status: .completed)], draft: "未发送")
        try storage.save(snapshot)
        let loaded = try storage.load()
        XCTAssertEqual(loaded.draft, snapshot.draft)
        XCTAssertEqual(loaded.conversations.map(\.id), snapshot.conversations.map(\.id))
        XCTAssertEqual(loaded.conversations.map(\.title), snapshot.conversations.map(\.title))
        XCTAssertEqual(loaded.conversations.map(\.status), snapshot.conversations.map(\.status))
        XCTAssertEqual(loaded.conversations[0].updatedAt.timeIntervalSince(snapshot.conversations[0].updatedAt), 0, accuracy: 1.0)
        try storage.clear()
        XCTAssertEqual(try storage.load(), LocalSnapshot())
    }

    func testLegacyTaskProjectionMigratesToConversationStorage() throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent("opl-link-legacy-projection-\(UUID().uuidString)")
        let storage = ProtectedAppStorage(directory: directory, keychain: InMemoryKeychainStore())
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        let legacyURL = directory.appendingPathComponent("local-projection.json")
        let conversation = ConversationSummary(id: "thread-legacy", title: "旧版投影", status: .completed, updatedAt: Date(timeIntervalSince1970: 1))
        let legacy = JSONValue.object([
            "tasks": try JSONValue.encoded([conversation]),
            "draft": .string("保留草稿"),
        ])
        try WireJSON.encoder().encode(legacy).write(to: legacyURL, options: [.atomic])

        let loaded = try storage.load()
        XCTAssertEqual(loaded.conversations, [conversation])
        XCTAssertEqual(loaded.draft, "保留草稿")
        XCTAssertFalse(FileManager.default.fileExists(atPath: legacyURL.path))

        try storage.save(loaded)
        let saved = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: storage.fileURL)) as? [String: Any])
        XCTAssertEqual(Set(saved.keys), ["version", "nonce", "ciphertext"])
        XCTAssertNil(saved["conversations"])
        XCTAssertNil(saved["tasks"])
    }
}
