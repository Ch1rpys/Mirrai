/**
 * The tone summary the local adapter writes from the records (B9.1).
 *
 * The per-turn sample (see `voice-hint.ts`) only sees the last few messages.
 * This module is the other half the user asked for: when records arrive
 * (first import and every later append), the local adapter reads as much of
 * the record as fits its context, writes a summary of *how the person talks*
 * — line length, bursts, particles, punctuation, address forms, catchphrases
 * — and that summary is stored next to that persona. Every reply afterwards
 * carries it as a persistent style reference in the system prompt of the
 * configured model, which still writes the whole reply.
 *
 * Choices that matter:
 *
 *  - the summary is *derived text*, stored on disk under the data root
 *    (`adapter-voice/<personaId>.json`, 0600), never in the database and
 *    never in the repository;
 *  - an encrypted account is skipped: a plaintext summary of its records on
 *    disk would contradict what enabling encryption promises;
 *  - records are versioned (`recordsVersion`); when the version moves the
 *    summary is regenerated in the background and the old one keeps being
 *    used until the new one exists;
 *  - "as much as possible" reads the whole record as a paged stream and
 *    samples it evenly down to 4,000 text lines / 12,000 characters (plus
 *    the last 200 lines), because the local model's context is finite;
 *  - any failure means "no summary" (or the previous one), never a failed
 *    import or a failed turn.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { copy, type Locale } from "@shared/copy";
import { asMaterial } from "../_core/material";
import * as db from "../db";
import { resolveDataRoot } from "../bootstrap/bootstrap";
import { isEncryptionEnabled } from "../encryption/lock";
import { resolveAdapterAvailability, type AdapterInference } from "./inference";
import { createLocalAdapterProvider } from "./local-provider";
import type { LLMProvider } from "../llm/types";

export const VOICE_PROFILE_VERSION = 1;
/** How many text lines the summary input keeps at most. */
export const VOICE_PROFILE_MAX_LINES = 4_000;
/** The character budget of the summary input (the local context is finite). */
export const VOICE_PROFILE_INPUT_CHARS = 12_000;
/** A record with fewer text lines than this is not summarised. */
export const VOICE_PROFILE_MIN_LINES = 40;
/** The most the summary may add to the system prompt. */
export const VOICE_PROFILE_SUMMARY_CHARS = 600;
/** A background summary may take longer than a turn; it is not on the reply path. */
export const VOICE_PROFILE_TIMEOUT_MS = 120_000;
export const VOICE_PROFILE_MAX_TOKENS = 400;
export const VOICE_PROFILE_TEMPERATURE = 0.4;
/** A line longer than this is cut for the summary input. */
export const VOICE_PROFILE_LINE_CHARS = 500;

export interface AdapterVoiceProfile {
  version: 1;
  personaId: number;
  /** The records version the summary was generated from. */
  recordsVersion: string;
  locale: Locale;
  summary: string;
  /** How many record lines went into it (after sampling). */
  sourceLines: number;
  generatedAt: string;
}

export interface ToneRecordRow {
  role: string;
  content: string;
  kind?: string | null;
}

/** The directory the summaries live in, next to the adapter weights. */
export function voiceProfileDirectory(dataRoot = resolveDataRoot()): string {
  return path.join(dataRoot, "adapter-voice");
}

export function voiceProfilePath(personaId: number, dataRoot = resolveDataRoot()): string {
  if (!Number.isInteger(personaId) || personaId <= 0) {
    throw new Error("The voice profile needs a positive persona id.");
  }
  return path.join(voiceProfileDirectory(dataRoot), `${personaId}.json`);
}

/**
 * Reads a stored summary.
 *
 * A corrupt file, another persona's id or an unknown version is "no
 * summary", not an error a turn has to handle.
 */
