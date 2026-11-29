import { describe, expect, it } from "vitest";
import { seededRandom } from "../server/_core/behavior-profile";
import { buildXiaomanRecords } from "../server/test-fixtures/xiaoman";
import { BEHAVIOR_MAX_GAP_SEC } from "./behavior-profile";
import {
  isQuestionTurn,
  measureReplyDelay,
  pickDelayBucket,
  sampleDelayMs,
  type DelayBucket,
  type DelayBuckets,
  type DelayRow,
  delayQuantiles,
  normalizeReplyDelay,
} from "./reply-delay";

function gaps(count: number, seconds: number, band: "evening" | "afternoon"): DelayRow[] {
  const rows: DelayRow[] = [];
  const start = band === "evening"
    ? new Date("2024-06-03T12:00:00.000Z") // 20:00 Shanghai
    : new Date("2024-06-03T04:30:00.000Z"); // 12:30 Shanghai
  for (let i = 0; i < count; i++) {
    const userAt = new Date(start.getTime() + i * 3_600_000);
    const taAt = new Date(userAt.getTime() + seconds * 1000);
    rows.push(
      { role: "user", content: "在吗", timestamp: userAt, kind: "text" },
      { role: "assistant", content: "在", timestamp: taAt, kind: "text", emotion: "warm" },
    );
  }
  return rows;
}

describe("whether the other person is asking", () => {
  it("recognises the Chinese questions the records actually ask", () => {
    for (const line of [
      "吃了吗",             // trailing 吗, no question mark
      "在吗。",             // trailing punctuation after the particle
      "你到公司了吗~",
      "你在干嘛呢",          // trailing 呢 with a question word
      "人呢",               // trailing 呢, not an affirmation
      "是不是很难",          // A-not-A
      "有没有空",
      "去不去",
      "几点回来",            // question word
      "为什么",              // question word as the whole line
      "你吃饭没有？",
      "今天冷不冷",
    ]) {
      expect(isQuestionTurn(line), line).toBe(true);
    }
  });

  it("does not turn statements into questions", () => {
    for (const line of [
      "在呢",               // answering 在吗 — affirmation, not a question
      "好呢",
      "今天好累",
      "我吃过了",
      "晚安",
      "嗯嗯",
      "走吧",               // 吧 is a suggestion
      "我知道为什么",        // mentions a question word but is a statement
      "下班了",
      "好的",
    ]) {
      expect(isQuestionTurn(line), line).toBe(false);
    }
  });
});

describe("conditional reply delay", () => {
  it("recovers the fixture's evening and afternoon medians", () => {
    const rows = buildXiaomanRecords().map((row) => ({
      role: row.role,
      content: row.content,
      timestamp: row.timestamp,
      kind: row.kind,
      emotion: row.truth.state,
    }));
    const measured = measureReplyDelay(rows, "Asia/Shanghai");
    expect(measured).not.toBeNull();
    const evening = measured!.buckets.evening;
    const afternoon = measured!.buckets.afternoon;
    expect(evening).toBeTruthy();
    expect(afternoon).toBeTruthy();
    expect(Math.exp(evening.mu)).toBeGreaterThan(32);
    expect(Math.exp(evening.mu)).toBeLessThan(48);
    expect(Math.exp(afternoon.mu)).toBeGreaterThan(95);
    expect(Math.exp(afternoon.mu)).toBeLessThan(145);
    expect(evening.sigma).toBeGreaterThan(0.65);
    expect(evening.sigma).toBeLessThan(0.95);
    expect(afternoon.sigma).toBeGreaterThan(0.65);
    expect(afternoon.sigma).toBeLessThan(0.95);
    expect(measured!.resolution).toBe("second");
  });

  it("skips a fine bucket that has only five gaps", () => {
    const profile: DelayBuckets = {
      samples: 40,
      resolution: "second",
      buckets: {
        "evening|warm|false|false": { n: 5, mu: Math.log(10), sigma: 0.1 },
        "evening|warm|false": { n: 12, mu: Math.log(40), sigma: 0.2 },
        evening: { n: 20, mu: Math.log(50), sigma: 0.2 },
        all: { n: 40, mu: Math.log(60), sigma: 0.2 },
      },
    };
    const picked = pickDelayBucket(profile, {
      band: "evening",
      state: "warm",
      asking: false,
      media: false,
    });
    expect(picked.via).toBe("band|state|asking");
    expect(picked.bucket.mu).toBeCloseTo(Math.log(40));
  });

  it("returns null below thirty gaps", () => {
    const measured = measureReplyDelay(gaps(29, 40, "evening"), "Asia/Shanghai");
    expect(measured).toBeNull();
  });

  it("gives the median and the ninetieth percentile the gauge shows", () => {
    const bucket = { n: 40, mu: Math.log(40), sigma: 0.8 };
    const { medianSec, p90Sec } = delayQuantiles(bucket);
    expect(medianSec).toBeCloseTo(40, 6);
    expect(p90Sec).toBeGreaterThan(109);
    expect(p90Sec).toBeLessThan(113);
  });

  it("draws the same delay twice from one seed, inside an hour and six", () => {
    const bucket = { n: 30, mu: Math.log(40), sigma: 0.8 };
    const once = sampleDelayMs(bucket, seededRandom("delay-seed"));
    const twice = sampleDelayMs(bucket, seededRandom("delay-seed"));
    expect(twice).toBe(once);
    for (let i = 0; i < 40; i++) {
      const ms = sampleDelayMs(bucket, seededRandom(`delay-${i}`));
      expect(ms).toBeGreaterThanOrEqual(1000);
      expect(ms).toBeLessThanOrEqual(BEHAVIOR_MAX_GAP_SEC * 1000);
    }
  });
});

