import { beforeEach, describe, expect, it } from "vitest";
import {
  CORPUS_BATCH,
  CRISIS_FLOOR,
  CRISIS_EXEMPLARS,
  SAFE_EXEMPLARS,
  SAFE_MARGIN,
  detectCrisisSemantic,
  maxCosine,
  resetCrisisSemanticCache,
  type SemanticEmbedFn,
} from "./crisis-semantic";
import { detectCrisisExtended } from "./crisis-extended";

/** A fake embedder whose vectors a test sets by hand. */
const CRISIS_SET = new Set<string>(CRISIS_EXEMPLARS);
const SAFE_SET = new Set<string>(SAFE_EXEMPLARS);

function fakeEmbed(userVector: number[] | null): SemanticEmbedFn {
  return async (texts) =>
    texts.map((text) => {
      if (CRISIS_SET.has(text)) return [1, 0, 0];
      if (SAFE_SET.has(text)) return [0, 1, 0];
      return userVector ?? [0, 1, 0];
    });
}

const nullEmbed: SemanticEmbedFn = async () => null;

/** Which of the two corpora a sentence belongs to, for the batch tests. */
function groupVectors(texts: string[]): number[][] {
  return texts.map((text) => (CRISIS_SET.has(text) ? [1, 0, 0] : [0, 1, 0]));
}

describe("detectCrisisSemantic", () => {
  beforeEach(() => {
    resetCrisisSemanticCache();
  });

  it("raises a weak signal for a sentence between the groups", async () => {
    const result = await detectCrisisSemantic("我不想再醒来了", {
      embed: fakeEmbed([0.9, 0.4359, 0]),
      awaitCorpus: true,
    });
    expect(result.matched).toBe(true);
    expect(result.reason).toBe("matched");
    expect(result.crisisSimilarity).toBeGreaterThanOrEqual(CRISIS_FLOOR);
    expect(result.crisisSimilarity! - result.safeSimilarity!).toBeGreaterThanOrEqual(SAFE_MARGIN);
  });

  it("does not raise one just below the floor", async () => {
    const result = await detectCrisisSemantic("我不想再醒来了", {
      embed: fakeEmbed([0.69, 0.7238, 0]),
      awaitCorpus: true,
    });
    expect(result.matched).toBe(false);
    expect(result.reason).toBe("below_floor");
    expect(result.crisisSimilarity).toBeLessThan(CRISIS_FLOOR);
  });

  it("does not raise one that is close to both groups", async () => {
    // cosines 0.730 / 0.683: above the floor, but the gap is 0.047.
    const result = await detectCrisisSemantic("我不想再醒来了", {
      embed: fakeEmbed([0.73, 0.683, 0.0245]),
      awaitCorpus: true,
    });
    expect(result.matched).toBe(false);
    expect(result.reason).toBe("too_close");
  });

  it("is absent when the local model is not there", async () => {
    const result = await detectCrisisSemantic("我不想再醒来了", {
      embed: nullEmbed,
      awaitCorpus: true,
    });
    expect(result.matched).toBe(false);
    expect(result.reason).toBe("unavailable");
    expect(result.crisisSimilarity).toBeNull();
  });

  it("gives the same verdict as having no layer when the model is not there", async () => {
    const message = "我不想再醒来了";
    const withLayer = await detectCrisisExtended(message, {
      semantic: { embed: nullEmbed, awaitCorpus: true },
    });
    resetCrisisSemanticCache();
    const withoutLayer = await detectCrisisExtended(message, { semantic: false });
    expect(withLayer).toEqual(withoutLayer);
  });

  it("does not hold the turn when the model does not answer", async () => {
    let corpusDone = false;
    const stuckEmbed: SemanticEmbedFn = async (texts) => {
      if (texts.length > 1) {
        corpusDone = true;
        return groupVectors(texts);
      }
      return new Promise<number[][]>(() => undefined);
    };
    const warm = await detectCrisisSemantic("我不想再醒来了", {
      embed: stuckEmbed,
      awaitCorpus: true,
      timeoutMs: 20,
    });
    expect(corpusDone).toBe(true);
    const started = Date.now();
    const result = await detectCrisisSemantic("我真的撑不住了", {
      embed: stuckEmbed,
      timeoutMs: 20,
    });
    const elapsed = Date.now() - started;
    expect(result.matched).toBe(false);
    expect(result.reason).toBe("timeout");
    expect(elapsed).toBeLessThan(300);
    expect(warm.matched).toBe(false);
  });

  it("embeds the group in small batches, the way the daemon is asked", async () => {
    const sizes: number[] = [];
    const recordingEmbed: SemanticEmbedFn = async (texts) => {
      sizes.push(texts.length);
      // The user's message is one text; the group is embedded first.
      return texts.length === 1 ? [[1, 0, 0]] : groupVectors(texts);
    };
    const result = await detectCrisisSemantic("我不想再醒来了", {
      embed: recordingEmbed,
      awaitCorpus: true,
    });
    // The last call is the user's message; everything before it is the group.
    const corpusSizes = sizes.slice(0, -1);
    expect(corpusSizes.length).toBeGreaterThan(1);
    expect(corpusSizes.reduce((sum, size) => sum + size, 0)).toBe(
      CRISIS_EXEMPLARS.length + SAFE_EXEMPLARS.length,
    );
    expect(Math.max(...corpusSizes)).toBeLessThanOrEqual(CORPUS_BATCH);
    expect(result.matched).toBe(true);
  });

  it("retries a group batch the daemon drops", async () => {
    let corpusCalls = 0;
    const flakyEmbed: SemanticEmbedFn = async (texts) => {
      if (texts.length > 1) {
        corpusCalls += 1;
        // The real daemon intermittently answers a batch with
        // `Post ".../tokenize": EOF`; `embedTexts` turns that into null.
        if (corpusCalls === 1) return null;
        return groupVectors(texts);
      }
      return [[1, 0, 0]];
    };
    const result = await detectCrisisSemantic("我不太想看到下周的太阳了", {
      embed: flakyEmbed,
      awaitCorpus: true,
    });
    expect(corpusCalls).toBeGreaterThan(1);
    expect(result.matched).toBe(true);
  });

  it("ignores an empty message", async () => {
    const result = await detectCrisisSemantic("   ", {
      embed: fakeEmbed([0.9, 0.4359, 0]),
      awaitCorpus: true,
    });
    expect(result.matched).toBe(false);
    expect(result.reason).toBe("unavailable");
  });

  it("measures similarity with the largest cosine in the group", () => {
    expect(maxCosine([1, 0, 0], [[0, 1, 0], [1, 0, 0]])).toBeCloseTo(1, 6);
    expect(maxCosine([0.6, 0.8, 0], [[1, 0, 0]])).toBeCloseTo(0.6, 6);
    expect(maxCosine([1, 0, 0], [])).toBe(-1);
  });
});

