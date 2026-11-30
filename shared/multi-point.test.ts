import { describe, expect, it } from "vitest";
import { buildXiaomanRecords } from "../server/test-fixtures/xiaoman";
import { splitScenes, toTurns } from "./scenes";
import {
  MULTI_POINT_MIN_DECISIVE,
  addressedSupported,
  isAddressedPoint,
  measureMultiPoint,
  measureMultiPointFromRows,
  mineMultiPoint,
  multiPointPreference,
  normalizeMultiPoint,
  splitPoints,
  type MultiPointLine,
} from "./multi-point";

describe("splitting a message that said several things", () => {
  it("cuts 到家了。今天好累！你吃了吗 into three points", () => {
    expect(splitPoints("到家了。今天好累！你吃了吗")).toEqual(["到家了", "今天好累", "你吃了吗"]);
  });

  it("cuts an explicit 1) 2) 3) list, which has no sentence punctuation", () => {
    expect(splitPoints("三件事：1)客户又改物料 2)我在现场等反馈 3)今晚估计晚一点")).toEqual([
      "客户又改物料",
      "我在现场等反馈",
      "今晚估计晚一点",
    ]);
    expect(splitPoints("1)刚开完会 2)老板还没结束 3)午饭也没吃")).toEqual([
      "刚开完会",
      "老板还没结束",
      "午饭也没吃",
    ]);
  });

  it("cuts a full-width (1)(2)(3) list even without spaces", () => {
    expect(splitPoints("（1）先去看展（2）再吃烤肉（3）你选饮料")).toEqual([
      "先去看展",
      "再吃烤肉",
      "你选饮料",
    ]);
  });

  it("cuts a counted 三件事列表 with semicolons", () => {
    expect(splitPoints("三件事：王总又改需求；同事临时请假；晚上可能得留下重做")).toEqual([
      "王总又改需求",
      "同事临时请假",
      "晚上可能得留下重做",
    ]);
  });

  it("does not mistake times, decimals or one stray mark for a list", () => {
    expect(splitPoints("我下午2点开会，3点结束，4点回家")).toEqual(["我下午2点开会，3点结束，4点回家"]);
    expect(splitPoints("今天3.5小时。晚上吃火锅")).toEqual(["今天3.5小时", "晚上吃火锅"]);
    expect(splitPoints("只有1)一条")).toEqual(["只有1)一条"]);
  });
});

function rowsFor(pairs: Array<{ user: string; reply: string }>): MultiPointLine[] {
  const rows: MultiPointLine[] = [];
  for (const pair of pairs) {
    rows.push({ role: "user", content: pair.user });
    rows.push({ role: "assistant", content: pair.reply });
  }
  return rows;
}

const THREE = "1)甲甲乙乙 2)丙丙丁丁 3)戊戊己己";
const FIRST_REPLY = "甲甲乙乙";
const MIDDLE_REPLY = "丙丙丁丁";
const LAST_REPLY = "戊戊己己";

