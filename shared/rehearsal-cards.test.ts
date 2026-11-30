import { describe, expect, it } from "vitest";
import {
  dedupeRehearsalCards,
  isNearDuplicateRehearsalCard,
  rehearsalActGuard,
  rehearsalActIssues,
  rehearsalRetryInstruction,
} from "./rehearsal";

/**
 * The rehearsal cards' voice and shape (C3.2 round 12).
 *
 * The round-11 review accepted the room's transport (the route worked, no
 * 「（沉默）」) but not its cards: the "应一声" card said 「嗯，收到。都过去了，
 * 莫再想了哈」 — 陆沉's 「收到」, two sentences, comfort boilerplate — and
 * both "说安排" cards carried no arrangement at all, while repeating the
 * answer card almost word for word.
 *
 * The three helpers here are what the route uses to keep a card honest:
 * `rehearsalActIssues` judges one line against its act, `rehearsalActGuard`
 * is the act's own note appended to the rehearsal prompt, and
 * `isNearDuplicateRehearsalCard` is how two cards in one room are compared.
 */

/** The words the persona's own record shows them using (阿哲's mined list). */
const AZHE_TERMS = ["宝宝", "要得", "要得嘛", "莫得事", "莫得事咯"];

describe("rehearsalActIssues (acknowledge)", () => {
  it("rejects the round-11 review card in every way it was wrong", () => {
    // The exact card the human review quoted. 「收到」 is not in 阿哲's own
    // words; the second sentence is comfort boilerplate.
    const issues = rehearsalActIssues("acknowledge", "嗯，收到。都过去了，莫再想了哈", {
      ownTerms: AZHE_TERMS,
    });
    expect(issues).toContain("boilerplate");
    expect(issues).toContain("multiple-sentences");
    expect(issues).toContain("comfort");
  });

  it("lets the persona's own short acknowledgements through", () => {
    for (const text of ["要得", "莫得事", "嗯", "要得嘛，莫得事", "好嘛"]) {
      expect(rehearsalActIssues("acknowledge", text, { ownTerms: AZHE_TERMS }), text).toEqual([]);
    }
  });

  it("does not ban a word the persona's own record uses", () => {
    // 「收到」 is boilerplate for 阿哲 (he never says it) but not for a
    // persona whose mined words include it: the guard is about this
    // person's voice, not about a global blacklist.
    expect(
      rehearsalActIssues("acknowledge", "收到", { ownTerms: ["收到"] }),
    ).toEqual([]);
  });

  it("catches English stock acknowledgements too", () => {
    expect(rehearsalActIssues("acknowledge", "Got it.")).toContain("boilerplate");
    expect(rehearsalActIssues("acknowledge", "mhm")).toEqual([]);
  });

  it("does not judge the other acts", () => {
    // Only the two acts the review found broken have a shape rule; the
    // answer card may be long, and the route must not drop it for that.
    expect(rehearsalActIssues("comfort", "莫再想了哈。都过去了，宝宝")).toEqual([]);
    expect(rehearsalActIssues("answer", "嗯，收到。都过去了，莫再想了哈")).toEqual([]);
  });
});

describe("rehearsalActIssues (logistics)", () => {
  it("rejects the round-11 review cards, which carried no arrangement", () => {
    for (const text of ["莫说对不起嘛，宝宝", "莫慌咯宝宝，我也有这种感觉"]) {
      expect(rehearsalActIssues("logistics", text, { ownTerms: AZHE_TERMS }), text).toEqual([
        "no-arrangement",
      ]);
    }
  });

  it("accepts a line with a real time, place or thing to do", () => {
    for (const text of [
      "明天下午三点楼下等你，宝宝",
      "我晚点给你打电话",
      "周末一起吃饭嘛",
      "我在家等你",
      "那明天见",
      "I will pick you up at 7 tomorrow",
    ]) {
      expect(rehearsalActIssues("logistics", text), text).toEqual([]);
    }
  });

  it("does not mistake a comfort 过去 for a plan", () => {
    // 「都过去了」 is the comfort card's past tense, not an arrangement.
    expect(rehearsalActIssues("logistics", "都过去了，莫再想了哈")).toContain("no-arrangement");
  });
});

