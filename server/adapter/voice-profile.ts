/**
 * The quantized tone reference the local-adapter voice mode adds to the prompt (B9.1).
 *
 * The first version of this module asked the local adapter to *write* a prose
 * summary of the records ("short lines, uses 呀, sends one or two messages
 * in a row, likes pudding and 杨枝甘露"). That summary was injected into the
 * strong model's system prompt as a tone reference, but it also carried
 * entities, foods, names, places and events from the records. Measured
 * consequences (b9.md §3-4): the strong model copied some of that content,
 * and voice-reference mode was 16:20 against the plain strong model.
 *
 * This version removes the generated text entirely: the reference is
 * *computed* from the records, and it contains only quantized style axes —
 * line-length buckets, burst sizes, the particle set, ending-punctuation
 * rates, comma density, the newline rate, and laugh/emoji rates. There is no
 * free text for content to hide in:
 *
 *   - every number is a rounded share from `measureFingerprint` (the same
 *     measurement B3 uses) and from the speaker runs in the records;
 *   - the only words that can appear are the fixed axis labels and the
 *     single-character particles from `PARTICLES`;
 *   - {@link isStyleOnlySummary} rejects anything outside that vocabulary,
 *     so a future change cannot smuggle record content in silently;
 *   - the whole card is capped at {@link VOICE_PROFILE_SUMMARY_CHARS}
 *     (~120) so it stays a small, readable parameter block.
 *
 * Other choices that matter:
 *
 *  - the card is *derived data*, stored on disk under the data root
 *    (`adapter-voice/<personaId>.json`, 0600), never in the database and
 *    never in the repository;
 *  - an encrypted account is skipped: a plaintext summary of its records on
 *    disk would contradict what enabling encryption promises;
 *  - records are versioned (`recordsVersion`); when the version moves the
 *    card is regenerated and the old one keeps being used until the new one
 *    exists;
 *  - the record is read as a paged stream; whole bursts of the persona's
 *    own lines (plus the row that separates them from the previous burst)
 *    are sampled evenly down to {@link VOICE_PROFILE_MAX_LINES} lines, so
 *    the burst and length axes are measured on real runs, not on lines that
 *    were glued together by sampling;
 *  - any failure means "no summary" (or the previous one), never a failed
 *    import or a failed turn.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { copy, type Locale } from "@shared/copy";
import {
  LENGTH_HIST_MAX,
  MIN_FINGERPRINT_SAMPLES,
  PARTICLES,
  measureFingerprint,
  type EndingClass,
  type StyleFingerprint,
} from "@shared/style-fingerprint";
import { asMaterial } from "../_core/material";
import * as db from "../db";
import { resolveDataRoot } from "../bootstrap/bootstrap";
import { isEncryptionEnabled } from "../encryption/lock";
import { resolveAdapterAvailability } from "./inference";

/**
 * Bumped from 1 to 2 when the card stopped being model-written prose.
 *
 * A version-1 file may contain entities from the records; `readVoiceProfile`
 * refuses it, so an old leaky summary is never injected again and the next
 * turn regenerates the quantized card.
 */
export const VOICE_PROFILE_VERSION = 2;
/** How many record lines the sampled read keeps at most. */
export const VOICE_PROFILE_MAX_LINES = 20_000;
/** A record with fewer of the persona's own text lines is not summarised. */
export const VOICE_PROFILE_MIN_LINES = MIN_FINGERPRINT_SAMPLES;
/** The most the card may add to the system prompt, in code points. */
export const VOICE_PROFILE_SUMMARY_CHARS = 120;

export interface AdapterVoiceProfile {
  version: 2;
  personaId: number;
  /** The records version the card was generated from. */
  recordsVersion: string;
  locale: Locale;
  /** Quantized style axes only; see {@link isStyleOnlySummary}. */
  summary: string;
  /** How many of the persona's own text lines went into it. */
  sourceLines: number;
  generatedAt: string;
}

