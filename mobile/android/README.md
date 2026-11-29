# Mirrai Android shell

A single-module Android app: one full-screen `WebView` pointed at the user's own
Mirrai server, plus a `FirebaseMessagingService` that turns FCM messages into
notifications. The shared rationale, the bridge contract and the unverified list
are in the [top-level README](../README.md); this file is the Android-specific
setup.

There is no native UI beyond the WebView, no database and no analytics. The only
third-party dependency is `com.google.firebase:firebase-messaging`.

## 1. Create the Firebase project

1. In the Firebase console (console.firebase.google.com), create a project (or
   reuse one you own). No Firebase product other than Cloud Messaging is needed.
2. Add an **Android app** to the project. Its package name must match the
   `applicationId` in `app/build.gradle.kts`, which is the placeholder
   `com.example.mirraishell`. If you change the application id, also change the
   `namespace` and the Kotlin package directory to match.
3. Download `google-services.json` and put it at:

   ```
   mobile/android/app/google-services.json
   ```

   This file identifies your Firebase project and belongs to you. It is listed
   in `mobile/android/.gitignore` and **must never be committed**.

4. On the server side, configure the FCM credentials (a Firebase service
   account) so the Mirrai server can send notifications to the token the phone
   registers. That is the separately implemented server half; this app only
   receives.

## 2. Point the shell at your server

Edit `app/src/main/res/values/strings.xml`:

```xml
<string name="server_url" translatable="false">https://your-server.example</string>
```

It must be `https://`. The manifest sets `android:usesCleartextTraffic="false"`
and the activity refuses a non-HTTPS value, showing a local error page instead.
Do not commit a real address: the repository ships the
`https://mirrai.example.com` placeholder.

## 3. Build

Requirements: Android Studio (with an SDK that has API 35 installed) or an
Android SDK command-line setup, plus a **JDK 17–21** — Android Gradle Plugin
8.7.3 does not run on Java 25. Android Studio's bundled JDK is the simplest
choice; with Homebrew, `brew install openjdk@21` and point `JAVA_HOME` at it.

With Android Studio: open the `mobile/android` directory as a project and run
the `app` configuration.

Without Android Studio:

```
cd mobile/android
JAVA_HOME=/path/to/jdk-21 ./gradlew assembleDebug
```

The Gradle wrapper is committed (Gradle 8.10.2; AGP 8.7.3 is not compatible with
Gradle 9), so no system Gradle is needed.

`app/google-services.json` is only required for a build with working push:
**debug builds without it succeed and run with push disabled**
(`BuildConfig.MIRRAI_FCM_CONFIGURED` is false; the page's `getPushToken()`
returns `""` and `FirebaseMessaging` is never touched). A **release build
without it fails on purpose** in `preReleaseBuild` — never ship an APK that
cannot receive push. Debug builds also enable WebView contents debugging
(`chrome://inspect`); release builds keep it off.

## 4. Install and run

Use a real device or an emulator image **with Google Play services** — FCM does
not deliver to images without it.

On first launch:

- `MainActivity` loads `server_url` in the WebView.
- It fetches the current FCM token and calls
  `window.mirraiNativeOnToken(token, "android")` in the page whenever one is
  available (and again after a page reload).
- On Android 13+ it requests `POST_NOTIFICATIONS` at runtime. Denying it keeps
  the app usable; it only stops notifications from being shown.
- The page can call `window.MirraiNative.platform()` (`"android"`) and
  `window.MirraiNative.getPushToken()` (string, may be empty) at any time.

## 5. Release signing

Create a keystore locally, for example:

```
keytool -genkeypair -v -keystore mirrai-release.jks -alias mirrai -keyalg RSA \
  -keysize 4096 -validity 10000
```

Then add a `signingConfigs` block in `app/build.gradle.kts` that reads the
keystore path and passwords from a local, uncommitted `keystore.properties`, and
build `assembleRelease`. Keep `*.jks`, `*.keystore` and `keystore.properties` out
of git — the `.gitignore` in this directory covers the first two; add the
properties file there too if you introduce one.

## 6. Notification behaviour

- Foreground: `MirraiMessagingService.onMessageReceived` builds the notification
  (title/body from `notification.title`/`notification.body`, default title
  `Mirrai`) and opens `MainActivity` with the message's `url` as the `url` extra.
- Background: the FCM SDK displays payloads that carry a `notification` object
  itself; the manifest's `default_notification_channel_id` and
  `default_notification_icon` meta-data make that match the service's own
  notification. Tapping it starts `MainActivity`, and the `data.url` value
  arrives as the same `url` extra.
- `MainActivity` appends the path to `server_url` and loads it in the existing
  WebView. Only same-origin paths beginning with `/` are accepted.
- Notifications collapse per `personaId`, so one conversation does not fill the
  notification shade.

## What is not implemented

No icons or launcher artwork are shipped (the app builds; the launcher shows the
system default), no Play Store metadata, and no Google Play data safety
declarations. The project has been built, installed and launched on an API 35
emulator without Firebase (2026-11-29), but never signed for or run on a real
phone, and never received an FCM message. Everything in the top-level NOT
VERIFIED section applies here as well.
