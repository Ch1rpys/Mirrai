import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TrpcContext } from "./_core/context";

/**
 * The rehearsal room's model request (C3.2, round 11).
 *
 * The room rehearses a sentence the user has not said yet, so nothing is
 * written to the conversation. The round-10 acceptance found what that
 * costs: the route put the line only into `history`, the planner's chat
 * branch ignored `input.history` and read the database conversation
 * instead — and a rehearsal has no database conversation — so the real
 * request went out as one system message and MiniMax answered HTTP 400
 * `chat content is empty (2013)`. The room never worked against the real
 * model.
 *
 * This test runs the real planner and executor behind the real route. The
 * provider is a stub, but it behaves like the endpoint: a request with no
 * user message is the 400 path (thrown, not generated), and every request
 * is recorded so the test can look at exactly what would have been sent.
 */

const dbMocks = vi.hoisted(() => ({
  getPersonaById: vi.fn(),
  countRehearsalsSince: vi.fn(),
  createRehearsal: vi.fn(),
  getRehearsalById: vi.fn(),
  listRehearsals: vi.fn(),
  setRehearsalOutboundLetter: vi.fn(),
  deleteRehearsal: vi.fn(),
  createOutboundLetter: vi.fn(),
  getMessagesByPersonaId: vi.fn(),
  getCollectedMessagesForPersona: vi.fn(),
  getMemoriesByPersonaId: vi.fn(),
  getLatestChatSummary: vi.fn(),
  getUserById: vi.fn(),
  getRecentUserMood: vi.fn(),
  getRelationshipEvents: vi.fn(),
  getRecordsByIds: vi.fn(),
  getUserTimezone: vi.fn(),
  getFilesByPersonaId: vi.fn(),
  getSceneById: vi.fn(),
  searchRecordsLexical: vi.fn(),
  getUserBudget: vi.fn(),
  sumLlmUsageByPurpose: vi.fn(),
}));

vi.mock("./db", () => ({
  ...dbMocks,
  getRecentCheckinAnswers: vi.fn().mockResolvedValue([]),
  getDefaultLlmConfig: vi.fn().mockResolvedValue(null),
  createMessage: vi.fn(),
  updateMessageMetadata: vi.fn(),
  touchMemoryRecalled: vi.fn(),
  getMessagesSince: vi.fn().mockResolvedValue([]),
  getMessageCountSince: vi.fn().mockResolvedValue(0),
  getSessionStartAt: vi.fn(),
  extractMemories: vi.fn(),
  updatePersona: vi.fn(),
  incrementChatCount: vi.fn(),
  createFidelityPair: vi.fn(),
  clearMessagePendingChoice: vi.fn(),
  cancelPendingReplyJobs: vi.fn(),
  getPendingReplyJob: vi.fn().mockResolvedValue(null),
  createReplyJob: vi.fn(),
}));

const providerCalls = vi.hoisted(() => [] as Array<Record<string, any>>);
const llmService = vi.hoisted(() => ({
  invoke: vi.fn(),
  invokeWithProvider: vi.fn(),
  streamWithProvider: vi.fn(),
}));

vi.mock("./llm", () => ({ llmService }));

vi.mock("./chat/retrieval", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  retrieveMemories: vi.fn().mockResolvedValue([]),
}));

vi.mock("./llm/user-provider", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  resolveProviderForUser: vi.fn().mockResolvedValue({
    name: "stub",
    isConfigured: () => true,
    capabilities: { streaming: false, vision: false, tools: false, jsonMode: false },
  }),
  resolveProviderForPurpose: vi.fn().mockResolvedValue({
    name: "stub",
    isConfigured: () => true,
    capabilities: { streaming: false, vision: false, tools: false, jsonMode: false },
  }),
}));

import { appRouter } from "./routers";
import { rateLimiter } from "./_core/rate-limit";
import { REHEARSAL_MAX_TOKENS } from "./routers-v6/rehearsal";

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

const USER_LINE = "对不起 那天我不该那样说";

/**
 * The persona the room rehearses for.
 *
 * The style profile carries a measured turn length (median 5, p95 12
 * characters): that is what production personas have, and it is what makes
 * the planner compute its own small `maxTokens` length cap. The rehearsal
 * budget has to survive that cap for a reasoning model to have room to
 * answer.
 */
