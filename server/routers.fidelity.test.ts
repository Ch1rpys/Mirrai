import { describe, expect, it, vi, beforeEach } from "vitest";

/**
 * The new endpoints, and who is allowed to reach them.
 *
 * These are the procedures that let a user read a persona's rules, its
 * timing, its measurements — and its own words that were only ever said
 * to the persona. Every one of them touches private data, so the
 * ownership check is not a detail: it is the whole reason the endpoint
 * exists in a safe form.
 *
 * The tests below are mostly about the refusal. A feature that leaks
 * somebody else's letters is worse than a feature that does not exist.
 */

const getPersonaById = vi.fn();
const updatePersona = vi.fn();
const getCollectedMessagesForPersona = vi.fn();
const getEvalCases = vi.fn();
const saveEvalCases = vi.fn();
const saveEvalRun = vi.fn();
const getLatestEvalRun = vi.fn();
const getLatestPersonaVersion = vi.fn();
const setPersonaVersionEvalRun = vi.fn();
const getOutboundLetters = vi.fn();
const createOutboundLetter = vi.fn();
const setOutboundLetterStatus = vi.fn();
const updateOutboundLetterText = vi.fn();
const markOutboundLetterStaleNotified = vi.fn();
const restoreOutboundLetter = vi.fn();
const getPersonaBehaviorProfile = vi.fn();
const setPersonaBehaviorProfile = vi.fn();
const getMessagesByPersonaId = vi.fn();
const getMessagesByPersonaIdPaged = vi.fn();
const listDistillationCards = vi.fn();
const iterateRecords = vi.fn();
const invoke = vi.fn();

vi.mock("./db", () => ({
  getPersonaById: (...a: unknown[]) => getPersonaById(...a),
  updatePersona: (...a: unknown[]) => updatePersona(...a),
  getCollectedMessagesForPersona: (...a: unknown[]) => getCollectedMessagesForPersona(...a),
  getEvalCases: (...a: unknown[]) => getEvalCases(...a),
  saveEvalCases: (...a: unknown[]) => saveEvalCases(...a),
  saveEvalRun: (...a: unknown[]) => saveEvalRun(...a),
  getLatestEvalRun: (...a: unknown[]) => getLatestEvalRun(...a),
  getLatestPersonaVersion: (...a: unknown[]) => getLatestPersonaVersion(...a),
  setPersonaVersionEvalRun: (...a: unknown[]) => setPersonaVersionEvalRun(...a),
  getOutboundLetters: (...a: unknown[]) => getOutboundLetters(...a),
  getPersonaSettings: vi.fn().mockResolvedValue(null),
  setPersonaSettings: vi.fn().mockResolvedValue(true),
  getOutboundLetterById: vi.fn().mockResolvedValue(null),
  setOutboundLetterOutcome: vi.fn().mockResolvedValue(true),
  createRelationshipEvent: vi.fn().mockResolvedValue({ id: 1 }),
  createOutboundLetter: (...a: unknown[]) => createOutboundLetter(...a),
  setOutboundLetterStatus: (...a: unknown[]) => setOutboundLetterStatus(...a),
  updateOutboundLetterText: (...a: unknown[]) => updateOutboundLetterText(...a),
  markOutboundLetterStaleNotified: (...a: unknown[]) => markOutboundLetterStaleNotified(...a),
  restoreOutboundLetter: (...a: unknown[]) => restoreOutboundLetter(...a),
  getPersonaBehaviorProfile: (...a: unknown[]) => getPersonaBehaviorProfile(...a),
  setPersonaBehaviorProfile: (...a: unknown[]) => setPersonaBehaviorProfile(...a),
  getMessagesByPersonaId: (...a: unknown[]) => getMessagesByPersonaId(...a),
  getMessagesByPersonaIdPaged: (...a: unknown[]) => getMessagesByPersonaIdPaged(...a),
  listDistillationCards: (...a: unknown[]) => listDistillationCards(...a),
  iterateRecords: (...a: unknown[]) => iterateRecords(...a),
  listFidelityRewritePairs: vi.fn().mockResolvedValue([]),
  setFidelityFeedbackRewrite: vi.fn(),
  createFidelityFeedback: vi.fn().mockResolvedValue({ id: 1 }),
  getMessageById: vi.fn().mockResolvedValue({ id: 9, content: "你好吗" }),
  getLatestChatSummary: vi.fn().mockResolvedValue(null),
  getUserById: vi.fn().mockResolvedValue({ id: 1, name: "测试" }),
  getRecentUserMood: vi.fn().mockResolvedValue(null),
  getRelationshipEvents: vi.fn().mockResolvedValue([]),
  retrieveMemories: vi.fn().mockResolvedValue([]),
  getDefaultLlmConfig: vi.fn().mockResolvedValue(null),
}));

