import { describe, it, expect, vi, beforeEach } from "vitest";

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
  DISCORD_INTENTS,
  discordAdapter,
  discordChannelType,
  discordIdentify,
  handleDiscordInbound,
  handleDiscordMessage,
  interpretDiscordMessage,
  runDiscordGateway,
  setDiscordCredentials,
  type DiscordSocket,
} from "./discord";

let cursor: string | null;
/** The stored credentials; the adapter reads this through `getChannelState`. */
let credentialsEnc: string | null;
/** The status last written, so the tests can check what the adapter said. */
let stateStatus: string | null;
let binding: { id: number; personaId: number; isActive: boolean } | null;

function dm(overrides: Record<string, unknown> = {}) {
  return {
    channelId: "222",
    messageId: "111",
    authorId: "333",
    text: "在吗",
    ...overrides,
  };
}

class FakeSocket implements DiscordSocket {
  readonly sent: string[] = [];
  private handlers = new Map<string, Array<(event: any) => void>>();
  constructor(readonly label: string) {}

  send(data: string): void {
    this.sent.push(data);
  }

  closed = false;

  close(): void {
    this.closed = true;
    this.emit("close", {});
  }

  addEventListener(type: string, handler: (event: any) => void): void {
    const list = this.handlers.get(type) ?? [];
    list.push(handler);
    this.handlers.set(type, list);
  }

  emit(type: string, event: any): void {
    for (const handler of this.handlers.get(type) ?? []) handler(event);
  }

  dispatch(payload: unknown): void {
    this.emit("message", { data: JSON.stringify(payload) });
  }
}

