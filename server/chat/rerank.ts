/**
 * Picking among the candidates.
 *
 * The highest likelihood is the average sentence. What people recognise
 * is the line that sits near this person's own median — after the
 * assistant-shaped ones and the ones that copied an exemplar are gone.
 *
 * When a fingerprint is in play the same two hard discards stay, and
 * the surviving lines are scored on likelihood, length, surprise,
 * residue, the sampled act, and a discriminator — smaller is closer.
 *
 * That score alone answers "does this line sound like them"; it cannot
 * answer "is this the line that answers *this* turn". Blind measurement
 * of the pure numeric score put the layer below chance (bgen §3.3, 6/16).
 * `pickRerankWinnerWithContent` adds the missing half: local bge-m3
 * embeddings of the candidate against the user's message and the
 * retrieved exemplars. The blend keeps both halves — a relevant line
 * still has to sound like them, and a voice-matched line still has to
 * respond. Embeddings come from the user's own Ollama (`bge-m3`), so no
 * extra chat-model call is made per turn; a missing daemon or model
 * falls back to the numeric ranking unchanged.
 */
import {
  EXEMPLAR_DICE_CEILING,
  exemplarDice,
  lengthCeiling,
  residueFlags,
  scoreResidue,
} from "@shared/assistant-residue";
import { labelSpeechActByRule } from "@shared/speech-acts";
import {
  lineSurprise,
  type StyleFingerprintCore,
} from "@shared/style-fingerprint";
import { scoreReal, type SparseModel } from "../eval/discriminator";
import { buildCharNgramModel, type CharNgramModel } from "../eval/metrics";
import {
  buildRerankModel,
  lengthNormalisedLogProb,
  type RerankModel,
} from "./rerank-model";

export { lengthNormalisedLogProb };

export const DEFAULT_RERANK_WEIGHTS = {
  ll: 1,
  length: 0.5,
  surprise: 0.5,
  residue: 2,
  act: 1,
  real: 1,
} as const;

export type RerankWeightKey = keyof typeof DEFAULT_RERANK_WEIGHTS;

/**
 * Candidates per turn.
 *
 * It used to be four. Three is enough for the content-aware blend to
 * choose between a line that answers the turn and one that only sounds
 * right, and it is a quarter of the chat-model spend of the rerank arm
 * — which the shared per-minute limit made the binding constraint on
 * measurement.
 */
export const RERANK_CANDIDATE_COUNT = 3;

export interface RerankCandidate {
  text: string;
}

export interface RerankScore {
  index: number;
  text: string;
  discarded?: "residue" | "exemplar" | "empty";
  lengthNormLogProb?: number;
  distanceToMedian?: number;
  score?: number;
  ll?: number;
  length?: number;
  surprise?: number;
  residue?: number;
  act?: number;
  real?: number;
  /**
   * Content-aware fields, only set by `pickRerankWinnerWithContent`.
   *
   * `relevance` is the raw 0–1 similarity of the candidate to the last
   * user message and the retrieved exemplars; `fingerprintNorm` is the
   * numeric score min–max normalised across this turn's candidates;
   * `blended` is the number the winner was picked on (smaller is
   * closer to both halves).
   */
  relevance?: number;
  userRelevance?: number;
  exemplarRelevance?: number;
  fingerprintNorm?: number;
  blended?: number;
}

export interface RerankResult {
  index: number;
  text: string;
  scores: RerankScore[];
}

