import { describe, expect, it } from "vitest";
import {
  countSelfStarts,
  countSilentStarts,
  isRelatedOpening,
  measureInSession,
  measureInSessionFromScenes,
  normalizeInSession,
  pickInSessionFact,
  type InSessionLine,
} from "./in-session";
import { normalizeLifeEvents } from "./life-events";

function turn(role: "user" | "assistant", content: string): InSessionLine[] {
  return [{ role, content, kind: "text" }];
}

const T0 = Date.parse("2026-03-01T12:00:00+08:00");

function minutes(value: number): Date {
  return new Date(T0 + value * 60_000);
}

function line(
  role: "user" | "assistant",
  content: string,
  atMinutes: number,
  extra: Partial<InSessionLine> = {},
): InSessionLine {
  return { role, content, kind: "text", timestamp: minutes(atMinutes), ...extra };
}

describe("starting a topic in the middle of a chat", () => {
  it("counts 30 self-starts in 200 mid-scene turns as 0.15", () => {
    const turns: InSessionLine[][] = [
      turn("user", "在吗"),
      turn("assistant", "在"),
    ];
    for (let i = 0; i < 200; i++) {
      if (i < 30) {
        turns.push(turn("user", "今天天气不错"));
        const a = String.fromCodePoint(0x4e00 + i * 20);
        const b = String.fromCodePoint(0x4e00 + i * 20 + 1);
        turns.push(turn("assistant", a + b));
      } else {
        turns.push(turn("user", "吃饭了吗？"));
        turns.push(turn("assistant", "吃了"));
      }
    }
    const measured = measureInSession(turns);
    // The old measure is unchanged; with no timestamps the new silent-start
    // measurement reports nothing rather than inventing a clock.
    expect(measured).toMatchObject({
      samples: 200,
      selfStartRate: 0.15,
      silentStarts: 0,
      relatedStarts: 0,
      relatedRate: null,
    });
  });

  it("does not count a turn without words as a chance", () => {
    const voiceOnly: InSessionLine[][] = [
      turn("user", "在吗"),
      turn("assistant", "在"),
      turn("user", "今天怎么样"),
      [{ role: "assistant", content: "[voice:12]", kind: "voice" }],
    ];
    expect(countSelfStarts(voiceOnly)).toEqual({ samples: 0, selfStarts: 0 });

    const stickerFromThem: InSessionLine[][] = [
      turn("user", "在吗"),
      turn("assistant", "在"),
      [{ role: "user", content: "[sticker:狗狗探头]", kind: "sticker" }],
      turn("assistant", "哈哈"),
    ];
    // The reply has words, so it is a chance; the previous turn has none,
    // so it cannot be judged a topic of their own.
    expect(countSelfStarts(stickerFromThem)).toEqual({ samples: 1, selfStarts: 0 });
  });

  it("picks an open loop before an in-progress life event", () => {
    const events = normalizeLifeEvents([
      {
        id: "life-1",
        kind: "life",
        title: "下周答辩",
        detail: "下周要答辩",
        source: "manual",
        verified: true,
        closed: false,
      },
      {
        id: "loop-1",
        kind: "open_loop",
        title: "伞",
        detail: "记得带伞",
        source: "manual",
        verified: true,
        closed: false,
      },
    ]);
    expect(pickInSessionFact(events)).toBe("记得带伞");
  });

  it("picks the current routine when nothing else is open", () => {
    const events = normalizeLifeEvents([
      {
        id: "r1",
        kind: "routine",
        title: "周三下午上课",
        source: "auto",
        verified: true,
        closed: false,
        schedule: { weekdays: [3], startHour: 14, endHour: 16 },
      },
    ]);
    expect(pickInSessionFact(events, new Date("2026-11-18T07:00:00Z"), "Asia/Shanghai")).toBe("周三下午上课");
    expect(pickInSessionFact(events, new Date("2026-11-19T07:00:00Z"), "Asia/Shanghai")).toBeNull();
  });
});

