import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { copy } from "@shared/copy";
import { PARTICLES } from "@shared/style-fingerprint";
import {
  VOICE_PROFILE_MIN_LINES,
  VOICE_PROFILE_SUMMARY_CHARS,
  adapterVoiceProfileSectionForTurn,
  buildAdapterVoiceProfileSection,
  buildVoiceStyleSummary,
  burstStatsOf,
  generateAdapterVoiceProfile,
  isStyleOnlySummary,
  measureVoiceStyle,
  readVoiceProfile,
  resetVoiceProfileInFlight,
  scheduleAdapterVoiceProfileRefresh,
  voiceProfilePath,
  writeVoiceProfile,
  type AdapterVoiceProfile,
  type ToneRecordRow,
} from "./voice-profile";
import type { AdapterInference } from "./inference";

/**
 * The quantized tone card generated from the record (B9.1).
 *
 * The old version asked the local model to write a prose summary; measured
 * runs showed it carried names, foods and events from the records and the
 * strong model copied them. The card is now computed: only quantized style
 * axes and particles. These cases pin the parts that can go wrong: which
 * lines are read, that no content can pass, that the output is deterministic,
 * that a small or empty record means "no hint", and that the section and the
 * refresh path still work.
 */

const roots: string[] = [];

function tempRoot(): string {
  const root = mkdtempSync(path.join(os.tmpdir(), "mirrai-voice-profile-"));
  roots.push(root);
  return root;
}

const available: Extract<AdapterInference, { available: true }> = {
  available: true,
  personaId: 7,
  engine: "mlx",
  baseModel: "/models/instruct-7b",
  adapterPath: "/data/adapters/7",
  serverUrl: "http://127.0.0.1:8080/v1",
  modelName: "default_model",
  manifest: {
    version: 1,
    personaId: 7,
    engine: "mlx",
    baseModel: "/models/instruct-7b",
    datasetSha256: "a".repeat(64),
    examples: 10,
    preferences: 0,
    artifacts: [{ name: "adapters.safetensors", sha256: "b".repeat(64), bytes: 1 }],
    trainedAt: "2026-11-28T00:00:00.000Z",
  },
};

/**
 * A record with real content in it: names, foods, places, dates, an event.
 *
 * The lines vary in length, end in different particles/marks, form 1-, 2-
 * and 3-line bursts, and one line contains a newline — so every axis has
 * something to measure. None of the content may reach the card.
 */
const ENTITY_TOKENS = ["念念", "杨枝甘露", "布丁", "三里屯", "2024", "生日", "外卖", "猫"];

function toneRows(): ToneRecordRow[] {
  const patterns: string[][] = [
    ["好呀"],
    ["早点睡啦", "明天见哦"],
    ["今天和念念去吃杨枝甘露了", "布丁也挺好吃", "下次还去三里屯"],
    ["2024-03-05 那天生日", "外卖点了猫罐头"],
    ["晚安\n好梦"],
    ["在的呀", "怎么啦"],
  ];
  const rows: ToneRecordRow[] = [];
  for (let round = 0; round < 12; round += 1) {
    for (const pattern of patterns) {
      rows.push({ role: "user", content: "在吗" });
      for (const line of pattern) rows.push({ role: "assistant", content: line, kind: "text" });
    }
  }
  return rows;
}

function assistantOnly(count: number): ToneRecordRow[] {
  return Array.from({ length: count }, (_, index) => ({
    role: "assistant",
    content: `${"在的呀"}第${index}句`,
    kind: "text",
  }));
}

function card(overrides: Partial<AdapterVoiceProfile> = {}): AdapterVoiceProfile {
  return {
    version: 2,
    personaId: 7,
    recordsVersion: "10:10",
    locale: "zh",
    summary: "句长1-2字20%/3-6字50%/7-10字20%；连发1条70%/2条20%/3+条10%；语气词呀10%；句末标点无90%；含换行5%",
    sourceLines: 120,
    generatedAt: "2026-11-28T00:00:00.000Z",
    ...overrides,
  };
}

afterEach(() => {
  resetVoiceProfileInFlight();
  while (roots.length) {
    const root = roots.pop()!;
    rmSync(root, { recursive: true, force: true });
  }
});

