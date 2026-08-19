import CryptoKit
import Foundation

struct ReleaseCohortConfigSummary: Codable, Equatable, Sendable {
    let activePairLimit: Int
    let warningThreshold: Int
    let pairTTLSeconds: Int
    let invitationDefaultTTLSeconds: Int
    let invitationMaxTTLSeconds: Int
    let manualCodeMaxAttempts: Int
    let jwtMaxTTLSeconds: Int
    let idempotencyResponseTTLSeconds: Int
    let clockSkewSeconds: Int

    enum CodingKeys: String, CodingKey {
        case activePairLimit = "active_pair_limit"
        case warningThreshold = "warning_threshold"
        case pairTTLSeconds = "pair_ttl_seconds"
        case invitationDefaultTTLSeconds = "invitation_default_ttl_seconds"
        case invitationMaxTTLSeconds = "invitation_max_ttl_seconds"
        case manualCodeMaxAttempts = "manual_code_max_attempts"
        case jwtMaxTTLSeconds = "jwt_max_ttl_seconds"
        case idempotencyResponseTTLSeconds = "idempotency_response_ttl_seconds"
        case clockSkewSeconds = "clock_skew_seconds"
    }

    var canonicalObject: [String: Any] {
        [
            "active_pair_limit": activePairLimit,
            "warning_threshold": warningThreshold,
            "pair_ttl_seconds": pairTTLSeconds,
            "invitation_default_ttl_seconds": invitationDefaultTTLSeconds,
            "invitation_max_ttl_seconds": invitationMaxTTLSeconds,
            "manual_code_max_attempts": manualCodeMaxAttempts,
            "jwt_max_ttl_seconds": jwtMaxTTLSeconds,
            "idempotency_response_ttl_seconds": idempotencyResponseTTLSeconds,
            "clock_skew_seconds": clockSkewSeconds,
        ]
    }
}

struct ReleaseContentLock: Codable, Equatable, Sendable {
    let environment: String
    let cohort: String
    let protocolVersion: String
    let provider: String
    let serviceOrigin: String
    let configDigest: String

    static let demo = ReleaseContentLock(
        environment: "demo",
        cohort: "demo",
        protocolVersion: EncryptedEnvelope.protocolVersion,
        provider: "ably",
        serviceOrigin: "https://demo.invalid",
        configDigest: "demo-content-lock"
    )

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

    static func fromBundle(_ bundle: Bundle = .main) -> ReleaseContentLock? {
        let resourceName = (bundle.object(forInfoDictionaryKey: "OPLLinkReleaseCohortResource") as? String)
            ?? "release-cohort"
        guard let resourceURL = bundle.url(forResource: resourceName, withExtension: "json"),
              let data = try? Data(contentsOf: resourceURL)
        else { return nil }
        return fromCanonicalData(data)
    }

    static func fromCanonicalData(_ data: Data) -> ReleaseContentLock? {
        guard let document = try? JSONDecoder().decode(ReleaseCohortDocument.self, from: data),
              let lock = document.lock,
              (try? lock.validateBasic()) != nil,
              document.configDigest == document.expectedConfigDigest
        else { return nil }
        return lock
    }

    func validateBasic() throws {
        guard !environment.isEmpty, !cohort.isEmpty, !configDigest.isEmpty else {
            throw ContentLockError.invalid
        }
        guard protocolVersion == EncryptedEnvelope.protocolVersion else {
            throw ContentLockError.protocolMismatch
        }
        guard provider == "ably" else { throw ContentLockError.providerMismatch }
        guard let url = URL(string: serviceOrigin),
              url.scheme?.lowercased() == "https",
              url.host != nil,
              url.user == nil,
              url.password == nil,
              url.query == nil,
              url.fragment == nil,
              url.path.isEmpty || url.path == "/"
        else {
            throw ContentLockError.invalidServiceOrigin
        }
    }

    func matches(_ metadata: CohortMetadata, serviceOrigin candidate: URL) -> Bool {
        let candidateOrigin = Self.canonicalOrigin(candidate)
        return environment == metadata.environment
            && cohort == metadata.cohort
            && protocolVersion == metadata.protocolVersion
            && provider == metadata.provider
            && Self.canonicalOrigin(serviceOrigin) == candidateOrigin
            && Self.canonicalOrigin(metadata.serviceOrigin) == candidateOrigin
            && configDigest == metadata.configDigest
    }

    static func canonicalOrigin(_ value: String) -> String {
        guard let url = URL(string: value), let host = url.host else { return value }
        var result = "\(url.scheme?.lowercased() ?? "")://\(host.lowercased())"
        if let port = url.port { result += ":\(port)" }
        let path = url.path.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        if !path.isEmpty { result += "/\(path)" }
        return result
    }

    static func canonicalOrigin(_ value: URL) -> String {
        canonicalOrigin(value.absoluteString)
    }
}

private struct ReleaseCohortDocument: Decodable {
    let environment: String
    let cohortID: String
    let protocolVersion: String
    let provider: String
    let serviceOrigin: String
    let configSummary: ReleaseCohortConfigSummary
    let configDigest: String

    enum CodingKeys: String, CodingKey {
        case environment
        case cohortID = "cohort_id"
        case protocolVersion = "protocol_version"
        case provider
        case serviceOrigin = "service_origin"
        case configSummary = "config_summary"
        case configDigest = "config_digest"
    }

    var lock: ReleaseContentLock? {
        ReleaseContentLock(
            environment: environment,
            cohort: cohortID,
            protocolVersion: protocolVersion,
            provider: provider,
            serviceOrigin: serviceOrigin,
            configDigest: configDigest
        )
    }

    var expectedConfigDigest: String? {
        let value: [String: Any] = [
            "environment": environment,
            "cohort_id": cohortID,
            "protocol_version": protocolVersion,
            "provider": provider,
            "service_origin": serviceOrigin,
            "config_summary": configSummary.canonicalObject,
        ]
        guard JSONSerialization.isValidJSONObject(value),
              let data = try? JSONSerialization.data(withJSONObject: value, options: [.sortedKeys, .withoutEscapingSlashes])
        else { return nil }
        let digest = SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
        return "sha256:\(digest)"
    }
}

enum ContentLockError: Error, Equatable, LocalizedError, Sendable {
    case invalid
    case invalidServiceOrigin
    case protocolMismatch
    case providerMismatch
    case metadataMismatch

    var errorDescription: String? {
        switch self {
        case .invalid: return "此版本的 OPL Link 发布配置无效"
        case .invalidServiceOrigin: return "Link Service 地址无效"
        case .protocolMismatch: return "配对协议版本与此版本不匹配"
        case .providerMismatch: return "配对 transport provider 与此版本不匹配"
        case .metadataMismatch: return "配对内容与此版本发布 cohort 不匹配"
        }
    }
}
