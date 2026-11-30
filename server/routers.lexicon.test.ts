import { describe, expect, it, vi, beforeEach } from "vitest";
import type { TrpcContext } from "./_core/context";

/**
 * The editor's "mine" button, over the stored list (B3.7, third review).
 *
 * A stored, unverified candidate the current sieve no longer offers used to
 * stay in the confirm list until a full re-distillation or a manual reject:
 * the route appended the run's new words to the stored list. It now hands the
 * stored list to the miner, which keeps the rows the user confirmed and drops
 * the stale machine candidates. These tests drive the real route, the real
 * miner and the real merge; only the DB and the model are stubbed.
 */

const getPersonaById = vi.fn();
const updatePersona = vi.fn();
const iterateRecords = vi.fn();
const listDistillationCards = vi.fn();
const invokeWithProvider = vi.fn();

vi.mock("./db", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getPersonaById: (...args: unknown[]) => getPersonaById(...args),
  updatePersona: (...args: unknown[]) => updatePersona(...args),
  iterateRecords: (...args: unknown[]) => iterateRecords(...args),
  listDistillationCards: (...args: unknown[]) => listDistillationCards(...args),
}));

vi.mock("./_core/lock", () => ({
  withPersonaDataLock: async (_id: number, fn: () => Promise<unknown>) => fn(),
}));

vi.mock("./llm", () => ({
  llmService: {
    invokeWithProvider: (...args: unknown[]) => invokeWithProvider(...args),
  },
  registry: {},
}));

vi.mock("./llm/user-provider", () => ({
  resolveProviderForUser: async () => ({ name: "test", isConfigured: () => true }),
  resolveProviderForUserWithOwnership: async () => ({ provider: undefined, owned: false }),
  resolveProviderForPurposeWithOwnership: async () => ({ provider: undefined, owned: false }),
  invalidateUserProviderCache: () => {},
}));

import { appRouter } from "./routers";

function ctxFor(userId = 1): TrpcContext {
  return {
    user: {
      id: userId,
      name: "阿树",
      timezone: "Asia/Shanghai",
      locale: "zh",
      tokenVersion: 0,
    },
    locale: "zh",
    req: { headers: {}, socket: { remoteAddress: "127.0.0.1" } } as TrpcContext["req"],
    res: { cookie: () => {}, clearCookie: () => {} } as unknown as TrpcContext["res"],
  } as unknown as TrpcContext;
}

/** Six distinct 咕咕 lines: enough for a two-sighting candidate. */
async function* guguRecords(): AsyncGenerator<Record<string, unknown>> {
  for (let i = 0; i < 6; i++) {
    yield {
      role: "assistant",
      content: "又咕咕了",
      kind: "text",
      timestamp: new Date(Date.UTC(2026, 3, 1 + i)),
    };
  }
}

const staleIce = {
  id: "auto-bingde",
  term: "冰的",
  gloss: "冬天反复互呛的饮品梗",
  who: "both" as const,
  count: 16,
  firstAt: "2025-12-20T06:42:03.000Z",
  evidence: [
    { at: "2025-12-20T06:42:03.000Z", snippet: "冰的 冬天冰的" },
    { at: "2025-12-20T06:42:03.000Z", snippet: "冰的 冬天冰的" },
  ],
  source: "auto" as const,
  verified: false,
};

const confirmedBao = {
  id: "auto-baobao",
  term: "宝宝",
  gloss: "互相的昵称",
  who: "them" as const,
  count: 257,
  evidence: [{ snippet: "宝宝 我喜欢你" }],
  source: "auto" as const,
  verified: true,
};

describe("lexicon.mine over the stored list", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    invokeWithProvider.mockResolvedValue("[]");
    listDistillationCards.mockResolvedValue([]);
    iterateRecords.mockImplementation(() => guguRecords());
    getPersonaById.mockResolvedValue({
      id: 5,
      userId: 1,
      name: "顾言",
      personaData: { lexicon: [confirmedBao, staleIce] },
    });
    updatePersona.mockResolvedValue(undefined);
  });

  it("drops the stale unverified 冰的 and keeps the confirmed 宝宝 (B3.7, REVIEW3)", async () => {
    invokeWithProvider.mockResolvedValue(
      JSON.stringify([{ term: "咕咕", gloss: "放鸽子" }]),
    );
    const result = await appRouter
      .createCaller(ctxFor())
      .lexicon.mine({ personaId: 5, locale: "zh" });

    // The run's new word is what the editor toasts about...
    expect(result.entries.map((row) => row.term)).toEqual(["咕咕"]);
    expect(result.entries[0]).toMatchObject({ verified: false });
    // ...and the stored list the list route now opens has lost 冰的 but
    // kept the word the user already confirmed.
    const stored = updatePersona.mock.calls[0]?.[2]?.personaData?.lexicon as Array<{ term: string }>;
    expect(stored.map((row) => row.term)).toEqual(["宝宝", "咕咕"]);
  });

  it("cleans the stale row even when the model tags nothing this run", async () => {
    const result = await appRouter
      .createCaller(ctxFor())
      .lexicon.mine({ personaId: 5, locale: "zh" });

    expect(result.entries).toEqual([]);
    expect(result.hint).toBeTruthy();
    const stored = updatePersona.mock.calls[0]?.[2]?.personaData?.lexicon as Array<{ term: string }>;
    expect(stored.map((row) => row.term)).toEqual(["宝宝"]);
  });

  it("leaves the stored list alone when the model cannot be reached", async () => {
    invokeWithProvider.mockRejectedValue(new Error("no provider today"));
    const result = await appRouter
      .createCaller(ctxFor())
      .lexicon.mine({ personaId: 5, locale: "zh" });

    expect(result.entries).toEqual([]);
    // A re-mine that never asked the model must not drop anything.
    expect(updatePersona).not.toHaveBeenCalled();
  });
});
