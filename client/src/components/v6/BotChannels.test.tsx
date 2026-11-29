// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { translate } from "@/i18n";

/**
 * The bot channels on the settings page (C9.1).
 *
 * The three earlier bot channels and QQ are listed; WeCom is not
 * implemented and must not appear as if it were available. QQ has a form
 * of its own: the AppID and AppSecret make the access token, the portal
 * Token is a legacy optional value, and environment/intents/command prefix
 * are settings.
 */
const state = vi.hoisted(() => ({
  calls: [] as Array<{ kind: string; input: unknown }>,
  bindCode: "123456" as string | null,
  personas: [{ id: 1, name: "小满", analysisStatus: "ready" }] as any[],
  statusError: false,
  qqDetail: {
    configured: false,
    environment: "production",
    intents: 33554432,
    commandPrefix: "/",
    bindCode: "123456",
  } as Record<string, unknown>,
}));

const refetch = vi.fn();

vi.mock("@/lib/trpc", () => {
  const mutation = (kind: string) => (options?: any) => ({
    mutate: (input: unknown) => {
      state.calls.push({ kind, input });
      options?.onSuccess?.({});
    },
    isPending: false,
  });
  return {
    trpc: {
      channel: {
        getStatus: {
          useQuery: ({ channel }: { channel: string }) => ({
            data: {
              channel,
              connected: false,
              status: channel === "qq"
                ? (state.qqDetail.configured ? "configured" : "unconfigured")
                : "stopped",
              detail: state.bindCode
                ? { bindCode: state.bindCode, ...(channel === "qq" ? state.qqDetail : {}) }
                : { ...(channel === "qq" ? state.qqDetail : {}) },
            },
            isError: state.statusError,
            isPending: false,
            refetch,
          }),
        },
        getChannelDefault: {
          useQuery: () => ({ data: { personaId: null }, isPending: false, refetch }),
        },
        setBotCredentials: { useMutation: mutation("save") },
        clearBotCredentials: { useMutation: mutation("clear") },
        start: { useMutation: mutation("start") },
        stop: { useMutation: mutation("stop") },
        setChannelDefault: { useMutation: mutation("default") },
      },
      persona: {
        list: {
          useQuery: () => ({ data: state.personas, isPending: false }),
        },
      },
    },
  };
});

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

vi.mock("@/contexts/LocaleContext", () => ({
  useLocale: () => ({
    t: (key: any, params?: any) => translate("zh", key, params),
    locale: "zh",
    localeName: "中文",
    setLocale: () => {},
  }),
}));

import BotChannels from "./BotChannels";

function cardFor(label: string): HTMLElement {
  const heading = screen.getByRole("heading", { name: label });
  return heading.closest("section") as HTMLElement;
}

const t = (key: any, params?: any) => translate("zh", key, params);

