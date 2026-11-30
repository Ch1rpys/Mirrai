import { describe, expect, it } from "vitest";
import { buildXiaomanRecords } from "../server/test-fixtures/xiaoman";
import { isTextRecord } from "./records";
import { splitScenes } from "./scenes";
import {
  ADJACENT_TURN_MAX_GAP_MS,
  applyInertia,
  decayState,
  deriveAdjacentStates,
  inertiaLineForTurn,
  labelEmotionByRule,
  measureAdjacentDwell,
  measureEmotionDynamics,
  type EmotionDynamics,
  type LabelledScene,
} from "./emotion-dynamics";

function fixtureScenes(): LabelledScene[] {
  const records = buildXiaomanRecords();
  return splitScenes(
    records.map((row) => ({
      role: row.role,
      content: row.content,
      kind: row.kind,
      timestamp: row.timestamp,
      emotion: isTextRecord(row) ? row.truth.state : null,
    })),
  );
}

function syntheticDynamics(overrides: Partial<EmotionDynamics> = {}): EmotionDynamics {
  return {
    transitions: { distant: { distant: 20, happy: 1, warm: 1 } },
    dwell: { distant: { medianMin: 300, p75Min: 360, episodes: 6 } },
    modal: "warm",
    samples: 40,
    ...overrides,
  };
}

function scenesWithStates(states: string[], gapHours = 12): LabelledScene[] {
  const start = Date.parse("2022-03-01T12:00:00.000Z");
  return states.map((emotion, i) => {
    const at = new Date(start + i * gapHours * 3_600_000);
    return [
      { role: "user", emotion: null, timestamp: at, kind: "text" },
      { role: "assistant", emotion, timestamp: new Date(at.getTime() + 60_000), kind: "text" },
    ];
  });
}

describe("measuring how a mood used to move", () => {
  it("finds a distant dwell around five hours and warm as the usual state on the fixture", () => {
    const dynamics = measureEmotionDynamics(fixtureScenes());
    expect(dynamics).toBeTruthy();
    expect(dynamics!.modal).toBe("warm");
    expect(dynamics!.samples).toBeGreaterThanOrEqual(30);
    expect(dynamics!.dwell.distant).toBeTruthy();
    expect(dynamics!.dwell.distant!.medianMin).toBeGreaterThanOrEqual(270);
    expect(dynamics!.dwell.distant!.medianMin).toBeLessThanOrEqual(330);
  });

  it("returns nothing when there are only 29 transitions", () => {
    const states = Array.from({ length: 30 }, (_, i) => (i % 2 === 0 ? "warm" : "happy"));
    expect(measureEmotionDynamics(scenesWithStates(states))).toBeNull();
  });
});

describe("dwell with sparse labels (B4.3)", () => {
  function scene(emotion: string | null, at: number): LabelledScene {
    return [
      { role: "user", emotion: null, timestamp: new Date(at), kind: "text" },
      { role: "assistant", emotion, timestamp: new Date(at + 60_000), kind: "text" },
    ];
  }

  /** Thirty transitions warm<->happy, then whatever the caller adds. */
  function withTransitions(tail: LabelledScene[]): LabelledScene[] {
    const start = Date.parse("2022-03-01T12:00:00.000Z");
    const head: LabelledScene[] = Array.from({ length: 32 }, (_, i) =>
      scene(i % 2 === 0 ? "warm" : "happy", start + i * 3_600_000),
    );
    return [...head, ...tail];
  }

  it("counts a run whose two labelled lines are close together", () => {
    const start = Date.parse("2022-03-05T12:00:00.000Z");
    const tail: LabelledScene[] = [];
    for (let i = 0; i < 5; i++) {
      const at = start + i * 6 * 3_600_000;
      tail.push(scene("distant", at), scene("distant", at + 2 * 3_600_000), scene("warm", at + 4 * 3_600_000));
    }
    const dynamics = measureEmotionDynamics(withTransitions(tail));
    expect(dynamics?.dwell.distant?.episodes).toBe(5);
    // The run is measured from the first labelled negative line to the
    // labelled recovery: two hours of mood plus two more of silence.
    expect(dynamics?.dwell.distant?.medianMin).toBe(240);
  });

  it("does not let one unlabelled overnight gap become a 20-hour mood", () => {
    const start = Date.parse("2022-03-05T12:00:00.000Z");
    const tail: LabelledScene[] = [];
    for (let i = 0; i < 5; i++) {
      const at = start + i * 48 * 3_600_000;
      // Two negative labels 20 hours apart, then the recovery: the
      // gap between them is unlabelled, and used to be counted as
      // "still in that mood".
      tail.push(scene("distant", at), scene("distant", at + 20 * 3_600_000), scene("warm", at + 24 * 3_600_000));
    }
    const dynamics = measureEmotionDynamics(withTransitions(tail));
    expect(dynamics).toBeTruthy();
    /**
     * The 20-hour unlabelled gap is not a 20-hour mood: the run ends at
     * the gap, so what is counted is the four hours the second labelled
     * negative line is actually near its recovery — never the 20h hole.
     */
    expect(dynamics?.dwell.distant?.medianMin).toBeLessThanOrEqual(8 * 60);
    expect(dynamics?.dwell.distant?.medianMin).toBe(240);
  });
});

