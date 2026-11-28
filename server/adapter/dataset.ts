/**
 * Cutting a persona's imported records into adapter training data (B9.1).
 *
 * The pairs are the same shape the voice is measured on: the conversation
 * before a burst, and the whole burst of consecutive messages they sent.
 * Three rules matter and are tested:
 *
 *   - **held-out lines never train.** The evaluation cuts one of their lines
 *     away and asks the persona to produce it again; training on it would
 *     make that measurement meaningless. The held-out lines are removed by
 *     content and by record id, and a burst that contains one is dropped
 *     whole (cutting around it would change the rhythm the adapter learns).
 *   - **a burst is whole.** The completion is every consecutive assistant
 *     message after the same user message; the split rhythm is part of the
 *     voice (B5.8), so the burst is never cut in the middle.
 *   - **preferences are the user's own.** The A/B choices from the web chat
 *     and the "what they would have said" rewrites are the only pairs where
 *     one answer is known to be closer to the person than another. They are
 *     carried separately, never mixed into the supervised examples.
 *
 * Pure: it takes records and options, and returns examples. The DB read that
 * fills the inputs lives in `data.ts`; the JSONL export lives in `export.ts`.
 */
import { isTextRecord } from "@shared/records";
import type {
  AdapterDataset,
  AdapterDatasetOptions,
  AdapterDatasetStats,
  AdapterHeldOutLine,
  AdapterPreferenceExample,
  AdapterPreferenceSource,
  AdapterRecord,
  AdapterSftExample,
} from "./types";

/** Messages of context before a burst. */
export const DEFAULT_CONTEXT_SIZE = 8;
/** A silence this long starts a new scene. */
export const DEFAULT_SCENE_BREAK_HOURS = 6;
/** A completion shorter than this is noise, not a voice. */
export const DEFAULT_MIN_COMPLETION_CHARS = 2;
/** A single line longer than this is dropped rather than truncated. */
export const DEFAULT_MAX_LINE_CHARS = 2_000;
/** How many examples a default export keeps. */
export const DEFAULT_MAX_EXAMPLES = 20_000;
export const DEFAULT_MAX_PREFERENCES = 2_000;

/** Whitespace is collapsed for model input, never inside a CJK sentence. */
export function normalizeLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function sceneBreakMs(hours: number): number {
  return Math.max(0, hours) * 3_600_000;
}

/**
 * The context before one position, cut at a scene break.
 *
 * It must contain at least one user message: an assistant burst with no
 * question in front of it is not a training pair, it is half a conversation.
 * The window is filled from the end (nearest messages first), so a long
 * history always keeps what was said right before the burst.
 */
function contextBefore(
  records: AdapterRecord[],
  index: number,
  contextSize: number,
  breakMs: number,
): Array<{ role: "user" | "assistant"; content: string }> | null {
  const out: Array<{ role: "user" | "assistant"; content: string }> = [];
  let nextTime: Date | null = records[index]?.timestamp ?? null;
  for (let i = index - 1; i >= 0 && out.length < contextSize; i -= 1) {
    const record = records[i];
    if (!record) break;
    const time = record.timestamp;
    if (breakMs > 0 && nextTime && time) {
      if (nextTime.getTime() - time.getTime() > breakMs) break;
    }
    if (time) nextTime = time;
    const content = normalizeLine(record.content);
    if (!content) continue;
    out.push({ role: record.role, content });
  }
  if (!out.some((message) => message.role === "user")) return null;
  return out.reverse();
}

/** A text line they sent, or null for a user line, a media row or an empty one. */
function assistantText(record: AdapterRecord, maxLineChars: number): string | null {
  if (record.role !== "assistant") return null;
  if (!isTextRecord(record)) return null;
  const content = normalizeLine(record.content);
  if (!content || content.length > maxLineChars) return null;
  return content;
}

function emptyStats(records: number, heldOutLines: number): AdapterDatasetStats {
  return {
    records,
    assistantTextRows: 0,
    bursts: 0,
    keptBursts: 0,
    skippedHeldOut: 0,
    skippedNoContext: 0,
    skippedTooShort: 0,
    heldOutLines,
    examples: 0,
    preferences: 0,
    averageContextChars: 0,
    averageCompletionChars: 0,
  };
}

function average(values: number[]): number {
  if (!values.length) return 0;
  return Math.round(values.reduce((sum, value) => sum + value, 0) / values.length);
}

/**
 * Cuts the records into supervised bursts and preference pairs.
 *
 * Deterministic: the record order decides the order of the output, and a cap
 * keeps the first N. A test can compare two runs byte for byte.
 */
