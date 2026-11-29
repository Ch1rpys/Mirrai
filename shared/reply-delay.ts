/**
 * How long they take to answer, by the hour and the situation.
 *
 * A single log-normal is the old ruler. This one keeps a bucket per
 * band, and finer buckets when the records actually have them. A bucket
 * with too few gaps is not used.
 */
import { BEHAVIOR_MAX_GAP_SEC } from "./behavior-profile";
import { fitLognormalToGaps } from "./lognormal-fit";
import { toSimplified } from "./han-normalize";
import { isUserAsking } from "./speech-acts";
import { splitScenes, toTurns } from "./scenes";
import { zonedHour } from "./timezone";

export interface DelayBucket {
  n: number;
  /** Mean of ln(seconds) of the fitted log-normal. exp(mu) is its median. */
  mu: number;
  sigma: number;
  /**
   * The median and ninetieth percentile measured directly, in seconds.
   *
   * The gauge used to show the fitted log-normal's own quantiles, and
   * on the acceptance corpus the fit's median was half again the
   * measured one (92.7 s against 60 s, one band 124 s against 60 s):
   * the reply gaps of these records are quantised to whole minutes and
   * have a long tail, which no log-normal represents. What the gauge
   * says ("half reply within X, nine in ten within Y") is a statement
   * about the records, so those two numbers are the measured ones.
   * Missing on profiles stored before this was measured; the fitted
   * quantiles stand in then.
   */
  medianSec?: number;
  p90Sec?: number;
  /**
   * The measured inverse CDF of the gaps, in seconds.
   *
   * The log-normal is the shape this profile used to sample from, and
   * on the acceptance records it could not reach the records: the reply
   * gaps are quantised to whole minutes and pile up on a handful of
   * values (a large share of them exactly 60 s, another pile at 120 s,
   * and a tail hours long). A continuous log-normal has no way to put
   * twenty percent of its mass on one second value, so its fitted CDF
   * stays a fixed distance from the measured one — the KS floor seen on
   * the records was 0.19 for one persona, and the model could not tell
   * a measured 43 s median apart from a fitted 57 s one.
   *
   * This table is the measured CDF itself, read backwards: point i is
   * the gap at probability (i + 0.5) / K for K = DELAY_QUANTILE_POINTS.
   * Sampling then draws one table point with weight 1/K, which puts a
   * run of equal gaps on as many table points as it occupies order
   * statistics — the atom keeps its measured share, without a shape
   * being fitted to it. Missing on profiles measured before this was
   * stored; those buckets still sample from the log-normal.
   */
  quantileSec?: number[];
}

export interface DelayBuckets {
  buckets: Record<string, DelayBucket>;
  samples: number;
  /** Second-resolution timestamps, unless more than half sit on :00. */
  resolution: "second" | "minute";
}

/**
 * Whether the other person's line is asking something.
 *
 * The delay buckets have an `asking` dimension, and it was fed by
 * `isUserAsking`, which only recognises `?`/`？` and a question word at
 * the *start* of the line. Chinese questions mostly do not work that
 * way: 吃了吗 / 你在干嘛呢 / 是不是很难 all end in a particle or wrap a
 * verb in A-not-A, so on the real records 44 lines that end in 吗 were
 * classified as not asking and the asking buckets were starved
 * (11 samples against 44 questions).
 *
 * The rules are deliberately conservative about statements: a trailing
 * 呢 only counts when the line is not a short affirmation (在呢/好呢),
 * a trailing 吧 is a suggestion rather than a question, and a line that
 * merely mentions a question word does not count (我知道为什么). The
 * point is to recover the questions these records actually ask, not to
 * turn every line into one.
 */