describe("reading a mood off a line's words (B4.3)", () => {
  it("reads the measured freeze words and a short period-ended line as distant", () => {
    expect(labelEmotionByRule("哦")).toBe("distant");
    expect(labelEmotionByRule("在忙")).toBe("distant");
    expect(labelEmotionByRule("知道了。")).toBe("distant");
    expect(labelEmotionByRule("不想说")).toBe("distant");
  });

  it("reads a complaint as melancholy", () => {
    expect(labelEmotionByRule("今天真烦")).toBe("melancholy");
    expect(labelEmotionByRule("我有点难受")).toBe("melancholy");
  });

  it("reads an exclamation and a laugh as positive", () => {
    expect(labelEmotionByRule("太好了！")).toBe("happy");
    expect(labelEmotionByRule("哈哈哈哈")).toBe("playful");
    expect(labelEmotionByRule("好耶！")).toBe("happy");
  });

  it("leaves a line it cannot read unknown", () => {
    expect(labelEmotionByRule("今天加班到九点")).toBeNull();
    expect(labelEmotionByRule("今天下班早，回家给你做饭。")).toBeNull();
    expect(labelEmotionByRule("")).toBeNull();
    expect(labelEmotionByRule(null)).toBeNull();
  });
});

describe("dwell from adjacent turns only (B4.3)", () => {
  function line(
    role: "user" | "assistant",
    at: number,
    emotion: string | null,
    content: string,
  ): LabelledScene[number] {
    return { role, emotion, timestamp: new Date(at), kind: "text", content };
  }

  /** Thirty transitions warm<->happy, then whatever the caller adds. */
  function withTransitions(tail: LabelledScene[]): LabelledScene[] {
    const start = Date.parse("2022-03-01T12:00:00.000Z");
    const head: LabelledScene[] = Array.from({ length: 32 }, (_, i) => [
      line("user", start + i * 3_600_000 - 60_000, null, "在吗"),
      line("assistant", start + i * 3_600_000, i % 2 === 0 ? "warm" : "happy", "早"),
    ]);
    return [...head, ...tail];
  }

  /**
   * One sulk whose labelled recovery is hours away.
   *
   * The mood is readable on two lines two minutes apart; after that the
   * record is silent for seven hours and the next labelled line is warm.
   * The old dwell calls that seven hours a mood; the adjacent dwell stops
   * at the last evidence, which is the bug that made a two-minute sulk a
   * 21.8-hour melancholy.
   */
  function sulk(at: number): LabelledScene {
    return [
      line("user", at - 60_000, null, "你怎么了"),
      line("assistant", at, "distant", "没事。"),
      line("assistant", at + 60_000, null, "哦"),
      line("assistant", at + 120_000, "distant", "在忙"),
      line("assistant", at + 90 * 60_000, null, "今天加班到九点"),
      line("assistant", at + 7 * 3_600_000, "warm", "今天天不错"),
    ];
  }

  it("does not turn the silence after the evidence into a seven-hour mood", () => {
    const start = Date.parse("2022-03-05T12:00:00.000Z");
    const tail = Array.from({ length: 6 }, (_, i) => sulk(start + i * 30 * 3_600_000));
    const scenes = withTransitions(tail);

    const dynamics = measureEmotionDynamics(scenes)!;
    // The old number: first distant label to the next differently-labelled
    // line, with the 7-hour unlabelled silence counted as "still distant".
    expect(dynamics.dwell.distant!.episodes).toBe(6);
    expect(dynamics.dwell.distant!.medianMin).toBeGreaterThan(400);

    const adjacent = measureAdjacentDwell(scenes);
    expect(adjacent.distant!.episodes).toBe(6);
    expect(adjacent.distant!.medianMin).toBe(2);
    expect(adjacent.distant!.p25Min).toBe(2);
    expect(adjacent.distant!.p75Min).toBe(2);
    expect(dynamics.adjacentDwell?.distant?.medianMin).toBe(2);
  });

  it("carries a state to the next unlabelled turn only inside the gap bound", () => {
    const at = Date.parse("2022-06-01T12:00:00.000Z");
    const within = deriveAdjacentStates([
      [
        line("assistant", at, "distant", "没事。"),
        line("assistant", at + 29 * 60_000, null, "今天加班到九点"),
      ],
    ]);
    expect(within[1]).toMatchObject({ state: "distant", source: "inherited" });

    const beyond = deriveAdjacentStates([
      [
        line("assistant", at, "distant", "没事。"),
        line("assistant", at + ADJACENT_TURN_MAX_GAP_MS + 60_000, null, "今天加班到九点"),
      ],
    ]);
    expect(beyond[1]).toBeNull();
  });

  it("does not let one inherited line hand the state on a second time", () => {
    const at = Date.parse("2022-06-02T12:00:00.000Z");
    const sequence = deriveAdjacentStates([
      [
        line("assistant", at, "distant", "没事。"),
        line("assistant", at + 5 * 60_000, null, "今天加班到九点"),
        line("assistant", at + 10 * 60_000, null, "晚点再说"),
      ],
    ]);
    expect(sequence[1]).toMatchObject({ source: "inherited" });
    expect(sequence[2]).toBeNull();
  });

  it("fills an unlabelled turn from its own words before any stale state", () => {
    const at = Date.parse("2022-06-03T12:00:00.000Z");
    const sequence = deriveAdjacentStates([
      [
        line("assistant", at, "distant", "没事。"),
        line("assistant", at + 10 * 60_000, null, "烦死了"),
      ],
    ]);
    // The line says melancholy itself; only a stored label is carried
    // forward, and this turn is read from the words.
    expect(sequence[1]).toMatchObject({ state: "melancholy", source: "rule" });
  });

  it("can be measured without the rule fallback, keeping only labels", () => {
    const at = Date.parse("2022-06-04T12:00:00.000Z");
    const scenes: LabelledScene[] = [
      [
        line("assistant", at, "distant", "没事。"),
        line("assistant", at + ADJACENT_TURN_MAX_GAP_MS + 60_000, null, "行吧。"),
      ],
    ];
    expect(deriveAdjacentStates(scenes)[1]).toMatchObject({ state: "distant", source: "rule" });
    expect(deriveAdjacentStates(scenes, { ruleFallback: false })[1]).toBeNull();
  });

  it("counts a state change between adjacent turns as a transition", () => {
    const start = Date.parse("2022-03-01T12:00:00.000Z");
    const head: LabelledScene[] = Array.from({ length: 32 }, (_, i) => [
      line("assistant", start + i * 12 * 3_600_000, i % 2 === 0 ? "warm" : "happy", "早"),
    ]);
    const at = start + 32 * 12 * 3_600_000;
    const tail: LabelledScene[] = [
      [
        line("assistant", at, "distant", "没事。"),
        line("assistant", at + 5 * 60_000, "warm", "嗯"),
      ],
    ];
    const dynamics = measureEmotionDynamics([...head, ...tail])!;
    expect(dynamics.adjacentTransitions?.distant?.warm).toBe(1);
  });
});

