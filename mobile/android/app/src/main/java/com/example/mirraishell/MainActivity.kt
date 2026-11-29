package com.example.mirraishell

import android.Manifest
import android.annotation.SuppressLint
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.util.Log
import android.view.ViewGroup
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import com.google.firebase.messaging.FirebaseMessaging
import org.json.JSONObject

/**
 * The whole Android UI: one full-screen WebView pointing at the user's own
 * Mirrai server.
 *
 * Why a WebView and not native screens: the server already renders the app and
 * holds all of the data. The shell is deliberately thin — no database, no copy
 * of the conversation, and no state besides the WebView's own cookies and DOM
 * storage (needed to stay logged in). That keeps the privacy boundary the same
 * as the web app's: the data stays on the user's machine.
 *
 * Bridge contract with the page (the server side is implemented separately):
 *
 *   page  -> native  window.MirraiNative.platform()      returns "android"
 *   page  -> native  window.MirraiNative.getPushToken()  returns the FCM token (may be "")
 *   native -> page   window.mirraiNativeOnToken(token, "android")
 *
 * There is no analytics, no tracking and no third-party code except Firebase
 * Messaging, which only transports push notifications.
 */
class MainActivity : AppCompatActivity() {

    companion object {
        private const val TAG = "MirraiShell"

        /** The name the page uses for the JavaScript interface. */
        private const val BRIDGE_NAME = "MirraiNative"

        private const val REQUEST_POST_NOTIFICATIONS = 1
    }

    private lateinit var webView: WebView
    private lateinit var bridge: MirraiNativeBridge

    /** A path from a notification tap that has not been loaded yet. */
    private var pendingPushPath: String? = null