export function pickRerankWinner(params: {
  candidates: RerankCandidate[];
  trainingTexts?: string[];
  model?: RerankModel | null;
  exemplars?: string[];
  lengths?: number[];
  fingerprint?: StyleFingerprintCore | null;
  sampledAct?: string | null;
  discriminator?: SparseModel | null;
  weights?: Partial<Record<RerankWeightKey, number>> | Record<string, number> | null;
  fingerprintRerank?: boolean;
}): RerankResult | null {
  const usable = params.candidates.map((item) => item.text.trim());
  if (!usable.some(Boolean)) return null;
  const model = params.model ?? buildRerankModel(params.trainingTexts ?? []);
  const ngram: CharNgramModel = model?.ngram ?? buildCharNgramModel(params.trainingTexts ?? []);
  const training = model?.texts ?? params.trainingTexts ?? [];
  const ceiling = lengthCeiling(params.lengths ?? model?.lengths ?? training.map((text) => text.length));
  const realLog = training
    .map((text) => lengthNormalisedLogProb(ngram, text))
    .filter((n) => Number.isFinite(n))
    .sort((a, b) => a - b);
  const median = model?.llMedian ?? (realLog.length ? realLog[Math.floor(realLog.length / 2)]! : 0);
  const fingerprintOn = Boolean(params.fingerprintRerank && params.fingerprint);
  const weights = mergeWeights(params.weights);

  const scores: RerankScore[] = usable.map((text, index) => {
    if (!text) return { index, text, discarded: "empty" };
    const residue = residueFlags(text, { ceiling });
    const discarded: RerankScore["discarded"] =
      residue.emotionCliche || residue.listed
        ? "residue"
        : (params.exemplars ?? []).some((ex) => exemplarDice(text, ex) > EXEMPLAR_DICE_CEILING)
          ? "exemplar"
          : undefined;
    const lengthNormLogProb = lengthNormalisedLogProb(ngram, text);
    const row: RerankScore = {
      index,
      text,
      discarded,
      lengthNormLogProb,
      distanceToMedian: Math.abs(lengthNormLogProb - median),
    };
    if (fingerprintOn && params.fingerprint) {
      Object.assign(row, scoreFingerprint(text, params.fingerprint, {
        model,
        ngram,
        median,
        ceiling,
        sampledAct: params.sampledAct ?? null,
        discriminator: params.discriminator ?? null,
        weights,
        lengthNormLogProb,
      }));
    }
    return row;
  });

  const pool = candidatePool(scores);
  if (!pool.length) return null;
  pool.sort((a, b) => {
    if (fingerprintOn) {
      const sa = a.score ?? Number.POSITIVE_INFINITY;
      const sb = b.score ?? Number.POSITIVE_INFINITY;
      if (sa !== sb) return sa - sb;
    }
    const da = a.distanceToMedian ?? Number.POSITIVE_INFINITY;
    const db = b.distanceToMedian ?? Number.POSITIVE_INFINITY;
    if (da !== db) return da - db;
    return (b.lengthNormLogProb ?? 0) - (a.lengthNormLogProb ?? 0);
  });
  const winner = pool[0]!;
  return { index: winner.index, text: winner.text, scores };
}

/**
 * The rows the winner may come from.
 *
 * Residue and exemplar copies are dropped first; if that leaves nothing
 * (every candidate tripped a discard), the non-empty lines are used
 * instead of returning no answer.
 */
function candidatePool(scores: RerankScore[]): RerankScore[] {
  const survivors = scores.filter((row) => !row.discarded);
  return survivors.length ? survivors : scores.filter((row) => row.text);
}

/** Embedding inputs for the content half of the rerank. */
export interface RerankContentContext {
  /** The turn being answered; `null`/empty means exemplars only. */
  userMessage?: string | null;
  /** The exemplar lines the prompt already used. */
  exemplars?: string[];
  /**
   * The user's own local embedding model (`bge-m3` through Ollama).
   * Returning `null` means "not available" and drops the content half.
   */
  embed: (texts: string[]) => Promise<number[][] | null>;
  /**
   * How the two halves are combined. `content`/`fingerprint` are the
   * blend weights (they do not have to sum to one — they are
   * normalised); `user`/`exemplar` split the content half.
   */
  weights?: Partial<ContentRerankWeights>;
}

export interface ContentRerankWeights {
  user: number;
  exemplar: number;
  content: number;
  fingerprint: number;
}

export const DEFAULT_CONTENT_RERANK_WEIGHTS: ContentRerankWeights = {
  user: 0.65,
  exemplar: 0.35,
  content: 0.6,
  fingerprint: 0.4,
};

/** Blended scores closer than this are a tie; relevance breaks it. */
export const CONTENT_RERANK_TIE_EPSILON = 0.02;

/** How many exemplar lines are embedded as the "them" anchor. */
export const CONTENT_RERANK_EXEMPLAR_CAP = 6;

/** Cosine similarity mapped to 0–1. */
export function normaliseSimilarity(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, (value + 1) / 2));
}

function cosine(a: number[], b: number[]): number {
  const n = Math.min(a.length, b.length);
  if (n === 0) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < n; i++) {
    dot += a[i]! * b[i]!;
    na += a[i]! * a[i]!;
    nb += b[i]! * b[i]!;
  }
  const denom = Math.sqrt(na) * Math.sqrt(nb);
  return denom > 0 ? dot / denom : 0;
}

/**
 * Folds the content relevance into the numeric scores.
 *
 * Pure and exported so the weights and the tie-break are pinned by
 * tests without an embedding model.
 *
 * `fingerprintNorm` is the numeric score min–max normalised over this
 * turn: absolute values are not comparable between personas, the rank
 * within one turn is. `content` is the candidate's relevance to the
 * turn, already 0–1. The blend adds a voice penalty and a content
 * penalty, so smaller is better on both axes.
 */
