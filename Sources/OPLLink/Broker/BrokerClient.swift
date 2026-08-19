import Foundation

struct CohortMetadata: Codable, Equatable, Sendable {
    let environment: String
    let cohort: String
    let protocolVersion: String
    let provider: String
    let serviceOrigin: String
    let configDigest: String

    enum CodingKeys: String, CodingKey {
        case environment
        case cohort
        case protocolVersion = "protocol"
        case provider
        case serviceOrigin = "service_origin"
        case configDigest = "config_digest"
    }

    init(
        environment: String,
        cohort: String,
        protocolVersion: String,
        provider: String,
        serviceOrigin: String,
        configDigest: String
    ) {
        self.environment = environment
        self.cohort = cohort
        self.protocolVersion = protocolVersion
        self.provider = provider
        self.serviceOrigin = serviceOrigin
        self.configDigest = configDigest
    }

    init(lock: ReleaseContentLock) {
        environment = lock.environment
        cohort = lock.cohort
        protocolVersion = lock.protocolVersion
        provider = lock.provider
        serviceOrigin = lock.serviceOrigin
        configDigest = lock.configDigest
    }
}

struct PairingQRCode: Codable, Equatable, Sendable {
    let protocolVersion: String
    let serviceURL: URL
    let pairingID: String
    let claimSecret: String
    let desktopPublicKey: String
    let expiresAt: Date
    let metadata: CohortMetadata?

    init(
        serviceURL: URL,
        pairingID: String,
        claimSecret: String,
        desktopPublicKey: String,
        expiresAt: Date,
        metadata: CohortMetadata? = nil,
        protocolVersion: String = EncryptedEnvelope.protocolVersion
    ) {
        self.protocolVersion = protocolVersion
        self.serviceURL = serviceURL
        self.pairingID = pairingID
        self.claimSecret = claimSecret
        self.desktopPublicKey = desktopPublicKey
        self.expiresAt = expiresAt
        self.metadata = metadata
    }

    var brokerURL: URL { serviceURL }

    enum CodingKeys: String, CodingKey {
        case protocolVersion = "protocol_version"
        case serviceURL = "service_url"
        case pairingID = "pairing_id"
        case claimSecret = "claim_secret"
        case desktopPublicKey = "desktop_public_key"
        case expiresAt = "expires_at"
        case metadata
    }

    init(rawPayload: String) throws {
        if let url = URL(string: rawPayload), url.scheme?.lowercased() == "opllink", url.host?.lowercased() == "pair" {
            let query = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? []
            var values: [String: String] = [:]
            for item in query {
                guard let value = item.value, values.updateValue(value, forKey: item.name) == nil else {
                    throw BrokerClientError.invalidQRPayload
                }
            }
            guard
                let protocolVersion = values["protocol_version"],
                let serviceURLString = values["service_url"],
                let serviceURL = URL(string: serviceURLString),
                let pairingID = values["pairing_id"],
                let claimSecret = values["claim_secret"],
                let desktopPublicKey = values["desktop_public_key"],
                let expiresAtString = values["expires_at"],
                let expiresAt = WireDate.parse(expiresAtString)
            else { throw BrokerClientError.invalidQRPayload }
            let metadata: CohortMetadata?
            let metadataKeys = ["environment", "cohort", "provider", "service_origin", "config_digest"]
            if metadataKeys.contains(where: { values[$0] != nil }) {
                guard let cohort = values["cohort"],
                      let environment = values["environment"],
                      let provider = values["provider"],
                      let serviceOrigin = values["service_origin"],
                      let configDigest = values["config_digest"]
                else { throw BrokerClientError.invalidQRPayload }
                metadata = CohortMetadata(
                    environment: environment,
                    cohort: cohort,
                    protocolVersion: protocolVersion,
                    provider: provider,
                    serviceOrigin: serviceOrigin,
                    configDigest: configDigest
                )
            } else {
                metadata = nil
            }
            self.init(
                serviceURL: serviceURL,
                pairingID: pairingID,
                claimSecret: claimSecret,
                desktopPublicKey: desktopPublicKey,
                expiresAt: expiresAt,
                metadata: metadata,
                protocolVersion: protocolVersion
            )
            return
        }

        let data = Base64URL.decode(rawPayload) ?? Data(rawPayload.utf8)
        self = try WireJSON.decoder().decode(PairingQRCode.self, from: data)
    }

