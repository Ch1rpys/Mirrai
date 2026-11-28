/**
 * A provider that fails over to another provider (B9.1).
 *
 * The local adapter is the new, unproven path; the model the user already
 * configured is the proven one. The switch that turns the adapter on must
 * never be able to take replies away: if the local service is not running,
 * answers with an error, or the weights turn out unusable, the turn is
 * answered by the original provider and the failure is logged.
 *
 * The wrapper is deliberately small:
 *
 *  - `invoke` tries the primary once, and on any error calls the fallback;
 *  - `stream` falls back only when the primary failed before the first token
 *    went out — after that the caller already has half an answer, and
 *    splicing a second provider's text onto it would be worse than the error;
 *  - `skipPrimary` may send one request straight to the fallback without
 *    trying the primary at all, for a turn the primary cannot serve (the
 *    local adapter is a text model and a turn may carry a picture);
 *  - `name`, `modelName` and the usage fields describe the provider that
 *    last answered, so the ledger attributes the call to whoever served it.
 */
import type {
  LLMCapabilities,
  LLMMessage,
  LLMOptions,
  LLMProvider,
  LLMStreamChunk,
  LLMToolCall,
  LLMUsage,
} from "./types";

export interface ProviderFallbackHooks {
  /** Called once per failed primary attempt, before the fallback runs. */
  onFallback?: (error: unknown, context: "invoke" | "stream") => void;
  /**
   * Decides whether this one request should skip the primary entirely.
   *
   * It is checked before any call, so a text-only local model never has to
   * fail a request that carries a picture. A skipped request is not a
   * failure: `onFallback` is not called.
   */
  skipPrimary?: (messages: LLMMessage[], options: LLMOptions | undefined, context: "invoke" | "stream") => boolean;
}

export class FallbackProvider implements LLMProvider {
  readonly capabilities: LLMCapabilities;
  maxAttempts: number;
  lastUsage: LLMUsage | null = null;
  lastToolCalls: LLMToolCall[] | null = null;
  /** The provider that answered the most recent call. */
  private served: LLMProvider;
  transcribe?: (audio: Buffer, filename: string) => Promise<string>;

  constructor(
    private readonly primary: LLMProvider,
    private readonly fallback: LLMProvider,
    private readonly hooks: ProviderFallbackHooks = {},
  ) {
    this.capabilities = primary.capabilities;
    this.served = primary;
    // A fallback that can retry keeps its retry budget; the outer service
    // loop owns it. A local attempt that fails still moves on to the
    // original provider inside this wrapper.
    this.maxAttempts = Math.max(1, fallback.maxAttempts ?? 3);
    if (typeof primary.transcribe === "function" || typeof fallback.transcribe === "function") {
      this.transcribe = async (audio, filename) => {
        if (typeof primary.transcribe === "function") {
          try {
            return await primary.transcribe(audio, filename);
          } catch (error) {
            this.hooks.onFallback?.(error, "invoke");
          }
        }
        if (typeof fallback.transcribe !== "function") {
          throw new Error(`The provider "${fallback.name}" cannot hear a recording.`);
        }
        return fallback.transcribe(audio, filename);
      };
    }
  }

  get name(): string {
    return this.served.name;
  }

  get baseUrl(): string | undefined {
    return this.served.baseUrl;
  }

  get modelName(): string | undefined {
    return this.served.modelName;
  }

  get extraConfig(): Record<string, unknown> | undefined {
    return this.served.extraConfig;
  }

  isConfigured(): boolean {
    return this.primary.isConfigured() || this.fallback.isConfigured();
  }

  /** Copies the answering provider's usage and tool calls onto the wrapper. */
  private adopt(provider: LLMProvider): void {
    this.served = provider;
    this.lastUsage = provider.lastUsage ?? null;
    this.lastToolCalls = provider.lastToolCalls ?? null;
  }

  async invoke(messages: LLMMessage[], options?: LLMOptions): Promise<string> {
    if (this.hooks.skipPrimary?.(messages, options, "invoke")) {
      const text = await this.fallback.invoke(messages, options);
      this.adopt(this.fallback);
      return text;
    }
    try {
      const text = await this.primary.invoke(messages, options);
      this.adopt(this.primary);
      return text;
    } catch (error) {
      this.hooks.onFallback?.(error, "invoke");
    }
    const text = await this.fallback.invoke(messages, options);
    this.adopt(this.fallback);
    return text;
  }

  /** The fallback's stream, adopting it when it finishes. */
  private async *streamFromFallback(
    messages: LLMMessage[],
    options?: LLMOptions,
  ): AsyncGenerator<LLMStreamChunk> {
    if (typeof this.fallback.stream !== "function") {
      throw new Error(`The provider "${this.fallback.name}" cannot stream.`);
    }
    for await (const chunk of this.fallback.stream(messages, options)) {
      yield chunk;
    }
    this.adopt(this.fallback);
  }

  async *stream(messages: LLMMessage[], options?: LLMOptions): AsyncGenerator<LLMStreamChunk> {
    if (this.hooks.skipPrimary?.(messages, options, "stream")) {
      yield* this.streamFromFallback(messages, options);
      return;
    }
    let firstChunkSent = false;
    if (typeof this.primary.stream === "function") {
      try {
        for await (const chunk of this.primary.stream(messages, options)) {
          firstChunkSent = true;
          yield chunk;
        }
        this.adopt(this.primary);
        return;
      } catch (error) {
        // Text already went out; the caller keeps the half answer and the
        // error, rather than receiving a second provider's answer glued on.
        if (firstChunkSent) throw error;
        this.hooks.onFallback?.(error, "stream");
      }
    }
    for await (const chunk of this.streamFromFallback(messages, options)) {
      firstChunkSent = true;
      yield chunk;
    }
  }
}

/** Wraps a provider and its fallback; see the file comment for the rules. */
export function withFallbackProvider(
  primary: LLMProvider,
  fallback: LLMProvider,
  hooks: ProviderFallbackHooks = {},
): LLMProvider {
  return new FallbackProvider(primary, fallback, hooks);
}