    /** Carries a refreshed FCM token from MirraiMessagingService. */
    private val tokenRefreshReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context?, intent: Intent?) {
            val token = intent?.getStringExtra(MirraiMessagingService.EXTRA_TOKEN).orEmpty()
            if (token.isNotEmpty()) deliverToken(token)
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        bridge = MirraiNativeBridge()
        webView = createWebView()
        setContentView(webView)

        keepContentOutOfSystemBars()

        // The channel must exist before the FCM SDK displays a background
        // message itself; creating it is idempotent.
        MirraiMessagingService.ensureNotificationChannel(this)

        // A notification tap may be the reason this activity started. Consume
        // the extra so a configuration change does not navigate again.
        pendingPushPath = intent?.getStringExtra(MirraiMessagingService.EXTRA_URL)
        intent?.removeExtra(MirraiMessagingService.EXTRA_URL)
        openConfiguredServer()

        // Token refresh happens on a background thread in the FCM service. The
        // service is in the same process, so a package-local broadcast is enough
        // to carry the new token to the open page. When the app is not open there
        // is nothing to deliver: the next launch fetches the current token.
        ContextCompat.registerReceiver(
            this,
            tokenRefreshReceiver,
            IntentFilter(MirraiMessagingService.ACTION_TOKEN_REFRESHED),
            ContextCompat.RECEIVER_NOT_EXPORTED,
        )

        // Push is optional. Ask for the notification permission (Android 13+)
        // and fetch the current FCM token without blocking the UI.
        requestNotificationPermission()
        if (BuildConfig.MIRRAI_FCM_CONFIGURED) {
            fetchPushToken()
        } else {
            // No Firebase config at build time. Calling FirebaseMessaging
            // without FirebaseOptions throws, so a build made without
            // google-services.json simply has no token to hand over; the page's
            // getPushToken() returns "". Release builds cannot get here.
            Log.i(TAG, "FCM is not configured in this build — push is disabled")
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        val path = intent.getStringExtra(MirraiMessagingService.EXTRA_URL) ?: return
        intent.removeExtra(MirraiMessagingService.EXTRA_URL)
        navigateToPushPath(path)
    }

    override fun onDestroy() {
        unregisterReceiver(tokenRefreshReceiver)
        // Drop the JavaScript interface before the WebView is destroyed so the
        // page cannot call into a finishing activity.
        webView.removeJavascriptInterface(BRIDGE_NAME)
        (webView.parent as? ViewGroup)?.removeView(webView)
        webView.destroy()
        super.onDestroy()
    }

    // MARK: - WebView setup

    @SuppressLint("SetJavaScriptEnabled")
    private fun createWebView(): WebView {
        // Debug builds can be inspected from a desktop browser (chrome://inspect
        // or the DevTools protocol). Release builds keep this off. It only
        // exposes the WebView that is already showing the page; no data is
        // copied anywhere.
        if (BuildConfig.DEBUG) {
            WebView.setWebContentsDebuggingEnabled(true)
        }
        val webView = WebView(this)
        webView.settings.apply {
            javaScriptEnabled = true
            // The Mirrai web client keeps its login session in localStorage, so
            // DOM storage is required.
            domStorageEnabled = true
            // The shell only ever shows the user's server over HTTPS; local
            // files and content URIs have no use here and would widen what a
            // page could reach.
            allowFileAccess = false
            allowContentAccess = false
        }

        // The page reaches native code only through this named object; see
        // MirraiNativeBridge. It is added before any page load starts.
        webView.addJavascriptInterface(bridge, BRIDGE_NAME)

        webView.webViewClient = object : WebViewClient() {
            override fun onPageFinished(view: WebView?, url: String?) {
                // A page (re)load can finish after the token arrived; hand the
                // current token over again so it is not lost.
                view?.let { sendTokenToPage(it) }
            }

            override fun shouldOverrideUrlLoading(view: WebView?, request: WebResourceRequest?): Boolean {
                val uri = request?.url ?: return false
                val server = serverUriOrNull()
                if (server != null && uri.scheme == "https" && uri.host == server.host) {
                    return false // stay inside the user's server
                }
                // The shell is a window onto one server; the bridge must not be
                // exposed to another origin. Other http(s) links open in the
                // system browser, which has no bridge and no session cookie.
                if (uri.scheme == "https" || uri.scheme == "http") {
                    runCatching { startActivity(Intent(Intent.ACTION_VIEW, uri)) }
                }
                return true
            }
        }
        return webView
    }

    /**
     * Android 15 (API 35) draws apps edge-to-edge when they target API 35; the
     * WebView then has to keep its content out of the system bars and above the
     * soft keyboard itself. Older releases lay the activity out inside the
     * system bars already, so this only applies from API 35 on.
     */
    private fun keepContentOutOfSystemBars() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.VANILLA_ICE_CREAM) return
        WindowCompat.setDecorFitsSystemWindows(window, false)
        ViewCompat.setOnApplyWindowInsetsListener(webView) { view, insets ->
            val bars = insets.getInsets(
                WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.ime(),
            )
            view.setPadding(bars.left, bars.top, bars.right, bars.bottom)
            WindowInsetsCompat.CONSUMED
        }
        // Keep the system bar icons readable over the page's own background.
        val lightIcons = (resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK) != Configuration.UI_MODE_NIGHT_YES
        WindowCompat.getInsetsController(window, window.decorView).apply {
            isAppearanceLightStatusBars = lightIcons
            isAppearanceLightNavigationBars = lightIcons
        }
    }

    // MARK: - Server configuration

    /** The user's server address from strings.xml; HTTPS only, on purpose. */
    private fun serverUriOrNull(): Uri? {
        val raw = getString(R.string.server_url).trim()
        val uri = Uri.parse(raw)
        // The session cookie and the conversation travel over this connection.
        // The manifest also blocks cleartext traffic; this keeps the failure
        // readable when the placeholder was not replaced.
        return if (raw.startsWith("https://") && uri.scheme == "https" && !uri.host.isNullOrEmpty()) {
            uri
        } else {
            null
        }
    }

    private fun openConfiguredServer() {
        val server = serverUriOrNull()
        if (server == null) {
            showConfigurationError()
            return
        }
        // A tap from a cold start can carry a path before the page exists; load
        // that path directly instead of the root page.
        val target = pendingPushPath?.let { pushUrl(server, it) } ?: server
        pendingPushPath = null
        webView.loadUrl(target.toString())
    }

    /** A local page shown when the placeholder server_url was not replaced. */
    private fun showConfigurationError() {
        val html = """
            <!doctype html>
            <html>
              <head><meta name="viewport" content="width=device-width, initial-scale=1"></head>
              <body style="font-family: sans-serif; padding: 2em; line-height: 1.5">
                <h1>Mirrai</h1>
                <p>Set <code>server_url</code> in <code>res/values/strings.xml</code>
                to the HTTPS address of your Mirrai server.</p>
              </body>
            </html>
        """.trimIndent()
        webView.loadDataWithBaseURL(null, html, "text/html", "utf-8", null)
    }

    /**
     * The server sends the target as a path such as "/chat/7". Only a
     * same-origin path is accepted, so a malformed payload cannot point the
     * shell at another host.
     */
    private fun pushUrl(server: Uri, rawPath: String): Uri? {
        val path = rawPath.trim()
        if (!path.startsWith("/") || path.startsWith("//")) return null
        return Uri.parse(server.toString().trimEnd('/') + path)
    }

    /** A notification tap while the activity is already open. */
    private fun navigateToPushPath(rawPath: String) {
        val server = serverUriOrNull() ?: return
        val target = pushUrl(server, rawPath) ?: return
        webView.loadUrl(target.toString())
    }

    // MARK: - Push token

    /** Reads the current FCM token; push is optional, so failure is not fatal. */
    private fun fetchPushToken() {
        FirebaseMessaging.getInstance().token.addOnCompleteListener { task ->
            if (!task.isSuccessful) {
                // Without a token the page gets an empty string from
                // getPushToken(), and the app itself works normally.
                Log.w(TAG, "FCM registration token unavailable", task.exception)
                return@addOnCompleteListener
            }
            deliverToken(task.result.orEmpty())
        }
    }

    /** Stores the token for getPushToken() and tells the open page about it. */
    private fun deliverToken(token: String) {
        if (token.isEmpty() || isFinishing || isDestroyed) return
        bridge.updateToken(token)
        webView.post { sendTokenToPage(webView) }
    }

    /** Calls window.mirraiNativeOnToken(token, "android") in the page. */
    private fun sendTokenToPage(view: WebView) {
        val token = bridge.currentToken()
        if (token.isEmpty()) return
        // JSONObject.quote builds the JavaScript string literal safely.
        val script = "window.mirraiNativeOnToken(${JSONObject.quote(token)}, \"android\")"
        view.evaluateJavascript(script, null)
    }

    // MARK: - Notification permission

    /**
     * Android 13+ requires POST_NOTIFICATIONS at runtime. The shell asks when it
     * starts; a denial is respected (Android stops showing the dialog after
     * repeated refusals) and the app keeps working without notifications.
     */
    private fun requestNotificationPermission() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return
        val granted = ContextCompat.checkSelfPermission(
            this,
            Manifest.permission.POST_NOTIFICATIONS,
        ) == PackageManager.PERMISSION_GRANTED
        if (!granted) {
            requestPermissions(
                arrayOf(Manifest.permission.POST_NOTIFICATIONS),
                REQUEST_POST_NOTIFICATIONS,
            )
        }
    }
}
