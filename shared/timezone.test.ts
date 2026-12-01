import { describe, expect, it } from "vitest";
import {
  dayShiftHours,
  dayShiftMinutes,
  localDateKey,
  parseZoneless,
  previousDateKey,
  shiftDateKey,
  zonedDateKey,
  zoneForRecords,
  preferredClockZone,
  zonedHour,
  zonedOffsetHours,
  zonedOffsetMinutes,
  zonedWeekday,
  isoWeekKey,
} from "./timezone";

describe("the zone a record is read in", () => {
  it("uses the user's zone when the persona has none", () => {
    const at = new Date("2024-01-15T15:00:00.000Z");
    const zone = zoneForRecords(null, "Asia/Shanghai");
    expect(zone).toBe("Asia/Shanghai");
    expect(zonedHour(at, zone)).toBe(23);
  });

  it("keeps the persona's zone when both are set", () => {
    const at = new Date("2024-01-15T15:00:00.000Z");
    const zone = zoneForRecords("America/New_York", "Asia/Shanghai");
    expect(zone).toBe("America/New_York");
    expect(zonedHour(at, zone)).toBe(10);
  });

  it("is empty when neither side has a zone", () => {
    expect(zoneForRecords(null, "  ")).toBeNull();
    expect(zoneForRecords(undefined, null)).toBeNull();
  });
});

describe("the weekday on that calendar", () => {
  it("is Wednesday at 15:00 in Shanghai on 2026-11-18", () => {
    const at = new Date("2026-11-18T07:00:00.000Z");
    expect(zonedHour(at, "Asia/Shanghai")).toBe(15);
    expect(zonedWeekday(at, "Asia/Shanghai")).toBe(3);
    expect(isoWeekKey(at, "Asia/Shanghai")).toMatch(/^2026-W\d{2}$/);
  });
});

describe("the day in the machine's own calendar", () => {
  it("is the day the clock says, not the day Greenwich says", () => {
    const moment = new Date("2026-01-01T16:00:00.000Z");
    const key = localDateKey(moment);
    expect(key).toBe(
      `${moment.getFullYear()}-${String(moment.getMonth() + 1).padStart(2, "0")}-${String(moment.getDate()).padStart(2, "0")}`,
    );
  });

  it("is not the UTC day when the clock is not on UTC", () => {
    const offsetMinutes = new Date().getTimezoneOffset();
    if (offsetMinutes === 0) return; // The machine is on UTC; the two agree.
    const isoString = offsetMinutes < 0 ? "2026-01-01T23:30:00.000Z" : "2026-01-01T00:30:00.000Z";
    const moment = new Date(isoString);
    expect(localDateKey(moment)).not.toBe(moment.toISOString().slice(0, 10));
  });

  it("pads the month and the day", () => {
    const key = localDateKey(new Date(2026, 0, 2, 12));
    expect(key).toBe("2026-01-02");
  });
});

describe("the day before a day", () => {
  it("steps back one day", () => {
    expect(previousDateKey("2026-01-02")).toBe("2026-01-01");
  });

  it("steps over a month boundary", () => {
    expect(previousDateKey("2026-03-01")).toBe("2026-02-28");
  });

  it("steps over a year boundary", () => {
    expect(previousDateKey("2026-01-01")).toBe("2025-12-31");
  });

  it("keeps a year below a hundred as it is", () => {
    // `Date.UTC` maps a year below a hundred onto 1900–1999 — so the
    // year 99 became 1999, and the day before it came out 1900 years
    // off.
    expect(previousDateKey("0099-12-31")).toBe("0099-12-30");
    expect(previousDateKey("0001-01-01")).toBe("0000-12-31");
    expect(shiftDateKey("0099-12-31", 1)).toBe("0100-01-01");
  });

  it("steps over a leap day", () => {
    expect(previousDateKey("2028-03-01")).toBe("2028-02-29");
  });

  it("leaves a key it does not understand alone", () => {
    expect(previousDateKey("not a date")).toBe("not a date");
  });
});

