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
  handleMatrixInbound,
  handleMatrixMessage,
  interpretMatrixSync,
  matrixAdapter,
  matrixRoomIsDirect,
  matrixRoomMemberCount,
  normalizeHomeserverUrl,
  runMatrixSync,
  sendMatrixMessage,
  setMatrixCredentials,
  type MatrixCredentials,
  type MatrixMessage,
} from "./matrix";

let cursor: string | null;
/** The stored credentials; the adapter reads this through `getChannelState`. */
let credentialsEnc: string | null;
/** The status last written, so the tests can check what the adapter said. */
let stateStatus: string | null;
let binding: { id: number; personaId: number; isActive: boolean } | null;

function message(overrides: Partial<MatrixMessage> = {}): MatrixMessage {
  return {
    roomId: "!abc:example.org",
    eventId: "$e1",
    senderId: "@bob:example.org",
    text: "在吗",
    ...overrides,
  };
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

describe("interpreting /sync", () => {
  it("takes text messages out of joined rooms and invites out of invites", () => {
    const result = interpretMatrixSync({
      next_batch: "s2",
      rooms: {
        join: {
          "!abc:example.org": {
            timeline: {
              events: [
                {
                  type: "m.room.message",
                  event_id: "$e1",
                  sender: "@bob:example.org",
                  content: { msgtype: "m.text", body: "在吗" },
                },
                {
                  type: "m.room.message",
                  event_id: "$e2",
                  sender: "@bob:example.org",
                  content: { msgtype: "m.image", body: "a picture" },
                },
                { type: "m.room.member", event_id: "$e3", sender: "@bob:example.org" },
              ],
            },
          },
        },
        invite: { "!new:example.org": {} },
      },
    });
    expect(result.nextBatch).toBe("s2");
    expect(result.messages).toEqual([
      { roomId: "!abc:example.org", eventId: "$e1", senderId: "@bob:example.org", text: "在吗" },
    ]);
    expect(result.invites).toEqual(["!new:example.org"]);
  });
});

describe("an unbound Matrix conversation", () => {
  it("only answers a bind attempt", async () => {
    const sent: string[] = [];
    await handleMatrixMessage({ userId: 1, message: message(), sendText: async (_r, t) => { sent.push(t); } });
    expect(sent).toEqual([]);
    expect(handleChannelChat).not.toHaveBeenCalled();

    await handleMatrixMessage({
      userId: 1,
      message: message({ text: "/bind 123456" }),
      sendText: async (_r, t) => { sent.push(t); },
    });
    expect(setChannelBindingPersona).toHaveBeenCalledWith(expect.objectContaining({
      channel: "matrix",
      targetId: "!abc:example.org",
    }));
    expect(sent.join("\n")).toContain("数字分身");
  });

  it("uses the code up after three wrong tries", async () => {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      await handleMatrixMessage({
        userId: 1,
        message: message({ text: "/bind 000000" }),
        sendText: async () => undefined,
      });
    }
    expect(JSON.parse(cursor ?? "{}").bindCode).toBeUndefined();
  });
});

describe("a bound Matrix conversation", () => {
  beforeEach(() => {
    binding = { id: 3, personaId: 7, isActive: true };
  });

  it("answers with the persona's reply", async () => {
    const sent: string[] = [];
    await handleMatrixMessage({ userId: 1, message: message(), sendText: async (_r, t) => { sent.push(t); } });
    expect(handleChannelChat).toHaveBeenCalledWith(expect.objectContaining({
      channel: "matrix",
      conversationKey: "!abc:example.org",
    }));
    expect(sent).toEqual(["在的呀"]);
  });

  it("says the message failed when the send does", async () => {
    const sent: string[] = [];
    await handleMatrixMessage({
      userId: 1,
      message: message(),
      sendText: async (_room, text) => {
        if (text === "在的呀") throw new Error("matrix is down");
        sent.push(text);
      },
    });
    expect(sent.join("\n")).toContain("消息没有发出去");
  });
});