vi.mock("./llm", () => ({
  llmService: {
    invoke: (...a: unknown[]) => invoke(...a),
    invokeWithProvider: (...a: unknown[]) => invoke(...a),
  },
}));

vi.mock("./llm/user-provider", () => ({
  resolveProviderForUser: async () => ({
    name: "test",
    isConfigured: () => true,
    invoke: (...a: unknown[]) => invoke(...a),
  }),
  resolveProviderForPurpose: async () => ({
    name: "test",
    isConfigured: () => true,
    invoke: (...a: unknown[]) => invoke(...a),
  }),
  resolveProviderForPurposeWithOwnership: async () => ({
    provider: undefined,
    owned: false,
  }),
  /**
   * The ownership matters: the environment-configured provider is the
   * operator's account, and it may only be used when the user has no
   * provider of their own. A provider that came back is the user's own.
   */
  resolveProviderForUserWithOwnership: async () => ({
    provider: undefined,
    owned: false,
  }),
}));

import { appRouter } from "./routers";
import type { TrpcContext } from "./_core/context";

function makeCtx(userId = 1): TrpcContext {
  return {
    user: {
      id: userId,
      username: "test-user",
      passwordHash: null,
      openId: "test-open-id",
      email: "test@example.com",
      name: "Test User",
      loginMethod: "local",
      role: "user",
      tokenVersion: 0,
      graduationMode: "suggest",
      timezone: null,
      budget: null,
    backupSettings: null,
    lockPinHash: null,
    lockSettings: null,
    encryption: null,
    features: null,
    voiceConfig: null,
      locale: "zh",
      addressStyle: null,
      boundaries: null,
      trajectoryAssessment: "auto",
      createdAt: new Date(),
      updatedAt: new Date(),
      lastSignedIn: new Date(),
    },
    locale: "zh",
    req: { protocol: "https", headers: {} } as TrpcContext["req"],
    res: { clearCookie: vi.fn() } as unknown as TrpcContext["res"],
  };
}

/** A persona that belongs to user 1. */
function persona(overrides: Record<string, unknown> = {}) {
  return {
    id: 1,
    userId: 1,
    name: "小A",
    relationshipDesc: null,
    togetherFrom: null,
    togetherTo: null,
    personaData: {
      personality: "温柔",
      speakingStyle: "短句",
      microRules: [
        {
          id: "r1",
          trigger: ["随便你"],
          meaning: "她真的生气了",
          rendering: "更短、更冷",
          confidence: 1,
          source: "manual",
          verified: true,
          evidence: [],
        },
      ],
      imperfectionProfile: [{ state: "distant", deviations: ["极短句"] }],
    },
    analysisStatus: "ready",
    analysisProgress: 100,
    emotionalState: "warm",
    timezone: "Asia/Shanghai",
    ...overrides,
  } as any;
}

beforeEach(() => {
  for (const fn of [
    getPersonaById,
    updatePersona,
    getCollectedMessagesForPersona,
    getEvalCases,
    saveEvalCases,
    saveEvalRun,
    getLatestEvalRun,
    getLatestPersonaVersion,
    setPersonaVersionEvalRun,
    getOutboundLetters,
    createOutboundLetter,
    setOutboundLetterStatus,
    updateOutboundLetterText,
    markOutboundLetterStaleNotified,
    restoreOutboundLetter,
    getPersonaBehaviorProfile,
    setPersonaBehaviorProfile,
    getMessagesByPersonaId,
    listDistillationCards,
    iterateRecords,
    invoke,
  ]) {
    fn.mockReset();
  }
  getPersonaById.mockResolvedValue(persona());
  updatePersona.mockResolvedValue(undefined);
  getCollectedMessagesForPersona.mockResolvedValue([]);
  getEvalCases.mockResolvedValue([]);
  // The real helper returns how many cases it stored.
  saveEvalCases.mockImplementation(
    async (_personaId: number, _userId: number, cases: unknown[]) => cases.length,
  );
  saveEvalRun.mockResolvedValue(1);
  getLatestEvalRun.mockResolvedValue(null);
  getLatestPersonaVersion.mockResolvedValue(undefined);
  setPersonaVersionEvalRun.mockResolvedValue(false);
  getOutboundLetters.mockResolvedValue([]);
  createOutboundLetter.mockResolvedValue(1);
  setOutboundLetterStatus.mockResolvedValue(true);
  updateOutboundLetterText.mockResolvedValue(true);
  markOutboundLetterStaleNotified.mockResolvedValue(true);
  restoreOutboundLetter.mockResolvedValue(true);
  getPersonaBehaviorProfile.mockResolvedValue(null);
  getMessagesByPersonaId.mockResolvedValue([]);
  getMessagesByPersonaIdPaged.mockResolvedValue([]);
  listDistillationCards.mockResolvedValue([]);
  iterateRecords.mockImplementation(async function* () {});
  invoke.mockResolvedValue("嗯嗯");
});

