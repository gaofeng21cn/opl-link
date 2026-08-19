import XCTest
@testable import OPL_Link

@MainActor
final class AblyRemoteTransportTests: XCTestCase {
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
