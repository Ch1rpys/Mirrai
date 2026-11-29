# Mirrai mobile shell (iOS + Android)

Mirrai normally runs as a web app on the user's own machine. This directory
contains a **thin native shell** for phones: one full-screen WebView pointed at
the user's own Mirrai server, plus push registration so the phone can be told
"there is something new" while the app is closed.

The shell is not a second client. It does not talk to a Mirrai API of its own,
does not store the conversation and does not bundle the web client's code —
every screen it shows is served by the user's server over HTTPS.

There are two independent implementations, with no shared code:

- **iOS** (`mobile/ios/`): UIKit + WKWebView + Apple Push Notification service
  (APNs). Apple system frameworks only; no CocoaPods, no Swift Package Manager.
- **Android** (`mobile/android/`): Kotlin + WebView + Firebase Cloud Messaging
  (FCM). Firebase Messaging is the only third-party dependency; it exists
  because Android does not deliver notifications any other way.

> **Status: source only — NOT VERIFIED.** Neither project has ever been built,
> signed, installed or used to receive a real push on this machine. Read the
> [NOT VERIFIED](#not-verified) section before trusting any of this.

## What it is

| | |
|---|---|
| Goal | a window onto the user's own Mirrai server, plus push |
| UI | one full-screen WebView; no native screens, tabs or menus of our own |
| Transport | HTTPS only. iOS has **no** App Transport Security exception; Android sets `android:usesCleartextTraffic="false"` and the shell also refuses non-`https` addresses itself |
| Data on the phone | only what the WebView keeps to stay logged in (cookies and DOM storage). No app database, no cached conversations, no files |
| Third-party code | none on iOS; Firebase Messaging (FCM transport) on Android. No analytics, no crash reporting, no advertising SDKs |
| Committed secrets | none. The server address is the placeholder `https://mirrai.example.com`, the bundle/application id is the placeholder `com.example.mirraishell`, and the Firebase config file is not in the repository |
| Accounts | the user's own Mirrai login, entered in the web page. The shell never asks for credentials |

## What is required

- **A Mirrai server reachable over HTTPS.** The shell talks to no other server.
  A self-signed certificate has to be trusted by the phone (installed CA profile
  on iOS, user CA on Android) or the server needs a certificate the phone
  already trusts; the shell deliberately does not bypass certificate checks.
- **iOS:** a paid Apple Developer account (push notifications need an app id
  with the Push Notifications capability and an APNs key/certificate installed
  on the server side), plus a Mac with Xcode and XcodeGen.
- **Android:** a Firebase project with an Android app registered under the same
  application id the build uses, plus FCM credentials (a service account) on the
  server side, plus Android Studio (or a Gradle/Android SDK setup).
- **The server side of the bridge**, implemented separately: it stores the push
  token the web client reports and uses APNs/FCM to send the notification
  payload described below. This repository's shell only carries the token and
  displays the notification.

## Native dependencies and licences

The shells are platform projects, not npm packages, so the npm dependency
whitelist in the handbook does not cover them. The user's 2026-11-28 decision
to ship the thin shells covers exactly these; anything new needs the same kind
of decision first.

| Project | Dependency | Version | Licence | Why |
|---|---|---|---|---|
| iOS | none | — | — | Apple system frameworks only (UIKit, WebKit, UserNotifications) |
| Android | `androidx.appcompat:appcompat` | 1.7.0 | Apache-2.0 | activity/theme base |
| Android | `androidx.core:core-ktx` | 1.13.1 | Apache-2.0 | Kotlin extensions |
| Android | `com.google.firebase:firebase-messaging` | 24.1.0 | Apache-2.0 | FCM delivery (Android has no system push channel without it) |
| Android | `com.google.gms.google-services` Gradle plugin | 4.4.2 | Apache-2.0 | reads the Firebase config file |
| Android | Android Gradle Plugin | 8.7.3 | Apache-2.0 | build only |

## The bridge between the web page and the shell

The web client and the server side use this contract; the shell implements the
native half of it. The page must define `window.mirraiNativeOnToken` before the
shell calls it.

### Web page → shell

| Platform | Call | Meaning |
|---|---|---|
| Android | `window.MirraiNative.platform()` | returns the string `"android"` |
| Android | `window.MirraiNative.getPushToken()` | returns the current FCM token as a string; may be empty before Firebase has produced one |
| iOS | `window.webkit.messageHandlers.mirraiNative.postMessage({ type: "registerPush" })` | asks the shell to request notification authorization and register with APNs. The shell also sends this itself once each page load, so registration does not depend on a button in the page |

### Shell → web page

```
window.mirraiNativeOnToken(token, platform)
```

`platform` is the string `"ios"` or `"android"`. The shell calls it whenever a
push token is available: at launch when the token is known, when the token
refreshes, after iOS registration completes, and again after every page (re)load
if a token is already known. On iOS the token argument is the hex-encoded APNs
device token; on Android it is the FCM registration token.

### Notification payload

Both platforms send the same logical payload. The server side decides the title
and body text; the shell does not add any content of its own.

- **APNs:** `aps.alert` with `title` (normally the generic title `Mirrai`) and
  `body`, plus top-level custom fields `kind` (string), `personaId` (number) and
  `url` (string beginning with `/`, for example `/chat/7`).
- **FCM:** `notification.title` and `notification.body`, plus a `data` object
  with the same fields as strings: `kind`, `personaId`, `url`.

When a notification is tapped, the shell loads the server URL plus the `url`
path in the existing WebView (or brings the app forward and navigates). The
shell ignores every other field.

### How the push token reaches the server

1. The phone's OS gives the shell a token: APNs device token on iOS, FCM
   registration token on Android.
2. The shell hands it to the page with `window.mirraiNativeOnToken(token, platform)`.
3. The web client sends the token to the user's own Mirrai server together with
   the user's push settings (this is the separately implemented server side; the
   shell itself never contacts the server except by loading its pages).