beforeEach(() => {
  vi.clearAllMocks();
  cursor = JSON.stringify({ bindCode: "123456", bindAttempts: 0 });
  credentialsEnc = null;
  stateStatus = null;
  binding = null;
  getChannelState.mockImplementation(async () => ({
    cursor,
    status: stateStatus ?? "running",
    credentialsEnc,
  }));
  upsertChannelState.mockImplementation(async (_u: number, _c: string, data: {
    cursor?: string | null;
    credentialsEnc?: string | null;
    status?: string;
  }) => {
    if ("cursor" in data) cursor = data.cursor ?? null;
    if ("credentialsEnc" in data) credentialsEnc = data.credentialsEnc ?? null;
    if ("status" in data) stateStatus = data.status ?? null;
    return 1;
  });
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

describe("interpreting a Discord message", () => {
  it("takes a direct message and ignores a guild channel", () => {
    expect(interpretDiscordMessage({
      id: "1",
      channel_id: "2",
      content: "在吗",
      author: { id: "3", bot: false },
      channel_type: 1,
    })).toEqual({ channelId: "2", messageId: "1", authorId: "3", text: "在吗" });
    expect(interpretDiscordMessage({
      id: "1",
      channel_id: "2",
      guild_id: "9",
      content: "在吗",
      author: { id: "3", bot: false },
    })).toBeNull();
  });

  it("ignores a bot's own message and an empty one", () => {
    expect(interpretDiscordMessage({
      id: "1", channel_id: "2", content: "在吗", author: { id: "3", bot: true },
    })).toBeNull();
    expect(interpretDiscordMessage({
      id: "1", channel_id: "2", content: "  ", author: { id: "3", bot: false },
    })).toBeNull();
  });
});

describe("the identify payload", () => {
  it("asks for direct messages and not for the privileged content intent", () => {
    expect(DISCORD_INTENTS).toBe(4096);
    const payload = discordIdentify("bot-token") as { op: number; d: { token: string; intents: number } };
    expect(payload.op).toBe(2);
    expect(payload.d.token).toBe("bot-token");
    expect(payload.d.intents).toBe(4096);
  });
});

describe("an unbound Discord conversation", () => {
  it("only answers a bind attempt", async () => {
    const sent: string[] = [];
    await handleDiscordMessage({ userId: 1, message: dm(), sendText: async (_c, t) => { sent.push(t); } });
    expect(sent).toEqual([]);
    expect(handleChannelChat).not.toHaveBeenCalled();

    await handleDiscordMessage({
      userId: 1,
      message: dm({ text: "/bind 123456" }),
      sendText: async (_c, t) => { sent.push(t); },
    });
    expect(setChannelBindingPersona).toHaveBeenCalledWith(expect.objectContaining({
      channel: "discord",
      targetId: "222",
    }));
    expect(sent.join("\n")).toContain("数字分身");
  });

  it("uses the code up after three wrong tries", async () => {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      await handleDiscordMessage({
        userId: 1,
        message: dm({ text: "/bind 000000" }),
        sendText: async () => undefined,
      });
    }
    expect(JSON.parse(cursor ?? "{}").bindCode).toBeUndefined();
  });
});

describe("a bound Discord conversation", () => {
  beforeEach(() => {
    binding = { id: 3, personaId: 7, isActive: true };
  });

  it("answers with the persona's reply", async () => {
    const sent: string[] = [];
    await handleDiscordMessage({ userId: 1, message: dm(), sendText: async (_c, t) => { sent.push(t); } });
    expect(handleChannelChat).toHaveBeenCalledWith(expect.objectContaining({
      channel: "discord",
      conversationKey: "222",
      personaId: 7,
    }));
    expect(sent).toEqual(["在的呀"]);
  });

  it("says the message failed when the send does", async () => {
    const sent: string[] = [];
    await handleDiscordMessage({
      userId: 1,
      message: dm(),
      sendText: async (_c, text) => {
        if (text === "在的呀") throw new Error("discord is down");
        sent.push(text);
      },
    });
    expect(sent.join("\n")).toContain("消息没有发出去");
  });
});

describe("one-to-one direct messages", () => {
  function channelResponse(type: number): Response {
    return new Response(JSON.stringify({ id: "222", type }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }

  it("reads the channel type over REST", async () => {
    const fetchImpl = vi.fn(async () => channelResponse(1));
    await expect(discordChannelType(fetchImpl as never, "tok", "222")).resolves.toBe(1);
    expect(String((fetchImpl.mock.calls[0] as unknown[])[0])).toContain("/channels/222");
  });

  it("answers a one-to-one DM and drops a group DM", async () => {
    binding = { id: 1, personaId: 7, isActive: true };
    const sent: string[] = [];
    const dmFetch = vi.fn(async () => channelResponse(1));
    await handleDiscordInbound({
      userId: 1,
      message: dm(),
      token: "tok",
      sendText: async (_c, text) => { sent.push(text); },
      fetchImpl: dmFetch as never,
    });
    expect(handleChannelChat).toHaveBeenCalledTimes(1);
    expect(sent).toEqual(["在的呀"]);

    sent.length = 0;
    handleChannelChat.mockClear();
    // A group DM (type 3) has no guild_id either; it must not be answered.
    const groupFetch = vi.fn(async () => channelResponse(3));
    await handleDiscordInbound({
      userId: 1,
      message: dm(),
      token: "tok",
      sendText: async (_c, text) => { sent.push(text); },
      fetchImpl: groupFetch as never,
    });
    expect(handleChannelChat).not.toHaveBeenCalled();
    expect(sent).toEqual([]);
  });

  it("stays quiet when the channel type cannot be read", async () => {
    binding = { id: 1, personaId: 7, isActive: true };
    const fetchImpl = vi.fn(async () => new Response("no", { status: 403 }));
    await handleDiscordInbound({
      userId: 1,
      message: dm(),
      token: "tok",
      sendText: async () => undefined,
      fetchImpl: fetchImpl as never,
    });
    expect(handleChannelChat).not.toHaveBeenCalled();
  });
});

describe("the gateway loop", () => {
  it("reconnects after the socket closes", async () => {
    const sockets: FakeSocket[] = [];
    const controller = new AbortController();
    const factory = vi.fn((_url: string) => {
      const socket = new FakeSocket(`socket-${sockets.length}`);
      sockets.push(socket);
      return socket;
    });
    const messages: string[] = [];
    const done = runDiscordGateway({
      token: "bot-token",
      signal: controller.signal,
      socketFactory: factory,
      reconnectDelayMs: 0,
      onMessage: async (message) => {
        messages.push(message.text);
      },
    });
    // Let the first connection register its handlers.
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(sockets).toHaveLength(1);
    sockets[0].dispatch({ op: 10, d: { heartbeat_interval: 45_000 } });
    expect(sockets[0].sent.some((line) => JSON.parse(line).op === 2)).toBe(true);
    sockets[0].dispatch({ op: 0, t: "READY", s: 1, d: { session_id: "session" } });
    sockets[0].dispatch({
      op: 0,
      t: "MESSAGE_CREATE",
      s: 2,
      d: { id: "1", channel_id: "222", content: "在吗", author: { id: "333", bot: false } },
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(messages).toEqual(["在吗"]);

    sockets[0].close();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(sockets.length).toBe(2);
    // The second connection resumes the session it had.
    sockets[1].dispatch({ op: 10, d: { heartbeat_interval: 45_000 } });
    const resume = sockets[1].sent.map((line) => JSON.parse(line)).find((payload) => payload.op === 6);
    expect(resume?.d).toMatchObject({ session_id: "session", seq: 2 });
    controller.abort();
    sockets[1].close();
    await done;
  });

  it("identifies again after an invalid session instead of resuming it", async () => {
    const sockets: FakeSocket[] = [];
    const controller = new AbortController();
    const factory = vi.fn((_url: string) => {
      const socket = new FakeSocket(`socket-${sockets.length}`);
      sockets.push(socket);
      return socket;
    });
    const done = runDiscordGateway({
      token: "bot-token",
      signal: controller.signal,
      socketFactory: factory,
      reconnectDelayMs: 0,
      onMessage: async () => undefined,
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    sockets[0].dispatch({ op: 10, d: { heartbeat_interval: 45_000 } });
    sockets[0].dispatch({ op: 0, t: "READY", s: 1, d: { session_id: "session" } });
    // Discord says the session cannot be resumed.
    sockets[0].dispatch({ op: 9, d: false });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(sockets.length).toBe(2);
    sockets[1].dispatch({ op: 10, d: { heartbeat_interval: 45_000 } });
    const ops = sockets[1].sent.map((line) => JSON.parse(line));
    expect(ops.some((payload) => payload.op === 2)).toBe(true);
    expect(ops.some((payload) => payload.op === 6)).toBe(false);
    controller.abort();
    sockets[1].close();
    await done;
  });
});

describe("the Discord adapter", () => {
  it("connects once when start is called twice", async () => {
    await setDiscordCredentials(1, { botToken: "bot-token" });
    const sockets: FakeSocket[] = [];
    class CountingSocket extends FakeSocket {
      constructor(url: string) {
        super(url);
        sockets.push(this);
      }
    }
    vi.stubGlobal("WebSocket", CountingSocket);

    await Promise.all([discordAdapter.start(1, "zh"), discordAdapter.start(1, "zh")]);
    // The second setup must replace the first instead of leaving a second
    // gateway open: Discord would deliver every event twice.
    expect(sockets).toHaveLength(1);
    expect(sockets[0]!.closed).toBe(false);

    await discordAdapter.stop(1);
    expect(sockets[0]!.closed).toBe(true);
    expect(stateStatus).toBe("stopped");
  });

  it("does not connect when stop is pressed while it is starting", async () => {
    await setDiscordCredentials(1, { botToken: "bot-token" });
    const sockets: FakeSocket[] = [];
    class CountingSocket extends FakeSocket {
      constructor(url: string) {
        super(url);
        sockets.push(this);
      }
    }
    vi.stubGlobal("WebSocket", CountingSocket);

    const starting = discordAdapter.start(1, "zh");
    await discordAdapter.stop(1);
    await starting.catch(() => undefined);
    expect(sockets).toHaveLength(0);
    expect(stateStatus).toBe("stopped");
  });
});
