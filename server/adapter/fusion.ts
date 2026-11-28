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

/* ────────────────────────────────────────────────────────────────────────
 * The minimal runtime form of B9.2: sample a few lines and rerank them.
 *
 * A true logits processor needs the backend to hand back per-token logits.
 * The local service this stage talks to (mlx-lm's OpenAI-compatible server)
 * answers text only, so the same character n-gram model is applied one step
 * later instead: the local model writes a few candidate lines and the n-gram
 * model says which one sounds most like them. The maths here is the "mix"
 * half — each candidate gets the persona's own normalised line score, mixed
 * with the candidate's own base score when the backend reports one — and the
 * reranker picks the highest.
 *
 * This is documented as the minimal version: the effect it is meant to have is
 * the same (the model's wording pulled toward theirs), the cost is sampling
 * the local model `FUSION_RERANK_SAMPLES` times instead of once, and the
 * per-token form stays the interface it is (`fusionBias` + `applyFusionBias`).
 * ──────────────────────────────────────────────────────────────────────── */

/** How many candidate lines the shallow-fusion runtime samples. */
export const FUSION_RERANK_SAMPLES = 3;

/** One line the local model wrote, with the score its backend reported. */
export interface FusionRerankCandidate {
  text: string;
  /** The backend's own score for this line, when it reports one. */
  baseScore?: number;
}

export interface FusionRerankScore {
  index: number;
  text: string;
  /** Length-normalised log-probability under the persona's n-gram model. */
  charScore: number;
  /** `charScore` standardised across the candidates; 0 when it cannot vary. */
  charZ: number;
  /** The backend score standardised across the candidates, when available. */
  baseZ?: number;
  /** The mixed score the winner is picked by. */
  fused: number;
}

export interface FusionRerankResult {
  index: number;
  text: string;
  scores: FusionRerankScore[];
}

/**
 * The character n-gram score of a whole line, per character.
 *
 * Dividing by the length is what makes lines of different lengths comparable:
 * a long line is not "less like them" just because it has more characters. It
 * matches `lengthNormalisedLogProb` in `server/chat/rerank-model.ts`; the
 * formula is repeated here so the adapter module does not depend on the chat
 * layer.
 */
export function fusionLineScore(model: CharProbabilityModel, text: string): number {
  const clean = text.replace(/\s+/g, " ").trim();
  if (!clean.length) return Number.NEGATIVE_INFINITY;
  const logProb = model.logProb(clean);
  if (!Number.isFinite(logProb)) return Number.NEGATIVE_INFINITY;
  return logProb / Array.from(clean).length;
}

/** Replaces a non-finite score with a value below every finite one. */
function usableScores(scores: number[]): number[] {
  const finite = scores.filter((score) => Number.isFinite(score));
  if (finite.length === 0) return scores.map(() => 0);
  const floor = Math.min(...finite) - 1;
  return scores.map((score) => (Number.isFinite(score) ? score : floor));
}

/** Mean 0, standard deviation 1; all zeros when the list cannot vary. */
export function standardiseScores(scores: number[]): number[] {
  if (scores.length === 0) return [];
  const mean = scores.reduce((sum, score) => sum + score, 0) / scores.length;
  const variance = scores.reduce((sum, score) => sum + (score - mean) ** 2, 0) / scores.length;
  const deviation = Math.sqrt(variance);
  if (!Number.isFinite(deviation) || deviation < 1e-9) return scores.map(() => 0);
  return scores.map((score) => (score - mean) / deviation);
}

/**
 * The mixed score for each candidate.
 *
 * `weight` is the character model's share (0..1): 0 keeps the backend's order,
 * 1 ranks by the persona's n-gram alone, 0.5 is an equal say. When the backend
 * reports no base score the character model ranks alone — there is nothing to
 * mix with, and inventing a signal would be worse than using the one we have.
 */
export function mixFusionScores(
  charScores: number[],
  baseScores: Array<number | undefined> | undefined,
  weight: number,
): Array<{ charZ: number; baseZ?: number; fused: number }> {
  const share = Math.max(0, Math.min(1, Number.isFinite(weight) ? weight : 0));
  const charZ = standardiseScores(usableScores(charScores));
  const allBaseReported = Array.isArray(baseScores)
    && baseScores.length === charScores.length
    && baseScores.every((score) => typeof score === "number" && Number.isFinite(score));
  if (allBaseReported) {
    const baseZ = standardiseScores(baseScores as number[]);
    return charScores.map((_, index) => ({
      charZ: charZ[index]!,
      baseZ: baseZ[index]!,
      fused: (1 - share) * baseZ[index]! + share * charZ[index]!,
    }));
  }
  return charScores.map((_, index) => ({ charZ: charZ[index]!, fused: charZ[index]! }));
}

/**
 * Picks the line that sounds most like them.
 *
 * Returns `null` for an empty list. Fusion off (the default) keeps the first
 * candidate, so a caller can pass its output through unconditionally; the
 * runtime checks the switch before it spends the extra samples.
 */
export function rerankFusionCandidates(
  candidates: FusionRerankCandidate[],
  model: CharProbabilityModel,
  config: Partial<FusionConfig> = {},
): FusionRerankResult | null {
  if (candidates.length === 0) return null;
  const settings = { ...DEFAULT_FUSION_CONFIG, ...config };
  const charScores = candidates.map((candidate) => fusionLineScore(model, candidate.text));
  const mixed = mixFusionScores(
    charScores,
    candidates.map((candidate) => candidate.baseScore),
    settings.weight,
  );
  const scores: FusionRerankScore[] = candidates.map((candidate, index) => ({
    index,
    text: candidate.text,
    charScore: charScores[index]!,
    charZ: mixed[index]!.charZ,
    ...(mixed[index]!.baseZ === undefined ? {} : { baseZ: mixed[index]!.baseZ }),
    fused: settings.enabled ? mixed[index]!.fused : index === 0 ? 1 : 0,
  }));
  let winner = 0;
  for (let index = 1; index < scores.length; index += 1) {
    if (scores[index]!.fused > scores[winner]!.fused) winner = index;
  }
  return { index: winner, text: candidates[winner]!.text, scores };
}