describe("sending", () => {
  it("puts the message under an encoded room id with the token", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ event_id: "$x" }), { status: 200 }));
    await sendMatrixMessage(
      fetchMock as unknown as typeof fetch,
      { homeserverUrl: "https://matrix.example", accessToken: "syt_token" },
      "!abc:example.org",
      "在的呀",
    );
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    // `!` is a legal path character; the colon is what has to be encoded.
    expect(url).toContain("/_matrix/client/v3/rooms/!abc%3Aexample.org/send/m.room.message/");
    expect(init.method).toBe("PUT");
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer syt_token");
    expect(JSON.parse(String(init.body))).toEqual({ msgtype: "m.text", body: "在的呀" });
  });
});

describe("one-to-one rooms", () => {
  const credentials: MatrixCredentials = {
    homeserverUrl: "https://matrix.example.org",
    accessToken: "tok",
  };

  function membersResponse(keys: string[]): Response {
    return new Response(JSON.stringify({
      chunk: keys.map((key) => ({
        type: "m.room.member",
        state_key: key,
        content: { membership: "join" },
      })),
    }), { status: 200, headers: { "Content-Type": "application/json" } });
  }

  it("normalises a homeserver typed without a scheme", () => {
    expect(normalizeHomeserverUrl("matrix.example.org")).toBe("https://matrix.example.org");
    expect(normalizeHomeserverUrl("matrix.example.org/")).toBe("https://matrix.example.org");
    expect(normalizeHomeserverUrl("http://localhost:8008")).toBe("http://localhost:8008");
    expect(normalizeHomeserverUrl("")).toBe("");
  });

  it("counts the joined members of a room", async () => {
    const fetchImpl = vi.fn(async () => membersResponse(["@bot:example.org", "@bob:example.org"]));
    await expect(matrixRoomMemberCount(fetchImpl as never, credentials, "!abc:example.org")).resolves.toBe(2);
    expect(String((fetchImpl.mock.calls[0] as unknown[])[0])).toContain(
      "/_matrix/client/v3/rooms/!abc%3Aexample.org/members?membership=join",
    );
    await expect(
      matrixRoomMemberCount(vi.fn(async () => new Response("no", { status: 403 })) as never, credentials, "!r:x"),
    ).resolves.toBeNull();
  });

  it("treats only a room with exactly two members as a direct conversation", async () => {
    await expect(
      matrixRoomIsDirect(vi.fn(async () => membersResponse(["@bot:x", "@bob:x"])) as never, credentials, "!r:x"),
    ).resolves.toBe(true);
    await expect(
      matrixRoomIsDirect(
        vi.fn(async () => membersResponse(["@bot:x", "@bob:x", "@carol:x"])) as never,
        credentials,
        "!r:x",
      ),
    ).resolves.toBe(false);
  });

  it("drops a group room before the binding rule or a reply", async () => {
    binding = { id: 1, personaId: 7, isActive: true };
    const sent: string[] = [];
    const groupFetch = vi.fn(async () => membersResponse(["@bot:x", "@bob:x", "@carol:x"]));
    await handleMatrixInbound({
      userId: 1,
      message: message(),
      credentials,
      sendText: async (_room, text) => { sent.push(text); },
      fetchImpl: groupFetch as never,
    });
    expect(handleChannelChat).not.toHaveBeenCalled();
    expect(sent).toEqual([]);

    const directFetch = vi.fn(async () => membersResponse(["@bot:x", "@bob:x"]));
    await handleMatrixInbound({
      userId: 1,
      message: message(),
      credentials,
      sendText: async (_room, text) => { sent.push(text); },
      fetchImpl: directFetch as never,
    });
    expect(handleChannelChat).toHaveBeenCalledTimes(1);
    expect(sent).toEqual(["在的呀"]);
  });
});

