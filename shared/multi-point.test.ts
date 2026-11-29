import { describe, expect, it } from "vitest";
import { buildXiaomanRecords } from "../server/test-fixtures/xiaoman";
import { splitScenes, toTurns } from "./scenes";
import {
  MULTI_POINT_MIN_DECISIVE,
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
