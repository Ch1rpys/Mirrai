import { describe, expect, it, vi } from "vitest";
import { cosine, dequantizeInt8, l2Normalize, packEmbedding } from "./chat/embeddings";
import { rankSemanticVectors } from "./db";

/**
 * The local embedding model is not available in this environment, so
 * the ranking is tested with vectors that stand in for it: the text
 * "沙滩" is embedded as one direction, "海边" near it. What is proved
 * is that a stored turn is found by meaning, not by its characters —
 * and that the vectors are read back the way they were written.
 */
const fakeEmbed = (text: string): number[] => {
  if (text.includes("沙滩")) return [1, 0];
  if (text.includes("海边")) return [0.94, 0.34];
  if (text.includes("股票")) return [0, 1];
  return [0.5, 0.5];
};

vi.mock("./chat/embeddings", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  embedTexts: async (texts: string[]) => texts.map(fakeEmbed),
  embedModelName: () => "fake-model",
}));

describe("semantic ranking", () => {
  it("finds the turn about the seaside from a query about the beach", () => {
    const rows = [
      { recordId: 1, dim: 2, vec: packEmbedding(fakeEmbed("海边")) },
      { recordId: 2, dim: 2, vec: packEmbedding(fakeEmbed("股票")) },
      { recordId: 3, dim: 2, vec: packEmbedding([0, -1]) },
    ];
    // The production decoder, not a hand-written one: the test used to
    // decode the bytes itself with `n / 127`, which is exactly the bug
    // this file now catches.
    const ranked = rankSemanticVectors(
      fakeEmbed("沙滩"),
      rows,
      cosine,
      dequantizeInt8,
      3,
    );
    expect(ranked[0]?.recordId).toBe(1);
    expect(ranked.map((hit) => hit.recordId)).not.toContain(2);
    expect(ranked.every((hit) => hit.score >= 0.55)).toBe(true);
  });

  it("sign-extends the bytes a Buffer comes back with", () => {
    // A real bge-m3 vector: 1024 small components, about half negative.
    // The old decoder read the stored bytes as 0…255, which adds ~+2.0
    // to every negative component and makes every cosine meaningless.
    const unit = l2Normalize(Array.from({ length: 1024 }, (_, i) => Math.sin(i + 0.3)));
    const stored = packEmbedding(unit);
    const restored = dequantizeInt8(stored);
    expect(1 - cosine(unit, restored)).toBeLessThan(0.01);
    const unsigned = Array.from(stored).map((n) => n / 127);
    expect(1 - cosine(unit, unsigned)).toBeGreaterThan(0.5);
  });

  it("ranks a stored turn whose vector has negative components", () => {
    const query = l2Normalize([0.6, -0.5, 0.4, -0.3, 0.2, -0.1]);
    const relevant = l2Normalize([0.55, -0.45, 0.42, -0.28, 0.18, -0.12]);
    const unrelated = l2Normalize([-0.6, 0.5, -0.4, 0.3, -0.2, 0.1]);
    const rows = [
      { recordId: 1, dim: 6, vec: packEmbedding(relevant) },
      { recordId: 2, dim: 6, vec: packEmbedding(unrelated) },
    ];
    const ranked = rankSemanticVectors(query, rows, cosine, dequantizeInt8, 2);
    expect(ranked[0]?.recordId).toBe(1);
    expect(ranked[0]?.score).toBeGreaterThan(0.99);
  });
});