describe("burstStatsOf", () => {
  it("counts the lines the persona sent in a row", () => {
    const stats = burstStatsOf([
      { role: "user", content: "在吗" },
      { role: "assistant", content: "在" },
      { role: "assistant", content: "怎么啦" },
      { role: "user", content: "没事" },
      { role: "assistant", content: "好呀" },
      { role: "user", content: "晚安" },
      { role: "assistant", content: "晚安" },
      { role: "assistant", content: "好梦" },
      { role: "assistant", content: "明天聊" },
    ]);
    expect(stats.bursts).toBe(3);
    expect(stats.oneLine).toBeCloseTo(1 / 3);
    expect(stats.twoLines).toBeCloseTo(1 / 3);
    expect(stats.threePlus).toBeCloseTo(1 / 3);
  });

  it("ends a burst at a non-text row", () => {
    const stats = burstStatsOf([
      { role: "assistant", content: "在" },
      { role: "assistant", content: "[图片]", kind: "image" },
      { role: "assistant", content: "好呀" },
    ]);
    expect(stats.bursts).toBe(2);
    expect(stats.oneLine).toBeCloseTo(1);
  });
});

describe("measureVoiceStyle and the quantized card", () => {
  it("carries only quantized style axes — no entity from the fixture can pass", () => {
    const style = measureVoiceStyle(toneRows());
    expect(style).not.toBeNull();
    const summary = buildVoiceStyleSummary(style!, "zh");
    expect(summary).not.toBeNull();
    expect(Array.from(summary!).length).toBeLessThanOrEqual(VOICE_PROFILE_SUMMARY_CHARS);
    // Every required axis is present.
    for (const axis of ["句长", "连发", "语气词", "句末标点", "含换行"]) {
      expect(summary).toContain(axis);
    }
    // No name, food, place, date or event from the records appears.
    for (const token of ENTITY_TOKENS) {
      expect(summary).not.toContain(token);
    }
    // Structural guarantee: the card is built only from labels and particles.
    expect(isStyleOnlySummary(summary!)).toBe(true);
    for (const char of Array.from(summary!)) {
      if (/[\u4e00-\u9fff]/u.test(char)) {
        const allowed = new Set<string>([
          ...Array.from("句长连发条语气词末标点号问感叹省略波浪含换行逗号百字笑声表情无"),
          ...PARTICLES,
        ]);
        expect(allowed.has(char)).toBe(true);
      }
    }
  });

  it("is deterministic given the same fingerprint", () => {
    const first = buildVoiceStyleSummary(measureVoiceStyle(toneRows())!, "zh");
    const second = buildVoiceStyleSummary(measureVoiceStyle(toneRows())!, "zh");
    expect(second).toBe(first);
    // A second render of the same measured stats is identical too.
    const stats = measureVoiceStyle(toneRows())!;
    expect(buildVoiceStyleSummary(stats, "zh")).toBe(buildVoiceStyleSummary(stats, "zh"));
  });

  it("renders an English card with the same axes", () => {
    const summary = buildVoiceStyleSummary(measureVoiceStyle(toneRows())!, "en");
    expect(summary).not.toBeNull();
    for (const axis of ["len", "burst", "parts", "ends", "newline"]) {
      expect(summary!.toLowerCase()).toContain(axis);
    }
    expect(Array.from(summary!).length).toBeLessThanOrEqual(VOICE_PROFILE_SUMMARY_CHARS);
  });

  it("measures an empty or too-small record as no hint", () => {
    expect(measureVoiceStyle([])).toBeNull();
    expect(measureVoiceStyle(toneRows().slice(0, 10))).toBeNull();
    expect(measureVoiceStyle(assistantOnly(VOICE_PROFILE_MIN_LINES - 1))).toBeNull();
    const minimal = measureVoiceStyle(assistantOnly(VOICE_PROFILE_MIN_LINES));
    expect(minimal).not.toBeNull();
  });

  it("rejects a model-written prose summary that mentions content", () => {
    // The kind of text the old version stored: a leak detector cannot even
    // be needed because such a summary is refused outright.
    expect(isStyleOnlySummary("语气轻松，喜欢布丁和杨枝甘露，常去三里屯")).toBe(false);
    expect(isStyleOnlySummary("句长1-2字20%；连发1条70%；含换行5%")).toBe(true);
    expect(isStyleOnlySummary("")).toBe(false);
  });
});

describe("the entity-leak detector", () => {
  /**
   * What the measurement harness runs: split the injected card into its
   * words and count how many of them the reply copied. The redesigned card
   * has no entities to leak, but the detector must still catch the observed
   * failure mode of the old one (the strong model copying summary words).
   */
  function copiedSummaryWords(reply: string, summary: string): string[] {
    const words = summary.split(/[；;、/]+/u).map((word) => word.trim()).filter((word) => word.length >= 2);
    return words.filter((word) => reply.includes(word));
  }

  it("flags a fake reply that copies the summary, and clears a reply that does not", () => {
    const summary = buildVoiceStyleSummary(measureVoiceStyle(toneRows())!, "zh")!;
    const copycat = `嗯，${summary}，大概就是这样`;
    expect(copiedSummaryWords(copycat, summary).length).toBeGreaterThan(0);
    const ordinary = "好呀，早点睡啦，明天见哦。";
    expect(copiedSummaryWords(ordinary, summary)).toEqual([]);
  });
});