describe("the inertia line the prompt will carry (B4.3)", () => {
  it("names the state and how long it has lasted", () => {
    const line = inertiaLineForTurn({ state: "distant", sinceMin: 40 });
    expect(line).toContain("上一轮你的状态是 distant");
    expect(line).toContain("40 分钟");
    expect(line).toContain("还没缓过来");
  });

  it("formats just-now, minutes and hours", () => {
    expect(inertiaLineForTurn({ state: "melancholy", sinceMin: 0.2 })).toContain("刚刚");
    expect(inertiaLineForTurn({ state: "melancholy", sinceMin: 90 })).toContain("1 小时 30 分钟");
    expect(inertiaLineForTurn({ state: "melancholy", sinceMin: 120 })).toContain("2 小时");
  });

  it("softens the line once the measured mood usually fades", () => {
    const dynamics = syntheticDynamics();
    const faded = inertiaLineForTurn({ state: "distant", sinceMin: 400, dynamics })!;
    expect(faded).toContain("5 小时");
    expect(faded).not.toContain("还没缓过来");
    const early = inertiaLineForTurn({ state: "distant", sinceMin: 40, dynamics })!;
    expect(early).toContain("还没缓过来");
  });

  it("prefers the adjacent dwell over the old scene-level one", () => {
    const dynamics: EmotionDynamics = {
      ...syntheticDynamics(),
      adjacentDwell: {
        distant: { medianMin: 5, p25Min: 2, p75Min: 9, episodes: 9 },
      },
    };
    const line = inertiaLineForTurn({ state: "distant", sinceMin: 40, dynamics })!;
    expect(line).toContain("5 分钟");
    expect(line).not.toContain("300 分钟");
  });

  it("writes in the persona's language", () => {
    const line = inertiaLineForTurn({ state: "distant", sinceMin: 40, locale: "en" })!;
    expect(line).toContain("you may not have recovered");
    expect(line).toContain("40 minutes");
  });

  it("says nothing for a state with no negative inertia", () => {
    expect(inertiaLineForTurn({ state: "happy", sinceMin: 40 })).toBeNull();
    expect(inertiaLineForTurn({ state: "warm", sinceMin: 40 })).toBeNull();
    expect(inertiaLineForTurn({ state: "", sinceMin: 40 })).toBeNull();
    expect(inertiaLineForTurn({ state: "distant", sinceMin: Number.NaN })).toBeNull();
  });
});

