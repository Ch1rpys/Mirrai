import UIKit
import WebKit
import UserNotifications

/**
 * The whole user interface: one full-screen WKWebView pointing at the user's
 * own Mirrai server.
 *
 * Why a WebView and not native screens: the server already renders the app,
 * and the shell is intentionally thin. It holds no conversation data, no
 * database and no copy of the web client; it is another window onto the same
 * server the user already uses in a browser. That keeps the privacy boundary
 * the same as the web app's (data stays on the user's machine) and means the
 * shell does not need to be updated every time the web app changes.
 *
 * The page talks to native code through one WKScriptMessageHandler and native
 * code talks back through one global function:
 *
 *   page -> native   window.webkit.messageHandlers.mirraiNative.postMessage({ type: "registerPush" })
 *   native -> page   window.mirraiNativeOnToken(token, "ios")
 *
 * Only HTTPS is allowed; App Transport Security is left at its defaults and
 * there is no exception in Info.plist, so cleartext fails instead of being
 * silently used for the user's session.
 */
final class WebViewController: UIViewController {

    /// Must match the handler name used by the page and the loader below.
    private static let messageHandlerName = "mirraiNative"

    private var webView: WKWebView!
    private var pushToken: String?

    /// A path from a notification tap that arrived before the page was ready.
    private var pendingPath: String?

    // MARK: - View

    override func loadView() {
        let configuration = WKWebViewConfiguration()

        // The only native API the page can reach. It is a one-way channel for
        // the bridge calls in this shell's contract; nothing else is exposed.
        configuration.userContentController.add(self, name: Self.messageHandlerName)

        // Ask the page to register for push once it is ready. The web client
        // answers with the postMessage below, which lands in
        // userContentController(_:didReceive:). It runs on every full page
        // load; registering again is cheap and idempotent.
        let loader = """
        (function () {
          if (!window.webkit || !window.webkit.messageHandlers
              || !window.webkit.messageHandlers.mirraiNative) {
            return;
          }
          window.webkit.messageHandlers.mirraiNative.postMessage({ type: "registerPush" });
        })();
        """
        configuration.userContentController.addUserScript(
            WKUserScript(source: loader, injectionTime: .atDocumentEnd, forMainFrameOnly: true)
        )

        let webView = WKWebView(frame: .zero, configuration: configuration)
        webView.navigationDelegate = self
        webView.allowsBackForwardNavigationGestures = true
        self.webView = webView

        // The WebView is the screen: no navigation bar, no tabs, no chrome of
        // the shell's own.
        view = webView
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        openConfiguredServer()
        #if DEBUG
        applyDebugLaunchArguments()
        #endif
    }

    #if DEBUG
    /// Test-only hooks. They are compiled into Debug builds only and have no
    /// effect on Release: the shell's whole push/tap path normally needs a real
    /// iPhone and a real APNs token, neither of which a Simulator has.
    ///
    /// `-MirraiDebugPushToken <token>` hands the page a token exactly the way
    /// APNs would (`window.mirraiNativeOnToken`), so the native-to-page half of
    /// the bridge can be checked on a Simulator.
    /// `-MirraiDebugOpenPath /chat/7` runs the same navigation a notification
    /// tap runs (`open(path:)`), so tap routing can be checked against a real
    /// server without driving the Simulator's notification UI.
    private func applyDebugLaunchArguments() {
        let arguments = ProcessInfo.processInfo.arguments
        if let index = arguments.firstIndex(of: "-MirraiDebugPushToken"),
           index + 1 < arguments.count {
            let token = arguments[index + 1]
            DispatchQueue.main.asyncAfter(deadline: .now() + 2) { [weak self] in
                self?.setPushToken(token)
            }
        }
        if let index = arguments.firstIndex(of: "-MirraiDebugOpenPath"),
           index + 1 < arguments.count {
            let path = arguments[index + 1]
            DispatchQueue.main.asyncAfter(deadline: .now() + 4) { [weak self] in
                self?.open(path: path)
            }
        }
    }
    #endif

    // MARK: - Configuration and loading

    /// The address of the user's own Mirrai server, read from Info.plist.
    private var serverURL: URL? {
        guard let raw = Bundle.main.object(forInfoDictionaryKey: "MirraiServerURL") as? String else {
            return nil
        }
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let url = URL(string: trimmed),
              url.scheme?.lowercased() == "https",
              let host = url.host,
              !host.isEmpty else {
            return nil
        }
        return url
    }

    private func openConfiguredServer() {
        guard let serverURL = serverURL else {
            showConfigurationError()
            return
        }
        // A notification tap can arrive before this page exists; load its path
        // directly instead of the root page.
        if let pendingPath = pendingPath,
           let url = url(forPath: pendingPath, relativeTo: serverURL) {
            self.pendingPath = nil
            webView.load(URLRequest(url: url))
        } else {
            webView.load(URLRequest(url: serverURL))
        }
    }

    /// Shown when the placeholder URL was not replaced. It is a local string;
    /// no network request is made and no error detail is shown to the user.
    private func showConfigurationError() {
        let html = """
        <!doctype html>
        <html>
          <head><meta name="viewport" content="width=device-width, initial-scale=1"></head>
          <body style="font-family: -apple-system, sans-serif; padding: 2em; line-height: 1.5">
            <h1>Mirrai</h1>
            <p>Set <code>MirraiServerURL</code> in <code>Info.plist</code> to the
            <code>HTTPS</code> address of your Mirrai server.</p>
          </body>
        </html>
        """
        webView.loadHTMLString(html, baseURL: nil)
    }

