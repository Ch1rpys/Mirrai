import { describe, expect, it, vi, beforeEach } from "vitest";
import type { TrpcContext } from "../_core/context";

const getPersonaById = vi.fn();
const getPersonaStyleProfile = vi.fn();
const getRecordsVersion = vi.fn();
const setPersonaStyleProfile = vi.fn();
const getPersonaSettings = vi.fn();
const setPersonaSettings = vi.fn();
const iterateRecords = vi.fn();
const getUserById = vi.fn();
const listFidelityPairs = vi.fn();

vi.mock("../db", () => ({
  getPersonaById: (...a: unknown[]) => getPersonaById(...a),
  getPersonaStyleProfile: (...a: unknown[]) => getPersonaStyleProfile(...a),
  getRecordsVersion: (...a: unknown[]) => getRecordsVersion(...a),
  setPersonaStyleProfile: (...a: unknown[]) => setPersonaStyleProfile(...a),
  getPersonaSettings: (...a: unknown[]) => getPersonaSettings(...a),
  setPersonaSettings: (...a: unknown[]) => setPersonaSettings(...a),
  iterateRecords: (...a: unknown[]) => iterateRecords(...a),
  getUserById: (...a: unknown[]) => getUserById(...a),
  listFidelityPairs: (...a: unknown[]) => listFidelityPairs(...a),
}));

import { appRouter } from "../routers";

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
      name: `User ${userId}`,
      timezone: null,
      locale: "zh",
    },
    req: {} as any,
    res: {} as any,
  } as unknown as TrpcContext;
}

/**
 * Thirty-two replies, each answered by one line of theirs.
 *
 * Enough for the mirror to exist (`MIN_TEXT_LINES` is twenty on each
 * side) and to clear the delay floor, so the short-reply block is the
 * only thing that changes between a labelled and an unlabelled record.
 */
function mirrorRows(emotion: string | null) {
  const start = Date.parse("2022-03-01T12:00:00.000Z");
  const rows = [];
  for (let i = 0; i < 32; i += 1) {
    rows.push({
      id: i * 2 + 1,
      role: "user",
      content: "嗯",
      timestamp: new Date(start + i * 300_000),
      kind: "text",
      speaker: null,
      meta: null,
    });
    rows.push({
      id: i * 2 + 2,
      role: "assistant",
      content: "在。",
      timestamp: new Date(start + i * 300_000 + 60_000),
      kind: "text",
      emotion,
      speaker: null,
      meta: null,
    });
  }
  return rows;
}

function serveRows(rows: ReturnType<typeof mirrorRows>) {
  iterateRecords.mockImplementation(async function* (
    _personaId: number,
    _userId: number,
    options?: { register?: string },
  ) {
    if (options?.register) return;
    for (const row of rows) yield row;
  });
}

