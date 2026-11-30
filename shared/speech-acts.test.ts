import { describe, expect, it } from "vitest";
import {
  hasAdviceRequestEvidence,
  hasUserActCueEvidence,
  isFeedbackReason,
  isSpeechAct,
  isUserAct,
  isUserAsking,
  labelSpeechActByRule,
  labelUserActByRule,
  labelUserActForReply,
  renderActInstruction,
} from "./speech-acts";

describe("labelling a line from the words", () => {
  it("calls a lone 嗯 an acknowledgement", () => {
    expect(labelSpeechActByRule("嗯")).toBe("acknowledge");
    expect(labelSpeechActByRule("好的。")).toBe("acknowledge");
  });

  it("calls an empty line silence", () => {
    expect(labelSpeechActByRule("")).toBe("silence");
    expect(labelSpeechActByRule("   ")).toBe("silence");
  });

  it("calls a time and a place logistics", () => {
    expect(labelSpeechActByRule("明天三点见面")).toBe("logistics");
  });

  it("calls an apology repair", () => {
    expect(labelSpeechActByRule("对不起，是我不好")).toBe("repair");
  });

  it("leaves a line it cannot decide", () => {
    expect(labelSpeechActByRule("风有点大")).toBeNull();
  });

  it("answers a question when the previous line asked one", () => {
    expect(labelSpeechActByRule("在公司", "你在哪？")).toBe("answer");
  });

  it("leaves a self-share unlabelled when only the precise rules are kept", () => {
    expect(labelSpeechActByRule("我今天去了图书馆", "今天天气不错")).toBe("share");
    expect(
      labelSpeechActByRule("我今天去了图书馆", "今天天气不错", { precisionOnly: true }),
    ).toBeNull();
    expect(labelSpeechActByRule("嗯", undefined, { precisionOnly: true })).toBe("acknowledge");
    expect(labelSpeechActByRule("对不起", undefined, { precisionOnly: true })).toBe("repair");
    expect(labelSpeechActByRule("", undefined, { precisionOnly: true })).toBe("silence");
  });
});

describe("labelling the other person's line from the words", () => {
  it("calls 在吗 an ask even without a question mark", () => {
    expect(labelUserActByRule("在吗")).toBe("ask");
  });

  it("calls a lone 嗯 an acknowledgement", () => {
    expect(labelUserActByRule("嗯")).toBe("acknowledge");
  });

  it("calls an apology repair", () => {
    expect(labelUserActByRule("对不起")).toBe("repair");
  });

  it("calls 想你 affection", () => {
    expect(labelUserActByRule("想你")).toBe("affection");
  });

  it("leaves an ordinary statement unlabelled", () => {
    expect(labelUserActByRule("我今天去了图书馆")).toBeNull();
  });
});

/**
 * The widened read used only to condition a reply's action.
 *
 * The conservative label keeps an unreadable line unlabelled (the
 * stored label must be right, or absent). The reply has to choose now,
 * and on the real records the conservative rules covered 5–7% of the
 * other person's turns, so almost every reply drew its action from the
 * unconditional bag — the defect the blind judge saw as the persona
 * changing the subject. This read is allowed to guess; it is never
 * stored.
 */
describe("reading the other person's act for the reply", () => {
  it("keeps the conservative labels it already knew", () => {
    expect(labelUserActForReply("在吗")).toBe("ask");
    expect(labelUserActForReply("嗯")).toBe("acknowledge");
    expect(labelUserActForReply("对不起")).toBe("repair");
    expect(labelUserActForReply("想你")).toBe("affection");
  });

  it("reads a complaint, so the action can be conditioned on it", () => {
    expect(labelUserActForReply("今天加班到十点 累死了")).toBe("complain");
    expect(labelUserActForReply("烦得很")).toBe("complain");
    expect(labelUserActForReply("胃不舒服")).toBe("complain");
  });

  it("reads a plan or a place as logistics", () => {
    expect(labelUserActForReply("明天下午三点见")).toBe("logistics");
    expect(labelUserActForReply("我在楼下了")).toBe("logistics");
  });

  it("reads a self-share as share", () => {
    expect(labelUserActForReply("我今天去了图书馆")).toBe("share");
    expect(labelUserActForReply("我刚收工 今晚雾很大")).toBe("share");
  });

  it("reads teasing as tease and never as repair", () => {
    expect(labelUserActForReply("哈哈哈你太笨了")).toBe("tease");
  });

  it("still returns other for a line with nothing in it", () => {
    expect(labelUserActForReply("")).toBe("other");
    expect(labelUserActForReply("哦")).toBe("acknowledge");
    expect(labelUserActForReply("嗯嗯")).toBe("acknowledge");
  });
});

