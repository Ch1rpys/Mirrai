package com.example.mirraishell

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage

/**
 * Receives Firebase Cloud Messaging messages and turns them into one
 * notification each.
 *
 * Payload contract from the server:
 *
 *   notification.title   generic title, normally "Mirrai"
 *   notification.body    the text the server chose to include
 *   data.kind            string tag (reply / letter / reminder / ...)
 *   data.personaId       numeric id as a string
 *   data.url             path on the user's own server, e.g. "/chat/7"
 *
 * A tap opens MainActivity with the `url` extra; the activity loads
 * `server_url` + that path in its WebView. Nothing is stored here: the payload
 * becomes a notification and is then dropped. No analytics, no tracking, no
 * third-party code besides the FCM transport itself.
 *
 * Note: when the app is in the background, FCM displays a message that has a
 * `notification` payload itself (without calling this service). The manifest's
 * default channel/icon meta-data makes that display match this code.
 */
class MirraiMessagingService : FirebaseMessagingService() {

    override fun onNewToken(token: String) {
        super.onNewToken(token)
        // The server's copy of the token is stale now. If a page is open,
        // MainActivity receives this broadcast and forwards the token through
        // window.mirraiNativeOnToken(token, "android"). If not, the next launch
        // fetches the current token from Firebase.
        sendBroadcast(
            Intent(ACTION_TOKEN_REFRESHED)
                .setPackage(packageName)
                .putExtra(EXTRA_TOKEN, token),
        )
    }

    override fun onMessageReceived(message: RemoteMessage) {
        super.onMessageReceived(message)

        val data = message.data
        // The server normally supplies both. Fall back to the shell's name and
        // a neutral body so a data-only test push still produces something
        // readable instead of crashing or showing an empty notification.
        val title = message.notification?.title?.takeIf { it.isNotBlank() } ?: "Mirrai"
        val body = message.notification?.body?.takeIf { it.isNotBlank() }
            ?: getString(R.string.notification_fallback_body)
        val url = data["url"].orEmpty()
        val id = notificationId(data)

        // Android 13+ silently drops notify() without this permission. Check it
        // explicitly so the behaviour is visible in the code, and because
        // NotificationManagerCompat.notify is permission-annotated.
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) !=
            PackageManager.PERMISSION_GRANTED
        ) {
            return
        }

        ensureNotificationChannel(this)

        val openIntent = Intent(this, MainActivity::class.java).apply {
            // Bring the existing page forward instead of stacking activities.
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
            // Same extra MainActivity reads from its launch intent.
            if (url.isNotEmpty()) putExtra(EXTRA_URL, url)
        }
        val contentIntent = PendingIntent.getActivity(
            this,
            id,
            openIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )

        val notification = NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_notification)
            .setContentTitle(title)
            .setContentText(body)
            .setAutoCancel(true)
            .setContentIntent(contentIntent)
            .setPriority(NotificationCompat.PRIORITY_DEFAULT)
            .build()

        NotificationManagerCompat.from(this).notify(id, notification)
    }

    /**
     * Collapse by conversation: one live notification per persona, the same
     * idea as the web client's `tag: persona-<id>`, so a busy chat does not fill
     * the notification shade. Falls back to the url when personaId is absent.
     */
    private fun notificationId(data: Map<String, String>): Int {
        return data["personaId"]?.toIntOrNull() ?: data["url"]?.hashCode() ?: 0
    }

    companion object {
        /** Package-local broadcast: a new FCM token arrived. */
        const val ACTION_TOKEN_REFRESHED = "com.example.mirraishell.action.TOKEN_REFRESHED"

        /** Intent extra carrying the token from the service to the activity. */
        const val EXTRA_TOKEN = "com.example.mirraishell.extra.TOKEN"

        /**
         * The server's top-level `url` field. This is also the extra FCM itself
         * attaches to the launcher intent when a notification is tapped while
         * the app is in the background, so both paths use the same key.
         */
        const val EXTRA_URL = "url"

        private const val CHANNEL_ID = "mirrai_messages"

        /**
         * Creates the notification channel (required since API 26). Idempotent,
         * so it is safe to call from both the activity and this service.
         */
        fun ensureNotificationChannel(context: Context) {
            val channel = NotificationChannel(
                CHANNEL_ID,
                context.getString(R.string.app_name),
                NotificationManager.IMPORTANCE_DEFAULT,
            )
            context.getSystemService(NotificationManager::class.java)
                ?.createNotificationChannel(channel)
        }
    }
}
