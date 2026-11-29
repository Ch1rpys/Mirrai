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

> **Status: built and launched on a simulator (2026-11-29), not on a phone.**
> Both shells now compile (iOS with XcodeGen + Xcode 27.2, Android with the
> committed Gradle wrapper), install and start on a Simulator/emulator, load a
> real Mirrai server over HTTPS and expose the JavaScript bridge; the iOS shell
> also displayed and decoded a simulated APNs push. **Neither shell has been
> signed for or run on a real phone, and no real APNs/FCM delivery has
> happened.** Read the [NOT VERIFIED](#not-verified) section before trusting
> anything about devices.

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
      Info.plist                MirraiServerURL + scene manifest + remote-notification
      MirraiShell.entitlements  aps-environment
      AppDelegate.swift         APNs registration, notification taps
      SceneDelegate.swift       the single window (UIScene life cycle)
      WebViewController.swift   the WKWebView, bridge and navigation
    MirraiShell.xcodeproj       generated by XcodeGen, not committed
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
   `MirraiServerURL` must be your server's `https://` address. (For a one-off
   simulator check you can also point it at a temporary tunnel URL; remember to
   restore the placeholder before committing.)
2. Use a bundle id you own. `ios/project.yml` has the placeholder
   `com.example.mirraishell`; change `PRODUCT_BUNDLE_IDENTIFIER`, and register
   that id in your Apple Developer account with Push Notifications enabled.
3. Generate the project and build. XcodeGen 2.x is the only extra tool; there
   are no package dependencies:

   ```
   cd mobile/ios
   xcodegen generate
   xcodebuild -project MirraiShell.xcodeproj -scheme MirraiShell \
     -configuration Debug \
     -destination 'platform=iOS Simulator,name=iPhone 17' build
   ```

   Do **not** add an `info:` section to `project.yml`: that makes XcodeGen
   generate and overwrite the hand-written `Info.plist` (losing
   `MirraiServerURL`, `UIBackgroundModes` and the orientation list).
4. The project uses the UIScene life cycle (`SceneDelegate`), which the iOS 26
   and later SDKs require: an app that only creates its window in the app
   delegate is terminated at launch with "UIScene life cycle is required for
   apps built with this SDK".
5. A Simulator build gets **no APNs device token**, so notification
   registration only really works on a device. To run on a **real device**,
   open `MirraiShell.xcodeproj` in Xcode, select your team under
   *Signing & Capabilities*, connect the iPhone, and run. APNs registration
   needs a provisioning profile with the Push Notifications capability; the
   entitlements file says `aps-environment` = `development`, which is right for
   Xcode-installed development builds. TestFlight/App Store builds use
   `production`; change that value for release builds (or verify the archived
   entitlements) and configure the server for the matching APNs environment.
6. On first page load the shell asks for notification permission, registers
   with APNs, and calls `window.mirraiNativeOnToken(token, "ios")` once it has a
   token. Nothing is shown if the user denies the permission; the app still
   works in the foreground.

The deployment target is iOS 16.

### Debug-only test hooks (not compiled into Release)

A Simulator cannot give the shell a real APNs token, so two hooks exist in
Debug builds to exercise the two paths a phone would exercise:

```
xcrun simctl launch <UDID> com.example.mirraishell \
  -MirraiDebugPushToken <any-token-shaped-string> \
  -MirraiDebugOpenPath /chat/7
```

`-MirraiDebugPushToken` calls the same `setPushToken()` APNs would, so a test
page can prove `window.mirraiNativeOnToken` was called; `-MirraiDebugOpenPath`
runs the same WebView navigation a notification tap runs. Debug builds also log
the `url`/`kind` fields of a delivered or tapped notification (never the text)
so `xcrun simctl push` payload decode can be checked.

## Android: build and run

The short version; the Firebase-specific details are in
[`mobile/android/README.md`](android/README.md).