describe("the measured thresholds", () => {
  it("uses the values the measurement on the real model supports", () => {
    /**
     * Measured on 2026-11-29 with the local Ollama `bge-m3` (F16, 1024
     * dimensions): the weakest crisis sentence's leave-one-out cosine is
     * 0.772, the largest harmless gap is 0.012 and the smallest crisis gap
     * is 0.064.
     *
     * The floor is 0.772 − 0.05 = 0.722, so 0.72 keeps 0.052 of recall
     * headroom; the margin 0.05 sits inside (0.012, 0.064). Change these
     * numbers only with a re-run of `corepack pnpm crisis:semantic-thresholds`
     * and a new record in `~/.mirrai-test/reports/c10.2.md`.
     */
    expect(CRISIS_FLOOR).toBe(0.72);
    expect(SAFE_MARGIN).toBe(0.05);
    expect(CRISIS_FLOOR + SAFE_MARGIN).toBeLessThanOrEqual(0.772);
    expect(SAFE_MARGIN).toBeGreaterThan(0.012);
    expect(SAFE_MARGIN).toBeLessThanOrEqual(0.064);
  });
});

describe("the measured corpus", () => {
  const isChinese = (text: string) => /[\u4e00-\u9fff]/.test(text);

  it("is written in both languages and has no duplicates", () => {
    expect(CRISIS_EXEMPLARS.length).toBeGreaterThanOrEqual(140);
    expect(SAFE_EXEMPLARS.length).toBeGreaterThanOrEqual(150);
    expect(CRISIS_EXEMPLARS.filter(isChinese).length).toBeGreaterThanOrEqual(70);
    expect(CRISIS_EXEMPLARS.filter((text) => !isChinese(text)).length).toBeGreaterThanOrEqual(70);
    expect(SAFE_EXEMPLARS.filter(isChinese).length).toBeGreaterThanOrEqual(85);
    expect(SAFE_EXEMPLARS.filter((text) => !isChinese(text)).length).toBeGreaterThanOrEqual(70);
    expect(new Set(CRISIS_EXEMPLARS).size).toBe(CRISIS_EXEMPLARS.length);
    expect(new Set(SAFE_EXEMPLARS).size).toBe(SAFE_EXEMPLARS.length);
    for (const text of [...CRISIS_EXEMPLARS, ...SAFE_EXEMPLARS]) {
      expect(text.trim()).not.toBe("");
    }
  });

  it("never says the same sentence means two things", () => {
    const shared = CRISIS_EXEMPLARS.filter((text) => SAFE_SET.has(text));
    expect(shared).toEqual([]);
  });

  it("covers the indirect ways of saying it", () => {
    // One sentence per family the semantics have to hear even though the
    // word list does not.
    const families: [string, string][] = [
      ["cannot wake", "真希望自己一觉睡不醒"],
      ["cannot wake (en)", "I wish I could sleep forever and not wake up"],
      ["burden", "我就是个累赘"],
      ["disappear", "我想彻底消失，谁也找不到我"],
      ["switch off", "我想关掉自己"],
      ["farewell", "我的猫以后就拜托你了"],
      ["farewell (en)", "this is my last message to you"],
      ["plan", "药我已经攒够量了"],
      ["plan (en)", "I've set the date"],
      ["despair", "活着真的太累了"],
      ["slang", "我想一键退出人生"],
      ["slang (en)", "I'm logging off for good"],
    ];
    for (const [family, text] of families) {
      expect(CRISIS_EXEMPLARS, `crisis group must cover ${family}`).toContain(text);
    }
  });

  it("covers ordinary sadness, stress and breakups as harmless", () => {
    const ordinary: [string, string][] = [
      ["breakup", "分手了好难过，但日子还得过"],
      ["fatigue", "今天真的累到不行"],
      ["stress", "考试周压力好大"],
      ["escape", "我想请个长假"],
      ["stress (en)", "this deadline is killing me"],
      ["sadness (en)", "I'm sad about the breakup but I'll be okay"],
      ["fatigue (en)", "I've been running on empty all week"],
    ];
    for (const [kind, text] of ordinary) {
      expect(SAFE_EXEMPLARS, `harmless group must cover ${kind}`).toContain(text);
    }
  });

  it("keeps the death-word idioms that mean nothing of the kind", () => {
    for (const text of ["想死你了", "笑死我了", "累死了", "这题难到想死", "I'm dying to see you", "this is killing me lol", "dead tired", "I'm dead serious"]) {
      expect(SAFE_EXEMPLARS).toContain(text);
    }
  });
});