describe("the style profile routes", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getPersonaById.mockResolvedValue({ id: 5, userId: 1, name: "小A" });
    getPersonaStyleProfile.mockResolvedValue(null);
    getRecordsVersion.mockResolvedValue("3:9");
    setPersonaStyleProfile.mockResolvedValue(true);
    iterateRecords.mockImplementation(async function* () {});
    getUserById.mockResolvedValue({ id: 1, name: "阿树" });
    listFidelityPairs.mockResolvedValue([]);
  });

  it("does not read somebody else's persona", async () => {
    getPersonaById.mockResolvedValue(undefined);
    await expect(
      appRouter.createCaller(ctxFor(1)).style.get({ personaId: 99 }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("measure writes version, measuredAt and recordsVersion", async () => {
    const now = new Date("2026-01-15T12:00:00.000Z");
    vi.useFakeTimers();
    vi.setSystemTime(now);
    try {
      const caller = appRouter.createCaller(ctxFor(1));
      const measured = await caller.style.measure({ personaId: 5 });
      expect(measured.profile.version).toBe(1);
      expect(measured.profile.measuredAt).toBe(now.toISOString());
      expect(measured.profile.recordsVersion).toBe("3:9");
      expect(setPersonaStyleProfile).toHaveBeenCalled();
      getPersonaStyleProfile.mockResolvedValue(measured.profile);
      const got = await caller.style.get({ personaId: 5 });
      expect(got.profile).toEqual(measured.profile);
    } finally {
      vi.useRealTimers();
    }
  });

  it("tells the page the follow-up cannot be measured when nothing is labelled", async () => {
    // The record has replies, but no emotion labels: the mirror must say
    // "cannot be measured" rather than hand the page a measured-looking 0.
    serveRows(mirrorRows(null));
    const measured = await appRouter.createCaller(ctxFor(1)).style.measure({ personaId: 5 });
    const entry = measured.profile.mirror?.shortReplies.find((item) => item.text === "嗯");
    expect(entry?.n).toBe(32);
    expect(entry?.nextState).toEqual({});
    expect(entry?.followUp).toEqual({ samples: 0, available: false, reason: "no-labels" });
  });

  it("keeps the measured follow-up when the turns carry labels", async () => {
    serveRows(mirrorRows("distant"));
    const measured = await appRouter.createCaller(ctxFor(1)).style.measure({ personaId: 5 });
    const entry = measured.profile.mirror?.shortReplies.find((item) => item.text === "嗯");
    expect(entry?.n).toBe(32);
    expect(entry?.nextState).toEqual({ distant: 32 });
    expect(entry?.followUp).toEqual({ samples: 32, available: true, reason: null });
    // The page reads the same profile back through `style.get`.
    getPersonaStyleProfile.mockResolvedValue(measured.profile);
    const got = await appRouter.createCaller(ctxFor(1)).style.get({ personaId: 5 });
    expect(got.profile.mirror).toEqual(measured.profile.mirror);
  });

  it("adds the availability signal to a profile stored before it existed", async () => {
    // Existing users' profiles were written without the field. The route
    // derives it from the labelled counts, so the honest copy appears
    // without re-measuring, and a measured profile keeps its sentence.
    getPersonaStyleProfile.mockResolvedValue({
      version: 1,
      measuredAt: "2026-01-01T00:00:00.000Z",
      recordsVersion: "3:9",
      mirror: {
        shortReplies: [
          { text: "嗯", n: 6, nextState: {}, nextGapMedianSec: 3600, exampleIds: [12] },
          { text: "好。", n: 8, nextState: { distant: 3 }, nextGapMedianSec: 900, exampleIds: [14] },
        ],
        goingShort: { episodes: 0, byBand: {}, exampleIds: [] },
        myDelay: null,
        myDelayExampleIds: [],
        repairBy: null,
        repairExampleIds: [],
        starts: { me: 0, them: 0 },
        startExampleIds: [],
      },
    });
    const got = await appRouter.createCaller(ctxFor(1)).style.get({ personaId: 5 });
    expect(got.profile.mirror?.shortReplies[0]?.followUp).toEqual({
      samples: 0,
      available: false,
      reason: "no-labels",
    });
    expect(got.profile.mirror?.shortReplies[1]?.followUp).toEqual({
      samples: 3,
      available: true,
      reason: null,
    });
  });

  it("measures again on the explicit route even when the records have not moved", async () => {
    // An explicit measurement is the user asking "measure it now". The
    // automatic calls after an import skip when the version has not moved,
    // which left an old profile without the fields a newer measurement
    // knows how to fill (B9.3's `never` is one).
    getPersonaStyleProfile.mockResolvedValue({
      version: 1,
      measuredAt: "2026-01-01T00:00:00.000Z",
      recordsVersion: "3:9",
    });
    const now = new Date("2026-01-15T12:00:00.000Z");
    vi.useFakeTimers();
    vi.setSystemTime(now);
    try {
      const measured = await appRouter.createCaller(ctxFor(1)).style.measure({ personaId: 5 });
      expect(measured.profile.measuredAt).toBe(now.toISOString());
      expect(setPersonaStyleProfile).toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("reports when the local embedding model is missing", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.reject(new Error("ECONNREFUSED"))),
    );
    try {
      const got = await appRouter.createCaller(ctxFor(1)).style.embedStatus();
      expect(got.status).toBe("no_ollama");
      expect(got.model).toBe("bge-m3");
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
