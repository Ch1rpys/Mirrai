import { describe, expect, it, vi, beforeEach } from "vitest";
import type { TrpcContext } from "./_core/context";

/**
 * The subtraction rules editor (B4.7).
 *
 * A `multi_point` rule has no phrase to subtract — the line says "only
 * answer one of the messages" and it is a shape, not a string. The save
 * schema demanded at least one character for every kind, so the rule
 * the miner had just produced could not be confirmed in the editor.
 */

const getPersonaById = vi.fn();
const updatePersona = vi.fn();

vi.mock("./db", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getPersonaById: (...a: unknown[]) => getPersonaById(...a),
  updatePersona: (...a: unknown[]) => updatePersona(...a),
}));

vi.mock("./_core/lock", () => ({
  withPersonaDataLock: async (_id: number, fn: () => Promise<unknown>) => fn(),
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

describe("suppression.save", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getPersonaById.mockResolvedValue({ id: 5, userId: 1, name: "小满", personaData: {} });
    updatePersona.mockResolvedValue(undefined);
  });

  it("accepts a multi-point rule with no phrase, and keeps it (B4.7)", async () => {
    const result = await appRouter.createCaller(ctxFor()).suppression.save({
      personaId: 5,
      rules: [{
        pattern: "",
        kind: "multi_point",
        confidence: 0.8,
        source: "auto",
        verified: true,
        evidence: [{ snippet: "到家了。今天好累" }],
      }],
    });
    expect(result.rules).toHaveLength(1);
    expect(result.rules[0]).toMatchObject({ kind: "multi_point", pattern: "", verified: true });
    expect(updatePersona).toHaveBeenCalledWith(
      5,
      1,
      expect.objectContaining({
        personaData: expect.objectContaining({
          suppressions: [expect.objectContaining({ kind: "multi_point", pattern: "" })],
        }),
      }),
    );
  });

  /**
   * The editor's confirm button sends back exactly what `list` returned.
   *
   * The miner used to write the evidence stamp as `Date.toString()`
   * (56 characters) while this schema capped it at 40, so confirming a
   * mined subtraction answered BAD_REQUEST and the rule could never be
   * accepted (B4.7). The list route now normalises the stamp to ISO and
   * the save route accepts a legacy long stamp too.
   */
  it("round-trips a rule the list route just returned (long legacy stamp)", async () => {
    const legacy = "Thu Oct 03 2024 08:15:02 GMT+0800 (China Standard Time)";
    expect(legacy.length).toBeGreaterThan(40);
    getPersonaById.mockResolvedValue({
      id: 5,
      userId: 1,
      name: "小满",
      personaData: {
        suppressions: [{
          id: "suppression-no_phrase:-",
          pattern: "我理解你",
          kind: "no_phrase",
          confidence: 0.6,
          source: "auto",
          verified: false,
          evidence: [{ at: legacy, snippet: "嗯 他同学" }],
        }],
      },
    });

    const listed = await appRouter.createCaller(ctxFor()).suppression.list({ personaId: 5 });
    expect(listed.rules).toHaveLength(1);
    const stamp = listed.rules[0]!.evidence[0]!.at;
    expect(stamp).toBe("2024-10-03T00:15:02.000Z");
    expect(stamp!.length).toBeLessThanOrEqual(40);

    const saved = await appRouter.createCaller(ctxFor()).suppression.save({
      personaId: 5,
      rules: listed.rules,
    });
    expect(saved.rules).toHaveLength(1);
    expect(saved.rules[0]!.evidence[0]!.at).toBe("2024-10-03T00:15:02.000Z");
  });

  it("accepts a legacy Date.toString stamp saved directly, and stores ISO", async () => {
    const legacy = "Thu Oct 03 2024 08:15:02 GMT+0800 (China Standard Time)";
    const saved = await appRouter.createCaller(ctxFor()).suppression.save({
      personaId: 5,
      rules: [{
        pattern: "我理解你",
        kind: "no_phrase",
        evidence: [{ at: legacy, snippet: "嗯 他同学" }],
      }],
    });
    expect(saved.rules[0]!.evidence[0]!.at).toBe("2024-10-03T00:15:02.000Z");
    expect(updatePersona).toHaveBeenCalledWith(
      5,
      1,
      expect.objectContaining({
        personaData: expect.objectContaining({
          suppressions: [expect.objectContaining({
            evidence: [expect.objectContaining({ at: "2024-10-03T00:15:02.000Z" })],
          })],
        }),
      }),
    );
  });

  it("still refuses a phrase rule with no phrase", async () => {
    await expect(
      appRouter.createCaller(ctxFor()).suppression.save({
        personaId: 5,
        rules: [{ pattern: "", kind: "no_phrase" }],
      }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(updatePersona).not.toHaveBeenCalled();
  });
});