describe("which point they pick, measured rather than assumed", () => {
  it("fills the pattern when the picks clearly favour the last point", () => {
    const pairs: Array<{ user: string; reply: string }> = [];
    for (let i = 0; i < 20; i++) pairs.push({ user: THREE, reply: LAST_REPLY });
    for (let i = 0; i < 10; i++) pairs.push({ user: THREE, reply: FIRST_REPLY });
    const measured = measureMultiPointFromRows(rowsFor(pairs));
    expect(measured).toBeTruthy();
    expect(measured!.samples).toBe(30);
    expect(measured!.decisive).toBe(30);
    expect(measured!.picks).toEqual({ first: 10, last: 20, middle: 0 });
    expect(measured!.preferLast).toBeCloseTo(20 / 30, 5);
    expect(multiPointPreference(measured!)).toBe("last");
    const mined = mineMultiPoint({ messages: rowsFor(pairs), locale: "zh" });
    expect(mined).toHaveLength(1);
    expect(mined[0]?.pattern).toBe("通常接最后一件");
    expect(mined[0]?.id).toBe("suppression-multi_point-last");
  });

  it("fills the pattern when the picks clearly favour the first point", () => {
    const pairs: Array<{ user: string; reply: string }> = [];
    for (let i = 0; i < 24; i++) pairs.push({ user: THREE, reply: FIRST_REPLY });
    for (let i = 0; i < 6; i++) pairs.push({ user: THREE, reply: MIDDLE_REPLY });
    const measured = measureMultiPointFromRows(rowsFor(pairs))!;
    expect(measured.picks).toEqual({ first: 24, last: 0, middle: 6 });
    expect(multiPointPreference(measured)).toBe("first");
    expect(mineMultiPoint({ messages: rowsFor(pairs), locale: "zh" })[0]?.pattern).toBe(
      "通常接第一件",
    );
  });

  it("keeps the generic rule when three-point picks are uniform, instead of calling that first", () => {
    const pairs: Array<{ user: string; reply: string }> = [];
    for (let i = 0; i < 30; i++) {
      const reply = i % 3 === 0 ? FIRST_REPLY : i % 3 === 1 ? MIDDLE_REPLY : LAST_REPLY;
      pairs.push({ user: THREE, reply });
    }
    const measured = measureMultiPointFromRows(rowsFor(pairs))!;
    expect(measured.picks).toEqual({ first: 10, last: 10, middle: 10 });
    // preferLast is 10/30 — inside the "prefers the first thing" band, which
    // is exactly the old defect: a middle pick counted against "last".
    expect(measured.preferLast).toBeCloseTo(10 / 30, 5);
    expect(multiPointPreference(measured)).toBe("none");
    const mined = mineMultiPoint({ messages: rowsFor(pairs), locale: "zh" });
    expect(mined[0]?.pattern).toBe("");
    expect(mined[0]?.id).toBe("suppression-multi_point-none");
  });

  it("does not invent a direction from too few decisive samples", () => {
    const pairs: Array<{ user: string; reply: string }> = [];
    for (let i = 0; i < 29; i++) pairs.push({ user: THREE, reply: "哦哦" });
    for (let i = 0; i < 3; i++) pairs.push({ user: THREE, reply: LAST_REPLY });
    const measured = measureMultiPointFromRows(rowsFor(pairs))!;
    expect(measured.decisive).toBe(3);
    expect(measured.decisive).toBeLessThan(MULTI_POINT_MIN_DECISIVE);
    expect(multiPointPreference(measured)).toBe("none");
    expect(mineMultiPoint({ messages: rowsFor(pairs), locale: "zh" })[0]?.pattern).toBe("");
  });
});

describe("normalizing a stored multi-point profile", () => {
  it("keeps the pick counts and defaults old profiles to no measured direction", () => {
    const normalized = normalizeMultiPoint({
      samples: 40,
      coverageMedian: 1 / 3,
      preferLast: 0.8,
      decisive: 20,
      picks: { first: 4, last: 16, middle: 0 },
      examples: [],
    });
    expect(normalized?.decisive).toBe(20);
    expect(normalized?.picks).toEqual({ first: 4, last: 16, middle: 0 });
    const legacy = normalizeMultiPoint({ samples: 40, coverageMedian: 1 / 3, preferLast: 0.8, examples: [] });
    expect(legacy?.picks).toEqual({ first: 0, last: 0, middle: 0 });
    expect(legacy?.decisive).toBe(0);
    expect(multiPointPreference(legacy!)).toBe("none");
  });
});

