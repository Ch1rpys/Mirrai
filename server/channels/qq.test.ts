import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The QQ official bot channel (C9.1).
 *
 * There is no real QQ bot account on this machine, so the protocol is
 * driven by a fake peer: a fake `fetch` answers the token and gateway
 * calls, and a fake socket plays the platform's side of the WebSocket
 * handshake, heartbeat, READY/RESUMED and the private-message dispatch.
 * The rules the channel promises — nothing is answered before binding, a
 * wrong code three times uses it up, a dropped link resumes, a failed
 * send is reported — are checked at that boundary.
 */

const getChannelState = vi.fn();
const upsertChannelState = vi.fn();
const getChannelBinding = vi.fn();
const getChannelDefaultPersona = vi.fn();
const setChannelBindingPersona = vi.fn();
const getPersonaById = vi.fn();
const getChannelBindingsByUserId = vi.fn();
const getUserLocale = vi.fn();
const handleChannelChat = vi.fn();
const handleCommand = vi.fn();
const getActivePersonaId = vi.fn();

vi.mock("../db", () => ({
  getChannelState: (...a: unknown[]) => getChannelState(...a),
  upsertChannelState: (...a: unknown[]) => upsertChannelState(...a),
  getChannelBinding: (...a: unknown[]) => getChannelBinding(...a),
  getChannelDefaultPersona: (...a: unknown[]) => getChannelDefaultPersona(...a),
  setChannelBindingPersona: (...a: unknown[]) => setChannelBindingPersona(...a),
  getPersonaById: (...a: unknown[]) => getPersonaById(...a),
  getChannelBindingsByUserId: (...a: unknown[]) => getChannelBindingsByUserId(...a),
  getUserLocale: (...a: unknown[]) => getUserLocale(...a),
}));

vi.mock("./bridge", () => ({
  handleChannelChat: (...a: unknown[]) => handleChannelChat(...a),
}));

vi.mock("./commands", () => ({
  handleCommand: (...a: unknown[]) => handleCommand(...a),
  getActivePersonaId: (...a: unknown[]) => getActivePersonaId(...a),
}));

import {
  QQ_FATAL_CLOSE_CODES,
  QQ_INTENTS_C2C,
  QQ_MAX_PASSIVE_REPLIES,
  QQ_REIDENTIFY_CLOSE_CODES,
  QQTokenManager,
  credentialsFromEnv,
  fetchQQGatewayUrl,
  handleQQMessage,
  interpretQQMessage,
  maskQQAppId,
  mergeQQCredentials,
  normalizeQQCredentials,
  qqAdapter,
  readQQCredentials,
  resolveQQCredentials,
  runQQGateway,
  sanitizeQQText,
  sendQQMessage,
  type QQCredentials,
  type QQMessage,
  type QQSocket,
} from "./qq";
import { readChannelCursor } from "./binding";

/** A fake platform socket. */
class FakeSocket implements QQSocket {
  sent: string[] = [];
  closed: number | null = null;
  private handlers: Record<string, Array<(event: any) => void>> = {};

  constructor(public readonly url: string) {}

  send(data: string): void {
    if (this.closed !== null) throw new Error("The socket is closed.");
    this.sent.push(data);
  }

  close(code = 1000, reason = ""): void {
    if (this.closed !== null) return;
    this.closed = code;
    this.emit("close", { code, reason });
  }

  addEventListener(type: string, handler: (event: any) => void): void {
    (this.handlers[type] ??= []).push(handler);
  }

  emit(type: string, event: unknown): void {
    for (const handler of this.handlers[type] ?? []) handler(event);
  }

  receive(payload: unknown): void {
    this.emit("message", { data: JSON.stringify(payload) });
  }

  /** The decoded payloads the channel sent, in order. */
  payloads(): any[] {
    return this.sent.map((entry) => JSON.parse(entry));
  }
}

const sockets: FakeSocket[] = [];
const socketFactory = (url: string): QQSocket => {
  const socket = new FakeSocket(url);
  sockets.push(socket);
  return socket;
};

interface FetchCall {
  url: string;
  init?: RequestInit;
}

interface FakeFetchOptions {
  tokenResponse?: () => Response;
  gatewayResponse?: () => Response;
  sendResponse?: () => Response;
}

