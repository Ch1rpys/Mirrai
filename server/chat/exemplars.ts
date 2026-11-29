/**
 * Past replies of theirs, retrieved by how the other person had just
 * spoken — not by a fact in a memory.
 *
 * The unit is a turn, not a line: one of their bursts, scored against
 * the user burst that came before it. The first term is character
 * bigrams (the same tokens memory retrieval already uses). An embedding
 * of that previous user burst is an optional second look at the same
 * term; without one, the score is the literal coverage.
 */
import { copy, type Locale } from "@shared/copy";
import { isTextRecord } from "@shared/records";
import { filterHarm, type HarmReport } from "@shared/harm";
import { splitScenes, toTurns } from "@shared/scenes";
import { dayPartFromHour, type ActDayPart } from "@shared/act-profile";
import { zonedHour } from "@shared/timezone";
import { keywordCoverage, tokenize } from "./retrieval";

export const EXEMPLAR_MIN_SCORE = 0.08;
export const EXEMPLAR_MAX = 4;

export interface CollectedReply {
  id: number;
  role: string;
  content: string;
  timestamp?: Date | string | null;
  kind?: string | null;
  speaker?: string | null;
  act?: string | null;
  emotion?: string | null;
  /** `meta.register`; missing means private. Public posts are not exemplars. */
  meta?: Record<string, unknown> | null;
}

export interface Exemplar {
  id: number;
  content: string;
  /** Their bubbles in this turn, each already cut to the median ceiling. */
  turn: string[];
  /** Their bubbles before the median ceiling. Seed turns use this. */
  rawTurn: string[];
  turnIds: number[];
  score: number;
  previousUser: string;
  previousUserTurn: string[];
  previousUserIds: number[];
  at: Date | string | null;
  /** Which scene this exchange sat in, so two seeds are not from one stretch. */
  sceneKey: number;
}

export interface ExemplarPeriod {
  from: string;
  to: string;
}

/**
 * Where an unrelated pair lands (B2.3 calibration).
 *
 * bge-m3 is not calibrated to zero: on short Chinese chat lines a pair
 * with no shared subject still scores cosine ≈ 0.505. The B2.3
 * re-measurement took 66 unrelated pairs from the corpus and found
 * mean 0.505, min 0.386, max 0.631. The old cut at a fixed 0.5 sat on
 * that mean, and `(cosine − 0.5) × 2` scored an unrelated line above a
 * literally matching one — which is why the measured "embedding ON" arm
 * turned out to be semantic ordering rather than a better retrieval.
 *
 * The threshold is just above that observed band: the baseline plus
 * `EMBED_SIM_MARGIN` of the remaining headroom:
 *
 *   0.505 + 0.30 × (1 − 0.505) = 0.6535
 *
 * which clears the highest unrelated cosine seen (0.631) with a small
 * guard band for a 66-pair sample. Only cosine above it is treated as
 * signal. Both numbers are parameters so a re-measurement on another
 * embedder (or another language) can move the cut without touching the
 * scoring formula.
 */
export const EMBED_SIM_BASELINE = 0.505;
export const EMBED_SIM_MARGIN = 0.3;
export const EMBED_SIM_THRESHOLD =
  EMBED_SIM_BASELINE + EMBED_SIM_MARGIN * (1 - EMBED_SIM_BASELINE);

/**
 * Cosine of the current user message against a previous user burst.
 *
 * It is compared against `EMBED_SIM_THRESHOLD`, not a fixed 0.5; at or
 * below the noise band it contributes nothing.
 */
export type ExemplarEmbedFn = (
  previousUser: string,
  recordId: number,
) => number | null | undefined;