4. Later, the server sends push notifications through APNs/FCM using that token.

There is no third-party analytics or registration service in between. Push
delivery itself necessarily passes through Apple or Google — that is the push
transport, not an account or tracking service, and the shell stores nothing
about it.

## Layout

```
mobile/
  README.md                     this file
  ios/
    project.yml                 XcodeGen spec (deployment target iOS 16)
    MirraiShell/
      Info.plist                MirraiServerURL + remote-notification background mode
      MirraiShell.entitlements  aps-environment
      AppDelegate.swift         APNs registration, notification taps
      WebViewController.swift   the WKWebView, bridge and navigation
  android/
    README.md                   Firebase-specific setup notes
    settings.gradle.kts
    build.gradle.kts            plugin versions
    gradle.properties
    app/
      build.gradle.kts          app id, SDK levels, dependencies
      proguard-rules.pro
      src/main/AndroidManifest.xml
      src/main/java/com/example/mirraishell/
        MainActivity.kt          the WebView, bridge plumbing, notification permission
        MirraiNativeBridge.kt    the `window.MirraiNative` object
        MirraiMessagingService.kt FCM service → notification
      src/main/res/...          strings (server_url), theme, notification icon
```

## iOS: build and run

1. Replace the placeholder in `ios/MirraiShell/Info.plist`:
   `MirraiServerURL` must be your server's `https://` address.
2. Use a bundle id you own. `ios/project.yml` has the placeholder
   `com.example.mirraishell`; change `PRODUCT_BUNDLE_IDENTIFIER`, and register
   that id in your Apple Developer account with Push Notifications enabled.
3. Generate the project (XcodeGen is a developer tool, not a dependency of this
   repository):

   ```
   cd mobile/ios
   xcodegen generate
   open MirraiShell.xcodeproj
   ```

4. In Xcode, select your team under *Signing & Capabilities*, then run on a
   **real device**. APNs registration needs a provisioning profile with the Push
   Notifications capability; an unsigned simulator build will not get a token.
5. On first page load the shell asks for notification permission, registers
   with APNs, and calls `window.mirraiNativeOnToken(token, "ios")` once it has a
   token. Nothing is shown if the user denies the permission; the app still
   works in the foreground.