    func validate() throws {
        guard protocolVersion == EncryptedEnvelope.protocolVersion else { throw BrokerClientError.unsupportedProtocol }
        guard serviceURL.scheme?.lowercased() == "https" || serviceURL.host == "demo.invalid" else {
            throw BrokerClientError.insecureURL
        }
        guard !pairingID.isEmpty, !claimSecret.isEmpty,
              let key = Base64URL.decode(desktopPublicKey), key.count == 32
        else { throw BrokerClientError.invalidQRPayload }
        if let metadata {
            guard metadata.protocolVersion == protocolVersion,
                  !metadata.environment.isEmpty, !metadata.cohort.isEmpty,
                  metadata.provider == "ably",
                  ReleaseContentLock.canonicalOrigin(metadata.serviceOrigin) == ReleaseContentLock.canonicalOrigin(serviceURL)
            else { throw BrokerClientError.invalidQRPayload }
        }
        guard expiresAt > Date() else { throw BrokerClientError.pairingExpired }
    }

    func withMetadata(_ metadata: CohortMetadata) -> PairingQRCode {
        PairingQRCode(
            serviceURL: serviceURL,
            pairingID: pairingID,
            claimSecret: claimSecret,
            desktopPublicKey: desktopPublicKey,
            expiresAt: expiresAt,
            metadata: metadata,
            protocolVersion: protocolVersion
        )
    }

    static func normalizeManualCode(_ rawValue: String) -> String? {
        let compact = rawValue
            .uppercased()
            .filter { !$0.isWhitespace && $0 != "-" }
        let alphabet = CharacterSet(charactersIn: "0123456789ABCDEFGHJKMNPQRSTVWXYZ")
        guard compact.count == 12,
              compact.unicodeScalars.allSatisfy({ alphabet.contains($0) })
        else { return nil }
        return compact
    }
}

enum WireDate {
    static func parse(_ value: String) -> Date? {
        let dateAndTime = value.split(separator: "T", maxSplits: 1, omittingEmptySubsequences: false)
        guard dateAndTime.count == 2 else { return nil }
        let dateParts = dateAndTime[0].split(separator: "-", omittingEmptySubsequences: false)
        guard dateParts.count == 3,
              let year = Int(dateParts[0]),
              let month = Int(dateParts[1]),
              let day = Int(dateParts[2])
        else { return nil }

        let timeAndZone = String(dateAndTime[1])
        guard let zoneStart = timeAndZone.firstIndex(where: { $0 == "Z" || $0 == "+" || $0 == "-" }) else { return nil }
        let clock = String(timeAndZone[..<zoneStart])
        let zone = String(timeAndZone[zoneStart...])
        let clockParts = clock.split(separator: ".", maxSplits: 1, omittingEmptySubsequences: false)
        let hms = clockParts[0].split(separator: ":", omittingEmptySubsequences: false)
        guard hms.count == 3,
              let hour = Int(hms[0]),
              let minute = Int(hms[1]),
              let second = Int(hms[2]),
              (0..<24).contains(hour), (0..<60).contains(minute), (0..<60).contains(second)
        else { return nil }

        let nanosecond: Int
        if clockParts.count == 2 {
            let fraction = String(clockParts[1])
            guard !fraction.isEmpty, fraction.count <= 9, fraction.allSatisfy({ $0.isNumber }) else { return nil }
            nanosecond = Int(fraction + String(repeating: "0", count: 9 - fraction.count)) ?? 0
        } else {
            nanosecond = 0
        }

        let secondsFromGMT: Int
        if zone == "Z" {
            secondsFromGMT = 0
        } else {
            guard zone.count == 6,
                  let sign = zone.first,
                  sign == "+" || sign == "-",
                  zone[zone.index(zone.startIndex, offsetBy: 3)] == ":",
                  let offsetHour = Int(zone.dropFirst().prefix(2)),
                  let offsetMinute = Int(zone.suffix(2)),
                  (0..<24).contains(offsetHour), (0..<60).contains(offsetMinute)
            else { return nil }
            let offset = offsetHour * 3600 + offsetMinute * 60
            secondsFromGMT = sign == "+" ? offset : -offset
        }

        guard let timeZone = TimeZone(secondsFromGMT: secondsFromGMT) else { return nil }
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = timeZone
        return calendar.date(from: DateComponents(year: year, month: month, day: day, hour: hour, minute: minute, second: second, nanosecond: nanosecond))
    }

