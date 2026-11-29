import { describe, expect, it } from "vitest";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

/**
 * The phone shells (C8.8).
 *
 * Both shells have been built and launched on a Simulator/emulator (see
 * docs/native-shells.md), but neither has been signed for or run on a real
 * phone, and no real APNs/FCM push has been delivered. What is guarded here is
 * the part that can be wrong in a review: the files exist, the two platforms
 * really carry a WebView and the push plumbing, the bridge names match the web
 * side, the app only loads HTTPS, no secret or tracking SDK is committed, and
 * the documentation says honestly what has not been verified.
 */

const ROOT = path.resolve(__dirname, "..");
const MOBILE = path.join(ROOT, "mobile");

function read(relative: string): string {
  return readFileSync(path.join(ROOT, relative), "utf8");
}

/**
 * Generated output is not source.
 *
 * A real Android build writes .class/.dex files under mobile/android/app/build,
 * a real Xcode build writes DerivedData and a generated .xcodeproj; scanning
 * those for vendor names or "committed secrets" only produces false positives
 * (a dex file containing the string "sEntry" was the first one). Only the
 * checked-in sources are meant to be inspected here.
 */
const GENERATED_DIRECTORIES = new Set(["build", ".gradle", "DerivedData", "xcuserdata", ".idea"]);

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    if (GENERATED_DIRECTORIES.has(entry) || entry.endsWith(".xcodeproj")) continue;
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) walk(full, out);
    else out.push(full);
  }
  return out;
}

const ANDROID = "mobile/android";
const IOS = "mobile/ios";

const REQUIRED = [
  "mobile/README.md",
  `${IOS}/project.yml`,
  `${IOS}/MirraiShell/Info.plist`,
  `${IOS}/MirraiShell/MirraiShell.entitlements`,
  `${IOS}/MirraiShell/AppDelegate.swift`,
  `${IOS}/MirraiShell/WebViewController.swift`,
  `${ANDROID}/settings.gradle.kts`,
  `${ANDROID}/build.gradle.kts`,
  `${ANDROID}/app/build.gradle.kts`,
  `${ANDROID}/app/src/main/AndroidManifest.xml`,
  `${ANDROID}/app/src/main/java/com/example/mirraishell/MainActivity.kt`,
  `${ANDROID}/app/src/main/java/com/example/mirraishell/MirraiNativeBridge.kt`,
  `${ANDROID}/app/src/main/java/com/example/mirraishell/MirraiMessagingService.kt`,
  `${ANDROID}/app/src/main/res/values/strings.xml`,
];

describe("the phone shell sources (C8.8)", () => {
  it("ships the iOS and Android thin clients and their README", () => {
    const missing = REQUIRED.filter((relative) => !existsSync(path.join(ROOT, relative)));
    expect(missing).toEqual([]);
  });

  it("uses a WebView and the system push plumbing on both platforms", () => {
    const ios = read(`${IOS}/MirraiShell/WebViewController.swift`)
      + read(`${IOS}/MirraiShell/AppDelegate.swift`)
      + read(`${IOS}/MirraiShell/Info.plist`);
    expect(ios).toContain("WKWebView");
    expect(ios).toContain("registerForRemoteNotifications");
    expect(ios).toContain("MirraiServerURL");
    expect(ios).toContain("mirraiNativeOnToken");

    const android = read(`${ANDROID}/app/src/main/java/com/example/mirraishell/MainActivity.kt`)
      + read(`${ANDROID}/app/src/main/java/com/example/mirraishell/MirraiNativeBridge.kt`)
      + read(`${ANDROID}/app/src/main/java/com/example/mirraishell/MirraiMessagingService.kt`);
    expect(android).toContain("WebView");
    expect(android).toContain("@JavascriptInterface");
    expect(android).toContain("FirebaseMessagingService");
    expect(android).toContain("mirraiNativeOnToken");
    expect(android).toContain("getPushToken");
    // Both shells must speak the same bridge the web client expects.
    const bridge = read("client/src/lib/native-shell.ts");
    expect(bridge).toContain("mirraiNativeOnToken");
    expect(bridge).toContain("getPushToken");
  });

  it("requires HTTPS on both platforms", () => {
    const iosPlist = read(`${IOS}/MirraiShell/Info.plist`);
    // The URL placeholder is https, and no ATS exception weakens it.
    expect(iosPlist).toMatch(/MirraiServerURL[\s\S]*?https:\/\//);
    expect(iosPlist).not.toContain("NSAllowsArbitraryLoads");

    const manifest = read(`${ANDROID}/app/src/main/AndroidManifest.xml`);
    expect(manifest).toContain('android:usesCleartextTraffic="false"');
    expect(manifest).toContain("android.permission.INTERNET");
    expect(manifest).toContain("android.permission.POST_NOTIFICATIONS");
    expect(manifest).toContain("FirebaseMessagingService");
    const strings = read(`${ANDROID}/app/src/main/res/values/strings.xml`);
    expect(strings).toMatch(/server_url[^>]*>https:\/\//);
  });

  it("depends on Firebase Messaging on Android and nothing third-party on iOS", () => {
    const build = read(`${ANDROID}/app/build.gradle.kts`);
    expect(build).toContain("firebase-messaging");
    expect(build).toContain("google-services");
    // The service account JSON is a local file and must not be committed.
    expect(existsSync(path.join(ROOT, `${ANDROID}/app/google-services.json`))).toBe(false);
    const ios = read(`${IOS}/project.yml`)
      + read(`${IOS}/MirraiShell/WebViewController.swift`)
      + read(`${IOS}/MirraiShell/AppDelegate.swift`);
    expect(ios.toLowerCase()).not.toMatch(/podfile|alamofire|firebase/);
  });

  it("carries no analytics or tracking vendor and no committed credential", () => {
    const offenders: string[] = [];
    const banned = /sentry|umeng|google-analytics|firebase-analytics|adjust\.com|amplitude|facebook|appsflyer/i;
    for (const file of walk(path.join(ROOT, "mobile"))) {
      if (/\.(png|jpg|jpeg|gif|webp|keystore|jks)$/i.test(file)) continue;
      const source = readFileSync(file, "utf8");
      if (banned.test(source)) offenders.push(path.relative(ROOT, file));
      // A committed .p8 key or service-account JSON would be a credential.
      expect(source).not.toMatch(/-----BEGIN (RSA )?PRIVATE KEY-----/);
      expect(source).not.toMatch(/"type":\s*"service_account"/);
    }
    expect(offenders).toEqual([]);
    // No signing material is checked in either.
    const committed = walk(path.join(ROOT, "mobile")).map((file) => path.relative(ROOT, file));
    expect(committed.filter((file) => /\.(p8|p12|jks|keystore)$/i.test(file))).toEqual([]);
  });

  it("documents the privacy boundary, the setup and what is not verified", () => {
    const readme = read("mobile/README.md");
    expect(readme).toMatch(/HTTPS/i);
    expect(readme).toMatch(/APNs/);
    expect(readme).toMatch(/FCM/);
    expect(readme).toMatch(/NOT VERIFIED|not been (built|verified)/i);
    const docs = read("docs/native-shells.md");
    expect(docs).toMatch(/默认通知不带名字、不带正文/);
    expect(docs).toMatch(/没有验证|没有验过|未验证/);
    // The operator-facing setup lives in the same document.
    expect(docs).toContain("APNS_KEY_ID");
    expect(docs).toContain("FCM_PROJECT_ID");
  });
});
