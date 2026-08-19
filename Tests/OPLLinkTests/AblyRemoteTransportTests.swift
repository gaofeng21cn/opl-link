import XCTest
@testable import OPL_Link

@MainActor
final class AblyRemoteTransportTests: XCTestCase {
    func testPushSubscriptionRequiresSuccessfulChannelSubscription() async {
        let channel = PushChannelStub()
        let coordinator = AblyPushSubscriptionCoordinator(channel: channel)
        var successCount = 0
        var failures: [String] = []
        coordinator.successHandler = { successCount += 1 }
        coordinator.failureHandler = { failures.append($0) }

        coordinator.subscribeIfNeeded()
        coordinator.subscribeIfNeeded()
        XCTAssertEqual(channel.subscribeCount, 1)
        XCTAssertTrue(coordinator.isSubscriptionInFlight)

        channel.completeSubscription(message: "push subscribe failed")
        await Task.yield()
        XCTAssertFalse(coordinator.isSubscribed)
        XCTAssertFalse(coordinator.isSubscriptionInFlight)
        XCTAssertEqual(failures, ["push subscribe failed"])

        coordinator.subscribeIfNeeded()
        channel.completeSubscription(message: nil)
        await Task.yield()
        XCTAssertEqual(channel.subscribeCount, 2)
        XCTAssertTrue(coordinator.isSubscribed)
        XCTAssertEqual(successCount, 1)
    }

    func testRealtimeDetachPreservesPushSubscriptionAndIgnoresLateCallback() async {
        let channel = PushChannelStub()
        let coordinator = AblyPushSubscriptionCoordinator(channel: channel)
        var successCount = 0
        coordinator.successHandler = { successCount += 1 }

        coordinator.subscribeIfNeeded()
        coordinator.detach()
        channel.completeSubscription(message: nil)
        await Task.yield()

        XCTAssertEqual(channel.unsubscribeCount, 0)
        XCTAssertFalse(coordinator.isSubscribed)
        XCTAssertFalse(coordinator.isSubscriptionInFlight)
        XCTAssertEqual(successCount, 0)
    }

    func testExplicitPushDeactivationUnsubscribesAndIgnoresLateCallback() async {
        let channel = PushChannelStub()
        let coordinator = AblyPushSubscriptionCoordinator(channel: channel)
        var successCount = 0
        coordinator.successHandler = { successCount += 1 }

        coordinator.subscribeIfNeeded()
        coordinator.unsubscribeBestEffort()
        channel.completeSubscription(message: nil)
        await Task.yield()

        XCTAssertEqual(channel.unsubscribeCount, 1)
        XCTAssertFalse(coordinator.isSubscribed)
        XCTAssertEqual(successCount, 0)
    }

    func testCredentialCarriesOpaqueProviderSessionContext() {
        let credential = TransportCredential(
            provider: "ably",
            opaquePayload: #"{"transport_client_id":"ios-client","publish_channel":"pair/ios-to-desktop","subscribe_channel":"pair/desktop-to-ios","capability_token":"short-lived-capability"}"#,
            keyEpoch: 7,
            expiresAt: Date().addingTimeInterval(300),
            pushRecipientID: "opaque-recipient",
            metadata: CohortMetadata(lock: .demo)
        )

        XCTAssertTrue(credential.isUsable)
        XCTAssertEqual(credential.keyEpoch, 7)
        XCTAssertEqual(credential.pushRecipientID, "opaque-recipient")
        XCTAssertEqual(credential.metadata.provider, "ably")
    }

    func testTransportRejectsLegacyProviderBeforeCreatingSDKConnection() async throws {
        var refreshCalled = false
        let transport = AblyRemoteTransport {
            refreshCalled = true
            throw RemoteTransportError.credentialsExpired
        }
        let credential = TransportCredential(
            provider: "legacy",
            opaquePayload: #"{"transport_client_id":"ios-client","publish_channel":"pair/ios-to-desktop","subscribe_channel":"pair/desktop-to-ios","capability_token":"capability"}"#,
            keyEpoch: 1,
            expiresAt: Date().addingTimeInterval(300),
            pushRecipientID: nil,
            metadata: CohortMetadata(lock: .demo)
        )

        do {
            try await transport.connect(using: credential)
            XCTFail("legacy provider must be rejected")
        } catch let error as RemoteTransportError {
            XCTAssertEqual(error, .unavailable("Ably transport 凭据无效"))
        }
        XCTAssertFalse(refreshCalled)
        XCTAssertEqual(transport.state, .disconnected)
    }

    func testExpiredOrIncompleteCredentialIsNotUsable() {
        let expired = TransportCredential(
            provider: "ably",
            opaquePayload: #"{"transport_client_id":"ios-client","publish_channel":"pair/ios-to-desktop","subscribe_channel":"pair/desktop-to-ios","capability_token":"capability"}"#,
            keyEpoch: 1,
            expiresAt: Date(timeIntervalSince1970: 1),
            pushRecipientID: nil,
            metadata: CohortMetadata(lock: .demo)
        )
        let incomplete = TransportCredential(
            provider: "ably",
            opaquePayload: "",
            keyEpoch: 1,
            expiresAt: Date().addingTimeInterval(300),
            pushRecipientID: nil,
            metadata: CohortMetadata(lock: .demo)
        )

        XCTAssertFalse(expired.isUsable)
        XCTAssertFalse(incomplete.isUsable)
    }

    func testRevocationSignalRequiresEmptyDataAndExactReceiptExtras() throws {
        let receiptID = try AblyRevocationSignal.receiptID(
            data: nil,
            extras: NSDictionary(dictionary: ["revocation_receipt_id": "receipt-1"])
        )
        XCTAssertEqual(receiptID, "receipt-1")

        XCTAssertThrowsError(try AblyRevocationSignal.receiptID(data: "unexpected", extras: NSDictionary(dictionary: ["revocation_receipt_id": "receipt-1"])))
        XCTAssertThrowsError(try AblyRevocationSignal.receiptID(data: nil, extras: NSDictionary()))
        XCTAssertThrowsError(try AblyRevocationSignal.receiptID(data: nil, extras: NSDictionary(dictionary: ["revocation_receipt_id": "receipt-1", "extra": "value"])))
        XCTAssertThrowsError(try AblyRevocationSignal.receiptID(data: nil, extras: NSDictionary(dictionary: ["revocation_receipt_id": " "])))
    }
}

private final class PushChannelStub: AblyPushChannelClient {
    private var callback: ((String?) -> Void)?
    private(set) var subscribeCount = 0
    private(set) var unsubscribeCount = 0

    func subscribeDevice(_ callback: @escaping (String?) -> Void) {
        subscribeCount += 1
        self.callback = callback
    }

    func unsubscribeDevice() {
        unsubscribeCount += 1
    }

    func completeSubscription(message: String?) {
        let callback = callback
        self.callback = nil
        callback?(message)
    }
}
