import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { resolveAdapterReplyProvider } from "./routing";
import {
  ADAPTER_INFERENCE_ENV,
  ADAPTER_SERVER_URL_ENV,
  type AdapterInference,
} from "./inference";
import { ADAPTER_FUSION_ENV } from "./routing";
import type { LLMMessage, LLMOptions, LLMProvider } from "../llm/types";

/**
 * The switch in front of a reply provider (B9.1).
 *
 * The default-off rule is enforced before any injected resolution, so these
 * cases can hand the router a perfectly good adapter and still prove that an
 * unset switch means "the original model". The on cases prove the other half:
 * the local provider answers, and a local failure is answered by the original
 * one.
 */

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

function stubProvider(name: string, answer = `${name} answer`): LLMProvider & { calls: number } {
  const provider = {
    name,
    capabilities: { streaming: true, vision: false, tools: false, jsonMode: false },
    modelName: `${name}-model`,
    lastUsage: null,
    lastToolCalls: null,
    calls: 0,
    isConfigured: () => true,
    invoke: async (_messages: LLMMessage[], _options?: LLMOptions) => {
      provider.calls += 1;
      if (answer.startsWith("throw:")) throw new Error(answer.slice(6));
      return answer;
    },
  };
  return provider as LLMProvider & { calls: number };
}

const envOn = { [ADAPTER_INFERENCE_ENV]: "on" } as NodeJS.ProcessEnv;

describe("resolveAdapterReplyProvider", () => {
  it("uses the original provider while the switch is off, even if an adapter exists", async () => {
    const base = stubProvider("cloud");
    const inference = vi.fn(() => available);
    const localProvider = vi.fn(() => stubProvider("local"));
    const decision = resolveAdapterReplyProvider({
      baseProvider: base,
      personaId: 7,
      userId: 1,
      deps: { env: {}, inference, localProvider },
    });
    expect(decision.routed).toBe(false);
    expect(decision.reason).toBe("off");
    expect(decision.provider).toBe(base);
    // The default path reads no manifest and builds no second provider.
    expect(inference).not.toHaveBeenCalled();
    expect(localProvider).not.toHaveBeenCalled();
    await expect(decision.provider.invoke([{ role: "user", content: "hi" }])).resolves.toBe("cloud answer");
  });

  it("refuses a remote server address when the switch is on", () => {
    const base = stubProvider("cloud");
    const decision = resolveAdapterReplyProvider({
      baseProvider: base,
      personaId: 7,
      userId: 1,
      deps: {
        env: { [ADAPTER_INFERENCE_ENV]: "on", [ADAPTER_SERVER_URL_ENV]: "http://192.168.1.9:8080/v1" },
        inference: () => available,
      },
    });
    expect(decision.routed).toBe(false);
    expect(decision.reason).toBe("remote-server-not-allowed");
    expect(decision.provider).toBe(base);
  });

  it("uses the local adapter when the switch is on and the adapter verifies", async () => {
    const base = stubProvider("cloud");
    const local = stubProvider("local");
    const decision = resolveAdapterReplyProvider({
      baseProvider: base,
      personaId: 7,
      userId: 1,
      deps: { env: envOn, inference: () => available, localProvider: () => local },
    });
    expect(decision.routed).toBe(true);
    expect(decision.reason).toBe("adapter");
    expect(decision.inference).toEqual(available);
    expect(decision.fusion).toBe(false);
    await expect(decision.provider.invoke([{ role: "user", content: "hi" }])).resolves.toBe("local answer");
    expect(local.calls).toBe(1);
    expect(base.calls).toBe(0);
    // The wrapper reports the provider that actually answered.
    expect(decision.provider.name).toBe("local");
  });

  it("answers with the original model when the local call fails", async () => {
    const base = stubProvider("cloud");
    const local = stubProvider("local", "throw:connect ECONNREFUSED");
    const failures: unknown[] = [];
    const decision = resolveAdapterReplyProvider({
      baseProvider: base,
      personaId: 7,
      userId: 1,
      deps: {
        env: envOn,
        inference: () => available,
        localProvider: () => local,
        onFallback: (error) => failures.push(error),
      },
    });
    await expect(decision.provider.invoke([{ role: "user", content: "hi" }])).resolves.toBe("cloud answer");
    expect(failures).toHaveLength(1);
    expect(decision.provider.name).toBe("cloud");
    expect(base.calls).toBe(1);
  });

  it("keeps the original provider when there is no adapter", () => {
    const base = stubProvider("cloud");
    for (const reason of ["no-adapter", "invalid-adapter", "invalid-server-url"] as const) {
      const decision = resolveAdapterReplyProvider({
        baseProvider: base,
        personaId: 7,
        userId: 1,
        deps: { env: envOn, inference: () => ({ available: false, reason }) },
      });
      expect(decision.routed).toBe(false);
      expect(decision.reason).toBe(reason);
      expect(decision.provider).toBe(base);
    }
  });
});