export interface ToneRecordRow {
  role: string;
  content: string;
  kind?: string | null;
}

/** How many lines the persona sent in a row (a burst). Shares, 0-1. */
export interface VoiceBurstStats {
  /** How many bursts were measured. */
  bursts: number;
  oneLine: number;
  twoLines: number;
  threePlus: number;
}

/** Everything the card is rendered from: the fingerprint plus burst data. */
export interface VoiceStyleStats {
  fingerprint: StyleFingerprint;
  burst: VoiceBurstStats;
  /** Share of the persona's lines that contain an explicit line break. */
  newlineRate: number;
  /** How many of the persona's own text lines were measured. */
  assistantLines: number;
}

/** The directory the cards live in, next to the adapter weights. */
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
 * Reads a stored card.
 *
 * A corrupt file, another persona's id, an old (leaky) version or an
 * unknown version is "no summary", not an error a turn has to handle.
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
  if (row.locale !== "zh" && row.locale !== "en" && row.locale !== "zh-Hant") return null;
  if (typeof row.summary !== "string" || !row.summary.trim()) return null;
  if (!isStyleOnlySummary(row.summary)) return null;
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

/** Writes a card, creating the directory. Replaces an older one. */
export function writeVoiceProfile(
  profile: AdapterVoiceProfile,
  dataRoot = resolveDataRoot(),
): string {
  const file = voiceProfilePath(profile.personaId, dataRoot);
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  writeFileSync(file, `${JSON.stringify(profile, null, 2)}\n`, { mode: 0o600 });
  return file;
}

/** A line the persona themselves sent as text. */
function isAssistantTextRow(row: ToneRecordRow): boolean {
  return row.role === "assistant"
    && (row.kind ?? "text") === "text"
    && typeof row.content === "string"
    && row.content.trim().length > 0;
}

/**
 * Counts how many lines the persona sent in a row.
 *
 * The input must be in record order and must include the other person's
 * rows (and any non-text row) as separators; that is how a burst ends.
 */
export function burstStatsOf(rows: ToneRecordRow[]): VoiceBurstStats {
  let bursts = 0;
  let oneLine = 0;
  let twoLines = 0;
  let threePlus = 0;
  let current = 0;
  const flush = (): void => {
    if (current === 0) return;
    bursts += 1;
    if (current === 1) oneLine += 1;
    else if (current === 2) twoLines += 1;
    else threePlus += 1;
    current = 0;
  };
  for (const row of rows) {
    if (isAssistantTextRow(row)) current += 1;
    else flush();
  }
  flush();
  const share = (count: number): number => (bursts === 0 ? 0 : count / bursts);
  return { bursts, oneLine: share(oneLine), twoLines: share(twoLines), threePlus: share(threePlus) };
}

/**
 * Measures the quantized style axes from record rows.
 *
 * Returns null when the record is too small to measure: a style card drawn
 * from a handful of lines would be noise, so an empty/small fingerprint
 * means "no hint" instead.
 */
export function measureVoiceStyle(rows: ToneRecordRow[]): VoiceStyleStats | null {
  const assistantLines = rows.filter(isAssistantTextRow).length;
  if (assistantLines < VOICE_PROFILE_MIN_LINES) return null;
  const fingerprint = measureFingerprint(rows, { role: "assistant" });
  if (!fingerprint) return null;
  const newlineLines = rows.filter(
    (row) => isAssistantTextRow(row) && row.content.includes("\n"),
  ).length;
  return {
    fingerprint,
    burst: burstStatsOf(rows),
    newlineRate: newlineLines / assistantLines,
    assistantLines,
  };
}

function sharePercent(value: number): string {
  return `${Math.round(value * 100)}%`;
}

function codePointLength(text: string): number {
  return Array.from(text).length;
}