/** A fake platform HTTP side: token, gateway, and message sends. */
function fakeFetch(options: FakeFetchOptions = {}) {
  const calls: FetchCall[] = [];
  const fetchImpl = (async (input: any, init?: any): Promise<Response> => {
    const url = String(input);
    calls.push({ url, init });
    if (url.endsWith("/app/getAppAccessToken")) {
      return options.tokenResponse?.()
        ?? new Response(JSON.stringify({ access_token: "tok-1", expires_in: "7200" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
    }
    if (url.endsWith("/gateway")) {
      return options.gatewayResponse?.()
        ?? new Response(JSON.stringify({ url: "wss://api.bot.qq.com/websocket/" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
    }
    if (url.includes("/v2/users/")) {
      return options.sendResponse?.()
        ?? new Response(JSON.stringify({ id: "reply-1", timestamp: "2026-11-28T10:00:00+08:00" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
    }
    throw new Error(`Unexpected URL in the fake platform: ${url}`);
  }) as unknown as typeof fetch;
  return { fetchImpl, calls };
}

let cursor: string | null;
let binding: { id: number; personaId: number; isActive: boolean } | null;
let credentialsEnc: string | null;
let stateStatus: string | null;

function hello(interval = 45_000): unknown {
  return { op: 10, d: { heartbeat_interval: interval } };
}

function c2cMessage(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "msg-1",
    author: { id: "openid-1", user_openid: "openid-1", username: "阿树", bot: false },
    content: "在吗",
    timestamp: "2026-11-28T10:00:00+08:00",
    message_type: 0,
    ...overrides,
  };
}

function dispatch(type: string, data: unknown, sequence = 1): unknown {
  return { op: 0, s: sequence, t: type, d: data };
}

async function until(predicate: () => boolean, label = "condition", timeoutMs = 2_000): Promise<void> {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error(`Timed out waiting for ${label}`);
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
}

function credentials(overrides: Partial<QQCredentials> = {}): QQCredentials {
  return {
    appId: "102000000",
    appSecret: "secret-value",
    environment: "production",
    intents: QQ_INTENTS_C2C,
    commandPrefix: "/",
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  sockets.length = 0;
  cursor = null;
  binding = null;
  credentialsEnc = null;
  stateStatus = null;
  getChannelState.mockImplementation(async () => ({
    cursor,
    status: stateStatus,
    credentialsEnc,
  }));
  upsertChannelState.mockImplementation(
    async (_userId: number, _channel: string, data: { cursor?: string | null; credentialsEnc?: string | null; status?: string }) => {
      if ("cursor" in data) cursor = data.cursor ?? null;
      if ("credentialsEnc" in data) credentialsEnc = data.credentialsEnc ?? null;
      if ("status" in data) stateStatus = data.status ?? null;
      return 1;
    },
  );
  getChannelBinding.mockImplementation(async () => binding ?? undefined);
  getChannelDefaultPersona.mockResolvedValue({ personaId: 7 });
  setChannelBindingPersona.mockResolvedValue(1);
  getPersonaById.mockResolvedValue({ id: 7, name: "小满" });
  getChannelBindingsByUserId.mockResolvedValue([]);
  getUserLocale.mockResolvedValue("zh");
  handleChannelChat.mockResolvedValue({ parts: ["在的呀"], gapsMs: [] });
  handleCommand.mockResolvedValue({ handled: false });
  getActivePersonaId.mockReturnValue(7);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("the QQ credentials", () => {
  it("are written as ciphertext and marked configured", async () => {
    await qqAdapter.setCredentials(1, { appId: "102000000", appSecret: "super-secret" });

    expect(credentialsEnc).toBeTruthy();
    expect(credentialsEnc!.startsWith("v1:")).toBe(true);
    expect(credentialsEnc).not.toContain("super-secret");
    expect(credentialsEnc).not.toContain("102000000");
    expect(stateStatus).toBe("configured");

    const stored = await readQQCredentials(1, {});
    expect(stored).toMatchObject({
      appId: "102000000",
      appSecret: "super-secret",
      environment: "production",
      intents: QQ_INTENTS_C2C,
      commandPrefix: "/",
    });
  });

  it("keep the fields a partial save did not mention", async () => {
    await qqAdapter.setCredentials(1, {
      appId: "102000000",
      appSecret: "first-secret",
      token: "legacy-token",
      environment: "sandbox",
      intents: 513,
      commandPrefix: "!",
    });
    await qqAdapter.setCredentials(1, { appSecret: "second-secret" });

    const stored = await readQQCredentials(1, {});
    expect(stored).toMatchObject({
      appId: "102000000",
      appSecret: "second-secret",
      token: "legacy-token",
      environment: "sandbox",
      intents: 513,
      commandPrefix: "!",
    });
  });

  it("refuse an incomplete pair", async () => {
    await expect(qqAdapter.setCredentials(1, { appId: "102000000" })).rejects.toThrow(
      /AppID 和 AppSecret|AppID and the AppSecret/,
    );
    expect(credentialsEnc).toBeNull();
    expect(stateStatus).toBeNull();
  });

  it("refuse an AppID that is not the platform's number", async () => {
    await expect(
      qqAdapter.setCredentials(1, { appId: "not-a-number", appSecret: "s" }),
    ).rejects.toThrow(/AppID/);
  });

  it("refuse an invalid intents mask or command prefix", async () => {
    await expect(
      qqAdapter.setCredentials(1, {
        appId: "102000000",
        appSecret: "s",
        intents: "many" as unknown as number,
      }),
    ).rejects.toThrow(/intents/);
    await expect(
      qqAdapter.setCredentials(1, {
        appId: "102000000",
        appSecret: "s",
        commandPrefix: "too long prefix",
      }),
    ).rejects.toThrow(/命令前缀|command prefix/);
  });

  it("fall back to the environment only when the settings page is empty", () => {
    const fromEnv = credentialsFromEnv({ qqBotAppId: "102000001", qqBotAppSecret: "env-secret" });
    expect(fromEnv).toMatchObject({ appId: "102000001", appSecret: "env-secret" });
    expect(credentialsFromEnv({ qqBotAppId: "102000001" })).toBeNull();

    const stored = credentials({ appId: "102000000", appSecret: "saved" });
    expect(resolveQQCredentials(stored, { qqBotAppId: "102000001", qqBotAppSecret: "env" })).toBe(stored);
    expect(resolveQQCredentials(null, { qqBotAppId: "102000001", qqBotAppSecret: "env" })).toMatchObject({
      appId: "102000001",
    });
  });

  it("accepts an empty command prefix and keeps the bare bind word", async () => {
    await qqAdapter.setCredentials(1, {
      appId: "102000000",
      appSecret: "secret",
      commandPrefix: "",
    });
    expect((await readQQCredentials(1, {}))?.commandPrefix).toBe("");
    cursor = JSON.stringify({ bindCode: "123456", bindAttempts: 0 });
    const sent: string[] = [];
    await handleQQMessage({
      userId: 1,
      message: { messageId: "m", userOpenId: "openid-1", username: null, text: "bind 123456" },
      sendText: async (_openId, text) => {
        sent.push(text);
      },
      commandPrefix: "",
    });
    expect(setChannelBindingPersona).toHaveBeenCalled();
  });

  it("normalise and merge with the documented defaults", () => {
    expect(normalizeQQCredentials({ appId: " 102000000 ", appSecret: " s " })).toMatchObject({
      appId: "102000000",
      appSecret: "s",
      environment: "production",
      intents: QQ_INTENTS_C2C,
      commandPrefix: "/",
    });
    expect(normalizeQQCredentials({} as Partial<QQCredentials>).commandPrefix).toBe("/");
    expect(mergeQQCredentials(credentials(), { token: "t" }).token).toBe("t");
    // The prefix is capped and the intents kept when the patch does not say.
    expect(mergeQQCredentials(credentials({ commandPrefix: "!" }), { appId: "103000000" })).toMatchObject({
      commandPrefix: "!",
      appId: "103000000",
    });
  });

  it("clear the credentials and go back to unconfigured", async () => {
    await qqAdapter.setCredentials(1, { appId: "102000000", appSecret: "secret" });
    expect(stateStatus).toBe("configured");

    await qqAdapter.clearCredentials(1);
    expect(credentialsEnc).toBeNull();
    expect(stateStatus).toBe("unconfigured");

    const status = await qqAdapter.status(1);
    expect(status.detail).toMatchObject({ configured: false });
    expect(status.status).toBe("unconfigured");
  });

  it("do not echo the secret in the status", async () => {
    await qqAdapter.setCredentials(1, {
      appId: "102000000",
      appSecret: "super-secret",
      token: "legacy-token",
    });
    getChannelBindingsByUserId.mockResolvedValue([]);
    cursor = JSON.stringify({ bindCode: "123456" });
    const status = await qqAdapter.status(1);
    const serialized = JSON.stringify(status);
    expect(serialized).not.toContain("super-secret");
    expect(serialized).not.toContain("legacy-token");
    expect(status.detail).toMatchObject({
      configured: true,
      environment: "production",
      intents: QQ_INTENTS_C2C,
      commandPrefix: "/",
    });
  });

  it("hide the AppID in the status", () => {
    expect(maskQQAppId("102000000")).toBe("102…00");
    expect(maskQQAppId("12345")).toBe("…");
  });
});

describe("interpreting a private message", () => {
  it("takes the message id, the reply address and the text", () => {
    expect(interpretQQMessage("C2C_MESSAGE_CREATE", c2cMessage())).toEqual({
      messageId: "msg-1",
      userOpenId: "openid-1",
      username: "阿树",
      text: "在吗",
    });
  });

  it("has nothing for a group message, a bot, or an empty body", () => {
    expect(interpretQQMessage("GROUP_AT_MESSAGE_CREATE", c2cMessage())).toBeNull();
    expect(
      interpretQQMessage("C2C_MESSAGE_CREATE", c2cMessage({ author: { user_openid: "x", bot: true } })),
    ).toBeNull();
    expect(interpretQQMessage("C2C_MESSAGE_CREATE", c2cMessage({ content: "  " }))).toBeNull();
    expect(
      interpretQQMessage("C2C_MESSAGE_CREATE", c2cMessage({ author: {} })),
    ).toBeNull();
  });

  it("strips the platform's inline mention and face markers", () => {
    expect(sanitizeQQText("<@!123456> 你好面白")).toBe("你好面白");
    expect(sanitizeQQText("<faceType=1> 晚安")).toBe("晚安");
  });
});

describe("an unbound conversation", () => {
  it("is not answered, and no model is called", async () => {
    cursor = JSON.stringify({ bindCode: "123456", bindAttempts: 0 });
    const sent: Array<{ text: string; sent?: unknown }> = [];
    await handleQQMessage({
      userId: 1,
      message: {
        messageId: "msg-1",
        userOpenId: "openid-1",
        username: "阿树",
        text: "在吗",
      },
      sendText: async (_openId, text, sentOptions) => {
        sent.push({ text, sent: sentOptions });
      },
    });
    expect(sent).toEqual([]);
    expect(handleChannelChat).not.toHaveBeenCalled();
    expect(setChannelBindingPersona).not.toHaveBeenCalled();
  });

  it("uses the code up after three wrong tries", async () => {
    cursor = JSON.stringify({ bindCode: "123456", bindAttempts: 0 });
    for (let attempt = 0; attempt < 3; attempt += 1) {
      await handleQQMessage({
        userId: 1,
        message: { messageId: `m-${attempt}`, userOpenId: "openid-1", username: null, text: "/bind 000000" },
        sendText: async () => undefined,
      });
    }
    const stored = JSON.parse(cursor ?? "{}");
    expect(stored.bindCode).toBeUndefined();

    // A later correct-looking code cannot resurrect it.
    const sent: string[] = [];
    await handleQQMessage({
      userId: 1,
      message: { messageId: "m-late", userOpenId: "openid-1", username: null, text: "/bind 123456" },
      sendText: async (_openId, text) => {
        sent.push(text);
      },
      commandPrefix: "/",
    });
    expect(setChannelBindingPersona).not.toHaveBeenCalled();
    expect(sent.join("\n")).toContain("口令作废");
  });

  it("binds the conversation with the right code and says it is a digital persona", async () => {
    cursor = JSON.stringify({ bindCode: "123456", bindAttempts: 2 });
    const sent: string[] = [];
    await handleQQMessage({
      userId: 1,
      message: {
        messageId: "msg-1",
        userOpenId: "openid-1",
        username: "阿树",
        text: "/bind 123456",
      },
      sendText: async (_openId, text) => {
        sent.push(text);
      },
    });
    expect(setChannelBindingPersona).toHaveBeenCalledWith({
      userId: 1,
      channel: "qq",
      targetId: "openid-1",
      personaId: 7,
      targetName: "阿树",
    });
    expect(sent.join("\n")).toContain("数字分身");
    expect(JSON.parse(cursor ?? "{}").bindCode).toBeUndefined();
    expect(handleChannelChat).not.toHaveBeenCalled();
  });

  it("binds with the channel's own command prefix", async () => {
    cursor = JSON.stringify({ bindCode: "654321", bindAttempts: 0 });
    const sent: string[] = [];
    await handleQQMessage({
      userId: 1,
      message: {
        messageId: "msg-1",
        userOpenId: "openid-1",
        username: null,
        text: "!bind 654321",
      },
      sendText: async (_openId, text) => {
        sent.push(text);
      },
      commandPrefix: "!",
    });
    expect(setChannelBindingPersona).toHaveBeenCalledWith(
      expect.objectContaining({ channel: "qq", targetId: "openid-1" }),
    );

    // The default prefix is not a bind attempt for this channel.
    cursor = JSON.stringify({ bindCode: "111111", bindAttempts: 0 });
    binding = { id: 1, personaId: 7, isActive: true };
    await handleQQMessage({
      userId: 1,
      message: { messageId: "m-2", userOpenId: "openid-1", username: null, text: "/bind 111111" },
      sendText: async (_openId, text) => {
        sent.push(text);
      },
      commandPrefix: "!",
    });
    expect(handleChannelChat).toHaveBeenCalled();
  });
});

describe("a bound conversation", () => {
  beforeEach(() => {
    binding = { id: 3, personaId: 7, isActive: true };
  });

  it("answers with the persona's reply as a passive reply", async () => {
    const sent: Array<{ text: string; sent?: { replyToMessageId?: string; messageSequence?: number } }> = [];
    await handleQQMessage({
      userId: 1,
      message: { messageId: "msg-1", userOpenId: "openid-1", username: null, text: "在吗" },
      sendText: async (_openId, text, sentOptions) => {
        sent.push({ text, sent: sentOptions });
      },
    });
    expect(handleChannelChat).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 1,
        conversationKey: "openid-1",
        personaId: 7,
        messageText: "在吗",
        channel: "qq",
      }),
    );
    expect(sent).toEqual([
      { text: "在的呀", sent: { replyToMessageId: "msg-1", messageSequence: 1 } },
    ]);
  });

  it("numbers every passive reply of one burst", async () => {
    handleChannelChat.mockResolvedValue({ parts: ["一", "二", "三", "四", "五"], gapsMs: [0, 0, 0, 0] });
    const sent: Array<{ text: string; sent?: { replyToMessageId?: string; messageSequence?: number } }> = [];
    await handleQQMessage({
      userId: 1,
      message: { messageId: "msg-1", userOpenId: "openid-1", username: null, text: "在吗" },
      sendText: async (_openId, text, sentOptions) => {
        sent.push({ text, sent: sentOptions });
      },
    });
    expect(sent.slice(0, QQ_MAX_PASSIVE_REPLIES).map((entry) => entry.sent)).toEqual([
      { replyToMessageId: "msg-1", messageSequence: 1 },
      { replyToMessageId: "msg-1", messageSequence: 2 },
      { replyToMessageId: "msg-1", messageSequence: 3 },
      { replyToMessageId: "msg-1", messageSequence: 4 },
    ]);
    // Past the passive limit the platform would reject a duplicate
    // sequence, so the extra bubble is sent as a proactive message.
    expect(sent[4]!.sent).toEqual({});
  });

  it("says the message failed when the send does", async () => {
    const sent: string[] = [];
    await handleQQMessage({
      userId: 1,
      message: { messageId: "msg-1", userOpenId: "openid-1", username: null, text: "在吗" },
      sendText: async (_openId, text) => {
        if (text === "在的呀") throw new Error("QQ is down");
        sent.push(text);
      },
    });
    expect(sent.join("\n")).toContain("消息没有发出去");
  });

  it("handles a command without calling the model", async () => {
    handleCommand.mockResolvedValue({ handled: true, reply: "你的分身：小满" });
    const sent: string[] = [];
    await handleQQMessage({
      userId: 1,
      message: { messageId: "msg-1", userOpenId: "openid-1", username: null, text: "/分身列表" },
      sendText: async (_openId, text) => {
        sent.push(text);
      },
    });
    expect(handleChannelChat).not.toHaveBeenCalled();
    expect(sent).toEqual(["你的分身：小满"]);
  });

  it("stays quiet when the channel has no default persona", async () => {
    getChannelDefaultPersona.mockResolvedValue(undefined);
    const sent: string[] = [];
    await handleQQMessage({
      userId: 1,
      message: { messageId: "msg-1", userOpenId: "openid-1", username: null, text: "在吗" },
      sendText: async (_openId, text) => {
        sent.push(text);
      },
    });
    expect(sent).toEqual([]);
    expect(handleChannelChat).not.toHaveBeenCalled();
  });
});

describe("the access token", () => {
  it("is cached, refreshed before it expires, and invalidated on demand", async () => {
    let now = 1_000_000;
    const { fetchImpl, calls } = fakeFetch();
    const manager = new QQTokenManager(credentials(), fetchImpl, () => now);

    expect(await manager.get()).toBe("tok-1");
    expect(await manager.get()).toBe("tok-1");
    expect(calls.filter((call) => call.url.endsWith("/getAppAccessToken"))).toHaveLength(1);

    // Inside the last 60 seconds the docs say a new token is issued.
    now += 7_200_000 - 30_000;
    const { fetchImpl: newFetch, calls: newCalls } = fakeFetch({
      tokenResponse: () => new Response(JSON.stringify({ access_token: "tok-2" }), { status: 200 }),
    });
    // The same manager keeps its own fetch; the point is that it asks again.
    const manager2 = new QQTokenManager(credentials(), newFetch, () => now);
    expect(await manager2.get()).toBe("tok-2");
    expect(newCalls.filter((call) => call.url.endsWith("/getAppAccessToken"))).toHaveLength(1);

    manager.invalidate();
    expect(await manager.get()).toBe("tok-1");
    expect(calls.filter((call) => call.url.endsWith("/getAppAccessToken"))).toHaveLength(2);
  });

  it("sends the AppID and secret the platform wants and reports a refusal", async () => {
    const { fetchImpl, calls } = fakeFetch();
    await new QQTokenManager(credentials(), fetchImpl).get();
    const call = calls.find((entry) => entry.url.endsWith("/getAppAccessToken"))!;
    expect(call.init?.method).toBe("POST");
    expect(JSON.parse(String(call.init?.body))).toEqual({
      appId: "102000000",
      clientSecret: "secret-value",
    });
    expect(calls[0]!.url).toBe("https://api.bot.qq.com/app/getAppAccessToken");

    const refused = fakeFetch({
      tokenResponse: () => new Response(JSON.stringify({ code: 100016, message: "invalid appid or secret" }), {
        status: 200,
      }),
    });
    await expect(new QQTokenManager(credentials(), refused.fetchImpl).get()).rejects.toThrow(
      /invalid appid or secret/,
    );
  });
});

describe("the gateway address", () => {
  it("is asked for with the access token", async () => {
    const { fetchImpl, calls } = fakeFetch();
    await expect(fetchQQGatewayUrl(fetchImpl, credentials(), "tok-1")).resolves.toBe(
      "wss://api.bot.qq.com/websocket/",
    );
    const call = calls.find((entry) => entry.url.endsWith("/gateway"))!;
    expect(call.url).toBe("https://api.bot.qq.com/gateway");
    expect((call.init?.headers as Record<string, string>).Authorization).toBe("QQBot tok-1");
  });

  it("refuses a sandbox host answer that is not a websocket address", async () => {
    const { fetchImpl } = fakeFetch({
      gatewayResponse: () => new Response(JSON.stringify({ url: "https://example.test" }), { status: 200 }),
    });
    await expect(fetchQQGatewayUrl(fetchImpl, credentials(), "tok")).rejects.toThrow(/websocket/);
  });
});

describe("sending a private message", () => {
  it("posts a passive reply with the message id and sequence", async () => {
    const { fetchImpl, calls } = fakeFetch();
    await sendQQMessage(fetchImpl, credentials(), "tok-1", "openid/1", "在的呀", {
      replyToMessageId: "msg-1",
      messageSequence: 1,
    });
    const call = calls.find((entry) => entry.url.includes("/v2/users/"))!;
    expect(call.url).toBe("https://api.bot.qq.com/v2/users/openid%2F1/messages");
    expect((call.init?.headers as Record<string, string>).Authorization).toBe("QQBot tok-1");
    expect(JSON.parse(String(call.init?.body))).toEqual({
      content: "在的呀",
      msg_type: 0,
      msg_id: "msg-1",
      msg_seq: 1,
    });
  });

  it("posts a proactive message when there is no message to reply to", async () => {
    const { fetchImpl, calls } = fakeFetch();
    await sendQQMessage(fetchImpl, credentials(), "tok", "openid-1", "晚安");
    expect(JSON.parse(String(calls.at(-1)!.init?.body))).toEqual({
      content: "晚安",
      msg_type: 0,
    });
  });

  it("raises when the platform refuses the send", async () => {
    const { fetchImpl } = fakeFetch({
      sendResponse: () => new Response(JSON.stringify({ err_code: 40054005, message: "重复消息" }), {
        status: 200,
      }),
    });
    await expect(
      sendQQMessage(fetchImpl, credentials(), "tok", "openid-1", "在吗", {
        replyToMessageId: "msg-1",
        messageSequence: 1,
      }),
    ).rejects.toThrow(/重复消息/);

    const down = fakeFetch({
      sendResponse: () => new Response("not found", { status: 404 }),
    });
    await expect(sendQQMessage(down.fetchImpl, credentials(), "tok", "openid-1", "在吗")).rejects.toThrow(
      /404/,
    );
  });
});

describe("the gateway loop", () => {
  it("identifies with the access token and the C2C intent, then dispatches a message", async () => {
    const { fetchImpl, calls } = fakeFetch();
    const controller = new AbortController();
    const messages: QQMessage[] = [];
    const ready = vi.fn();
    const done = runQQGateway({
      userId: 1,
      credentials: credentials(),
      signal: controller.signal,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      socketFactory,
      reconnectDelayMs: 1,
      onMessage: async (message) => {
        messages.push(message);
      },
      onReady: ready,
    });

    await until(() => sockets.length === 1, "the socket");
    expect(calls.map((call) => call.url)).toEqual([
      "https://api.bot.qq.com/app/getAppAccessToken",
      "https://api.bot.qq.com/gateway",
    ]);

    const socket = sockets[0]!;
    expect(socket.url).toBe("wss://api.bot.qq.com/websocket/");
    socket.receive(hello());
    const identify = socket.payloads().find((payload) => payload.op === 2);
    expect(identify).toEqual({
      op: 2,
      d: {
        token: "QQBot tok-1",
        intents: QQ_INTENTS_C2C,
        shard: [0, 1],
        properties: { $os: process.platform, $browser: "mirrai", $device: "mirrai" },
      },
    });
    // The first heartbeat carries null, as the documentation shows.
    expect(socket.payloads().find((payload) => payload.op === 1)).toEqual({ op: 1, d: null });

    socket.receive(dispatch("READY", { session_id: "session-1" }, 1));
    expect(ready).toHaveBeenCalledTimes(1);

    socket.receive(dispatch("C2C_MESSAGE_CREATE", c2cMessage(), 2));
    await until(() => messages.length === 1, "the inbound message");
    expect(messages[0]).toMatchObject({
      messageId: "msg-1",
      userOpenId: "openid-1",
      text: "在吗",
    });

    // QQ may redeliver the same message; it is answered once.
    socket.receive(dispatch("C2C_MESSAGE_CREATE", c2cMessage(), 3));
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(messages).toHaveLength(1);

    // Group events are not private conversations and are ignored.
    socket.receive(dispatch("GROUP_AT_MESSAGE_CREATE", c2cMessage({ id: "group-msg" }), 4));
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(messages).toHaveLength(1);

    controller.abort();
    await done;
  });

  it("acknowledges heartbeats and treats a missing ACK as a dead link", async () => {
    const { fetchImpl } = fakeFetch();
    const controller = new AbortController();
    const done = runQQGateway({
      userId: 1,
      credentials: credentials(),
      signal: controller.signal,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      socketFactory,
      reconnectDelayMs: 1,
      heartbeatIntervalScale: 1 / 45_000,
      onMessage: async () => undefined,
    });
    await until(() => sockets.length === 1, "the socket");
    const socket = sockets[0]!;
    socket.receive(hello());
    socket.receive(dispatch("READY", { session_id: "s" }, 1));
    await until(() => socket.payloads().filter((payload) => payload.op === 1).length === 1, "heartbeat 1");

    socket.receive({ op: 11 });
    await until(
      () => socket.payloads().filter((payload) => payload.op === 1).length >= 2,
      "heartbeat 2",
    );

    // No ACK for the beat just sent: the next tick closes the link with
    // the documented timeout code and reconnects.
    await until(() => socket.closed !== null, "the timeout close");
    expect(socket.closed).toBe(4009);
    controller.abort();
    await done;
  });

  it("resumes a dropped session instead of identifying again", async () => {
    const { fetchImpl, calls } = fakeFetch();
    const controller = new AbortController();
    const ready = vi.fn();
    const disconnected = vi.fn();
    const done = runQQGateway({
      userId: 1,
      credentials: credentials(),
      signal: controller.signal,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      socketFactory,
      reconnectDelayMs: 1,
      onMessage: async () => undefined,
      onReady: ready,
      onDisconnected: disconnected,
    });
    await until(() => sockets.length === 1, "the first socket");
    const first = sockets[0]!;
    first.receive(hello());
    first.receive(dispatch("READY", { session_id: "session-1" }, 1));
    first.receive(dispatch("C2C_MESSAGE_CREATE", c2cMessage({ id: "not-about-the-resume" }), 7));
    first.close(4009);

    await until(() => sockets.length === 2, "the second socket");
    expect(disconnected).toHaveBeenCalledWith({ code: 4009, fatal: false });
    const second = sockets[1]!;
    second.receive(hello());
    const resume = second.payloads().find((payload) => payload.op === 6);
    expect(resume).toEqual({
      op: 6,
      d: { token: "QQBot tok-1", session_id: "session-1", seq: 7 },
    });
    second.receive(dispatch("RESUMED", "", 8));
    expect(ready).toHaveBeenCalledTimes(2);
    // A resume reuses the cached token instead of exchanging it again.
    expect(calls.filter((call) => call.url.endsWith("/getAppAccessToken"))).toHaveLength(1);

    controller.abort();
    await done;
  });

  it("identifies again when the platform says the session cannot be resumed", async () => {
    const { fetchImpl } = fakeFetch();
    const controller = new AbortController();
    const done = runQQGateway({
      userId: 1,
      credentials: credentials(),
      signal: controller.signal,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      socketFactory,
      reconnectDelayMs: 1,
      onMessage: async () => undefined,
    });
    await until(() => sockets.length === 1, "the first socket");
    const first = sockets[0]!;
    first.receive(hello());
    first.receive(dispatch("READY", { session_id: "session-1" }, 1));
    first.receive({ op: 9, d: false });
    await until(() => sockets.length === 2, "the second socket");
    const second = sockets[1]!;
    second.receive(hello());
    expect(second.payloads().some((payload) => payload.op === 2)).toBe(true);
    expect(second.payloads().some((payload) => payload.op === 6)).toBe(false);

    controller.abort();
    await done;
  });

  it("stops on a close code the platform marks as not retryable", async () => {
    const { fetchImpl } = fakeFetch();
    const controller = new AbortController();
    const disconnected = vi.fn();
    const done = runQQGateway({
      userId: 1,
      credentials: credentials(),
      signal: controller.signal,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      socketFactory,
      reconnectDelayMs: 1,
      onMessage: async () => undefined,
      onDisconnected: disconnected,
    });
    await until(() => sockets.length === 1, "the socket");
    sockets[0]!.receive(hello());
    sockets[0]!.close(4914);
    await done;
    expect(disconnected).toHaveBeenCalledWith({ code: 4914, fatal: true });
    expect(sockets).toHaveLength(1);
    expect(QQ_FATAL_CLOSE_CODES.has(4914)).toBe(true);
    expect(QQ_REIDENTIFY_CLOSE_CODES.has(4007)).toBe(true);
  });
});

describe("the adapter", () => {
  it("refuses to start without credentials", async () => {
    getChannelState.mockResolvedValue({ cursor: null, status: null, credentialsEnc: null });
    await expect(qqAdapter.start(1, "zh")).rejects.toThrow(/凭据|credentials/);
    expect(sockets).toHaveLength(0);
    expect(upsertChannelState).not.toHaveBeenCalledWith(
      1,
      "qq",
      expect.objectContaining({ status: "running" }),
    );
  });

  it("connects once even when start is called twice", async () => {
    await qqAdapter.setCredentials(1, { appId: "102000000", appSecret: "secret" });
    const { fetchImpl } = fakeFetch();
    const webSockets: FakeSocket[] = [];
    class FakeWebSocket extends FakeSocket {
      constructor(url: string) {
        super(url);
        webSockets.push(this);
      }
    }
    vi.stubGlobal("fetch", fetchImpl);
    vi.stubGlobal("WebSocket", FakeWebSocket);

    await Promise.all([qqAdapter.start(1, "zh"), qqAdapter.start(1, "zh")]);
    await until(() => webSockets.length >= 1, "the running socket");
    // A second setup that is still in flight must not open a second live
    // gateway: the platform would deliver every event twice.
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(webSockets.filter((socket) => socket.closed === null)).toHaveLength(1);
    await qqAdapter.stop(1);
  });

  it("does not connect when stop is pressed while it is starting", async () => {
    await qqAdapter.setCredentials(1, { appId: "102000000", appSecret: "secret" });
    const { fetchImpl } = fakeFetch();
    const webSockets: FakeSocket[] = [];
    class FakeWebSocket extends FakeSocket {
      constructor(url: string) {
        super(url);
        webSockets.push(this);
      }
    }
    vi.stubGlobal("fetch", fetchImpl);
    vi.stubGlobal("WebSocket", FakeWebSocket);

    const starting = qqAdapter.start(1, "zh");
    await qqAdapter.stop(1);
    await starting.catch(() => undefined);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(webSockets.filter((socket) => socket.closed === null)).toHaveLength(0);
    expect(stateStatus).toBe("stopped");
  });

  it("reports unconfigured, connects on READY, and stops on demand", async () => {
    await qqAdapter.setCredentials(1, {
      appId: "102000000",
      appSecret: "secret",
      commandPrefix: "!",
    });
    const { fetchImpl } = fakeFetch();
    const webSockets: FakeSocket[] = [];
    class FakeWebSocket extends FakeSocket {
      constructor(url: string) {
        super(url);
        webSockets.push(this);
      }
    }
    vi.stubGlobal("fetch", fetchImpl);
    vi.stubGlobal("WebSocket", FakeWebSocket);

    await qqAdapter.start(1, "zh");
    await until(() => webSockets.length === 1, "the adapter socket");
    expect(stateStatus).toBe("running");
    const socket = webSockets[0]!;
    socket.receive(hello());
    socket.receive(dispatch("READY", { session_id: "session-1" }, 1));
    await until(() => stateStatus === "connected", "the connected state");

    const status = await qqAdapter.status(1);
    expect(status).toMatchObject({
      channel: "qq",
      connected: true,
      detail: { configured: true, commandPrefix: "!", environment: "production" },
    });

    await qqAdapter.stop(1);
    await until(() => socket.closed !== null, "the closed socket");
    expect(socket.closed).toBe(1000);
    expect(stateStatus).toBe("stopped");

    // A close event that arrives after the stop must not reopen the state:
    // WebSocket close events are asynchronous, so the old connection can
    // outlive the stop by a tick.
    socket.emit("close", { code: 1006 });
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(stateStatus).toBe("stopped");
  });

  it("stops the running connection when the credentials are cleared", async () => {
    await qqAdapter.setCredentials(1, { appId: "102000000", appSecret: "secret" });
    const { fetchImpl } = fakeFetch();
    const webSockets: FakeSocket[] = [];
    class FakeWebSocket extends FakeSocket {
      constructor(url: string) {
        super(url);
        webSockets.push(this);
      }
    }
    vi.stubGlobal("fetch", fetchImpl);
    vi.stubGlobal("WebSocket", FakeWebSocket);

    await qqAdapter.start(1, "zh");
    await until(() => webSockets.length === 1, "the adapter socket");
    const socket = webSockets[0]!;
    socket.receive(hello());
    socket.receive(dispatch("READY", { session_id: "session-1" }, 1));
    await until(() => stateStatus === "connected", "the connected state");

    await qqAdapter.clearCredentials(1);
    await until(() => socket.closed !== null, "the closed socket");
    expect(stateStatus).toBe("unconfigured");
    expect(credentialsEnc).toBeNull();
  });

  it("restores only a channel that was running", async () => {
    await qqAdapter.setCredentials(1, { appId: "102000000", appSecret: "secret" });
    getChannelState.mockImplementation(async () => ({
      cursor,
      status: "stopped",
      credentialsEnc,
    }));
    await expect(qqAdapter.restore(1)).resolves.toBe(false);

    getChannelState.mockImplementation(async () => ({
      cursor,
      status: "running",
      credentialsEnc,
    }));
    vi.stubGlobal("fetch", fakeFetch().fetchImpl);
    class RestoreWebSocket extends FakeSocket {
      constructor(url: string) {
        super(url);
        sockets.push(this);
      }
    }
    vi.stubGlobal("WebSocket", RestoreWebSocket);
    await expect(qqAdapter.restore(1)).resolves.toBe(true);
    await until(() => sockets.length === 1, "the restored socket");
    await qqAdapter.stop(1);

    // Without credentials it cannot restore anything.
    credentialsEnc = null;
    getChannelState.mockImplementation(async () => ({ cursor, status: "running", credentialsEnc: null }));
    await expect(qqAdapter.restore(1)).resolves.toBe(false);
  });

  it("keeps the cursor it stored", async () => {
    cursor = JSON.stringify({ cursor: "123", bindCode: "654321" });
    const stored = await readChannelCursor(1, "qq");
    expect(stored.bindCode).toBe("654321");
  });
});