// i18n:allow-input — the particles and question words are their words.
const A_NOT_A = /(?:([\u4e00-\u9fff])不\1|([\u4e00-\u9fff])没\2)/;
// i18n:allow-input — a question word that ends the line is a question.
const WH_ENDING = /(?:啥|(?<!为)什么|(?<!没)多少|几点|(?<!没)多久|(?<!没)多远|哪儿|哪里|怎么样|怎么|咋|干嘛|谁)$/;
// i18n:allow-input — a question word that starts the line is a question.
const WH_STARTING = /^(?:几点|多久|多远|多少|哪|哪儿|谁|什么|啥|怎么|为什么|咋|干嘛|吃啥)/;
// i18n:allow-input — short affirmations ending in 呢 are not questions.
const AFFIRMATION_NE = /(?:在|好|行|是|对|嗯|可以|没事|知道|睡|忙)呢$/;
// i18n:allow-input — a line that already carries a question word.
const INTERROGATIVE_CUE = /(?:什么|啥|哪|几点|几时|多少|怎么|咋|干嘛|谁|是不是|有没有|([\u4e00-\u9fff])不\1|([\u4e00-\u9fff])没\2)/;
export function isQuestionTurn(text: string | null | undefined): boolean {
  const trimmed = toSimplified(String(text ?? "").trim());
  if (!trimmed) return false;
  if (/[?？]/.test(trimmed)) return true;
  if (A_NOT_A.test(trimmed)) return true;
  const stripped = trimmed.replace(/[。.!！…~～\s]+$/g, "");
  if (WH_ENDING.test(stripped) || WH_STARTING.test(stripped)) return true;
  const bare = trimmed.replace(/[。.!！…~～\s]+$/g, "");
  if (/吗$/.test(bare)) return true;
  /**
   * A trailing 呢 is a question when the line is short ("包子呢",
   * "你呢") or already carries a question cue ("吃什么呢"). A long
   * statement that happens to end in 呢 ("我还以为你把我忘了呢") is not
   * one.
   */
  if (
    /呢$/.test(bare)
    && !AFFIRMATION_NE.test(bare)
    && (Array.from(bare).length <= 8 || INTERROGATIVE_CUE.test(bare))
  ) {
    return true;
  }
  return isUserAsking(trimmed);
}

export const DELAY_BUCKET_MIN = 8;
export const DELAY_SAMPLE_MIN = 30;
export const DELAY_BANDS = ["night", "morning", "afternoon", "evening"] as const;
export type DelayBand = (typeof DELAY_BANDS)[number];

/**
 * How many points of the measured inverse CDF a bucket keeps.
 *
 * 64 equal-probability slices are enough for the atoms of these
 * records: a gap value that takes a share p of the gaps occupies about
 * p * 64 table points, so its sampled share is off by at most half a
 * slice (1/128, under one percent) plus the sampling noise of the
 * records themselves. Raising it sharpens the reproduction and grows
 * every stored bucket; 64 already puts the in-sample reproduction below
 * the two percent the acceptance test asks for.
 */
export const DELAY_QUANTILE_POINTS = 64;

/** Below this a stored table is a rumour, not a distribution. */
const DELAY_QUANTILE_MIN = 8;

/**
 * Above this the array is not one this module wrote: a stored profile
 * that someone edited or a field from another schema. It is ignored and
 * the bucket keeps its log-normal.
 */
const DELAY_QUANTILE_MAX = 1024;

const LAYERS = [
  "band|state|asking|media",
  "band|state|asking",
  "band|asking",
  "band",
  "all",
] as const;

const STATES = ["warm", "playful", "nostalgic", "melancholy", "happy", "distant"] as const;

export interface DelayRow {
  role: string;
  content: string;
  timestamp?: Date | string | null;
  kind?: string | null;
  emotion?: string | null;
}

export function bandOf(date: Date, timeZone: string): DelayBand {
  const hour = zonedHour(date, timeZone);
  if (hour < 6) return "night";
  if (hour < 12) return "morning";
  if (hour < 18) return "afternoon";
  return "evening";
}

