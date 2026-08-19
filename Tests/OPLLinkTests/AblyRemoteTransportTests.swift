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

    func testCredentialCarriesOnlyProviderNeutralAblySessionContext() {
        let credential = TransportCredential(
            provider: "ably",
            clientID: "ios-client",
            outboundChannel: "pair/ios-to-desktop",
            inboundChannel: "pair/desktop-to-ios",
            channelEpoch: 7,
            capabilityToken: "short-lived-capability",
            expiresAt: Date().addingTimeInterval(300),
            pushRecipientID: "opaque-recipient",
            metadata: CohortMetadata(lock: .demo)
        )

        XCTAssertTrue(credential.isUsable)
        XCTAssertEqual(credential.channelEpoch, 7)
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
            clientID: "ios-client",
            outboundChannel: "pair/ios-to-desktop",
            inboundChannel: "pair/desktop-to-ios",
            channelEpoch: 1,
            capabilityToken: "capability",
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
            clientID: "ios-client",
            outboundChannel: "pair/ios-to-desktop",
            inboundChannel: "pair/desktop-to-ios",
            channelEpoch: 1,
            capabilityToken: "capability",
            expiresAt: Date(timeIntervalSince1970: 1),
            pushRecipientID: nil,
            metadata: CohortMetadata(lock: .demo)
        )
        let incomplete = TransportCredential(
            provider: "ably",
            clientID: "",
            outboundChannel: "pair/ios-to-desktop",
            inboundChannel: "pair/desktop-to-ios",
            channelEpoch: 1,
            capabilityToken: "capability",
            expiresAt: Date().addingTimeInterval(300),
            pushRecipientID: nil,
            metadata: CohortMetadata(lock: .demo)
        )

        XCTAssertFalse(expired.isUsable)
        XCTAssertFalse(incomplete.isUsable)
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
