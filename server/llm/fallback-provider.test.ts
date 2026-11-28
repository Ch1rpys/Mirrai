import { describe, expect, it, vi } from "vitest";
import { withFallbackProvider } from "./fallback-provider";
import type {
  LLMMessage,
  LLMOptions,
  LLMProvider,
  LLMStreamChunk,
  LLMUsage,
} from "./types";

/**
 * The provider fallback wrapper (B9.1).
 *
 * The local adapter is in front of the user's configured model. These cases
 * are the promise that the new path can only add: when the original model
 * would have answered, the answer is still there — and when the local path
 * fails after it already produced text, it is not silently replaced.
 */

type Behavior = {
  invoke?: (messages: LLMMessage[], options?: LLMOptions) => Promise<string>;
  stream?: (messages: LLMMessage[], options?: LLMOptions) => AsyncGenerator<LLMStreamChunk>;
};

function provider(name: string, behavior: Behavior, extra: Partial<LLMProvider> = {}): LLMProvider {
  const base: LLMProvider = {
    name,
    capabilities: { streaming: true, vision: false, tools: false, jsonMode: false },
    modelName: `${name}-model`,
    lastUsage: null,
    lastToolCalls: null,
    isConfigured: () => true,
    invoke: behavior.invoke ?? (async () => `${name} says hi`),
  };
  if (behavior.stream) base.stream = behavior.stream;
  return Object.assign(base, extra);
}

async function collect(stream: AsyncIterable<LLMStreamChunk>): Promise<string[]> {
  const out: string[] = [];
  for await (const chunk of stream) out.push(chunk.text);
  return out;
}

describe("withFallbackProvider", () => {
  it("uses the primary when it answers, and stays quiet", async () => {
    const hook = vi.fn();
    const provider_ = withFallbackProvider(provider("local", {}), provider("cloud", {}), { onFallback: hook });
    await expect(provider_.invoke([{ role: "user", content: "在吗" }])).resolves.toBe("local says hi");
    expect(provider_.name).toBe("local");
    expect(provider_.modelName).toBe("local-model");
    expect(hook).not.toHaveBeenCalled();
  });

  it("answers with the fallback when the primary throws, and reports the failure", async () => {
    const hook = vi.fn();
    const failure = new Error("connect ECONNREFUSED 127.0.0.1:8080");
    const provider_ = withFallbackProvider(
      provider("local", { invoke: async () => { throw failure; } }),
      provider("cloud", {}),
      { onFallback: hook },
    );
    await expect(provider_.invoke([{ role: "user", content: "在吗" }])).resolves.toBe("cloud says hi");
    expect(hook).toHaveBeenCalledTimes(1);
    expect(hook).toHaveBeenCalledWith(failure, "invoke");
    // The ledger must name the provider that actually answered.
    expect(provider_.name).toBe("cloud");
    expect(provider_.modelName).toBe("cloud-model");
  });

  it("reports the serving provider's usage and tool calls", async () => {
    const usage: LLMUsage = { promptTokens: 11, completionTokens: 3 };
    const fallback = provider("cloud", {}, { lastUsage: usage, lastToolCalls: null });
    const primary = provider("local", { invoke: async () => { throw new Error("down"); } });
    const provider_ = withFallbackProvider(primary, fallback);
    await provider_.invoke([{ role: "user", content: "hi" }]);
    expect(provider_.lastUsage).toEqual(usage);
  });

  it("throws when neither provider answers, and keeps the fallback's error", async () => {
    const provider_ = withFallbackProvider(
      provider("local", { invoke: async () => { throw new Error("local down"); } }),
      provider("cloud", { invoke: async () => { throw new Error("cloud also down"); } }),
    );
    await expect(provider_.invoke([{ role: "user", content: "hi" }])).rejects.toThrow("cloud also down");
  });

  it("streams the primary without touching the fallback", async () => {
    const primary = provider("local", {
      stream: async function* () {
        yield { text: "在" };
        yield { text: "的" };
      },
    });
    const provider_ = withFallbackProvider(primary, provider("cloud", {}));
    await expect(collect(provider_.stream!([{ role: "user", content: "在吗" }]))).resolves.toEqual(["在", "的"]);
    expect(provider_.name).toBe("local");
  });

  it("falls back before the first chunk, but not after one", async () => {
    const before = provider("local", {
      stream: async function* () {
        throw new Error("no server");
        yield { text: "never" };
      },
    });
    const recovered = withFallbackProvider(before, provider("cloud", {
      stream: async function* () {
        yield { text: "cloud" };
      },
    }));
    await expect(collect(recovered.stream!([{ role: "user", content: "hi" }]))).resolves.toEqual(["cloud"]);
    expect(recovered.name).toBe("cloud");

    const midway = provider("local", {
      stream: async function* () {
        yield { text: "半" };
        throw new Error("dropped");
      },
    });
    const split = withFallbackProvider(midway, provider("cloud", {
      stream: async function* () {
        yield { text: "cloud" };
      },
    }));
    await expect(collect(split.stream!([{ role: "user", content: "hi" }]))).rejects.toThrow("dropped");
  });

  it("keeps the primary's capabilities and the fallback's retry budget", () => {
    const primary = provider("local", {}, { maxAttempts: 1 });
    const fallback = provider("cloud", {}, { maxAttempts: 5 });
    const provider_ = withFallbackProvider(primary, fallback);
    expect(provider_.capabilities).toEqual(primary.capabilities);
    expect(provider_.maxAttempts).toBe(5);
    expect(provider_.isConfigured()).toBe(true);
  });

  it("transcribes with whichever side can, and only when one can", async () => {
    const without = withFallbackProvider(provider("local", {}), provider("cloud", {}));
    expect(without.transcribe).toBeUndefined();

    const fallback = provider("cloud", {}, {
      transcribe: async () => "转写结果",
    });
    const withTranscription = withFallbackProvider(
      provider("local", { invoke: async () => { throw new Error("no local"); } }),
      fallback,
    );
    await expect(withTranscription.transcribe!(Buffer.from("x"), "a.webm")).resolves.toBe("转写结果");
  });
});

