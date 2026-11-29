import UIKit

/**
 * The scene delegate owns the window.
 *
 * iOS 13 and later use the scene life cycle, and the iOS 26/27 SDKs refuse to
 * launch an app delegate that only creates a window itself ("UIScene life
 * cycle is required for apps built with this SDK"). This shell has exactly one
 * scene and one window, so this class does nothing else: it attaches the
 * AppDelegate's single WebViewController to the scene.
 *
 * The view controller is owned by AppDelegate rather than created here on
 * purpose: a notification tap that launches the app from scratch is delivered
 * to AppDelegate before a scene is connected, and it needs the one page it can
 * navigate.
 */
final class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?

    func scene(
        _ scene: UIScene,
        willConnectTo session: UISceneSession,
        options connectionOptions: UIScene.ConnectionOptions
    ) {
        guard let windowScene = scene as? UIWindowScene,
              let appDelegate = UIApplication.shared.delegate as? AppDelegate else {
            return
        }
        let window = UIWindow(windowScene: windowScene)
        window.rootViewController = appDelegate.webViewController
        window.makeKeyAndVisible()
        self.window = window
        // The first screen is set by WebViewController itself; a launch from a
        // notification is handled by AppDelegate's UNUserNotificationCenter
        // delegate once the notification response is delivered.
    }
}
