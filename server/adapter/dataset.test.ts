import { describe, expect, it } from "vitest";
import {
  assistantTextLines,
  buildAdapterDataset,
  buildAdapterDatasetFromInput,
  lineIsHeldOut,
  normalizeLine,
} from "./dataset";
import type { AdapterRecord } from "./types";

/**
 * Cutting the records into adapter training pairs (B9.1).
 *
 * The rules that matter: a burst stays whole, a held-out line never trains,
 * a media or empty line is not a training line, and the input to a pair must
 * contain the question. The preference pairs come from choices the user
 * already made and are kept separate.
 */

let nextId = 1;
function record(
  role: "user" | "assistant",
  content: string,
  minutes = nextId,
  overrides: Partial<AdapterRecord> = {},
): AdapterRecord {
  return { id: nextId++, role, content, timestamp: new Date(1_700_000_000_000 + minutes * 60_000), ...overrides };
}

/** A simple conversation: user, two assistant messages, user, one assistant. */
function conversation(): AdapterRecord[] {
  nextId = 1;
  return [
    record("user", "今天好累"),
    record("assistant", "怎么啦"),
    record("assistant", "跟我说说"),
    record("user", "加班到十点"),
    record("assistant", "抱抱，早点睡"),
  ];
}

describe("the supervised pairs", () => {
  it("keeps a whole burst as the completion", () => {
    const { examples, stats } = buildAdapterDataset(conversation());
    expect(examples).toHaveLength(2);
    expect(examples[0]!.completion).toBe("怎么啦\n跟我说说");
    expect(examples[0]!.context).toEqual([{ role: "user", content: "今天好累" }]);
    expect(examples[0]!.recordIds).toHaveLength(2);
    expect(examples[1]!.completion).toBe("抱抱，早点睡");
    expect(examples[1]!.context.map((message) => message.content)).toEqual(["今天好累", "怎么啦", "跟我说说", "加班到十点"]);
    expect(stats.bursts).toBe(2);
    expect(stats.keptBursts).toBe(2);
    expect(stats.assistantTextRows).toBe(3);
  });

  it("never trains on a held-out line, and drops the whole burst", () => {
    const records = conversation();
    const heldOut = [{ recordId: records[1]!.id!, content: records[1]!.content }];
    const byId = buildAdapterDataset(records, { heldOut: [{ recordId: records[1]!.id! }] });
    expect(byId.examples).toHaveLength(1);
    expect(byId.examples[0]!.completion).toBe("抱抱，早点睡");
    expect(byId.stats.skippedHeldOut).toBe(1);

    const byContent = buildAdapterDataset(records, { heldOut: [{ content: " 怎么啦 " }] });
    expect(byContent.examples).toHaveLength(1);
    expect(byContent.stats.skippedHeldOut).toBe(1);

    expect(lineIsHeldOut(records[1]!, heldOut)).toBe(true);
    expect(lineIsHeldOut(records[4]!, heldOut)).toBe(false);
  });

  it("does not use a burst with no question in front of it", () => {
    nextId = 1;
    const records = [record("assistant", "在吗"), record("user", "在"), record("assistant", "嗯嗯")];
    const { examples } = buildAdapterDataset(records);
    expect(examples).toHaveLength(1);
    expect(examples[0]!.context).toEqual([
      { role: "assistant", content: "在吗" },
      { role: "user", content: "在" },
    ]);
  });

  it("cuts the context at a long silence", () => {
    nextId = 1;
    const early = record("user", "早上的问题", 0);
    const late = record("user", "晚上的问题", 24 * 60);
    const answer = record("assistant", "晚上的回答", 24 * 60 + 1);
    const { examples } = buildAdapterDataset([early, late, answer], { sceneBreakHours: 6 });
    expect(examples[0]!.context).toEqual([{ role: "user", content: "晚上的问题" }]);
  });

  it("drops media rows, empty rows and over-long lines", () => {
    nextId = 1;
    const records = [
      record("user", "看图"),
      record("assistant", "[图片]", 1, { kind: "image" }),
      record("assistant", "  ", 2),
      record("assistant", "x".repeat(50), 3),
      record("user", "字数太多"),
      record("assistant", "短的回答", 4),
    ];
    const { examples, stats } = buildAdapterDataset(records, { maxLineChars: 20 });
    expect(examples).toHaveLength(1);
    expect(examples[0]!.completion).toBe("短的回答");
    expect(stats.assistantTextRows).toBe(2);
  });

  it("drops a burst shorter than the minimum", () => {
    nextId = 1;
    const records = [record("user", "嗯"), record("assistant", "。")];
    const { examples, stats } = buildAdapterDataset(records, { minCompletionChars: 2 });
    expect(examples).toHaveLength(0);
    expect(stats.skippedTooShort).toBe(1);
  });

  it("is deterministic and honours the cap", () => {
    nextId = 1;
    const records: AdapterRecord[] = [];
    for (let i = 0; i < 10; i += 1) {
      records.push(record("user", `问题 ${i}`));
      records.push(record("assistant", `回答 ${i}`));
    }
    const first = buildAdapterDataset(records, { maxExamples: 4 });
    const second = buildAdapterDataset(records, { maxExamples: 4 });
    expect(first.examples).toEqual(second.examples);
    expect(first.examples).toHaveLength(4);
  });

  it("counts the lines that can carry a voice", () => {
    expect(assistantTextLines(conversation())).toBe(3);
  });

  it("normalises whitespace but keeps the words", () => {
    expect(normalizeLine("  你  好 \n 啊 ")).toBe("你 好 啊");
  });
});

describe("the preference pairs", () => {
  it("keeps the user's own choices, without a held-out line", () => {
    const records = conversation();
    const dataset = buildAdapterDatasetFromInput({
      records,
      heldOut: [{ content: "怎么啦" }],
      preferenceSources: [
        { messageId: records[4]!.id!, chosenText: "抱抱你", rejectedText: "早点睡吧", source: "ab" },
        { messageId: records[1]!.id!, chosenText: "怎么了", rejectedText: "怎么啦", source: "rewrite" },
      ],
    });
    expect(dataset.preferences).toHaveLength(1);
    expect(dataset.preferences[0]).toMatchObject({
      chosen: "抱抱你",
      rejected: "早点睡吧",
      source: "ab",
    });
    expect(dataset.preferences[0]!.context.some((message) => message.role === "user")).toBe(true);
  });

  it("drops empty, identical and unknown-message pairs", () => {
    const records = conversation();
    const dataset = buildAdapterDataset(records, {
      preferences: [
        { messageId: records[4]!.id!, chosenText: " ", rejectedText: "x", source: "ab" },
        { messageId: records[4]!.id!, chosenText: "一样", rejectedText: " 一样 ", source: "ab" },
        { messageId: 999_999, chosenText: "a", rejectedText: "b", source: "ab" },
      ],
    });
    expect(dataset.preferences).toHaveLength(0);
  });

  it("deduplicates pairs the same choice produced twice", () => {
    const records = conversation();
    const pair = { messageId: records[4]!.id!, chosenText: "抱抱", rejectedText: "睡觉", source: "ab" as const };
    const dataset = buildAdapterDataset(records, { preferences: [pair, { ...pair }] });
    expect(dataset.preferences).toHaveLength(1);
  });
});
