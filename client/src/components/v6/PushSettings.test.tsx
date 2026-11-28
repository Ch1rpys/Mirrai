// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { translate } from "@/i18n";

const requestPermission = vi.fn();

const state = vi.hoisted(() => ({
  calls: [] as Array<{ kind: string; input: unknown }>,
  nativeStatus: { apnsConfigured: false, fcmConfigured: false, apnsEnvironment: "production" },
  nativeDevices: [] as Array<Record<string, unknown>>,
  nativeListError: false,
}));

const nativeDeviceRefetch = vi.fn();

vi.mock("@/lib/trpc", () => ({
  trpc: {
    push: {
      publicKey: {
        useQuery: () => ({ data: undefined, isError: false, isLoading: false, refetch: vi.fn() }),
      },
      list: {
        useQuery: () => ({ data: [], isError: false, isLoading: false, refetch: vi.fn() }),
      },
      subscribe: { useMutation: () => ({ mutateAsync: vi.fn(), isPending: false }) },
      unsubscribe: { useMutation: () => ({ mutateAsync: vi.fn(), isPending: false }) },
      setPreview: { useMutation: () => ({ mutateAsync: vi.fn(), isPending: false }) },
      test: {
        useMutation: (options?: any) => ({
          mutate: (input?: unknown) => {
            state.calls.push({ kind: "test", input });
            options?.onSuccess?.({ ok: true });
          },
          isPending: false,
        }),
      },
      nativeStatus: { useQuery: () => ({ data: state.nativeStatus, isError: false }) },
      listNativeDevices: {
        useQuery: () => ({
          data: state.nativeDevices,
          isError: state.nativeListError,
          refetch: nativeDeviceRefetch,
        }),
      },
      unregisterNativeDevice: {
        useMutation: (options?: any) => ({
          mutate: (input: unknown) => {
            state.calls.push({ kind: "unregister", input });
            options?.onSuccess?.({});
          },
          isPending: false,
        }),
      },
      setNativeDevicePreview: {
        useMutation: (options?: any) => ({
          mutate: (input: unknown) => {
            state.calls.push({ kind: "preview", input });
            options?.onSuccess?.({});
          },
          isPending: false,
        }),
      },
    },
  },
}));

vi.mock("@/contexts/LocaleContext", () => ({
  useLocale: () => ({
    t: (key: any, params?: any) => translate("zh", key, params),
    locale: "zh",
    localeName: "中文",
    setLocale: () => {},
  }),
}));

import PushSettings from "./PushSettings";

const t = (key: any, params?: any) => translate("zh", key, params);

describe("push settings", () => {
  beforeEach(() => {
    requestPermission.mockReset();
    state.calls = [];
    state.nativeStatus = { apnsConfigured: false, fcmConfigured: false, apnsEnvironment: "production" };
    state.nativeDevices = [];
    state.nativeListError = false;
    delete (window as unknown as { PushManager?: unknown }).PushManager;
    Object.defineProperty(window, "Notification", {
      configurable: true,
      value: { permission: "default", requestPermission },
    });
  });

  it("says the browser cannot do it, and does not ask for permission by rendering", () => {
    render(<PushSettings />);
    expect(screen.getByText(t("settings.data.pushUnsupported"))).toBeInTheDocument();
    expect(screen.queryByRole("switch")).toBeNull();
    // With nothing to reach (no browser subscription, no phone), there is
    // no test button either.
    expect(screen.queryByRole("button", { name: t("settings.data.pushTest") })).toBeNull();
    expect(requestPermission).not.toHaveBeenCalled();
  });

  it("says the native push has no credentials and no registered phones", () => {
    render(<PushSettings />);
    expect(screen.getByText(t("settings.data.pushNativeTitle"))).toBeInTheDocument();
    expect(screen.getByText(t("settings.data.pushNativeStatusMissing"))).toBeInTheDocument();
    expect(screen.getByText(t("settings.data.pushNativeNoDevices"))).toBeInTheDocument();
    // The instructions carry the operator side and the HTTPS requirement.
    expect(screen.getByText(t("settings.data.pushNativeShellDoc"))).toBeInTheDocument();
  });

  it("lists the registered phones and removes one", async () => {
    state.nativeStatus = { apnsConfigured: true, fcmConfigured: false, apnsEnvironment: "sandbox" };
    state.nativeDevices = [
      {
        id: 5,
        platform: "ios",
        tokenHint: "abcd…wxyz",
        locale: "zh",
        showPreview: false,
        createdAt: new Date("2026-11-28T00:00:00Z"),
        lastSuccessAt: null,
        failCount: 0,
      },
    ];
    const user = userEvent.setup();
    render(<PushSettings />);
    expect(screen.getByText(t("settings.data.pushNativeStatusApns"))).toBeInTheDocument();
    const list = screen.getByRole("list");
    expect(within(list).getByText(new RegExp(t("settings.data.pushNativeIos")))).toBeInTheDocument();
    expect(within(list).getByText(/abcd…wxyz/)).toBeInTheDocument();

    await user.click(within(list).getByRole("button", { name: t("settings.data.pushNativeRemove") }));
    expect(state.calls).toContainEqual({ kind: "unregister", input: { id: 5 } });
  });

  it("toggles the preview for one phone", async () => {
    state.nativeDevices = [
      {
        id: 9,
        platform: "android",
        tokenHint: "wxyz…abcd",
        locale: "en",
        showPreview: false,
        createdAt: new Date("2026-11-28T00:00:00Z"),
        lastSuccessAt: null,
        failCount: 0,
      },
    ];
    const user = userEvent.setup();
    render(<PushSettings />);
    const list = screen.getByRole("list");
    await user.click(within(list).getByRole("switch"));
    expect(state.calls).toContainEqual({
      kind: "preview",
      input: { id: 9, showPreview: true },
    });
  });

  it("offers the test notification when only a phone can receive it", async () => {
    state.nativeDevices = [
      {
        id: 7,
        platform: "android",
        tokenHint: "abc…xyz",
        locale: "zh",
        showPreview: false,
        createdAt: new Date("2026-11-28T00:00:00Z"),
        lastSuccessAt: null,
        failCount: 0,
      },
    ];
    const user = userEvent.setup();
    render(<PushSettings />);
    // This is a WebView/browser without browser push, so the registered
    // phone is the only recipient; the button has to stay reachable.
    const button = screen.getByRole("button", { name: t("settings.data.pushTest") });
    await user.click(button);
    expect(state.calls).toContainEqual({ kind: "test", input: undefined });
    expect(screen.getByText(t("settings.data.pushSent"))).toBeInTheDocument();
  });

  it("says both services are configured when they are", () => {
    state.nativeStatus = { apnsConfigured: true, fcmConfigured: true, apnsEnvironment: "production" };
    render(<PushSettings />);
    expect(screen.getByText(t("settings.data.pushNativeStatusBoth"))).toBeInTheDocument();
  });
});
