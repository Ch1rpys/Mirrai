import { afterAll, describe, expect, it } from "vitest";
import {
  createCollectedMessages,
  createFidelityFeedback,
  createFidelityPair,
  createPersona,
  deleteUserAccount,
  saveEvalCases,
} from "../db";
import { loadAdapterDataset, loadAdapterSource } from "./data";

/**
 * The adapter's database read (B9.1).
 *
 * The real queries are exercised here: the records in their stored order, the
 * held-out evaluation cases, the A/B pairs and the rewrites. The cut that
 * follows is checked from the same source, so the database glue and the pure
 * splitter are tested together rather than only separately.
 */

const userId = 9_960_000 + Math.floor(Math.random() * 10_000);
const created: number[] = [];

async function persona(name: string): Promise<number> {
  const id = await createPersona({ userId, name });
  created.push(id);
  return id;
}

function at(minutes: number): Date {
  return new Date(1_700_000_000_000 + minutes * 60_000);
}

describe.skipIf(!process.env.DATABASE_URL)("the adapter's database read", () => {
  afterAll(async () => {
    for (const id of created) {
      await deleteUserAccount(userId).catch(() => undefined);
      // The user row may not exist (the tests only need the id), so a
      // failure here is not a real failure.
      expect(typeof id).toBe("number");
    }
  });

  it("reads records, held-out lines, A/B pairs and rewrites", async () => {
    const personaId = await persona("adapter-data");
    const rows = [
      { role: "user", content: "今天好累", timestamp: at(0) },
      { role: "assistant", content: "怎么啦", timestamp: at(1) },
      { role: "assistant", content: "跟我说说", timestamp: at(2) },
      { role: "user", content: "加班到十点", timestamp: at(3) },
      { role: "assistant", content: "抱抱，早点睡", timestamp: at(4) },
    ].map((row, index) => ({
      userId,
      personaId,
      source: "wechat",
      role: row.role,
      content: row.content,
      timestamp: row.timestamp,
      idempotencyKey: `adapter-${personaId}-${index}`,
    }));
    await createCollectedMessages(rows as never);
    const loaded = await loadAdapterSource(personaId, userId);
    expect(loaded.records).toHaveLength(5);
    expect(loaded.assistantTextRows).toBe(3);
    expect(loaded.records.map((record) => record.content)).toEqual([
      "今天好累", "怎么啦", "跟我说说", "加班到十点", "抱抱，早点睡",
    ]);

    const assistantIds = loaded.records
      .filter((record) => record.role === "assistant")
      .map((record) => record.id!);
    // One line is held out for evaluation.
    await saveEvalCases(personaId, userId, [{
      context: loaded.records.slice(0, 1).map((record) => ({
        id: record.id,
        role: record.role,
        content: record.content,
        timestamp: record.timestamp,
      })),
      expected: {
        id: assistantIds[0],
        role: "assistant",
        content: "怎么啦",
        timestamp: at(1),
      },
      source: "collected",
    }]);

    // The A/B pair: both answers are to the same user line.
    await createFidelityPair({
      userId,
      personaId,
      messageId: assistantIds[2]!,
      chosenText: "抱抱你，今天辛苦了",
      rejectedText: "早点休息",
      features: null,
    });
    // The rewrite: the user writes what they would have said instead.
    await createFidelityFeedback({
      userId,
      personaId,
      messageId: assistantIds[2]!,
      reason: "word",
      rewrite: "抱抱，今天真的辛苦了",
    });

    const withPreferences = await loadAdapterSource(personaId, userId);
    expect(withPreferences.heldOut.map((line) => line.content)).toContain("怎么啦");
    const sources = withPreferences.preferenceSources.map((pair) => pair.source).sort();
    expect(sources).toEqual(["ab", "rewrite"]);
    const rewrite = withPreferences.preferenceSources.find((pair) => pair.source === "rewrite")!;
    expect(rewrite.chosenText).toBe("抱抱，今天真的辛苦了");
    expect(rewrite.rejectedText).toBe("抱抱，早点睡");

    const { dataset } = await loadAdapterDataset(personaId, userId);
    // The burst containing the held-out line is dropped whole; the other two
    // bursts survive.
    expect(dataset.examples.map((example) => example.completion)).toEqual([
      "抱抱，早点睡",
    ]);
    // Two preference pairs, both against the same answer's context.
    expect(dataset.preferences.length).toBe(2);
    for (const pair of dataset.preferences) {
      expect(pair.context.length).toBeGreaterThan(0);
    }
  });

  it("cuts nothing from a persona with no records", async () => {
    const personaId = await persona("adapter-empty");
    const loaded = await loadAdapterSource(personaId, userId);
    expect(loaded.records).toHaveLength(0);
    expect(loaded.heldOut).toHaveLength(0);
    expect(loaded.preferenceSources).toHaveLength(0);
    expect(loaded.assistantTextRows).toBe(0);
    const { dataset } = await loadAdapterDataset(personaId, userId);
    expect(dataset.examples).toHaveLength(0);
    expect(dataset.preferences).toHaveLength(0);
  });
});