describe("how far the user's clock is from the server's", () => {
  it("is zero when there is no zone", () => {
    expect(dayShiftHours(null)).toBe(0);
    expect(dayShiftHours(undefined)).toBe(0);
  });

  it("is the difference between the two offsets", () => {
    const now = new Date("2026-01-02T12:00:00Z");
    const zone = "Asia/Shanghai";
    expect(dayShiftHours(zone, now)).toBe(
      zonedOffsetHours(now, zone) - zonedOffsetHours(now, null),
    );
  });

  it("keeps the half hour of a half-hour zone", () => {
    // Half-hour zones exist: India is at +5:30, Adelaide at +9:30,
    // Kathmandu at +5:45, Chatham at +12:45. Rounded to whole hours,
    // the user's day boundary was fifteen to forty-five minutes out —
    // so the first half hour of an Indian user's day was attributed to
    // the day before, and the consecutive-days streak broke at every
    // midnight.
    const now = new Date("2026-01-02T12:00:00Z");
    expect(zonedOffsetMinutes(now, "Asia/Kolkata")).toBe(330);
    expect(zonedOffsetMinutes(now, "Asia/Kathmandu")).toBe(345);
    // The shift is the difference between the two offsets, in minutes.
    expect(dayShiftMinutes("Asia/Kolkata", now)).toBe(
      zonedOffsetMinutes(now, "Asia/Kolkata") - zonedOffsetMinutes(now, null),
    );
  });

  it("agrees with the day it computes for the same zone", () => {
    // The shift is applied to the stored timestamps in SQL, and the day
    // key is computed in JavaScript. The two have to agree exactly, or
    // the streak and the chart disagree about which day a message
    // belongs to.
    //
    // The timestamps are stored *without* a time zone: a row's wall
    // clock is the clock of the machine that wrote it. So the SQL moves
    // the server's wall clock forward by the shift, and the result is
    // the user's wall clock.
    const now = new Date("2026-01-02T18:30:00Z");
    const serverWallClock = new Date(
      now.getTime() + zonedOffsetMinutes(now, null) * 60_000,
    );
    for (const zone of ["Asia/Kolkata", "Asia/Kathmandu", "Australia/Adelaide", "Pacific/Chatham"]) {
      const shifted = new Date(
        serverWallClock.getTime() + dayShiftMinutes(zone, now) * 60_000,
      );
      expect(shifted.toISOString().slice(0, 10), zone).toBe(zonedDateKey(now, zone));
    }
  });

  it("is the whole offset when the server is on UTC", () => {
    // A server in a container is on UTC; a user in Shanghai is eight hours
    // ahead, and a message written at 23:30 their time belongs to their
    // day, not to the server's.
    const now = new Date("2026-01-02T12:00:00Z");
    expect(zonedOffsetHours(now, "Asia/Shanghai")).toBe(8);
    expect(zonedHour(now, "Asia/Shanghai")).toBe(20);
  });
});

describe("the day in a given time zone", () => {
  it("is the day over there", () => {
    const moment = new Date("2026-01-01T16:00:00.000Z");
    expect(zonedDateKey(moment, "Asia/Shanghai")).toBe("2026-01-02");
    expect(zonedDateKey(moment, "America/New_York")).toBe("2026-01-01");
  });

  it("falls back rather than throwing on a zone it does not know", () => {
    const moment = new Date("2026-01-01T16:00:00.000Z");
    expect(zonedDateKey(moment, "Not/AZone")).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });
});

describe("whose clock a persona uses", () => {
  it("prefers the persona's zone, then the user's", () => {
    expect(preferredClockZone("America/New_York", "Asia/Shanghai")).toBe("America/New_York");
    expect(preferredClockZone(null, "Asia/Shanghai")).toBe("Asia/Shanghai");
    expect(preferredClockZone("  ", "")).toBeNull();
  });
});

describe("a wall clock with no zone", () => {
  it("reads the clock in the given zone", () => {
    const at = parseZoneless("2022-03-01 20:00:00", "Asia/Shanghai");
    expect(at).not.toBeNull();
    expect(at!.toISOString()).toBe("2022-03-01T12:00:00.000Z");
  });

  it("accepts a T between the day and the time", () => {
    const at = parseZoneless("2022-03-01T07:30", "Asia/Shanghai");
    expect(at!.toISOString()).toBe("2022-02-28T23:30:00.000Z");
  });

  it("returns null when the value is not a wall clock", () => {
    expect(parseZoneless("not a date", "Asia/Shanghai")).toBeNull();
    expect(parseZoneless("2022-03-01T12:00:00Z", "Asia/Shanghai")).toBeNull();
  });
});