describe("rehearsalActGuard", () => {
  it("asks the acknowledge card for the person's own one-line voice", () => {
    const guard = rehearsalActGuard("acknowledge", "阿哲", "zh");
    expect(guard).toContain("阿哲");
    expect(guard).toContain("自己的口气");
    expect(guard).toContain("应一声");
    // The guard itself must not hand the model another persona's word.
    expect(guard).not.toContain("收到");
  });

  it("asks the logistics card for a concrete arrangement", () => {
    const guard = rehearsalActGuard("logistics", "阿哲", "zh");
    expect(guard).toContain("具体安排");
    expect(guard).toMatch(/时间|地点|做的事/);
  });

  it("still names the persona for the other acts", () => {
    const guard = rehearsalActGuard("answer", "阿哲", "zh");
    expect(guard).toContain("阿哲");
    expect(guard).toContain("自己的口气");
    expect(guard).not.toContain("应一声");
  });

  it("has an English guard for the English room", () => {
    const guard = rehearsalActGuard("acknowledge", "Azhe", "en");
    expect(guard).toContain("Azhe");
    expect(guard).not.toContain("收到");
  });

  it("has a firmer retry line for the act that failed", () => {
    expect(rehearsalRetryInstruction("acknowledge", "zh")).toContain("应一声");
    expect(rehearsalRetryInstruction("logistics", "zh")).toContain("安排");
    expect(rehearsalRetryInstruction("answer", "zh")).toBe("");
  });
});

describe("isNearDuplicateRehearsalCard", () => {
  it("catches the round-11 pairs that were the same card in two acts", () => {
    // 1-1 「莫说那些了嘛，宝宝」 vs 1-3 「莫说对不起嘛，宝宝」.
    expect(
      isNearDuplicateRehearsalCard("莫说那些了嘛，宝宝", "莫说对不起嘛，宝宝"),
    ).toBe(true);
    // 2-1 「莫慌，宝宝。我也怕」 vs 2-2 「莫慌咯宝宝，我也有这种感觉」.
    expect(
      isNearDuplicateRehearsalCard("莫慌，宝宝。我也怕", "莫慌咯宝宝，我也有这种感觉"),
    ).toBe(true);
  });

  it("keeps cards that say different things apart", () => {
    expect(
      isNearDuplicateRehearsalCard("莫说那些了嘛，宝宝", "明天下午三点楼下等你，宝宝"),
    ).toBe(false);
    expect(isNearDuplicateRehearsalCard("要得", "莫得事")).toBe(false);
    // A particle longer is the same ack, but a short different word is not.
    expect(isNearDuplicateRehearsalCard("嗯", "嗯嗯")).toBe(true);
    expect(isNearDuplicateRehearsalCard("晚安", "早安")).toBe(false);
    expect(isNearDuplicateRehearsalCard("哈哈", "好的")).toBe(false);
  });

  it("treats the same words as the same card", () => {
    expect(isNearDuplicateRehearsalCard("要得嘛，宝宝", "要得嘛，宝宝")).toBe(true);
    expect(isNearDuplicateRehearsalCard("要得", "要得嘛")).toBe(true);
    expect(isNearDuplicateRehearsalCard("", "")).toBe(false);
  });
});

describe("dedupeRehearsalCards", () => {
  it("drops the later near-duplicate and reports the fewer cards", () => {
    const cards = [
      { act: "answer", text: "莫说那些了嘛，宝宝", silent: false },
      { act: "logistics", text: "莫说对不起嘛，宝宝", silent: false },
      { act: "acknowledge", text: "要得", silent: false },
    ];
    expect(dedupeRehearsalCards(cards).map((card) => card.act)).toEqual([
      "answer",
      "acknowledge",
    ]);
  });

  it("keeps the not-generated and silent cards untouched", () => {
    // "Could not generate this one" and "不回" are facts about the room,
    // not lines that can duplicate each other.
    const cards = [
      { act: "acknowledge", text: null, silent: false },
      { act: "comfort", text: null, silent: false },
      { act: "silence", text: null, silent: true },
    ];
    expect(dedupeRehearsalCards(cards)).toHaveLength(3);
  });

  it("keeps an ordinary room as it was", () => {
    const cards = [
      { act: "answer", text: "莫说那些了嘛，宝宝", silent: false },
      { act: "comfort", text: "莫得事咯，宝宝", silent: false },
    ];
    expect(dedupeRehearsalCards(cards)).toHaveLength(2);
  });
});
