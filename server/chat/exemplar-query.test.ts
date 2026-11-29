import { beforeEach, describe, expect, it, vi } from "vitest";

const countRecords = vi.fn();
const candidateRecordsByOverlap = vi.fn();
const getWindowsAroundUserRecords = vi.fn();
const getCollectedMessagesForPersona = vi.fn();
const iterateRecords = vi.fn();
const searchRecordsSemantic = vi.fn();
const retrieveExemplarsWithEmbed = vi.fn();

vi.mock("../db", () => ({
  countRecords: (...a: unknown[]) => countRecords(...a),
  candidateRecordsByOverlap: (...a: unknown[]) => candidateRecordsByOverlap(...a),
  getWindowsAroundUserRecords: (...a: unknown[]) => getWindowsAroundUserRecords(...a),
  getCollectedMessagesForPersona: (...a: unknown[]) => getCollectedMessagesForPersona(...a),
  iterateRecords: (...a: unknown[]) => iterateRecords(...a),
  searchRecordsSemantic: (...a: unknown[]) => searchRecordsSemantic(...a),
}));

vi.mock("./embeddings", () => ({
  retrieveExemplarsWithEmbed: (...a: unknown[]) => retrieveExemplarsWithEmbed(...a),
}));

import { SEMANTIC_FALLBACK_CANDIDATES, retrieveExemplarsFromTable } from "./exemplar-query";

const at = (iso: string) => new Date(iso);
const candidate = {
  id: 11,
  userId: 1,
  personaId: 5,
  source: "generic",
  role: "user",
  content: "在吗",
  timestamp: at("2022-03-01T12:00:00.000Z"),
  createdAt: at("2022-03-01T12:00:00.000Z"),
  kind: "text",
  speaker: "阿树",
};
const reply = {
  ...candidate,
  id: 12,
  role: "assistant",
  content: "在的呀",
  speaker: "小满",
};
const semanticCandidate = {
  id: 21,
  userId: 1,
  personaId: 5,
  source: "generic",
  role: "user",
  content: "研究明天穿哪件外套",
  timestamp: at("2022-03-02T12:00:00.000Z"),
  createdAt: at("2022-03-02T12:00:00.000Z"),
  kind: "text",
  speaker: "阿树",
};
const semanticReply = {
  ...semanticCandidate,
  id: 22,
  role: "assistant",
  content: "那件白的",
  speaker: "小满",
};

beforeEach(() => {
  vi.clearAllMocks();
  countRecords.mockImplementation(
    async (_personaId: number, _userId: number, options: { tokensMissing?: boolean } = {}) =>
      options.tokensMissing ? 0 : 10,
  );
  candidateRecordsByOverlap.mockResolvedValue([candidate]);
  getWindowsAroundUserRecords.mockResolvedValue(
    new Map([[11, { candidate, before: [], after: [reply] }]]),
  );
  searchRecordsSemantic.mockResolvedValue({ hits: [], truncated: false });
  retrieveExemplarsWithEmbed.mockResolvedValue([{ id: 12, content: "在的呀" }]);
});

describe("exemplars from the index", () => {
  it("asks the index instead of reading the history", async () => {
    const found = await retrieveExemplarsFromTable({
      personaId: 5,
      userId: 1,
      userMessage: "在吗",
    });
    expect(found).toEqual([{ id: 12, content: "在的呀" }]);
    expect(candidateRecordsByOverlap).toHaveBeenCalledWith(
      5,
      1,
      expect.objectContaining({ text: "在吗", role: "user", limit: 200 }),
    );
    expect(searchRecordsSemantic).toHaveBeenCalledTimes(0);
    expect(getCollectedMessagesForPersona).toHaveBeenCalledTimes(0);
    expect(iterateRecords).toHaveBeenCalledTimes(0);
  });

  it("passes the selected period as a time range", async () => {
    await retrieveExemplarsFromTable({
      personaId: 5,
      userId: 1,
      userMessage: "在吗",
      period: { from: "2022-01-01T00:00:00.000Z", to: "2022-12-31T23:59:59.000Z" },
    });
    const params = candidateRecordsByOverlap.mock.calls[0][2];
    expect(params.from).toEqual(new Date("2022-01-01T00:00:00.000Z"));
    expect(params.to).toEqual(new Date("2022-12-31T23:59:59.000Z"));
  });

  it("uses the old path when rows still have no search tokens", async () => {
    countRecords.mockImplementation(async (_p: number, _u: number, options: { tokensMissing?: boolean } = {}) =>
      options.tokensMissing ? 3 : 10,
    );
    await expect(
      retrieveExemplarsFromTable({ personaId: 5, userId: 1, userMessage: "在吗" }),
    ).resolves.toBeNull();
    expect(candidateRecordsByOverlap).toHaveBeenCalledTimes(0);
    expect(getCollectedMessagesForPersona).toHaveBeenCalledTimes(0);
  });

  it("uses the old path when the persona has no records at all", async () => {
    countRecords.mockResolvedValue(0);
    await expect(
      retrieveExemplarsFromTable({ personaId: 5, userId: 1, userMessage: "在吗" }),
    ).resolves.toBeNull();
    expect(candidateRecordsByOverlap).toHaveBeenCalledTimes(0);
  });

  it("returns nothing when neither the index nor the embedder can answer", async () => {
    candidateRecordsByOverlap.mockResolvedValue([]);
    await expect(
      retrieveExemplarsFromTable({ personaId: 5, userId: 1, userMessage: "在吗" }),
    ).resolves.toEqual([]);
    expect(retrieveExemplarsWithEmbed).toHaveBeenCalledTimes(0);
  });
});

