/**
 * How they used to answer a message that said several things.
 *
 * A reply that tries to cover every clause is the product being
 * thorough. In the record they often picked one and left the rest. That
 * habit is measured here, then offered as a subtraction the user has to
 * confirm.
 *
 * Two "which one" measurements live here, in the order they are claimed:
 * the addressed point (the question or 「你 ...」 ask, measured with the
 * message's other points as the control, B4.7 2026-11-30), then the older
 * positional habit (first/last). Each has a floor of evidence; below it
 * the pattern stays empty and the prompt keeps the generic "pick only one
 * of them" line rather than inventing a direction from noise.
 */
import { copy, type Locale } from "./copy";
import { isTextRecord } from "./records";
import { isQuestionTurn } from "./reply-delay";
import { toTurns } from "./scenes";
import type { Suppression } from "./suppressions";

export const MULTI_POINT_MIN_SAMPLES = 30;
export const MULTI_POINT_MIN_CHARS = 2;
export const MULTI_POINT_COVERED = 0.15;
export const MULTI_POINT_CANDIDATE_MAX = 0.5;
export const MULTI_POINT_PREFER_LAST = 0.65;
export const MULTI_POINT_PREFER_FIRST = 0.35;
export const MULTI_POINT_EVIDENCE = 3;
/**
 * How many samples must actually show a pick before "which one" is claimed.
 *
 * `preferLast` divides by the samples where exactly one point was covered.
 * A corpus with almost no informative samples can still land on 0.0 or 1.0
 * by chance (the azhe corpus measured 0.0 on a handful), and the prompt
 * then told the persona "usually pick the first thing" from noise. Below
 * this floor the miner leaves the pattern empty, which renders the generic
 * "pick only one of them" line and records that no preference was measured.
 */
export const MULTI_POINT_MIN_DECISIVE = 8;
/**
 * How much evidence is needed before "answer the part addressed to them" is
 * claimed (B4.7, 2026-11-30).
 *
 * The positional habit was measured empty, but the record does keep turning to
 * the point that is addressed to them — the question, or the "you ..." ask —
 * more often than to the other points in the same message. On the luchen
 * corpus (213 multi-point messages, the product's own bigram coverage): 73
 * messages have exactly one such point; of those the addressed point's
 * coverage is higher than the others' 21 times, lower 14 times, equal 38; the
 * mean coverage lift is +0.022. The addressed points are also *longer* than
 * the others (12.9 vs 8.6 characters on average), and a longer point scores a
 * lower bigram coverage for the same reply, so the length bias runs against
 * this measurement rather than creating it.
 *
 * Those numbers are thin — the sign of the win/loss split is not significant
 * on its own — so this is a candidate whose effect still needs the blind arm.
 * The floor keeps it from being claimed from a handful of comparisons: a
 * persona with fewer than 20 addressed samples, fewer than 20 informative
 * comparisons, a win share below 55%, or a non-positive lift falls back to
 * the generic "pick only one of them" line (the azhe and guyan corpora, with
 * 13 and 8 addressed samples and 3 and 1 informative comparisons, both fail
 * the floor — they keep the generic line).
 */
export const MULTI_POINT_ADDRESS_MIN_SAMPLES = 20;
export const MULTI_POINT_ADDRESS_MIN_INFORMATIVE = 20;
export const MULTI_POINT_ADDRESS_WIN_SHARE = 0.55;

/** 。！？!?；; and newlines. Commas stay inside a point. */
const POINT_SPLIT = /[。！？!?；;\n]+/u;

/**
 * An explicit list inside one message.
 *
 * The corpus writes "several things at once" as `1)…2)…3)` about as often
 * as with sentence punctuation (20.3% of the luchen user lines, and only a
 * third of those carry the sentence marks the old split saw), so the
 * sentence split read "三件事：1)客户又改物料 2)我在现场等反馈 3)今晚估计晚一点"
 * as a single point and the miner never measured the largest multi-point
 * set in the corpus (B4.7).
 *
 * A mark only counts when it starts the message or follows a separator, and
 * numbered points are taken only as an ascending run from 1 — `(3)` inside
 * prose or `3.5` is not a list.
 */
