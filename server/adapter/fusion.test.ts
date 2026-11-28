import { describe, expect, it } from "vitest";
import {
  BACKENDS_WITH_LOGITS,
  DEFAULT_FUSION_CONFIG,
  MAX_FUSION_BIAS,
  applyFusionBias,
  backendSupportsFusion,
  fusionBias,
  fusionCandidates,
  fusionSupportNote,
} from "./fusion";
import type { CharProbabilityModel } from "./types";

/**
 * The shallow fusion's math (B9.2).
 *
 * There is no local logits backend on this machine, so what is tested is the
 * processor itself: the bias is positive for a character the persona's
 * n-gram model likes after this context and negative for one it does not,
 * the weight and the clamp bound it, and a disabled processor changes
 * nothing.
 */

/** A toy model: after "好", "呀" is likely and "的" is unlikely. */
const model: CharProbabilityModel = {
  logProb(text: string): number {
    const last = text.slice(-1);
    const context = text.slice(0, -1);
    if (context.endsWith("好")) {
      if (last === "呀") return Math.log(0.8);
      if (last === "的") return Math.log(0.02);
    }
    return Math.log(1 / 1000);
  },
};

describe("the candidate characters", () => {
  it("keeps first-seen order, drops whitespace and deduplicates", () => {
    expect(fusionCandidates(["你好呀 你好", "嗯"])).toEqual(["你", "好", "呀", "嗯"]);
  });

  it("honours the limit", () => {
    expect(fusionCandidates(["一二三四五"], 3)).toEqual(["一", "二", "三"]);
  });
});

describe("fusionBias", () => {
  it("is empty when fusion is off", () => {
    expect(fusionBias(model, "好", ["呀", "的"], {})).toEqual({});
    expect(fusionBias(model, "好", ["呀"], { enabled: false })).toEqual({});
  });

  it("is empty when there is nothing to score", () => {
    expect(fusionBias(model, "好", [], { enabled: true })).toEqual({});
  });

  it("prefers the character the model likes and disfavours the other", () => {
    const bias = fusionBias(model, "好", ["呀", "的"], { enabled: true, weight: 1 });
    expect(bias["呀"]).toBeGreaterThan(0);
    expect(bias["的"]).toBeLessThan(0);
    // Centred on the uniform distribution: the two biases cancel out.
    expect(Math.abs((bias["呀"] ?? 0) + (bias["的"] ?? 0))).toBeLessThan(1e-9);
  });

  it("grows with the weight, and is clamped", () => {
    const light = fusionBias(model, "好", ["呀", "的"], { enabled: true, weight: 0.5 });
    const heavy = fusionBias(model, "好", ["呀", "的"], { enabled: true, weight: 1.5 });
    expect(heavy["呀"]!).toBeGreaterThan(light["呀"]!);
    const clamped = fusionBias(model, "好", ["呀", "的"], { enabled: true, weight: 2, maxBias: 0.1 });
    expect(Math.abs(clamped["呀"]!)).toBeLessThanOrEqual(0.1);
    const overWeight = fusionBias(model, "好", ["呀", "的"], { enabled: true, weight: 100 });
    expect(Math.abs(overWeight["呀"]!)).toBeLessThanOrEqual(MAX_FUSION_BIAS);
  });

  it("survives a model that cannot score anything", () => {
    const broken: CharProbabilityModel = { logProb: () => Number.NEGATIVE_INFINITY };
    expect(fusionBias(broken, "好", ["呀"], { enabled: true })).toEqual({});
  });

  it("ignores a non-finite score for one candidate only", () => {
    const partial: CharProbabilityModel = {
      logProb: (text: string) => {
        if (text.endsWith("呀")) return Number.NaN;
        if (text.endsWith("的")) return Math.log(0.9);
        return Math.log(0.05);
      },
    };
    const bias = fusionBias(partial, "好", ["呀", "的", "嗯"], { enabled: true });
    // The bad candidate does not poison the others.
    expect(Object.keys(bias).length).toBeGreaterThan(0);
    for (const value of Object.values(bias)) expect(Number.isFinite(value)).toBe(true);
    expect(bias["的"]).toBeGreaterThan(0);
  });
});

describe("applyFusionBias", () => {
  const logits = { 呀: 1, 的: 2, 好: 3 };

  it("does not touch the logits when it is off", () => {
    expect(applyFusionBias(logits, { 呀: 5 }, {})).toEqual(logits);
    expect(applyFusionBias(logits, { 呀: 5 }, { enabled: false })).toEqual(logits);
  });

  it("adds the bias without mutating the input", () => {
    const out = applyFusionBias(logits, { 呀: 1.5, 的: -1, 不存在: 9 }, { enabled: true });
    expect(out).toEqual({ 呀: 2.5, 的: 1, 好: 3 });
    expect(logits).toEqual({ 呀: 1, 的: 2, 好: 3 });
  });

  it("ignores a non-finite bias", () => {
    const out = applyFusionBias(logits, { 呀: Number.NaN }, { enabled: true });
    expect(out.呀).toBe(1);
  });
});

describe("the backends", () => {
  it("only names the local backends that expose logits", () => {
    expect(BACKENDS_WITH_LOGITS).toEqual(["llama.cpp", "mlx"]);
    expect(backendSupportsFusion("llama.cpp")).toBe(true);
    expect(backendSupportsFusion("mlx")).toBe(true);
    expect(backendSupportsFusion("ollama")).toBe(false);
    expect(fusionSupportNote("ollama")).toBe("ollama-returns-text-not-logits");
    expect(fusionSupportNote("openai")).toBe("backend-does-not-expose-logits");
    expect(fusionSupportNote("mlx")).toBe("supported");
  });

  it("keeps the default off", () => {
    expect(DEFAULT_FUSION_CONFIG.enabled).toBe(false);
  });
});
