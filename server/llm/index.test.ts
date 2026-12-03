import { describe, expect, it, vi } from "vitest";
import { LLMService, registry as defaultRegistry } from "./index";
import { ProviderRegistry } from "./provider-registry";
import type { LLMProvider } from "./types";

describe("LLMService retry policy", () => {
  it("honors a provider's single-attempt policy", async () => {
    const invoke = vi.fn().mockRejectedValue(new Error("HTTP 503"));
    const provider: LLMProvider = {
      name: "Atlas",
      maxAttempts: 1,
      capabilities: {
        streaming: false,
        vision: false,
        tools: false,
        jsonMode: false,
      },
      isConfigured: () => true,
      invoke,
    };
    const registry = new ProviderRegistry();
    registry.register(provider);
    registry.setDefault("atlas");

    const service = new LLMService(registry);

    await expect(service.invoke({ messages: [] })).rejects.toThrow("HTTP 503");
    expect(invoke).toHaveBeenCalledTimes(1);
  });
});

describe("OpenDesignGo provider preset", () => {
  it("registers OpenDesignGo with default endpoint and model", () => {
    const provider = defaultRegistry.get("opendesigngo");
    expect(provider).toBeDefined();
    expect(provider?.name).toBe("OpenDesignGo");
    expect(provider?.baseUrl).toBe("https://amr-link.open-design.ai/v1");
    expect(provider?.modelName).toBe("deepseek-v4.1-flash");
  });

  it("builds a configured per-user instance from the preset defaults", () => {
    const built = defaultRegistry.build("OpenDesignGo", { apiKey: "test-key" });
    expect(built).toBeDefined();
    expect(built?.isConfigured()).toBe(true);
    expect(built?.baseUrl).toBe("https://amr-link.open-design.ai/v1");
    expect(built?.modelName).toBe("deepseek-v4.1-flash");

    const overridden = defaultRegistry.build("OpenDesignGo", {
      apiKey: "test-key",
      model: "custom-model",
    });
    expect(overridden?.modelName).toBe("custom-model");
  });
});