const NUMBERED_MARK = /([(（]?)([1-9一二三四五六七八九])\s*[)）.．、]\s*/gu;
const COUNT_PREFIX = /^[^。！？!?；;\n]{0,8}?[两三四五六七八九十几]件事[：:]\s*/u;
const LIST_BOUNDARY = /[\s：:；;，,、(（]/u;
const CHINESE_DIGITS: Record<string, number> = {
  一: 1,
  二: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
};

function markNumber(text: string): number {
  const raw = (/[1-9一二三四五六七八九]/u.exec(text) ?? [])[0] ?? "";
  return CHINESE_DIGITS[raw] ?? Number(raw);
}

function cleanPoints(parts: string[]): string[] {
  return parts
    .map((part) => part.trim().replace(/^[；;，,、\s]+|[；;，,、\s]+$/gu, ""))
    .filter((part) => compactChars(part).length >= MULTI_POINT_MIN_CHARS);
}

/** An ascending numbered list: 1)…2)…3), (1)…(2), 一、…二、 */
function splitNumberedPoints(text: string): string[] {
  const marks: Array<{ start: number; end: number; number: number }> = [];
  NUMBERED_MARK.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = NUMBERED_MARK.exec(text)) !== null) {
    const start = match.index;
    // A bare "2)" can sit inside prose; "（2）" is unambiguous even glued to
    // the previous point ("…看展（2）再吃烤肉").
    const parenthesized = /^[（(]/u.test(match[1] ?? "");
    if (start > 0 && !parenthesized && !LIST_BOUNDARY.test(text[start - 1] ?? "")) continue;
    marks.push({ start, end: start + match[0].length, number: markNumber(match[2] ?? "") });
  }
  if (marks.length < 2 || marks[0]!.number !== 1) return [];
  const points: string[] = [];
  let expected = 1;
  for (let i = 0; i < marks.length; i++) {
    const current = marks[i]!;
    if (current.number !== expected) break;
    expected += 1;
    const from = current.end;
    const to = i + 1 < marks.length ? marks[i + 1]!.start : text.length;
    points.push(text.slice(from, to));
  }
  return points.length >= 2 ? cleanPoints(points) : [];
}

/** A counted list: 三件事：…；…；… */
function splitCountedPoints(text: string): string[] {
  if (!COUNT_PREFIX.test(text)) return [];
  const body = text.replace(COUNT_PREFIX, "");
  const parts = body.split(/[；;]/u).map((part) => part.trim());
  return parts.length >= 2 ? cleanPoints(parts) : [];
}

export interface MultiPointLine {
  role: string;
  content?: string | null;
  timestamp?: Date | string | null;
  kind?: string | null;
  id?: number;
}

export interface MultiPointExample {
  user: string;
  reply: string;
  at?: string;
}

export interface MultiPointPicks {
  first: number;
  last: number;
  middle: number;
}

/** How the reply treated the one point addressed to them, if there was one. */
export interface MultiPointAddress {
  /** Samples where exactly one point is addressed to them (question or 你). */
  samples: number;
  /** Of those, how many have the addressed point's coverage != the others' mean. */
  informative: number;
  wins: number;
  losses: number;
  ties: number;
  /** Mean coverage(addressed) - mean coverage(other points), over `samples`. */
  lift: number;
}

export interface MultiPointProfile {
  samples: number;
  coverageMedian: number;
  preferLast: number;
  /**
   * Samples where exactly one point was covered. This is `preferLast`'s
   * denominator; kept so "no preference was measured" can be told apart
   * from "no data at all" (B4.7).
   */
  decisive: number;
  /**
   * The single-pick samples by position.
   *
   * `preferLast` divides by every single pick, including the middle ones,
   * so with three points a persona that picks uniformly lands on 1/3 —
   * inside the "prefers the first thing" band. The measured preference is
   * taken from first-vs-last picks only, with the middle picks reported
   * rather than counted as either side (B4.7).
   */
  picks: MultiPointPicks;
  /**
   * The addressed-point measurement (B4.7).
   *
   * A message that says several things often asks them one thing directly
   * ("你晚上几点回"); this records whether the reply's coverage keeps landing
   * on that point. Old stored profiles normalize to all zeros, which means
   * "not measured" and renders the generic line.
   */
  address: MultiPointAddress;
  examples: MultiPointExample[];
}

export interface MultiPointSample {
  points: string[];
  /** Continuous bigram coverage for each point; `covered` is its >= threshold form. */
  coverages: number[];
  covered: boolean[];
  coverage: number;
  user: string;
  reply: string;
  at?: string;
}

