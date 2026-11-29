/**
 * Exemplars retrieved by a query instead of by reading every record.
 *
 * C8.7. Each turn used to read the persona's whole history into memory
 * and score every reply. A long history made that the most expensive
 * thing in an ordinary conversation. Now the candidate user lines come
 * from the full-text index, and only the rows around them are read.
 *
 * The old path is still the fallback: rows imported before C8.6 have
 * no search tokens yet, and a search would silently miss them.
 *
 * B2.3 fix: the lexical prefilter is only a *pre*filter. A purely
 * semantic paraphrase ("研究明天穿哪件外套" against "刚洗完澡在挑衣服")
 * has no bigram overlap, so the overlap query comes back empty and the
 * embedding layer never gets a look in. When that happens this module
 * asks the semantic search for candidate user lines instead, windows
 * the same records around them and hands them to the same scorer. The
 * fallback is best effort: no embedder, an embedding error or an old
 * database layer leaves the answer exactly what it was before — no
 * candidates, no exemplars.
 */
import type { Exemplar, CollectedReply } from "./exemplars";
import { retrieveExemplarsWithEmbed } from "./embeddings";
import { toTurns } from "@shared/scenes";
import * as db from "../db";
import type { HarmReport } from "@shared/harm";
import type { ExemplarPeriod } from "./exemplars";

export interface TableExemplarParams {
  personaId: number;
  userId: number;
  userMessage: string;
  excludeIds?: Iterable<number>;
  excludeTexts?: Iterable<string>;
  personaData?: { harmReport?: HarmReport | null } | null;
  sampledAct?: string | null;
  restrictToSampledAct?: boolean;
  emotion?: string | null;
  now?: Date | null;
  timeZone?: string | null;
  period?: ExemplarPeriod | null;
  history?: Array<{ role: string; content: string; speaker?: string | null }>;
}

/**
 * How many candidate user lines the semantic fallback may return.
 *
 * The lexical prefilter takes up to 200 ranked lines; the semantic hits
 * are already ordered by cosine, so a much smaller cap keeps the window
 * reads (and the per-turn embedding cosine) cheap while still leaving
 * the scorer a real set to choose from.
 */
export const SEMANTIC_FALLBACK_CANDIDATES = 40;

function periodDates(period: ExemplarPeriod | null | undefined): {
  from?: Date;
  to?: Date;
} {
  if (!period) return {};
  const from = new Date(period.from);
  const to = new Date(period.to);
  return {
    ...(Number.isFinite(from.getTime()) ? { from } : {}),
    ...(Number.isFinite(to.getTime()) ? { to } : {}),
  };
}

/**
 * Candidate user record ids from the embedding index (B2.3 fix).
 *
 * Returns `null` when the semantic layer cannot answer — the local
 * embedding model is down, the database has no such function, or the
 * call throws. The caller then keeps the previous behavior (no lexical
 * candidates means no exemplars), so a missing embedder cannot break a
 * turn that used to work.
 *
 * The held-out ids/texts the caller is excluding are dropped from the
 * candidates before their windows are read, and the period is passed
 * straight to the search so a semantically close line outside the
 * selected stretch is not used either. Act/emotion filtering stays
 * where it was: in the scorer, on the turns around each candidate.
 */
async function semanticFallbackCandidateIds(
  params: TableExemplarParams,
  range: { from?: Date; to?: Date },
): Promise<number[] | null> {
  try {
    // The export is looked up dynamically on purpose: a test double (and
    // a database layer older than C8.6) simply has no semantic search,
    // and that is "cannot answer", not a crash.
    const search = (db as Record<string, unknown>).searchRecordsSemantic as
      | ((
          personaId: number,
          userId: number,
          options: {
            q: string;
            role?: "assistant" | "user" | "all";
            k?: number;
            from?: Date;
            to?: Date;
          },
        ) => Promise<{ hits: Array<{ id: number; content: string }> } | null>)
      | undefined;
    if (typeof search !== "function") return null;
    const result = await search(params.personaId, params.userId, {
      q: params.userMessage,
      role: "user",
      k: SEMANTIC_FALLBACK_CANDIDATES,
      ...range,
    });
    if (!result) return null;
    const excludedIds = new Set(params.excludeIds ?? []);
    const excludedTexts = new Set(
      [...(params.excludeTexts ?? [])].map((text) => text.trim()).filter(Boolean),
    );
    return result.hits
      .filter((hit) => !excludedIds.has(hit.id) && !excludedTexts.has(hit.content.trim()))
      .map((hit) => hit.id);
  } catch {
    return null;
  }
}