describe("how they used to pick up one of several things", () => {
  const turns = splitScenes(buildXiaomanRecords()).flatMap((scene) => toTurns(scene));
  const measured = measureMultiPoint(turns);

  it("covers about a third of the points and usually the last one", () => {
    expect(measured).toBeTruthy();
    expect(measured!.samples).toBeGreaterThanOrEqual(30);
    expect(measured!.coverageMedian).toBeGreaterThan(0.25);
    expect(measured!.coverageMedian).toBeLessThan(0.42);
    expect(measured!.preferLast).toBeGreaterThanOrEqual(0.7);
    expect(measured!.preferLast).toBeLessThanOrEqual(0.9);
    expect(measured!.picks.last).toBeGreaterThan(measured!.picks.first);
    expect(measured!.picks.last + measured!.picks.first).toBeGreaterThanOrEqual(
      MULTI_POINT_MIN_DECISIVE,
    );
    // The fixture's three points are all statements with no 「你」: there is no
    // addressed point to measure, so the older positional answer is claimed.
    expect(measured!.address.samples).toBe(0);
    expect(addressedSupported(measured!.address)).toBe(false);
  });

  it("mines a last-thing candidate with three examples", () => {
    const mined = mineMultiPoint({ messages: buildXiaomanRecords(), locale: "zh" });
    expect(mined).toHaveLength(1);
    expect(mined[0]?.kind).toBe("multi_point");
    expect(mined[0]?.verified).toBe(false);
    expect(mined[0]?.pattern).toBe("通常接最后一件");
    expect(mined[0]?.evidence.length).toBe(3);
    expect(mined[0]?.evidence.every((row) => row.snippet.includes("→") || row.snippet.includes("对方"))).toBe(
      true,
    );
  });
});

/**
 * B4.7 (2026-11-30): the corpus has no positional preference, but the record
 * does keep turning to the part that is addressed to them (a question, or a
 * "you ..." ask). These fixtures measure that, and only that: the same
 * sentence shapes as the earlier positional fixtures so the two measurements
 * cannot be confused with each other.
 */
const THREE_ADDRESSED = "1)甲甲乙乙 2)你丙丙丁丁 3)戊戊己己";
const ADDRESSED_REPLY = "丙丙丁丁";
const NO_POINT_REPLY = "哦哦";

function addressedRows(
  counts: Array<{ reply: string; n: number }>,
): MultiPointLine[] {
  const pairs: Array<{ user: string; reply: string }> = [];
  for (const { reply, n } of counts) {
    for (let i = 0; i < n; i++) pairs.push({ user: THREE_ADDRESSED, reply });
  }
  return rowsFor(pairs);
}