    /// Resolves a notification path such as "/chat/7" against the server URL.
    /// Only same-origin https paths are accepted, so a malformed payload
    /// cannot point the shell at another host.
    private func url(forPath path: String, relativeTo serverURL: URL) -> URL? {
        let trimmed = path.trimmingCharacters(in: .whitespacesAndNewlines)
        guard trimmed.hasPrefix("/"), !trimmed.hasPrefix("//") else { return nil }
        guard let url = URL(string: trimmed, relativeTo: serverURL)?.absoluteURL,
              url.scheme?.lowercased() == "https",
              url.host == serverURL.host else {
            return nil
        }
        return url
    }

    // MARK: - Bridge: native to page

    /// Called by AppDelegate whenever APNs hands over (or refreshes) the token.
    func setPushToken(_ token: String) {
        guard !token.isEmpty else { return }
        pushToken = token
        deliverPushTokenToPage()
    }

    /// Calls `window.mirraiNativeOnToken(token, "ios")` in the page. The token
    /// is hex-encoded by AppDelegate; it is not stored anywhere by the shell.
    private func deliverPushTokenToPage() {
        guard let token = pushToken, isViewLoaded, webView.url != nil else { return }
        let literal = Self.javaScriptLiteral(token)

        DispatchQueue.main.async { [weak self] in
            guard let self = self, self.isViewLoaded else { return }
            self.webView.evaluateJavaScript(
                "window.mirraiNativeOnToken(\(literal), \"ios\");",
                completionHandler: nil
            )
        }
    }

    /// JSON strings are valid JavaScript string literals; this escapes the
    /// token rather than interpolating it raw into a script.
    private static func javaScriptLiteral(_ value: String) -> String {
        guard let data = try? JSONSerialization.data(withJSONObject: value, options: .fragmentsAllowed),
              let literal = String(data: data, encoding: .utf8) else {
            return "\"\""
        }
        return literal
    }

    // MARK: - Bridge: page to native

    /// The page asked for push registration (see the loader in loadView).
    ///
    /// This is the only side effect of `registerPush`: ask iOS for permission
    /// the first time, then register with APNs. There is no tracking, and the
    /// shell never asks for any other permission.
    private func requestPushRegistration() {
        let center = UNUserNotificationCenter.current()
        center.getNotificationSettings { settings in
            switch settings.authorizationStatus {
            case .notDetermined:
                center.requestAuthorization(options: [.alert, .sound, .badge]) { granted, _ in
                    guard granted else { return }
                    // UIKit calls must be on the main thread.
                    DispatchQueue.main.async {
                        UIApplication.shared.registerForRemoteNotifications()
                    }
                }
            case .authorized, .provisional, .ephemeral:
                DispatchQueue.main.async {
                    UIApplication.shared.registerForRemoteNotifications()
                }
            case .denied:
                // The user said no earlier; the shell stays quiet. The page is
                // still usable in the foreground.
                break
            @unknown default:
                break
            }
        }
    }

    // MARK: - Notification navigation

    /// Called by AppDelegate when a notification is tapped. The payload's `url`
    /// is a path on the user's server, so the page navigates in the existing
    /// WebView instead of opening anything outside the shell.
    func open(path: String) {
        DispatchQueue.main.async { [weak self] in
            guard let self = self else { return }
            guard let serverURL = self.serverURL,
                  let url = self.url(forPath: path, relativeTo: serverURL) else {
                return
            }
            guard self.isViewLoaded else {
                // The window is not on screen yet; openConfiguredServer() picks
                // the path up when the view loads.
                self.pendingPath = path
                return
            }
            self.webView.load(URLRequest(url: url))
        }
    }
}

// MARK: - WKScriptMessageHandler

extension WebViewController: WKScriptMessageHandler {
    func userContentController(
        _ userContentController: WKUserContentController,
        didReceive message: WKScriptMessage
    ) {
        // Only the top page may drive the bridge. An embedded frame must not be
        // able to ask for registration or reach native code.
        guard message.name == Self.messageHandlerName, message.frameInfo.isMainFrame else {
            return
        }
        guard let body = message.body as? [String: Any],
              let type = body["type"] as? String,
              type == "registerPush" else {
            return
        }
        requestPushRegistration()
    }
}

// MARK: - WKNavigationDelegate

extension WebViewController: WKNavigationDelegate {
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        // The page may have (re)loaded after the token arrived; hand it over.
        deliverPushTokenToPage()
    }

    func webView(
        _ webView: WKWebView,
        decidePolicyFor navigationAction: WKNavigationAction,
        decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
    ) {
        // Sub-frames and page resources are left alone; only top-level
        // navigation has to stay on the user's server.
        if let targetFrame = navigationAction.targetFrame, !targetFrame.isMainFrame {
            decisionHandler(.allow)
            return
        }
        guard let url = navigationAction.request.url, let serverURL = serverURL else {
            decisionHandler(.cancel)
            return
        }
        let scheme = url.scheme?.lowercased() ?? ""
        if scheme == "https" && url.host == serverURL.host {
            decisionHandler(.allow)
            return
        }

        // The shell is a window onto one server. An http(s) link to another
        // host is handed to the system browser (which has no bridge and no
        // session cookie) and the WebView stays where it was.
        decisionHandler(.cancel)
        if scheme == "https" || scheme == "http" {
            UIApplication.shared.open(url)
        }
    }
}