describe("the rules", () => {
  it("reads the rules of a persona the user owns", async () => {
    const caller = appRouter.createCaller(makeCtx());
    const result = await caller.microRule.list({ personaId: 1 });
    expect(result.rules).toHaveLength(1);
    expect(result.rules[0].trigger).toEqual(["随便你"]);
  });

  it("refuses a persona the user does not own", async () => {
    getPersonaById.mockResolvedValue(null);
    const caller = appRouter.createCaller(makeCtx());
    await expect(caller.microRule.list({ personaId: 1 })).rejects.toThrow();
  });

  it("mines new candidates from the records", async () => {
    // Two of her lines that differ by one character — the smallest
    // contrast there is, and the one a paragraph cannot carry.
    getCollectedMessagesForPersona.mockResolvedValue([
      { id: 1, role: "assistant", content: "随便你", timestamp: new Date("2025-03-01T12:00:00Z") },
      { id: 2, role: "assistant", content: "随便", timestamp: new Date("2025-03-01T12:10:00Z") },
    ]);
    invoke.mockResolvedValue(
      JSON.stringify({
        rules: [
          {
            trigger: ["随便"],
            meaning: "她真的生气了",
            rendering: "更短、更冷",
            evidence: [{ snippet: "随便", at: "2025-03-01" }],
          },
        ],
      }),
    );
    const caller = appRouter.createCaller(makeCtx());
    const result = await caller.microRule.mine({ personaId: 1, locale: "zh" });
    expect(result.rules.length).toBeGreaterThan(0);
    // A mined rule is a candidate: it does not take effect until the
    // user has looked at it.
    expect(result.rules[0].verified).toBe(false);
  });

  it("writes the rules into the persona's own data", async () => {
    const caller = appRouter.createCaller(makeCtx());
    await caller.microRule.save({
      personaId: 1,
      rules: [
        {
          trigger: ["嗯"],
          meaning: "在听",
          rendering: "回一个嗯",
          confidence: 1,
          source: "manual",
          verified: true,
          evidence: [],
        },
      ],
    });
    expect(updatePersona).toHaveBeenCalled();
    const written = (updatePersona.mock.calls[0][2] as any).personaData;
    expect(written.microRules).toHaveLength(1);
    // The rest of the persona is not disturbed.
    expect(written.personality).toBe("温柔");
  });

  it("replaces the rules rather than merging them", async () => {
    const caller = appRouter.createCaller(makeCtx());
    await caller.microRule.save({ personaId: 1, rules: [] });
    const written = (updatePersona.mock.calls[0][2] as any).personaData;
    expect(written.microRules).toEqual([]);
  });
});

describe("the per-state imperfection", () => {
  it("shows the stored profile and the complete picture", async () => {
    const caller = appRouter.createCaller(makeCtx());
    const result = await caller.imperfection.get({ personaId: 1, locale: "zh" });
    expect(result.stored).toHaveLength(1);
    // The merged view is complete, so the user sees all six states.
    expect(result.merged).toHaveLength(6);
  });

  it("returns the counted drafts with the records they came from", async () => {
    getPersonaById.mockResolvedValue(
      persona({
        styleProfile: {
          version: 1,
          measuredAt: "2026-01-01T00:00:00.000Z",
          recordsVersion: "10:10",
          imperfectionDrafts: {
            distant: [{ text: "话很短，通常不超过 2 个字", evidence: [11, 12, 13] }],
          },
        },
      }),
    );
    const caller = appRouter.createCaller(makeCtx());
    const result = await caller.imperfection.get({ personaId: 1, locale: "zh" });
    expect(result.drafts.distant).toEqual([
      { text: "话很短，通常不超过 2 个字", evidence: [11, 12, 13] },
    ]);
  });

  it("writes it back", async () => {
    const caller = appRouter.createCaller(makeCtx());
    await caller.imperfection.save({
      personaId: 1,
      profile: [{ state: "distant", deviations: ["极短句"] }],
    });
    const written = (updatePersona.mock.calls[0][2] as any).personaData;
    expect(written.imperfectionProfile).toHaveLength(1);
  });

  it("refuses a persona the user does not own", async () => {
    getPersonaById.mockResolvedValue(null);
    const caller = appRouter.createCaller(makeCtx());
    await expect(
      caller.imperfection.save({ personaId: 1, profile: [] }),
    ).rejects.toThrow();
  });
});