describe("the semantic fallback (B2.3 fix)", () => {
  beforeEach(() => {
    candidateRecordsByOverlap.mockResolvedValue([]);
    searchRecordsSemantic.mockResolvedValue({
      hits: [{ id: 21, content: "研究明天穿哪件外套", score: 0.82 }],
      truncated: false,
    });
    getWindowsAroundUserRecords.mockResolvedValue(
      new Map([[21, { candidate: semanticCandidate, before: [], after: [semanticReply] }]]),
    );
    retrieveExemplarsWithEmbed.mockResolvedValue([{ id: 22, content: "那件白的" }]);
  });

  it("retrieves candidates by embedding when the lexical prefilter is empty", async () => {
    const found = await retrieveExemplarsFromTable({
      personaId: 5,
      userId: 1,
      userMessage: "洗完澡在挑衣服",
    });
    expect(found).toEqual([{ id: 22, content: "那件白的" }]);
    expect(searchRecordsSemantic).toHaveBeenCalledWith(
      5,
      1,
      expect.objectContaining({ q: "洗完澡在挑衣服", role: "user", k: SEMANTIC_FALLBACK_CANDIDATES }),
    );
    expect(getWindowsAroundUserRecords).toHaveBeenCalledWith(
      [21],
      1,
      expect.objectContaining({ before: 4, after: 8 }),
    );
    expect(retrieveExemplarsWithEmbed).toHaveBeenCalledTimes(1);
  });

  it("passes the selected period to the semantic search", async () => {
    await retrieveExemplarsFromTable({
      personaId: 5,
      userId: 1,
      userMessage: "洗完澡在挑衣服",
      period: { from: "2022-01-01T00:00:00.000Z", to: "2022-12-31T23:59:59.000Z" },
    });
    const params = searchRecordsSemantic.mock.calls[0][2];
    expect(params.from).toEqual(new Date("2022-01-01T00:00:00.000Z"));
    expect(params.to).toEqual(new Date("2022-12-31T23:59:59.000Z"));
  });

  it("drops held-out ids and texts from the semantic candidates", async () => {
    searchRecordsSemantic.mockResolvedValue({
      hits: [
        { id: 21, content: "研究明天穿哪件外套", score: 0.82 },
        { id: 23, content: "这是答案那行", score: 0.8 },
        { id: 24, content: "白的还是黑的", score: 0.79 },
      ],
      truncated: false,
    });
    await retrieveExemplarsFromTable({
      personaId: 5,
      userId: 1,
      userMessage: "洗完澡在挑衣服",
      excludeIds: [23],
      excludeTexts: ["研究明天穿哪件外套"],
    });
    expect(getWindowsAroundUserRecords).toHaveBeenCalledWith([24], 1, expect.anything());
  });

  it("keeps the previous answer when the embedder is unavailable", async () => {
    searchRecordsSemantic.mockResolvedValue(null);
    await expect(
      retrieveExemplarsFromTable({ personaId: 5, userId: 1, userMessage: "洗完澡在挑衣服" }),
    ).resolves.toEqual([]);
    expect(getWindowsAroundUserRecords).toHaveBeenCalledTimes(0);
    expect(retrieveExemplarsWithEmbed).toHaveBeenCalledTimes(0);
  });

  it("keeps the previous answer when the semantic search throws", async () => {
    searchRecordsSemantic.mockRejectedValue(new Error("ollama down"));
    await expect(
      retrieveExemplarsFromTable({ personaId: 5, userId: 1, userMessage: "洗完澡在挑衣服" }),
    ).resolves.toEqual([]);
    expect(getWindowsAroundUserRecords).toHaveBeenCalledTimes(0);
  });

  it("returns nothing when the semantic search finds no hits either", async () => {
    searchRecordsSemantic.mockResolvedValue({ hits: [], truncated: false });
    await expect(
      retrieveExemplarsFromTable({ personaId: 5, userId: 1, userMessage: "洗完澡在挑衣服" }),
    ).resolves.toEqual([]);
    expect(getWindowsAroundUserRecords).toHaveBeenCalledTimes(0);
  });
});
