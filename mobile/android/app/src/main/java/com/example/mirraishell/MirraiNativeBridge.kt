package com.example.mirraishell

import android.webkit.JavascriptInterface

/**
 * The object the Mirrai web page sees as `window.MirraiNative`.
 *
 * This is the Android half of the bridge contract (the iOS half is the
 * `mirraiNative` WKScriptMessageHandler, because iOS has no JavaScript
 * interface):
 *
 *   window.MirraiNative.platform()     -> "android"
 *   window.MirraiNative.getPushToken() -> current FCM token, or "" if none yet
 *
 * Only these two methods are exposed. The bridge is added to a WebView that
 * never loads another origin, so the user's server is the only page that can
 * call it. The token itself lives in this object; the shell does not persist it
 * on the phone — the page hands it to the user's own server.
 */
class MirraiNativeBridge {

    @Volatile
    private var token: String = ""

    /** Lets the page tell the two shells apart. */
    @JavascriptInterface
    fun platform(): String = "android"

    /**
     * The current FCM registration token, or an empty string before Firebase
     * has produced one (or while registration is failing). The contract says
     * "string, may be empty", so the page must tolerate that.
     */
    @JavascriptInterface
    fun getPushToken(): String = token

    /** Called by MainActivity when Firebase hands over a new token. */
    fun updateToken(newToken: String) {
        token = newToken
    }

    /** Internal read for MainActivity; not exposed to JavaScript. */
    fun currentToken(): String = token
}