describe("the behaviour profile", () => {
  it("reads it", async () => {
    getPersonaBehaviorProfile.mockResolvedValue({
      replyGapMedianSec: 45,
      replyGapLogSigma: 0.6,
      burstSizes: [1],
      proactiveRate: 0.1,
      activeHours: [9],
      samples: 30,
    });
    const caller = appRouter.createCaller(makeCtx());
    const result = await caller.behavior.get({ personaId: 1 });
    expect(result.profile?.replyGapMedianSec).toBe(45);
  });

  it("measures it from the records and saves it", async () => {
    const records: any[] = [];
    for (let i = 0; i < 10; i++) {
      records.push({ id: i * 2, role: "user", content: `问题 ${i}`, timestamp: new Date(Date.now() - i * 60000) });
      records.push({ id: i * 2 + 1, role: "assistant", content: `回答 ${i}`, timestamp: new Date(Date.now() - i * 60000 + 20000) });
    }
    getCollectedMessagesForPersona.mockResolvedValue(records);
    const caller = appRouter.createCaller(makeCtx());
    const result = await caller.behavior.measure({ personaId: 1 });
    expect(result.profile).not.toBeNull();
    expect(result.profile?.samples).toBeGreaterThan(0);
  });

  it("is null when nothing has been measured", async () => {
    const caller = appRouter.createCaller(makeCtx());
    const result = await caller.behavior.get({ personaId: 1 });
    expect(result.profile).toBeNull();
  });
});

describe("the ruler", () => {
  it("cuts the cases out of the imported records", async () => {
    getCollectedMessagesForPersona.mockResolvedValue([
      { id: 1, role: "user", content: "在吗", timestamp: new Date("2025-03-01T12:00:00Z") },
      { id: 2, role: "assistant", content: "在的", timestamp: new Date("2025-03-01T12:00:20Z") },
      { id: 3, role: "user", content: "今天好累", timestamp: new Date("2025-03-01T12:02:00Z") },
      { id: 4, role: "assistant", content: "怎么了", timestamp: new Date("2025-03-01T12:02:30Z") },
      { id: 5, role: "user", content: "没什么", timestamp: new Date("2025-03-01T12:03:00Z") },
      { id: 6, role: "assistant", content: "嗯嗯", timestamp: new Date("2025-03-01T12:03:10Z") },
    ]);
    const caller = appRouter.createCaller(makeCtx());
    const result = await caller.eval.buildCases({ personaId: 1 });
    expect(result.saved).toBeGreaterThan(0);
    expect(saveEvalCases).toHaveBeenCalled();
  });

  it("has nothing to cut when there are no records", async () => {
    const caller = appRouter.createCaller(makeCtx());
    const result = await caller.eval.buildCases({ personaId: 1 });
    expect(result.saved).toBe(0);
  });

  it("refuses a persona the user does not own", async () => {
    getPersonaById.mockResolvedValue(null);
    const caller = appRouter.createCaller(makeCtx());
    await expect(caller.eval.buildCases({ personaId: 1 })).rejects.toThrow();
  });

  it("lists the cases that are currently held out", async () => {
    getEvalCases.mockResolvedValue([{ id: 1, contextJson: [], expectedJson: {} }]);
    const caller = appRouter.createCaller(makeCtx());
    const result = await caller.eval.listCases({ personaId: 1 });
    expect(result.cases).toHaveLength(1);
    expect(getEvalCases).toHaveBeenCalledWith(1, 1);
  });

  it("reports the last run", async () => {
    getLatestEvalRun.mockResolvedValue({ id: 3, metricsJson: { overlap: 0.3 } });
    const caller = appRouter.createCaller(makeCtx());
    const result = await caller.eval.latest({ personaId: 1 });
    expect(result.run?.id).toBe(3);
  });

  /** A handful of records, enough for there to be something to measure. */
  function records() {
    return [
      { id: 1, role: "user", content: "在吗", timestamp: new Date("2025-03-01T12:00:00Z") },
      { id: 2, role: "assistant", content: "在的", timestamp: new Date("2025-03-01T12:00:20Z") },
      { id: 3, role: "user", content: "今天好累", timestamp: new Date("2025-03-01T12:02:00Z") },
      { id: 4, role: "assistant", content: "怎么了", timestamp: new Date("2025-03-01T12:02:30Z") },
      { id: 5, role: "user", content: "没什么", timestamp: new Date("2025-03-01T12:03:00Z") },
      { id: 6, role: "assistant", content: "嗯嗯", timestamp: new Date("2025-03-01T12:03:10Z") },
    ];
  }

  it("measures the cases that are already stored", async () => {
    // The stored cases are the 标答. If a run cut a fresh set every
    // time, it would measure a different question each time, and the
    // comparison with the last run would be between two different
    // things.
    getEvalCases.mockResolvedValue([
      {
        id: 1,
        contextJson: [{ role: "user", content: "在吗", timestamp: null }],
        expectedJson: { role: "assistant", content: "在的", timestamp: null },
        expectedState: null,
      },
    ]);
    const caller = appRouter.createCaller(makeCtx());
    const result = await caller.eval.run({ personaId: 1 });
    expect(result.metrics.cases).toBe(1);
  });

  it("keeps the run, so there is a last run to compare against", async () => {
    getCollectedMessagesForPersona.mockResolvedValue(records());
    const caller = appRouter.createCaller(makeCtx());
    await caller.eval.run({ personaId: 1 });
    expect(saveEvalRun).toHaveBeenCalled();
  });

  it("records which version of the persona was measured", async () => {
    // A run with the rules off is a different persona and must not be
    // compared against a run with them on.
    getCollectedMessagesForPersona.mockResolvedValue(records());
    const caller = appRouter.createCaller(makeCtx());
    await caller.eval.run({ personaId: 1, variant: "withoutRules" });
    const saved = saveEvalRun.mock.calls[0][2] as any;
    expect(saved.variant).toBe("withoutRules");
  });

  it("says so when there is nothing to measure", async () => {
    const caller = appRouter.createCaller(makeCtx());
    await expect(caller.eval.run({ personaId: 1 })).rejects.toThrow(/标答/);
  });
});