function at(value: Date | string | null | undefined): Date | null {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function isState(value: string | null | undefined): value is (typeof STATES)[number] {
  return typeof value === "string" && (STATES as readonly string[]).includes(value);
}

/**
 * The measured inverse CDF, one point per equal-probability slice.
 *
 * `sorted` must already be ascending. The convention is deliberately
 * interpolation-free: table point i is the order statistic at the
 * middle of slice i, `floor((i + 0.5) * n / K)`. Sampling the table
 * with weight 1/K then gives a gap value the number of points it
 * occupies in the record — an atom of k equal gaps gets about k / n of
 * the draws, not a smoothed approximation of it. Interpolating between
 * table points (as `sortedQuantile` does for the median and p90 of the
 * fit) would smear exactly the minute atoms this table exists to keep.
 *
 * Buckets the picker will never use (fewer than DELAY_BUCKET_MIN gaps)
 * keep no table: the profile is stored in the persona row, and 64
 * points on a bucket that is skipped anyway is dead weight.
 */
function measuredQuantiles(sorted: number[]): number[] | undefined {
  if (sorted.length < DELAY_BUCKET_MIN) return undefined;
  const table: number[] = [];
  for (let i = 0; i < DELAY_QUANTILE_POINTS; i++) {
    const index = Math.min(
      sorted.length - 1,
      Math.floor(((i + 0.5) * sorted.length) / DELAY_QUANTILE_POINTS),
    );
    table.push(Number(sorted[index]!.toFixed(3)));
  }
  return table;
}

/**
 * The stored table, if it is one the sampler can use.
 *
 * A malformed table is ignored rather than partly repaired: drawing
 * from half a distribution would invent a shape the records do not
 * have, and the log-normal is the safer stand-in.
 */
function usableQuantiles(value: unknown): number[] | null {
  if (!Array.isArray(value)) return null;
  if (value.length < DELAY_QUANTILE_MIN || value.length > DELAY_QUANTILE_MAX) return null;
  const table: number[] = [];
  for (const point of value) {
    if (typeof point !== "number" || !Number.isFinite(point) || point <= 0) return null;
    table.push(point);
  }
  return table;
}

function fit(gaps: number[]): DelayBucket {
  const sorted = [...gaps].sort((a, b) => a - b);
  const fit = fitLognormalToGaps(sorted);
  const quantileSec = measuredQuantiles(sorted);
  return {
    n: gaps.length,
    mu: fit.mu,
    sigma: fit.sigma,
    medianSec: fit.medianSec,
    p90Sec: fit.p90Sec,
    ...(quantileSec ? { quantileSec } : {}),
  };
}

function keysFor(sample: {
  band: DelayBand;
  state?: string;
  asking: boolean;
  media: boolean;
}): string[] {
  const asking = sample.asking ? "true" : "false";
  const media = sample.media ? "true" : "false";
  const keys: string[] = [];
  if (sample.state) {
    keys.push(`${sample.band}|${sample.state}|${asking}|${media}`);
    keys.push(`${sample.band}|${sample.state}|${asking}`);
  }
  keys.push(`${sample.band}|${asking}`);
  keys.push(sample.band);
  keys.push("all");
  return keys;
}

function resolutionOf(rows: DelayRow[]): "second" | "minute" {
  const stamps = rows.map((row) => at(row.timestamp)).filter((date): date is Date => date !== null);
  if (stamps.length === 0) return "second";
  const onTheMinute = stamps.filter((date) => date.getSeconds() === 0 && date.getMilliseconds() === 0).length;
  return onTheMinute * 2 > stamps.length ? "minute" : "second";
}

/**
 * One gap: the last line of a user turn, then the first line of the
 * next turn of theirs, inside the same scene, and not longer than the
 * behaviour profile's maximum gap.
 */
export function measureReplyDelay(rows: DelayRow[], personaTimeZone: string): DelayBuckets | null {
  const groups = new Map<string, number[]>();
  let samples = 0;
  for (const scene of splitScenes(rows)) {
    const turns = toTurns(scene);
    for (let i = 0; i < turns.length - 1; i++) {
      const user = turns[i];
      const theirs = turns[i + 1];
      if (user[0]?.role !== "user" || theirs[0]?.role !== "assistant") continue;
      const asked = user[user.length - 1];
      const answered = theirs[0];
      const from = at(asked?.timestamp);
      const to = at(answered?.timestamp);
      if (!asked || !answered || !from || !to) continue;
      const gapSec = (to.getTime() - from.getTime()) / 1000;
      if (!(gapSec > 0) || gapSec > BEHAVIOR_MAX_GAP_SEC) continue;
      const state = isState(answered.emotion) ? answered.emotion : undefined;
      const sample = {
        band: bandOf(from, personaTimeZone),
        state,
        asking: isQuestionTurn(asked.content),
        media: Boolean(asked.kind && asked.kind !== "text"),
      };
      samples += 1;
      for (const key of keysFor(sample)) {
        const list = groups.get(key) ?? [];
        list.push(gapSec);
        groups.set(key, list);
      }
    }
  }
  if (samples < DELAY_SAMPLE_MIN) return null;
  const buckets: Record<string, DelayBucket> = {};
  for (const [key, gaps] of groups) buckets[key] = fit(gaps);
  return { buckets, samples, resolution: resolutionOf(rows) };
}

export function pickDelayBucket(
  profile: DelayBuckets,
  condition: { band: string; state?: string; asking: boolean; media: boolean },
): { bucket: DelayBucket; via: string } {
  const asking = condition.asking ? "true" : "false";
  const media = condition.media ? "true" : "false";
  const candidates: Array<{ key: string; via: string }> = [];
  if (condition.state) {
    candidates.push(
      { key: `${condition.band}|${condition.state}|${asking}|${media}`, via: LAYERS[0] },
      { key: `${condition.band}|${condition.state}|${asking}`, via: LAYERS[1] },
    );
  }
  candidates.push(
    { key: `${condition.band}|${asking}`, via: LAYERS[2] },
    { key: condition.band, via: LAYERS[3] },
    { key: "all", via: LAYERS[4] },
  );
  for (const candidate of candidates) {
    const bucket = profile.buckets[candidate.key];
    if (bucket && bucket.n >= DELAY_BUCKET_MIN) return { bucket, via: candidate.via };
  }
  const fallback = profile.buckets.all ?? { n: profile.samples, mu: Math.log(30), sigma: 0.6 };
  return { bucket: fallback, via: "all" };
}

/**
 * The two numbers the waiting gauge shows (C3.1).
 *
 * The bucket is a log-normal, so the median is exp(mu) and the ninetieth
 * percentile is exp(mu + 1.2816 sigma). Both are seconds.
 */
export function delayQuantiles(bucket: DelayBucket): {
  medianSec: number;
  p90Sec: number;
} {
  return {
    medianSec: bucket.medianSec ?? Math.exp(bucket.mu),
    p90Sec: bucket.p90Sec ?? Math.exp(bucket.mu + 1.2816 * bucket.sigma),
  };
}

function standardNormal(rng: () => number): number {
  const u1 = Math.min(1 - Number.EPSILON, Math.max(Number.EPSILON, rng()));
  const u2 = rng();
  return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
}

/**
 * Milliseconds. Clamped to 1 second … 6 hours.
 *
 * The measured inverse CDF wins whenever the bucket has a usable one:
 * drawing a table point is what lets a reply land on the whole minutes
 * the records actually land on — the log-normal smooths those away and
 * its CDF was measured 0.19 away from one persona's record. Buckets
 * measured before the table was stored keep the old path, so an old
 * profile samples exactly as it did.
 */
export function sampleDelayMs(bucket: DelayBucket, rng: () => number): number {
  const table = usableQuantiles(bucket.quantileSec);
  const seconds = table
    ? table[Math.min(table.length - 1, Math.floor(rng() * table.length))]!
    : Math.exp(bucket.mu + bucket.sigma * standardNormal(rng));
  const clamped = Math.max(1, Math.min(BEHAVIOR_MAX_GAP_SEC, seconds));
  return Math.round(clamped * 1000);
}

export function normalizeReplyDelay(value: unknown): DelayBuckets | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const samples = typeof record.samples === "number" ? record.samples : 0;
  if (samples < DELAY_SAMPLE_MIN) return null;
  if (record.resolution !== "second" && record.resolution !== "minute") return null;
  if (!record.buckets || typeof record.buckets !== "object" || Array.isArray(record.buckets)) return null;
  const buckets: Record<string, DelayBucket> = {};
  for (const [key, raw] of Object.entries(record.buckets as Record<string, unknown>)) {
    if (!raw || typeof raw !== "object") continue;
    const bucket = raw as Record<string, unknown>;
    const n = typeof bucket.n === "number" ? bucket.n : 0;
    const mu = typeof bucket.mu === "number" ? bucket.mu : NaN;
    const sigma = typeof bucket.sigma === "number" ? bucket.sigma : NaN;
    if (n > 0 && Number.isFinite(mu) && Number.isFinite(sigma) && sigma >= 0) {
      const medianSec = Number(bucket.medianSec);
      const p90Sec = Number(bucket.p90Sec);
      const quantileSec = usableQuantiles(bucket.quantileSec);
      buckets[key] = {
        n,
        mu,
        sigma,
        ...(Number.isFinite(medianSec) && medianSec > 0 ? { medianSec } : {}),
        ...(Number.isFinite(p90Sec) && p90Sec > 0 ? { p90Sec } : {}),
        ...(quantileSec ? { quantileSec } : {}),
      };
    }
  }
  if (!buckets.all && Object.keys(buckets).length === 0) return null;
  return { buckets, samples, resolution: record.resolution };
}