function compactChars(text: string): string[] {
  return Array.from(String(text ?? "").replace(/\s+/g, ""));
}

/** Character bigrams. A point shorter than two characters covers nothing. */
function tokens(text: string): Set<string> {
  const chars = compactChars(text);
  const out = new Set<string>();
  for (let i = 0; i < chars.length - 1; i++) out.add(chars[i]! + chars[i + 1]!);
  return out;
}

export function splitPoints(text: string): string[] {
  const source = String(text ?? "");
  const numbered = splitNumberedPoints(source);
  if (numbered.length >= 2) return numbered;
  const counted = splitCountedPoints(source);
  if (counted.length >= 2) return counted;
  return source
    .replace(COUNT_PREFIX, "")
    .split(POINT_SPLIT)
    .map((part) => part.trim())
    .filter((part) => compactChars(part).length >= MULTI_POINT_MIN_CHARS);
}

export function pointCoverage(point: string, reply: string): number {
  const source = tokens(point);
  if (source.size === 0) return 0;
  const target = tokens(reply);
  let hit = 0;
  for (const token of source) if (target.has(token)) hit += 1;
  return hit / source.size;
}

/**
 * A point that is addressed to them, rather than one they are just told.
 *
 * A question asks them to answer; a 「你」/「您」 line calls on them. Both are
 * the part of a multi-point message that the reply can pick up, and the corpus
 * measurement above found the reply's coverage does lean that way. A plain
 * statement ("晚上要陪客户吃饭") is not addressed to them even when it is
 * about something they will care about.
 */
export function isAddressedPoint(point: string): boolean {
  return isQuestionTurn(point) || /[你您]/u.test(String(point ?? ""));
}

/** Whether the measured lift is strong enough to name the addressed rule. */
export function addressedSupported(address: MultiPointAddress): boolean {
  if (address.samples < MULTI_POINT_ADDRESS_MIN_SAMPLES) return false;
  const informative = address.wins + address.losses;
  if (informative < MULTI_POINT_ADDRESS_MIN_INFORMATIVE) return false;
  if (!(address.lift > 0)) return false;
  return address.wins / informative >= MULTI_POINT_ADDRESS_WIN_SHARE;
}

/**
 * The sentence the addressed rule adds to the subtraction line.
 *
 * It lives next to the measurement rather than in the copy table because it
 * is the *output of a measurement*, not a fixed caption: a persona whose
 * data does not clear the floor never renders it. The pair is still
 * bilingual by construction, so it stays out of the copy audit's way.
 *
 * It has to say both halves of the habit. The first version only said which
 * one to pick ("先接在问你、要你回应的那一件"); the round-7 blind stage
 * measured that the model read it as "answer that one and maybe the rest":
 * ON replies grew (16.0 vs 14.5 chars), covered more points, and the paired
 * addressed lift moved away from the corpus (+0.0445 OFF vs -0.055 ON against
 * +0.0259 corpus). The record's terse single answer needs the subtraction
 * stated too — the other things stay unanswered this turn, nothing is added
 * on top.
 */
const ADDRESSED_PATTERN: { zh: string; en: string } = {
  zh: "这一轮只回应在问你、要你回应的那一件，其他几件先不接，也不要顺带补上",
  en: "This turn answer only the part that asks you or calls on you; leave the other things unanswered, and do not add them on.",
};

function quantile(sorted: number[], q: number): number {
  if (sorted.length === 0) return 0;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return sorted[lo]!;
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (pos - lo);
}

function turnText(rows: MultiPointLine[]): string {
  return rows
    .filter((row) => isTextRecord(row))
    .map((row) => String(row.content ?? "").trim())
    .filter(Boolean)
    .join("");
}

function spokenAt(rows: MultiPointLine[]): string | undefined {
  for (const row of rows) {
    if (!row.timestamp) continue;
    const value = row.timestamp instanceof Date ? row.timestamp.toISOString() : String(row.timestamp);
    if (value) return value;
  }
  return undefined;
}

