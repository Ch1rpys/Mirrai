/**
 * The bridge to a native phone shell (C8.8).
 *
 * The shell is a thin WebView around the same web app (see `mobile/`).
 * It exposes its push token in one of two ways:
 *
 *   - Android injects `window.MirraiNative` with `getPushToken()` and
 *     `platform()`;
 *   - iOS answers `window.webkit.messageHandlers.mirraiNative` and then
 *     calls `window.mirraiNativeOnToken(token, "ios")` in the page.
 *
 * Both end in the same place: `window.mirraiNativeOnToken`. This module
 * normalises the two into one small interface, and does nothing at all
 * in an ordinary browser — the detection is what keeps the web app from
 * pretending it can receive system notifications.
 */

export type NativePlatform = "ios" | "android";

export interface NativeShellBridge {
  platform: NativePlatform;
  /**
   * Asks the shell for a token that is already available.
   *
   * Android answers synchronously; iOS posts a message and the token
   * arrives later through the global callback, so it resolves to an
   * empty string. Registration therefore always also listens for the
   * callback instead of relying on this result.
   */
  requestToken(): Promise<string>;
}

interface AndroidNativeInterface {
  getPushToken?: () => unknown;
  platform?: () => unknown;
}

interface NativeGlobal {
  MirraiNative?: AndroidNativeInterface;
  mirraiNativeOnToken?: (token: string, platform: string) => void;
  webkit?: {
    messageHandlers?: {
      mirraiNative?: { postMessage?: (message: unknown) => void };
    };
  };
}

/** The token shape the server accepts; refused before it is sent. */
export function isValidNativePushToken(token: unknown): token is string {
  return typeof token === "string"
    && token.length >= 16
    && token.length <= 4096
    && /^[A-Za-z0-9_:.\-]+$/.test(token);
}

/** The shell this page is running inside, or null in a browser. */
export function detectNativeShell(win: unknown = typeof window === "undefined" ? null : window): NativeShellBridge | null {
  if (!win || typeof win !== "object") return null;
  const global = win as NativeGlobal;
  const android = global.MirraiNative;
  if (android && typeof android.getPushToken === "function") {
    return {
      platform: "android",
      async requestToken(): Promise<string> {
        try {
          const token = android.getPushToken?.();
          return typeof token === "string" ? token : "";
        } catch {
          return "";
        }
      },
    };
  }
  const iosHandler = global.webkit?.messageHandlers?.mirraiNative;
  if (iosHandler && typeof iosHandler.postMessage === "function") {
    return {
      platform: "ios",
      async requestToken(): Promise<string> {
        try {
          iosHandler.postMessage?.({ type: "registerPush" });
        } catch {
          // The token will arrive (or not) through the callback.
        }
        return "";
      },
    };
  }
  return null;
}

const listeners = new Set<(token: string, platform: NativePlatform) => void>();
let lastToken: { token: string; platform: NativePlatform } | null = null;
let installedOn: unknown = null;

function platformOf(value: unknown): NativePlatform {
  return value === "android" ? "android" : "ios";
}

function ensureGlobalCallback(win: unknown): void {
  if (!win || typeof win !== "object") return;
  if (installedOn === win) return;
  installedOn = win;
  const global = win as NativeGlobal;
  const previous = global.mirraiNativeOnToken;
  global.mirraiNativeOnToken = (token: string, platform: string) => {
    if (previous) {
      try {
        previous(token, platform);
      } catch {
        // A shell that wired its own callback must not break registration.
      }
    }
    if (!isValidNativePushToken(token)) return;
    lastToken = { token, platform: platformOf(platform) };
    for (const listener of listeners) {
      try {
        listener(lastToken.token, lastToken.platform);
      } catch {
        // One listener must not stop the others.
      }
    }
  };
}

/**
 * Registers a token handler.
 *
 * The callback is also called once immediately if the shell already
 * delivered a token before React mounted. Returns the unsubscribe.
 */
export function onNativePushToken(
  handler: (token: string, platform: NativePlatform) => void,
  win: unknown = typeof window === "undefined" ? null : window,
): () => void {
  ensureGlobalCallback(win);
  listeners.add(handler);
  if (lastToken) handler(lastToken.token, lastToken.platform);
  return () => {
    listeners.delete(handler);
  };
}

/** Tests only: forget cached token state between cases. */
export function resetNativeShellForTests(): void {
  listeners.clear();
  lastToken = null;
  installedOn = null;
}
