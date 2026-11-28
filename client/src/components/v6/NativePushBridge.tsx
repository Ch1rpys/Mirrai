import { useEffect, useRef } from "react";
import { trpc } from "@/lib/trpc";
import { useLocale } from "@/contexts/LocaleContext";
import { detectNativeShell, isValidNativePushToken, onNativePushToken } from "@/lib/native-shell";

/**
 * Registers this phone with the server (C8.8).
 *
 * It renders nothing and does nothing in a browser: only a native shell
 * exposes `window.MirraiNative` or the iOS message handler. The token is
 * sent once per mount and language — the server dedupes by token, so a
 * duplicate registration is harmless, but there is no reason to spam it.
 */
export default function NativePushBridge() {
  const { locale } = useLocale();
  const register = trpc.push.registerNativeDevice.useMutation();
  const registered = useRef<string | null>(null);

  useEffect(() => {
    if (!detectNativeShell()) return;
    const submit = (token: string, platform: "ios" | "android") => {
      if (!isValidNativePushToken(token)) return;
      const key = `${platform}:${token}:${locale}`;
      if (registered.current === key) return;
      registered.current = key;
      register.mutate({ platform, token, locale });
    };
    const bridge = detectNativeShell();
    const unsubscribe = onNativePushToken((token, platform) => submit(token, platform));
    if (bridge) void bridge.requestToken().then((token) => {
      if (token) submit(token, bridge.platform);
    });
    return unsubscribe;
    // `register.mutate` is stable enough for this one-shot registration.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [locale]);

  return null;
}
