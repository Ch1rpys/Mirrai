import { describe, expect, it } from "vitest";
import { ShallowFusionProvider, createShallowFusionProvider } from "./fusion-provider";
import type { CharProbabilityModel } from "./types";
import type { LLMMessage, LLMOptions, LLMProvider, LLMUsage } from "../llm/types";

/**
 * The shallow-fusion runtime (B9.2).
 *
 * The provider samples the local model a few times and lets the persona's
 * character n-gram model pick. These cases pin the parts that can go wrong
 * without a real model: how many samples are spent, what happens when the
 * persona has no n-gram model, when a sample fails, and what the usage row
 * says afterwards.
 */

const known: CharProbabilityModel = {
  logProb: (text: string) => (text === "在的呀" ? 0 : text === "嗯嗯" ? -2 : -10),
};

function stubInner(answers: Array<string | Error>): LLMProvider & { calls: number } {
  const provider = {
    name: "stub-local",
    capabilities: { streaming: true, vision: false, tools: false, jsonMode: false },
    modelName: "default_model",
    lastUsage: null as LLMUsage | null,
    lastToolCalls: null,
    maxAttempts: 1,
    calls: 0,
    isConfigured: () => true,
    invoke: async (_messages: LLMMessage[], _options?: LLMOptions) => {
      const answer = answers[provider.calls] ?? answers[answers.length - 1]!;
      provider.calls += 1;
      if (answer instanceof Error) throw answer;
      provider.lastUsage = { promptTokens: 4, completionTokens: 2 };
      return answer;
    },
  };
  return provider as LLMProvider & { calls: number };
}

describe("ShallowFusionProvider", () => {
  it("samples three lines and returns the one closest to their writing", async () => {
    const inner = stubInner(["今天天气不错，出去走走吧", "嗯嗯", "在的呀"]);
    const provider = createShallowFusionProvider(inner, async () => known);
    await expect(provider.invoke([{ role: "user", content: "在吗" }])).resolves.toBe("在的呀");
    expect(inner.calls).toBe(3);
    expect(provider.name).toBe("stub-local+shallow-fusion");
  });

  it("does not stream, because the winner is only known at the end", () => {
    const provider = new ShallowFusionProvider(stubInner(["a"]), async () => known);
    expect(provider.capabilities.streaming).toBe(false);
    expect((provider as LLMProvider).stream).toBeUndefined();
    expect(provider.modelName).toBe("default_model");
    expect(provider.isConfigured()).toBe(true);
  });

  it("falls back to one sample when the persona has no n-gram model", async () => {
    const inner = stubInner(["第一句", "第二句", "第三句"]);
    const provider = createShallowFusionProvider(inner, async () => null);
    await expect(provider.invoke([{ role: "user", content: "hi" }])).resolves.toBe("第一句");
    expect(inner.calls).toBe(1);
  });

  it("falls back to one sample when the model cannot be loaded", async () => {
    const inner = stubInner(["唯一一句"]);
    const provider = createShallowFusionProvider(inner, async () => {
      throw new Error("records unreadable");
    });
    await expect(provider.invoke([{ role: "user", content: "hi" }])).resolves.toBe("唯一一句");
    expect(inner.calls).toBe(1);
  });

  it("loads the model once, not once per reply", async () => {
    let loads = 0;
    const provider = createShallowFusionProvider(stubInner(["在的呀"]), async () => {
      loads += 1;
      return known;
    });
    await provider.invoke([{ role: "user", content: "一" }]);
    await provider.invoke([{ role: "user", content: "二" }]);
    expect(loads).toBe(1);
  });

  it("skips a failed sample and keeps the ones that worked", async () => {
    const inner = stubInner([new Error("timeout"), "嗯嗯", "在的呀"]);
    const provider = createShallowFusionProvider(inner, async () => known);
    await expect(provider.invoke([{ role: "user", content: "在吗" }])).resolves.toBe("在的呀");
    expect(inner.calls).toBe(3);
  });

  it("throws when every sample failed, so the outer fallback answers", async () => {
    const inner = stubInner([new Error("down"), new Error("still down"), new Error("last error")]);
    const provider = createShallowFusionProvider(inner, async () => known);
    await expect(provider.invoke([{ role: "user", content: "hi" }])).rejects.toThrow("last error");
    expect(inner.calls).toBe(3);
  });

  it("sums the usage of the samples it actually ran", async () => {
    const inner = stubInner(["今天天气不错", "嗯嗯", "在的呀"]);
    const provider = createShallowFusionProvider(inner, async () => known);
    await provider.invoke([{ role: "user", content: "在吗" }]);
    expect(provider.lastUsage).toEqual({ promptTokens: 12, completionTokens: 6 });
  });

  it("passes the options through untouched", async () => {
    const seen: Array<LLMOptions | undefined> = [];
    const inner = stubInner(["嗯嗯"]);
    const spy: LLMProvider & { calls: number } = Object.assign(inner, {
      invoke: async (_messages: LLMMessage[], options?: LLMOptions) => {
        seen.push(options);
        return "嗯嗯";
      },
    });
    const provider = createShallowFusionProvider(spy, async () => known, { samples: 2 });
    await provider.invoke([{ role: "user", content: "hi" }], { temperature: 0.9 });
    expect(seen).toHaveLength(2);
    expect(seen[0]).toMatchObject({ temperature: 0.9 });
  });

  it("honours a smaller sample count but never goes below two", async () => {
    const two = createShallowFusionProvider(stubInner(["甲", "乙"]), async () => known, { samples: 2 });
    expect(two).toBeInstanceOf(ShallowFusionProvider);
    const inner = stubInner(["甲", "乙", "丙", "丁"]);
    const capped = createShallowFusionProvider(inner, async () => known, { samples: 1 });
    await capped.invoke([{ role: "user", content: "hi" }]);
    expect(inner.calls).toBe(2);
  });
});
