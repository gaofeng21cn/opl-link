import UIKit
import UserNotifications

@MainActor
final class PushSignalCoordinator {
    private let notificationCenter: UNUserNotificationCenter
    private var registrationInFlight = false

    private(set) var deviceToken: Data?
    private(set) var authorizationDenied = false
    var tokenHandler: ((Data) -> Void)?
    var registrationFailureHandler: ((String) -> Void)?
    var signalHandler: (() -> Void)?

    init(notificationCenter: UNUserNotificationCenter = .current()) {
        self.notificationCenter = notificationCenter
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
        signalHandler?()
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
