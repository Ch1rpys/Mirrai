import { describe, expect, it } from "vitest";
import { buildXiaomanRecords } from "../test-fixtures/xiaoman";
import { isTextRecord } from "@shared/records";
import { splitScenes } from "@shared/scenes";
import {
  groupConflictTriggers,
  mineConflictEpisodes,
  mineConflicts,
  normalizeConflictProfile,
  pickConflictDuration,
  shouldForceRepair,
  type ConflictLine,
  type ConflictProfile,
} from "@shared/conflicts";

function fixtureScenes(): ConflictLine[][] {
  const records = buildXiaomanRecords();
  return splitScenes(
    records.map((row) => ({
      role: row.role,
      content: row.content,
      kind: row.kind,
      timestamp: row.timestamp,
      emotion: isTextRecord(row) ? row.truth.state : null,
      act: row.truth.userAct ?? row.truth.act ?? null,
      id: row.id,
    })),
  );
}

function syntheticProfile(overrides: Partial<ConflictProfile> = {}): ConflictProfile {
  return {
    episodes: 6,
    durationMin: { median: 300, p25: 240, p75: 360, all: [180, 240, 300, 300, 360, 480] },
    repairBy: { them: 4, me: 2 },
    repairAcceptRate: 1,
    repairLines: ["好啦 不气了"],
    coldLines: ["哦。", "随便。"],
    ...overrides,
  };
}

function twoFights(): ConflictLine[][] {
  const start = Date.parse("2022-03-01T04:00:00.000Z");
  const hours = [3, 4];
  return hours.map((h, i) => {
    const t0 = start + i * 10 * 3_600_000;
    return [
      { role: "user", content: "嗯", timestamp: new Date(t0), kind: "text", emotion: null, act: "acknowledge" },
      {
        role: "assistant",
        content: "就嗯？",
        timestamp: new Date(t0 + 60_000),
        kind: "text",
        emotion: "distant",
      },
      {
        role: "assistant",
        content: "好啦 不气了",
        timestamp: new Date(t0 + 60_000 + h * 3_600_000),
        kind: "text",
        emotion: "warm",
      },
    ];
  });
}

