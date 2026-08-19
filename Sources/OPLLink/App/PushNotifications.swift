import UIKit
import UserNotifications

enum PushSignalResult: Equatable, Sendable {
    case newData
    case noData
    case failed
}

private final class PushSignalCompletionGate: @unchecked Sendable {
    private let lock = NSLock()
    private var completed = false

    func claim() -> Bool {
        lock.lock()
        defer { lock.unlock() }
        guard !completed else { return false }
        completed = true
        return true
    }
}

@MainActor
final class PushSignalCoordinator {
    private let notificationCenter: UNUserNotificationCenter
    private let backgroundSignalTimeoutNanoseconds: UInt64
    private var registrationInFlight = false

    private(set) var deviceToken: Data?
    private(set) var authorizationDenied = false
    var tokenHandler: ((Data) -> Void)?
    var registrationFailureHandler: ((String) -> Void)?
    var signalHandler: (() async -> PushSignalResult)?

    init(notificationCenter: UNUserNotificationCenter = .current(), backgroundSignalTimeout: TimeInterval = 25) {
        self.notificationCenter = notificationCenter
        backgroundSignalTimeoutNanoseconds = UInt64(max(0, backgroundSignalTimeout) * 1_000_000_000)
    }

    func receiveDeviceToken(_ token: Data) {
        registrationInFlight = false
        deviceToken = token
        tokenHandler?(token)
    }

    func receiveRegistrationFailure(_ error: Error? = nil) {
        registrationInFlight = false
        registrationFailureHandler?(error?.localizedDescription ?? "APNs 注册失败")
    }

    func receiveGenericSignal() {
        Task { _ = await processGenericSignal() }
    }

    func processGenericSignal() async -> PushSignalResult {
        guard let signalHandler else { return .noData }
        return await withCheckedContinuation { continuation in
            let gate = PushSignalCompletionGate()
            let work = Task { @MainActor in
                let result = await signalHandler()
                guard gate.claim() else { return }
                continuation.resume(returning: result)
            }
            Task { @MainActor in
                try? await Task.sleep(nanoseconds: backgroundSignalTimeoutNanoseconds)
                guard gate.claim() else { return }
                work.cancel()
                continuation.resume(returning: .failed)
            }
        }
    }

    func requestAuthorizationAndRegister() async {
        guard deviceToken == nil, !registrationInFlight else { return }
        registrationInFlight = true

        let settings = await notificationCenter.notificationSettings()
        switch settings.authorizationStatus {
        case .notDetermined:
            do {
                let granted = try await notificationCenter.requestAuthorization(options: [.alert, .badge, .sound])
                guard granted else {
                    authorizationDenied = true
                    registrationInFlight = false
                    return
                }
            } catch {
                registrationInFlight = false
                return
            }
        case .denied:
            authorizationDenied = true
            registrationInFlight = false
            return
        default:
            authorizationDenied = false
            break
        }

        UIApplication.shared.registerForRemoteNotifications()
    }
}

@MainActor
final class OPLLinkAppDelegate: NSObject, UIApplicationDelegate, @MainActor UNUserNotificationCenterDelegate {
    let pushCoordinator = PushSignalCoordinator()

    func application(
        _ application: UIApplication,
        didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
    ) -> Bool {
        UNUserNotificationCenter.current().delegate = self
        return true
    }

    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        pushCoordinator.receiveDeviceToken(deviceToken)
    }

    func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {
        pushCoordinator.receiveRegistrationFailure(error)
    }

    func application(
        _ application: UIApplication,
        didReceiveRemoteNotification userInfo: [AnyHashable: Any],
        fetchCompletionHandler completionHandler: @escaping (UIBackgroundFetchResult) -> Void
    ) {
        // Ably Push carries only the generic refresh signal. The app must wake
        // in the background and refresh canonical state over its own session.
        Task { @MainActor in
            switch await pushCoordinator.processGenericSignal() {
            case .newData: completionHandler(.newData)
            case .noData: completionHandler(.noData)
            case .failed: completionHandler(.failed)
            }
        }
    }

    func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        willPresent notification: UNNotification,
        withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void
    ) {
        pushCoordinator.receiveGenericSignal()
        completionHandler([.banner, .badge, .sound])
    }

    func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        didReceive response: UNNotificationResponse,
        withCompletionHandler completionHandler: @escaping () -> Void
    ) {
        pushCoordinator.receiveGenericSignal()
        completionHandler()
    }
}
