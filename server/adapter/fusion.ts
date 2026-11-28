/**
 * Shallow fusion: the persona's own character n-gram model as a logits
 * processor (B9.2).
 *
 * The evaluation already fits a character n-gram model on the lines they
 * wrote, and uses it to score replies. Shallow fusion is the step from
 * "score after the fact" to "pull on every token while the local model is
 * writing". It only works with a local backend that hands out logits
 * (`llama-server` with logits, or MLX); a hosted API's tokens cannot be
 * nudged, and Ollama's API returns text, not logits.
 *
 * This module is the pure part: given a probability model, a context and the
 * characters that are candidates for the next position, it computes a bias
 * for each of them, and it applies a bias to a logits map. The local backend
 * adapter is not implemented — it needs a training/inference stack the user
 * has not approved yet — so nothing calls this at runtime. It is tested as
 * the interface the backend will plug into.
 *
 * The math is deliberately conservative:
 *
 *   - a candidate's score is `logProb(context + char)`, so it uses the model
 *     the ruler already trusts, over the same normalisation;
 *   - the scores are softmaxed with a temperature, then centred on the
 *     uniform distribution — a character the model likes gets a positive
 *     bias, one it disfavours gets a negative one, and the average is zero so
 *     the model's own overall confidence is not changed;
 *   - the bias is multiplied by the weight and clamped to `maxBias`, so a
 *     confident n-gram model cannot drown the local model.
 */
import type { CharProbabilityModel, FusionConfig } from "./types";

/** Settings that change the text the least while still doing something. */
export const DEFAULT_FUSION_CONFIG: FusionConfig = {
  enabled: false,
  weight: 0.5,
  temperature: 1,
  maxBias: 8,
  candidateLimit: 64,
};

/** The most the weight may be set to; above this it stops being shallow. */
export const MAX_FUSION_WEIGHT = 2;
/** The highest clamp for one token's bias. */
export const MAX_FUSION_BIAS = 20;

/** Local backends that can expose per-token logits, by name. */
export const BACKENDS_WITH_LOGITS = ["llama.cpp", "mlx"] as const;

/** Whether a named backend can support shallow fusion at all. */
export function backendSupportsFusion(backend: string): boolean {
  return (BACKENDS_WITH_LOGITS as readonly string[]).includes(backend);
}

/**
 * The characters worth biasing: the ones the person actually types.
 *
 * Returned in first-seen order, deduplicated, without whitespace control
 * characters (a newline is a layout choice the model's own tokenizer handles
 * better than a character-level n-gram). Capped so one long message full of
 * rare characters cannot make the processor expensive.
 */
export function fusionCandidates(texts: string[], limit = DEFAULT_FUSION_CONFIG.candidateLimit): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const max = Math.max(1, Math.floor(limit));
  for (const text of texts) {
    for (const char of Array.from(text)) {
      if (out.length >= max) return out;
      if (/\s/.test(char)) continue;
      if (seen.has(char)) continue;
      seen.add(char);
      out.push(char);
    }
  }
  return out;
}

function softmax(scores: number[], temperature: number): number[] {
  const safeTemperature = Math.max(0.05, temperature);
  const scaled = scores.map((score) => score / safeTemperature);
  const max = Math.max(...scaled);
  const exps = scaled.map((score) => Math.exp(score - max));
  const total = exps.reduce((sum, value) => sum + value, 0);
  if (!Number.isFinite(total) || total <= 0) return exps.map(() => 1 / Math.max(1, exps.length));
  return exps.map((value) => value / total);
}

/**
 * The bias for each candidate character.
 *
 * Empty when fusion is off or there is nothing to score: the caller can pass
 * the result to `applyFusionBias` unconditionally.
 */
export function fusionBias(
  model: CharProbabilityModel,
  context: string,
  candidates: string[],
  config: Partial<FusionConfig> = {},
): Record<string, number> {
  const settings = { ...DEFAULT_FUSION_CONFIG, ...config };
  if (!settings.enabled || settings.weight <= 0 || candidates.length === 0) return {};
  const weight = Math.min(MAX_FUSION_WEIGHT, Math.max(0, settings.weight));
  const maxBias = Math.min(MAX_FUSION_BIAS, Math.max(0, settings.maxBias));
  const scores: number[] = [];
  for (const candidate of candidates) {
    const logProb = model.logProb(context + candidate);
    scores.push(Number.isFinite(logProb) ? logProb : Number.NEGATIVE_INFINITY);
  }
  // A model that cannot score any candidate adds nothing rather than noise.
  if (scores.every((score) => !Number.isFinite(score))) return {};
  const finiteScores = scores.map((score) => (Number.isFinite(score) ? score : Math.min(...scores.filter(Number.isFinite))));
  const probabilities = softmax(finiteScores, settings.temperature);
  const uniform = 1 / candidates.length;
  const bias: Record<string, number> = {};
  for (let i = 0; i < candidates.length; i += 1) {
    const raw = weight * (probabilities[i]! - uniform);
    if (!raw) continue;
    bias[candidates[i]!] = Math.max(-maxBias, Math.min(maxBias, raw));
  }
  return bias;
}

/**
 * Adds the bias to a logits map.
 *
 * Returns a copy: the backend's map is not mutated, so a caller can reuse it
 * for a second pass (for example to compare fused and unfused samples).
 */
export function applyFusionBias(
  logits: Record<string, number>,
  bias: Record<string, number>,
  config: Partial<FusionConfig> = {},
): Record<string, number> {
  const settings = { ...DEFAULT_FUSION_CONFIG, ...config };
  const out: Record<string, number> = { ...logits };
  if (!settings.enabled || settings.weight <= 0) return out;
  for (const [token, value] of Object.entries(bias)) {
    if (!Number.isFinite(value)) continue;
    const current = out[token];
    if (typeof current !== "number" || !Number.isFinite(current)) continue;
    out[token] = current + value;
  }
  return out;
}

/**
 * The one-line reason a backend cannot use shallow fusion, for the CLI.
 *
 * English on purpose: it is a machine-facing status code path, and the CLI
 * renders its own sentence.
 */
export function fusionSupportNote(backend: string): string {
  if (backendSupportsFusion(backend)) return "supported";
  if (backend.toLowerCase() === "ollama") return "ollama-returns-text-not-logits";
  return "backend-does-not-expose-logits";
}
