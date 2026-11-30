import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TrpcContext } from "./_core/context";
import { rehearsalActGuard, rehearsalRetryInstruction } from "@shared/rehearsal";

/**
 * The rehearsal cards' own words (C3.2 round 12).
 *
 * Round 11 accepted the room's transport but not its cards: the "应一声"
 * card was 「嗯，收到。都过去了，莫再想了哈」 (陆沉's 「收到」, two
 * sentences, comfort boilerplate), and the "说安排" cards carried no
 * arrangement — they were the answer card reworded. The route now sends a
 * per-act guard with the rehearsal prompt and checks the line it gets back:
 * a stock acknowledgement or an arrangement-less "说安排" is retried once,
 * then dropped rather than shown. Cards within one room are compared, and a
 * near-duplicate is dropped, so a room can honestly come back with fewer
 * cards.
 */

const dbMocks = vi.hoisted(() => ({
  getPersonaById: vi.fn(),
  createRehearsal: vi.fn(),
  countRehearsalsSince: vi.fn(),
  listRehearsals: vi.fn(),
  getRehearsalById: vi.fn(),
  setRehearsalOutboundLetter: vi.fn(),
  deleteRehearsal: vi.fn(),
  createOutboundLetter: vi.fn(),
}));

vi.mock("./db", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getPersonaById: (...a: unknown[]) => dbMocks.getPersonaById(...a),
  createRehearsal: (...a: unknown[]) => dbMocks.createRehearsal(...a),
  countRehearsalsSince: (...a: unknown[]) => dbMocks.countRehearsalsSince(...a),
  listRehearsals: (...a: unknown[]) => dbMocks.listRehearsals(...a),
  getRehearsalById: (...a: unknown[]) => dbMocks.getRehearsalById(...a),
  setRehearsalOutboundLetter: (...a: unknown[]) => dbMocks.setRehearsalOutboundLetter(...a),
  deleteRehearsal: (...a: unknown[]) => dbMocks.deleteRehearsal(...a),
  createOutboundLetter: (...a: unknown[]) => dbMocks.createOutboundLetter(...a),
}));

const planTurn = vi.hoisted(() => vi.fn());
const executePlan = vi.hoisted(() => vi.fn());
vi.mock("./chat/generate", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  planTurn: (...a: unknown[]) => planTurn(...a),
  executePlan: (...a: unknown[]) => executePlan(...a),
}));

vi.mock("./chat/retrieval", () => ({
  retrieveMemories: async () => [],
}));

vi.mock("./llm/user-provider", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  resolveProviderForUser: async () => ({
    name: "test",
    isConfigured: () => true,
    invoke: async () => "",
  }),
}));

import { rateLimiter } from "./_core/rate-limit";
import { appRouter } from "./routers";

function ctxFor(userId: number): TrpcContext {
  return {
    user: {
      id: userId,
      username: `user-${userId}`,
      passwordHash: null,
      openId: null,
      email: null,
      loginMethod: "local",
      role: "user",
      tokenVersion: 0,
      createdAt: new Date(),
      updatedAt: new Date(),
      lastSignedIn: new Date(),
      name: "阿树",
      timezone: "Asia/Shanghai",
      locale: "zh",
    },
    locale: "zh",
    req: { headers: {}, socket: { remoteAddress: "127.0.0.1" } } as TrpcContext["req"],
    res: { cookie: () => {}, clearCookie: () => {} } as unknown as TrpcContext["res"],
  } as unknown as TrpcContext;
}

/** A persona whose stored words are 阿哲's own (the review's persona 1). */
const azheLexicon = [
  { id: "l1", term: "宝宝", gloss: "昵称", who: "them", count: 257, evidence: [], source: "auto", verified: false },
  { id: "l2", term: "要得", gloss: "方言式回应", who: "them", count: 184, evidence: [], source: "auto", verified: false },
  { id: "l3", term: "莫得事", gloss: "安慰对方说没事", who: "them", count: 93, evidence: [], source: "auto", verified: false },
];

