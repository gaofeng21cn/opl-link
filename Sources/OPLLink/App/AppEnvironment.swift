import Foundation

enum AppLaunchMode: Equatable {
    case production
    case demo
    case uiTest

    init(arguments: [String] = ProcessInfo.processInfo.arguments) {
        if arguments.contains("-opl-link-ui-test") {
            self = .uiTest
        } else if arguments.contains("-opl-link-demo") {
            self = .demo
        } else {
            self = .production
        }
    }
}

@MainActor
struct AppEnvironment {
    let mode: AppLaunchMode
    let startPaired: Bool
    let resetLocalState: Bool
    let broker: PairingBroker
    let keychain: KeychainStore
    let secretStore: PairSecretStore
    let protectedStorage: ProtectedAppStorage
    let transportFactory: (PairKeyMaterial, @escaping () async throws -> TransportCredential) -> RemoteTransport
    let demoMaterial: DemoPairingMaterial?
    let pushCoordinator: PushSignalCoordinator?

    init(
        mode: AppLaunchMode,
        startPaired: Bool,
        resetLocalState: Bool,
        broker: PairingBroker,
        keychain: KeychainStore,
        secretStore: PairSecretStore,
        protectedStorage: ProtectedAppStorage,
        transportFactory: @escaping (PairKeyMaterial, @escaping () async throws -> TransportCredential) -> RemoteTransport,
        demoMaterial: DemoPairingMaterial?,
        pushCoordinator: PushSignalCoordinator? = nil
    ) {
        self.mode = mode
        self.startPaired = startPaired
        self.resetLocalState = resetLocalState
        self.broker = broker
        self.keychain = keychain
        self.secretStore = secretStore
        self.protectedStorage = protectedStorage
        self.transportFactory = transportFactory
        self.demoMaterial = demoMaterial
        self.pushCoordinator = pushCoordinator
    }

    static func live(
        arguments: [String] = ProcessInfo.processInfo.arguments,
        pushCoordinator: PushSignalCoordinator? = nil
    ) -> AppEnvironment {
        let mode = AppLaunchMode(arguments: arguments)
        let keychain: KeychainStore = mode == .production ? SystemKeychainStore() : InMemoryKeychainStore()
        let secretStore = PairSecretStore(keychain: keychain)
        let storage = ProtectedAppStorage()
        let startPaired = arguments.contains("-opl-link-start-paired")
        let resetLocalState = arguments.contains("-opl-link-reset")

        switch mode {
        case .demo, .uiTest:
            let material = DemoPairingMaterial.make()
            return AppEnvironment(
                mode: mode,
                startPaired: startPaired || mode == .uiTest && arguments.contains("-opl-link-start-paired"),
                resetLocalState: resetLocalState,
                broker: DemoPairingBroker(material: material),
                keychain: keychain,
                secretStore: secretStore,
                protectedStorage: storage,
                transportFactory: { pairMaterial, _ in
                    DeterministicRemoteTransport(desktop: FakeDesktop(material: material.desktop))
                },
                demoMaterial: material,
                pushCoordinator: pushCoordinator
            )
        case .production:
            let linkServiceURL = configuredLinkServiceURL()
            return AppEnvironment(
                mode: mode,
                startPaired: false,
                resetLocalState: resetLocalState,
                broker: BrokerClientFromQR(defaultRoute: linkServiceURL),
                keychain: keychain,
                secretStore: secretStore,
                protectedStorage: storage,
                transportFactory: Self.productionTransport,
                demoMaterial: nil,
                pushCoordinator: pushCoordinator
            )
        }
    }

    static func configuredLinkServiceURL(infoDictionary: [String: Any] = Bundle.main.infoDictionary ?? [:]) -> URL? {
        guard let rawValue = infoDictionary["OPLLinkServiceURL"] as? String else { return nil }
        let value = rawValue.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !value.isEmpty,
              !value.contains("$("),
              let url = URL(string: value),
              url.scheme?.lowercased() == "https",
              url.host != nil,
              url.path.isEmpty || url.path == "/",
              url.query == nil,
              url.fragment == nil
        else { return nil }
        return url
    }

    private static func productionTransport(
        _: PairKeyMaterial,
        _ credentialRefresher: @escaping () async throws -> TransportCredential
    ) -> RemoteTransport {
        TencentIMTransport(client: TencentIMSDKClient(), credentialRefresher: credentialRefresher)
    }

    func makeModel() -> LinkAppModel {
        LinkAppModel(environment: self)
    }
}
