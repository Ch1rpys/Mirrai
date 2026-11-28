import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { resolveAdapterReplyProvider } from "./routing";
import {
  ADAPTER_INFERENCE_ENV,
  ADAPTER_SERVER_URL_ENV,
  type AdapterInference,
} from "./inference";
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
      deps: { env: envOn, inference: () => available, localProvider: () => local },
    });
    expect(decision.routed).toBe(true);
    expect(decision.reason).toBe("adapter");
    expect(decision.inference).toEqual(available);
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
    const routerAt = source.indexOf("resolveAdapterReplyProvider({ baseProvider, personaId: persona.id })");
    expect(baseAt).toBeGreaterThanOrEqual(0);
    expect(routerAt).toBeGreaterThan(baseAt);
    // Nothing else in the pipeline builds a reply provider on its own: the
    // turn keeps going through the same object, adapter or not.
    const after = source.slice(routerAt);
    expect(after).toContain("const stageProviders");
    expect(after).toContain("provider");
  });
});
