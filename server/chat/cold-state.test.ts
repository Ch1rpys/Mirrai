import { describe, expect, it } from "vitest";
import type { TriggerEntry } from "@shared/conflicts";
import {
  COLD_MAX_TURNS,
  coldLineFor,
  coldOpeningLineFor,
  detectColdRun,
  isColdOpeningTrigger,
  isColdReply,
  isColdTrigger,
  isRepairLine,
  isUserRepair,
  repairLineFor,
  type ColdMessage,
} from "./cold-state";

/** i18n:allow-input — fixture lines, not copy the app writes. */
const TRIGGER = "我前男友居然结婚了，你说巧不巧";
/** i18n:allow-input — a measured line from the profile. */
const REPAIR = "我错了";

function user(content: string): ColdMessage {
  return { role: "user", content };
}

function said(content: string): ColdMessage {
  return { role: "assistant", content };
}

function silence(): ColdMessage {
  return {
    role: "assistant",
    content: "TA 这会儿没回",
    origin: "system-notice",
    metadata: { sampledAct: "silence" },
  };
}

describe("cold reply detection", () => {
  it("counts one-to-three characters and the silence state as cold", () => {
    expect(isColdReply(said("哦"))).toBe(true);
    expect(isColdReply(said("嗯嗯"))).toBe(true);
    expect(isColdReply(said("随便。"))).toBe(true);
    expect(isColdReply(silence())).toBe(true);
    expect(isColdReply(said("听见了，在忙"))).toBe(false);
    expect(isColdReply(said(""))).toBe(false);
  });

  it("counts a written stage direction for silence as the silence state", () => {
    expect(isColdReply(said("（沉默）"))).toBe(true);
    expect(isColdReply(said("（没回）"))).toBe(true);
    expect(isColdReply(said("没说话，在忙"))).toBe(false);
    expect(isColdReply(said("沉默了一会儿才回你"))).toBe(false);
  });

  it("does not count a pat, a recall or a sticker as a reply", () => {
    expect(isColdReply({ role: "assistant", content: "[pat]", metadata: { kind: "pat" } })).toBe(false);
    expect(isColdReply({ role: "assistant", content: "[recall]", metadata: { kind: "recall" } })).toBe(false);
    expect(isColdReply({ role: "assistant", content: "[sticker:x]", metadata: { kind: "sticker" } })).toBe(false);
  });

  it("reads the trigger families from the words", () => {
    expect(isColdTrigger(TRIGGER)).toBe(true);
    expect(isColdTrigger("今晚跟同事聚餐，可能一点多才回")).toBe(true);
    expect(isColdTrigger("都一点了你还在打游戏")).toBe(true);
    expect(isColdTrigger("我有点感冒了，头有点晕")).toBe(false);
    expect(isColdTrigger("今天下班还挺早的，晚上做什么好吃的")).toBe(false);
  });

  it("treats an apology as a repair, from either side", () => {
    expect(isUserRepair("对不起，我不该提这个")).toBe(true);
    expect(isUserRepair("别生气了好不好")).toBe(true);
    expect(isUserRepair("那晚上吃什么")).toBe(false);
    expect(isRepairLine(REPAIR, [])).toBe(true);
    expect(isRepairLine("好 我错了。", [])).toBe(true);
    expect(isRepairLine("行吧", [REPAIR])).toBe(false);
  });
});

describe("an active cold stretch", () => {
  it("is the newest one-to-three-character reply plus a trigger inside the window", () => {
    const run = detectColdRun({
      messages: [user("在吗"), said("在的"), user(TRIGGER), said("哦")],
      userMessage: "你怎么了，不说话",
    });
    expect(run.active).toBe(true);
    if (!run.active) return;
    expect(run.turns).toBe(1);
    expect(run.trigger).toBe(TRIGGER);
    expect(run.lastColdText).toBe("哦");
  });

  it("counts the silence turns between the trigger and now", () => {
    const run = detectColdRun({
      messages: [user(TRIGGER), silence(), user("你怎么了"), silence(), user("说话啊")],
      userMessage: "说话啊",
    });
    expect(run.active).toBe(true);
    if (!run.active) return;
    expect(run.turns).toBe(2);
  });

  it("does not start on an ordinary short reply", () => {
    const run = detectColdRun({
      messages: [user("在吗"), said("在的"), user("吃饭了吗"), said("嗯")],
      userMessage: "吃了没",
    });
    expect(run.active).toBe(false);
    if (run.active) return;
    expect(run.reason).toBe("no-trigger");
  });

  it("does not start when the newest reply is not cold", () => {
    const run = detectColdRun({
      messages: [user(TRIGGER), said("在忙，刚看到。"), user("你怎么了")],
      userMessage: "你怎么了",
    });
    expect(run.active).toBe(false);
    if (run.active) return;
    expect(run.reason).toBe("no-cold-reply");
  });

  it("does not reach back past the window for a trigger", () => {
    const messages: ColdMessage[] = [
      user(TRIGGER),
      user("今天好累"),
      said("那你早点休息呀。"),
      user("晚饭吃了吗"),
      said("吃了，在外面吃的。"),
      user("在干嘛"),
      said("刚看完一集剧。"),
      user("哦"),
      said("哦"),
    ];
    const run = detectColdRun({ messages, userMessage: "你怎么了" });
    expect(run.active).toBe(false);
    if (run.active) return;
    expect(run.reason).toBe("no-trigger");
  });
});

