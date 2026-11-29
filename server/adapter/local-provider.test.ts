import { describe, expect, it } from "vitest";
import { LocalAdapterProvider, createLocalAdapterProvider } from "./local-provider";
import type {
  LLMMessage,
  LLMOptions,
  LLMProvider,
  LLMStreamChunk,
  LLMUsage,
} from "../llm/types";
import type { AdapterInference } from "./inference";

/**
 * The request the local adapter provider sends (B9.1).
 *
 * The one thing that makes the request an *adapter* request is the
 * `adapters` field naming the verified directory; the model name has to stay
 * the local server's own alias so it does not reload the weights. A stub
 * client captures both without a real service.
 */

const inference: Extract<AdapterInference, { available: true }> = {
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

function stubInner() {
  const invokes: Array<{ messages: LLMMessage[]; options?: LLMOptions }> = [];
  const usage: LLMUsage = { promptTokens: 5, completionTokens: 2 };
  const inner: LLMProvider = {
    name: "stub-local",
    baseUrl: "http://127.0.0.1:8080/v1",
    modelName: "default_model",
    capabilities: { streaming: true, vision: false, tools: false, jsonMode: false },
    lastUsage: usage,
    lastToolCalls: null,
    isConfigured: () => true,
    invoke: async (messages, options) => {
      invokes.push({ messages, options });
      return "从本地适配器来的一句话";
    },
    stream: async function* (messages, options) {
      invokes.push({ messages, options });
      yield { text: "从" };
      yield { text: "本地" };
    },
  };
  return { inner, invokes, usage };
}

describe("LocalAdapterProvider", () => {
  it("adds the adapter directory to the request and keeps the model alias", async () => {
    const { inner, invokes } = stubInner();
    const provider = new LocalAdapterProvider(inner, "/data/adapters/7");
    const text = await provider.invoke([{ role: "user", content: "在吗" }], { temperature: 0.7 });
    expect(text).toBe("从本地适配器来的一句话");
    expect(invokes).toHaveLength(1);
    expect(invokes[0]!.options?.extraBody).toEqual({ adapters: "/data/adapters/7" });
    expect(invokes[0]!.options?.temperature).toBe(0.7);
    expect(provider.modelName).toBe("default_model");
    expect(provider.baseUrl).toBe("http://127.0.0.1:8080/v1");
    expect(provider.name).toBe("stub-local");
  });

  it("merges the adapter field into a user's own private request fields", async () => {
    const { inner, invokes } = stubInner();
    const provider = new LocalAdapterProvider(inner, "/data/adapters/7");
    await provider.invoke([{ role: "user", content: "hi" }], { extraBody: { top_k: 40 } });
    expect(invokes[0]!.options?.extraBody).toEqual({ top_k: 40, adapters: "/data/adapters/7" });
  });

  it("does not send the mlx-only adapter field to the other backends", async () => {
    const { inner, invokes } = stubInner();
    const provider = new LocalAdapterProvider(inner, "/data/adapters/7", "peft");
    await provider.invoke([{ role: "user", content: "hi" }], { extraBody: { top_k: 40 } });
    // The PEFT/llama.cpp server loads its adapter at start-up; the request
    // must not pretend otherwise.
    expect(invokes[0]!.options?.extraBody).toEqual({ top_k: 40 });
  });

  it("adopts the inner provider's usage and tool calls", async () => {
    const { inner, usage } = stubInner();
    const provider = new LocalAdapterProvider(inner, "/data/adapters/7");
    expect(provider.lastUsage).toBeNull();
    await provider.invoke([{ role: "user", content: "hi" }]);
    expect(provider.lastUsage).toEqual(usage);
  });

  it("streams with the same request fields", async () => {
    const { inner, invokes } = stubInner();
    const provider = new LocalAdapterProvider(inner, "/data/adapters/7");
    const chunks: LLMStreamChunk[] = [];
    for await (const chunk of provider.stream!([{ role: "user", content: "hi" }])) chunks.push(chunk);
    expect(chunks.map((chunk) => chunk.text)).toEqual(["从", "本地"]);
    expect(invokes[0]!.options?.extraBody).toEqual({ adapters: "/data/adapters/7" });
  });

  it("declares what it cannot do, so the pipeline does not send tools or images", () => {
    const { inner } = stubInner();
    const provider = new LocalAdapterProvider(inner, "/data/adapters/7");
    expect(provider.capabilities).toEqual({
      streaming: true,
      vision: false,
      tools: false,
      jsonMode: false,
    });
    expect(provider.maxAttempts).toBe(1);
    expect(provider.isConfigured()).toBe(true);
  });

  it("builds the OpenAI-compatible client aimed at the loopback service", () => {
    const { inner } = stubInner();
    const provider = createLocalAdapterProvider(inference, { inner });
    expect(provider.name).toBe("stub-local");
    // The factory without an injected client still points at the resolved
    // server and model; the stub case proves the wiring, not the network.
    const production = createLocalAdapterProvider(inference);
    expect(production.baseUrl).toBe("http://127.0.0.1:8080/v1");
    expect(production.modelName).toBe("default_model");
    expect(production.isConfigured()).toBe(true);
  });
});