export function collectMultiPointSamples(turns: MultiPointLine[][]): MultiPointSample[] {
  const samples: MultiPointSample[] = [];
  for (let i = 0; i < turns.length - 1; i++) {
    const userTurn = turns[i]!;
    const replyTurn = turns[i + 1]!;
    if (userTurn[0]?.role !== "user" || replyTurn[0]?.role !== "assistant") continue;
    const user = turnText(userTurn);
    const reply = turnText(replyTurn);
    const points = splitPoints(user);
    if (points.length < 2 || !reply) continue;
    const coverages = points.map((point) => pointCoverage(point, reply));
    const covered = coverages.map((coverage) => coverage >= MULTI_POINT_COVERED);
    const hits = covered.filter(Boolean).length;
    samples.push({
      points,
      coverages,
      covered,
      coverage: hits / points.length,
      user,
      reply,
      at: spokenAt(userTurn),
    });
  }
  return samples;
}

export function measureMultiPoint(turns: MultiPointLine[][]): MultiPointProfile | null {
  const samples = collectMultiPointSamples(turns);
  if (samples.length < MULTI_POINT_MIN_SAMPLES) return null;
  const rates = samples.map((row) => row.coverage).sort((a, b) => a - b);
  const single = samples.filter((row) => row.covered.filter(Boolean).length === 1);
  const picks: MultiPointPicks = { first: 0, last: 0, middle: 0 };
  for (const row of single) {
    const index = row.covered.indexOf(true);
    if (index === 0) picks.first += 1;
    else if (index === row.covered.length - 1) picks.last += 1;
    else picks.middle += 1;
  }
  const lastOnly = samples.filter(
    (row) => row.covered.filter(Boolean).length === 1 && row.covered[row.covered.length - 1],
  );
  /**
   * The addressed-point comparison (B4.7).
   *
   * Only messages with exactly one addressed point are comparable: with none,
   * there is nothing to answer; with two, "which one" is ambiguous. For each
   * comparable message the addressed point's coverage is compared with the
   * mean coverage of the others, so the reply's whole attention is the ruler.
   */
  const address: MultiPointAddress = {
    samples: 0,
    informative: 0,
    wins: 0,
    losses: 0,
    ties: 0,
    lift: 0,
  };
  const addressedWins: MultiPointSample[] = [];
  for (const row of samples) {
    const addressed = row.points.map(isAddressedPoint);
    if (addressed.filter(Boolean).length !== 1) continue;
    address.samples += 1;
    const index = addressed.indexOf(true);
    const target = row.coverages[index] ?? 0;
    const others = row.coverages.filter((_, i) => i !== index);
    const otherMean = others.length > 0 ? others.reduce((sum, value) => sum + value, 0) / others.length : 0;
    const diff = target - otherMean;
    address.lift += diff;
    if (diff > 1e-9) {
      address.wins += 1;
      addressedWins.push(row);
    } else if (diff < -1e-9) {
      address.losses += 1;
    } else {
      address.ties += 1;
    }
  }
  address.informative = address.wins + address.losses;
  if (address.samples > 0) address.lift /= address.samples;
  const evidenceRows =
    addressedSupported(address) && addressedWins.length > 0
      ? addressedWins
      : lastOnly.length > 0
        ? lastOnly
        : samples;
  const examples = evidenceRows.slice(0, MULTI_POINT_EVIDENCE).map((row) => ({
    user: row.user,
    reply: row.reply,
    ...(row.at ? { at: row.at } : {}),
  }));
  return {
    samples: samples.length,
    coverageMedian: quantile(rates, 0.5),
    preferLast: single.length > 0 ? picks.last / single.length : 0,
    decisive: single.length,
    picks,
    address,
    examples,
  };
}

/**
 * Which point the record says they answer, when the record says anything.
 *
 * "none" is an answer, not a failure: it means the measured distribution
 * does not support a positional habit (or too few samples showed a pick),
 * so the prompt keeps the generic "pick only one" line instead of
 * inventing "usually the first/last one" from noise.
 */
export type MultiPointPreference = "addressed" | "last" | "first" | "none";

export function multiPointPreference(profile: MultiPointProfile): MultiPointPreference {
  /*
   * The addressed rule is tried first: it was measured with position controlled
   * (the addressed points sit at the end of the message far more often than not,
   * yet the coverage lift of a persona with a positional habit is a separate,
   * stronger signal). The positional preference is still the honest fallback
   * for a persona whose data supports that and not this.
   */
  if (addressedSupported(profile.address)) return "addressed";
  const positional = profile.picks.first + profile.picks.last;
  if (positional < MULTI_POINT_MIN_DECISIVE) return "none";
  const lastShare = profile.picks.last / positional;
  if (lastShare >= MULTI_POINT_PREFER_LAST) return "last";
  if (lastShare <= MULTI_POINT_PREFER_FIRST) return "first";
  return "none";
}