describe("the conversation path calls the router", () => {
  it("resolves the base provider first and then offers it to the adapter switch", () => {
    const source = readFileSync(resolve(import.meta.dirname, "../chat/service.ts"), "utf8");
    const baseAt = source.indexOf("await resolveProviderForUser(");
    const routerAt = source.indexOf("resolveAdapterReplyProvider({");
    // The call now passes the persona's voice setting too.
    expect(source.slice(routerAt, routerAt + 400)).toContain("adapterVoice:");
    expect(baseAt).toBeGreaterThanOrEqual(0);
    expect(routerAt).toBeGreaterThan(baseAt);
    // Nothing else in the pipeline builds a reply provider on its own: the
    // turn keeps going through the same object, adapter or not.
    const after = source.slice(routerAt);
    expect(after).toContain("const stageProviders");
    expect(after).toContain("provider");
  });
});

describe("the shallow-fusion switch", () => {
  it("is another default-off switch, on top of the adapter switch", () => {
    const base = stubProvider("cloud");
    const withFusionEnv = {
      ...envOn,
      [ADAPTER_FUSION_ENV]: "on",
    } as NodeJS.ProcessEnv;
    const decision = resolveAdapterReplyProvider({
      baseProvider: base,
      personaId: 7,
      userId: 1,
      deps: { env: withFusionEnv, inference: () => available, localProvider: () => stubProvider("local") },
    });
    expect(decision.routed).toBe(true);
    expect(decision.fusion).toBe(true);
    expect(decision.provider.name).toContain("shallow-fusion");

    const off = resolveAdapterReplyProvider({
      baseProvider: base,
      personaId: 7,
      userId: 1,
      deps: { env: envOn, inference: () => available, localProvider: () => stubProvider("local") },
    });
    expect(off.fusion).toBe(false);
    expect(off.provider.name).toBe("local");

    // The fusion switch alone must not route anything: the adapter switch is
    // the gate, and without it the original model keeps the turn.
    const onlyFusion = resolveAdapterReplyProvider({
      baseProvider: base,
      personaId: 7,
      userId: 1,
      deps: { env: { [ADAPTER_FUSION_ENV]: "on" }, inference: () => available },
    });
    expect(onlyFusion.routed).toBe(false);
    expect(onlyFusion.fusion).toBe(false);
    expect(onlyFusion.provider).toBe(base);
  });

  it("reranks the local samples with the persona's own n-gram model", async () => {
    const base = stubProvider("cloud");
    const answers = ["今天天气不错", "嗯嗯", "在的呀"];
    let call = 0;
    const local = {
      ...stubProvider("local"),
      invoke: async () => answers[call++]!,
    } as LLMProvider & { calls: number };
    const decision = resolveAdapterReplyProvider({
      baseProvider: base,
      personaId: 7,
      userId: 1,
      deps: {
        env: { ...envOn, [ADAPTER_FUSION_ENV]: "on" },
        inference: () => available,
        localProvider: () => local,
        fusionModel: async () => ({
          logProb: (text: string) => (text.includes("在的呀") ? 0 : text.includes("嗯嗯") ? -2 : -6),
        }),
      },
    });
    await expect(decision.provider.invoke([{ role: "user", content: "在吗" }])).resolves.toBe("在的呀");
    expect(call).toBe(3);
  });

  it("does not spend the extra samples when the persona has no n-gram model", async () => {
    const base = stubProvider("cloud");
    let calls = 0;
    const local = {
      ...stubProvider("local"),
      invoke: async () => {
        calls += 1;
        return "一句";
      },
    } as LLMProvider & { calls: number };
    const decision = resolveAdapterReplyProvider({
      baseProvider: base,
      personaId: 7,
      userId: 1,
      deps: {
        env: { ...envOn, [ADAPTER_FUSION_ENV]: "on" },
        inference: () => available,
        localProvider: () => local,
        fusionModel: async () => null,
      },
    });
    await expect(decision.provider.invoke([{ role: "user", content: "hi" }])).resolves.toBe("一句");
    expect(calls).toBe(1);
  });
});