describe("the sync loop", () => {
  it("keeps the cursor and skips its own events", async () => {
    const urls: string[] = [];
    const controller = new AbortController();
    const fetchMock = vi.fn(async (url: string) => {
      urls.push(String(url));
      if (urls.length === 1) {
        return new Response(JSON.stringify({
          next_batch: "s2",
          rooms: {
            join: {
              "!abc:example.org": {
                timeline: {
                  events: [
                    {
                      type: "m.room.message",
                      event_id: "$e1",
                      sender: "@bob:example.org",
                      content: { msgtype: "m.text", body: "在吗" },
                    },
                    {
                      type: "m.room.message",
                      event_id: "$e2",
                      sender: "@bot:example.org",
                      content: { msgtype: "m.text", body: "bot's own line" },
                    },
                  ],
                },
              },
            },
          },
        }), { status: 200 });
      }
      controller.abort();
      return new Response(JSON.stringify({ next_batch: "s3" }), { status: 200 });
    });
    const received: string[] = [];
    const synced: string[] = [];
    await runMatrixSync({
      credentials: { homeserverUrl: "https://matrix.example", accessToken: "token" },
      ownUserId: "@bot:example.org",
      signal: controller.signal,
      fetchImpl: fetchMock as unknown as typeof fetch,
      onMessage: async (event) => {
        received.push(event.text);
      },
      onSync: async (since) => {
        synced.push(since);
      },
    });
    expect(received).toEqual(["在吗"]);
    expect(synced).toEqual(["s2"]);
    expect(urls[1]).toContain("since=s2");
  });

  it("retries after a failed sync", async () => {
    const controller = new AbortController();
    const urls: string[] = [];
    let calls = 0;
    const fetchMock = vi.fn(async (url: string) => {
      calls += 1;
      urls.push(String(url));
      if (calls === 1) throw new Error("network");
      controller.abort();
      return new Response(JSON.stringify({ next_batch: "s2" }), { status: 200 });
    });
    const onError = vi.fn();
    await runMatrixSync({
      credentials: { homeserverUrl: "https://matrix.example", accessToken: "token" },
      ownUserId: "@bot:example.org",
      signal: controller.signal,
      fetchImpl: fetchMock as unknown as typeof fetch,
      onMessage: async () => undefined,
      onError,
    });
    expect(onError).toHaveBeenCalled();
    expect(calls).toBe(2);
    expect(urls[0]).not.toContain("since=");
  }, 10_000);
});

describe("the Matrix adapter", () => {
  const HOMESERVER = "https://matrix.example.org";

  function countingFetch() {
    const syncCalls: string[] = [];
    const fetchImpl = vi.fn((input: unknown, init?: { signal?: AbortSignal }) => {
      const url = String(input);
      if (url.endsWith("/account/whoami")) {
        return Promise.resolve(new Response(JSON.stringify({ user_id: "@bot:example.org" }), {
          status: 200,
        }));
      }
      syncCalls.push(url);
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
      });
    });
    return { fetchImpl, syncCalls };
  }

  it("syncs once when start is called twice", async () => {
    await setMatrixCredentials(1, { homeserverUrl: HOMESERVER, accessToken: "token" });
    const { fetchImpl, syncCalls } = countingFetch();
    vi.stubGlobal("fetch", fetchImpl);

    await Promise.all([matrixAdapter.start(1, "zh"), matrixAdapter.start(1, "zh")]);
    // The second setup must replace the first instead of leaving a second
    // sync loop running: Matrix would deliver every event twice.
    expect(syncCalls.filter((url) => url.includes("/sync"))).toHaveLength(1);
    await matrixAdapter.stop(1);
    expect(stateStatus).toBe("stopped");
  });

  it("does not sync when stop is pressed while it is starting", async () => {
    await setMatrixCredentials(1, { homeserverUrl: HOMESERVER, accessToken: "token" });
    const { fetchImpl, syncCalls } = countingFetch();
    vi.stubGlobal("fetch", fetchImpl);

    const starting = matrixAdapter.start(1, "zh");
    await matrixAdapter.stop(1);
    await starting.catch(() => undefined);
    expect(syncCalls).toHaveLength(0);
    expect(stateStatus).toBe("stopped");
  });
});
