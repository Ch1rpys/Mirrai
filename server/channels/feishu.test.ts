import { describe, expect, it, vi, beforeEach } from "vitest";

/** The fake SDK's record of what the adapter did with it. */
const sdk = vi.hoisted(() => ({
  ws: [] as any[],
  started: 0,
  closed: 0,
  state: "connected" as string,
}));

/**
 * The Feishu SDK is an optional dependency loaded with a dynamic import.
 * The adapter tests need several clients started concurrently, so the
 * socket is replaced with a fake that records every client.
 */
vi.mock("@larksuiteoapi/node-sdk", () => ({
  AppType: { SelfBuild: 0 },
  Domain: { Feishu: 0 },
  Client: class {
    im = { v1: { message: { create: async () => ({ code: 0 }) } } };
  },
  EventDispatcher: class {
    constructor(params?: unknown) {
      // The real SDK destructures its params in the constructor: a bare
      // `new EventDispatcher()` throws. Mirroring that keeps the adapter
      // test honest about the call site.
      if (!params || typeof params !== "object") {
        throw new TypeError(
          "Cannot destructure property 'encryptKey' of 'params' as it is undefined.",
        );
      }
    }
    register() {
      return this;
    }
  },
  WSClient: class {
    constructor() {
      sdk.ws.push(this);
    }
    async start() {
      sdk.started += 1;
    }
    close() {
      sdk.closed += 1;
    }
    getConnectionStatus() {
      return { state: sdk.state };
    }
  },
}));

const getChannelBinding = vi.fn();
const getPersonaById = vi.fn();
const handleChannelChat = vi.fn();
const handleCommand = vi.fn();
const getActivePersonaId = vi.fn();

const getChannelDefaultPersona = vi.fn();
const getUserLocale = vi.fn();

const getChannelState = vi.fn();
const upsertChannelState = vi.fn();

vi.mock("../db", () => ({
  getChannelBinding: (...a: unknown[]) => getChannelBinding(...a),
  getChannelDefaultPersona: (...a: unknown[]) => getChannelDefaultPersona(...a),
  getUserLocale: (...a: unknown[]) => getUserLocale(...a),
  getPersonaById: (...a: unknown[]) => getPersonaById(...a),
  getChannelState: (...a: unknown[]) => getChannelState(...a),
  upsertChannelState: (...a: unknown[]) => upsertChannelState(...a),
}));

vi.mock("./bridge", () => ({
  handleChannelChat: (...a: unknown[]) => handleChannelChat(...a),
}));

vi.mock("./commands", () => ({
  handleCommand: (...a: unknown[]) => handleCommand(...a),
  getActivePersonaId: (...a: unknown[]) => getActivePersonaId(...a),
  clearAllActivePersonas: () => undefined,
}));

import { encryptSecret } from "../_core/crypto";
import { extractMessageText, feishuAdapter, handleFeishuEvent } from "./feishu";

describe("extractMessageText", () => {
  it("reads the text out of the JSON content field", () => {
    const text = extractMessageText({
      message_type: "text",
      content: JSON.stringify({ text: "在吗" }),
    });
    expect(text).toBe("在吗");
  });

  it("returns null for a non-text message", () => {
    expect(extractMessageText({ message_type: "image", content: "{}" })).toBeNull();
  });

  it("returns null when the content is missing", () => {
    expect(extractMessageText({ message_type: "text" })).toBeNull();
  });

  it("returns null when the content is not valid JSON", () => {
    expect(extractMessageText({ message_type: "text", content: "not json" })).toBeNull();
  });

  it("returns null when the JSON has no text field", () => {
    expect(extractMessageText({ message_type: "text", content: "{}" })).toBeNull();
  });
});