/**
 * The reply gaps of the acceptance records are quantised to whole
 * minutes and pile up on a few values. A log-normal cannot put mass on
 * a single minute, so the bucket also stores the measured inverse CDF
 * and the sampler draws from that. These tests pin the two properties
 * the acceptance asks for: the atom survives, and old buckets still
 * sample from their log-normal.
 */
describe("sampling a bucket's measured quantiles", () => {
  /** One exchange a day, at 20:00 Shanghai, with the given gap. */
  function rowsFromGaps(secondsList: number[]): DelayRow[] {
    const rows: DelayRow[] = [];
    const start = new Date("2024-06-03T12:00:00.000Z"); // 20:00 Shanghai
    secondsList.forEach((seconds, i) => {
      // A day apart, so every exchange stays in the evening band and a
      // day is its own scene — the gap inside a scene is the measured one.
      const userAt = new Date(start.getTime() + i * 86_400_000);
      rows.push({ role: "user", content: "在吗", timestamp: userAt, kind: "text" });
      rows.push({
        role: "assistant",
        content: "在",
        timestamp: new Date(userAt.getTime() + seconds * 1000),
        kind: "text",
        emotion: "warm",
      });
    });
    return rows;
  }

  it("reproduces the minute atom the log-normal cannot represent", () => {
    // 120 of 129 gaps land exactly on one minute; the rest are the tail.
    const gaps = [
      ...Array.from({ length: 120 }, () => 60),
      90, 120, 120, 180, 240, 300, 600, 1800, 7200,
    ];
    const measured = measureReplyDelay(rowsFromGaps(gaps), "Asia/Shanghai");
    expect(measured).not.toBeNull();
    const bucket = measured!.buckets.evening!;
    expect(bucket).toBeTruthy();
    expect(bucket.quantileSec).toBeTruthy();
    expect(bucket.quantileSec!.length).toBe(64);
    expect(bucket.quantileSec!.every((point) => point > 0)).toBe(true);

    const atomShare = gaps.filter((seconds) => seconds === 60).length / gaps.length;
    const rng = seededRandom("quantile-atom");
    let atomHit = 0;
    const draws = 20_000;
    for (let i = 0; i < draws; i++) {
      if (sampleDelayMs(bucket, rng) === 60_000) atomHit += 1;
    }
    expect(Math.abs(atomHit / draws - atomShare)).toBeLessThan(0.02);
  });

  it("samples only inside the measured range when the bucket has quantiles", () => {
    // The log-normal parameters are absurd on purpose: if the sampler
    // touches them, the draws leave the measured range.
    const table = Array.from({ length: 64 }, (_, i) => 30 + i); // 30…93 s
    const bucket: DelayBucket = { n: 500, mu: Math.log(1e7), sigma: 3, quantileSec: table };
    const rng = seededRandom("quantile-range");
    for (let i = 0; i < 5_000; i++) {
      const ms = sampleDelayMs(bucket, rng);
      expect(ms).toBeGreaterThanOrEqual(30_000);
      expect(ms).toBeLessThanOrEqual(93_000);
    }
  });

  it("keeps the log-normal for a bucket stored before the quantiles", () => {
    const bucket = { n: 30, mu: Math.log(40), sigma: 0.8 };
    // Box–Muller on a constant 0.5: u1 = u2 = 0.5.
    const z = Math.sqrt(-2 * Math.log(0.5)) * Math.cos(2 * Math.PI * 0.5);
    const expected = Math.round(40 * Math.exp(0.8 * z) * 1000);
    expect(sampleDelayMs(bucket, () => 0.5)).toBe(expected);
    // A seeded draw stays reproducible and inside the window.
    expect(sampleDelayMs(bucket, seededRandom("old-bucket")))
      .toBe(sampleDelayMs(bucket, seededRandom("old-bucket")));
  });

  it("keeps a valid quantile table through normalization and drops a malformed one", () => {
    const table = Array.from({ length: 64 }, (_, i) => 30 + i);
    const profile: DelayBuckets = {
      samples: 40,
      resolution: "minute",
      buckets: {
        all: {
          n: 40,
          mu: Math.log(40),
          sigma: 0.8,
          medianSec: 40,
          p90Sec: 100,
          quantileSec: table,
        },
        // Too short to be a distribution.
        evening: { n: 12, mu: Math.log(40), sigma: 0.8, quantileSec: [1, 2, 3] },
        // A non-positive point makes the whole table unusable.
        night: {
          n: 10,
          mu: Math.log(40),
          sigma: 0.8,
          quantileSec: [60, Number.NaN, 120, 120, 180, 240, 300, 600, 900, 1200],
        },
      },
    };
    const normalized = normalizeReplyDelay(profile);
    expect(normalized).not.toBeNull();
    expect(normalized!.buckets.all!.quantileSec).toEqual(table);
    expect(normalized!.buckets.all!.medianSec).toBe(40);
    expect(normalized!.buckets.all!.p90Sec).toBe(100);
    expect(normalized!.buckets.evening!.quantileSec).toBeUndefined();
    expect(normalized!.buckets.evening!.mu).toBeCloseTo(Math.log(40), 12);
    expect(normalized!.buckets.night!.quantileSec).toBeUndefined();
    // Normalizing again changes nothing.
    expect(normalizeReplyDelay(normalized)).toEqual(normalized);
    // A kept table is sampled piecewise-constant: floor(0.5 * 64) = 32.
    expect(sampleDelayMs(normalized!.buckets.all!, () => 0.5)).toBe(table[32]! * 1000);
    // A dropped table falls back to the log-normal.
    const z = Math.sqrt(-2 * Math.log(0.5)) * Math.cos(2 * Math.PI * 0.5);
    expect(sampleDelayMs(normalized!.buckets.evening!, () => 0.5))
      .toBe(Math.round(40 * Math.exp(0.8 * z) * 1000));
  });

  it("clamps quantile-sampled delays to the profile's window", () => {
    const tiny: DelayBucket = {
      n: 30,
      mu: Math.log(5),
      sigma: 0,
      quantileSec: Array.from({ length: 8 }, () => 0.2),
    };
    const huge: DelayBucket = {
      n: 30,
      mu: Math.log(5),
      sigma: 0,
      quantileSec: Array.from({ length: 8 }, () => 1e9),
    };
    const rng = seededRandom("clamp");
    for (let i = 0; i < 200; i++) {
      expect(sampleDelayMs(tiny, rng)).toBe(1000);
      expect(sampleDelayMs(huge, rng)).toBe(BEHAVIOR_MAX_GAP_SEC * 1000);
    }
  });
});