describe("holding a negative state", () => {
  it("keeps distant when it has only lasted 30 minutes and the recovery is rare", () => {
    const applied = applyInertia({
      current: "distant",
      proposed: "happy",
      sinceMin: 30,
      userAct: "other",
      dynamics: syntheticDynamics(),
    });
    expect(applied).toEqual({ state: "distant", kept: true, reason: "inertia" });
  });

  it("lets a repair through when they used to accept it", () => {
    const applied = applyInertia({
      current: "distant",
      proposed: "happy",
      sinceMin: 30,
      userAct: "repair",
      dynamics: syntheticDynamics(),
      repairAcceptRate: 0.3,
    });
    expect(applied.state).toBe("happy");
    expect(applied.kept).toBe(false);
  });

  it("decays distant after 400 minutes and leaves it at 100", () => {
    const dynamics = syntheticDynamics();
    expect(decayState({ current: "distant", sinceMin: 400, dynamics })).toBe("warm");
    expect(decayState({ current: "distant", sinceMin: 100, dynamics })).toBe("distant");
  });

  it("uses the adjacent dwell when the profile has one", () => {
    const dynamics: EmotionDynamics = {
      ...syntheticDynamics(),
      adjacentDwell: { distant: { medianMin: 5, p25Min: 2, p75Min: 9, episodes: 9 } },
    };
    // 100 minutes is past the adjacent p75, while the old p75 is 360.
    expect(decayState({ current: "distant", sinceMin: 100, dynamics })).toBe("warm");
    // At 30 minutes the adjacent median/2 has passed, so the proposed
    // state is allowed even though the old median would have held it.
    expect(
      applyInertia({
        current: "distant",
        proposed: "happy",
        sinceMin: 30,
        userAct: "other",
        dynamics,
      }),
    ).toEqual({ state: "happy", kept: false });
  });

  it("uses the adjacent transitions when the profile has one", () => {
    const dynamics: EmotionDynamics = {
      ...syntheticDynamics(),
      dwell: { distant: { medianMin: 300, p75Min: 360, episodes: 6 } },
      transitions: { distant: { happy: 20 } },
      adjacentDwell: { distant: { medianMin: 300, p25Min: 200, p75Min: 400, episodes: 9 } },
      adjacentTransitions: { distant: { warm: 20 } },
    };
    // The turn-level matrix says happy never followed distant; hold it.
    expect(
      applyInertia({
        current: "distant",
        proposed: "happy",
        sinceMin: 30,
        userAct: "other",
        dynamics,
      }),
    ).toEqual({ state: "distant", kept: true, reason: "inertia" });
    expect(
      applyInertia({
        current: "distant",
        proposed: "warm",
        sinceMin: 30,
        userAct: "other",
        dynamics,
      }),
    ).toEqual({ state: "warm", kept: false });
  });
});