export function blendContentScores(
  rows: RerankScore[],
  content: number[],
  weights?: Partial<ContentRerankWeights>,
): RerankScore[] {
  const w = mergeContentWeights(weights);
  const weightSum = w.content + w.fingerprint;
  const pair = weightSum > 0
    ? { content: w.content / weightSum, fingerprint: w.fingerprint / weightSum }
    : { content: 0.5, fingerprint: 0.5 };
  const scored = rows.filter((row) => typeof row.score === "number" && Number.isFinite(row.score));
  let min = Number.POSITIVE_INFINITY;
  let max = Number.NEGATIVE_INFINITY;
  for (const row of scored) {
    min = Math.min(min, row.score!);
    max = Math.max(max, row.score!);
  }
  const range = max - min;
  return rows.map((row, index) => {
    const fingerprintNorm =
      typeof row.score === "number" && Number.isFinite(row.score) && range > 1e-9
        ? (row.score - min) / range
        : 0.5;
    const relevance = normaliseSimilarity(content[index] ?? 0);
    const blended = pair.fingerprint * fingerprintNorm + pair.content * (1 - relevance);
    return { ...row, relevance, fingerprintNorm, blended };
  });
}

/**
 * Orders rows by the blended score, then by relevance, then by the
 * numeric voice score, then by candidate order.
 *
 * The tie-break matters: the content half is deliberately weak when the
 * fingerprint is strong, so two candidates can land on the same blended
 * number. On that tie the one that actually answers the turn wins.
 */
export function compareBlendedRows(a: RerankScore, b: RerankScore): number {
  const ba = a.blended ?? 0;
  const bb = b.blended ?? 0;
  if (Math.abs(ba - bb) > CONTENT_RERANK_TIE_EPSILON) return ba - bb;
  const ra = a.relevance ?? 0;
  const rb = b.relevance ?? 0;
  if (Math.abs(ra - rb) > 1e-9) return rb - ra;
  const sa = a.score ?? 0;
  const sb = b.score ?? 0;
  if (Math.abs(sa - sb) > 1e-9) return sa - sb;
  return a.index - b.index;
}

/**
 * Picks the winner using both halves when the embedding model is there.
 *
 * The numeric ranking runs first (it also does the discard work and
 * builds the model); with the content context present its winner is
 * re-ranked. Every failure path — no content context, one surviving
 * candidate, Ollama down, a response of the wrong shape — returns the
 * numeric winner unchanged.
 */
export async function pickRerankWinnerWithContent(
  params: Parameters<typeof pickRerankWinner>[0] & {
    content?: RerankContentContext | null;
  },
): Promise<RerankResult | null> {
  const base = pickRerankWinner(params);
  if (!base) return null;
  const content = params.content;
  /**
   * This is the layer being fixed: the content half only runs for the
   * `fingerprintRerank` arm, because that is the arm whose ranking the
   * redesign changes. With the layer off, the plain rerank (likelihood
   * distance) is untouched and the ablation still measures a difference.
   */
  if (!content || !params.fingerprintRerank || !params.fingerprint) return base;
  const pool = candidatePool(base.scores);
  if (pool.length < 2) return base;
  try {
    const relevance = await contentRelevance(base.scores, pool, content);
    if (!relevance) return base;
    const blended = blendContentScores(pool, relevance.values, content.weights);
    for (const row of base.scores) {
      const next = blended.find((item) => item.index === row.index);
      if (!next) continue;
      Object.assign(row, {
        relevance: next.relevance,
        userRelevance: relevance.user[next.index],
        exemplarRelevance: relevance.exemplar[next.index],
        fingerprintNorm: next.fingerprintNorm,
        blended: next.blended,
      });
    }
    blended.sort(compareBlendedRows);
    const winner = blended[0]!;
    return { index: winner.index, text: winner.text, scores: base.scores };
  } catch {
    return base;
  }
}

