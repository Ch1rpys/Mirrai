import { describe, expect, it } from "vitest";
import { buildXiaomanRecords } from "../server/test-fixtures/xiaoman";
import { splitScenes } from "./scenes";
import { durationParts, measureMirror, normalizeMirror } from "./mirror";
import { buildSystemPrompt } from "../server/_core/persona-utils";

/**
 * The mirror (C4.1).
 *
 * The fixture is designed, so the answers are known: "嗯" is the short
 * reply that starts most of the conflicts, four of the six fights were
 * repaired by them, and every scene has one opening line.
 */
function rows() {
  return buildXiaomanRecords().map((record) => ({
    id: record.id,
    role: record.role,
    content: record.content,
    timestamp: record.timestamp,
    kind: record.kind,
    // B1.5 writes the state onto the column; the fixture knows it.
    emotion: record.role === "assistant" ? record.truth.state : null,
  }));
}

describe("measureMirror", () => {
  it("finds the short reply that starts the fights", () => {
    const mirror = measureMirror(rows(), { personaTimeZone: "Asia/Shanghai" });
    expect(mirror).not.toBeNull();
    const uh = mirror!.shortReplies.find((entry) => entry.text === "嗯");
    expect(uh).toBeDefined();
    expect(uh!.n).toBeGreaterThanOrEqual(6);
    expect(uh!.nextState.distant ?? 0).toBeGreaterThanOrEqual(6);
    expect(uh!.exampleIds.length).toBeGreaterThan(0);
  });

  it("records how many labelled turns the follow-up was measured from", () => {
    const mirror = measureMirror(rows(), { personaTimeZone: "Asia/Shanghai" });
    const uh = mirror!.shortReplies.find((entry) => entry.text === "嗯")!;
    expect(uh.followUp.available).toBe(true);
    expect(uh.followUp.reason).toBeNull();
    // The counts in `nextState` are drawn from these labelled turns.
    const counted = Object.values(uh.nextState).reduce((sum, n) => sum + n, 0);
    expect(uh.followUp.samples).toBe(counted);
    expect(uh.followUp.samples).toBeGreaterThanOrEqual(6);
  });

  it("marks the follow-up as unmeasured when no turn carries an emotion label", () => {
    // A persona that has not been distilled has no labels at all. The
    // page used to print the zero counts as if they were measurements.
    const unlabelled = rows().map((row) => ({ ...row, emotion: null }));
    const mirror = measureMirror(unlabelled, { personaTimeZone: "Asia/Shanghai" });
    expect(mirror!.shortReplies.length).toBeGreaterThan(0);
    for (const entry of mirror!.shortReplies) {
      expect(entry.nextState).toEqual({});
      expect(entry.followUp).toEqual({ samples: 0, available: false, reason: "no-labels" });
    }
  });

  it("reads an old stored profile honestly: no labels is not a measured zero", () => {
    // Profiles stored before the follow-up evidence was written.
    const stored = {
      shortReplies: [
        { text: "嗯", n: 6, nextState: {}, nextGapMedianSec: 3600, exampleIds: [1] },
      ],
      goingShort: { episodes: 0, byBand: {}, exampleIds: [] },
      myDelay: null,
      myDelayExampleIds: [],
      repairBy: null,
      repairExampleIds: [],
      starts: { me: 1, them: 1 },
      startExampleIds: [],
    };
    expect(normalizeMirror(stored)!.shortReplies[0]!.followUp).toEqual({
      samples: 0,
      available: false,
      reason: "no-labels",
    });
    // The same shape with labels keeps its measured sentence.
    const labelled = {
      ...stored,
      shortReplies: [
        { text: "嗯", n: 6, nextState: { distant: 6 }, nextGapMedianSec: 3600, exampleIds: [1] },
      ],
    };
    expect(normalizeMirror(labelled)!.shortReplies[0]!.followUp).toEqual({
      samples: 6,
      available: true,
      reason: null,
    });
  });

  it("points a short reply's examples at the user's own lines", () => {
    // The persona also says "嗯" in this fixture (distant replies). The
    // example ids used to include those turns.
    const source = rows();
    const byId = new Map(source.map((row) => [row.id, row]));
    const mirror = measureMirror(source, { personaTimeZone: "Asia/Shanghai" });
    for (const entry of mirror!.shortReplies) {
      expect(entry.exampleIds.length).toBeGreaterThan(0);
      for (const id of entry.exampleIds) {
        expect(byId.get(id)?.role).toBe("user");
      }
    }
  });

  it("counts who repairs first from the episodes", () => {
    const mirror = measureMirror(rows(), { personaTimeZone: "Asia/Shanghai" });
    expect(mirror!.repairBy).toEqual({ me: 2, them: 4 });
  });

  it("counts one opening per scene", () => {
    const labelled = rows();
    const scenes = splitScenes(labelled as never);
    const mirror = measureMirror(labelled, { personaTimeZone: "Asia/Shanghai" });
    expect(mirror!.starts.me + mirror!.starts.them).toBe(scenes.length);
  });

  it("has a delay measured with the roles swapped", () => {
    const mirror = measureMirror(rows(), { personaTimeZone: "Asia/Shanghai" });
    expect(mirror!.myDelay?.samples ?? 0).toBeGreaterThan(30);
    expect(mirror!.myDelayExampleIds.length).toBeGreaterThan(0);
  });

  it("carries an example line for every block", () => {
    const labelled = rows();
    const scenes = splitScenes(labelled as never);
    const mirror = measureMirror(labelled, { personaTimeZone: "Asia/Shanghai" });
    expect(mirror!.repairExampleIds.length).toBeGreaterThan(0);
    expect(mirror!.startExampleIds.length).toBe(scenes.length);
  });

  it("is absent when the record is too short", () => {
    expect(measureMirror(rows().slice(0, 30))).toBeNull();
  });

  /**
   * The delay line says "half within X".
   *
   * It used to round the measured median to whole minutes, so a 127 s
   * median printed "2 minutes" and claimed the half of the replies that
   * took longer than two minutes did not exist. The bound has to cover
   * the median; the page then prints exact minutes and seconds.
   */
  it("covers a measured delay instead of rounding it down", () => {
    expect(durationParts(64)).toEqual({ minutes: 1, seconds: 4 });
    expect(durationParts(127)).toEqual({ minutes: 2, seconds: 7 });
    expect(durationParts(222)).toEqual({ minutes: 3, seconds: 42 });
    // The median of an even number of gaps can be fractional; it rounds
    // up, never down, so the printed bound stays true.
    expect(durationParts(127.5)).toEqual({ minutes: 2, seconds: 8 });
    expect(durationParts(45.2)).toEqual({ minutes: 0, seconds: 46 });
    expect(durationParts(59.2)).toEqual({ minutes: 1, seconds: 0 });
    expect(durationParts(60)).toEqual({ minutes: 1, seconds: 0 });
    expect(durationParts(0)).toEqual({ minutes: 0, seconds: 0 });
  });

  it("never reaches the prompt", () => {
    const persona = {
      id: 1,
      userId: 1,
      name: "小A",
      emotionalState: "warm",
      timezone: "Asia/Shanghai",
      relationshipDesc: "恋人",
      togetherFrom: "2021-06-15",
      togetherTo: null,
      personaData: {},
      styleProfile: {
        mirror: {
          shortReplies: [{ text: "独一无二的镜子句子", n: 10, nextState: {}, nextGapMedianSec: 30, exampleIds: [] }],
          goingShort: { episodes: 1, byBand: {}, exampleIds: [] },
          myDelay: null,
          repairBy: { me: 1, them: 2 },
          starts: { me: 3, them: 4 },
        },
      },
    } as any;
    const prompt = buildSystemPrompt(persona, { locale: "zh" });
    expect(prompt).not.toContain("独一无二的镜子句子");
    expect(prompt).not.toContain("repairBy");
  });
});