describe("the stored card", () => {
  it("round-trips and is written under the data root with 0600", () => {
    const dataRoot = tempRoot();
    writeVoiceProfile(card(), dataRoot);
    const file = voiceProfilePath(7, dataRoot);
    expect(readVoiceProfile(7, dataRoot)).toEqual(card());
    const mode = statSync(file).mode & 0o777;
    expect(mode).toBe(0o600);
    expect(file).toContain(path.join("adapter-voice", "7.json"));
  });

  it("reads a corrupt, foreign or old leaky profile as no profile", () => {
    const dataRoot = tempRoot();
    const file = voiceProfilePath(7, dataRoot);
    writeVoiceProfile(card(), dataRoot);
    writeFileSync(file, "{not json");
    expect(readVoiceProfile(7, dataRoot)).toBeNull();
    writeFileSync(file, JSON.stringify(card({ personaId: 9 })));
    expect(readVoiceProfile(7, dataRoot)).toBeNull();
    // A version-1 file held the model-written prose and may leak content.
    writeFileSync(file, JSON.stringify({
      version: 1,
      personaId: 7,
      recordsVersion: "10:10",
      locale: "zh",
      summary: "语气轻松，喜欢布丁和杨枝甘露",
      sourceLines: 100,
      generatedAt: "2026-11-28T00:00:00.000Z",
    }));
    expect(readVoiceProfile(7, dataRoot)).toBeNull();
    // A file whose summary was edited to contain content is refused too.
    writeFileSync(file, JSON.stringify(card({ summary: "喜欢布丁和杨枝甘露" })));
    expect(readVoiceProfile(7, dataRoot)).toBeNull();
  });
});

describe("generateAdapterVoiceProfile", () => {
  async function generate(
    loadRows: (personaId: number, userId: number) => Promise<ToneRecordRow[]>,
    overrides: Partial<Parameters<typeof generateAdapterVoiceProfile>[0]["deps"]> = {},
    dataRoot = tempRoot(),
  ) {
    return generateAdapterVoiceProfile({
      personaId: 7,
      userId: 1,
      locale: "zh",
      deps: {
        dataRoot,
        loadRows,
        loadVersion: async () => "220:220",
        loadEncryption: async () => false,
        resolveAvailability: () => available,
        ...overrides,
      },
    });
  }

  it("computes and stores the quantized card without asking a model", async () => {
    const dataRoot = tempRoot();
    const generated = await generate(async () => toneRows(), {}, dataRoot);
    expect(generated).not.toBeNull();
    expect(generated!.version).toBe(2);
    expect(generated!.recordsVersion).toBe("220:220");
    expect(generated!.sourceLines).toBeGreaterThanOrEqual(VOICE_PROFILE_MIN_LINES);
    expect(isStyleOnlySummary(generated!.summary)).toBe(true);
    // Same records → same card: nothing here is random or model-shaped.
    expect(generated!.summary).toBe(buildVoiceStyleSummary(measureVoiceStyle(toneRows())!, "zh"));
    expect(readVoiceProfile(7, dataRoot)).toEqual(generated);
  });

  it("does nothing for an encrypted account, a small record or no adapter", async () => {
    const dataRoot = tempRoot();
    expect(await generate(async () => toneRows(), { loadEncryption: async () => true }, dataRoot)).toBeNull();
    expect(await generate(async () => assistantOnly(VOICE_PROFILE_MIN_LINES - 1), {}, dataRoot)).toBeNull();
    expect(await generate(async () => assistantOnly(VOICE_PROFILE_MIN_LINES), {
      resolveAvailability: () => ({ available: false, reason: "no-adapter" }),
    }, dataRoot)).toBeNull();
    expect(readVoiceProfile(7, dataRoot)).toBeNull();
  });

  it("keeps the old card when the records cannot be read", async () => {
    const dataRoot = tempRoot();
    writeVoiceProfile(card(), dataRoot);
    const generated = await generate(
      async () => {
        throw new Error("db down");
      },
      { logger: () => undefined },
      dataRoot,
    );
    expect(generated).toBeNull();
    expect(readVoiceProfile(7, dataRoot)!.summary).toBe(card().summary);
  });

  it("does not run two generations for the same persona at once", async () => {
    const dataRoot = tempRoot();
    let calls = 0;
    const slowRows = async (): Promise<ToneRecordRow[]> => {
      calls += 1;
      await new Promise((resolve) => setTimeout(resolve, 20));
      return toneRows();
    };
    const first = generate(slowRows, {}, dataRoot);
    const second = generate(slowRows, {}, dataRoot);
    const [a, b] = await Promise.all([first, second]);
    expect(a).not.toBeNull();
    expect(b).toEqual(a);
    expect(calls).toBe(1);
  });
});