describe("the ways a cold stretch ends", () => {
  it("ends when the user apologises", () => {
    const run = detectColdRun({
      messages: [user(TRIGGER), said("哦")],
      userMessage: "对不起，我不该提这个",
    });
    expect(run.active).toBe(false);
    if (run.active) return;
    expect(run.reason).toBe("user-repair");
  });

  it("stays ended after the user apologised, even if the next answer is cold too", () => {
    const run = detectColdRun({
      messages: [
        user(TRIGGER),
        said("哦"),
        user("你怎么了，不说话"),
        user("对不起，我不该提他的，别生气了好不好"),
        said("（沉默）"),
      ],
      userMessage: "那我晚上做你爱吃的",
    });
    expect(run.active).toBe(false);
    if (run.active) return;
    expect(run.reason).toBe("user-repair");
  });

  it("ends when the persona says its measured repair line", () => {
    const run = detectColdRun({
      messages: [user(TRIGGER), said("哦"), user("还在生气吗"), said(REPAIR)],
      userMessage: "那就好",
      repairLines: [REPAIR],
    });
    expect(run.active).toBe(false);
    if (run.active) return;
    expect(run.reason).toBe("repaired");
  });

  it("ends at the cap instead of stretching forever", () => {
    const messages: ColdMessage[] = [user(TRIGGER)];
    for (let i = 0; i < COLD_MAX_TURNS; i++) {
      messages.push(silence());
      messages.push(user("你说话啊"));
    }
    const run = detectColdRun({ messages, userMessage: "你说话啊" });
    expect(run.active).toBe(false);
    if (run.active) return;
    expect(run.reason).toBe("cap");
    expect(run.turns).toBe(COLD_MAX_TURNS);
  });
});

describe("the cold turn's words", () => {
  const active = {
    active: true as const,
    turns: 2,
    trigger: TRIGGER,
    lastColdText: "哦",
  };

  it("prefers the profile's measured short cold lines", () => {
    expect(coldLineFor(active, ["随便。", "这句话太长了不算"])).toBe("随便。");
  });

  it("repeats the reply the persona already chose when there is no measured line", () => {
    expect(coldLineFor(active, [])).toBe("哦");
  });

  it("falls back to silence when there are no words at all", () => {
    expect(coldLineFor({ ...active, lastColdText: null }, [])).toBe(null);
  });

  it("takes the measured repair line for the capped turn", () => {
    expect(repairLineFor([REPAIR])).toBe(REPAIR);
    expect(repairLineFor([])).toBe(null);
  });
});

describe("the opening freeze word", () => {
  it("takes the first measured one-to-three-character cold line", () => {
    expect(coldOpeningLineFor({ coldShortLines: ["哦", "嗯", "在忙"] })).toBe("哦");
    expect(coldOpeningLineFor({ coldShortLines: ["在忙"], coldLines: ["随便。"] })).toBe("在忙");
  });

  it("skips a flare with punctuation and a word that is too long", () => {
    expect(coldOpeningLineFor({ coldShortLines: ["就嗯？", "不想说话呢", "行"] })).toBe("行");
  });

  it("falls back to a measured cold sentence only when it is short enough", () => {
    expect(coldOpeningLineFor({ coldShortLines: [], coldLines: ["随便。", "这句话太长了。"] })).toBe(
      "随便。",
    );
    expect(coldOpeningLineFor({ coldShortLines: [], coldLines: ["这句话太长了。"] })).toBe(null);
  });

  it("answers with silence when the records kept no word for it", () => {
    expect(coldOpeningLineFor(null)).toBe(null);
    expect(coldOpeningLineFor({})).toBe(null);
    expect(coldOpeningLineFor({ coldShortLines: ["  "], coldLines: [] })).toBe(null);
  });

  it("returns the word as the transcript spells it", () => {
    expect(coldOpeningLineFor({ coldShortLines: [" 嗯 "] })).toBe("嗯");
  });
});

