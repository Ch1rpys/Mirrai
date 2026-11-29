import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The session fixture the closing layer needs on the evaluation path.
 *
 * `closingForTurn` reads the session start from `messages` — the app's
 * own conversation table. An evaluation database holds no conversation:
 * the cases are cut from imported records and replayed, so
 * `db.getSessionStartAt()` returned null and the closing layer returned
 * before it could decide anything. Both arms of every earlier closing
 * comparison were run with the layer silent (bfix1 §8: 0/12 active on
 * the stock path).
 *
 * The fixture writes one assistant line at a timestamp before the
 * held-out window, through the production `createMessage` path, and
 * removes it afterwards. These tests pin the three properties that
 * matter: a seeded session makes the layer active, no session keeps it
 * inactive as before, and a real conversation still drives it without
 * the fixture.
 */

type StoredMessage = {
  id: number;
  personaId: number;
  userId: number;
  role: string;
  content: string;
  createdAt: Date;
  metadata?: unknown;
};

const store: StoredMessage[] = [];
let nextId = 1;

const createMessage = vi.fn(
  async (data: Omit<StoredMessage, "id" | "metadata"> & { metadata?: unknown }) => {
    const id = nextId++;
    store.push({ id, ...data });
    return id;
  },
);

const purgeMessage = vi.fn(
  async (messageId: number, userId: number, personaId?: number) => {
    const at = store.findIndex(
      (row) =>
        row.id === messageId &&
        row.userId === userId &&
        (personaId === undefined || row.personaId === personaId),
    );
    if (at === -1) return false;
    store.splice(at, 1);
    return true;
  },
);

/**
 * The production session ruler, over the fixture store.
 *
 * It is the same arithmetic `db.getSessionStartAt` uses (newest 200
 * rows, walk back while the gap to the previous line is at most half an
 * hour) so a plan sees the store the way it would see Postgres.
 */
const getSessionStartAt = vi.fn(
  async (personaId: number, userId: number): Promise<Date | null> => {
    const rows = store
      .filter((row) => row.personaId === personaId && row.userId === userId)
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
      .slice(0, 200);
    if (rows.length === 0) return null;
    let oldest = rows[0]!.createdAt;
    for (let i = 1; i < rows.length; i++) {
      const gap = rows[i - 1]!.createdAt.getTime() - rows[i]!.createdAt.getTime();
      if (gap > 30 * 60 * 1000) break;
      oldest = rows[i]!.createdAt;
    }
    return oldest;
  },
);

const getMessagesSince = vi.fn(
  async (personaId: number, userId: number, since: Date) =>
    store.filter(
      (row) =>
        row.personaId === personaId &&
        row.userId === userId &&
        row.createdAt.getTime() >= since.getTime(),
    ),
);

vi.mock("../db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../db")>();
  return {
    ...actual,
    createMessage: (...a: unknown[]) => createMessage(...(a as Parameters<typeof createMessage>)),
    purgeMessage: (...a: unknown[]) => purgeMessage(...(a as Parameters<typeof purgeMessage>)),
    getSessionStartAt: (...a: unknown[]) =>
      getSessionStartAt(...(a as Parameters<typeof getSessionStartAt>)),
    getMessagesSince: (...a: unknown[]) =>
      getMessagesSince(...(a as Parameters<typeof getMessagesSince>)),
  };
});

const invokeWithProvider = vi.fn();

vi.mock("../llm", () => ({
  llmService: {
    invoke: vi.fn(),
    invokeWithProvider: (...a: unknown[]) => invokeWithProvider(...a),
    streamWithProvider: vi.fn(),
  },
}));

vi.mock("../llm/user-provider", () => ({
  resolveProviderForUser: async () => null,
  resolveProviderForPurpose: async () => null,
  resolveProviderForPurposeWithOwnership: async () => ({ provider: null, owned: false }),
}));

vi.mock("../_core/emotion", () => ({
  inferEmotionalState: vi.fn(async () => ({ state: "warm", source: "heuristic" })),
}));

vi.mock("./embeddings", () => ({
  embedTexts: vi.fn().mockResolvedValue(null),
  retrieveExemplarsWithEmbed: vi.fn().mockResolvedValue([]),
}));

/**
 * The prompt itself is not what this file measures.
 *
 * `plan.layersUsed` is decided before the prompt is rendered, and the
 * prompt builder is covered by its own tests. Rendering it here would
 * only drag the whole prompt data path into a test about a timestamp.
 */
vi.mock("../chat/prompt", () => ({
  buildPromptForPersona: async () => "【系统】",
  buildPromptBundleForPersona: async () => ({ prompt: "【系统】", cacheBreak: false }),
  renderContrastPairs: () => "",
}));

import {
  EVAL_SESSION_FIXTURE_CONTENT,
  evalSessionStartForCases,
  runEval,
  withEvalSessionFixture,
} from "./run";
import type { EvalCaseData } from "./dataset";

const FIRST_CASE_AT = new Date("2026-11-01T04:00:00.000Z");
const SECOND_CASE_AT = new Date("2026-11-01T04:30:00.000Z");
const P90_MIN = 40;
const HEADROOM_MIN = 30;