export function readVoiceProfile(
  personaId: number,
  dataRoot = resolveDataRoot(),
): AdapterVoiceProfile | null {
  const file = voiceProfilePath(personaId, dataRoot);
  if (!existsSync(file)) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  const row = parsed as Record<string, unknown>;
  if (row.version !== VOICE_PROFILE_VERSION) return null;
  if (row.personaId !== personaId) return null;
  if (typeof row.recordsVersion !== "string" || !row.recordsVersion) return null;
  if (row.locale !== "zh" && row.locale !== "en") return null;
  if (typeof row.summary !== "string" || !row.summary.trim()) return null;
  const sourceLines = typeof row.sourceLines === "number" && Number.isFinite(row.sourceLines)
    ? Math.max(0, Math.round(row.sourceLines))
    : 0;
  const generatedAt = typeof row.generatedAt === "string" ? row.generatedAt : "";
  return {
    version: VOICE_PROFILE_VERSION,
    personaId,
    recordsVersion: row.recordsVersion,
    locale: row.locale,
    summary: row.summary.trim(),
    sourceLines,
    generatedAt,
  };
}

/** Writes a summary, creating the directory. Replaces an older one. */
export function writeVoiceProfile(
  profile: AdapterVoiceProfile,
  dataRoot = resolveDataRoot(),
): string {
  const file = voiceProfilePath(profile.personaId, dataRoot);
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  writeFileSync(file, `${JSON.stringify(profile, null, 2)}\n`, { mode: 0o600 });
  return file;
}

/**
 * The text lines the summary is made from.
 *
 * Only text lines the persona themselves sent are used. When the record is
 * long, the lines are sampled evenly across the whole record (not only the
 * recent ones) and the join stops at the character budget.
 */
export function selectToneSample(
  rows: ToneRecordRow[],
  options: { maxLines?: number; inputChars?: number; lineChars?: number } = {},
): { lines: string[]; text: string; total: number } {
  const maxLines = Math.max(1, options.maxLines ?? VOICE_PROFILE_MAX_LINES);
  const inputChars = Math.max(1, options.inputChars ?? VOICE_PROFILE_INPUT_CHARS);
  const lineChars = Math.max(1, options.lineChars ?? VOICE_PROFILE_LINE_CHARS);
  const lines: string[] = [];
  for (const row of rows) {
    if (row.role !== "assistant") continue;
    if ((row.kind ?? "text") !== "text") continue;
    const content = typeof row.content === "string"
      ? row.content.replace(/\s+/g, " ").trim()
      : "";
    if (!content) continue;
    lines.push(Array.from(content).slice(0, lineChars).join(""));
  }
  const total = lines.length;
  const step = Math.max(1, Math.ceil(total / maxLines));
  const sampled: string[] = [];
  const seen = new Set<string>();
  for (let index = 0; index < total; index += step) {
    const line = lines[index]!;
    sampled.push(line);
    seen.add(line);
  }
  // Keep the most recent stretch too: a summary that never saw the last
  // months would miss how they talk now.
  const recentCount = Math.min(sampled.length, Math.max(1, Math.floor(maxLines / 10)));
  for (let index = Math.max(0, total - recentCount); index < total; index += 1) {
    const line = lines[index]!;
    if (!seen.has(line)) {
      sampled.push(line);
      seen.add(line);
    }
  }
  let text = "";
  for (const line of sampled) {
    if (text.length + line.length + 1 > inputChars) break;
    text += `${text ? "\n" : ""}${line}`;
  }
  return { lines: sampled, text, total };
}

/** The prompt the local adapter answers for the summary. */
export function buildToneSummaryMessages(locale: Locale, text: string): Array<{ role: "system" | "user"; content: string }> {
  return [
    { role: "system", content: copy(locale, "prompt.adapterVoiceSummaryInstruction") },
    {
      role: "user",
      content: `${copy(locale, "prompt.adapterVoiceSummaryRecords")}\n${text}`,
    },
  ];
}

const MATERIAL_TAG = /<\s*\/?\s*persona_data\s*>/gi;

/**
 * Cleans the summary the local model wrote.
 *
 * It is prose, so line breaks and bullet points stay; code fences, wrapping
 * quotes and prompt-tag spellings do not. Long output is capped.
 */