describe("silent restart after five minutes", () => {
  it("counts a spoken-first turn after a long gap and whether it holds the topic", () => {
    const turns: InSessionLine[][] = [
      [line("user", "周末去爬山吗", 0)],
      [line("assistant", "好，几点出发", 2)],
      [line("user", "八点，我查了天气", 10)],
      // 11 minutes after the user's last line: their own words, back on topic.
      [line("assistant", "爬山记得带水", 21)],
      [line("user", "我今晚加班", 30)],
      // 12 minutes later they open a topic the previous turns never mention.
      [line("assistant", "楼下新开了家面馆", 42)],
    ];
    expect(countSilentStarts(turns)).toEqual({ silentStarts: 2, relatedStarts: 1 });
  });

  it("requires more than five minutes, not five", () => {
    const exactlyFive: InSessionLine[][] = [
      [line("user", "今天很忙", 0)],
      [line("assistant", "还行", 5)],
    ];
    expect(countSilentStarts(exactlyFive)).toEqual({ silentStarts: 0, relatedStarts: 0 });

    const justOver: InSessionLine[][] = [
      [line("user", "今天很忙", 0)],
      [line("assistant", "还行", 5.02)],
    ];
    expect(countSilentStarts(justOver)).toEqual({ silentStarts: 1, relatedStarts: 0 });
  });

  it("measures from the last line of a burst, not its first", () => {
    const burst: InSessionLine[][] = [
      [line("user", "我刚才在开会", 0), line("user", "手机没电了", 1)],
      // 6 minutes after the second line, 7 after the first: still silent.
      [line("assistant", "没事", 7)],
    ];
    expect(countSilentStarts(burst)).toEqual({ silentStarts: 1, relatedStarts: 0 });
  });

  it("does not count an opening that is only a sticker or a voice note", () => {
    const mediaOnly: InSessionLine[][] = [
      [line("user", "睡了吗", 0)],
      [{ role: "assistant", content: "[sticker:狗狗探头]", kind: "sticker", timestamp: minutes(9) }],
      [line("user", "嗯", 10)],
      [{ role: "assistant", content: "[voice:3]", kind: "voice", timestamp: minutes(20) }],
    ];
    expect(countSilentStarts(mediaOnly)).toEqual({ silentStarts: 0, relatedStarts: 0 });
  });

  it("counts the gap from a media message and reads the first words of a media-led burst", () => {
    const mediaLed: InSessionLine[][] = [
      [{ role: "user", content: "[sticker:在吗]", kind: "sticker", timestamp: minutes(0) }],
      [
        { role: "assistant", content: "[image:猫]", kind: "image", timestamp: minutes(8) },
        line("assistant", "猫怎么了", 8.5),
      ],
    ];
    // They open with a sticker and then ask about it: the words are a
    // question about what the other person just sent, so it is on topic.
    expect(countSilentStarts(mediaLed)).toEqual({ silentStarts: 1, relatedStarts: 1 });
  });

  it("skips turns whose timestamps are missing", () => {
    const untimed: InSessionLine[][] = [
      [{ role: "user", content: "在吗", kind: "text" }],
      [{ role: "assistant", content: "在", kind: "text" }],
    ];
    expect(countSilentStarts(untimed)).toEqual({ silentStarts: 0, relatedStarts: 0 });
    const timedString: InSessionLine[][] = [
      [{ role: "user", content: "在吗", kind: "text", timestamp: "2026-03-01T04:00:00.000Z" }],
      [{ role: "assistant", content: "在", kind: "text", timestamp: "2026-03-01T04:12:00.000Z" }],
    ];
    expect(countSilentStarts(timedString)).toEqual({ silentStarts: 1, relatedStarts: 0 });
  });

  it("treats more than a scene break as a new scene, not a restart", () => {
    const overBreak: InSessionLine[][] = [
      [line("user", "到家了", 0)],
      [line("assistant", "好", 7 * 60)],
    ];
    expect(countSilentStarts(overBreak)).toEqual({ silentStarts: 0, relatedStarts: 0 });
    // The ceiling is configurable so the caller can widen it deliberately.
    expect(countSilentStarts(overBreak, { maxGapMs: 8 * 3_600_000 })).toEqual({
      silentStarts: 1,
      relatedStarts: 0,
    });
  });

  it("is deterministic", () => {
    const turns: InSessionLine[][] = [
      [line("user", "周末去爬山吗", 0)],
      [line("assistant", "爬山记得带水", 11)],
    ];
    expect(countSilentStarts(turns)).toEqual(countSilentStarts(turns));
  });
});