    static func string(_ value: Date) -> String {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        formatter.timeZone = TimeZone(secondsFromGMT: 0)
        return formatter.string(from: value)
    }
}

struct BrokerPairingResponse: Codable, Equatable, Sendable {
    let protocolVersion: String
    let pairingID: String
    let desktopPairToken: String
    let claimSecret: String
    let manualCode: String
    let expiresAt: Date
    let serviceURL: URL
    let metadata: CohortMetadata?

    var brokerURL: URL { serviceURL }

    enum CodingKeys: String, CodingKey {
        case protocolVersion = "protocol_version"
        case pairingID = "pairing_id"
        case desktopPairToken = "desktop_pair_token"
        case claimSecret = "claim_secret"
        case manualCode = "manual_code"
        case expiresAt = "expires_at"
        case serviceURL = "service_url"
        case metadata
    }
}

struct BrokerClaimResponse: Codable, Equatable, Sendable {
    let protocolVersion: String
    let pairingID: String
    let iosClaimToken: String
    let state: String
    let authenticationString: String
    let expiresAt: Date
    let metadata: CohortMetadata?

    enum CodingKeys: String, CodingKey {
        case protocolVersion = "protocol_version"
        case pairingID = "pairing_id"
        case iosClaimToken = "ios_claim_token"
        case state
        case authenticationString = "authentication_string"
        case expiresAt = "expires_at"
        case metadata
    }
}

private struct BrokerManualPairingResolution: Codable, Equatable, Sendable {
    let protocolVersion: String
    let pairingID: String
    let serviceURL: URL
    let desktopPublicKey: String
    let expiresAt: Date
    let metadata: CohortMetadata?

    enum CodingKeys: String, CodingKey {
        case protocolVersion = "protocol_version"
        case pairingID = "pairing_id"
        case serviceURL = "service_url"
        case desktopPublicKey = "desktop_public_key"
        case expiresAt = "expires_at"
        case metadata
    }
}

struct DeviceActivation: Codable, Equatable, Sendable {
    let deviceID: String
    let deviceLabel: String
    let peerDeviceID: String
    let peerDeviceLabel: String
    let peerPublicKey: String

    enum CodingKeys: String, CodingKey {
        case deviceID = "device_id"
        case deviceLabel = "device_label"
        case peerDeviceID = "peer_device_id"
        case peerDeviceLabel = "peer_device_label"
        case peerPublicKey = "peer_public_key"
    }
}

struct BrokerPairingStatus: Codable, Equatable, Sendable {
    let protocolVersion: String
    let pairingID: String
    let state: String
    let authenticationString: String?
    let expiresAt: Date?
    let deviceActivation: DeviceActivation?
    let metadata: CohortMetadata?

    enum CodingKeys: String, CodingKey {
        case protocolVersion = "protocol_version"
        case pairingID = "pairing_id"
        case state
        case authenticationString = "authentication_string"
        case expiresAt = "expires_at"
        case deviceActivation = "device_activation"
        case metadata
    }
}

struct BrokerCredentialResponse: Codable, Equatable, Sendable {
    let protocolVersion: String
    let transportProvider: String
    let transportCredential: String
    let keyEpoch: UInt64
    let credentialExpiresAt: Date
    let pushRecipientID: String?
    let metadata: CohortMetadata?

    enum CodingKeys: String, CodingKey {
        case protocolVersion = "protocol_version"
        case transportProvider = "transport_provider"
        case transportCredential = "transport_credential"
        case keyEpoch = "key_epoch"
        case credentialExpiresAt = "credential_expires_at"
        case pushRecipientID = "push_recipient_id"
        case metadata
    }
}

struct BrokerDeviceRenameResponse: Codable, Equatable, Sendable {
    let protocolVersion: String
    let pairingID: String
    let deviceID: String
    let deviceLabel: String
    let metadata: CohortMetadata?

    enum CodingKeys: String, CodingKey {
        case protocolVersion = "protocol_version"
        case pairingID = "pairing_id"
        case deviceID = "device_id"
        case deviceLabel = "display_name"
        case metadata
    }
}

struct BrokerPushRecipientResponse: Codable, Equatable, Sendable {
    let protocolVersion: String
    let pairingID: String
    let deviceID: String
    let pushRecipientID: String
    let state: String
    let metadata: CohortMetadata?

    enum CodingKeys: String, CodingKey {
        case protocolVersion = "protocol_version"
        case pairingID = "pairing_id"
        case deviceID = "device_id"
        case pushRecipientID = "push_recipient_id"
        case state
        case metadata
    }
}