describe("the way out", () => {
  it("lists only this user's letters", async () => {
    getOutboundLetters.mockResolvedValue([]);
    const caller = appRouter.createCaller(makeCtx());
    await caller.outbound.list({ personaId: 1 });
    expect(getOutboundLetters).toHaveBeenCalledWith(1, 1);
  });

  it("does not add the same sentence twice", async () => {
    // The second "找一找" finds the line again; it must not be offered
    // again, because the conversation has not changed.
    getOutboundLetters.mockResolvedValue([
      { id: 5, sourceMessageId: 42, text: "我害怕你离开我", status: "ready" },
    ]);
    getMessagesByPersonaIdPaged.mockResolvedValue([
      { id: 42, role: "user", content: "我害怕你离开我", createdAt: new Date() },
    ]);
    const caller = appRouter.createCaller(makeCtx());
    const result = await caller.outbound.collect({ personaId: 1 });
    expect(result.saved).toBe(0);
    expect(createOutboundLetter).not.toHaveBeenCalled();
  });

  it("does not claim success for a letter that is not there", async () => {
    // The procedure answers "done" only when it actually changed
    // something. A success for a letter that does not exist is a small
    // lie, and the interface would show it.
    setOutboundLetterStatus.mockResolvedValue(false);
    const caller = appRouter.createCaller(makeCtx());
    await expect(caller.outbound.markSent({ id: 999 })).rejects.toThrow();
  });

  it("records that the user said it", async () => {
    const caller = appRouter.createCaller(makeCtx());
    await caller.outbound.markSent({ id: 7 });
    expect(setOutboundLetterStatus).toHaveBeenCalledWith(7, 1, "sent");
  });

  it("gives a letter somewhere to go when the other person is not there", async () => {
    const caller = appRouter.createCaller(makeCtx());
    await caller.outbound.keepForSelf({ id: 7 });
    expect(setOutboundLetterStatus).toHaveBeenCalledWith(7, 1, "self");
  });

  it("records a refusal rather than deleting", async () => {
    const caller = appRouter.createCaller(makeCtx());
    await caller.outbound.drop({ id: 7 });
    expect(setOutboundLetterStatus).toHaveBeenCalledWith(7, 1, "dropped");
  });

  it("records that the reminder was said, so it is not said again", async () => {
    const caller = appRouter.createCaller(makeCtx());
    const result = await caller.outbound.markStaleNotified({ id: 7 });
    expect(markOutboundLetterStaleNotified).toHaveBeenCalledWith(7, 1);
    expect(result).toEqual({ recorded: true });
  });

  it("says so when the reminder could not be recorded", async () => {
    /**
     * It used to say "success" whatever happened — so a write that
     * found nothing (the letter is gone, or the database is not
     * there) looked exactly like a write that worked, and the
     * reminder was said again the next time without anyone knowing
     * why.
     */
    markOutboundLetterStaleNotified.mockResolvedValue(false);
    const caller = appRouter.createCaller(makeCtx());
    const result = await caller.outbound.markStaleNotified({ id: 7 });
    expect(result).toEqual({ recorded: false });
  });

  it("lets the user change their mind about a letter they said no to", async () => {
    /**
     * The words were never thrown away — the letter stays in the list
     * with its text — so the decision has to be reversible. Otherwise
     * the user is shown their own words with no way to act on them
     * again.
     */
    const caller = appRouter.createCaller(makeCtx());
    await caller.outbound.restore({ id: 7 });
    expect(restoreOutboundLetter).toHaveBeenCalledWith(7, 1);
  });

  it("does not say the letter is back when it is not there", async () => {
    restoreOutboundLetter.mockResolvedValue(false);
    const caller = appRouter.createCaller(makeCtx());
    await expect(caller.outbound.restore({ id: 7 })).rejects.toThrow();
  });

  it("scopes the write to the user who owns it", async () => {
    const caller = appRouter.createCaller(makeCtx());
    await caller.outbound.updateText({ id: 7, text: "改过的句子" });
    expect(updateOutboundLetterText).toHaveBeenCalledWith(7, 1, "改过的句子");
  });
});