describe("the bot channels on the settings page (C9.1)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    state.calls = [];
    state.bindCode = "123456";
    state.statusError = false;
    state.personas = [{ id: 1, name: "小满", analysisStatus: "ready" }];
    state.qqDetail = {
      configured: false,
      environment: "production",
      intents: 33554432,
      commandPrefix: "/",
      bindCode: "123456",
    };
  });

  it("lists exactly the implemented channels and nothing unverified", () => {
    const { container } = render(<BotChannels />);
    const headings = Array.from(container.querySelectorAll("h3")).map((node) => node.textContent);
    expect(headings).toEqual(["Telegram", "Discord", "Matrix", "QQ"]);
    expect(screen.queryByText(/企业微信|WeCom|Slack/i)).toBeNull();
  });

  it("shows the one-time bind code each channel is waiting on", () => {
    render(<BotChannels />);
    for (const [label, channel] of [
      ["Telegram", "telegram"],
      ["Discord", "discord"],
      ["Matrix", "matrix"],
      ["QQ", "qq"],
    ] as const) {
      const card = cardFor(label);
      expect(within(card).getByTestId(`bind-code-${channel}`).textContent).toContain("123456");
    }
  });

  it("saves a bot token for the channel it was typed into", async () => {
    const user = userEvent.setup();
    render(<BotChannels />);
    const card = cardFor("Telegram");
    await user.type(
      within(card).getByLabelText(t("channelsBot.tokenLabel")),
      "123456:ABC",
    );
    await user.click(within(card).getByRole("button", { name: t("channelsBot.save") }));
    expect(state.calls).toContainEqual({
      kind: "save",
      input: {
        channel: "telegram",
        credentials: { accessToken: "123456:ABC", botToken: "123456:ABC" },
      },
    });
  });

  it("saves the homeserver with a Matrix access token", async () => {
    const user = userEvent.setup();
    render(<BotChannels />);
    const card = cardFor("Matrix");
    await user.type(
      within(card).getByLabelText(t("channelsBot.accessTokenLabel")),
      "syt_token",
    );
    await user.type(
      within(card).getByLabelText(t("channelsBot.homeserverLabel")),
      "matrix.example.org",
    );
    await user.click(within(card).getByRole("button", { name: t("channelsBot.save") }));
    expect(state.calls).toContainEqual({
      kind: "save",
      input: {
        channel: "matrix",
        credentials: {
          accessToken: "syt_token",
          botToken: "syt_token",
          homeserverUrl: "matrix.example.org",
        },
      },
    });
  });

  it("starts and stops a channel", async () => {
    const user = userEvent.setup();
    render(<BotChannels />);
    const card = cardFor("Discord");
    await user.click(within(card).getByRole("button", { name: t("channelsBot.start") }));
    await user.click(within(card).getByRole("button", { name: t("channelsBot.stop") }));
    expect(state.calls).toEqual([
      { kind: "start", input: { channel: "discord" } },
      { kind: "stop", input: { channel: "discord" } },
    ]);
  });

  it("says the status could not be read instead of saying the channel is stopped", () => {
    state.statusError = true;
    render(<BotChannels />);
    const card = cardFor("Telegram");
    expect(within(card).getByText(t("channelsBot.loadFailed"))).toBeTruthy();
    expect(within(card).queryByText(t("channelsBot.stopped"))).toBeNull();
  });

  it("saves the QQ AppID, AppSecret and legacy Token together", async () => {
    const user = userEvent.setup();
    render(<BotChannels />);
    const card = cardFor("QQ");
    await user.type(within(card).getByLabelText(t("channelsBot.qqAppIdLabel")), "102000000");
    await user.type(within(card).getByLabelText(t("channelsBot.qqAppSecretLabel")), "secret");
    await user.type(within(card).getByLabelText(t("channelsBot.qqTokenLabel")), "legacy-token");
    await user.click(within(card).getByRole("button", { name: t("channelsBot.save") }));

    expect(state.calls).toContainEqual({
      kind: "save",
      input: {
        channel: "qq",
        credentials: {
          appId: "102000000",
          appSecret: "secret",
          token: "legacy-token",
          environment: "production",
          intents: "33554432",
          commandPrefix: "/",
        },
      },
    });
  });

  it("sends only the QQ field that was changed, and keeps the stored settings", async () => {
    state.qqDetail = {
      configured: true,
      environment: "sandbox",
      intents: 513,
      commandPrefix: "!",
      bindCode: "123456",
    };
    const user = userEvent.setup();
    render(<BotChannels />);
    const card = cardFor("QQ");
    await user.type(within(card).getByLabelText(t("channelsBot.qqAppSecretLabel")), "rotated-secret");
    await user.click(within(card).getByRole("button", { name: t("channelsBot.save") }));

    expect(state.calls).toContainEqual({
      kind: "save",
      input: {
        channel: "qq",
        credentials: {
          appSecret: "rotated-secret",
          environment: "sandbox",
          intents: "513",
          commandPrefix: "!",
        },
      },
    });
  });

  it("never shows the QQ secrets back and clears the fields after saving", async () => {
    const user = userEvent.setup();
    render(<BotChannels />);
    const card = cardFor("QQ");
    const appSecret = within(card).getByLabelText(t("channelsBot.qqAppSecretLabel")) as HTMLInputElement;
    const token = within(card).getByLabelText(t("channelsBot.qqTokenLabel")) as HTMLInputElement;
    expect(appSecret.type).toBe("password");
    expect(token.type).toBe("password");

    await user.type(within(card).getByLabelText(t("channelsBot.qqAppIdLabel")), "102000000");
    await user.type(appSecret, "secret");
    await user.type(token, "legacy");
    await user.click(within(card).getByRole("button", { name: t("channelsBot.save") }));

    expect(appSecret.value).toBe("");
    expect(token.value).toBe("");
    // The masked AppID from the status is the only identifier rendered.
    expect(within(card).queryByText("102000000")).toBeNull();
  });

  it("clears the QQ credentials", async () => {
    state.qqDetail = {
      configured: true,
      environment: "production",
      intents: 33554432,
      commandPrefix: "/",
      bindCode: "123456",
    };
    const user = userEvent.setup();
    render(<BotChannels />);
    const card = cardFor("QQ");
    await user.click(within(card).getByRole("button", { name: t("channelsBot.clear") }));
    expect(state.calls).toContainEqual({ kind: "clear", input: { channel: "qq" } });
  });

  it("keeps QQ's start button disabled until the channel is configured", () => {
    const { rerender } = render(<BotChannels />);
    const card = cardFor("QQ");
    expect(
      (within(card).getByRole("button", { name: t("channelsBot.start") }) as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(within(card).getByText(t("channelsBot.notConfigured"))).toBeTruthy();

    state.qqDetail = {
      configured: true,
      environment: "production",
      intents: 33554432,
      commandPrefix: "/",
    };
    rerender(<BotChannels />);
    const configuredCard = cardFor("QQ");
    expect(
      (within(configuredCard).getByRole("button", { name: t("channelsBot.start") }) as HTMLButtonElement).disabled,
    ).toBe(false);
  });

  it("shows the QQ bind command with the configured prefix", () => {
    state.qqDetail = {
      configured: true,
      environment: "production",
      intents: 33554432,
      commandPrefix: "!",
      bindCode: "654321",
    };
    render(<BotChannels />);
    const card = cardFor("QQ");
    expect(within(card).getByTestId("bind-code-qq").textContent).toContain("!bind 654321");
  });
});

describe("the QQ connection error (C9.1)", () => {
  beforeEach(() => {
    state.qqDetail = {
      configured: false,
      environment: "production",
      intents: 33554432,
      commandPrefix: "/",
      bindCode: "123456",
    };
  });

  it("shows the error the server kept on the channel row", () => {
    state.qqDetail = {
      configured: true,
      environment: "production",
      intents: 33554432,
      commandPrefix: "/",
      error: "QQ refused the AppID/AppSecret: invalid appid or secret",
    };
    render(<BotChannels />);
    const card = cardFor("QQ");
    expect(within(card).getByTestId("qq-connection-error").textContent).toContain(
      "invalid appid or secret",
    );
  });

  it("shows no error line when the channel has none", () => {
    render(<BotChannels />);
    const card = cardFor("QQ");
    expect(within(card).queryByTestId("qq-connection-error")).toBeNull();
  });
});