struct BrokerRevokeResponse: Codable, Equatable, Sendable {
    let protocolVersion: String
    let pairingID: String
    let state: String
    let revocationReceiptID: String
    let revocationReceiptToken: String

    enum CodingKeys: String, CodingKey {
        case protocolVersion = "protocol_version"
        case pairingID = "pairing_id"
        case state
        case revocationReceiptID = "revocation_receipt_id"
        case revocationReceiptToken = "revocation_receipt_token"
    }
}

struct BrokerRevocationStatus: Codable, Equatable, Sendable {
    let protocolVersion: String
    let pairingID: String
    let state: String
    let deviceAuthorizationRevoked: Bool
    let tokenRenewalDenied: Bool
    let desktopConnectorDetached: Bool
    let pairAdmissionReleased: Bool

    var desktopProviderIdentityAbsent: Bool { desktopConnectorDetached }
    var iosProviderIdentityAbsent: Bool { deviceAuthorizationRevoked }
    var seatReleased: Bool { pairAdmissionReleased }

    enum CodingKeys: String, CodingKey {
        case protocolVersion = "protocol_version"
        case pairingID = "pairing_id"
        case state
        case deviceAuthorizationRevoked = "device_authorization_revoked"
        case tokenRenewalDenied = "token_renewal_denied"
        case desktopConnectorDetached = "desktop_connector_detached"
        case pairAdmissionReleased = "pair_admission_released"
    }
}

struct BrokerErrorEnvelope: Codable, Equatable, Sendable {
    let protocolVersion: String
    let errorCode: String
    let retryable: Bool
    let requestID: String?

    enum CodingKeys: String, CodingKey {
        case protocolVersion = "protocol_version"
        case errorCode = "error_code"
        case retryable
        case requestID = "request_id"
    }
}

enum BrokerClientError: Error, Equatable, LocalizedError, Sendable {
    case invalidQRPayload
    case unsupportedProtocol
    case pairingExpired
    case unavailable
    case http(status: Int, code: String)
    case invalidResponse
    case insecureURL
    case metadataMismatch

    var errorDescription: String? {
        switch self {
        case .invalidQRPayload: return "二维码内容无效"
        case .unsupportedProtocol: return "二维码协议版本不受支持"
        case .pairingExpired: return "二维码已过期"
        case .unavailable: return "Link Service 尚未配置"
        case .http(_, let code): return "Link Service 返回错误：\(code)"
        case .invalidResponse: return "Link Service 返回内容无法识别"
        case .insecureURL: return "Link Service 必须使用 HTTPS"
        case .metadataMismatch: return "配对内容与当前发布 cohort 不匹配"
        }
    }
}

protocol BrokerHTTPClient: AnyObject {
    func data(for request: URLRequest) async throws -> (Data, HTTPURLResponse)
}

final class URLSessionBrokerHTTPClient: BrokerHTTPClient {
    func data(for request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        let (data, response) = try await URLSession.shared.data(for: request)
        guard let http = response as? HTTPURLResponse else { throw BrokerClientError.invalidResponse }
        return (data, http)
    }
}

protocol WorkerServiceClient: AnyObject {
    func readMetadata(serviceURL: URL) async throws -> CohortMetadata
    func createDesktopPairing(invitationCode: String, desktopDeviceID: String, desktopDeviceLabel: String, desktopPublicKey: String) async throws -> BrokerPairingResponse
    func resolveManualCode(_ manualCode: String) async throws -> PairingQRCode
    func claim(qr: PairingQRCode, iosDeviceID: String, iosDeviceLabel: String, iosPublicKey: String, idempotencyKey: String) async throws -> BrokerClaimResponse
    func readPairing(pairingID: String, authorizationToken: String) async throws -> BrokerPairingStatus
    func confirmDesktop(pairingID: String, desktopPairToken: String, authenticationString: String) async throws -> BrokerPairingStatus
    func credentials(pairingID: String, deviceID: String, activeCredential: String) async throws -> BrokerCredentialResponse
    func renameDevice(pairingID: String, deviceID: String, deviceLabel: String, authorizationToken: String, idempotencyKey: String) async throws -> BrokerDeviceRenameResponse
    func registerPushRecipient(pairingID: String, deviceID: String, pushRecipientID: String, authorizationToken: String, idempotencyKey: String) async throws -> BrokerPushRecipientResponse
    func deletePushRecipient(pairingID: String, deviceID: String, authorizationToken: String, idempotencyKey: String) async throws
    func revoke(pairingID: String, authorizationToken: String, idempotencyKey: String) async throws -> BrokerRevokeResponse
    func readRevocation(receiptID: String, receiptToken: String) async throws -> BrokerRevocationStatus
}