function personaWith(actProfile: Record<string, number>, extra: Record<string, unknown> = {}) {
  return {
    id: 5,
    userId: 1,
    name: "小满",
    emotionalState: "warm",
    timezone: "Asia/Shanghai",
    personaData: {
      lexicon: azheLexicon,
      actProfile: {
        samples: 100,
        unconditional: actProfile,
        buckets: [],
      },
      ...extra,
    },
  };
}

/** executePlan that yields the next text of the list for each model call. */
function finalPlan(texts: string[]) {
  let index = 0;
  executePlan.mockImplementation(async function* () {
    const text = texts[Math.min(index, texts.length - 1)];
    index += 1;
    yield { type: "final", text, projection: [] };
  });
}

function variantsOf(result: unknown): Array<{ act: string; text: string | null; silent: boolean }> {
  return (result as { variants?: Array<{ act: string; text: string | null; silent: boolean }> })
    .variants ?? [];
}

describe("rehearsal cards (C3.2 round 12)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    rateLimiter.reset?.();
    dbMocks.getPersonaById.mockResolvedValue(personaWith({ acknowledge: 50, comfort: 30, silence: 10, tease: 10 }));
    dbMocks.countRehearsalsSince.mockResolvedValue(0);
    dbMocks.createRehearsal.mockResolvedValue(11);
    planTurn.mockImplementation(async () => ({
      kind: "model",
      sampledAct: "acknowledge",
      messages: [],
      layersUsed: [],
      exemplarIds: [],
      seedRecordIds: [],
    }));
    finalPlan(["我会有点意外。", "别想那么多嘛。"]);
  });

  it("sends the act's own guard with every rehearsal prompt", async () => {
    // The first attempt must already know what this act is, in this
    // person's voice — the round-11 card came from an instruction that
    // handed the model 陆沉's vocabulary and a comfort essay's shape.
    await appRouter.createCaller(ctxFor(1)).rehearsal.run({ personaId: 5, line: "对不起 那天我不该那样说" });

    const first = planTurn.mock.calls[0]![0] as Record<string, any>;
    expect(first.forcedAct).toBe("acknowledge");
    expect(first.sceneOverlay).toBe(rehearsalActGuard("acknowledge", "小满", "zh"));
    expect(first.sceneOverlay).not.toContain("收到");
    // The other card's guard is about its own act, not this one.
    const second = planTurn.mock.calls[1]![0] as Record<string, any>;
    expect(second.forcedAct).toBe("comfort");
    expect(second.sceneOverlay).toBe(rehearsalActGuard("comfort", "小满", "zh"));
  });

  it("asks again when the acknowledge card is boilerplate, and keeps the good one", async () => {
    dbMocks.getPersonaById.mockResolvedValue(personaWith({ acknowledge: 100 }));
    finalPlan(["嗯，收到。都过去了，莫再想了哈", "要得"]);

    const result = await appRouter
      .createCaller(ctxFor(1))
      .rehearsal.run({ personaId: 5, line: "对不起 那天我不该那样说" });

    expect(planTurn).toHaveBeenCalledTimes(2);
    expect(variantsOf(result)).toHaveLength(1);
    expect(variantsOf(result)[0]).toMatchObject({ act: "acknowledge", text: "要得" });
    const retry = planTurn.mock.calls[1]![0] as Record<string, any>;
    expect(retry.sceneOverlay).toContain(rehearsalRetryInstruction("acknowledge", "zh"));
  });

  it("drops an acknowledge card that stays boilerplate after the retry", async () => {
    // A card is practice material, not a promise: better to show no card
    // than a line the person would not have said.
    dbMocks.getPersonaById.mockResolvedValue(personaWith({ acknowledge: 100 }));
    finalPlan(["嗯，收到。都过去了，莫再想了哈"]);

    const result = await appRouter
      .createCaller(ctxFor(1))
      .rehearsal.run({ personaId: 5, line: "对不起 那天我不该那样说" });

    expect(planTurn).toHaveBeenCalledTimes(2);
    expect(variantsOf(result)).toHaveLength(0);
    expect(dbMocks.createRehearsal).toHaveBeenCalledWith(
      expect.objectContaining({ result: { mode: "variants", variants: [] } }),
    );
  });

  it("does not ban a word the persona's own record uses", async () => {
    // 「收到」 is another persona's word for 阿哲, but a persona whose own
    // mined words include it may say it.
    dbMocks.getPersonaById.mockResolvedValue(personaWith(
      { acknowledge: 100 },
      {
        lexicon: [
          { id: "l1", term: "收到", gloss: "应一声", who: "them", count: 9, evidence: [], source: "auto", verified: false },
        ],
      },
    ));
    finalPlan(["收到"]);

    const result = await appRouter
      .createCaller(ctxFor(1))
      .rehearsal.run({ personaId: 5, line: "对不起 那天我不该那样说" });

    expect(planTurn).toHaveBeenCalledTimes(1);
    expect(variantsOf(result)).toHaveLength(1);
    expect(variantsOf(result)[0].text).toBe("收到");
  });

  it("asks again for a logistics card with no arrangement, and keeps the arranged retry", async () => {
    dbMocks.getPersonaById.mockResolvedValue(personaWith({ logistics: 100 }));
    finalPlan(["莫说对不起嘛，宝宝", "明天下午三点楼下等你，宝宝"]);

    const result = await appRouter
      .createCaller(ctxFor(1))
      .rehearsal.run({ personaId: 5, line: "对不起 那天我不该那样说" });

    expect(planTurn).toHaveBeenCalledTimes(2);
    expect(variantsOf(result)).toHaveLength(1);
    expect(variantsOf(result)[0]).toMatchObject({
      act: "logistics",
      text: "明天下午三点楼下等你，宝宝",
    });
    const retry = planTurn.mock.calls[1]![0] as Record<string, any>;
    expect(retry.sceneOverlay).toContain(rehearsalRetryInstruction("logistics", "zh"));
  });

  it("does not offer a logistics card that never names an arrangement", async () => {
    // The round-11 review's two 「说安排」 cards: 「莫说对不起嘛，宝宝」 and
    // 「莫慌咯宝宝，我也有这种感觉」. Neither is an arrangement, so neither
    // card is offered.
    dbMocks.getPersonaById.mockResolvedValue(personaWith({ logistics: 100 }));
    finalPlan(["莫说对不起嘛，宝宝", "莫慌咯宝宝，我也有这种感觉"]);

    const result = await appRouter
      .createCaller(ctxFor(1))
      .rehearsal.run({ personaId: 5, line: "对不起 那天我不该那样说" });

    expect(planTurn).toHaveBeenCalledTimes(2);
    expect(variantsOf(result)).toHaveLength(0);
  });

  it("drops a near-duplicate card in the same room and reports fewer cards", async () => {
    // The answer card and the "说安排" card used to be the same sentence
    // with one word swapped. Answer 0.6, logistics 0.3, acknowledge 0.1:
    // both answer and logistics carry the same arrangement, so the layout
    // stays; the duplicate logistics card goes.
    dbMocks.getPersonaById.mockResolvedValue(
      personaWith({ answer: 60, logistics: 30, acknowledge: 10 }),
    );
    finalPlan([
      "明天下午我过去接你哈，宝宝",
      "明天下午我过去接你嘛，宝宝",
      "嗯",
    ]);

    const result = await appRouter
      .createCaller(ctxFor(1))
      .rehearsal.run({ personaId: 5, line: "对不起 那天我不该那样说" });

    expect(planTurn).toHaveBeenCalledTimes(3);
    expect(variantsOf(result).map((variant) => variant.act)).toEqual(["answer", "acknowledge"]);
  });
});