const LENGTH_BUCKETS: Array<{ from: number; to: number; zh: string; en: string }> = [
  { from: 1, to: 2, zh: "1-2字", en: "1-2" },
  { from: 3, to: 6, zh: "3-6字", en: "3-6" },
  { from: 7, to: 10, zh: "7-10字", en: "7-10" },
  { from: 11, to: 15, zh: "11-15字", en: "11-15" },
  { from: 16, to: LENGTH_HIST_MAX, zh: "16+字", en: "16+" },
];

/**
 * The fixed axis tokens of the model-facing style card.
 *
 * Each token carries its English half in the same object, so the card is
 * bilingual by construction — it is prompt material for the strong model,
 * not interface copy (the copy table holds the heading and the notice).
 * Chinese is used for both Chinese locales: the quantized tokens are the
 * same in simplified and traditional writing, and keeping one fixed
 * vocabulary is what makes the entity ban a structural check.
 */
const AXIS_TOKENS = {
  length: { zh: "句长", en: "len " },
  burst: { zh: "连发", en: "burst " },
  burstOne: { zh: "1条", en: "1msg" },
  burstTwo: { zh: "2条", en: "2msgs" },
  burstMany: { zh: "3+条", en: "3+" },
  particles: { zh: "语气词", en: "parts " },
  endings: { zh: "句末标点", en: "ends " },
  period: { zh: "句号", en: "period " },
  question: { zh: "问号", en: "question " },
  exclaim: { zh: "感叹号", en: "exclaim " },
  ellipsis: { zh: "省略号", en: "ellipsis " },
  tilde: { zh: "波浪号", en: "tilde " },
  none: { zh: "无", en: "none " },
  newline: { zh: "含换行", en: "newline " },
  comma: { zh: "逗号", en: "comma " },
  perHundred: { zh: "/百字", en: "/100" },
  laugh: { zh: "笑声", en: "laugh " },
  emoji: { zh: "表情", en: "emoji " },
} as const;

type AxisToken = keyof typeof AXIS_TOKENS;

/** The token in the reader's language: Chinese for both Chinese locales. */
function axis(token: AxisToken, locale: Locale): string {
  return locale === "en" ? AXIS_TOKENS[token].en : AXIS_TOKENS[token].zh;
}

/** The label characters plus the particle characters the card may use. */
const STYLE_SUMMARY_CHARACTERS: ReadonlySet<string> = new Set<string>([
  ...Object.values(AXIS_TOKENS).flatMap((token) => [token.zh, token.en]).join(""),
  ...PARTICLES,
]);

/** Characters that only carry numbers and separators, never content. */
const STYLE_SUMMARY_SYMBOLS = /^[0-9%\-+.;； 　]$/u;

/**
 * True when the card is made only of quantized style labels, numbers, the
 * particle characters and separators.
 *
 * This is the structural guarantee behind "the summary carries no content":
 * a generated card cannot contain a name, a date, a food or an event,
 * because no character outside this vocabulary can pass. It is checked
 * again on read, so a hand-edited or stale file is refused too.
 */
export function isStyleOnlySummary(summary: string): boolean {
  const text = String(summary ?? "").trim();
  if (!text) return false;
  for (const char of Array.from(text)) {
    if (STYLE_SUMMARY_SYMBOLS.test(char)) continue;
    if (STYLE_SUMMARY_CHARACTERS.has(char)) continue;
    return false;
  }
  return true;
}

function lengthSegment(fingerprint: StyleFingerprint, locale: Locale): string {
  const total = fingerprint.samples;
  const measured = LENGTH_BUCKETS.map((bucket) => {
    let count = 0;
    for (let length = bucket.from; length <= Math.min(bucket.to, LENGTH_HIST_MAX); length += 1) {
      count += fingerprint.length.histogram[length] ?? 0;
    }
    return { ...bucket, rate: total === 0 ? 0 : count / total };
  });
  // At most three buckets, chosen by share, rendered in length order.
  const chosen = measured
    .filter((bucket) => bucket.rate > 0)
    .sort((a, b) => b.rate - a.rate || a.from - b.from)
    .slice(0, 3)
    .sort((a, b) => a.from - b.from);
  const body = chosen
    .map((bucket) => locale === "en"
      ? `${bucket.en} ${sharePercent(bucket.rate)}`
      : `${bucket.zh}${sharePercent(bucket.rate)}`)
    .join("/");
  return `${axis("length", locale)}${body}`;
}