describe("handleFeishuEvent", () => {
  beforeEach(() => {
    getChannelBinding.mockReset();
    getPersonaById.mockReset();
    handleChannelChat.mockReset();
    handleCommand.mockReset();
    getActivePersonaId.mockReset();
    getChannelDefaultPersona.mockReset();
    getUserLocale.mockReset();
    getUserLocale.mockResolvedValue("zh");
    // The channel's own choice, unless a test says otherwise.
    getChannelDefaultPersona.mockResolvedValue(undefined);

    getChannelBinding.mockResolvedValue({ personaId: 7 });
    getPersonaById.mockResolvedValue({ id: 7, graduationStatus: null });
    getActivePersonaId.mockReturnValue(7);
    handleCommand.mockResolvedValue({ handled: false });
    handleChannelChat.mockResolvedValue({ parts: ["在的。"], gapsMs: [] });
  });

  it("sends the persona's reply back to the chat", async () => {
    const sent: string[] = [];

    await handleFeishuEvent({
      userId: 1,
      event: {
        chat_id: "oc_abc",
        chat_type: "p2p",
        message: { message_type: "text", content: JSON.stringify({ text: "在吗" }) },
      },
      sendText: async (_target, text) => {
        sent.push(text);
      },
    });

    expect(handleChannelChat).toHaveBeenCalled();
    expect(sent).toEqual(["在的。"]);
  });

  it("sends a burst one bubble at a time, with the farewell note only on the last", async () => {
    vi.useFakeTimers();
    handleChannelChat.mockResolvedValue({
      parts: ["嗯", "好", "在。去设置里看毕业"],
      gapsMs: [600, 800],
    });
    const sendText = vi.fn().mockResolvedValue(undefined);
    const done = handleFeishuEvent({
      userId: 1,
      event: {
        chat_id: "oc_abc",
        chat_type: "p2p",
        message: { message_type: "text", content: JSON.stringify({ text: "在吗" }) },
      },
      sendText,
    });
    await vi.waitFor(() => expect(sendText).toHaveBeenCalledTimes(1));
    expect(sendText.mock.calls[0]?.[1]).toBe("嗯");
    await vi.advanceTimersByTimeAsync(600);
    expect(sendText).toHaveBeenCalledTimes(2);
    expect(sendText.mock.calls[1]?.[1]).toBe("好");
    await vi.advanceTimersByTimeAsync(800);
    await done;
    expect(sendText.mock.calls.map((call) => call[1])).toEqual(["嗯", "好", "在。去设置里看毕业"]);
    expect(sendText.mock.calls[0]?.[1]).not.toContain("毕业");
    expect(sendText.mock.calls[1]?.[1]).not.toContain("毕业");
    vi.useRealTimers();
  });

  it("does not send a second silence notice the same day", async () => {
    handleChannelChat
      .mockResolvedValueOnce({ parts: ["这次先不回了。"], gapsMs: [] })
      .mockResolvedValueOnce(null);
    const sendText = vi.fn().mockResolvedValue(undefined);
    const event = {
      chat_id: "oc_abc",
      chat_type: "p2p",
      message: { message_type: "text", content: JSON.stringify({ text: "在吗" }) },
    };
    await handleFeishuEvent({ userId: 1, event, sendText });
    await handleFeishuEvent({ userId: 1, event, sendText });
    expect(sendText).toHaveBeenCalledTimes(1);
    expect(sendText).toHaveBeenCalledWith("oc_abc", "这次先不回了。");
  });

  it("does not answer the bot's own message", async () => {
    // Feishu delivers the app's own messages back into the same event
    // stream. So the bot answered itself — and the answer came back,
    // and was answered too. An endless loop of model calls, at the
    // user's expense.
    const sendText = vi.fn();

    await handleFeishuEvent({
      userId: 1,
      event: {
        chat_id: "oc_abc",
        chat_type: "p2p",
        message: { message_type: "text", content: JSON.stringify({ text: "在的。" }) },
        sender: { sender_id: { open_id: "ou_bot" }, sender_type: "app" },
      },
      botOpenId: "ou_bot",
      sendText,
    });

    expect(handleChannelChat).not.toHaveBeenCalled();
    expect(sendText).not.toHaveBeenCalled();
  });

  it("does not answer a message the bot itself sent", async () => {
    // The sender type was not always there — so the bot's own open id
    // is the second line of defence.
    const sendText = vi.fn();

    await handleFeishuEvent({
      userId: 1,
      event: {
        chat_id: "oc_abc",
        chat_type: "p2p",
        message: { message_type: "text", content: JSON.stringify({ text: "在的。" }) },
        sender: { sender_id: { open_id: "ou_bot" } },
      },
      botOpenId: "ou_bot",
      sendText,
    });

    expect(handleChannelChat).not.toHaveBeenCalled();
    expect(sendText).not.toHaveBeenCalled();
  });

  it("still answers a person", async () => {
    const sent: string[] = [];

    await handleFeishuEvent({
      userId: 1,
      event: {
        chat_id: "oc_abc",
        chat_type: "p2p",
        message: { message_type: "text", content: JSON.stringify({ text: "在吗" }) },
        sender: { sender_id: { open_id: "ou_person" }, sender_type: "user" },
      },
      botOpenId: "ou_bot",
      sendText: async (_target, text) => {
        sent.push(text);
      },
    });

    expect(handleChannelChat).toHaveBeenCalled();
    expect(sent).toContain("在的。");
  });

  it("tells the reader when the reply could not be delivered", async () => {
    // The real `sendChannelParts` is used here: the first send throws, and
    // the entry must still tell the reader that nothing arrived.
    const sendText = vi.fn()
      .mockRejectedValueOnce(new Error("the platform refused it"))
      .mockResolvedValue(undefined);

    await handleFeishuEvent({
      userId: 1,
      event: {
        chat_id: "oc_abc",
        chat_type: "p2p",
        message: { message_type: "text", content: JSON.stringify({ text: "在吗" }) },
      },
      sendText,
    });

    expect(sendText).toHaveBeenCalledTimes(2);
    expect(sendText.mock.calls[0]?.[1]).toBe("在的。");
    expect(sendText.mock.calls[1]?.[1]).toContain("消息没有发出去");
    expect(sendText.mock.calls[1]?.[1]).toContain("通道没有把这条消息送达");
  });

  it("ignores a group conversation", async () => {
    const sendText = vi.fn();
    await handleFeishuEvent({
      userId: 1,
      event: {
        chat_id: "oc_abc",
        chat_type: "group",
        message: { message_type: "text", content: JSON.stringify({ text: "在吗" }) },
      },
      sendText,
    });
    expect(handleChannelChat).not.toHaveBeenCalled();
    expect(sendText).not.toHaveBeenCalled();
  });

  it("ignores an event with no chat id", async () => {
    const sendText = vi.fn();
    await handleFeishuEvent({
      userId: 1,
      event: { message: { message_type: "text", content: JSON.stringify({ text: "在吗" }) } },
      sendText,
    });
    expect(handleChannelChat).not.toHaveBeenCalled();
  });

  it("tells the user to pick a persona when nothing is bound", async () => {
    getChannelBinding.mockResolvedValue(undefined);
    getChannelDefaultPersona.mockResolvedValue(undefined);
    const sent: string[] = [];

    await handleFeishuEvent({
      userId: 1,
      event: {
        chat_id: "oc_abc",
        chat_type: "p2p",
        message: { message_type: "text", content: JSON.stringify({ text: "在吗" }) },
      },
      sendText: async (_target, text) => {
        sent.push(text);
      },
    });

    expect(handleChannelChat).not.toHaveBeenCalled();
    expect(sent.join("\n")).toContain("默认分身");
  });

  it("tells the user when the database is not there", async () => {
    /**
     * The reply that says "something went wrong" only covered the
     * conversation itself. The binding lookup sat outside it — so a
     * database that was not there made the user's message vanish: no
     * reply, no error, and nothing but a line in the server's log.
     */
    getChannelBinding.mockRejectedValue(new Error("the database is not there"));
    const sent: string[] = [];

    await handleFeishuEvent({
      userId: 1,
      event: {
        chat_id: "oc_abc",
        chat_type: "p2p",
        message: { message_type: "text", content: JSON.stringify({ text: "在吗" }) },
      },
      sendText: async (_target, text) => {
        sent.push(text);
      },
    });

    expect(handleChannelChat).not.toHaveBeenCalled();
    expect(sent.join("\n")).not.toBe("");
  });

  it("tells the user when a command cannot run", async () => {
    // The command writes to the database — so a database that was not
    // there left the user with no reply at all, and the persona
    // half-graduated.
    handleCommand.mockRejectedValue(new Error("the database is not there"));
    const sent: string[] = [];

    await handleFeishuEvent({
      userId: 1,
      event: {
        chat_id: "oc_abc",
        chat_type: "p2p",
        message: { message_type: "text", content: JSON.stringify({ text: "/毕业" }) },
      },
      sendText: async (_target, text) => {
        sent.push(text);
      },
    });

    expect(handleChannelChat).not.toHaveBeenCalled();
    expect(sent.join("\n")).not.toBe("");
  });

  it("lets a slash command short-circuit the conversation", async () => {
    handleCommand.mockResolvedValue({ handled: true, reply: "已切换到 小A。" });
    const sent: string[] = [];

    await handleFeishuEvent({
      userId: 1,
      event: {
        chat_id: "oc_abc",
        chat_type: "p2p",
        message: { message_type: "text", content: JSON.stringify({ text: "/使用 小A" }) },
      },
      sendText: async (_target, text) => {
        sent.push(text);
      },
    });

    expect(handleChannelChat).not.toHaveBeenCalled();
    expect(sent).toContain("已切换到 小A。");
  });

  it("does not add a second note about the graduation ritual", async () => {
    // The bridge owns the note. It used to be added here as well, so the
    // user received two instructions to type "/毕业" at the end of one
    // message.
    getPersonaById.mockResolvedValue({ id: 7, graduationStatus: "suggested" });
    const sent: string[] = [];

    await handleFeishuEvent({
      userId: 1,
      event: {
        chat_id: "oc_abc",
        chat_type: "p2p",
        message: { message_type: "text", content: JSON.stringify({ text: "在吗" }) },
      },
      sendText: async (_target, text) => {
        sent.push(text);
      },
    });

    expect(sent[0]).toBe("在的。");
    expect(sent[0]).not.toContain("/毕业");
  });
});