describe("the private lexicon", () => {
  it("refuses a persona the user does not own", async () => {
    getPersonaById.mockResolvedValue(null);
    const caller = appRouter.createCaller(makeCtx());
    await expect(caller.lexicon.list({ personaId: 1 })).rejects.toThrow();
  });

  it("writes confirmed words into the persona's own data", async () => {
    const caller = appRouter.createCaller(makeCtx());
    await caller.lexicon.save({
      personaId: 1,
      entries: [
        {
          term: "咕咕",
          gloss: "放鸽子",
          who: "them",
          count: 15,
          source: "manual",
          verified: true,
          evidence: [{ snippet: "又咕咕了" }],
        },
      ],
    });
    expect(updatePersona).toHaveBeenCalled();
    const written = (updatePersona.mock.calls[0][2] as any).personaData;
    expect(written.lexicon).toHaveLength(1);
    expect(written.lexicon[0].term).toBe("咕咕");
    expect(written.personality).toBe("温柔");
  });

  it("remembers a rejected word so a later mine does not bring it back", async () => {
    getPersonaById.mockResolvedValue(persona({
      personaData: {
        personality: "温柔",
        speakingStyle: "短句",
        lexicon: [
          {
            id: "l1",
            term: "咕咕",
            gloss: "放鸽子",
            who: "them",
            count: 15,
            evidence: [],
            source: "auto",
            verified: false,
          },
        ],
      },
    }));
    const caller = appRouter.createCaller(makeCtx());
    await caller.lexicon.save({ personaId: 1, entries: [] });
    const written = (updatePersona.mock.calls[0][2] as any).personaData;
    expect(written.lexicon).toEqual([]);
    expect(written.rejectedFeedbackKeys).toContain("lexicon:咕咕");
  });
});