typealias PairingBroker = WorkerServiceClient

final class UnavailablePairingBroker: WorkerServiceClient {
    private func unavailable<T>() throws -> T { throw BrokerClientError.unavailable }

    func readMetadata(serviceURL: URL) async throws -> CohortMetadata { try unavailable() }
    func createDesktopPairing(invitationCode: String, desktopDeviceID: String, desktopDeviceLabel: String, desktopPublicKey: String) async throws -> BrokerPairingResponse { try unavailable() }
    func resolveManualCode(_ manualCode: String) async throws -> PairingQRCode { try unavailable() }
    func claim(qr: PairingQRCode, iosDeviceID: String, iosDeviceLabel: String, iosPublicKey: String, idempotencyKey: String) async throws -> BrokerClaimResponse { try unavailable() }
    func readPairing(pairingID: String, authorizationToken: String) async throws -> BrokerPairingStatus { try unavailable() }
    func confirmDesktop(pairingID: String, desktopPairToken: String, authenticationString: String) async throws -> BrokerPairingStatus { try unavailable() }
    func credentials(pairingID: String, deviceID: String, activeCredential: String) async throws -> BrokerCredentialResponse { try unavailable() }
    func renameDevice(pairingID: String, deviceID: String, deviceLabel: String, authorizationToken: String, idempotencyKey: String) async throws -> BrokerDeviceRenameResponse { try unavailable() }
    func registerPushRecipient(pairingID: String, deviceID: String, pushRecipientID: String, authorizationToken: String, idempotencyKey: String) async throws -> BrokerPushRecipientResponse { try unavailable() }
    func deletePushRecipient(pairingID: String, deviceID: String, authorizationToken: String, idempotencyKey: String) async throws { throw BrokerClientError.unavailable }
    func revoke(pairingID: String, authorizationToken: String, idempotencyKey: String) async throws -> BrokerRevokeResponse { try unavailable() }
    func readRevocation(receiptID: String, receiptToken: String) async throws -> BrokerRevocationStatus { try unavailable() }
}

final class BrokerClient: WorkerServiceClient {
    private let baseURL: URL
    private let http: BrokerHTTPClient

    init(baseURL: URL, http: BrokerHTTPClient = URLSessionBrokerHTTPClient()) {
        self.baseURL = baseURL
        self.http = http
    }

    func readMetadata(serviceURL: URL) async throws -> CohortMetadata {
        let response = try await request(
            method: "GET",
            path: "/metadata",
            body: Optional<EmptyBody>.none,
            authorizationToken: nil,
            response: WorkerMetadataResponse.self,
            routeURL: serviceURL,
            routePrefix: ""
        )
        guard response.protocolVersion == EncryptedEnvelope.protocolVersion,
              response.provider == "ably",
              !response.environment.isEmpty,
              !response.cohortID.isEmpty,
              !response.configDigest.isEmpty,
              let responseOrigin = URL(string: response.serviceOrigin),
              ReleaseContentLock.canonicalOrigin(responseOrigin) == ReleaseContentLock.canonicalOrigin(serviceURL)
        else { throw BrokerClientError.invalidResponse }
        return CohortMetadata(
            environment: response.environment,
            cohort: response.cohortID,
            protocolVersion: response.protocolVersion,
            provider: response.provider,
            serviceOrigin: response.serviceOrigin,
            configDigest: response.configDigest
        )
    }

    func createDesktopPairing(invitationCode: String, desktopDeviceID: String, desktopDeviceLabel: String, desktopPublicKey: String) async throws -> BrokerPairingResponse {
        try await request(method: "POST", path: "/pairings", body: CreatePairingBody(protocolVersion: EncryptedEnvelope.protocolVersion, invitationCode: invitationCode, desktopDeviceID: desktopDeviceID, desktopDeviceLabel: desktopDeviceLabel, desktopPublicKey: desktopPublicKey), authorizationToken: nil, response: BrokerPairingResponse.self)
    }

