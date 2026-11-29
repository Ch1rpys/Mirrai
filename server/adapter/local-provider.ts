/**
 * The provider that talks to a persona's local adapter (B9.1).
 *
 * It is an OpenAI-compatible request to the local inference service, with one
 * thing added: the `adapters` field naming the verified adapter directory.
 * mlx-lm's server accepts that field (it loads the adapter next to the model),
 * and the `model` field is the server's own alias for the model it was started
 * with, so a request never asks it to load a second copy of the weights.
 *
 * What this provider does *not* do: it is not the fallback (that wrapper is
 * `server/llm/fallback-provider.ts`), and it does not read the records. It is
 * one HTTP call to the user's own machine; if it fails, the turn falls back to
 * the original provider.
 */
import { OpenAIProvider } from "../llm/providers/openai";
import type {
  LLMCapabilities,
  LLMMessage,
  LLMOptions,
  LLMProvider,
  LLMStreamChunk,
  LLMToolCall,
  LLMUsage,
} from "../llm/types";
import type { AdapterInference } from "./inference";
import type { AdapterEngine } from "./types";

/** The dependencies a test replaces; production builds the real provider. */
export interface LocalAdapterProviderDeps {
  /** The OpenAI-compatible client; a test passes a stub. */
  inner?: LLMProvider;
}

export class LocalAdapterProvider implements LLMProvider {
  /** The local server answers text, not images, and has no tool support. */
  readonly capabilities: LLMCapabilities = {
    streaming: true,
    vision: false,
    tools: false,
    jsonMode: false,
  };
  /** One attempt: a local failure should reach the fallback quickly. */
  maxAttempts = 1;
  lastUsage: LLMUsage | null = null;
  lastToolCalls: LLMToolCall[] | null = null;

  constructor(
    private readonly inner: LLMProvider,
    /** The verified directory the manifest and weights live in. */
    private readonly adapterPath: string,
    /**
     * How the local service was started.
     *
     * mlx-lm reads the `adapters` request field; the llama.cpp server and the
     * PEFT server load their adapter at start-up, so sending the field there
     * would at best be ignored and at worst be rejected.
     */
    private readonly engine: AdapterEngine = "mlx",
  ) {}

  get name(): string {
    return this.inner.name;
  }

  get baseUrl(): string | undefined {
    return this.inner.baseUrl;
  }

  get modelName(): string | undefined {
    return this.inner.modelName;
  }

  get extraConfig(): Record<string, unknown> | undefined {
    return this.inner.extraConfig;
  }

  isConfigured(): boolean {
    return this.inner.isConfigured();
  }

  /**
   * The request options, with the adapter directory added.
   *
   * `extraBody` is the existing B2.8 channel for private OpenAI-compatible
   * fields; merging instead of replacing keeps a user's own fields.
   */
  private withAdapter(options?: LLMOptions): LLMOptions {
    if (this.engine !== "mlx") return { ...options };
    return {
      ...options,
      extraBody: { ...(options?.extraBody ?? {}), adapters: this.adapterPath },
    };
  }

  private adopt(): void {
    this.lastUsage = this.inner.lastUsage ?? null;
    this.lastToolCalls = this.inner.lastToolCalls ?? null;
  }

  async invoke(messages: LLMMessage[], options?: LLMOptions): Promise<string> {
    const text = await this.inner.invoke(messages, this.withAdapter(options));
    this.adopt();
    return text;
  }

  async *stream(messages: LLMMessage[], options?: LLMOptions): AsyncGenerator<LLMStreamChunk> {
    if (typeof this.inner.stream !== "function") {
      throw new Error(`The local adapter provider "${this.inner.name}" cannot stream.`);
    }
    for await (const chunk of this.inner.stream(messages, this.withAdapter(options))) {
      yield chunk;
    }
    this.adopt();
  }
}

/** Builds the production local provider for a resolved adapter. */
export function createLocalAdapterProvider(
  inference: Extract<AdapterInference, { available: true }>,
  deps: LocalAdapterProviderDeps = {},
): LLMProvider {
  const inner = deps.inner ?? new OpenAIProvider(
    `LocalAdapter (${inference.engine})`,
    // No secret: the service is on loopback and is not an account. The value
    // exists only because the OpenAI-shaped client wants a header.
    "local-adapter",
    inference.serverUrl,
    inference.modelName,
    undefined,
    1,
  );
  return new LocalAdapterProvider(inner, inference.adapterPath, inference.engine);
}