describe("skipPrimary", () => {
  const pictureTurn: LLMMessage[] = [{
    role: "user",
    content: [
      { type: "text", text: "你看这张" },
      { type: "image_url", url: "data:image/png;base64,AAAA" },
    ],
  }];

  it("sends a request the primary cannot serve straight to the fallback", async () => {
    const hook = vi.fn((
      messages: LLMMessage[],
      _options?: LLMOptions,
      _context?: "invoke" | "stream",
    ) => messages.some((message) => Array.isArray(message.content)));
    const failures = vi.fn();
    const primary = provider("local", {});
    const provider_ = withFallbackProvider(primary, provider("cloud", {}), {
      skipPrimary: hook,
      onFallback: failures,
    });
    await expect(provider_.invoke(pictureTurn)).resolves.toBe("cloud says hi");
    expect(hook).toHaveBeenCalledTimes(1);
    expect(hook.mock.calls[0]![2]).toBe("invoke");
    // Skipping is a decision, not a failure: no fallback warning is reported.
    expect(failures).not.toHaveBeenCalled();
    expect(provider_.name).toBe("cloud");
  });

  it("does not skip when the hook says the primary can serve the turn", async () => {
    const primary = provider("local", {});
    const provider_ = withFallbackProvider(primary, provider("cloud", {}), {
      skipPrimary: () => false,
    });
    await expect(provider_.invoke([{ role: "user", content: "在吗" }])).resolves.toBe("local says hi");
  });

  it("skips the primary's stream too, and throws if the fallback cannot stream", async () => {
    const cloud = provider("cloud", {
      stream: async function* () {
        yield { text: "cloud" };
      },
    });
    const skipped = withFallbackProvider(provider("local", {}), cloud, { skipPrimary: () => true });
    await expect(collect(skipped.stream!([{ role: "user", content: "hi" }]))).resolves.toEqual(["cloud"]);
    expect(skipped.name).toBe("cloud");

    const noStream = withFallbackProvider(provider("local", {}), provider("cloud", {}), {
      skipPrimary: () => true,
    });
    await expect(collect(noStream.stream!([{ role: "user", content: "hi" }]))).rejects.toThrow("cannot stream");
  });
});