async function contentRelevance(
  scores: RerankScore[],
  pool: RerankScore[],
  content: RerankContentContext,
): Promise<{
  values: number[];
  user: number[];
  exemplar: number[];
} | null> {
  const w = mergeContentWeights(content.weights);
  const userMessage = (content.userMessage ?? "").trim();
  const exemplarLines: string[] = [];
  const seen = new Set<string>();
  for (const line of content.exemplars ?? []) {
    const text = line.trim();
    if (!text || seen.has(text)) continue;
    seen.add(text);
    exemplarLines.push(text);
    if (exemplarLines.length >= CONTENT_RERANK_EXEMPLAR_CAP) break;
  }
  const candidateTexts = pool.map((row) => row.text);
  const hasUser = userMessage.length > 0;
  const hasExemplars = exemplarLines.length > 0;
  if (!hasUser && !hasExemplars) return null;
  const texts = [
    ...(hasUser ? [userMessage] : []),
    ...exemplarLines,
    ...candidateTexts,
  ];
  const rows = await content.embed(texts);
  if (!rows || rows.length !== texts.length) return null;
  if (!rows.every((row) => Array.isArray(row) && row.length > 0 && row.every((n) => Number.isFinite(n)))) {
    return null;
  }
  const userVec = hasUser ? rows[0]! : null;
  const exemplarVecs = hasExemplars ? rows.slice(hasUser ? 1 : 0, (hasUser ? 1 : 0) + exemplarLines.length) : [];
  const candidateVecs = rows.slice(texts.length - candidateTexts.length);
  const userSum = w.user + w.exemplar;
  const userWeight = hasUser && hasExemplars ? (userSum > 0 ? w.user / userSum : 0.5) : hasUser ? 1 : 0;
  const exemplarWeight = hasUser && hasExemplars ? (userSum > 0 ? w.exemplar / userSum : 0.5) : hasExemplars ? 1 : 0;
  const user: number[] = new Array(scores.length).fill(0);
  const exemplar: number[] = new Array(scores.length).fill(0);
  const values: number[] = new Array(scores.length).fill(0);
  for (let i = 0; i < pool.length; i++) {
    const row = pool[i]!;
    const vec = candidateVecs[i]!;
    if (userVec) user[row.index] = normaliseSimilarity(cosine(vec, userVec));
    if (exemplarVecs.length > 0) {
      let best = Number.NEGATIVE_INFINITY;
      for (const exemplarVec of exemplarVecs) {
        best = Math.max(best, cosine(vec, exemplarVec));
      }
      exemplar[row.index] = normaliseSimilarity(best);
    }
    values[row.index] = userWeight * user[row.index]! + exemplarWeight * exemplar[row.index]!;
  }
  return { values, user, exemplar };
}

function mergeContentWeights(
  raw?: Partial<ContentRerankWeights> | null,
): ContentRerankWeights {
  const next = { ...DEFAULT_CONTENT_RERANK_WEIGHTS };
  if (!raw) return next;
  for (const key of Object.keys(DEFAULT_CONTENT_RERANK_WEIGHTS) as Array<
    keyof ContentRerankWeights
  >) {
    const value = raw[key];
    if (typeof value === "number" && Number.isFinite(value) && value >= 0) next[key] = value;
  }
  return next;
}

function mergeWeights(
  raw?: Partial<Record<RerankWeightKey, number>> | Record<string, number> | null,
): Record<RerankWeightKey, number> {
  const next: Record<RerankWeightKey, number> = { ...DEFAULT_RERANK_WEIGHTS };
  if (!raw) return next;
  for (const key of Object.keys(DEFAULT_RERANK_WEIGHTS) as RerankWeightKey[]) {
    const value = raw[key];
    if (typeof value === "number" && Number.isFinite(value)) next[key] = value;
  }
  return next;
}

function scoreFingerprint(
  text: string,
  fingerprint: StyleFingerprintCore,
  ctx: {
    model: RerankModel | null;
    ngram: CharNgramModel;
    median: number;
    ceiling: number | null;
    sampledAct: string | null;
    discriminator: SparseModel | null;
    weights: Record<RerankWeightKey, number>;
    lengthNormLogProb: number;
  },
): Pick<RerankScore, "score" | "ll" | "length" | "surprise" | "residue" | "act" | "real"> {
  const llIqr = Math.max(0.1, ctx.model?.llIqr ?? 0.1);
  const lengthMedian = ctx.model?.lengthMedian ?? fingerprint.length.median;
  const lengthP90 = ctx.model?.lengthP90 ?? fingerprint.length.p90;
  const chars = Array.from(text).length;
  const ll = Math.min(3, Math.abs(ctx.lengthNormLogProb - ctx.median) / llIqr);
  const length = Math.min(
    3,
    Math.abs(chars - lengthMedian) / Math.max(1, lengthP90 - lengthMedian),
  );
  const surprise = Math.min(3, lineSurprise(text, fingerprint) / 5);
  const residue = scoreResidue(text, { ceiling: ctx.ceiling }).rate;
  const labelled = labelSpeechActByRule(text, undefined, { precisionOnly: true });
  const act = ctx.sampledAct && labelled !== ctx.sampledAct ? 1 : 0;
  const real = ctx.discriminator
    ? scoreReal(ctx.discriminator, text, fingerprint)
    : 0.5;
  const w = ctx.weights;
  const score =
    w.ll * ll +
    w.length * length +
    w.surprise * surprise +
    w.residue * residue +
    w.act * act -
    w.real * real;
  return { score, ll, length, surprise, residue, act, real };
}
