import { describe, expect, it } from "vitest";
import { isOpenLoopCandidate, mineOpenLoops } from "./open-loops";

/**
 * The noise on the acceptance corpus was 80–100%: the miner kept any
 * line with a time filler in it, so “等你”, “下次再说” and “改天吧”
 * became unfinished business. A candidate now needs all three of the
 * persona's own line, a future time, and something they said they would
 * do; a filler with no act behind it is dropped (B6.3).
 */
describe("a promise worth remembering", () => {
  it("keeps the persona's own line with a future time and a commitment", () => {
    const mined = mineOpenLoops({
      messages: [{
        role: "assistant",
        content: "下次带你去吃那家面",
        timestamp: new Date("2026-01-01T08:00:00Z"),
      }],
    });
    expect(mined).toHaveLength(1);
    expect(mined[0].verified).toBe(false);
    expect(mined[0].whoSaid).toBe("them");
    expect(mined[0].kind).toBe("open_loop");
    expect(mined[0].evidence[0].snippet).toContain("下次带你去吃那家面");
  });

  it("writes the evidence stamp as ISO so the editor can save it back", () => {
    const mined = mineOpenLoops({
      messages: [{
        role: "assistant",
        content: "下次带你去吃那家面",
        timestamp: new Date("2026-01-01T08:00:00Z"),
      }],
    });
    expect(mined[0]?.evidence[0]?.at).toBe("2026-01-01T08:00:00.000Z");
  });

  it("drops a line that is not from either side", () => {
    expect(mineOpenLoops({ messages: [{ role: "other", content: "下次一起" }] })).toEqual([]);
  });
});

describe("the three gates", () => {
  const promise = (content: string) => isOpenLoopCandidate({ role: "assistant", content });

  it("drops the user's lines — a promise is the persona's own", () => {
    // The old miner took a promise from either side of the log. A user's
    // “说好的 周末看电影” is their business; the persona's own line is
    // what they have to remember.
    expect(mineOpenLoops({
      messages: [{ role: "user", content: "说好的 周末看电影" }],
    })).toEqual([]);
    expect(promise("下次带你去吃那家面")).toBe(true);
  });

  it("drops a line with a commitment but no future time", () => {
    expect(promise("刚吃完那家面")).toBe(false);
    expect(promise("带你去吃面了")).toBe(false);
  });

  it("drops a line with a future time but nothing they said they would do", () => {
    expect(promise("下次再说")).toBe(false);
    expect(promise("改天吧")).toBe(false);
    expect(promise("等你")).toBe(false);
    expect(promise("明天再说")).toBe(false);
    expect(promise("回头聊")).toBe(false);
  });

  it("keeps a filler when it still carries a concrete act", () => {
    // “下次再说” alone is filler; the same words with a real plan behind
    // them are a plan.
    expect(promise("下次再说，但我周六带你去吃火锅")).toBe(true);
    expect(promise("改天请你吃饭")).toBe(true);
    expect(promise("等你下班我们去看电影")).toBe(true);
    expect(promise("忙完这阵子我们去海边")).toBe(true);
  });

  it("keeps the evidence of a filler-only line out of the mined list", () => {
    expect(mineOpenLoops({
      messages: [{ role: "assistant", content: "要得我等你" }],
    })).toEqual([]);
    expect(mineOpenLoops({
      messages: [{ role: "assistant", content: "嗯 下次再聊" }],
    })).toEqual([]);
  });
});

/**
 * Precision fixtures sampled from the acceptance corpus v2.
 *
 * The lines are verbatim TA lines from ~/.mirrai-test/corpus (azhe /
 * linwan / guyan); the label after each is what this review counts it
 * as. The old miner kept every line with 「等你/下次/改天」 in it, so the
 * negatives below were the 80–100% noise, and two of the positives are
 * plans it never looked at (明天/周末).
 */
// i18n:allow-input — verbatim lines from the acceptance corpus, not copy
describe("corpus v2 precision fixtures", () => {
  const POSITIVES = [
    "宝宝明天送你回家嘛",
    "周六下午去老金那边看最终稿。",
    "明天请你吃饭",
    "那等我过去给你带宵夜",
    "周末给你煎牛排庆祝一下",
    "那下次我给你做",
    "元旦当天不过节，过两天一起吃顿饭。",
    "好耶，听老婆的，明年一起攒大房子～",
  ];
  // i18n:allow-input — verbatim lines from the acceptance corpus, not copy
  const NEGATIVES = [
    "等你哦",
    "等你洗完再聊～",
    "大概在等你回来。",
    "我不太想去，改天吧。",
    "嗯 下次再聊",
    "下次吧。",
    "这个周六有空吗？想去看新的展。",
    "今天下班路上看到一只橘猫",
    "以后买个小车",
    "过年肯定又要吵",
    "嗯，周末本来也没安排。",
  ];

  it("keeps the corpus lines that state a plan", () => {
    const missed = POSITIVES.filter((line) => !isOpenLoopCandidate({ role: "assistant", content: line }));
    expect(missed).toEqual([]);
  });

  it("drops the corpus lines that are filler, questions or vague wishes", () => {
    const kept = NEGATIVES.filter((line) => isOpenLoopCandidate({ role: "assistant", content: line }));
    expect(kept).toEqual([]);
  });

  it("drops a line about the past even when it carries a future word", () => {
    // From the big corpus's chatty persona: a Saturday report about
    // yesterday's film errand was mined as a plan because 周六/拍 are in
    // the future/commitment sets. The past-time words rule it out.
    for (const line of [
      "今天周六，我把昨天那卷胶片送去扫了。",
      "昨晚绕去公司楼下拍的。等你的时候顺手试了一张。",
      "我在看上次展览的票根，发现周末那组拍得还行。",
    ]) {
      expect(isOpenLoopCandidate({ role: "assistant", content: line })).toBe(false);
    }
  });

  it("keeps one promise when the same sentence is said repeatedly", () => {
    // A pet phrase repeated with different punctuation is one open loop,
    // not one per line.
    const mined = mineOpenLoops({
      messages: [
        { role: "assistant", content: "明天带你去看", timestamp: new Date("2026-01-01T08:00:00Z") },
        { role: "assistant", content: "明天带你去看。", timestamp: new Date("2026-02-01T08:00:00Z") },
        { role: "assistant", content: "明天带你去看 🌿", timestamp: new Date("2026-03-01T08:00:00Z") },
        { role: "assistant", content: "明天带你去看夜景", timestamp: new Date("2026-03-02T08:00:00Z") },
      ],
    });
    expect(mined.map((event) => event.title)).toEqual(["明天带你去看", "明天带你去看夜景"]);
  });

  it("drops every one of those lines if the user said it", () => {
    const kept = [...POSITIVES, ...NEGATIVES].filter((line) =>
      isOpenLoopCandidate({ role: "user", content: line }),
    );
    expect(kept).toEqual([]);
  });
});