/**
 * `null` means "the table cannot answer this turn" — no records at
 * all, or rows whose tokens have not been filled in yet. The caller
 * then uses the old full read, and the answer is the one it always
 * gave.
 */
export async function retrieveExemplarsFromTable(
  params: TableExemplarParams,
): Promise<Exemplar[] | null> {
  try {
    const total = await db.countRecords(params.personaId, params.userId, { register: "all" });
    if (total === 0) return null;
    const missing = await db.countRecords(params.personaId, params.userId, {
      tokensMissing: true,
      register: "all",
    });
    if (missing > 0) return null;
  } catch {
    return null;
  }

  const { from, to } = periodDates(params.period);
  let candidateIds: number[];
  try {
    const candidates = await db.candidateRecordsByOverlap(params.personaId, params.userId, {
      text: params.userMessage,
      role: "user",
      limit: 200,
      ...(from ? { from } : {}),
      ...(to ? { to } : {}),
    });
    candidateIds = candidates.map((candidate) => candidate.id);
  } catch {
    return null;
  }
  if (candidateIds.length === 0) {
    /**
     * Purely semantic paraphrase (B2.3 fix). The overlap prefilter found
     * nothing literal, so the candidate set comes from the embedding
     * index instead. `null` means the semantic layer is unavailable and
     * the previous behavior (no candidates → no exemplars) stands.
     */
    const semantic = await semanticFallbackCandidateIds(params, { from, to });
    if (!semantic || semantic.length === 0) return [];
    candidateIds = semantic;
  }

  let windows: Awaited<ReturnType<typeof db.getWindowsAroundUserRecords>>;
  try {
    windows = await db.getWindowsAroundUserRecords(candidateIds, params.userId, {
      before: 4,
      after: 8,
      maxGapHours: 6,
    });
  } catch {
    return null;
  }

  /**
   * A small ordered record around each candidate.
   *
   * The scorer wants turns, not lines, so the user burst in front of a
   * reply and the reply's own bubbles are read together. Rows already
   * added by an earlier candidate are not added twice.
   */
  const records: CollectedReply[] = [];
  const seen = new Set<number>();
  const sceneKeyById = new Map<number, number>();
  let sceneKey = 0;
  for (const candidateId of candidateIds) {
    const window = windows.get(candidateId);
    if (!window) continue;
    const block = [...window.before, window.candidate, ...window.after];
    const turns = toTurns(block);
    const candidateTurn = turns.findIndex((turn) =>
      turn.some((row) => row.id === candidateId),
    );
    const reply = candidateTurn >= 0 ? turns[candidateTurn + 1] : undefined;
    if (reply?.[0]?.role === "assistant") {
      sceneKeyById.set(reply[0].id, sceneKey);
    }
    sceneKey += 1;
    for (const row of block) {
      if (seen.has(row.id)) continue;
      seen.add(row.id);
      records.push(row as CollectedReply);
    }
  }
  if (records.length === 0) return [];

  return retrieveExemplarsWithEmbed({
    userMessage: params.userMessage,
    records,
    excludeIds: params.excludeIds,
    excludeTexts: params.excludeTexts,
    personaData: params.personaData,
    sampledAct: params.sampledAct,
    restrictToSampledAct: Boolean(params.restrictToSampledAct),
    emotion: params.emotion,
    now: params.now ?? null,
    timeZone: params.timeZone ?? null,
    period: params.period ?? null,
    history: params.history,
    sceneKeyById,
    personaId: params.personaId,
    userId: params.userId,
  });
}