describe("the people around them", () => {
  it("refuses a persona the user does not own", async () => {
    getPersonaById.mockResolvedValue(null);
    const caller = appRouter.createCaller(makeCtx());
    await expect(caller.people.list({ personaId: 1 })).rejects.toThrow();
  });

  it("does not read the persona itself out of an old table (B6.1)", async () => {
    /**
     * A persona distilled before the self-exclusion lists itself as a
     * person in its own life ("阿哲：伴侣"). The editor read that table
     * back; the list route drops the persona's own row.
     */
    getPersonaById.mockResolvedValue(persona({
      name: "阿哲",
      personaData: {
        personality: "温柔",
        people: [
          { name: "阿哲", relation: "伴侣", side: "both", mentions: 60, aliases: [], evidence: [], source: "auto", verified: false },
          { name: "张姐", relation: "同事", side: "me", mentions: 82, aliases: [], evidence: [], source: "auto", verified: false },
        ],
      },
    }));
    const caller = appRouter.createCaller(makeCtx());
    const result = await caller.people.list({ personaId: 1 });
    expect(result.people.map((row: { name: string }) => row.name)).toEqual(["张姐"]);
  });

  it("does not read a pet out of the table (D7)", async () => {
    /**
     * The 20k people table listed the cat as a third party (吨吨/布丁/
     * 煤球). A pet is not a person in the section even when an older
     * table still holds the row — and even when it was confirmed.
     */
    getPersonaById.mockResolvedValue(persona({
      name: "阿哲",
      personaData: {
        personality: "温柔",
        people: [
          { name: "吨吨", relation: "双方的猫", side: "both", mentions: 35, aliases: [], evidence: [], source: "auto", verified: false },
          { name: "布丁", relation: "猫", side: "them", mentions: 109, aliases: [], evidence: [], source: "auto", verified: true },
          { name: "张姐", relation: "对方的上司", side: "me", mentions: 181, aliases: [], evidence: [], source: "auto", verified: false },
        ],
      },
    }));
    const caller = appRouter.createCaller(makeCtx());
    const result = await caller.people.list({ personaId: 1 });
    expect(result.people.map((row: { name: string }) => row.name)).toEqual(["张姐"]);
  });

  it("writes confirmed people into the persona's own data", async () => {
    const caller = appRouter.createCaller(makeCtx());
    await caller.people.save({
      personaId: 1,
      people: [
        {
          name: "琪琪",
          relation: "室友",
          side: "them",
          mentions: 12,
          source: "manual",
          verified: true,
          aliases: [],
          evidence: [{ snippet: "琪琪今天也在" }],
        },
      ],
    });
    expect(updatePersona).toHaveBeenCalled();
    const written = (updatePersona.mock.calls[0][2] as { personaData: { people: Array<{ name: string }> } }).personaData;
    expect(written.people).toHaveLength(1);
    expect(written.people[0].name).toBe("琪琪");
  });

  it("does not mine the two people the records were written between (B6.1)", async () => {
    /**
     * The extraction wrote a person card for the name at the start of
     * the user's lines, and the editor's "mine" button folded it back
     * in. The imported speaker labels say which two names belong to the
     * pair itself; neither is somebody around them.
     */
    const day = (n: number) => new Date(Date.UTC(2022, 2, n, 12, 0, 0));
    listDistillationCards.mockResolvedValue([
      { claim: "小A", payload: { relation: "本人" } },
      { claim: "唐悦", payload: { relation: "伴侣" } },
      { claim: "张姐", payload: { relation: "同事" } },
    ]);
    iterateRecords.mockImplementation(async function* () {
      yield { id: 1, role: "user", speaker: "唐悦", content: "小A你人呢 张姐又催报表", kind: "text", timestamp: day(1) };
      yield { id: 2, role: "assistant", speaker: "小A", content: "唐悦我马上到 张姐说的吧", kind: "text", timestamp: day(1) };
      yield { id: 3, role: "user", speaker: "唐悦", content: "小A快点 张姐又说了一遍", kind: "text", timestamp: day(2) };
      yield { id: 4, role: "assistant", speaker: "小A", content: "唐悦到了 张姐那我去说", kind: "text", timestamp: day(2) };
      yield { id: 5, role: "user", speaker: "唐悦", content: "小A你说张姐是不是针对我", kind: "text", timestamp: day(3) };
      yield { id: 6, role: "assistant", speaker: "小A", content: "唐悦别气 张姐那人就这样", kind: "text", timestamp: day(3) };
    });
    const caller = appRouter.createCaller(makeCtx());
    const result = await caller.people.mine({ personaId: 1, locale: "zh" });
    expect(result.people.map((row: { name: string }) => row.name)).toEqual(["张姐"]);
    const written = (updatePersona.mock.calls[0][2] as any).personaData;
    expect(written.people.map((row: any) => row.name)).toEqual(["张姐"]);
  });

  it("remembers a rejected name so a later mine does not bring it back", async () => {
    getPersonaById.mockResolvedValue(persona({
      personaData: {
        personality: "温柔",
        speakingStyle: "短句",
        people: [
          {
            id: "p1",
            name: "琪琪",
            aliases: [],
            relation: "室友",
            side: "them",
            mentions: 12,
            evidence: [],
            source: "auto",
            verified: false,
          },
        ],
      },
    }));
    const caller = appRouter.createCaller(makeCtx());
    await caller.people.save({ personaId: 1, people: [] });
    const written = (updatePersona.mock.calls[0][2] as { personaData: { people: unknown; rejectedFeedbackKeys: string[] } }).personaData;
    expect(written.people).toEqual([]);
    expect(written.rejectedFeedbackKeys).toContain("people:琪琪");
  });
});