describe("whether the other person asked", () => {
  it("reads a question mark", () => {
    expect(isUserAsking("在吗？")).toBe(true);
    expect(isUserAsking("在的")).toBe(false);
  });
});

/**
 * The second evidence gate (B4.1).
 *
 * The widened read above is allowed to guess, because a reply has to choose
 * an action now. The action is only *imposed* on the reply when the other
 * person's line carries real evidence for what it was read as; a line the
 * widened cues happened to catch is not evidence enough by itself. These
 * tables are precision, not recall: their job is to refuse an over-read, so
 * they are narrower than the widened cues where those are incidental.
 */
describe("the evidence gate under an imposed action", () => {
  it("does not read a bare laugh as teasing evidence", () => {
    // The widened read still calls this a tease, so the bucket can be
    // chosen — but laughter alone is not evidence that they were teasing.
    expect(labelUserActForReply("哈哈哈哈哈")).toBe("tease");
    expect(hasUserActCueEvidence("哈哈哈哈哈", "tease")).toBe(false);
    expect(hasUserActCueEvidence("习惯了哈哈", "tease")).toBe(false);
    expect(hasUserActCueEvidence("哈哈哈哈你太笨了", "tease")).toBe(true);
  });

  it("wants a time or a movement, not a place mentioned in passing", () => {
    // The widened read calls this logistics because of 门口; the line is a
    // story about the cat, not a plan.
    const passing = "它一直盯着门口看，我都怀疑它在等外卖了";
    expect(labelUserActForReply(passing)).toBe("logistics");
    expect(hasUserActCueEvidence(passing, "logistics")).toBe(false);
    expect(hasUserActCueEvidence("宝宝我刚到家，吨吨今天一直趴在门口等我", "logistics")).toBe(true);
    expect(hasUserActCueEvidence("没咋呀，你几点下班，今天回来得比平时晚好多", "logistics")).toBe(true);
    expect(hasUserActCueEvidence("听到了，你妈又问见面的事啦", "logistics")).toBe(true);
  });

  it("keeps the cue that produced each label for the other acts", () => {
    expect(hasUserActCueEvidence("刚吃食堂，今天的菜居然又涨价了，我好烦哦", "complain")).toBe(true);
    expect(hasUserActCueEvidence("嗯", "acknowledge")).toBe(true);
    expect(hasUserActCueEvidence("想你", "affection")).toBe(true);
    expect(hasUserActCueEvidence("我买了串串回来，还有份冰粉", "share")).toBe(true);
    expect(hasUserActCueEvidence("对不起，是我不好", "repair")).toBe(true);
    expect(hasUserActCueEvidence("你可以早点睡", "advise")).toBe(true);
    expect(hasUserActCueEvidence("别难过，会好的", "comfort")).toBe(true);
  });

  it("asks for a problem before an advice action may be attached", () => {
    // Two rows of the independent round-6 review: the bucket said "advise",
    // but nothing in the line asked for advice. A joking shoulder line or a
    // warm arrival update is not a request for a method.
    expect(
      hasAdviceRequestEvidence(
        "我跟你讲，吨吨最近把我的化妆刷都踩了一遍，我怀疑它是在提醒我该换工作了",
      ),
    ).toBe(false);
    expect(
      hasAdviceRequestEvidence("今天下班好早，我刚到地铁站，还给你带了杯奶茶"),
    ).toBe(false);
    // A stated problem or a request does count.
    expect(hasAdviceRequestEvidence("明天面试我该怎么办")).toBe(true);
    expect(hasAdviceRequestEvidence("这件事该不该跟他说")).toBe(true);
    expect(hasAdviceRequestEvidence("我明天面试，好纠结要不要去")).toBe(true);
    expect(hasAdviceRequestEvidence("装修的事拿不准，好烦")).toBe(true);
  });

  it("refuses a line that carries no evidence at all", () => {
    expect(hasUserActCueEvidence("今天天气不错", "share")).toBe(false);
    expect(hasUserActCueEvidence("今天天气不错", "complain")).toBe(false);
    expect(hasUserActCueEvidence("", "acknowledge")).toBe(false);
    expect(hasUserActCueEvidence("今天天气不错", "other")).toBe(false);
    // `ask` is read by the turn gate with the wider question rule; the cue
    // table does not answer for it.
    expect(hasUserActCueEvidence("在吗", "ask")).toBe(false);
  });
});

