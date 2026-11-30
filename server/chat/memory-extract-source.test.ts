import { describe, expect, it, vi, beforeEach } from "vitest";

/**
 * Where a memory came from.
 *
 * A fact the persona said in the conversation is reconstructed speech,
 * not a fact about them. The extractor used to store it as an anchor
 * all the same.
 */

const getLastExtractionAt = vi.fn();
const getMessagesSince = vi.fn();
const getMemoriesByPersonaId = vi.fn();
const createMemory = vi.fn();
const markMemoryExtracted = vi.fn();
const markMemoryAttempted = vi.fn();
const claimMemoryExtraction = vi.fn();
const releaseMemoryExtraction = vi.fn();

vi.mock("../db", () => ({
  getLastExtractionAt: (...a: unknown[]) => getLastExtractionAt(...a),
  getMessagesSince: (...a: unknown[]) => getMessagesSince(...a),
  getMemoriesByPersonaId: (...a: unknown[]) => getMemoriesByPersonaId(...a),
  createMemory: (...a: unknown[]) => createMemory(...a),
  markMemoryExtracted: (...a: unknown[]) => markMemoryExtracted(...a),
  markMemoryAttempted: (...a: unknown[]) => markMemoryAttempted(...a),
  claimMemoryExtraction: (...a: unknown[]) => claimMemoryExtraction(...a),
  releaseMemoryExtraction: (...a: unknown[]) => releaseMemoryExtraction(...a),
}));

const invoke = vi.fn();
vi.mock("../llm", () => ({
  llmService: { invoke: (...a: unknown[]) => invoke(...a) },
}));

import { extractMemories } from "./memory-extract";

const NOW = new Date("2026-01-15T12:00:00Z");

const persona = {
  id: 1,
  userId: 1,
  name: "小A",
  emotionalState: "warm",
} as any;

const conversation = [
  { id: 10, role: "user", content: "今天好累", createdAt: NOW },
  { id: 11, role: "assistant", content: "我周三下午有课", createdAt: NOW },
];

beforeEach(() => {
  for (const fn of [
    getLastExtractionAt,
    getMessagesSince,
    getMemoriesByPersonaId,
    createMemory,
    markMemoryExtracted,
    markMemoryAttempted,
    claimMemoryExtraction,
    releaseMemoryExtraction,
    invoke,
  ]) {
    fn.mockReset();
  }
  getLastExtractionAt.mockResolvedValue(null);
  getMessagesSince.mockResolvedValue(conversation);
  getMemoriesByPersonaId.mockResolvedValue([]);
  createMemory.mockResolvedValue(1);
  markMemoryExtracted.mockResolvedValue(undefined);
  markMemoryAttempted.mockResolvedValue(undefined);
  claimMemoryExtraction.mockResolvedValue(true);
  releaseMemoryExtraction.mockResolvedValue(undefined);
});