function burstSegment(burst: VoiceBurstStats, locale: Locale): string {
  const one = `${axis("burstOne", locale)}${sharePercent(burst.oneLine)}`;
  const two = `${axis("burstTwo", locale)}${sharePercent(burst.twoLines)}`;
  const many = `${axis("burstMany", locale)}${sharePercent(burst.threePlus)}`;
  return `${axis("burst", locale)}${one}/${two}/${many}`;
}

function particleSegment(fingerprint: StyleFingerprint, locale: Locale): string | null {
  const particles = Object.entries(fingerprint.particles)
    .filter(([key, rate]) => key !== "none" && rate >= 0.02)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 2);
  if (particles.length === 0) return null;
  const body = particles.map(([key, rate]) => `${key}${sharePercent(rate)}`).join("/");
  return `${axis("particles", locale)}${body}`;
}

const MARK_LABELS: Array<{ cls: EndingClass; token: AxisToken }> = [
  { cls: "period", token: "period" },
  { cls: "question", token: "question" },
  { cls: "exclaim", token: "exclaim" },
  { cls: "ellipsis", token: "ellipsis" },
  { cls: "tilde", token: "tilde" },
];

function punctuationSegment(fingerprint: StyleFingerprint, locale: Locale): string {
  const measured = MARK_LABELS.map((mark) => ({ ...mark, rate: fingerprint.endings[mark.cls] }));
  const marked = measured.reduce((sum, mark) => sum + mark.rate, 0);
  const none = Math.max(0, 1 - marked);
  const shown = measured
    .filter((mark) => mark.rate >= 0.05)
    .sort((a, b) => b.rate - a.rate)
    .slice(0, 2)
    .sort((a, b) => MARK_LABELS.findIndex((m) => m.cls === a.cls) - MARK_LABELS.findIndex((m) => m.cls === b.cls));
  const body = shown.map((mark) => `${axis(mark.token, locale)}${sharePercent(mark.rate)}`).join("/");
  return `${axis("endings", locale)}${body ? `${body}/` : ""}${axis("none", locale)}${sharePercent(none)}`;
}

function commaSegment(fingerprint: StyleFingerprint, locale: Locale): string | null {
  const perHundred = fingerprint.punctuation.commaPerChar * 100;
  if (perHundred < 0.5) return null;
  const rounded = Math.round(perHundred * 10) / 10;
  return `${axis("comma", locale)}${rounded}${axis("perHundred", locale)}`;
}

function laughSegment(fingerprint: StyleFingerprint, locale: Locale): string | null {
  const parts: string[] = [];
  if (fingerprint.laugh.rate >= 0.02) {
    parts.push(`${axis("laugh", locale)}${sharePercent(fingerprint.laugh.rate)}`);
  }
  if (fingerprint.emoji.rate >= 0.02) {
    parts.push(`${axis("emoji", locale)}${sharePercent(fingerprint.emoji.rate)}`);
  }
  if (parts.length === 0) return null;
  return parts.join("/");
}

/**
 * Renders the quantized style card.
 *
 * Deterministic: the same fingerprint and burst stats always produce the
 * same string (no model call, no clock, no randomness). Segments are added
 * in priority order and drop out whole when the next one would pass
 * {@link VOICE_PROFILE_SUMMARY_CHARS}, so the constant axes (length, burst,
 * particles, punctuation, newline) fit first and the optional ones (comma,
 * laugh/emoji) only get the remaining room.
 */