export function buildAdapterDataset(
  records: AdapterRecord[],
  options: AdapterDatasetOptions = {},
): AdapterDataset {
  const contextSize = Math.max(1, options.contextSize ?? DEFAULT_CONTEXT_SIZE);
  const breakMs = sceneBreakMs(options.sceneBreakHours ?? DEFAULT_SCENE_BREAK_HOURS);
  const minCompletionChars = Math.max(1, options.minCompletionChars ?? DEFAULT_MIN_COMPLETION_CHARS);
  const maxLineChars = Math.max(1, options.maxLineChars ?? DEFAULT_MAX_LINE_CHARS);
  const maxExamples = Math.max(1, options.maxExamples ?? DEFAULT_MAX_EXAMPLES);
  const maxPreferences = Math.max(0, options.maxPreferences ?? DEFAULT_MAX_PREFERENCES);

  const heldOut = options.heldOut ?? [];
  const heldOutIds = new Set<number>();
  const heldOutContents = new Set<string>();
  for (const line of heldOut) {
    if (typeof line.recordId === "number") heldOutIds.add(line.recordId);
    if (typeof line.content === "string") {
      const normalized = normalizeLine(line.content);
      if (normalized) heldOutContents.add(normalized);
    }
  }
  const isHeldOut = (record: AdapterRecord): boolean => {
    if (typeof record.id === "number" && heldOutIds.has(record.id)) return true;
    return heldOutContents.has(normalizeLine(record.content));
  };

  const stats = emptyStats(records.length, heldOut.length);
  const examples: AdapterSftExample[] = [];
  const contextChars: number[] = [];
  const completionChars: number[] = [];

  // Every text line they sent counts toward the data-size check, even one
  // that ends up in a skipped burst: it is how much voice there is.
  stats.assistantTextRows = assistantTextLines(records);

  let index = 0;
  while (index < records.length) {
    if (records[index]?.role !== "assistant") {
      index += 1;
      continue;
    }
    const start = index;
    const burst: AdapterRecord[] = [];
    while (index < records.length && records[index]?.role === "assistant") {
      burst.push(records[index]!);
      index += 1;
    }
    stats.bursts += 1;

    const completionLines: string[] = [];
    const recordIds: number[] = [];
    let heldOutInBurst = false;
    for (const record of burst) {
      if (isHeldOut(record)) heldOutInBurst = true;
      const text = assistantText(record, maxLineChars);
      if (text === null) continue;
      completionLines.push(text);
      if (typeof record.id === "number") recordIds.push(record.id);
    }
    if (heldOutInBurst) {
      stats.skippedHeldOut += 1;
      continue;
    }
    if (!completionLines.length) continue;
    const completion = completionLines.join("\n");
    if (completion.length < minCompletionChars) {
      stats.skippedTooShort += 1;
      continue;
    }
    // A line longer than the cap is dropped, not truncated: a cut-in-half
    // sentence teaches the adapter a pause that was never there.
    if (completionLines.some((line) => line.length > maxLineChars)) continue;
    const context = contextBefore(records, start, contextSize, breakMs);
    if (!context) {
      stats.skippedNoContext += 1;
      continue;
    }
    if (examples.length >= maxExamples) continue;
    stats.keptBursts += 1;
    examples.push({ context, completion, recordIds });
    contextChars.push(context.reduce((sum, message) => sum + message.content.length, 0));
    completionChars.push(completion.length);
  }

  // Preference pairs: the same context before the marked message, with the
  // two answers. The prompt-side context must contain a user message too.
  const indexOf = new Map<number, number>();
  for (let i = 0; i < records.length; i += 1) {
    const id = records[i]?.id;
    if (typeof id === "number") indexOf.set(id, i);
  }
  const preferences: AdapterPreferenceExample[] = [];
  const seen = new Set<string>();
  for (const pair of options.preferences ?? []) {
    if (preferences.length >= maxPreferences) break;
    const position = indexOf.get(pair.messageId);
    if (position === undefined) continue;
    const context = contextBefore(records, position, contextSize, breakMs);
    if (!context) continue;
    const chosen = normalizeLine(pair.chosenText);
    const rejected = normalizeLine(pair.rejectedText);
    if (!chosen || !rejected || chosen === rejected) continue;
    if (chosen.length > maxLineChars || rejected.length > maxLineChars) continue;
    if (isHeldOut(records[position]!)) continue;
    const key = `${pair.source}\u0000${chosen}\u0000${rejected}\u0000${context.map((m) => m.content).join("\u0001")}`;
    if (seen.has(key)) continue;
    seen.add(key);
    preferences.push({ context, chosen, rejected, source: pair.source, recordIds: [pair.messageId] });
  }

  stats.examples = examples.length;
  stats.preferences = preferences.length;
  stats.averageContextChars = average(contextChars);
  stats.averageCompletionChars = average(completionChars);
  return { examples, preferences, stats };
}

/**
 * The inputs the splitter needs, assembled by the caller.
 *
 * `preferenceSources` are already the user's choices; `heldOut` is what the
 * evaluation will ask for, so it must not train.
 */
export interface AdapterDatasetInput {
  records: AdapterRecord[];
  heldOut: AdapterHeldOutLine[];
  preferenceSources: AdapterPreferenceSource[];
}

/** The one call a CLI or a route uses to go from inputs to dataset. */
export function buildAdapterDatasetFromInput(
  input: AdapterDatasetInput,
  options: AdapterDatasetOptions = {},
): AdapterDataset {
  return buildAdapterDataset(input.records, {
    ...options,
    heldOut: input.heldOut,
    preferences: input.preferenceSources,
  });
}

/**
 * The training-line count the plan uses for the "enough data" blocker.
 *
 * Length does not matter here: a long line is dropped from one pair, but it
 * is still a line of their voice. Media rows and empty rows are not.
 */
export function assistantTextLines(records: AdapterRecord[]): number {
  let count = 0;
  for (const record of records) {
    if (record.role !== "assistant") continue;
    if (!isTextRecord(record)) continue;
    if (!normalizeLine(record.content)) continue;
    count += 1;
  }
  return count;
}

/** Exported for the tests: the held-out check one burst uses. */
export function lineIsHeldOut(record: AdapterRecord, heldOut: AdapterHeldOutLine[]): boolean {
  for (const line of heldOut) {
    if (typeof line.recordId === "number" && line.recordId === record.id) return true;
    if (typeof line.content === "string" && normalizeLine(line.content) === normalizeLine(record.content)) {
      return true;
    }
  }
  return false;
}
