import { describe, expect, it, vi, beforeEach } from "vitest";

/**
 * Running the ruler.
 *
 * The ruler has to survive the real world: a provider that times out on
 * one line, a persona with no rules, a case the model answers with
 * nothing. A measurement that stops at the first bad answer is not a
 * measurement — it is a coin toss.
 */
const invokeWithProvider = vi.fn();
const buildPromptForPersona = vi.fn();

vi.mock("../llm", () => ({
  llmService: {
    invoke: (...a: unknown[]) => invokeWithProvider(...a),
    invokeWithProvider: (...a: unknown[]) => invokeWithProvider(...a),
  },
}));

function stubProvider(name: string) {
  return {
    name,
    isConfigured: () => true,
    invoke: (...a: unknown[]) => invokeWithProvider(...a),
  };
}

vi.mock("../llm/user-provider", () => ({
  resolveProviderForUser: async (params?: { providerName?: string }) =>
    stubProvider(params?.providerName ?? "test"),
  resolveProviderForPurpose: async (params?: { providerName?: string }) =>
    stubProvider(params?.providerName ?? "test"),
  resolveProviderForPurposeWithOwnership: async (params?: { providerName?: string }) => ({
    provider: stubProvider(params?.providerName ?? "test"),
    owned: false,
  }),
}));

vi.mock("../chat/prompt", () => ({
  buildPromptForPersona: (...a: unknown[]) => buildPromptForPersona(...a),
  buildPromptBundleForPersona: async (...a: unknown[]) => {
    const prompt = await buildPromptForPersona(...a);
    return typeof prompt === "string" ? { prompt } : prompt;
  },
}));

import { EVAL_DEFAULT_MAX_TOKENS, layerOverridesForEval, previewLayersUsed, runEval } from "./run";
import { measureFingerprint } from "@shared/style-fingerprint";
import { encodingForModel } from "js-tiktoken";
import type { EvalCaseData } from "./dataset";
import * as generate from "../chat/generate";

const persona = {
  id: 1,
  userId: 1,
  name: "小A",
  emotionalState: "warm",
  timezone: "Asia/Shanghai",
  relationshipDesc: "前女友",
  togetherFrom: "2021-06-15",
  togetherTo: null,
  personaData: {
    personality: "温柔",
    speakingStyle: "短句",
    microRules: [
      {
        id: "r1",
        trigger: ["随便你"],
        meaning: "她真的生气了",
        rendering: "更短、更冷",
        confidence: 1,
        source: "manual",
        verified: true,
        evidence: [],
      },
    ],
  },
} as any;

function cases(): EvalCaseData[] {
  return [
    {
      context: [
        { role: "user", content: "在吗", timestamp: null },
        { role: "assistant", content: "在的", timestamp: null },
      ],
      expected: { role: "assistant", content: "嗯嗯", timestamp: null },
      expectedState: null,
    },
    {
      context: [
        { role: "user", content: "今天好累", timestamp: null },
        { role: "assistant", content: "怎么了", timestamp: null },
      ],
      expected: { role: "assistant", content: "早点睡", timestamp: null },
      expectedState: null,
    },
  ];
}

beforeEach(() => {
  invokeWithProvider.mockReset();
  buildPromptForPersona.mockReset();
  buildPromptForPersona.mockResolvedValue("【系统】");
  invokeWithProvider.mockResolvedValue("嗯嗯");
});

describe("previewing the layers", () => {
  it("accepts --without inSession and keeps the act layer on", () => {
    const overrides = layerOverridesForEval({ without: ["inSession"] });
    expect(overrides.inSession).toBe(false);
    expect(overrides.act).toBe(true);
    expect(overrides.actClusters).toBeUndefined();
    // The old ablation still works and owns the share line too.
    const actOff = layerOverridesForEval({ without: ["act"] });
    expect(actOff.act).toBe(false);
    expect(actOff.inSession).toBeUndefined();
  });

  it("plans the data layers an ablation would actually run", async () => {
    const fingerprint = measureFingerprint(
      Array.from({ length: 40 }, (_, i) => ({
        role: "assistant" as const,
        content: `在的呀${i % 3}`,
        kind: "text",
      })),
    );
    expect(fingerprint).not.toBeNull();
    const previewed = {
      ...persona,
      styleProfile: {
        version: 1,
        measuredAt: "2023-01-01T00:00:00.000Z",
        recordsVersion: "40:40",
        fingerprint,
        samplePool: { any: ["在的呀", "好呀", "嗯嗯"] },
      },
    };
    const layers = await previewLayersUsed({
      persona: previewed,
      userId: 1,
      cases: cases(),
      locale: "zh",
      variant: "default",
      rerank: false,
    });
    expect(layers).toEqual(
      expect.arrayContaining(["projection", "lengthCap", "styleReminder"]),
    );
    expect(layers.length).toBeGreaterThan(5);
  });
});

