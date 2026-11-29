import { describe, expect, it } from "vitest";
import { eventKnownBy, memoryKnownBy, periodToInstant, personaAsOfPeriod } from "./period-boundary";
import { zonedDateKey } from "./timezone";

describe("the end of a selected stretch", () => {
  it("closes the calendar day in the persona's zone", () => {
    const cut = periodToInstant("2022-06-01", "Asia/Shanghai");
    expect(cut?.toISOString()).toBe("2022-06-01T15:59:59.999Z");
    const morningAfter = new Date("2022-06-01T16:30:00.000Z");
    const eveningOf = new Date("2022-06-01T14:00:00.000Z");
    expect(memoryKnownBy(
      { date: null, recordId: 4, category: "memory" },
      cut,
      new Map([[4, morningAfter]]),
    )).toBe(false);
    expect(memoryKnownBy(
      { date: null, recordId: 4, category: "memory" },
      cut,
      new Map([[4, eveningOf]]),
    )).toBe(true);
  });

  it("uses the UTC end of the day when nobody's zone is known", () => {
    expect(periodToInstant("2022-06-01")?.toISOString()).toBe("2022-06-01T23:59:59.999Z");
  });
});

describe("an event with no day", () => {
  const cut = periodToInstant("2022-06-01", "Asia/Shanghai");
  it("is not part of a selected stretch, and stays when no stretch is selected", () => {
    expect(eventKnownBy(null, cut)).toBe(false);
    expect(eventKnownBy(undefined, cut)).toBe(false);
    expect(eventKnownBy(null, null)).toBe(true);
  });
});

describe("a date-only memory against a cut behind UTC", () => {
  it("compares as calendar days, not as UTC midnight", () => {
    const cut = periodToInstant("2026-03-02", "America/New_York")!;
    // New York's 2026-03-02 ends at 2026-03-03T04:59:59.999Z.
    expect(cut.toISOString()).toBe("2026-03-03T04:59:59.999Z");
    const through = zonedDateKey(cut, "America/New_York");
    expect(through).toBe("2026-03-02");
    expect(memoryKnownBy({ date: "2026-03-02", category: "fact" }, cut, new Map(), through)).toBe(true);
    expect(memoryKnownBy({ date: "2026-03-03", category: "fact" }, cut, new Map(), through)).toBe(false);
  });

  it("keeps the old instant comparison when the caller has no day key", () => {
    const cut = periodToInstant("2026-03-02", "America/New_York")!;
    // Callers that only have the instant keep the previous behaviour;
    // the prompt path always passes the day key.
    expect(memoryKnownBy({ date: "2026-03-03", category: "fact" }, cut)).toBe(true);
  });
});

/**
 * B6.5 — the leak the acceptance found.
 *
 * Selecting a stretch used to filter the dated material (events,
 * people, stances, lexicon) but not the undated prose distilled from
 * the whole record, so a persona cut before the cat was adopted still
 * told the user the cat's name. The undated narrative is now left out
 * of a selected stretch; the voice fields stay.
 */
describe("a persona selected as of a stretch", () => {
  const persona = {
    togetherTo: "2026-11-20",
    personaData: {
      personality: "黏人",
      speakingStyle: "短句",
      catchphrases: ["要得"],
      memories: "养了一只叫吨吨的猫，2026 年春天领养的。",
      touchingMoments: "领猫那天她哭了。",
      loveLanguage: "共同养猫",
      conflictStyle: "冷战",
      attachmentStyle: "焦虑型",
      lifeEvents: [
        {
          title: "领养吨吨",
          evidence: [{ at: "2026-02-14T00:00:00.000Z", snippet: "今天是领养日" }],
        },
      ],
    },
  };

  it("leaves the undated narrative out of a selected stretch", () => {
    const cut = personaAsOfPeriod(persona, { from: "2024-10-03", to: "2025-03-20" }, "Asia/Shanghai");
    const data = cut.personaData as Record<string, unknown>;
    expect(data.memories).toBeUndefined();
    expect(data.touchingMoments).toBeUndefined();
    expect(data.loveLanguage).toBeUndefined();
    expect(data.conflictStyle).toBeUndefined();
    expect(data.attachmentStyle).toBeUndefined();
    // The voice is not a fact from after the stretch: it stays.
    expect(data.personality).toBe("黏人");
    expect(data.speakingStyle).toBe("短句");
    expect(data.catchphrases).toEqual(["要得"]);
    // Dated material is clipped as before.
    expect(data.lifeEvents).toEqual([]);
    // The relationship end moves back to the cut.
    expect(cut.togetherTo).toBeNull();
  });

  it("keeps everything when no stretch is selected", () => {
    const full = personaAsOfPeriod(persona, null, "Asia/Shanghai");
    const data = full.personaData as Record<string, unknown>;
    expect(data.memories).toContain("吨吨");
    expect(data.touchingMoments).toContain("领猫");
    expect(full.togetherTo).toBe("2026-11-20");
  });
});
