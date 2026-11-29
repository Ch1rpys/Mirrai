import UIKit
import UserNotifications

/**
 * The app delegate owns the single window and the one web screen.
 *
 * The shell has no state of its own: the account, the conversation and the
 * session all live on the user's Mirrai server. This class has two jobs:
 *
 *  1. Register with APNs and hand the device token to the WebView. The page's
 *     `window.mirraiNativeOnToken(token, "ios")` is called by WebViewController
 *     once the token is known, and again after every page load.
 *  2. Receive notification taps and turn the payload's `url` field into a
 *     navigation in that WebView.
 *
 * There is no analytics, no tracking and no persistence here.
 */
@main
final class AppDelegate: UIResponder, UIApplicationDelegate {
    /// The one screen. It is owned here (not created by the SceneDelegate) so a
    /// notification tap delivered during launch — before a scene is connected —
    /// has something to navigate.
    let webViewController = WebViewController()

    func application(
        _ application: UIApplication,
        didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
    ) -> Bool {
        // Become the notification delegate before the first push can arrive, so
        // a tap that launches the app from scratch still reaches us below.
        UNUserNotificationCenter.current().delegate = self

        // Asking for the APNs token does not show a permission prompt; the
        // prompt only appears when the page asks for push registration
        // (see WebViewController.requestPushRegistration). Registering at
        // launch means the token is usually ready by the time the page loads.
        application.registerForRemoteNotifications()
        return true
    }

    // MARK: - APNs

    func application(
        _ application: UIApplication,
        didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data
    ) {
        // The server contract expects the hex form of the APNs token (the form
        // Apple prints in its own examples), not base64. Nothing is stored on
        // the phone: WebViewController forwards `window.mirraiNativeOnToken`
        // to the page, and the page hands the token to the user's server.
        let token = deviceToken.map { String(format: "%02x", $0) }.joined()
        webViewController.setPushToken(token)
    }

    func application(
        _ application: UIApplication,
        didFailToRegisterForRemoteNotificationsWithError error: Error
    ) {
        // No token means no push. The app stays usable: the page simply never
        // receives a token, and the user can keep using the shell in the
        // foreground. Do not log the error payload or anything user-specific.
        NSLog("MirraiShell: APNs registration failed: %@", error.localizedDescription)
    }
}

// MARK: - UNUserNotificationCenterDelegate

extension AppDelegate: UNUserNotificationCenterDelegate {
    /// Show a notification that arrives while the app is open. The content is
    /// whatever the user's server put in the payload; the shell adds nothing.
    func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        willPresent notification: UNNotification,
        withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void
    ) {
        #if DEBUG
        // Test-only: with a simulated push (xcrun simctl push) this is how a
        // simulator check sees which custom fields actually reached the app.
        // Only the routing fields are printed — never the notification text.
        let userInfo = notification.request.content.userInfo
        NSLog(
            "MirraiShell debug: notification delivered url=%@ kind=%@",
            (userInfo["url"] as? String) ?? "-",
            (userInfo["kind"] as? String) ?? "-"
        )
        #endif
        completionHandler([.banner, .list, .sound])
    }

    /// A tap on a notification. The server sends the target path as the
    /// top-level `url` field (for example "/chat/7"); the shell opens the
    /// server URL plus that path. No other payload field is used.
    func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        didReceive response: UNNotificationResponse,
        withCompletionHandler completionHandler: @escaping () -> Void
    ) {
        let userInfo = response.notification.request.content.userInfo
        #if DEBUG
        NSLog(
            "MirraiShell debug: notification tapped url=%@",
            (userInfo["url"] as? String) ?? "-"
        )
        #endif
        if let path = userInfo["url"] as? String {
            webViewController.open(path: path)
        }
        completionHandler()
    }
}