export function bigramScore(queryTokens: Set<string>, previousUser: string): number {
  return keywordCoverage(previousUser, queryTokens);
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

/**
 * How much of the calibrated cosine counts as signal, in [0, 1].
 *
 * At or below the calibrated threshold it is 0 (the input is inside the
 * noise band); above it the distance from the threshold is rescaled so
 * the true ceiling (cosine 1) is 1. A `null` cosine — no local embedder,
 * a missing vector, an error — is also 0.
 */
export function normalizedCosine(
  cosine?: number | null,
  threshold: number = EMBED_SIM_THRESHOLD,
): number {
  if (cosine == null || !Number.isFinite(cosine)) return 0;
  const span = 1 - threshold;
  if (!(span > 0)) return 0;
  return clamp01((cosine - threshold) / span);
}

/** How much of the first term the calibrated cosine may ever add. */
export const SEMANTIC_WEIGHT = 0.5;

/**
 * The first scoring term: literal coverage, lifted by calibrated cosine.
 *
 * The old term was `max(coverage, (cosine − 0.5) × 2)`: the cosine could
 * replace the literal score outright, and on bge-m3's baseline it
 * usually did. This one keeps the literal coverage as its floor and
 * lets the calibrated semantic signal fill the remaining headroom:
 *
 *   coverage + SEMANTIC_WEIGHT × (1 − coverage) × normalizedCosine
 *
 * Properties of that formula:
 *   · no term takeover — the cosine adds at most SEMANTIC_WEIGHT, while
 *     literal coverage keeps its own value;
 *   · a lexical hit is never pushed *below* the floor by an
 *     uninformative embedding (normalizedCosine = 0 keeps the score);
 *   · no embedder at all is exactly the old literal pass-through.
 *
 * `bigramScore` output is already in [0, 1]; it is clamped here so a
 * caller feeding an unusual value cannot leave the first term.
 */
export function firstTermScore(coverage: number, cosine?: number | null): number {
  const literal = clamp01(coverage);
  const semantic = normalizedCosine(cosine);
  if (semantic === 0) return literal;
  return literal + SEMANTIC_WEIGHT * (1 - literal) * semantic;
}

export function scoreExemplar(parts: {
  firstTerm: number;
  contextCoverage: number;
  actMatch: number;
  emotionMatch: number;
  dayMatch: number;
  periodMatch: number;
}): number {
  return (
    0.6 * parts.firstTerm +
    0.15 * parts.contextCoverage +
    0.1 * parts.actMatch +
    0.05 * parts.emotionMatch +
    0.05 * parts.dayMatch +
    0.05 * parts.periodMatch
  );
}

function medianLength(texts: string[]): number {
  const lengths = texts.map((text) => text.trim().length).filter((n) => n > 0).sort((a, b) => a - b);
  if (!lengths.length) return 80;
  return lengths[Math.floor(lengths.length / 2)];
}

export function truncateExemplar(text: string, medianChars: number): string {
  const ceiling = Math.max(1, Math.round(medianChars * 1.5));
  const trimmed = text.trim();
  if (trimmed.length <= ceiling) return trimmed;
  return trimmed.slice(0, ceiling);
}

function asDate(value: Date | string | null | undefined): Date | null {
  if (!value) return null;
  const time = value instanceof Date ? value : new Date(value);
  return Number.isNaN(time.getTime()) ? null : time;
}

function textOf(rows: CollectedReply[]): string {
  return rows
    .filter((row) => isTextRecord(row))
    .map((row) => row.content.trim())
    .filter(Boolean)
    .join(" ");
}

function textLines(rows: CollectedReply[]): string[] {
  return rows
    .filter((row) => isTextRecord(row))
    .map((row) => row.content.trim())
    .filter(Boolean);
}

function inPeriod(at: Date | null, period: ExemplarPeriod | null | undefined): boolean {
  if (!period || !at) return false;
  const from = new Date(period.from).getTime();
  const to = new Date(period.to).getTime();
  if (!Number.isFinite(from) || !Number.isFinite(to)) return false;
  const time = at.getTime();
  return time >= from && time <= to;
}

function dayPartOf(
  at: Date | null,
  timeZone: string | null | undefined,
): ActDayPart | null {
  if (!at) return null;
  return dayPartFromHour(zonedHour(at, timeZone));
}

function recentContextText(
  history: Array<{ role: string; content: string; speaker?: string | null }> | undefined,
  userMessage: string,
): string {
  if (!history?.length) return "";
  const rows = history.map((row, index) => ({
    id: index + 1,
    role: row.role,
    content: row.content,
    speaker: row.speaker,
    kind: "text" as const,
  }));
  let turns = toTurns(rows);
  if (turns.length > 0) {
    const last = turns[turns.length - 1];
    const lastText = textOf(last);
    if (last[0]?.role === "user" && lastText === userMessage.trim()) {
      turns = turns.slice(0, -1);
    }
  }
  return textOf(turns.slice(-2).flat());
}

function lastUserTurnIndex(turns: CollectedReply[][], before: number): number {
  for (let i = before - 1; i >= 0; i--) {
    if (turns[i][0]?.role === "user" && textOf(turns[i])) return i;
  }
  return -1;
}

/**
 * The user burst that sat in front of each of their turns.
 *
 * The first text id of that burst is the key `record_embeddings` stores.
 */
export function userBurstsForEmbedding(
  records: CollectedReply[],
): Array<{ recordId: number; text: string }> {
  const out: Array<{ recordId: number; text: string }> = [];
  const seen = new Set<number>();
  for (const scene of splitScenes(records)) {
    const turns = toTurns(scene);
    for (let i = 0; i < turns.length; i++) {
      if (turns[i][0]?.role !== "assistant") continue;
      if (!turns[i].some((row) => isTextRecord(row) && row.content.trim())) continue;
      const userIndex = lastUserTurnIndex(turns, i);
      if (userIndex < 0) continue;
      const first = turns[userIndex].find((row) => isTextRecord(row) && row.content.trim());
      if (!first || seen.has(first.id)) continue;
      const text = textOf(turns[userIndex]);
      if (!text) continue;
      seen.add(first.id);
      out.push({ recordId: first.id, text });
    }
  }
  return out;
}

/**
 * Every turn, both sides, as the text to embed (C8.6).
 *
 * B2.3 embedded only the user turn in front of each reply. C8.6's
 * semantic search has to find what either side said, so the range is
 * now every turn. The key stays the first text row of the turn — the
 * same key the old range used for a user burst, so vectors stored
 * before this change are still addressable.
 */
export function turnsForEmbedding(
  records: CollectedReply[],
): Array<{ recordId: number; text: string }> {
  const out: Array<{ recordId: number; text: string }> = [];
  const seen = new Set<number>();
  for (const scene of splitScenes(records)) {
    for (const turn of toTurns(scene)) {
      const first = turn.find((row) => isTextRecord(row) && row.content.trim());
      if (!first || seen.has(first.id)) continue;
      const text = textOf(turn);
      if (!text) continue;
      seen.add(first.id);
      out.push({ recordId: first.id, text });
    }
  }
  return out;
}

/**
 * Their replies whose preceding user turn is closest to this one.
 *
 * A held-out id is excluded so evaluation cannot retrieve the answer.
 * Below the floor, nothing is returned — four unrelated lines would
 * be worse than none.
 */
export function retrieveExemplars(params: {
  userMessage: string;
  records: CollectedReply[];
  excludeIds?: Iterable<number>;
  excludeTexts?: Iterable<string>;
  minScore?: number;
  limit?: number;
  personaData?: { harmReport?: HarmReport | null } | null;
  sampledAct?: string | null;
  /**
   * When at least two first-term hits have this turn's action, keep
   * only those. The act-cluster layer turns this on.
   */
  restrictToSampledAct?: boolean;
  emotion?: string | null;
  now?: Date | null;
  timeZone?: string | null;
  period?: ExemplarPeriod | null;
  history?: Array<{ role: string; content: string; speaker?: string | null }>;
  embedCosine?: ExemplarEmbedFn;
  /**
   * Scene ids for turns that no longer sit in their real scene.
   *
   * C8.7 assembles a small window around each candidate record; those
   * windows are not in chronological order and may touch each other.
   * The caller knows which source scene each reply came from, so the
   * seed turns can still avoid taking three exchanges from one scene.
   */
  sceneKeyById?: ReadonlyMap<number, number>;
}): Exemplar[] {
  const query = params.userMessage.trim();
  if (!query) return [];
  const queryTokens = tokenize(query);
  if (!queryTokens.size) return [];
  const minScore = params.minScore ?? EXEMPLAR_MIN_SCORE;
  const limit = params.limit ?? EXEMPLAR_MAX;
  const excludedIds = new Set(params.excludeIds ?? []);
  const excludedTexts = new Set(
    [...(params.excludeTexts ?? [])].map((text) => text.trim()).filter(Boolean),
  );
  const kept = new Set(
    filterHarm(params.records, params.personaData)
      // The caller should already have asked for private rows. This is
      // the second gate: a public post is not their one-to-one voice,
      // even if a future caller passes every register.
      .filter((row) => {
        const register = row.meta?.register;
        return register == null || register === "private";
      })
      .map((row) => row.id),
  );
  const currentContext = recentContextText(params.history, query);
  const currentContextTokens = currentContext ? tokenize(currentContext) : new Set<string>();
  const currentDay = params.now ? dayPartOf(params.now, params.timeZone) : null;
  const period = params.period ?? null;
  const hasAct = Boolean(params.sampledAct);
  const hasEmotion = Boolean(params.emotion);
  const hasDay = currentDay != null;
  const hasPeriod = period != null;

  const median = medianLength(
    params.records
      .filter((row) => row.role === "assistant" && isTextRecord(row) && kept.has(row.id))
      .map((row) => row.content),
  );

  const scored: Array<Exemplar & { actMatch: number }> = [];
  let sceneKey = 0;
  for (const scene of splitScenes(params.records)) {
    sceneKey += 1;
    const turns = toTurns(scene);
    for (let i = 0; i < turns.length; i++) {
      const turn = turns[i];
      if (turn[0]?.role !== "assistant") continue;
      const turnSceneKey = params.sceneKeyById?.get(turn[0].id) ?? sceneKey;
      const lines = turn.filter(
        (row) => isTextRecord(row) && kept.has(row.id) && row.content.trim(),
      );
      if (!lines.length) continue;
      if (lines.some((row) => excludedIds.has(row.id))) continue;
      const raw = textLines(lines);
      if (raw.some((text) => excludedTexts.has(text))) continue;

      const userIndex = lastUserTurnIndex(turns, i);
      if (userIndex < 0) continue;
      const previousUser = textOf(turns[userIndex]);
      if (!previousUser) continue;
      const previousUserId = turns[userIndex].find((row) => isTextRecord(row) && row.content.trim())?.id ?? 0;

      const coverage = bigramScore(queryTokens, previousUser);
      const cosine = params.embedCosine?.(previousUser, previousUserId) ?? null;
      const firstTerm = firstTermScore(coverage, cosine);
      if (firstTerm < minScore) continue;

      const priorContext = textOf(turns.slice(Math.max(0, userIndex - 2), userIndex).flat());
      const contextCoverage =
        currentContextTokens.size > 0 && priorContext
          ? keywordCoverage(priorContext, currentContextTokens)
          : 0;

      const head = lines[0];
      const at = head.timestamp ?? null;
      const atDate = asDate(at);
      const actMatch = hasAct && head.act && head.act === params.sampledAct ? 1 : 0;
      const emotionMatch = hasEmotion && head.emotion && head.emotion === params.emotion ? 1 : 0;
      const dayMatch =
        hasDay && currentDay && dayPartOf(atDate, params.timeZone) === currentDay ? 1 : 0;
      const periodMatch = hasPeriod ? (inPeriod(atDate, period) ? 1 : 0) : 1;

      const truncated = raw.map((text) => truncateExemplar(text, median));
      const previousUserTurn = textLines(turns[userIndex]);
      const previousUserIds = turns[userIndex]
        .filter((row) => isTextRecord(row) && row.content.trim())
        .map((row) => row.id);
      scored.push({
        id: head.id,
        content: truncated.join(" "),
        turn: truncated,
        rawTurn: raw,
        turnIds: lines.map((row) => row.id),
        score: scoreExemplar({
          firstTerm,
          contextCoverage,
          actMatch,
          emotionMatch,
          dayMatch,
          periodMatch,
        }),
        actMatch,
        previousUser,
        previousUserTurn,
        previousUserIds,
        at,
        sceneKey: turnSceneKey,
      });
    }
  }

  const matchingAct = scored.filter((item) => item.actMatch === 1);
  const pool =
    params.restrictToSampledAct && hasAct && matchingAct.length >= 2 ? matchingAct : scored;
  pool.sort((a, b) => b.score - a.score || a.id - b.id);
  const unique: Exemplar[] = [];
  const seen = new Set<string>();
  for (const item of pool) {
    if (seen.has(item.content)) continue;
    seen.add(item.content);
    unique.push(item);
    if (unique.length >= limit) break;
  }
  return unique;
}

export function renderExemplars(exemplars: Exemplar[], locale: Locale = "zh"): string {
  if (!exemplars.length) return "";
  const lines = exemplars.flatMap((item) => {
    const bubbles = item.turn.length > 0 ? item.turn : [item.content];
    return bubbles.map((text) => `- ${text}`);
  });
  return [copy(locale, "prompt.exemplarsHeading"), copy(locale, "prompt.exemplarsIntro"), ...lines].join(
    "\n",
  );
}