export function sanitizeVoiceProfileSummary(
  raw: string,
  maxChars = VOICE_PROFILE_SUMMARY_CHARS,
): string | null {
  let text = String(raw ?? "").replace(/\r\n?/g, "\n").trim();
  if (!text) return null;
  text = text.replace(/^```[A-Za-z0-9_-]*\n?/, "").replace(/\n?```$/, "").trim();
  const wrappers: Array<[string, string]> = [
    ['"', '"'],
    ["'", "'"],
    ["“", "”"],
  ];
  for (const [open, close] of wrappers) {
    if (text.length > open.length + close.length && text.startsWith(open) && text.endsWith(close)) {
      text = text.slice(open.length, text.length - close.length).trim();
      break;
    }
  }
  text = text.replace(MATERIAL_TAG, "");
  const lines = text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(0, 12);
  text = lines.join("\n").trim();
  if (!text) return null;
  const chars = Array.from(text);
  if (chars.length > maxChars) text = chars.slice(0, maxChars).join("").trim();
  return text || null;
}

/** The system-prompt section: heading, tone-only notice, fenced summary. */
export function buildAdapterVoiceProfileSection(summary: string, locale: Locale): string {
  return [
    copy(locale, "prompt.adapterVoiceProfileHeading"),
    copy(locale, "prompt.adapterVoiceProfileNotice"),
    asMaterial(summary, locale),
  ].join("\n");
}

export interface VoiceProfileDeps {
  env?: NodeJS.ProcessEnv;
  dataRoot?: string;
  resolveAvailability?: typeof resolveAdapterAvailability;
  localProvider?: (inference: Extract<AdapterInference, { available: true }>) => LLMProvider;
  loadRows?: (personaId: number, userId: number) => Promise<ToneRecordRow[]>;
  loadVersion?: (personaId: number, userId: number) => Promise<string>;
  loadEncryption?: (userId: number) => Promise<boolean>;
  timeoutMs?: number;
  now?: () => Date;
  logger?: (line: string) => void;
}

/**
 * Reads the whole record, sampled evenly.
 *
 * The read is a paged stream (`iterateRecords`), not the 20,000-row
 * convenience read, so a persona with more records really is summarised from
 * all of them: every `stride`-th of their text lines is kept across the whole
 * timeline, plus the last 200 lines so the recent voice is not lost.
 */
export async function loadToneRows(personaId: number, userId: number): Promise<ToneRecordRow[]> {
  const total = await db.countRecords(personaId, userId);
  const stride = Math.max(1, Math.ceil(total / VOICE_PROFILE_MAX_LINES));
  const sampled: ToneRecordRow[] = [];
  const recent: ToneRecordRow[] = [];
  let matched = 0;
  for await (const row of db.iterateRecords(personaId, userId)) {
    if (row.role !== "assistant") continue;
    if ((row.kind ?? "text") !== "text") continue;
    if (!String(row.content ?? "").trim()) continue;
    matched += 1;
    const line = { role: "assistant", content: row.content, kind: "text" };
    if (matched % stride === 0) sampled.push(line);
    recent.push(line);
    if (recent.length > 200) recent.shift();
  }
  const seen = new Set(sampled.map((row) => row.content));
  for (const row of recent) {
    if (!seen.has(row.content)) {
      sampled.push(row);
      seen.add(row.content);
    }
  }
  return sampled;
}

/** One generation per persona at a time; a second call joins the first. */
const inFlight = new Map<number, Promise<AdapterVoiceProfile | null>>();

/** Only used by tests; production never needs to clear it. */
export function resetVoiceProfileInFlight(): void {
  inFlight.clear();
}

function warnOnce(): (line: string) => void {
  let warned = false;
  return (line: string) => {
    if (warned) return;
    warned = true;
    console.warn(line);
  };
}
const defaultWarn = warnOnce();

/**
 * Reads the records and asks the local adapter for a tone summary.
 *
 * Returns null when there is nothing usable; never throws to its caller's
 * import/turn (the `schedule` wrapper catches and logs).
 */
export async function generateAdapterVoiceProfile(params: {
  personaId: number;
  userId: number;
  locale: Locale;
  deps?: VoiceProfileDeps;
}): Promise<AdapterVoiceProfile | null> {
  const existing = inFlight.get(params.personaId);
  if (existing) return existing;
  const promise = generateOnce(params);
  inFlight.set(params.personaId, promise);
  try {
    return await promise;
  } finally {
    inFlight.delete(params.personaId);
  }
}