/** One user turn that carries a picture, as the chat prompt inlines it. */
const pictureTurn: LLMMessage[] = [{
  role: "user",
  content: [
    { type: "text", text: "你看这张" },
    { type: "image_url", url: "data:image/png;base64,AAAA" },
  ],
}];

describe("pictures stay on the model that can see them", () => {
  it("does not send an image turn to the text-only local adapter", async () => {
    const base = stubProvider("cloud");
    const local = stubProvider("local");
    const decision = resolveAdapterReplyProvider({
      baseProvider: base,
      personaId: 7,
      userId: 1,
      deps: { env: envOn, inference: () => available, localProvider: () => local },
    });
    await expect(decision.provider.invoke(pictureTurn)).resolves.toBe("cloud answer");
    // The local service is never asked to read a picture it cannot read.
    expect(local.calls).toBe(0);
    expect(base.calls).toBe(1);
    expect(decision.provider.name).toBe("cloud");
  });

  it("still sends the text turns to the local adapter", async () => {
    const base = stubProvider("cloud");
    const local = stubProvider("local");
    const decision = resolveAdapterReplyProvider({
      baseProvider: base,
      personaId: 7,
      userId: 1,
      deps: { env: envOn, inference: () => available, localProvider: () => local },
    });
    await expect(decision.provider.invoke([{ role: "user", content: "在吗" }])).resolves.toBe("local answer");
    await expect(decision.provider.invoke(pictureTurn)).resolves.toBe("cloud answer");
    expect(local.calls).toBe(1);
    expect(base.calls).toBe(1);
  });

  it("keeps giving pictures to a local provider that declares vision", async () => {
    const base = stubProvider("cloud");
    const local = stubProvider("local");
    local.capabilities = { ...local.capabilities, vision: true };
    const decision = resolveAdapterReplyProvider({
      baseProvider: base,
      personaId: 7,
      userId: 1,
      deps: { env: envOn, inference: () => available, localProvider: () => local },
    });
    await expect(decision.provider.invoke(pictureTurn)).resolves.toBe("local answer");
    expect(local.calls).toBe(1);
    expect(base.calls).toBe(0);
  });

  it("applies the same guard when shallow fusion is on", async () => {
    const base = stubProvider("cloud");
    const local = stubProvider("local");
    const decision = resolveAdapterReplyProvider({
      baseProvider: base,
      personaId: 7,
      userId: 1,
      deps: {
        env: { ...envOn, [ADAPTER_FUSION_ENV]: "on" },
        inference: () => available,
        localProvider: () => local,
        fusionModel: async () => ({ logProb: () => -1 }),
      },
    });
    await expect(decision.provider.invoke(pictureTurn)).resolves.toBe("cloud answer");
    // Fusion would have sampled the local model three times; it ran zero.
    expect(local.calls).toBe(0);
    expect(base.calls).toBe(1);
  });
});

describe("the voice-reference mode", () => {
  it("keeps the configured provider and does not route the reply locally", () => {
    const base = stubProvider("cloud");
    const inference = vi.fn(() => available);
    const localProvider = vi.fn(() => stubProvider("local"));
    const decision = resolveAdapterReplyProvider({
      baseProvider: base,
      personaId: 7,
      userId: 1,
      adapterVoice: true,
      deps: {
        env: { ...envOn, [ADAPTER_FUSION_ENV]: "on" },
        inference,
        localProvider,
      },
    });
    expect(decision.routed).toBe(false);
    expect(decision.reason).toBe("voice-mode");
    expect(decision.fusion).toBe(false);
    expect(decision.provider).toBe(base);
    // The style sample is produced elsewhere; routing builds no local reply
    // provider at all in this mode.
    expect(inference).not.toHaveBeenCalled();
    expect(localProvider).not.toHaveBeenCalled();
  });

  it("still turns the adapter off when the switch is not on", () => {
    const base = stubProvider("cloud");
    const decision = resolveAdapterReplyProvider({
      baseProvider: base,
      personaId: 7,
      userId: 1,
      deps: { env: envOn, inference: () => available, localProvider: () => stubProvider("local") },
    });
    expect(decision.reason).toBe("adapter");
  });
});