describe("the source of an extracted memory", () => {
  it("stores a fact the persona said as a ledger entry, not an anchor", async () => {
    invoke.mockResolvedValue(JSON.stringify([
      { title: "周三下午有课", category: "anchor", subject: "them", line: 2 },
    ]));

    const result = await extractMemories({ persona, userId: 1, now: NOW });

    expect(createMemory).toHaveBeenCalledTimes(1);
    expect(createMemory.mock.calls[0][0]).toMatchObject({
      title: "周三下午有课",
      subject: "said",
      category: "memory",
      importance: 1,
      source: "chat",
      messageId: 11,
    });
    expect(result.fromPersona).toBe(1);
    expect(result.added).toEqual([{ id: 1, title: "周三下午有课", subject: "said" }]);
    expect(systemOf()).toContain("重建出来的");
  });

  it("stores a fact the user said", async () => {
    invoke.mockResolvedValue(JSON.stringify([
      { title: "今天好累", category: "memory", subject: "me", line: 1 },
    ]));

    const result = await extractMemories({ persona, userId: 1, now: NOW });

    expect(createMemory).toHaveBeenCalledTimes(1);
    expect(createMemory.mock.calls[0][0].messageId).toBe(10);
    expect(result.fromPersona).toBe(0);
    expect(result.added).toHaveLength(1);
  });

  it("drops an item that has no line", async () => {
    invoke.mockResolvedValue(JSON.stringify([
      { title: "周三下午有课", category: "anchor", subject: "them" },
    ]));

    const result = await extractMemories({ persona, userId: 1, now: NOW });

    expect(createMemory).not.toHaveBeenCalled();
    expect(result.skipped).toBe(1);
    expect(result.fromPersona).toBe(0);
  });

  it("keeps a fact the other person said in an uploaded transcript", async () => {
    invoke.mockResolvedValue(JSON.stringify([
      { title: "周三下午有课", category: "anchor", subject: "them", line: 2 },
    ]));

    const result = await extractMemories({
      persona,
      userId: 1,
      now: NOW,
      history: conversation,
    });

    expect(createMemory).toHaveBeenCalledTimes(1);
    expect(createMemory.mock.calls[0][0].messageId).toBe(11);
    expect(result.fromPersona).toBe(0);
    expect(result.added).toHaveLength(1);
    const system = systemOf();
    expect(system).toContain("line");
    expect(system).not.toContain("重建出来的");
    expect(system).not.toContain("reconstructed speech");
  });

  it("asks for the persona's own words instead of ruling them out (B6.9)", async () => {
    /**
     * The instruction used to open with "关于对方的事实只能来自用户说的
     * 话" — so the extractor was told the persona's own checkable line
     * was not a source, and the ledger stayed empty even when they said
     * something verifiable ("我一般六点下班"). The sentence now says
     * they are extracted and kept as what they said, and that the line
     * has to point at the line the memory really came from.
     */
    invoke.mockResolvedValue("[]");
    await extractMemories({ persona, userId: 1, now: NOW });
    const system = systemOf();
    expect(system).toContain("分身说过的");
    expect(system).toContain("仍要提取");
    expect(system).toContain("line");
    expect(system).not.toContain("只能来自用户说的话");

    invoke.mockClear();
    await extractMemories({ persona, userId: 1, now: NOW, locale: "en" });
    expect(systemOf()).toContain("still extract");
    expect(systemOf()).not.toContain("may only come from what the user said");
  });

  it("marks a fact the user asserted about the persona as a chat assertion (B6.9)", async () => {
    /**
     * The persona says reconstructed lines too, so a fact about them
     * that cites the *user's* line is the user's assertion, not the
     * persona's own confirmation. The provenance on the row is what the
     * fact check reads (B6.6): a chat memory that is not `said` can only
     * be weak support.
     */
    invoke.mockResolvedValue(JSON.stringify([
      { title: "小A周三有课", category: "anchor", subject: "them", line: 1 },
    ]));

    const result = await extractMemories({ persona, userId: 1, now: NOW });

    expect(createMemory).toHaveBeenCalledTimes(1);
    expect(createMemory.mock.calls[0][0]).toMatchObject({
      title: "小A周三有课",
      subject: "them",
      source: "chat",
      messageId: 10,
    });
    expect(result.fromPersona).toBe(0);
  });

  it("says the same thing in English, and only for an in-app conversation", async () => {
    invoke.mockResolvedValue("[]");
    await extractMemories({ persona, userId: 1, now: NOW, locale: "en" });
    expect(systemOf()).toContain("reconstructed speech");

    invoke.mockClear();
    await extractMemories({
      persona,
      userId: 1,
      now: NOW,
      locale: "en",
      history: conversation,
    });
    const system = systemOf();
    expect(system).toContain("line");
    expect(system).not.toContain("reconstructed speech");
  });
});

/** The system prompt the extractor just sent. */
function systemOf(): string {
  const call = invoke.mock.calls.at(-1)?.[0] as { messages: Array<{ content: string }> };
  return call.messages[0].content;
}