describe("running the cases", () => {
  it("scores what the persona said", async () => {
    const metrics = await runEval({
      persona,
      userId: 1,
      cases: cases(),
      trainingTexts: ["嗯嗯", "怎么了", "早点睡"],
    });
    expect(metrics.cases).toBe(2);
    expect(metrics.overlap).toBeGreaterThan(0);
  });

  it("prompts the persona the way the conversation does", async () => {
    await runEval({
      persona,
      userId: 1,
      cases: cases(),
      trainingTexts: ["嗯嗯"],
    });
    expect(buildPromptForPersona).toHaveBeenCalled();
    const context = buildPromptForPersona.mock.calls[0][0] as any;
    expect(context.persona).toBe(persona);
  });

  it("keeps the persona's rules by default", async () => {
    await runEval({
      persona,
      userId: 1,
      cases: cases(),
      trainingTexts: ["嗯嗯"],
    });
    const context = buildPromptForPersona.mock.calls[0][0] as any;
    // Undefined means "the persona's own rules"; null means "off".
    expect(context.microRules).toBeUndefined();
  });

  it("switches the rules off for the control run", async () => {
    await runEval({
      persona,
      userId: 1,
      cases: cases(),
      trainingTexts: ["嗯嗯"],
      variant: "withoutRules",
    });
    const context = buildPromptForPersona.mock.calls[0][0] as any;
    expect(context.microRules).toBeNull();
    expect(context.imperfectionProfile).toBeNull();
  });

  it("never offers a tool to an evaluation turn (C9.4)", async () => {
    await runEval({
      persona,
      userId: 1,
      cases: cases(),
      trainingTexts: ["嗯嗯"],
    });
    expect(invokeWithProvider.mock.calls.length).toBeGreaterThan(0);
    for (const call of invokeWithProvider.mock.calls) {
      const params = call[1] as { options?: { tools?: unknown; toolChoice?: unknown } } | undefined;
      expect(params?.options?.tools).toBeUndefined();
      expect(params?.options?.toolChoice).toBeUndefined();
    }
  });

  it("carries the endpoint's stored request switches through the evaluation path (B9.3)", async () => {
    // Chat carries the user's configuration on the turn. The evaluation
    // has no turn-level configuration, so before the fix the ruler sent a
    // different request than the conversation did — `--without logitBias`
    // measured nothing on a compatible gateway. The provider instance now
    // carries the switches of the row it was built from.
    const fingerprint = measureFingerprint(
      Array.from({ length: 40 }, (_, i) => ({
        role: "assistant" as const,
        content: `在的呀${i % 3}`,
        kind: "text",
      })),
    );
    expect(fingerprint).not.toBeNull();
    const measured = {
      ...persona,
      styleProfile: {
        version: 1,
        measuredAt: "2023-01-01T00:00:00.000Z",
        recordsVersion: "40:40",
        fingerprint: { ...fingerprint, never: ["呢", "～"] },
      },
      behaviorProfile: {
        samples: 40,
        replyGapMedianSec: 40,
        replyGapLogSigma: 0.8,
        burstSizes: [1, 2],
        proactiveRate: 0,
        newlineRate: 0,
        activeHours: [12],
      },
    };
    const provider = {
      ...stubProvider("Custom"),
      baseUrl: "https://proxy.example.com/v1",
      modelName: "gpt-4o",
      extraConfig: { supportsLogitBias: true, supportsGrammar: true },
    } as any;

    await runEval({
      persona: measured,
      userId: 1,
      cases: cases(),
      trainingTexts: ["嗯嗯"],
      provider,
      rerank: false,
    });

    const request = invokeWithProvider.mock.calls[0][1] as any;
    const encoder = encodingForModel("gpt-4o");
    expect(request.options.logitBias).toEqual({
      [String(encoder.encode("呢")[0])]: -100,
      [String(encoder.encode("～")[0])]: -100,
    });
    expect(String(request.options.extraBody?.grammar)).toContain("(nl line){0,1}");
  });

  it("does not stop at the first line the provider fails on", async () => {
    invokeWithProvider
      .mockRejectedValueOnce(new Error("provider exploded"))
      .mockResolvedValue("早点睡");

    const metrics = await runEval({
      persona,
      userId: 1,
      cases: cases(),
      trainingTexts: ["嗯嗯"],
    });
    // The failed case is skipped; the other one is still scored.
    expect(metrics.cases).toBe(1);
  });

  it("keeps the provider's own error with the run", async () => {
    invokeWithProvider
      .mockRejectedValueOnce(new Error("provider exploded"))
      .mockResolvedValue("早点睡");

    const metrics = await runEval({
      persona,
      userId: 1,
      cases: cases(),
      trainingTexts: ["嗯嗯"],
    });

    // The caller — the audition in particular — has to be able to tell
    // a measured run from a run that mostly failed, and to say why in
    // the provider's own words instead of a fixed sentence.
    expect(metrics.attemptedCases).toBe(2);
    expect(metrics.failedCases).toBe(1);
    expect(metrics.failureReasons).toEqual(["provider exploded"]);
  });

  it("skips a case the model answered with nothing", async () => {
    invokeWithProvider.mockResolvedValueOnce("   ").mockResolvedValue("早点睡");
    const metrics = await runEval({
      persona,
      userId: 1,
      cases: cases(),
      trainingTexts: ["嗯嗯"],
    });
    expect(metrics.cases).toBe(1);
  });

  it("reports how far it got", async () => {
    const progress: number[] = [];
    await runEval({
      persona,
      userId: 1,
      cases: cases(),
      trainingTexts: ["嗯嗯"],
      onProgress: (done) => progress.push(done),
    });
    expect(progress).toEqual([1, 2]);
  });

  it("says so when there is no provider at all", async () => {
    const module = await import("../llm/user-provider");
    vi.spyOn(module, "resolveProviderForUser").mockResolvedValueOnce(undefined as any);
    await expect(
      runEval({ persona, userId: 1, cases: cases(), trainingTexts: ["嗯嗯"] }),
    ).rejects.toThrow(/provider/i);
  });

  it("skips a case the provider answered with something that is not a line", async () => {
    invokeWithProvider
      .mockResolvedValueOnce({ text: "早点睡" } as any)
      .mockResolvedValue("早点睡");

    const metrics = await runEval({
      persona,
      userId: 1,
      cases: cases(),
      trainingTexts: ["嗯嗯"],
    });

    // A provider that answers with something else has misbehaved, and
    // the case is skipped rather than scored against nonsense.
    expect(metrics.cases).toBe(1);
  });

  it("reports progress even for the case it had to skip", async () => {
    const progress: number[] = [];
    invokeWithProvider.mockResolvedValueOnce("   ").mockResolvedValue("早点睡");

    await runEval({
      persona,
      userId: 1,
      cases: cases(),
      trainingTexts: ["嗯嗯"],
      onProgress: (done) => progress.push(done),
    });

    expect(progress).toEqual([1, 2]);
  });

  it("shows the persona the conversation the way the chat does", async () => {
    await runEval({
      persona,
      userId: 1,
      cases: cases(),
      trainingTexts: ["嗯嗯"],
    });

    const request = invokeWithProvider.mock.calls[0][1] as any;
    expect(request.messages[0]).toEqual({ role: "system", content: "【系统】" });
    expect(request.messages[1]).toEqual({ role: "user", content: "在吗" });
    expect(request.messages[2]).toEqual({ role: "assistant", content: "在的" });
    // The line that was held out must not be in the conversation, or the
    // persona could copy it back.
    expect(request.messages.some((m: any) => m.content === "嗯嗯")).toBe(false);
  });

  it("asks for enough room for a reasoning model by default", async () => {
    await runEval({
      persona,
      userId: 1,
      cases: cases(),
      trainingTexts: ["嗯嗯"],
    });

    const request = invokeWithProvider.mock.calls[0][1] as any;
    expect(request.options.maxTokens).toBe(EVAL_DEFAULT_MAX_TOKENS);
    expect(request.options.temperature).toBe(0.7);
  });

  it("takes the size and the temperature it was given", async () => {
    await runEval({
      persona,
      userId: 1,
      cases: cases(),
      trainingTexts: ["嗯嗯"],
      maxTokens: 50,
      temperature: 0.1,
    });

    const request = invokeWithProvider.mock.calls[0][1] as any;
    expect(request.options.maxTokens).toBe(50);
    expect(request.options.temperature).toBe(0.1);
  });

  it("passes the language it was given to the prompt", async () => {
    await runEval({
      persona,
      userId: 1,
      cases: cases(),
      trainingTexts: ["嗯嗯"],
      locale: "en",
    });

    const context = buildPromptForPersona.mock.calls[0][0] as any;
    expect(context.locale).toBe("en");
  });

  it("generates k lines for each case when asked", async () => {
    await runEval({
      persona,
      userId: 1,
      cases: cases(),
      trainingTexts: ["嗯嗯"],
      samplesPerCase: 3,
    });
    expect(invokeWithProvider).toHaveBeenCalledTimes(6);
  });

  it("samples the act against the held-out line's own state", async () => {
    const spy = vi.spyOn(generate, "planTurn");
    await runEval({
      persona,
      userId: 1,
      cases: [
        {
          context: [{ role: "user", content: "在吗", timestamp: null }],
          expected: {
            role: "assistant",
            content: "哦。",
            timestamp: new Date("2022-03-01T15:00:00.000Z"),
          },
          expectedState: "distant",
          dayPart: "night",
          periodId: "p1",
        },
      ],
      trainingTexts: ["嗯嗯"],
    });
    expect(spy).toHaveBeenCalled();
    const input = spy.mock.calls[0][0];
    expect(input.actCondition?.emotion).toBe("distant");
    expect(input.actCondition?.dayPart).toBe("night");
    expect(input.periodId).toBe("p1");
    spy.mockRestore();
  });

  it("measures the rules-only run the same way as the default one", async () => {
    await runEval({
      persona,
      userId: 1,
      cases: cases(),
      trainingTexts: ["嗯嗯"],
      variant: "withRulesOnly",
    });

    const context = buildPromptForPersona.mock.calls[0][0] as any;
    // The rules stay on; the per-state imperfection goes off. An arm
    // called "rules only" that also carried the imperfection would
    // measure the same persona twice and call it a comparison.
    expect(context.microRules).toBeUndefined();
    expect(context.imperfectionProfile).toBeNull();
  });

  it("sends two-stage eval calls to the persona's planner and voice providers", async () => {
    invokeWithProvider
      .mockResolvedValueOnce('{"gist":"吃饭","mentions":[],"length":"short"}')
      .mockResolvedValue("嗯嗯");
    await runEval({
      persona: {
        ...persona,
        settings: {
          layers: { twoStage: true },
          providers: { planner: "planner-llm", voice: "voice-llm" },
        },
      },
      userId: 1,
      cases: [cases()[0]!],
      trainingTexts: ["嗯嗯"],
    });
    expect(invokeWithProvider.mock.calls[0][0]).toMatchObject({ name: "planner-llm" });
    expect(invokeWithProvider.mock.calls[1][0]).toMatchObject({ name: "voice-llm" });
  });

  it("takes the table's fixed reply for a held-out line it covers (B2.2 做法 5)", async () => {
    // The manual asks the evaluation path to go through the same planner
    // as the chat, so a held-out line the ritual table covers must be
    // answered with one of the person's own replies, without a model
    // call. Nothing covered that wiring before.
    const ritualPersona = {
      ...persona,
      styleProfile: {
        version: 1,
        measuredAt: "2023-01-01T00:00:00.000Z",
        recordsVersion: "40:40",
        rituals: [
          {
            trigger: "晚安",
            variants: ["晚安"],
            n: 20,
            replies: [
              { text: "晚安呀", n: 15, recordId: 7 },
              { text: "睡啦", n: 5, recordId: 8 },
            ],
            coverage: 0.9,
          },
        ],
      },
    };
    const ritualCase = {
      context: [{ role: "user" as const, content: "晚安", timestamp: null }],
      expected: { role: "assistant" as const, content: "嗯嗯", timestamp: null },
      expectedState: null,
    };

    const metrics = await runEval({
      persona: ritualPersona,
      userId: 1,
      cases: [ritualCase],
      trainingTexts: ["晚安呀"],
      samplesPerCase: 1,
    });

    expect(invokeWithProvider).not.toHaveBeenCalled();
    expect(metrics.cases).toBe(1);
    expect(["晚安呀", "睡啦"]).toContain(metrics.scores[0]!.generatedText);
  });
});