6. The entitlements file says `aps-environment` = `development`, which is right
   for Xcode-installed development builds. TestFlight/App Store builds use
   `production`; change that value for release builds (or verify the archived
   entitlements) and configure the server for the matching APNs environment.

The deployment target is iOS 16. There are no package dependencies to resolve.

## Android: build and run

The short version; the Firebase-specific details are in
[`mobile/android/README.md`](android/README.md).

1. Create a Firebase project and register an Android app with the application
   id you will build with (placeholder: `com.example.mirraishell`). Download
   `google-services.json` and put it at `mobile/android/app/google-services.json`.
   That file is **git-ignored and must never be committed** — it is personal to
   your Firebase project. The Gradle build fails without it on purpose.
2. Replace the placeholder in `mobile/android/app/src/main/res/values/strings.xml`:
   `server_url` must be your server's `https://` address.
3. Open `mobile/android` in Android Studio and build/run, or generate a Gradle
   wrapper once (`gradle wrapper`) and use `./gradlew assembleDebug`. The build
   uses `compileSdk = 35`, `minSdk = 26` and needs a JDK that suits the Android
   Gradle Plugin (Android Studio's bundled JDK is the simplest choice).
4. FCM requires Google Play services, so use a real device or an emulator image
   with Play services. On first launch the shell registers with FCM, calls
   `window.mirraiNativeOnToken(token, "android")`, and on Android 13+ asks for
   the notification permission. `MainActivity` requests it at runtime;
   `AndroidManifest.xml` declares it.
5. For a release build, create a local keystore and signing config. Never commit
   the keystore or its passwords.

No other Android dependency is used: appcompat and AndroidX core, plus Firebase
Messaging.

## Changing the server address

- iOS: `MirraiServerURL` in `ios/MirraiShell/Info.plist`.
- Android: `server_url` in `android/app/src/main/res/values/strings.xml`.

Both must be `https://`. The shell shows a local error page if the value is not
a valid HTTPS address.

## Privacy notes

- No analytics, no crash reporting, no advertising SDKs, no third-party SDKs
  other than Firebase Messaging on Android.
- The shell keeps no conversation data. The WebView's cookies and local storage
  exist only to keep the user logged in; they stay in the WebView's sandbox.
  On Android the app opts out of system backup (`android:allowBackup="false"`),
  so that session data is not copied to a cloud backup service.
- The shell does not log notification content or tokens.
- Push metadata necessarily passes through Apple's or Google's push service.
  How much text a notification contains is decided by the server side and the
  user's settings, not by the shell.

## NOT VERIFIED

This is the honest list. Everything here is unverified on this machine:

- **These sources have never been built, signed, installed or used to receive
  a real push.** No iPhone or Android device was involved.
- The iOS project has not been generated by XcodeGen, opened in Xcode or
  compiled as an app. The Swift files were only typechecked in isolation against
  the iOS SDK; signing, entitlements, provisioning and the archive flow are
  untested.
- The Android project has not been opened in Android Studio, resolved by Gradle
  or built. No Android SDK was available, no Firebase project exists, and no
  `google-services.json` was used.
- **Real APNs/FCM delivery is unverified.** No notification has been sent from a
  Mirrai server through Apple or Google to this shell. Notification display and
  tap-to-navigate behaviour on foreground, background and cold start are
  untested on a device.
- The bridge has not been exercised against a live Mirrai web client in a real
  WebView. The names of the JavaScript calls and the notification fields match
  the contract described above, but the server side that registers tokens and
  sends pushes is implemented separately and was not available while writing
  this shell.
- Background/foreground notification behaviour on real OS versions (iOS 16 and
  later, Android 8 through 16) is untested. Runtime notification permission on
  Android 13+ has not been seen on a device.
- App icons are not included. Both platforms build without them, but App Store
  and Play Store listings require icons and store metadata; the store flows,
  signing, review and privacy declarations have not been done.
- Self-signed HTTPS certificates, proxies, and cookie/session behaviour inside
  WKWebView and Android WebView are untested.