describe("mining the fights that used to go quiet", () => {
  it("finds the six designed fights on the fixture", () => {
    const profile = mineConflicts(fixtureScenes());
    expect(profile).toBeTruthy();
    expect(profile!.episodes).toBe(6);
    const expected = [180, 240, 300, 300, 360, 480];
    expect(profile!.durationMin.all).toHaveLength(6);
    for (let i = 0; i < 6; i++) {
      expect(Math.abs(profile!.durationMin.all[i]! - expected[i]!)).toBeLessThanOrEqual(10);
    }
    expect(profile!.repairBy).toEqual({ them: 4, me: 2 });
    expect(profile!.repairLines).toContain("好啦 不气了");
    expect(profile!.coldLines.length).toBeGreaterThan(0);
    expect(profile!.coldLines.every((line) => /。$/.test(line))).toBe(true);
    const triggers = groupConflictTriggers(mineConflictEpisodes(fixtureScenes()));
    expect(triggers).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          userAct: "acknowledge",
          n: 6,
        }),
      ]),
    );
    const ack = triggers.find((row) => row.userAct === "acknowledge");
    expect(ack?.examples.every((example) => example.text === "嗯")).toBe(true);
  });

  it("does not call a tired evening a fight when no word says so (B4.4)", () => {
    /**
     * The real records had eight "conflicts" for one persona, all of
     * them work or game complaints: a continuous negative mood is not a
     * fight with the other person. The words have to say so.
     */
    const base = Date.parse("2022-03-01T12:00:00.000Z");
    const scenes: ConflictLine[][] = [
      [
        { role: "user", content: "今天加班累死了", timestamp: new Date(base), kind: "text", emotion: null },
        { role: "assistant", content: "哦。", timestamp: new Date(base + 60_000), kind: "text", emotion: "distant" },
        { role: "assistant", content: "早呀", timestamp: new Date(base + 3 * 3_600_000), kind: "text", emotion: "warm" },
      ],
    ];
    const episodes = mineConflictEpisodes(scenes);
    expect(episodes).toEqual([]);
  });

  it("keeps the episode but drops a greeting as the repair line (B4.4)", () => {
    /**
     * Intentional spec change with the three-signal definition (B4.4):
     * a fight now needs at least two negative replies, so this fixture
     * gives the stretch its second cold line. The property asserted here
     * is unchanged: a greeting after the longest silence is not recorded
     * as the repair line.
     */
    const base = Date.parse("2022-03-01T12:00:00.000Z");
    const scenes: ConflictLine[][] = [
      [
        { role: "user", content: "你是不是生气了", timestamp: new Date(base), kind: "text", emotion: null },
        { role: "assistant", content: "哦。", timestamp: new Date(base + 60_000), kind: "text", emotion: "distant" },
        { role: "assistant", content: "嗯。", timestamp: new Date(base + 120_000), kind: "text", emotion: "distant" },
        { role: "assistant", content: "早呀", timestamp: new Date(base + 3 * 3_600_000), kind: "text", emotion: "warm" },
      ],
    ];
    const episodes = mineConflictEpisodes(scenes);
    expect(episodes).toHaveLength(1);
    expect(episodes[0]!.repairBy).toBe("them");
    expect(episodes[0]!.repairLine).toBeUndefined();
  });

  it("rejects a conflict-worded stretch without a silence jump (three-signal episode)", () => {
    /**
     * A mood is not a fight and a fight goes quiet. The words alone do
     * not make an episode: without a silence inside the stretch it is
     * two annoyed replies in a row, not a cold war.
     */
    const base = Date.parse("2022-03-01T12:00:00.000Z");
    const scenes: ConflictLine[][] = [
      [
        { role: "user", content: "你是不是又生气了", timestamp: new Date(base), kind: "text", emotion: null },
        { role: "assistant", content: "哦", timestamp: new Date(base + 60_000), kind: "text", emotion: "distant" },
        { role: "user", content: "说话啊", timestamp: new Date(base + 5 * 60_000), kind: "text", emotion: null },
        { role: "assistant", content: "嗯", timestamp: new Date(base + 10 * 60_000), kind: "text", emotion: "distant" },
        { role: "user", content: "那我先睡了", timestamp: new Date(base + 15 * 60_000), kind: "text", emotion: null },
        { role: "assistant", content: "睡吧", timestamp: new Date(base + 20 * 60_000), kind: "text", emotion: "warm" },
      ],
    ];
    expect(mineConflictEpisodes(scenes)).toEqual([]);
  });

  it("rejects a conflict-worded stretch without a short reply (three-signal episode)", () => {
    /**
     * The records freeze in one or two characters:「哦」「在忙」. A
     * stretch whose replies are all long is a conversation about
     * something heavy, not the wordless cold of a designed cycle.
     */
    const base = Date.parse("2022-03-01T12:00:00.000Z");
    const scenes: ConflictLine[][] = [
      [
        {
          role: "user",
          content: "你是不是生气了 我们谈谈",
          timestamp: new Date(base),
          kind: "text",
          emotion: null,
        },
        {
          role: "assistant",
          content: "我有点累 不想说话",
          timestamp: new Date(base + 10 * 60_000),
          kind: "text",
          emotion: "distant",
        },
        { role: "user", content: "那你说清楚", timestamp: new Date(base + 20 * 60_000), kind: "text", emotion: null },
        {
          role: "assistant",
          content: "明天再说吧 我先睡了",
          timestamp: new Date(base + 130 * 60_000),
          kind: "text",
          emotion: "distant",
        },
        { role: "user", content: "好吧", timestamp: new Date(base + 140 * 60_000), kind: "text", emotion: null },
        {
          role: "assistant",
          content: "早呀",
          timestamp: new Date(base + 370 * 60_000),
          kind: "text",
          emotion: "warm",
        },
      ],
    ];
    expect(mineConflictEpisodes(scenes)).toEqual([]);
  });

  it("rejects a single cold line as a mood, not a fight (three-signal episode)", () => {
    /**
     * One distant reply after a conflict word is the mood of a moment.
     * A fight needs at least two consecutive negative replies.
     */
    const base = Date.parse("2022-03-01T12:00:00.000Z");
    const scenes: ConflictLine[][] = [
      [
        { role: "user", content: "你是不是生气了", timestamp: new Date(base), kind: "text", emotion: null },
        { role: "assistant", content: "哦", timestamp: new Date(base + 60_000), kind: "text", emotion: "distant" },
        { role: "user", content: "早点睡", timestamp: new Date(base + 5 * 60_000), kind: "text", emotion: null },
        {
          role: "assistant",
          content: "早呀",
          timestamp: new Date(base + 5 * 3_600_000),
          kind: "text",
          emotion: "warm",
        },
      ],
    ];
    expect(mineConflictEpisodes(scenes)).toEqual([]);
  });

  it("keeps a fight that shows all three signals (three-signal episode)", () => {
    const base = Date.parse("2022-03-01T12:00:00.000Z");
    const scenes: ConflictLine[][] = [
      [
        { role: "user", content: "你是不是生气了 我提了相亲的事", timestamp: new Date(base), kind: "text", emotion: null },
        { role: "assistant", content: "哦", timestamp: new Date(base + 60_000), kind: "text", emotion: "distant" },
        { role: "user", content: "你说话啊", timestamp: new Date(base + 10 * 60_000), kind: "text", emotion: null },
        {
          role: "assistant",
          content: "在忙",
          timestamp: new Date(base + 2 * 3_600_000),
          kind: "text",
          emotion: "distant",
        },
        { role: "user", content: "忙什么", timestamp: new Date(base + 130 * 60_000), kind: "text", emotion: null },
        {
          role: "assistant",
          content: "随便你",
          timestamp: new Date(base + 3 * 3_600_000),
          kind: "text",
          emotion: "distant",
        },
        { role: "user", content: "对不起", timestamp: new Date(base + 4 * 3_600_000), kind: "text", emotion: null },
        {
          role: "assistant",
          content: "我错了 别气了",
          timestamp: new Date(base + 5 * 3_600_000),
          kind: "text",
          emotion: "warm",
        },
      ],
    ];
    const episodes = mineConflictEpisodes(scenes);
    expect(episodes).toHaveLength(1);
    expect(episodes[0]!.to).toBe("distant");
    expect(episodes[0]!.coldShortLines).toEqual(["哦", "在忙", "随便你"]);
    expect(episodes[0]!.repairLine).toBe("我错了 别气了");
  });

  it("picks an apology line, not a greeting, as the repair line (B4.4)", () => {
    const base = Date.parse("2022-03-01T12:00:00.000Z");
    const scenes: ConflictLine[][] = [
      [
        {
          role: "user",
          content: "你是不是又生气了 我提了相亲的事",
          timestamp: new Date(base),
          kind: "text",
          emotion: null,
        },
        { role: "assistant", content: "哦", timestamp: new Date(base + 60_000), kind: "text", emotion: "distant" },
        { role: "assistant", content: "嗯", timestamp: new Date(base + 5 * 60_000), kind: "text", emotion: "distant" },
        { role: "user", content: "那你早点休息", timestamp: new Date(base + 60 * 60_000), kind: "text", emotion: null },
        {
          role: "assistant",
          content: "早呀",
          timestamp: new Date(base + 4 * 3_600_000),
          kind: "text",
          emotion: "warm",
        },
        {
          role: "assistant",
          content: "对不起 昨天不该那样",
          timestamp: new Date(base + 5 * 3_600_000),
          kind: "text",
          emotion: "warm",
        },
      ],
    ];
    const episodes = mineConflictEpisodes(scenes);
    expect(episodes).toHaveLength(1);
    expect(episodes[0]!.repairBy).toBe("them");
    expect(episodes[0]!.repairLine).toBe("对不起 昨天不该那样");
    expect(episodes[0]!.repairLine).not.toBe("早呀");
  });

  it("normalizes a conflict profile stored before the three-signal fields (backward compat)", () => {
    /**
     * The three-signal gate changes what the miner accepts, not the
     * shape of the stored profile: a profile written by an older build
     * (no `coldShortLines`) has to keep loading unchanged.
     */
    const old = {
      episodes: 4,
      durationMin: { median: 300, p25: 240, p75: 360, all: [180, 240, 360, 480] },
      repairBy: { them: 3, me: 1 },
      repairAcceptRate: 1,
      repairLines: ["好啦 不气了"],
      coldLines: ["哦。", "随便。"],
    };
    const normalized = normalizeConflictProfile(JSON.parse(JSON.stringify(old)));
    expect(normalized).toBeTruthy();
    expect(normalized!.episodes).toBe(4);
    expect(normalized!.durationMin.median).toBe(300);
    expect(normalized!.repairBy).toEqual({ them: 3, me: 1 });
    expect(normalized!.repairLines).toEqual(["好啦 不气了"]);
    expect(normalized!.coldLines).toEqual(["哦。", "随便。"]);
    expect(normalized!.coldShortLines).toBeUndefined();
    expect(normalizeConflictProfile(JSON.parse(JSON.stringify(normalized)))).toEqual(normalized);
  });

  it("keeps the one-to-three character freeze words of a fight (B4.5)", () => {
    /**
     * The prompt's `coldLines` are whole sentences that end in a period,
     * so the actual answer to a landmine —「哦」— was never measured. The
     * same stretch is read a second time for those words; a flare such
     * as「就嗯？」has punctuation and stays out.
     */
    const base = Date.parse("2022-03-01T12:00:00.000Z");
    const scenes: ConflictLine[][] = [
      [
        {
          role: "user",
          content: "你是不是又生气了 我提了相亲的事",
          timestamp: new Date(base),
          kind: "text",
          emotion: null,
        },
        { role: "assistant", content: "哦", timestamp: new Date(base + 60_000), kind: "text", emotion: "distant" },
        { role: "assistant", content: "就嗯？", timestamp: new Date(base + 120_000), kind: "text", emotion: "distant" },
        {
          role: "assistant",
          content: "在忙",
          timestamp: new Date(base + 2 * 3_600_000),
          kind: "text",
          emotion: "distant",
        },
        {
          role: "assistant",
          content: "我错了 别生气",
          timestamp: new Date(base + 5 * 3_600_000),
          kind: "text",
          emotion: "warm",
        },
      ],
    ];
    const episodes = mineConflictEpisodes(scenes);
    expect(episodes).toHaveLength(1);
    expect(episodes[0]!.coldLines).toEqual([]);
    expect(episodes[0]!.coldShortLines).toEqual(["哦", "在忙"]);
  });

  it("normalizes stored freeze words and drops punctuation from them (B4.5)", () => {
    const profile = normalizeConflictProfile({
      ...syntheticProfile(),
      coldShortLines: ["哦", "就嗯？", "在忙", "", "随便"],
    });
    expect(profile!.coldShortLines).toEqual(["哦", "在忙", "随便"]);
    expect(normalizeConflictProfile(syntheticProfile())!.coldShortLines).toBeUndefined();
  });

  it("returns nothing when there are only two fights", () => {
    expect(mineConflicts(twoFights())).toBeNull();
  });

  it("picks the same duration twice from the same seed", () => {
    const profile = syntheticProfile();
    const first = pickConflictDuration(profile.durationMin.all, () => 0.1);
    const second = pickConflictDuration(profile.durationMin.all, () => 0.1);
    expect(first).toBe(second);
  });

  it("does not read a day of venting about a third party as a fight (B4.4 round 7)", () => {
    /**
     * The one false positive that survived the three-signal definition on
     * the real records (2025-07-29): the user vents about work and about
     * the cat, TA answers in three characters and goes quiet for hours,
     * and the user opens the way back. The shape is a fight — two
     * negative replies, a silence, short replies — but the complaint
     * words point at a third party, never at the two of them:
     * 「煤球刚才把我杯子打翻了，气死我了」. A venting day is not a
     * fight, and the evidence gate has to say so.
     */
    const base = Date.parse("2025-07-29T02:12:08.000Z");
    const at = (min: number) => new Date(base + Math.round(min * 60_000));
    const scenes: ConflictLine[][] = [
      [
        {
          role: "user",
          content:
            "三件事：1)王总又改方案了；2)下午三点还要碰客户；3)我午饭还没吃，你们公司今天几点下班",
          timestamp: at(0),
          kind: "text",
          emotion: null,
        },
        { role: "assistant", content: "知道了", timestamp: at(15), kind: "text", emotion: "distant" },
        { role: "assistant", content: "下午再说", timestamp: at(15.5), kind: "text", emotion: "distant" },
        {
          role: "user",
          content: "我先去楼下买饭，今天真的忙疯了",
          timestamp: at(111),
          kind: "text",
          emotion: null,
        },
        {
          role: "user",
          content: "煤球刚才把我杯子打翻了，气死我了",
          timestamp: at(112),
          kind: "text",
          emotion: null,
        },
        { role: "assistant", content: "吃过了", timestamp: at(328), kind: "text", emotion: "distant" },
        {
          role: "assistant",
          content: "晚上可能会加班",
          timestamp: at(329),
          kind: "text",
          emotion: "distant",
        },
        {
          role: "user",
          content: "刚结束客户沟通，方案又推翻重做，我今天不想看电脑了",
          timestamp: at(665),
          kind: "text",
          emotion: null,
        },
        { role: "assistant", content: "在看需求", timestamp: at(1416), kind: "text", emotion: "warm" },
      ],
    ];
    expect(mineConflictEpisodes(scenes)).toEqual([]);
  });

  it("does not read a scolding at work as a fight between the two of them (B4.4 round 7)", () => {
    /**
     * An accusation word is not enough either when its subject is a third
     * party:「王总当着全组骂我」 is about a boss, not about the couple.
     * The same shape as the 2025-07-29 family, with a word from the
     * relationship vocabulary — the venting suppression has to catch it.
     */
    const base = Date.parse("2025-03-20T12:00:00.000Z");
    const at = (min: number) => new Date(base + Math.round(min * 60_000));
    const scenes: ConflictLine[][] = [
      [
        {
          role: "user",
          content: "今天王总当着全组骂我，我真的服了",
          timestamp: at(0),
          kind: "text",
          emotion: null,
        },
        { role: "assistant", content: "哦", timestamp: at(1), kind: "text", emotion: "distant" },
        { role: "assistant", content: "嗯", timestamp: at(61), kind: "text", emotion: "distant" },
        { role: "user", content: "算了 不想说了", timestamp: at(70), kind: "text", emotion: null },
        { role: "assistant", content: "早点睡", timestamp: at(180), kind: "text", emotion: "warm" },
      ],
    ];
    expect(mineConflictEpisodes(scenes)).toEqual([]);
  });

  it("does not read a generic bad mood as a fight (B4.4 round 7)", () => {
    /**
     * 气死/生气 also describe a day, a deadline, a game. Without a line
     * that points at the other person they are a mood, not evidence of a
     * conflict between the two of them.
     */
    const base = Date.parse("2025-04-02T12:00:00.000Z");
    const at = (min: number) => new Date(base + Math.round(min * 60_000));
    const scenes: ConflictLine[][] = [
      [
        {
          role: "user",
          content: "我真是气死了 烦死了",
          timestamp: at(0),
          kind: "text",
          emotion: null,
        },
        { role: "assistant", content: "嗯", timestamp: at(1), kind: "text", emotion: "distant" },
        { role: "assistant", content: "知道了", timestamp: at(121), kind: "text", emotion: "distant" },
        { role: "user", content: "算了 睡吧", timestamp: at(130), kind: "text", emotion: null },
        { role: "assistant", content: "晚安", timestamp: at(300), kind: "text", emotion: "warm" },
      ],
    ];
    expect(mineConflictEpisodes(scenes)).toEqual([]);
  });

  it("keeps a fight whose words point at the two of them (B4.4 round 7)", () => {
    /**
     * The guard on the other side: a fight with a relationship word
     * (「不理我」), second-person lines, a silence and short replies is
     * still an episode. The interpersonal gate must narrow the evidence,
     * not reject real fights.
     */
    const base = Date.parse("2025-03-01T12:00:00.000Z");
    const at = (min: number) => new Date(base + Math.round(min * 60_000));
    const scenes: ConflictLine[][] = [
      [
        {
          role: "user",
          content: "你今天怎么一直不理我",
          timestamp: at(0),
          kind: "text",
          emotion: null,
        },
        { role: "assistant", content: "哦", timestamp: at(1), kind: "text", emotion: "distant" },
        { role: "user", content: "你说话啊", timestamp: at(10), kind: "text", emotion: null },
        { role: "assistant", content: "在忙", timestamp: at(121), kind: "text", emotion: "distant" },
        { role: "user", content: "你是不是生气了", timestamp: at(130), kind: "text", emotion: null },
        { role: "assistant", content: "随便你", timestamp: at(181), kind: "text", emotion: "distant" },
        { role: "user", content: "对不起", timestamp: at(240), kind: "text", emotion: null },
        {
          role: "assistant",
          content: "我错了 别生气了",
          timestamp: at(300),
          kind: "text",
          emotion: "warm",
        },
      ],
    ];
    const episodes = mineConflictEpisodes(scenes);
    expect(episodes).toHaveLength(1);
    expect(episodes[0]!.to).toBe("distant");
    expect(episodes[0]!.coldShortLines).toEqual(["哦", "在忙", "随便你"]);
    expect(episodes[0]!.repairLine).toBe("我错了 别生气了");
  });

  it("counts a mood word when the line next to it points at the other person (B4.4 round 7)", () => {
    /**
     * The gate allows a nearby line to be the pointer: 「我有点生气」 is a
     * mood word on its own, but the line after it addresses the other
     * person (「你都不回我消息」), so this stretch is a fight, not a bad
     * day.
     */
    const base = Date.parse("2025-05-01T12:00:00.000Z");
    const at = (min: number) => new Date(base + Math.round(min * 60_000));
    const scenes: ConflictLine[][] = [
      [
        { role: "user", content: "我有点生气", timestamp: at(0), kind: "text", emotion: null },
        {
          role: "user",
          content: "你都不回我消息",
          timestamp: at(2),
          kind: "text",
          emotion: null,
        },
        { role: "assistant", content: "哦", timestamp: at(3), kind: "text", emotion: "distant" },
        { role: "assistant", content: "在忙", timestamp: at(125), kind: "text", emotion: "distant" },
        {
          role: "user",
          content: "你是不是觉得我无理取闹",
          timestamp: at(130),
          kind: "text",
          emotion: null,
        },
        { role: "assistant", content: "随你", timestamp: at(300), kind: "text", emotion: "warm" },
      ],
    ];
    expect(mineConflictEpisodes(scenes)).toHaveLength(1);
  });

  it("forces a repair after every designed freeze and not after one hour", () => {
    const profile = syntheticProfile();
    expect(
      shouldForceRepair({
        state: "distant",
        sinceMin: 9 * 60,
        profile,
        random: () => 0.99,
      }),
    ).toBe(true);
    expect(
      shouldForceRepair({
        state: "distant",
        sinceMin: 60,
        profile,
        random: () => 0,
      }),
    ).toBe(false);
  });
});