    func resolveManualCode(_ manualCode: String) async throws -> PairingQRCode {
        guard let normalized = PairingQRCode.normalizeManualCode(manualCode) else { throw BrokerClientError.invalidQRPayload }
        let response = try await request(method: "POST", path: "/pairings/resolve", body: ResolveManualCodeBody(protocolVersion: EncryptedEnvelope.protocolVersion, manualCode: normalized), authorizationToken: nil, response: BrokerManualPairingResolution.self)
        let qr = PairingQRCode(serviceURL: response.serviceURL, pairingID: response.pairingID, claimSecret: normalized, desktopPublicKey: response.desktopPublicKey, expiresAt: response.expiresAt, metadata: response.metadata, protocolVersion: response.protocolVersion)
        try qr.validate()
        return qr
    }

    func claim(qr: PairingQRCode, iosDeviceID: String, iosDeviceLabel: String, iosPublicKey: String, idempotencyKey: String) async throws -> BrokerClaimResponse {
        try qr.validate()
        return try await request(method: "POST", path: "/pairings/claim", body: ClaimPairingBody(protocolVersion: EncryptedEnvelope.protocolVersion, pairingID: qr.pairingID, claimSecretOrManualCode: qr.claimSecret, iosDeviceID: iosDeviceID, iosDeviceLabel: iosDeviceLabel, iosPublicKey: iosPublicKey), idempotencyKey: idempotencyKey, authorizationToken: nil, response: BrokerClaimResponse.self)
    }

    func readPairing(pairingID: String, authorizationToken: String) async throws -> BrokerPairingStatus {
        try await request(method: "GET", path: "/pairings/\(pairingID)", body: Optional<EmptyBody>.none, authorizationToken: authorizationToken, response: BrokerPairingStatus.self)
    }

    func confirmDesktop(pairingID: String, desktopPairToken: String, authenticationString: String) async throws -> BrokerPairingStatus {
        try await request(method: "POST", path: "/pairings/\(pairingID)/confirm", body: ConfirmBody(protocolVersion: EncryptedEnvelope.protocolVersion, authenticationString: authenticationString), authorizationToken: desktopPairToken, response: BrokerPairingStatus.self)
    }

    func credentials(pairingID: String, deviceID: String, activeCredential: String) async throws -> BrokerCredentialResponse {
        try await request(method: "POST", path: "/pairings/\(pairingID)/credentials", body: CredentialsBody(protocolVersion: EncryptedEnvelope.protocolVersion, deviceID: deviceID), authorizationToken: activeCredential, response: BrokerCredentialResponse.self)
    }

    func renameDevice(pairingID: String, deviceID: String, deviceLabel: String, authorizationToken: String, idempotencyKey: String) async throws -> BrokerDeviceRenameResponse {
        try await request(method: "PATCH", path: "/pairings/\(pairingID)/devices/\(deviceID)", body: RenameDeviceBody(protocolVersion: EncryptedEnvelope.protocolVersion, deviceLabel: deviceLabel), idempotencyKey: idempotencyKey, authorizationToken: authorizationToken, response: BrokerDeviceRenameResponse.self)
    }

    func registerPushRecipient(pairingID: String, deviceID: String, pushRecipientID: String, authorizationToken: String, idempotencyKey: String) async throws -> BrokerPushRecipientResponse {
        try await request(method: "PUT", path: "/pairings/\(pairingID)/devices/\(deviceID)/push-registration", body: PushRecipientBody(protocolVersion: EncryptedEnvelope.protocolVersion, pushRecipientID: pushRecipientID), idempotencyKey: idempotencyKey, authorizationToken: authorizationToken, response: BrokerPushRecipientResponse.self)
    }

    func deletePushRecipient(pairingID: String, deviceID: String, authorizationToken: String, idempotencyKey: String) async throws {
        _ = try await request(method: "DELETE", path: "/pairings/\(pairingID)/devices/\(deviceID)/push-registration", body: ProtocolOnlyBody(protocolVersion: EncryptedEnvelope.protocolVersion), idempotencyKey: idempotencyKey, authorizationToken: authorizationToken, response: EmptyResponse.self)
    }

    func revoke(pairingID: String, authorizationToken: String, idempotencyKey: String) async throws -> BrokerRevokeResponse {
        try await request(method: "DELETE", path: "/pairings/\(pairingID)", body: ProtocolOnlyBody(protocolVersion: EncryptedEnvelope.protocolVersion), idempotencyKey: idempotencyKey, authorizationToken: authorizationToken, response: BrokerRevokeResponse.self)
    }