async function generateOnce(params: {
  personaId: number;
  userId: number;
  locale: Locale;
  deps?: VoiceProfileDeps;
}): Promise<AdapterVoiceProfile | null> {
  const deps = params.deps ?? {};
  const loadEncryption = deps.loadEncryption ?? isEncryptionEnabled;
  try {
    if (await loadEncryption(params.userId)) return null;
  } catch {
    return null;
  }
  // The adapter check is a filesystem read; do it before loading a record
  // that may hold a million rows, so a switch without an adapter costs
  // nothing.
  const inference = (deps.resolveAvailability ?? resolveAdapterAvailability)(params.personaId, {
    env: deps.env ?? process.env,
    ...(deps.dataRoot ? { dataRoot: deps.dataRoot } : {}),
  });
  if (!inference.available) return null;
  const loadRows = deps.loadRows ?? loadToneRows;
  let rows: ToneRecordRow[];
  try {
    rows = await loadRows(params.personaId, params.userId);
  } catch {
    return null;
  }
  const sample = selectToneSample(rows);
  if (sample.lines.length < VOICE_PROFILE_MIN_LINES || !sample.text) return null;
  const local = (deps.localProvider ?? createLocalAdapterProvider)(inference);
  let raw: string;
  try {
    raw = await local.invoke(buildToneSummaryMessages(params.locale, sample.text), {
      maxTokens: VOICE_PROFILE_MAX_TOKENS,
      temperature: VOICE_PROFILE_TEMPERATURE,
      signal: AbortSignal.timeout(deps.timeoutMs ?? VOICE_PROFILE_TIMEOUT_MS),
    });
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    (deps.logger ?? defaultWarn)(`[Adapter voice] The tone summary could not be written: ${reason}`);
    return null;
  }
  const summary = sanitizeVoiceProfileSummary(raw);
  if (!summary) return null;
  let recordsVersion = "0:0";
  try {
    recordsVersion = await (deps.loadVersion ?? db.getRecordsVersion)(params.personaId, params.userId);
  } catch {
    recordsVersion = "0:0";
  }
  const profile: AdapterVoiceProfile = {
    version: VOICE_PROFILE_VERSION,
    personaId: params.personaId,
    recordsVersion,
    locale: params.locale,
    summary,
    sourceLines: sample.lines.length,
    generatedAt: (deps.now?.() ?? new Date()).toISOString(),
  };
  try {
    writeVoiceProfile(profile, deps.dataRoot ?? resolveDataRoot());
  } catch {
    return null;
  }
  return profile;
}

/**
 * Regenerates in the background, after an import or when the switch is
 * turned on. The caller does not wait for it.
 */
export function scheduleAdapterVoiceProfileRefresh(params: {
  personaId: number;
  userId: number;
  locale: Locale;
  deps?: VoiceProfileDeps;
}): Promise<void> {
  const deps = params.deps ?? {};
  return generateAdapterVoiceProfile(params).then(
    () => undefined,
    (error: unknown) => {
      const reason = error instanceof Error ? error.message : String(error);
      (deps.logger ?? defaultWarn)(`[Adapter voice] The tone summary could not be refreshed: ${reason}`);
    },
  );
}

export interface VoiceProfileSectionInput {
  persona: { id: number; name?: string | null };
  userId: number;
  locale: Locale;
  deps?: VoiceProfileDeps;
}

/**
 * The section for one turn; schedules a refresh when the summary is missing
 * or stale, and returns the stored (possibly stale) one meanwhile.
 */
export async function adapterVoiceProfileSectionForTurn(
  input: VoiceProfileSectionInput,
): Promise<string | null> {
  const deps = input.deps ?? {};
  const dataRoot = deps.dataRoot ?? resolveDataRoot();
  let recordsVersion = "0:0";
  try {
    recordsVersion = await (deps.loadVersion ?? db.getRecordsVersion)(input.persona.id, input.userId);
  } catch {
    recordsVersion = "0:0";
  }
  const profile = readVoiceProfile(input.persona.id, dataRoot);
  if (!profile || profile.recordsVersion !== recordsVersion) {
    void scheduleAdapterVoiceProfileRefresh({
      personaId: input.persona.id,
      userId: input.userId,
      locale: input.locale,
      deps: { ...deps, dataRoot },
    });
  }
  if (!profile?.summary) return null;
  return buildAdapterVoiceProfileSection(profile.summary, input.locale);
}