export function buildVoiceStyleSummary(stats: VoiceStyleStats, locale: Locale): string | null {
  const separator = locale !== "en" ? "；" : "; ";
  const segments = [
    lengthSegment(stats.fingerprint, locale),
    burstSegment(stats.burst, locale),
    particleSegment(stats.fingerprint, locale),
    punctuationSegment(stats.fingerprint, locale),
    `${axis("newline", locale)}${sharePercent(stats.newlineRate)}`,
    commaSegment(stats.fingerprint, locale),
    laughSegment(stats.fingerprint, locale),
  ].filter((segment): segment is string => Boolean(segment));
  let summary = "";
  for (const segment of segments) {
    const next = summary ? `${summary}${separator}${segment}` : segment;
    if (codePointLength(next) > VOICE_PROFILE_SUMMARY_CHARS) continue;
    summary = next;
  }
  if (!summary) return null;
  return isStyleOnlySummary(summary) ? summary : null;
}

/**
 * The text lines the card is measured from.
 *
 * The read is a paged stream (`iterateRecords`). Whole runs of the
 * persona's own text lines are kept — plus the row that precedes each kept
 * run, so the burst boundary survives — and the runs are sampled evenly
 * across the whole record when there are more than the line budget.
 */
export async function loadToneRows(personaId: number, userId: number): Promise<ToneRecordRow[]> {
  const total = await db.countRecords(personaId, userId);
  const stride = Math.max(1, Math.ceil(total / VOICE_PROFILE_MAX_LINES));
  const kept: ToneRecordRow[] = [];
  let previous: ToneRecordRow | null = null;
  let burst: ToneRecordRow[] = [];
  let burstIndex = 0;
  const flush = (): void => {
    if (burst.length === 0) return;
    if (burstIndex % stride === 0) {
      if (previous) kept.push(previous);
      kept.push(...burst);
    }
    burstIndex += 1;
    burst = [];
  };
  for await (const row of db.iterateRecords(personaId, userId)) {
    const tone: ToneRecordRow = { role: row.role, content: row.content, kind: row.kind ?? null };
    if (isAssistantTextRow(tone)) {
      burst.push(tone);
    } else {
      flush();
      previous = tone;
    }
  }
  flush();
  return kept;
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

export interface VoiceProfileDeps {
  env?: NodeJS.ProcessEnv;
  dataRoot?: string;
  resolveAvailability?: typeof resolveAdapterAvailability;
  loadRows?: (personaId: number, userId: number) => Promise<ToneRecordRow[]>;
  loadVersion?: (personaId: number, userId: number) => Promise<string>;
  loadEncryption?: (userId: number) => Promise<boolean>;
  now?: () => Date;
  logger?: (line: string) => void;
}

/**
 * Reads the record and computes the quantized style card.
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
  // nothing. The switch belongs to the local-adapter voice mode; without a
  // trained adapter the mode is off and there is nothing to reference.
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
  const style = measureVoiceStyle(rows);
  if (!style) return null;
  const summary = buildVoiceStyleSummary(style, params.locale);
  if (!summary || !isStyleOnlySummary(summary)) return null;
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
    sourceLines: style.assistantLines,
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
 * The heading and notice that frame the card.
 *
 * The notice is the exact contract with the strong model: these are tone
 * parameters, not content, and none of the words are to be copied. The copy
 * lives here (not in the shared `copy` table) because it is only ever used
 * by this module.
 */
/** The system-prompt section: heading, tone-only notice, fenced card. */
export function buildAdapterVoiceProfileSection(summary: string, locale: Locale): string {
  return [
    copy(locale, "prompt.adapterVoiceProfileHeading"),
    copy(locale, "prompt.adapterVoiceProfileNotice"),
    asMaterial(summary, locale),
  ].join("\n");
}

/**
 * The section for one turn; schedules a refresh when the card is missing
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
