// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, waitFor } from "@testing-library/react";

import { resetNativeShellForTests } from "@/lib/native-shell";

const state = vi.hoisted(() => ({
  calls: [] as Array<{ platform: string; token: string; locale: string }>,
}));

vi.mock("@/lib/trpc", () => ({
  trpc: {
    push: {
      registerNativeDevice: {
        useMutation: () => ({
          mutate: (input: { platform: string; token: string; locale: string }) => {
            state.calls.push(input);
          },
        }),
      },
    },
  },
}));

vi.mock("@/contexts/LocaleContext", () => ({
  useLocale: () => ({ t: (key: string) => key, locale: "zh", localeName: "中文", setLocale: () => {} }),
}));

import NativePushBridge from "./NativePushBridge";

const TOKEN = "a".repeat(120);

beforeEach(() => {
  state.calls = [];
  resetNativeShellForTests();
  delete (window as any).MirraiNative;
  delete (window as any).webkit;
  delete (window as any).mirraiNativeOnToken;
});

describe("the native push bridge", () => {
  it("does nothing in an ordinary browser", () => {
    render(<NativePushBridge />);
    expect(state.calls).toEqual([]);
  });

  it("registers the token an Android shell exposes", async () => {
    (window as any).MirraiNative = {
      platform: () => "android",
      getPushToken: () => TOKEN,
    };
    render(<NativePushBridge />);
    await waitFor(() => expect(state.calls).toHaveLength(1));
    expect(state.calls[0]).toEqual({ platform: "android", token: TOKEN, locale: "zh" });
  });

  it("registers a token the iOS shell delivers through the callback", async () => {
    (window as any).webkit = { messageHandlers: { mirraiNative: { postMessage: () => {} } } };
    render(<NativePushBridge />);
    (window as any).mirraiNativeOnToken(TOKEN, "ios");
    await waitFor(() => expect(state.calls).toHaveLength(1));
    expect(state.calls[0]).toEqual({ platform: "ios", token: TOKEN, locale: "zh" });
  });

  it("ignores a refused token", async () => {
    (window as any).MirraiNative = {
      platform: () => "android",
      getPushToken: () => "nope",
    };
    render(<NativePushBridge />);
    await Promise.resolve();
    expect(state.calls).toEqual([]);
  });
});