function persona(sessions = true): Record<string, unknown> {
  return {
    id: 1,
    userId: 1,
    name: "小A",
    emotionalState: "warm",
    timezone: "Asia/Shanghai",
    relationshipDesc: "前女友",
    togetherFrom: "2021-06-15",
    togetherTo: null,
    personaData: { personality: "温柔", speakingStyle: "短句" },
    ...(sessions
      ? {
          styleProfile: {
            version: 1,
            measuredAt: "2026-10-01T00:00:00.000Z",
            recordsVersion: "40:40",
            sessions: {
              scenes: 30,
              lengthMin: { median: 12, p90: P90_MIN },
              closeByThemRate: 0.8,
              closers: [
                { text: "晚安", n: 20 },
                { text: "睡啦", n: 8 },
              ],
            },
          },
        }
      : {}),
  };
}

function cases(): EvalCaseData[] {
  return [
    {
      context: [
        { role: "user", content: "在吗", timestamp: null },
        { role: "assistant", content: "在的", timestamp: null },
      ],
      expected: { role: "assistant", content: "嗯嗯", timestamp: FIRST_CASE_AT },
      expectedState: null,
    },
    {
      context: [
        { role: "user", content: "今天好累", timestamp: null },
        { role: "assistant", content: "怎么了", timestamp: null },
      ],
      expected: { role: "assistant", content: "早点睡", timestamp: SECOND_CASE_AT },
      expectedState: null,
    },
  ];
}

function stubProvider() {
  return {
    name: "test",
    isConfigured: () => true,
    invoke: (...a: unknown[]) => invokeWithProvider(...a),
  };
}

beforeEach(() => {
  store.length = 0;
  nextId = 1;
  createMessage.mockClear();
  purgeMessage.mockClear();
  getSessionStartAt.mockClear();
  getMessagesSince.mockClear();
  invokeWithProvider.mockReset();
  invokeWithProvider.mockResolvedValue("嗯嗯");
});

describe("the session fixture", () => {
  it("starts before the earliest held-out turn, past the persona's p90", () => {
    const start = evalSessionStartForCases({
      persona: persona() as never,
      cases: cases(),
    });
    expect(start).not.toBeNull();
    const expected =
      FIRST_CASE_AT.getTime() -
      (Math.max(P90_MIN, 45) + HEADROOM_MIN) * 60_000;
    expect(start!.getTime()).toBe(expected);
  });

  it("has no start to offer a persona whose sessions were never measured", () => {
    expect(
      evalSessionStartForCases({ persona: persona(false) as never, cases: cases() }),
    ).toBeNull();
  });
});

describe("measuring the closing layer on the evaluation path", () => {
  it("activates the closing layer when a session fixture is asked for", async () => {
    const startedAt = evalSessionStartForCases({
      persona: persona() as never,
      cases: cases(),
    })!;
    const metrics = await withEvalSessionFixture(
      { personaId: 1, userId: 1, startedAt },
      () =>
        runEval({
          persona: persona() as never,
          userId: 1,
          cases: cases(),
          trainingTexts: ["嗯嗯", "早点睡"],
          provider: stubProvider() as never,
          rerank: false,
        }),
    );

    expect(metrics.cases).toBe(2);
    expect(metrics.layersUsed).toContain("closing");

    // Written through the production path at the computed start ...
    expect(createMessage).toHaveBeenCalledTimes(1);
    const written = createMessage.mock.calls[0]![0] as {
      personaId: number;
      userId: number;
      role: string;
      content: string;
      createdAt: Date;
    };
    expect(written.personaId).toBe(1);
    expect(written.userId).toBe(1);
    expect(written.role).toBe("assistant");
    expect(written.content).toBe(EVAL_SESSION_FIXTURE_CONTENT);
    expect(written.createdAt.getTime()).toBe(
      FIRST_CASE_AT.getTime() - (Math.max(P90_MIN, 45) + HEADROOM_MIN) * 60_000,
    );

    // ... and removed again, so the fixture cannot leak into the next run.
    expect(purgeMessage).toHaveBeenCalledTimes(1);
    expect(store).toHaveLength(0);
  });

  it("leaves the layer inactive when the run asks for no fixture", async () => {
    const metrics = await runEval({
      persona: persona() as never,
      userId: 1,
      cases: cases(),
      trainingTexts: ["嗯嗯", "早点睡"],
      provider: stubProvider() as never,
      rerank: false,
    });

    expect(metrics.cases).toBe(2);
    expect(metrics.layersUsed).not.toContain("closing");
    expect(createMessage).not.toHaveBeenCalled();
    expect(purgeMessage).not.toHaveBeenCalled();
  });

  it("still honours a real conversation, so production behaviour is unchanged", async () => {
    // A live database with chat history: no fixture needed, no fixture written.
    store.push({
      id: nextId++,
      personaId: 1,
      userId: 1,
      role: "assistant",
      content: "我在",
      createdAt: new Date(FIRST_CASE_AT.getTime() - 90 * 60_000),
    });

    const metrics = await runEval({
      persona: persona() as never,
      userId: 1,
      cases: cases(),
      trainingTexts: ["嗯嗯", "早点睡"],
      provider: stubProvider() as never,
      rerank: false,
    });

    expect(metrics.layersUsed).toContain("closing");
    expect(createMessage).not.toHaveBeenCalled();
    expect(purgeMessage).not.toHaveBeenCalled();
    expect(store).toHaveLength(1);
  });
});