describe("the stances they hold", () => {
  it("refuses a persona the user does not own", async () => {
    getPersonaById.mockResolvedValue(null);
    const caller = appRouter.createCaller(makeCtx());
    await expect(caller.stance.list({ personaId: 1 })).rejects.toThrow();
  });

  it("mines a stance with the words and day of the cited line", async () => {
    listDistillationCards.mockResolvedValue([
      { claim: "讨厌香菜", payload: { topic: "香菜", polarity: "dislike", quote: 3 } },
      { claim: "讨厌香菜", payload: { topic: "香菜", polarity: "dislike", quote: 4 } },
    ]);
    iterateRecords.mockImplementation(async function* () {
      yield { id: 3, content: "我讨厌香菜", kind: "text", timestamp: new Date("2022-03-01T04:00:00Z") };
      yield { id: 4, content: "别放香菜", kind: "text", timestamp: new Date("2022-03-02T04:00:00Z") };
    });
    const caller = appRouter.createCaller(makeCtx());
    const result = await caller.stance.mine({ personaId: 1, locale: "zh" });
    expect(result.stances[0]?.evidence).toEqual([
      { snippet: "我讨厌香菜", at: "2022-03-01T04:00:00.000Z" },
      { snippet: "别放香菜", at: "2022-03-02T04:00:00.000Z" },
    ]);
  });

  it("does not mine a stance read from the user's situation (B6.2)", async () => {
    /**
     * The cards cite the persona's own lines ("你胃不好，少吃辣") but
     * the stance they write is about the user — their stomach, their
     * overtime. Mining must drop it, not offer it for confirmation.
     */
    const day = (n: number) => new Date(Date.UTC(2022, 2, n, 12, 0, 0));
    listDistillationCards.mockResolvedValue([
      { claim: "阿哲关心唐悦胃不好，提醒她少吃辣。", payload: { topic: "唐悦的胃", polarity: "care", quote: 2 } },
      { claim: "阿哲关心唐悦胃不好。", payload: { topic: "唐悦的胃", polarity: "care", quote: 4 } },
      { claim: "阿哲想吃火锅。", payload: { topic: "吃火锅", polarity: "like", quote: 6 } },
      { claim: "阿哲想吃火锅。", payload: { topic: "吃火锅", polarity: "like", quote: 8 } },
    ]);
    iterateRecords.mockImplementation(async function* () {
      yield { id: 1, role: "user", speaker: "唐悦", content: "胃又不舒服了", kind: "text", timestamp: day(1) };
      yield { id: 2, role: "assistant", speaker: "阿哲", content: "你胃不好，少吃辣", kind: "text", timestamp: day(1) };
      yield { id: 3, role: "user", speaker: "唐悦", content: "知道了", kind: "text", timestamp: day(2) };
      yield { id: 4, role: "assistant", speaker: "阿哲", content: "少吃点辣嘛", kind: "text", timestamp: day(2) };
      yield { id: 5, role: "user", speaker: "唐悦", content: "晚上吃啥", kind: "text", timestamp: day(3) };
      yield { id: 6, role: "assistant", speaker: "阿哲", content: "火锅哦", kind: "text", timestamp: day(3) };
      yield { id: 7, role: "user", speaker: "唐悦", content: "好", kind: "text", timestamp: day(4) };
      yield { id: 8, role: "assistant", speaker: "阿哲", content: "想吃火锅", kind: "text", timestamp: day(4) };
    });
    const caller = appRouter.createCaller(makeCtx());
    const result = await caller.stance.mine({ personaId: 1, locale: "zh" });
    expect(result.stances.map((row: any) => `${row.topic}:${row.polarity}`)).toEqual(["吃火锅:like"]);
  });

  it("writes confirmed stances into the persona's own data", async () => {
    const caller = appRouter.createCaller(makeCtx());
    await caller.stance.save({
      personaId: 1,
      stances: [
        {
          topic: "香菜",
          polarity: "dislike",
          statement: "讨厌香菜",
          source: "manual",
          verified: true,
          evidence: [{ snippet: "讨厌香菜" }],
        },
      ],
    });
    expect(updatePersona).toHaveBeenCalled();
    const written = (updatePersona.mock.calls[0][2] as { personaData: { stances: Array<{ topic: string }> } }).personaData;
    expect(written.stances).toHaveLength(1);
    expect(written.stances[0].topic).toBe("香菜");
  });

  it("remembers a rejected stance so a later mine does not bring it back", async () => {
    getPersonaById.mockResolvedValue(persona({
      personaData: {
        personality: "温柔",
        speakingStyle: "短句",
        stances: [
          {
            id: "s1",
            topic: "香菜",
            polarity: "dislike",
            statement: "讨厌香菜",
            evidence: [],
            source: "auto",
            verified: false,
          },
        ],
      },
    }));
    const caller = appRouter.createCaller(makeCtx());
    await caller.stance.save({ personaId: 1, stances: [] });
    const written = (updatePersona.mock.calls[0][2] as { personaData: { stances: unknown; rejectedFeedbackKeys: string[] } }).personaData;
    expect(written.stances).toEqual([]);
    expect(written.rejectedFeedbackKeys).toContain("stance:香菜:dislike");
  });
});