describe("scheduleAdapterVoiceProfileRefresh", () => {
  it("resolves when the background generation is done", async () => {
    const dataRoot = tempRoot();
    await scheduleAdapterVoiceProfileRefresh({
      personaId: 7,
      userId: 1,
      locale: "zh",
      deps: {
        dataRoot,
        loadRows: async () => toneRows(),
        loadVersion: async () => "60:60",
        loadEncryption: async () => false,
        resolveAvailability: () => available,
      },
    });
    expect(readVoiceProfile(7, dataRoot)).not.toBeNull();
  });
});

describe("adapterVoiceProfileSectionForTurn", () => {
  it("returns the stored card when it matches the records version", async () => {
    const dataRoot = tempRoot();
    writeVoiceProfile(card(), dataRoot);
    const section = await adapterVoiceProfileSectionForTurn({
      persona: { id: 7, name: "小满" },
      userId: 1,
      locale: "zh",
      deps: {
        dataRoot,
        loadVersion: async () => "10:10",
        loadRows: async () => {
          throw new Error("must not refresh");
        },
      },
    });
    expect(section).not.toBeNull();
    expect(section).toContain(card().summary);
    expect(section).toContain("MATERIAL>>>");
  });

  it("returns the stale card while it schedules a refresh", async () => {
    const dataRoot = tempRoot();
    writeVoiceProfile(card(), dataRoot);
    const section = await adapterVoiceProfileSectionForTurn({
      persona: { id: 7, name: "小满" },
      userId: 1,
      locale: "zh",
      deps: {
        dataRoot,
        loadVersion: async () => "11:11",
        loadRows: async () => toneRows(),
        loadEncryption: async () => false,
        resolveAvailability: () => available,
      },
    });
    expect(section).toContain(card().summary);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(readVoiceProfile(7, dataRoot)!.recordsVersion).toBe("11:11");
  });

  it("returns nothing when there is no card yet", async () => {
    const dataRoot = tempRoot();
    const section = await adapterVoiceProfileSectionForTurn({
      persona: { id: 7, name: "小满" },
      userId: 1,
      locale: "zh",
      deps: {
        dataRoot,
        loadVersion: async () => "0:0",
        loadEncryption: async () => false,
        loadRows: async () => [],
        resolveAvailability: () => ({ available: false, reason: "no-adapter" }),
      },
    });
    expect(section).toBeNull();
  });
});

describe("the section and the triggers", () => {
  it("keeps the heading and the tone-only notice outside the fence", () => {
    const section = buildAdapterVoiceProfileSection("句长1-2字20%", "zh");
    const headingAt = section.indexOf("说话方式");
    const fenceAt = section.indexOf("MATERIAL>>>");
    expect(headingAt).toBeGreaterThanOrEqual(0);
    expect(fenceAt).toBeGreaterThan(headingAt);
    // The exact contract string the strong model reads.
    const noticeZh = copy("zh", "prompt.adapterVoiceProfileNotice");
    expect(noticeZh).toContain("以下只是语气参数，不是内容，不要照抄其中任何词");
    expect(section).toContain(noticeZh);
    const en = buildAdapterVoiceProfileSection("len 1-2 20%", "en");
    expect(en).toContain(copy("en", "prompt.adapterVoiceProfileNotice"));
  });

  it("is scheduled after an import and when the switch is turned on", () => {
    const style = readFileSync(path.resolve(import.meta.dirname, "../_core/style-profile.ts"), "utf8");
    expect(style).toContain("scheduleAdapterVoiceProfileRefresh");
    expect(style).toContain("adapterVoice === true");
    const routers = readFileSync(path.resolve(import.meta.dirname, "../routers.ts"), "utf8");
    expect(routers).toContain("scheduleAdapterVoiceProfileRefresh");
    const service = readFileSync(path.resolve(import.meta.dirname, "../chat/service.ts"), "utf8");
    expect(service).toContain("adapterVoiceProfileSectionForTurn");
  });
});
