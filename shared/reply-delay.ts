/**
 * How long they take to answer, by the hour and the situation.
 *
 * A single log-normal is the old ruler. This one keeps a bucket per
 * band, and finer buckets when the records actually have them. A bucket
 * with too few gaps is not used.
 */
import { BEHAVIOR_MAX_GAP_SEC } from "./behavior-profile";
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

/** The value at quantile q of an already sorted list. */
function sortedQuantile(sorted: number[], q: number): number {
  if (sorted.length === 0) return 0;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return sorted[lo]!;
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (pos - lo);
}

/** Standard normal CDF, for the Kolmogorov-Smirnov distance. */
function normalCdf(z: number): number {
  const t = 1 / (1 + 0.2316419 * Math.abs(z));
  const density = 0.3989423 * Math.exp(-(z * z) / 2);
  const tail =
    1 -
    density *
      t *
      (0.3193815 +
        t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274))));
  return z >= 0 ? tail : 1 - tail;
}

/**
 * The largest gap between a log-normal CDF and the measured CDF.
 *
 * The fit below picks the log-normal of this family that is *closest*
 * to the records by this distance, instead of the maximum-likelihood
 * one. MLE is the right answer when the records are drawn from a
 * log-normal; these are not — they are quantised to minutes and have a
 * tail hours long — so MLE systematically overstates the centre (the
 * geometric mean is pulled up by the tail). The KS distance asks the
 * question the measurement actually cares about: how far the fitted
 * distribution is from the measured one.
 */
function ksDistance(mu: number, sigma: number, sorted: number[]): number {
  const n = sorted.length;
  const inv = 1 / Math.max(sigma, 1e-9);
  let distance = 0;
  for (let i = 0; i < n; i++) {
    const z = (Math.log(Math.max(sorted[i]!, 1e-6)) - mu) * inv;
    const cdf = normalCdf(z);
    distance = Math.max(
      distance,
      Math.abs(cdf - i / n),
      Math.abs(cdf - (i + 1) / n),
    );
  }
  return distance;
}

function mleFit(logs: number[]): { mu: number; sigma: number } {
  const mu = logs.reduce((sum, value) => sum + value, 0) / logs.length;
  const variance = logs.length > 1
    ? logs.reduce((sum, value) => sum + (value - mu) ** 2, 0) / (logs.length - 1)
    : 0;
  return { mu, sigma: Math.sqrt(Math.max(0, variance)) };
}

/**
 * The log-normal this family can put closest to the measured gaps.
 *
 * A small deterministic search — six values of the median quantile and
 * eight spreads, then two refinement rounds around the winner. It is
 * cheap because the sorted gaps are shared by every candidate and each
 * distance is one linear pass.
 */
function fittedLognormal(sorted: number[]): { mu: number; sigma: number } {
  if (sorted.length < 2) {
    const logs = sorted.map((seconds) => Math.log(Math.max(seconds, 1e-6)));
    return mleFit(logs.length ? logs : [Math.log(30)]);
  }
  let best = mleFit(sorted.map((seconds) => Math.log(Math.max(seconds, 1e-6))));
  let bestKs = ksDistance(best.mu, best.sigma, sorted);
  let stepMu = 0.25;
  let stepSigma = 0.3;
  for (let round = 0; round < 3; round += 1) {
    for (const p of [0.35, 0.4, 0.45, 0.5, 0.55, 0.6]) {
      const mu = Math.log(Math.max(sortedQuantile(sorted, p), 1e-6));
      for (const sigma of [0.2, 0.4, 0.6, 0.8, 1.0, 1.2, 1.5, 1.9]) {
        const ks = ksDistance(mu, sigma, sorted);
        if (ks < bestKs) {
          bestKs = ks;
          best = { mu, sigma };
        }
      }
    }
    // Refine around the winner only from the second round on.
    for (const dMu of [-stepMu, stepMu]) {
      for (const dSigma of [-stepSigma, 0, stepSigma]) {
        const mu = best.mu + dMu;
        const sigma = Math.max(0.05, best.sigma + dSigma);
        const ks = ksDistance(mu, sigma, sorted);
        if (ks < bestKs) {
          bestKs = ks;
          best = { mu, sigma };
        }
      }
    }
    stepMu /= 2;
    stepSigma /= 2;
  }
  return best;
}

function fit(gaps: number[]): DelayBucket {
  const sorted = [...gaps].sort((a, b) => a - b);
  const { mu, sigma } = fittedLognormal(sorted);
  return {
    n: gaps.length,
    mu,
    sigma,
    medianSec: sortedQuantile(sorted, 0.5),
    p90Sec: sortedQuantile(sorted, 0.9),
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

/** Milliseconds. Clamped to 1 second … 6 hours. */
export function sampleDelayMs(bucket: DelayBucket, rng: () => number): number {
  const seconds = Math.exp(bucket.mu + bucket.sigma * standardNormal(rng));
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
      buckets[key] = {
        n,
        mu,
        sigma,
        ...(Number.isFinite(medianSec) && medianSec > 0 ? { medianSec } : {}),
        ...(Number.isFinite(p90Sec) && p90Sec > 0 ? { p90Sec } : {}),
      };
    }
  }
  if (!buckets.all && Object.keys(buckets).length === 0) return null;
  return { buckets, samples, resolution: record.resolution };
}