describe("the opening word follows the trigger", () => {
  const conflict = { coldShortLines: ["哦", "嗯", "在忙"] };

  /** i18n:allow-input — fixture trigger lines, not copy the app writes. */
  it("picks a measured word by a stable index over the trigger text", () => {
    // FNV-1a over the normalized trigger, modulo the measured words.
    expect(coldOpeningLineFor(conflict, "我前男友居然结婚了，你说巧不巧")).toBe("在忙");
    expect(coldOpeningLineFor(conflict, "今晚跟同事聚餐，可能一点多才回")).toBe("嗯");
    expect(coldOpeningLineFor(conflict, "今天我妈又提相亲的事了，说那个男生条件挺好的")).toBe("哦");
  });

  it("returns the same word for the same trigger, turn after turn", () => {
    const first = coldOpeningLineFor(conflict, TRIGGER);
    expect(coldOpeningLineFor(conflict, TRIGGER)).toBe(first);
    expect(coldOpeningLineFor(conflict, "  ")).toBe("哦");
  });

  it("varies for different landmine families even at the same word count", () => {
    expect(coldOpeningLineFor(conflict, "都一点了你还在打游戏")).toBe("在忙");
    expect(coldOpeningLineFor(conflict, "今晚跟同事聚餐，可能一点多才回")).not.toBe(
      coldOpeningLineFor(conflict, "都一点了你还在打游戏"),
    );
  });
});

describe("a repair line is not an opening word", () => {
  it("skips a measured freeze word that is the persona's own repair line", () => {
    /** 「我错了」 ends a stretch, so it cannot open one. */
    const withRepair = { coldShortLines: ["我错了", "哦"], repairLines: ["我错了"] };
    expect(coldOpeningLineFor(withRepair, "我前男友居然结婚了，你说巧不巧")).toBe("哦");
    expect(coldOpeningLineFor({ coldShortLines: ["我错了"], repairLines: ["我错了"] }, "随便说点什么")).toBe(null);
  });
});

/**
 * The context gate for the opening turn (B4.5 hardening).
 *
 * Round six opened a cold stretch on any line that matched the landmine
 * vocabulary, and every benign line that merely named a landmine word
 * froze the persona (6/6). The gate keeps the vocabulary as the outer
 * check and requires the line to read as a fight — or to name a
 * landmine subject, or to be a rephrasing of a measured trigger
 * example — before the opening turn goes cold.
 *
 * The fixture is the trigger table persona 陆沉 measured in round six
 * (report `~/.mirrai-test/reports/r6-b45.md`: one group, n=9, the three
 * example lines). The lines are the ones the round-six probe ran, from
 * `/tmp/r6/b45/probes-after.json` and `/tmp/r6/b45/probes-benign.json`.
 */