describe("the Feishu adapter", () => {
  const APP_ID = "cli_0123456789abcdef";
  let credentialsEnc: string | null;
  let stateStatus: string | null;

  beforeEach(async () => {
    /**
     * The adapter keeps its connections in a module-level map, so a
     * test could inherit the previous test's connection: the first
     * start raced test left an entry behind and the next test passed
     * for the wrong reason. Close anything left before resetting the
     * fake SDK's counters.
     */
    await feishuAdapter.stopAll();
    sdk.ws.length = 0;
    sdk.started = 0;
    sdk.closed = 0;
    sdk.state = "connected";
    credentialsEnc = await encryptSecret(JSON.stringify({ appId: APP_ID, appSecret: "secret" }));
    stateStatus = null;
    getChannelState.mockImplementation(async () => ({
      credentialsEnc,
      status: stateStatus,
      cursor: null,
    }));
    upsertChannelState.mockImplementation(async (_u: number, _c: string, data: {
      status?: string;
      lastError?: string | null;
    }) => {
      if ("status" in data) stateStatus = data.status ?? null;
      return 1;
    });
  });

  it("connects once when start is called twice", async () => {
    await Promise.all([feishuAdapter.start(1, "zh"), feishuAdapter.start(1, "zh")]);
    // The second start must not leave a second long connection behind:
    // Feishu would deliver events to both, and stop() could only reach one.
    expect(sdk.ws).toHaveLength(1);
    expect(sdk.started).toBe(1);
    await feishuAdapter.stop(1);
    expect(sdk.closed).toBe(1);
    expect(stateStatus).toBe("stopped");
  });

  it("does not connect when stop is pressed while it is starting", async () => {
    let release: () => void = () => undefined;
    getChannelState.mockImplementation(() => new Promise((resolve) => {
      release = () => resolve({ credentialsEnc, status: stateStatus, cursor: null });
    }));

    const starting = feishuAdapter.start(1, "zh");
    await feishuAdapter.stop(1);
    release();
    await starting.catch(() => undefined);
    expect(sdk.ws).toHaveLength(0);
    expect(stateStatus).toBe("stopped");
  });
});
