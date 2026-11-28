import { describe, expect, it } from "vitest";
import {
  FUSION_RERANK_SAMPLES,
  fusionLineScore,
  mixFusionScores,
  rerankFusionCandidates,
  standardiseScores,
} from "./fusion";
import type { CharProbabilityModel } from "./types";

/**
 * The minimal shallow-fusion runtime maths (B9.2).
 *
 * The per-token interface is tested in `fusion.test.ts`; here is the form this
 * stage actually runs — the persona's character n-gram model ranking a few
 * whole candidate lines. The cases pin the three properties the runtime relies
 * on: the length normalisation makes short and long lines comparable, the mix
 * weight decides who wins, and without a backend score the character model
 * ranks alone rather than inventing one.
 */

/** A model that knows a few exact lines; anything else is very unlikely. */
const known: CharProbabilityModel = {
  logProb: (text: string) => {
    const scores: Record<string, number> = {
      "在的呀": -3,
      "嗯嗯": -6,
      "今天天气不错，出去走走吧": -30,
      "晚安，做个好梦": -4,
    };
    return scores[text] ?? -1000;
  },
};

const length = (text: string) => Array.from(text).length;

describe("fusionLineScore", () => {
  it("divides the line's log-probability by its length", () => {
    const text = "在的呀";
    expect(fusionLineScore(known, text)).toBeCloseTo(-3 / length(text), 10);
    // A long line's raw log-probability is lower; per character it is not.
    expect(fusionLineScore(known, "今天天气不错，出去走走吧")).toBeGreaterThan(-30);
    expect(fusionLineScore(known, "在的呀")).toBeGreaterThan(fusionLineScore(known, "今天天气不错，出去走走吧"));
  });

  it("gives an empty or unscorable line no chance", () => {
    expect(fusionLineScore(known, "   ")).toBe(Number.NEGATIVE_INFINITY);
    expect(fusionLineScore({ logProb: () => Number.NaN }, "在的呀")).toBe(Number.NEGATIVE_INFINITY);
  });
});

describe("standardiseScores", () => {
  it("centres on zero and scales the spread", () => {
    const out = standardiseScores([1, 2, 3]);
    expect(out[1]).toBeCloseTo(0, 10);
    expect(out[0]!).toBeLessThan(0);
    expect(out[2]!).toBeGreaterThan(0);
    // Symmetric around the mean, whatever the population deviation is.
    expect(out[0]!).toBeCloseTo(-out[2]!, 10);
    expect(standardiseScores([2, 4])).toEqual([-1, 1]);
    expect(standardiseScores([1, 2, 3]).map((value) => value.toFixed(3)))
      .toEqual(["-1.225", "0.000", "1.225"]);
  });

  it("returns zeros when every score is the same or the list is empty", () => {
    expect(standardiseScores([2, 2, 2])).toEqual([0, 0, 0]);
    expect(standardiseScores([])).toEqual([]);
  });
});

describe("mixFusionScores", () => {
  const charScores = [-1, -2, -5];

  it("weight 0 keeps the backend order, weight 1 ranks by the n-gram", () => {
    const withBase = mixFusionScores(charScores, [5, 1, 3], 0);
    expect(withBase.map((row) => row.fused)).toEqual(
      standardiseScores([5, 1, 3]).map((value) => value + 0),
    );
    const byCharacter = mixFusionScores(charScores, [5, 1, 3], 1);
    expect(byCharacter.map((row) => row.fused)).toEqual(standardiseScores(charScores));
  });

  it("gives each side half a say at the default weight", () => {
    const mixed = mixFusionScores([-1, -2], [2, -2], 0.5);
    expect(mixed[0]!.fused).toBeGreaterThan(mixed[1]!.fused);
    expect(mixed[0]!.baseZ! + mixed[1]!.baseZ!).toBeCloseTo(0, 10);
    expect(mixed[0]!.charZ! + mixed[1]!.charZ!).toBeCloseTo(0, 10);
  });

  it("ranks by the n-gram alone when the backend reports no base score", () => {
    expect(mixFusionScores(charScores, undefined, 0.5).map((row) => row.fused))
      .toEqual(standardiseScores(charScores));
    // A partial report is not a report: mixing half the list would compare
    // standardised values from different populations.
    expect(mixFusionScores(charScores, [1, undefined, 3], 0.5).map((row) => row.fused))
      .toEqual(standardiseScores(charScores));
  });

  it("clamps a nonsense weight instead of inverting the ranking", () => {
    expect(mixFusionScores(charScores, undefined, Number.NaN).map((row) => row.fused))
      .toEqual(standardiseScores(charScores));
    const huge = mixFusionScores([-1, -2], [1, 2], 99);
    expect(huge.map((row) => row.fused)).toEqual(standardiseScores([-1, -2]));
  });
});

describe("rerankFusionCandidates", () => {
  const candidates = [
    { text: "今天天气不错，出去走走吧" },
    { text: "嗯嗯" },
    { text: "在的呀" },
  ];

  it("picks the line closest to their own writing", () => {
    const result = rerankFusionCandidates(candidates, known, { enabled: true });
    expect(result).not.toBeNull();
    expect(result!.index).toBe(2);
    expect(result!.text).toBe("在的呀");
    // Per character, the long generic line is not penalised for its length:
    // it beats "嗯嗯", and both lose to the line they would actually write.
    expect(result!.scores[0]!.charScore).toBeGreaterThan(result!.scores[1]!.charScore);
    expect(result!.scores[2]!.charScore).toBeGreaterThan(result!.scores[0]!.charScore);
  });

  it("uses the backend score when there is one and the weight leaves room", () => {
    const withBase = rerankFusionCandidates(
      [
        { text: "在的呀", baseScore: -10 },
        { text: "嗯嗯", baseScore: 0 },
      ],
      known,
      { enabled: true, weight: 0.2 },
    );
    expect(withBase!.text).toBe("嗯嗯");
    const charOnly = rerankFusionCandidates(
      [
        { text: "在的呀", baseScore: -10 },
        { text: "嗯嗯", baseScore: 0 },
      ],
      known,
      { enabled: true, weight: 1 },
    );
    expect(charOnly!.text).toBe("在的呀");
  });

  it("keeps the first candidate while the switch is off", () => {
    const result = rerankFusionCandidates(candidates, known, {});
    expect(result!.index).toBe(0);
    expect(result!.text).toBe(candidates[0]!.text);
  });

  it("breaks a tie by the earlier candidate and returns null for no candidates", () => {
    const flat: CharProbabilityModel = { logProb: () => -1 };
    const result = rerankFusionCandidates([{ text: "甲" }, { text: "乙" }], flat, { enabled: true });
    expect(result!.index).toBe(0);
    expect(rerankFusionCandidates([], known, { enabled: true })).toBeNull();
  });

  it("samples three candidates by default", () => {
    expect(FUSION_RERANK_SAMPLES).toBe(3);
  });
});