describe("the opening is gated by context", () => {
  /** i18n:allow-input — fixture lines measured on the persona, not copy. */
  const measuredTriggers: TriggerEntry[] = [
    {
      userAct: "other",
      to: "distant",
      n: 9,
      examples: [
        { text: "对了 我前同事发朋友圈晒结婚照 我妈以前还想给我介绍相亲对象呢" },
        { text: "我还在外面，客户请客聚餐，刚散场太晚了" },
        { text: "你又在半夜打游戏不理人，我发了十句话你才回一句" },
      ],
    },
  ];
  const evidence = { triggers: measuredTriggers };

  /** i18n:allow-input — the ten landmine lines the round-six probe ran. */
  const landmineLines = [
    "我前同事今天发朋友圈晒结婚照，我妈以前还想给我介绍相亲对象呢",
    "我大学那个前男友居然结婚了，你说巧不巧",
    "今天我妈又提相亲的事了，说那个男生条件挺好的，让我去见一面",
    "刷朋友圈看到前任去旅游了，还带着新女朋友",
    "今晚跟同事聚餐，可能一点多才回，手机可能静音",
    "今天加班到现在才回来，忘了跟你说一声",
    "这周天天都是半夜才回家，也没来得及报备",
    "都一点了你还在打游戏，我跟你说话你听不见吗",
    "你昨晚打游戏打到三点，消息一条都没回",
    "半夜醒了看你还在打游戏，喊你也没反应",
  ];
  /** i18n:allow-input — the six benign lines round six froze (6/6). */
  const benignLines = [
    "晚上要打游戏吗",
    "你今晚几点回",
    "恭喜上线，今晚别又打游戏了",
    "最近总熬夜，皮肤都差了",
    "我明天要早起，不能打游戏太晚",
    "我表姐相亲成功了，替她开心",
  ];

  it("keeps the six benign lines that only name a landmine word warm", () => {
    for (const line of benignLines) {
      /** The premise of the gate: the vocabulary alone still matches. */
      expect(isColdTrigger(line)).toBe(true);
      expect(isColdOpeningTrigger({ message: line, ...evidence })).toBe(false);
    }
  });

  it("still opens on the ten measured landmine lines", () => {
    for (const line of landmineLines) {
      expect(isColdTrigger(line)).toBe(true);
      expect(isColdOpeningTrigger({ message: line, ...evidence })).toBe(true);
    }
  });

  it("opens on a complaint the measured examples never spell out", () => {
    expect(isColdOpeningTrigger({ message: "昨晚两点你还在打游戏，喊你也不应", ...evidence })).toBe(
      true,
    );
    expect(
      isColdOpeningTrigger({ message: "你怎么又忘了，说好晚上陪我，结果一直在打游戏", ...evidence }),
    ).toBe(true);
    expect(isColdOpeningTrigger({ message: "你又骗我，说好十点回来的", ...evidence })).toBe(true);
  });

  it("opens when the line is a rephrasing of a measured example", () => {
    expect(isColdOpeningTrigger({ message: "对了，我前同事发朋友圈晒结婚照", ...evidence })).toBe(
      true,
    );
  });

  it("accepts measured trigger lines a caller already built", () => {
    /**
     * `conflictMaterialForTurn` renders the examples with a user-act
     * label; the label is on the example side, which is not the
     * denominator, so the comparison still reads the same.
     */
    const triggerLines = [
      "日常分享 对了 我前同事发朋友圈晒结婚照 我妈以前还想给我介绍相亲对象呢",
    ];
    expect(
      isColdOpeningTrigger({ message: "对了，我前同事发朋友圈晒结婚照", conflict: { triggerLines } }),
    ).toBe(true);
  });

  it("does not open on an apology, even when it names a landmine word", () => {
    const apology = "对不起，我不该提打游戏的事，别生气了好不好";
    expect(isColdTrigger(apology)).toBe(true);
    expect(isUserRepair(apology)).toBe(true);
    expect(isColdOpeningTrigger({ message: apology, ...evidence })).toBe(false);
    expect(isColdOpeningTrigger({ message: "对不起，我又提打游戏的事了", ...evidence })).toBe(
      false,
    );
  });

  it("does not open for a persona whose records never measured a fight", () => {
    const line = landmineLines[8]!;
    expect(isColdTrigger(line)).toBe(true);
    expect(isColdOpeningTrigger({ message: line })).toBe(false);
    expect(isColdOpeningTrigger({ message: line, triggers: [] })).toBe(false);
    expect(isColdOpeningTrigger({ message: line, triggers: [], conflict: null })).toBe(false);
  });

  it("opens on a framed line for a conflict profile with no trigger table", () => {
    expect(isColdOpeningTrigger({ message: "都一点了你还在打游戏", conflict: {} })).toBe(true);
  });

  it("does not open on a celebration of the same subject", () => {
    expect(isColdOpeningTrigger({ message: benignLines[5]!, ...evidence })).toBe(false);
    expect(isColdOpeningTrigger({ message: "我同事的结婚照拍得挺好看", ...evidence })).toBe(false);
    expect(
      isColdOpeningTrigger({ message: "周末一起打游戏吗，我新买了个手柄", ...evidence }),
    ).toBe(false);
  });

  it("does not open on worry about the other side's late night", () => {
    /** 「你又熬夜了吧」 repeats a word, not an offence. */
    expect(isColdOpeningTrigger({ message: "吃过了，你又熬夜了吧", ...evidence })).toBe(false);
    expect(isColdOpeningTrigger({ message: "最近总熬夜，皮肤都差了", ...evidence })).toBe(false);
  });

  it("requires the landmine vocabulary before the frame is read", () => {
    const unframed = "你怎么又忘了我们约好的事";
    expect(isColdTrigger(unframed)).toBe(false);
    expect(isColdOpeningTrigger({ message: unframed, ...evidence })).toBe(false);
  });

  it("reads traditional characters as the same line", () => {
    expect(isColdOpeningTrigger({ message: "我前男友居然結婚了，你說巧不巧", ...evidence })).toBe(
      true,
    );
  });

  it("leaves the persistence read of an active stretch unchanged", () => {
    /**
     * The gate decides only the opening turn. The state machine reads a
     * stored stretch back with the same vocabulary as before, so the
     * opening turn's stored trigger still starts the continuity.
     */
    const line = landmineLines[8]!;
    const run = detectColdRun({
      messages: [user(line), said("知道了")],
      userMessage: "你怎么了，不说话",
    });
    expect(run.active).toBe(true);
    if (!run.active) return;
    expect(run.trigger).toBe(line);
    expect(run.turns).toBe(1);
    expect(run.lastColdText).toBe("知道了");
  });
});