const persona = {
  id: 5,
  userId: 1,
  name: "阿哲",
  relationshipDesc: "恋人",
  timezone: "Asia/Shanghai",
  analysisStatus: "ready",
  emotionalState: "warm",
  presence: "active",
  graduationStatus: null,
  chatCount: 0,
  rerankEnabled: false,
  activeSceneId: null,
  settings: {},
  personaData: {
    actProfile: {
      samples: 100,
      unconditional: { acknowledge: 60, comfort: 30, logistics: 10 },
      buckets: [],
    },
  },
  styleProfile: {
    version: 1,
    measuredAt: "2026-01-01T00:00:00.000Z",
    recordsVersion: "100:100",
    fingerprint: {
      version: 1,
      samples: 3009,
      turnChars: { median: 5, p95: 12, max: 40 },
      endings: {},
      particles: {},
      laugh: {},
      emoji: {},
      punctuation: {},
      asking: {},
      newlineRate: 0,
      stateDistribution: {},
    },
  },
};

beforeEach(() => {
  vi.clearAllMocks();
  providerCalls.length = 0;
  rateLimiter.reset?.();
  dbMocks.getPersonaById.mockResolvedValue(persona);
  dbMocks.countRehearsalsSince.mockResolvedValue(0);
  dbMocks.createRehearsal.mockResolvedValue(11);
  dbMocks.getMessagesByPersonaId.mockResolvedValue([]);
  dbMocks.getCollectedMessagesForPersona.mockResolvedValue([]);
  dbMocks.getMemoriesByPersonaId.mockResolvedValue([]);
  dbMocks.getLatestChatSummary.mockResolvedValue(undefined);
  dbMocks.getUserById.mockResolvedValue({ id: 1, trajectoryAssessment: "auto" });
  dbMocks.getRecentUserMood.mockResolvedValue(null);
  dbMocks.getRelationshipEvents.mockResolvedValue([]);
  dbMocks.getRecordsByIds.mockResolvedValue([]);
  dbMocks.getUserTimezone.mockResolvedValue("Asia/Shanghai");
  dbMocks.getFilesByPersonaId.mockResolvedValue([]);
  dbMocks.getSceneById.mockResolvedValue(null);
  dbMocks.searchRecordsLexical.mockResolvedValue([]);
  dbMocks.getUserBudget.mockResolvedValue(null);
  dbMocks.sumLlmUsageByPurpose.mockResolvedValue([]);

  /**
   * The endpoint's contract, in the stub: without a user message there is
   * nothing to answer and MiniMax refuses it with 400 `chat content is
   * empty (2013)`. The real bug shows up here as an error, not as a card.
   */
  llmService.invokeWithProvider.mockImplementation(async (_provider, params) => {
    const messages = params.messages as Array<{ role: string; content: unknown }>;
    providerCalls.push({ messages, options: params.options });
    if (!messages.some((message) => message.role === "user")) {
      throw new Error("[stub] LLM error 400: chat content is empty (2013)");
    }
    return "没事咯，宝宝";
  });
});

describe("the rehearsal's model request", () => {
  it("carries the user's line to the provider instead of a lone system message (C3.2 round 11)", async () => {
    const result = await appRouter
      .createCaller(ctxFor(1))
      .rehearsal.run({ personaId: 5, line: USER_LINE });

    expect(result.mode).toBe("variants");
    expect(providerCalls.length).toBeGreaterThan(0);
    for (const call of providerCalls) {
      const messages = call.messages as Array<{ role: string; content: string }>;
      const userMessages = messages.filter((message) => message.role === "user");
      expect(userMessages.length).toBe(1);
      expect(userMessages[0]!.content).toBe(USER_LINE);
      // The system prompt is still there, and it comes first.
      expect(messages[0]!.role).toBe("system");
      expect(messages.length).toBe(2);
    }
    expect((result as any).variants.some((variant: any) => variant.text)).toBe(true);
  });

  it("asks for the rehearsal budget, not the planner's small length cap (C3.2 round 11)", async () => {
    await appRouter.createCaller(ctxFor(1)).rehearsal.run({ personaId: 5, line: USER_LINE });

    expect(providerCalls.length).toBeGreaterThan(0);
    for (const call of providerCalls) {
      // The planner's own cap for this measured persona would be 36
      // tokens; a reasoning model spends that on its hidden stream and
      // the visible answer comes back empty.
      expect(call.options.maxTokens).toBe(REHEARSAL_MAX_TOKENS);
    }
    expect(REHEARSAL_MAX_TOKENS).toBeGreaterThanOrEqual(900);
    expect(REHEARSAL_MAX_TOKENS).toBeLessThanOrEqual(1200);
  });
});
