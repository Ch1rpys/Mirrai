/**
 * Reading the database for the adapter dataset (B9.1).
 *
 * Read-only. The records are the ones the user imported (`collected_messages`)
 * plus the held-out evaluation cases and the preference pairs the user
 * already produced:
 *
 *   - the held-out lines are what `pnpm eval` will ask the persona to
 *     reproduce, so they are removed from training;
 *   - the A/B pairs (`fidelity_pairs`) are the two answers the web chat
 *     offered, with the one the user picked;
 *   - the "what they would have said" rewrites (`fidelity_feedback`) are a
 *     chosen answer (the rewrite) against the answer that was marked unlike.
 *
 * Everything is injected so the cutter can be exercised without a database,
 * and the DB test (`data-db.test.ts`) covers the real queries.
 */
import * as db from "../db";
import { MAX_COLLECTED_MESSAGES } from "../db";
import { casesFromRows } from "../eval/dataset";
import { buildAdapterDatasetFromInput, assistantTextLines } from "./dataset";
import type {
  AdapterDataset,
  AdapterDatasetOptions,
  AdapterHeldOutLine,
  AdapterPreferenceSource,
  AdapterRecord,
} from "./types";

/** One row of `collected_messages`, as far as the adapter reads it. */
export interface AdapterRecordRow {
  id: number;
  role: string;
  content: string;
  timestamp?: Date | null;
  kind?: string | null;
}

/** The slice of `db` this module reads. Injectable for tests. */
export interface AdapterDataDeps {
  getRecords?: (personaId: number, userId: number) => Promise<AdapterRecordRow[]>;
  getCases?: (personaId: number, userId: number) => Promise<Array<{
    contextJson: unknown;
    expectedJson: unknown;
    expectedState?: string | null;
    expectedAct?: string | null;
    expectedActSource?: string | null;
    periodId?: string | null;
    source?: string | null;
  }>>;
  getPairs?: (personaId: number, userId: number) => Promise<Array<{
    messageId: number;
    chosenText: string;
    rejectedText: string;
  }>>;
  getFeedback?: (personaId: number, userId: number) => Promise<Array<{
    messageId: number;
    rewrite: string | null;
  }>>;
}

/** The records the cutter reads, in the stored order. */
export function toAdapterRecords(rows: AdapterRecordRow[]): AdapterRecord[] {
  const out: AdapterRecord[] = [];
  for (const row of rows) {
    if (row.role !== "user" && row.role !== "assistant") continue;
    const content = typeof row.content === "string" ? row.content : "";
    if (!content.trim()) continue;
    out.push({
      id: row.id,
      role: row.role,
      content,
      timestamp: row.timestamp ?? null,
      kind: row.kind ?? null,
    });
  }
  return out;
}

/**
 * The held-out lines: what the evaluation asks for, so training may not see.
 */
export function heldOutFromCases(
  rows: Array<{ contextJson: unknown; expectedJson: unknown; expectedState?: string | null;
    expectedAct?: string | null; expectedActSource?: string | null; periodId?: string | null;
    source?: string | null }>,
): AdapterHeldOutLine[] {
  const cases = casesFromRows(rows);
  const heldOut: AdapterHeldOutLine[] = [];
  for (const item of cases) {
    heldOut.push({
      ...(typeof item.expected.id === "number" ? { recordId: item.expected.id } : {}),
      content: item.expected.content,
    });
  }
  return heldOut;
}

/**
 * The preference pairs, normalised from the two stored shapes.
 *
 * A rewrite against the line that was marked unlike is the second shape: the
 * rejected answer is that line's content, found by its record id. A rewrite
 * whose original line is not in the records (the record was purged) is
 * skipped rather than guessed at.
 */
export function preferenceSourcesFromRows(
  records: AdapterRecord[],
  pairs: Array<{ messageId: number; chosenText: string; rejectedText: string }>,
  feedback: Array<{ messageId: number; rewrite: string | null }>,
): AdapterPreferenceSource[] {
  const byId = new Map<number, AdapterRecord>();
  for (const record of records) {
    if (typeof record.id === "number") byId.set(record.id, record);
  }
  const out: AdapterPreferenceSource[] = [];
  for (const pair of pairs) {
    if (!pair.chosenText.trim() || !pair.rejectedText.trim()) continue;
    out.push({
      messageId: pair.messageId,
      chosenText: pair.chosenText,
      rejectedText: pair.rejectedText,
      source: "ab",
    });
  }
  for (const item of feedback) {
    const rewrite = item.rewrite?.trim();
    if (!rewrite) continue;
    const original = byId.get(item.messageId);
    if (!original || original.role !== "assistant") continue;
    if (original.content.trim() === rewrite) continue;
    out.push({
      messageId: item.messageId,
      chosenText: rewrite,
      rejectedText: original.content,
      source: "rewrite",
    });
  }
  return out;
}

export interface AdapterSourceData {
  personaId: number;
  records: AdapterRecord[];
  heldOut: AdapterHeldOutLine[];
  preferenceSources: AdapterPreferenceSource[];
  assistantTextRows: number;
}

/** The raw inputs, read from the database. */
export async function loadAdapterSource(
  personaId: number,
  userId: number,
  deps: AdapterDataDeps = {},
): Promise<AdapterSourceData> {
  const getRecords = deps.getRecords ?? ((pid, uid) =>
    db.getCollectedMessagesForPersona(pid, uid, { limit: MAX_COLLECTED_MESSAGES }));
  const getCases = deps.getCases ?? ((pid, uid) => db.getEvalCases(pid, uid));
  const getPairs = deps.getPairs ?? ((pid, uid) => db.listFidelityPairs(pid, uid));
  const getFeedback = deps.getFeedback ?? ((pid, uid) => db.listFidelityFeedbackForPersona(pid, uid));

  const rows = await getRecords(personaId, userId);
  const records = toAdapterRecords(rows as AdapterRecordRow[]);
  const heldOut = heldOutFromCases(await getCases(personaId, userId));
  const preferenceSources = preferenceSourcesFromRows(
    records,
    await getPairs(personaId, userId),
    await getFeedback(personaId, userId),
  );
  return {
    personaId,
    records,
    heldOut,
    preferenceSources,
    assistantTextRows: assistantTextLines(records),
  };
}

/** The dataset, cut from the database in one call. */
export async function loadAdapterDataset(
  personaId: number,
  userId: number,
  options: AdapterDatasetOptions = {},
  deps: AdapterDataDeps = {},
): Promise<{ source: AdapterSourceData; dataset: AdapterDataset }> {
  const source = await loadAdapterSource(personaId, userId, deps);
  const dataset = buildAdapterDatasetFromInput(
    {
      records: source.records,
      heldOut: source.heldOut,
      preferenceSources: source.preferenceSources,
    },
    options,
  );
  return { source, dataset };
}
