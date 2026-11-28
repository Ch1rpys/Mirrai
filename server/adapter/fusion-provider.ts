/**
 * The shallow-fusion runtime (B9.2).
 *
 * The physics of shallow fusion is a logits processor: while the local model
 * writes, each token is nudged toward the persona's own character n-gram
 * distribution. That needs per-token logits from the backend. The local
 * service this stage can talk to (mlx-lm's OpenAI-compatible server) returns
 * text only, so the same model is applied one step later, as the documented
 * minimal version: the local model writes a few candidate lines and the
 * n-gram model reranks them (`server/adapter/fusion.ts`). The user sees the
 * same intent — wording pulled toward theirs — at the cost of sampling the
 * local model `FUSION_RERANK_SAMPLES` times per reply. The per-token form
 * stays available behind `fusionBias` + `applyFusionBias` for a backend that
 * exports logits.
 *
 * Failure rules:
 *  - a candidate that failed to generate is skipped; if all failed, the last
 *    error is thrown so the outer fallback wrapper answers with the original
 *    model;
 *  - an empty answer is still a candidate (the pipeline turns it into the
 *    silence copy); whatever ranking does, an empty list is never returned;
 *  - if the persona's n-gram model cannot be built (too few lines), the
 *    provider passes a single sample through instead of spending three.
 */
import type { CharProbabilityModel, FusionConfig } from "./types";
import {
  DEFAULT_FUSION_CONFIG,
  FUSION_RERANK_SAMPLES,
  rerankFusionCandidates,
} from "./fusion";
import type {
  LLMCapabilities,
  LLMMessage,
  LLMOptions,
  LLMProvider,
  LLMToolCall,
  LLMUsage,
} from "../llm/types";

/** Loads the persona's character model; null when there is not enough data. */
export type FusionModelLoader = () => Promise<CharProbabilityModel | null>;

export interface ShallowFusionOptions {
  /** How many candidate lines to sample; defaults to `FUSION_RERANK_SAMPLES`. */
  samples?: number;
  config?: Partial<FusionConfig>;
}

export class ShallowFusionProvider implements LLMProvider {
  /**
   * No streaming: the winner is only known after every candidate is complete,
   * so the pipeline takes its one-shot path instead of showing text it may
   * then discard.
   */
  readonly capabilities: LLMCapabilities;
  maxAttempts: number;
  lastUsage: LLMUsage | null = null;
  lastToolCalls: LLMToolCall[] | null = null;
  private readonly samples: number;
  private readonly config: FusionConfig;
  /** undefined = not loaded yet; null = loaded and the persona has no model. */
  private model: CharProbabilityModel | null | undefined = undefined;

  constructor(
    private readonly inner: LLMProvider,
    private readonly loadModel: FusionModelLoader,
    options: ShallowFusionOptions = {},
  ) {
    this.capabilities = { ...inner.capabilities, streaming: false };
    this.maxAttempts = Math.max(1, inner.maxAttempts ?? 1);
    this.samples = Math.max(2, Math.min(5, Math.floor(options.samples ?? FUSION_RERANK_SAMPLES)));
    this.config = { ...DEFAULT_FUSION_CONFIG, enabled: true, ...options.config };
  }

  get name(): string {
    return `${this.inner.name}+shallow-fusion`;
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

  /** Loads the n-gram model once; a failure means "rank by base order". */
  private async ensureModel(): Promise<CharProbabilityModel | null> {
    if (this.model !== undefined) return this.model;
    try {
      this.model = await this.loadModel();
    } catch {
      this.model = null;
    }
    return this.model;
  }

  async invoke(messages: LLMMessage[], options?: LLMOptions): Promise<string> {
    const model = await this.ensureModel();
    if (!model) {
      // Not enough of their own lines to build a model: one sample, no rerank.
      const text = await this.inner.invoke(messages, options);
      this.lastUsage = this.inner.lastUsage ?? null;
      this.lastToolCalls = this.inner.lastToolCalls ?? null;
      return text;
    }
    const texts: string[] = [];
    let lastError: unknown = null;
    let promptTokens = 0;
    let completionTokens = 0;
    let reported = true;
    for (let index = 0; index < this.samples; index += 1) {
      try {
        texts.push(await this.inner.invoke(messages, options));
        const usage = this.inner.lastUsage;
        if (usage) {
          promptTokens += usage.promptTokens;
          completionTokens += usage.completionTokens;
        } else {
          reported = false;
        }
      } catch (error) {
        lastError = error;
      }
    }
    this.lastToolCalls = this.inner.lastToolCalls ?? null;
    // The ledger counts the samples the local model actually ran; the cost of
    // sampling is a local one and the row says no price for this provider.
    this.lastUsage = reported && texts.length > 0
      ? { promptTokens, completionTokens }
      : null;
    if (texts.length === 0) {
      throw lastError instanceof Error ? lastError : new Error(String(lastError ?? "the local adapter produced no candidates"));
    }
    const picked = rerankFusionCandidates(texts.map((text) => ({ text })), model, this.config);
    return picked?.text ?? texts[0]!;
  }
}

/** Wraps a provider with the shallow-fusion rerank; see the file comment. */
export function createShallowFusionProvider(
  inner: LLMProvider,
  loadModel: FusionModelLoader,
  options: ShallowFusionOptions = {},
): LLMProvider {
  return new ShallowFusionProvider(inner, loadModel, options);
}
