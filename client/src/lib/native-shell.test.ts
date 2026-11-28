import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  detectNativeShell,
  isValidNativePushToken,
  onNativePushToken,
  resetNativeShellForTests,
} from "./native-shell";

/**
 * The native shell bridge (C8.8).
 *
 * The bridge is what keeps the web app honest: in a browser it reports
 * nothing, and only when a shell exposed its Android interface or the iOS
 * message handler does a token flow exist. The token shape is the same
 * rule the server applies.
 */

const ANDROID_TOKEN = "a".repeat(120);
const IOS_TOKEN = "b".repeat(64);

function androidWindow() {
  return {
    MirraiNative: {
      platform: () => "android",
      getPushToken: () => ANDROID_TOKEN,
    },
  };
}

function iosWindow() {
  const postMessage = vi.fn();
  return {
    webkit: { messageHandlers: { mirraiNative: { postMessage } } },
    postMessage,
  };
}

beforeEach(() => {
  resetNativeShellForTests();
});

describe("detecting a shell", () => {
  it("reports nothing in a plain browser", () => {
    expect(detectNativeShell({})).toBeNull();
    expect(detectNativeShell(null)).toBeNull();
    expect(detectNativeShell({ MirraiNative: {} })).toBeNull();
  });

  it("detects Android and asks its interface for the token", async () => {
    const bridge = detectNativeShell(androidWindow());
    expect(bridge?.platform).toBe("android");
    await expect(bridge!.requestToken()).resolves.toBe(ANDROID_TOKEN);
  });

  it("detects iOS and posts the registration request", async () => {
    const win = iosWindow();
    const bridge = detectNativeShell(win);
    expect(bridge?.platform).toBe("ios");
    await expect(bridge!.requestToken()).resolves.toBe("");
    expect(win.postMessage).toHaveBeenCalledWith({ type: "registerPush" });
  });

  it("survives an Android interface that throws", async () => {
    const bridge = detectNativeShell({
      MirraiNative: {
        getPushToken: () => {
          throw new Error("no token yet");
        },
      },
    });
    await expect(bridge!.requestToken()).resolves.toBe("");
  });
});

describe("the token callback", () => {
  it("passes a valid token to every listener", () => {
    const win: any = androidWindow();
    const first = vi.fn();
    const second = vi.fn();
    onNativePushToken(first, win);
    onNativePushToken(second, win);
    win.mirraiNativeOnToken(IOS_TOKEN, "ios");
    expect(first).toHaveBeenCalledWith(IOS_TOKEN, "ios");
    expect(second).toHaveBeenCalledWith(IOS_TOKEN, "ios");
  });

  it("delivers an already-received token to a later listener, once", () => {
    const win: any = androidWindow();
    onNativePushToken(() => undefined, win); // installs the callback
    win.mirraiNativeOnToken(IOS_TOKEN, "ios");
    const late = vi.fn();
    onNativePushToken(late, win);
    expect(late).toHaveBeenCalledTimes(1);
    expect(late).toHaveBeenCalledWith(IOS_TOKEN, "ios");
  });

  it("refuses a token that is not the server's shape", () => {
    const win: any = androidWindow();
    const listener = vi.fn();
    onNativePushToken(listener, win);
    win.mirraiNativeOnToken("short", "android");
    win.mirraiNativeOnToken("has spaces and is long enough to pass length", "android");
    expect(listener).not.toHaveBeenCalled();
  });

  it("stops calling a listener that unsubscribed", () => {
    const win: any = androidWindow();
    const listener = vi.fn();
    const unsubscribe = onNativePushToken(listener, win);
    unsubscribe();
    win.mirraiNativeOnToken(IOS_TOKEN, "ios");
    expect(listener).not.toHaveBeenCalled();
  });

  it("keeps a shell's own callback working", () => {
    const win: any = iosWindow();
    const shellCallback = vi.fn();
    win.mirraiNativeOnToken = shellCallback;
    const listener = vi.fn();
    onNativePushToken(listener, win);
    win.mirraiNativeOnToken(IOS_TOKEN, "ios");
    expect(shellCallback).toHaveBeenCalledWith(IOS_TOKEN, "ios");
    expect(listener).toHaveBeenCalledWith(IOS_TOKEN, "ios");
  });
});

describe("the token shape", () => {
  it("accepts APNs and FCM tokens and refuses whitespace or short strings", () => {
    expect(isValidNativePushToken("a".repeat(64))).toBe(true);
    expect(isValidNativePushToken("A1b2_c3-d4:e5.f6".padEnd(32, "x"))).toBe(true);
    expect(isValidNativePushToken("short")).toBe(false);
    expect(isValidNativePushToken("a".repeat(17) + " " + "b".repeat(20))).toBe(false);
    expect(isValidNativePushToken(42)).toBe(false);
  });
});