describe("what counts as on topic after the silence", () => {
  it("accepts a shared content bigram", () => {
    expect(isRelatedOpening("没嫌弃", "你别嫌弃哦", "")).toBe(true);
  });

  it("accepts a single shared content character", () => {
    expect(isRelatedOpening("杯子碎了吗", "咖啡杯碰倒了，地板全是水", "")).toBe(true);
  });

  it("accepts a reference back to them", () => {
    expect(isRelatedOpening("别让它乱按", "煤球刚才非要蹲我键盘上", "煤球今天很闹")).toBe(true);
  });

  it("accepts a question about what was just said", () => {
    expect(isRelatedOpening("什么猫这么胖了", "[图片]", "[图片]")).toBe(true);
    expect(isRelatedOpening("咋了呀", "张姐说下午做完就能走", "张姐说下午做完就能走")).toBe(true);
  });

  it("accepts an answer to a question the other person ended on", () => {
    expect(isRelatedOpening("六点前能走", "你今天几点能回", "你今天几点能回吗")).toBe(true);
    expect(isRelatedOpening("行，我早点回", "你晚上回来吃饭吗", "你晚上回来吃饭吗")).toBe(true);
  });

  it("rejects a daily check-in, a bare reaction and a new topic", () => {
    expect(isRelatedOpening("吃了没", "刚到公司，张姐已经在催表格了", "刚到公司")).toBe(false);
    expect(isRelatedOpening("笑死", "食堂阿姨舀了满满一勺冬瓜", "食堂阿姨舀了满满一勺冬瓜")).toBe(false);
    expect(isRelatedOpening("我看下医院时间", "明天要早点去公司", "明天要早点去公司")).toBe(false);
    expect(isRelatedOpening("", "今天很忙", "今天很忙")).toBe(false);
  });

  it("reads traditional characters as simplified", () => {
    expect(isRelatedOpening("沒嫌棄", "你别嫌弃哦", "")).toBe(true);
  });

  it("ignores media placeholders when comparing", () => {
    expect(isRelatedOpening("[表情]", "今天很忙", "今天很忙")).toBe(false);
    expect(isRelatedOpening("哈哈[表情]", "今天很忙", "今天很忙")).toBe(false);
  });
});

describe("the measured profile", () => {
  it("keeps the old fields and adds the silent-start counts across scenes", () => {
    const rows: InSessionLine[] = [];
    // 240 alternating lines, one minute apart: enough samples for the floor.
    for (let i = 0; i < 240; i++) {
      rows.push(
        line(i % 2 === 0 ? "user" : "assistant", i % 2 === 0 ? "在忙" : "嗯嗯", i),
      );
    }
    // A related opening eleven minutes after the user's last line.
    rows.push(line("user", "周末去爬山吗", 241));
    rows.push(line("assistant", "爬山记得带水", 252));
    // An unrelated opening twelve minutes after the user's last line.
    rows.push(line("user", "我今晚加班", 260));
    rows.push(line("assistant", "楼下新开了家面馆", 272));
    // A seven-hour gap splits the scene; a scene that opens with them is not
    // a chance to speak first after someone else's silence.
    rows.push(line("user", "明天见", 280));
    const nextScene = 280 + 7 * 60;
    rows.push(line("assistant", "明天见", nextScene));
    rows.push(line("user", "在吗", nextScene + 1));
    rows.push(line("assistant", "在", nextScene + 2));

    const measured = measureInSessionFromScenes([rows]);
    expect(measured?.samples).toBeGreaterThanOrEqual(100);
    expect(measured?.silentStarts).toBe(2);
    expect(measured?.relatedStarts).toBe(1);
    expect(measured?.relatedRate).toBe(0.5);
    expect(measured?.selfStartRate).toBeGreaterThanOrEqual(0);

    const again = measureInSessionFromScenes([rows]);
    expect(again).toEqual(measured);
  });
});

describe("normalizing a stored in-session profile", () => {
  it("fills the new fields for a profile written before them", () => {
    expect(normalizeInSession({ samples: 200, selfStartRate: 0.15 })).toEqual({
      samples: 200,
      selfStartRate: 0.15,
      silentStarts: 0,
      relatedStarts: 0,
      relatedRate: null,
    });
  });

  it("keeps a measured silent-start rate and clamps bad counts", () => {
    expect(
      normalizeInSession({
        samples: 200,
        selfStartRate: 0.15,
        silentStarts: 40,
        relatedStarts: 12,
        relatedRate: 0.3,
      }),
    ).toEqual({
      samples: 200,
      selfStartRate: 0.15,
      silentStarts: 40,
      relatedStarts: 12,
      relatedRate: 0.3,
    });
    const clamped = normalizeInSession({
      samples: 200,
      selfStartRate: 0.15,
      silentStarts: 4,
      relatedStarts: 9,
      relatedRate: 3,
    });
    expect(clamped?.silentStarts).toBe(4);
    expect(clamped?.relatedStarts).toBe(4);
    expect(clamped?.relatedRate).toBe(1);
  });

  it("derives the rate when only the counts are stored", () => {
    expect(
      normalizeInSession({
        samples: 200,
        selfStartRate: 0.15,
        silentStarts: 10,
        relatedStarts: 4,
      })?.relatedRate,
    ).toBe(0.4);
  });
});
