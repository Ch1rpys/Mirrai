import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  MIN_CONTRAST_PAIRS,
  clearContrastEmbeddingCache,
  contrastPairsForTurn,
  rankContrastPairs,
  type ContrastPair,
} from "./contrast-pairs";

function pair(id: number, unlike: string, rewrite: string): ContrastPair {
  return { id, unlike, rewrite };
}

/** Twelve usable rows; the first three are about food. */
function corpus(): ContrastPair[] {
  return [
    pair(1, "吃饭了吗？怎么还不吃", "吃了呀"),
    pair(2, "吃饭了没", "刚吃完"),
    pair(3, "还没吃饭吗", "吃过了"),
    pair(4, "今天天气不错", "嗯"),
    pair(5, "工作忙不忙", "还行吧"),
    pair(6, "周末去哪里玩", "没想好呢"),
    pair(7, "电影看完了吗", "看完了"),
    pair(8, "几点下班", "六点吧"),
    pair(9, "晚上吃什么", "没想好呀"),
    pair(10, "你最近睡得好吗", "还行"),
    pair(11, "猫接回来了吗", "接回来了"),
    pair(12, "明天下雨吗", "不知道呢"),
  ];
}

describe("rankContrastPairs", () => {
  it("ranks the pairs whose situation matches the turn above unrelated ones", () => {
    const ranked = rankContrastPairs({
      pairs: corpus(),
      query: "吃饭了吗 在的 吃饭了吗",
    });
    expect(ranked.length).toBe(3);
    expect(ranked.map((row) => row.id)).toEqual([1, 2, 3]);
    expect(ranked[0]!.lexical).toBeGreaterThan(ranked[2]!.lexical);
    expect(ranked[0]!.cosine).toBeNull();
  });

  it("uses the embedding when one is supplied, so a semantically close pair can outrank a literal one", () => {
    const pairs = corpus();
    // A vector that points exactly at pair 5's situation even though no
    // words are shared with the query.
    const target = pairs[2]!;
    const pairEmbeddings = pairs.map((row) => (row.id === target.id ? [1, 0] : [0, 1]));
    const ranked = rankContrastPairs({
      pairs,
      query: "吃饭了吗",
      queryEmbedding: [1, 0],
      pairEmbeddings,
    });
    expect(ranked[0]!.id).toBe(target.id);
    expect(ranked[0]!.cosine).toBeCloseTo(1, 5);
  });

  it("shows nobody when every pair is off-topic", () => {
    const ranked = rankContrastPairs({
      pairs: [pair(1, "今天天气不错", "嗯"), pair(2, "工作忙不忙", "还行")],
      query: "吃饭了吗",
    });
    expect(ranked).toEqual([]);
  });

  it("is deterministic on ties", () => {
    const tied = [
      pair(9, "吃饭了吗", "吃了"),
      pair(3, "吃饭了吗", "吃了"),
      pair(7, "吃饭了吗", "吃了"),
      pair(5, "吃饭了吗", "吃了"),
    ];
    const ranked = rankContrastPairs({ pairs: tied, query: "吃饭了吗" });
    expect(ranked.map((row) => row.id)).toEqual([3, 5, 7]);
  });
});

describe("contrastPairsForTurn", () => {
  beforeEach(() => {
    clearContrastEmbeddingCache();
  });

  it("does nothing on an empty corpus", async () => {
    const embed = vi.fn().mockResolvedValue([[1, 0]]);
    const rows = await contrastPairsForTurn({
      personaId: 1,
      userId: 1,
      query: "吃饭了吗",
      listPairs: async () => [],
      embed,
    });
    expect(rows).toEqual([]);
    expect(embed).not.toHaveBeenCalled();
  });

  it("requires the corpus gate before enabling the block", async () => {
    const embed = vi.fn().mockResolvedValue([[1, 0]]);
    const rows = await contrastPairsForTurn({
      personaId: 1,
      userId: 1,
      query: "吃饭了吗",
      listPairs: async () => corpus().slice(0, MIN_CONTRAST_PAIRS - 1),
      embed,
    });
    expect(rows).toEqual([]);
    expect(embed).not.toHaveBeenCalled();
  });

  it("falls back to the lexical ranking when the embedder is unavailable", async () => {
    const embed = vi.fn().mockResolvedValue(null);
    const rows = await contrastPairsForTurn({
      personaId: 1,
      userId: 1,
      query: "吃饭了吗",
      listPairs: async () => corpus(),
      embed,
    });
    expect(rows.map((row) => row.id)).toEqual([1, 2, 3]);
    expect(rows.every((row) => row.cosine === null)).toBe(true);
  });

  it("embeds the pairs once and caches them across turns", async () => {
    const embed = vi.fn(async (texts: string[]) => texts.map(() => [1, 0]));
    const listPairs = async () => corpus();
    await contrastPairsForTurn({ personaId: 1, userId: 1, query: "吃饭了吗", listPairs, embed });
    // One batch for the pairs, one for the query.
    expect(embed.mock.calls.length).toBe(2);
    await contrastPairsForTurn({ personaId: 1, userId: 1, query: "吃饭了吗", listPairs, embed });
    // The pair vectors are cached; only the query is embedded again.
    expect(embed.mock.calls.length).toBe(3);
    await contrastPairsForTurn({ personaId: 7, userId: 7, query: "吃饭了吗", listPairs, embed });
    // A different persona re-embeds its own pairs.
    expect(embed.mock.calls.length).toBe(5);
    clearContrastEmbeddingCache();
    await contrastPairsForTurn({ personaId: 1, userId: 1, query: "吃饭了吗", listPairs, embed });
    expect(embed.mock.calls.length).toBe(7);
  });

  it("drops empty or malformed rows instead of rendering them", async () => {
    const pairs = corpus();
    pairs.push(pair(20, "   ", "嗯"), pair(21, "吃饭了吗", ""));
    const rows = await contrastPairsForTurn({
      personaId: 1,
      userId: 1,
      query: "吃饭了吗",
      listPairs: async () => pairs,
      embed: async () => null,
    });
    expect(rows.some((row) => row.id === 20 || row.id === 21)).toBe(false);
  });
});