describe("answering the part that was addressed to them, measured rather than assumed", () => {
  it("reads a question or a 你-line as addressed to them", () => {
    expect(isAddressedPoint("你晚上几点回")).toBe(true);
    expect(isAddressedPoint("周六下午你有空吗")).toBe(true);
    expect(isAddressedPoint("您看着办")).toBe(true);
    expect(isAddressedPoint("晚上要陪客户吃饭")).toBe(false);
    expect(isAddressedPoint("甲甲乙乙")).toBe(false);
  });

  it("fills the addressed pattern when the reply keeps turning to the 你-point", () => {
    const rows = addressedRows([
      { reply: ADDRESSED_REPLY, n: 20 },
      { reply: FIRST_REPLY, n: 5 },
      { reply: NO_POINT_REPLY, n: 5 },
    ]);
    const measured = measureMultiPointFromRows(rows)!;
    expect(measured.samples).toBe(30);
    expect(measured.address).toEqual({
      samples: 30,
      informative: 25,
      wins: 20,
      losses: 5,
      ties: 5,
      lift: (20 * 0.75 - 5 * 0.5) / 30,
    });
    expect(addressedSupported(measured.address)).toBe(true);
    expect(multiPointPreference(measured)).toBe("addressed");
    const mined = mineMultiPoint({ messages: rows, locale: "zh" });
    expect(mined).toHaveLength(1);
    /*
     * Round 9: the addressed rule now has to say BOTH halves of the record's
     * terse single-answer habit — answer only that one, and leave the other
     * things unanswered this turn. A "pick that one" pattern that does not
     * say the rest stay unanswered was measured as diluting the reply.
     */
    expect(mined[0]?.pattern).toBe(
      "这一轮只回应在问你、要你回应的那一件，其他几件先不接，也不要顺带补上",
    );
    expect(mined[0]?.pattern).toContain("只回应");
    expect(mined[0]?.pattern).toContain("其他几件先不接");
    expect(mined[0]?.id).toBe("suppression-multi_point-addressed");
    expect(mined[0]?.evidence.length).toBe(3);
    expect(
      mined[0]?.evidence.every((row) => row.snippet.includes(ADDRESSED_REPLY)),
    ).toBe(true);
    expect(mined[0]?.verified).toBe(false);
    expect(mineMultiPoint({ messages: rows, locale: "en" })[0]?.pattern).toBe(
      "This turn answer only the part that asks you or calls on you; leave the other things unanswered, and do not add them on.",
    );
  });

  it("keeps the generic rule when the addressed point is picked no more often than the others", () => {
    const rows = addressedRows([
      { reply: ADDRESSED_REPLY, n: 10 },
      { reply: FIRST_REPLY, n: 10 },
      { reply: "戊戊己己", n: 10 },
    ]);
    const measured = measureMultiPointFromRows(rows)!;
    expect(measured.address.wins).toBe(10);
    expect(measured.address.losses).toBe(20);
    expect(addressedSupported(measured.address)).toBe(false);
    expect(multiPointPreference(measured)).toBe("none");
    expect(mineMultiPoint({ messages: rows, locale: "zh" })[0]?.pattern).toBe(
      "",
    );
  });

  it("needs a floor of addressed samples before claiming the rule", () => {
    const pairs: Array<{ user: string; reply: string }> = [];
    for (let i = 0; i < 15; i++)
      pairs.push({ user: THREE_ADDRESSED, reply: ADDRESSED_REPLY });
    for (let i = 0; i < 15; i++) {
      pairs.push({
        user: "1)甲甲乙乙 2)丙丙丁丁 3)戊戊己己",
        reply: NO_POINT_REPLY,
      });
    }
    const measured = measureMultiPointFromRows(rowsFor(pairs))!;
    expect(measured.address.samples).toBe(15);
    expect(addressedSupported(measured.address)).toBe(false);
    expect(multiPointPreference(measured)).toBe("none");
    expect(
      mineMultiPoint({ messages: rowsFor(pairs), locale: "zh" })[0]?.pattern,
    ).toBe("");
  });

  it("does not let the addressed candidate outrank a strong positional habit", () => {
    const rows = addressedRows([
      { reply: FIRST_REPLY, n: 25 },
      { reply: NO_POINT_REPLY, n: 5 },
    ]);
    const measured = measureMultiPointFromRows(rows)!;
    expect(measured.address.losses).toBe(25);
    expect(addressedSupported(measured.address)).toBe(false);
    expect(multiPointPreference(measured)).toBe("first");
    expect(mineMultiPoint({ messages: rows, locale: "zh" })[0]?.pattern).toBe(
      "通常接第一件",
    );
  });

  it("keeps the addressed stats in a stored profile and defaults old profiles to none", () => {
    const normalized = normalizeMultiPoint({
      samples: 40,
      coverageMedian: 1 / 3,
      preferLast: 0.5,
      decisive: 20,
      picks: { first: 10, last: 10, middle: 0 },
      address: {
        samples: 25,
        informative: 20,
        wins: 17,
        losses: 3,
        ties: 5,
        lift: 0.3,
      },
      examples: [],
    });
    expect(normalized?.address).toEqual({
      samples: 25,
      informative: 20,
      wins: 17,
      losses: 3,
      ties: 5,
      lift: 0.3,
    });
    expect(multiPointPreference(normalized!)).toBe("addressed");
    const legacy = normalizeMultiPoint({
      samples: 40,
      coverageMedian: 1 / 3,
      preferLast: 0.5,
      examples: [],
    });
    expect(legacy?.address).toEqual({
      samples: 0,
      informative: 0,
      wins: 0,
      losses: 0,
      ties: 0,
      lift: 0,
    });
    expect(multiPointPreference(legacy!)).toBe("none");
  });
});