    func readRevocation(receiptID: String, receiptToken: String) async throws -> BrokerRevocationStatus {
        try await request(method: "GET", path: "/revocations/\(receiptID)", body: Optional<EmptyBody>.none, authorizationToken: receiptToken, response: BrokerRevocationStatus.self)
    }

    private func request<Body: Encodable, Response: Decodable>(method: String, path: String, body: Body?, idempotencyKey: String = UUID().uuidString, authorizationToken: String?, response: Response.Type, routeURL: URL? = nil, routePrefix: String = "v1/remote-companion") async throws -> Response {
        let routeURL = routeURL ?? baseURL
        guard routeURL.scheme?.lowercased() == "https" || routeURL.host == "demo.invalid" else { throw BrokerClientError.insecureURL }
        var url = routeURL
        for component in (routePrefix + path).split(separator: "/") {
            url.appendPathComponent(String(component))
        }
        var request = URLRequest(url: url)
        request.httpMethod = method
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue(idempotencyKey, forHTTPHeaderField: "Idempotency-Key")
        if let authorizationToken { request.setValue("Bearer \(authorizationToken)", forHTTPHeaderField: "Authorization") }
        if let body { request.httpBody = try WireJSON.encoder().encode(body) }
        let (data, httpResponse) = try await http.data(for: request)
        guard (200..<300).contains(httpResponse.statusCode) else {
            if let error = try? WireJSON.decoder().decode(BrokerErrorEnvelope.self, from: data) {
                throw BrokerClientError.http(status: httpResponse.statusCode, code: error.errorCode)
            }
            throw BrokerClientError.http(status: httpResponse.statusCode, code: "unknown")
        }
        guard let result = try? WireJSON.decoder().decode(Response.self, from: data) else { throw BrokerClientError.invalidResponse }
        return result
    }
}

final class BrokerClientFromQR: WorkerServiceClient {
    private let defaultRoute: URL?
    private var client: BrokerClient?

    init(defaultRoute: URL? = nil) { self.defaultRoute = defaultRoute }

    func readMetadata(serviceURL: URL) async throws -> CohortMetadata {
        let routeBroker = client ?? BrokerClient(baseURL: serviceURL)
        let metadata = try await routeBroker.readMetadata(serviceURL: serviceURL)
        client = routeBroker
        return metadata
    }

    func restore(route: URL) throws {
        guard route.scheme?.lowercased() == "https" || route.host == "demo.invalid" else { throw BrokerClientError.insecureURL }
        client = BrokerClient(baseURL: route)
    }

    func createDesktopPairing(invitationCode: String, desktopDeviceID: String, desktopDeviceLabel: String, desktopPublicKey: String) async throws -> BrokerPairingResponse { throw BrokerClientError.unavailable }

    func resolveManualCode(_ manualCode: String) async throws -> PairingQRCode {
        guard let defaultRoute else { throw BrokerClientError.unavailable }
        let broker = BrokerClient(baseURL: defaultRoute)
        let qr = try await broker.resolveManualCode(manualCode)
        client = BrokerClient(baseURL: qr.serviceURL)
        return qr
    }

    func claim(qr: PairingQRCode, iosDeviceID: String, iosDeviceLabel: String, iosPublicKey: String, idempotencyKey: String) async throws -> BrokerClaimResponse {
        let broker = BrokerClient(baseURL: qr.serviceURL)
        let response = try await broker.claim(qr: qr, iosDeviceID: iosDeviceID, iosDeviceLabel: iosDeviceLabel, iosPublicKey: iosPublicKey, idempotencyKey: idempotencyKey)
        client = broker
        return response
    }