export function measureMultiPointFromRows(rows: MultiPointLine[]): MultiPointProfile | null {
  return measureMultiPoint(toTurns(rows));
}

export function normalizeMultiPoint(value: unknown): MultiPointProfile | undefined {
  if (!value || typeof value !== "object") return undefined;
  const source = value as Record<string, unknown>;
  const samples = Math.round(Number(source.samples) || 0);
  const coverageMedian = Number(source.coverageMedian);
  const preferLast = Number(source.preferLast);
  const decisiveRaw = Number(source.decisive);
  const decisive = Number.isFinite(decisiveRaw) ? Math.max(0, Math.round(decisiveRaw)) : 0;
  const picksSource =
    source.picks && typeof source.picks === "object" ? (source.picks as Record<string, unknown>) : {};
  const count = (key: "first" | "last" | "middle"): number => {
    const raw = Number(picksSource[key]);
    return Number.isFinite(raw) ? Math.max(0, Math.round(raw)) : 0;
  };
  const picks: MultiPointPicks = { first: count("first"), last: count("last"), middle: count("middle") };
  if (samples < 1 || !Number.isFinite(coverageMedian) || !Number.isFinite(preferLast)) {
    return undefined;
  }
  const addressSource =
    source.address && typeof source.address === "object"
      ? (source.address as Record<string, unknown>)
      : {};
  const addressCount = (key: "samples" | "wins" | "losses" | "ties"): number => {
    const raw = Number(addressSource[key]);
    return Number.isFinite(raw) ? Math.max(0, Math.round(raw)) : 0;
  };
  const liftRaw = Number(addressSource.lift);
  const addressWins = addressCount("wins");
  const addressLosses = addressCount("losses");
  const address: MultiPointAddress = {
    samples: addressCount("samples"),
    informative: addressWins + addressLosses,
    wins: addressWins,
    losses: addressLosses,
    ties: addressCount("ties"),
    lift: Number.isFinite(liftRaw) ? liftRaw : 0,
  };
  const examples: MultiPointExample[] = [];
  if (Array.isArray(source.examples)) {
    for (const item of source.examples) {
      if (!item || typeof item !== "object") continue;
      const row = item as Record<string, unknown>;
      const user = String(row.user ?? "").trim();
      const reply = String(row.reply ?? "").trim();
      if (!user || !reply) continue;
      const at = String(row.at ?? "").trim();
      examples.push(at ? { user, reply, at } : { user, reply });
      if (examples.length >= MULTI_POINT_EVIDENCE) break;
    }
  }
  return { samples, coverageMedian, preferLast, decisive, picks, address, examples };
}

/**
 * A stable id per measured answer.
 *
 * The pattern is localized prose, so deriving the id from it made the
 * "last" and "first" candidates share one id (every Chinese character was
 * stripped), while the rejection key is the pattern. Ids now name the
 * measured preference itself.
 */
function idFor(preference: MultiPointPreference): string {
  return `suppression-multi_point-${preference}`;
}

export function mineMultiPoint(params: {
  messages: MultiPointLine[];
  locale?: Locale;
}): Suppression[] {
  const locale = params.locale ?? "zh";
  const profile = measureMultiPointFromRows(params.messages);
  if (!profile || profile.coverageMedian > MULTI_POINT_CANDIDATE_MAX) return [];
  const preference = multiPointPreference(profile);
  const pattern =
    preference === "addressed"
      ? locale === "en"
        ? ADDRESSED_PATTERN.en
        : ADDRESSED_PATTERN.zh
      : preference === "last"
        ? copy(locale, "labels.multiPoint.preferLast")
        : preference === "first"
          ? copy(locale, "labels.multiPoint.preferFirst")
          : "";
  return [
    {
      id: idFor(preference),
      pattern,
      kind: "multi_point",
      confidence: 0.7,
      source: "auto",
      verified: false,
      evidence: profile.examples.map((row) => ({
        snippet: copy(locale, "labels.multiPoint.pair", { user: row.user, reply: row.reply }),
        ...(row.at ? { at: row.at } : {}),
      })),
    },
  ];
}