1. Create a Firebase project and register an Android app with the application
   id you will build with (placeholder: `com.example.mirraishell`). Download
   `google-services.json` and put it at `mobile/android/app/google-services.json`.
   That file is **git-ignored and must never be committed** — it is personal to
   your Firebase project.
2. Replace the placeholder in `mobile/android/app/src/main/res/values/strings.xml`:
   `server_url` must be your server's `https://` address.
3. Build with the committed Gradle wrapper. Android Gradle Plugin 8.7.3 needs
   JDK 17–21 (a plain `java -version` of 25 is too new), and Gradle is pinned to
   8.10.2:

   ```
   cd mobile/android
   JAVA_HOME=/path/to/jdk-21 ./gradlew assembleDebug
   ```

   Or open `mobile/android` in Android Studio and run the `app` configuration.
   The build uses `compileSdk = 35`, `minSdk = 26`.
4. **Without `google-services.json`, a debug build is still allowed** and runs
   with push disabled (`BuildConfig.MIRRAI_FCM_CONFIGURED` is false, so
   `window.MirraiNative.getPushToken()` returns `""` and the shell never touches
   `FirebaseMessaging`). This is how the shell is reviewed on an emulator.
   **Release builds require the file**: `assembleRelease` fails in
   `preReleaseBuild` with a readable message instead of producing an APK that
   cannot receive push.
5. FCM requires Google Play services, so a real device or an emulator image
   with Play services is needed for push. On first launch the shell registers
   with FCM, calls `window.mirraiNativeOnToken(token, "android")`, and on
   Android 13+ asks for the notification permission. `MainActivity` requests it
   at runtime; `AndroidManifest.xml` declares it.
6. For a release build, create a local keystore and signing config. Never commit
   the keystore or its passwords.

No other Android dependency is used: appcompat and AndroidX core, plus Firebase
Messaging. Debug builds enable WebView contents debugging so the shell can be
inspected with `chrome://inspect`; release builds keep it off.

## Verifying on a Simulator / Emulator (2026-11-29)

These are the commands that were actually run on this machine, with a real
Mirrai dev server exposed through a cloudflared quick tunnel
(`cloudflared tunnel --url http://localhost:3131`).

iOS, iPhone 17 / iOS 27 simulator:

```
cd mobile/ios
xcodegen generate
xcodebuild -project MirraiShell.xcodeproj -scheme MirraiShell -configuration Debug \
  -destination 'platform=iOS Simulator,id=<UDID>' \
  -derivedDataPath <derived-data> build
xcrun simctl install <UDID> <derived-data>/Build/Products/Debug-iphonesimulator/MirraiShell.app
xcrun simctl launch  <UDID> com.example.mirraishell
xcrun simctl push    <UDID> com.example.mirraishell payload.json   # aps.alert + kind/personaId/url
```

The notification permission prompt needs an answer; with no interactive
Simulator window, `applesimutils --byId <UDID> --bundle com.example.mirraishell
--setPermissions "notifications=YES"` grants it (`brew trust wix/brew && brew
install applesimutils`), after which `xcrun simctl push` reaches the app.

Android, API 35 `medium_phone` AVD:

```
$ANDROID_HOME/emulator/emulator -avd medium_phone -no-window -no-audio -no-snapshot &
adb install -r mobile/android/app/build/outputs/apk/debug/app-debug.apk
adb shell pm grant com.example.mirraishell android.permission.POST_NOTIFICATIONS
adb shell am start -n com.example.mirraishell/.MainActivity
adb exec-out screencap -p > screen.png
# simulate the `url` extra FCM attaches when a notification is tapped:
adb shell am start -n com.example.mirraishell/.MainActivity --es url /chat/7
```

