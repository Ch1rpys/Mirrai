import { describe, expect, it } from "vitest";
import {
  currentRoutines,
  inProgressLife,
  normalizeLifeEventStamp,
  normalizeLifeEvents,
} from "./life-events";

describe("normalising stored life events", () => {
  it("leaves an old row without a routine kind unchanged", () => {
    const events = normalizeLifeEvents([
      {
        id: "e1",
        kind: "life",
        title: "下周答辩",
        detail: "下周要答辩",
        whoSaid: "them",
        closed: false,
        source: "manual",
        verified: true,
        evidence: [],
      },
      {
        id: "e2",
        kind: "open_loop",
        title: "伞",
        detail: "记得带伞",
        source: "manual",
        verified: true,
        closed: false,
      },
    ]);
    expect(events.map((row) => row.kind)).toEqual(["life", "open_loop"]);
    expect(events[0]?.schedule).toBeUndefined();
    expect(inProgressLife(events).map((row) => row.id)).toEqual(["e1"]);
  });

  it("drops a routine that has no usable schedule", () => {
    const events = normalizeLifeEvents([
      { kind: "routine", title: "周三下午上课", source: "auto", verified: true },
    ]);
    expect(events).toEqual([]);
  });
});

describe("the clock falling inside a confirmed routine", () => {
  const routine = {
    id: "r1",
    kind: "routine" as const,
    title: "周三下午上课",
    detail: "",
    whoSaid: "them",
    closed: false,
    source: "auto" as const,
    verified: true,
    evidence: [],
    schedule: { weekdays: [3], startHour: 14, endHour: 16 },
  };

  it("counts as in-progress life only inside the window", () => {
    const events = normalizeLifeEvents([routine]);
    const wed = new Date("2026-11-18T07:00:00Z");
    const thu = new Date("2026-11-19T07:00:00Z");
    expect(currentRoutines(events, wed, "Asia/Shanghai").map((row) => row.id)).toEqual(["r1"]);
    expect(inProgressLife(events, wed, "Asia/Shanghai").map((row) => row.id)).toEqual(["r1"]);
    expect(currentRoutines(events, thu, "Asia/Shanghai")).toEqual([]);
    expect(inProgressLife(events, thu, "Asia/Shanghai")).toEqual([]);
    expect(inProgressLife(events)).toEqual([]);
  });

  it("omits an unconfirmed window", () => {
    const events = normalizeLifeEvents([{ ...routine, verified: false }]);
    expect(currentRoutines(events, new Date("2026-11-18T07:00:00Z"), "Asia/Shanghai")).toEqual([]);
  });
});

describe("the evidence stamp an editor can save back", () => {
  it("turns a legacy Date.toString() stamp into ISO", () => {
    // The open-loop miner used to write `String(date)` (56 characters).
    // The editor listed it and sent it straight back, so the save schema
    // rejected the row and a mined open loop could never be confirmed.
    expect(normalizeLifeEventStamp("Thu Oct 03 2024 08:15:02 GMT+0800 (China Standard Time)")).toBe(
      "2024-10-03T00:15:02.000Z",
    );
  });

  it("keeps an ISO stamp and bounds a stamp that is not a date", () => {
    expect(normalizeLifeEventStamp("2024-10-03T00:15:02.000Z")).toBe("2024-10-03T00:15:02.000Z");
    expect(normalizeLifeEventStamp("x".repeat(200))?.length).toBe(80);
    expect(normalizeLifeEventStamp("")).toBeUndefined();
    expect(normalizeLifeEventStamp(undefined)).toBeUndefined();
  });

  it("normalises the evidence of a stored event on read", () => {
    const events = normalizeLifeEvents([
      {
        id: "e1",
        kind: "open_loop",
        title: "改天一起吃饭",
        evidence: [{ at: "Thu Oct 03 2024 08:15:02 GMT+0800 (China Standard Time)", snippet: "改天一起吃饭" }],
      },
    ]);
    expect(events[0]?.evidence[0]?.at).toBe("2024-10-03T00:15:02.000Z");
  });
});