/**
 * Traditional Chinese, read as the same words.
 *
 * The rules are written in simplified characters. A person writing
 * traditional Chinese writes the same words in different ones — 「對不起」
 * is 「对不起」 — and a regex cannot know that, so the line was left
 * unlabelled and the prompt lost the act.
 */
describe("labelling a traditional Chinese line", () => {
  it("calls a traditional apology repair", () => {
    expect(labelSpeechActByRule("對不起，是我不好")).toBe("repair");
    expect(labelUserActByRule("對不起")).toBe("repair");
  });

  it("calls a traditional acknowledgement an acknowledgement", () => {
    expect(labelUserActByRule("好的")).toBe("acknowledge");
    expect(labelUserActByRule("收到")).toBe("acknowledge");
  });

  it("calls a traditional affection line affection", () => {
    expect(labelUserActByRule("想你")).toBe("affection");
  });

  it("reads a traditional question as an ask", () => {
    expect(labelUserActByRule("為什麼")).toBe("ask");
    expect(isUserAsking("為什麼？")).toBe(true);
  });

  it("still leaves an ordinary traditional line unlabelled", () => {
    expect(labelUserActByRule("今天去了圖書館")).toBeNull();
  });
});

describe("the closed sets", () => {
  it("knows its own labels", () => {
    expect(isSpeechAct("tease")).toBe(true);
    expect(isSpeechAct("yell")).toBe(false);
    expect(isUserAct("ask")).toBe(true);
    expect(isUserAct("yell")).toBe(false);
    expect(isFeedbackReason("word")).toBe(true);
    expect(isFeedbackReason("vibe")).toBe(false);
  });

  it("writes one action into the instruction", () => {
    const text = renderActInstruction("acknowledge", "zh");
    expect(text).toContain("自己的口气");
    expect(text).not.toContain("给办法");
  });

  it("describes the action without another persona's vocabulary (C3.2 round 12)", () => {
    /**
     * The act label used to hand the model one persona's words: the
     * acknowledge label read 「嗯、收到、在，不展开」. The round-11 review
     * found 「收到」 (陆沉's word) inside 阿哲's acknowledgement card, so the
     * instruction has to describe the action, not lend it a vocabulary.
     */
    const text = renderActInstruction("acknowledge", "zh");
    expect(text).not.toContain("收到");
    const en = renderActInstruction("acknowledge", "en");
    expect(en.toLowerCase()).not.toContain("received");
  });

  it("asks the logistics action for a real arrangement (C3.2 round 12)", () => {
    // The review's two 「说安排」 cards carried no arrangement at all
    // (「莫说对不起嘛，宝宝」). The label has to ask for a time, a place or
    // something to do — not just "事务".
    const zh = renderActInstruction("logistics", "zh");
    expect(zh).toContain("安排");
    expect(zh).toMatch(/时间|地点|做的事/);
    const en = renderActInstruction("logistics", "en");
    expect(en).toMatch(/time|place|thing to do/i);
  });
});