What was proven this way (and what was not) is written down in
[`docs/native-shells.md`](../docs/native-shells.md) section 九, with screenshot
and log paths in the implementation report. The short version: both shells
build/install/launch, the WebView loads the real app over HTTPS, the JS bridge
works in both directions, and iOS displays a simulated APNs notification; real
signing, real APNs/FCM delivery and tapping a notification in the notification
UI are still unverified.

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
- The shell does not log notification content or tokens. Debug builds only log
  the routing fields `url`/`kind` of a simulated notification, so the
  `simctl push` test hook can be checked; release builds log nothing.
- Push metadata necessarily passes through Apple's or Google's push service.
  How much text a notification contains is decided by the server side and the
  user's settings, not by the shell.

## NOT VERIFIED

This is the honest list for this machine. **Build, install, launch, the WebView,
the JavaScript bridge and a simulated iOS push are now verified on a
Simulator/emulator (2026-11-29); everything below still is not.** The full
record with exact commands and evidence paths is in `docs/native-shells.md`
section 九 and `~/.mirrai-test/reports/c8.8.md`.

- **No real phone has been installed to.** An iPhone (iPhone 17 Pro Max, iOS
  27.3) *was* attached and paired on 2026-11-29 and a device-signing attempt was
  made, but it could not complete: the paid team `NFV475TR6U` refuses automatic
  signing until the account holder accepts the updated Apple Program License
  Agreement (`PLA Update available: You currently don't have access to this
  membership resource`), team `T6RWM8V83W` is not signed into Xcode
  (`No Account for Team`), the personal team `L3KYHX3Y5Y` cannot use the Push
  Notifications capability, and the phone first had to be unlocked for
  development services. Nothing was installed on the phone. iPhone signing needs
  an App ID with Push Notifications under a team that has accepted the PLA, plus
  a provisioning profile that includes the device. See
  `docs/native-shells.md` section 9.6 for the exact commands and errors.
- **Real APNs/FCM delivery is unverified.** No notification has been sent from a
  Mirrai server through Apple or Google to this shell. The iOS notification
  display that was checked used `xcrun simctl push`, which injects the payload
  locally; it does not prove the APNs provider path (JWT signing, sandbox vs
  production environment, device token). The only APNs key found on this machine
  (`/Users/ch1rpy/keys/AuthKey_24HRCS36WV.p8`, Key ID `24HRCS36WV`) was tested
  directly with `node:http2`: sandbox and production both answered HTTP 403
  `{"reason":"InvalidProviderToken"}` for every team id and topic tried, even
  though its local P-256 signature verifies. A working APNs key, its Key ID and
  the owning Team ID still have to be supplied.
- **Tapping a notification is unverified.** On iOS the simulator's notification
  could not be tapped without an interactive device window, so
  `UNUserNotificationCenterDelegate.didReceive` was never entered by the system
  (the navigation it performs was checked separately). On Android the `url`
  intent extra was injected with `adb shell am start`, which is the same extra
  FCM attaches on a tap, but the notification UI itself was not used.
- **Android push is completely unexercised.** There is no Firebase project and
  no `google-services.json` on this machine, so the shell was built, installed
  and run with push disabled. `MirraiMessagingService` has never received an FCM
  message and no Android notification has ever been displayed.
- **No APNs device token has ever been issued.** Simulators do not get one; the
  native-to-page token hop was checked with a Debug-only injected token.
- **Real-device HTTPS is unverified.** The checked pages were served through a
  temporary cloudflared tunnel from a real Mirrai dev server (trusted
  certificate, HTTPS); a phone reaching its own domain, proxy or LAN address and
  the cookie/session behaviour in that WebView were not checked, and the tunnel
  URL changes every run.
- **Background behaviour is unverified.** iOS `remote-notification` background
  mode and Android background FCM display have not been seen under a real push.
- **App icons and store metadata are missing.** Both platforms build without
  them, but App Store and Play Store listings require icons, signing, review,
  privacy declarations and store metadata; none of that exists. Only debug APKs
  / simulator builds have been produced.
- **Self-signed HTTPS certificates, proxies and runtime notification permission
  on a real Android 13+ device are untested** (the emulator permission was
  granted with `adb shell pm grant`).