    func readPairing(pairingID: String, authorizationToken: String) async throws -> BrokerPairingStatus { try await active().readPairing(pairingID: pairingID, authorizationToken: authorizationToken) }
    func confirmDesktop(pairingID: String, desktopPairToken: String, authenticationString: String) async throws -> BrokerPairingStatus { try await active().confirmDesktop(pairingID: pairingID, desktopPairToken: desktopPairToken, authenticationString: authenticationString) }
    func credentials(pairingID: String, deviceID: String, activeCredential: String) async throws -> BrokerCredentialResponse { try await active().credentials(pairingID: pairingID, deviceID: deviceID, activeCredential: activeCredential) }
    func renameDevice(pairingID: String, deviceID: String, deviceLabel: String, authorizationToken: String, idempotencyKey: String) async throws -> BrokerDeviceRenameResponse { try await active().renameDevice(pairingID: pairingID, deviceID: deviceID, deviceLabel: deviceLabel, authorizationToken: authorizationToken, idempotencyKey: idempotencyKey) }
    func registerPushRecipient(pairingID: String, deviceID: String, pushRecipientID: String, authorizationToken: String, idempotencyKey: String) async throws -> BrokerPushRecipientResponse { try await active().registerPushRecipient(pairingID: pairingID, deviceID: deviceID, pushRecipientID: pushRecipientID, authorizationToken: authorizationToken, idempotencyKey: idempotencyKey) }
    func deletePushRecipient(pairingID: String, deviceID: String, authorizationToken: String, idempotencyKey: String) async throws { try await active().deletePushRecipient(pairingID: pairingID, deviceID: deviceID, authorizationToken: authorizationToken, idempotencyKey: idempotencyKey) }
    func revoke(pairingID: String, authorizationToken: String, idempotencyKey: String) async throws -> BrokerRevokeResponse { try await active().revoke(pairingID: pairingID, authorizationToken: authorizationToken, idempotencyKey: idempotencyKey) }
    func readRevocation(receiptID: String, receiptToken: String) async throws -> BrokerRevocationStatus { try await active().readRevocation(receiptID: receiptID, receiptToken: receiptToken) }

    private func active() throws -> BrokerClient { guard let client else { throw BrokerClientError.unavailable }; return client }
}

private struct EmptyBody: Encodable {}
private struct EmptyResponse: Decodable {}

private struct ProtocolOnlyBody: Encodable {
    let protocolVersion: String

    enum CodingKeys: String, CodingKey {
        case protocolVersion = "protocol_version"
    }
}

private struct CreatePairingBody: Encodable {
    let protocolVersion: String
    let invitationCode: String
    let desktopDeviceID: String
    let desktopDeviceLabel: String
    let desktopPublicKey: String
    enum CodingKeys: String, CodingKey { case protocolVersion = "protocol_version"; case invitationCode = "invitation_code"; case desktopDeviceID = "desktop_device_id"; case desktopDeviceLabel = "desktop_device_label"; case desktopPublicKey = "desktop_public_key" }
}

private struct ResolveManualCodeBody: Encodable {
    let protocolVersion: String
    let manualCode: String
    enum CodingKeys: String, CodingKey { case protocolVersion = "protocol_version"; case manualCode = "manual_code" }
}

private struct ClaimPairingBody: Encodable {
    let protocolVersion: String
    let pairingID: String
    let claimSecretOrManualCode: String
    let iosDeviceID: String
    let iosDeviceLabel: String
    let iosPublicKey: String
    enum CodingKeys: String, CodingKey { case protocolVersion = "protocol_version"; case pairingID = "pairing_id"; case claimSecretOrManualCode = "claim_secret_or_manual_code"; case iosDeviceID = "ios_device_id"; case iosDeviceLabel = "ios_device_label"; case iosPublicKey = "ios_public_key" }
}

private struct ConfirmBody: Encodable {
    let protocolVersion: String
    let authenticationString: String
    enum CodingKeys: String, CodingKey { case protocolVersion = "protocol_version"; case authenticationString = "authentication_string" }
}

private struct CredentialsBody: Encodable {
    let protocolVersion: String
    let deviceID: String
    enum CodingKeys: String, CodingKey { case protocolVersion = "protocol_version"; case deviceID = "device_id" }
}

private struct RenameDeviceBody: Encodable {
    let protocolVersion: String
    let deviceLabel: String
    enum CodingKeys: String, CodingKey { case protocolVersion = "protocol_version"; case deviceLabel = "display_name" }
}

private struct PushRecipientBody: Encodable {
    let protocolVersion: String
    let pushRecipientID: String
    enum CodingKeys: String, CodingKey { case protocolVersion = "protocol_version"; case pushRecipientID = "push_recipient_id" }
}

private struct WorkerMetadataResponse: Decodable {
    let protocolVersion: String
    let provider: String
    let environment: String
    let cohortID: String
    let serviceOrigin: String
    let configDigest: String

    enum CodingKeys: String, CodingKey {
        case protocolVersion = "protocol_version"
        case provider
        case environment
        case cohortID = "cohort_id"
        case serviceOrigin = "service_origin"
        case configDigest = "config_digest"
    }
}
