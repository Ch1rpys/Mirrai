import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";

const getMemoriesByPersonaId = vi.fn();
const getLatestChatSummary = vi.fn();
const retrieveMemories = vi.fn();
const resolveProviderForUser = vi.fn();
const invoke = vi.fn();

const getRelationshipEvents = vi.fn();

vi.mock("./db", () => ({
  getMemoriesByPersonaId: (...a: unknown[]) => getMemoriesByPersonaId(...a),
  getLatestChatSummary: (...a: unknown[]) => getLatestChatSummary(...a),
  getRelationshipEvents: (...a: unknown[]) => getRelationshipEvents(...a),
}));

vi.mock("./chat/retrieval", () => ({
  retrieveMemories: (...a: unknown[]) => retrieveMemories(...a),
  formatMemoriesForPrompt: (memories: any[]) =>
    memories.map((m) => `【相关记忆】${m.title}`).join("\n"),
  formatAnchorsForPrompt: (memories: any[]) =>
    memories.map((m) => `【锚点记忆】${m.title}`).join("\n"),
  splitMemorySections: (memories: any[]) => ({
    anchors: memories.filter((m) => m.category === "anchor" && m.subject !== "said"),
    ordinary: memories.filter((m) => m.category !== "anchor" || m.subject === "said"),
  }),
}));

vi.mock("./llm/user-provider", () => ({
  resolveProviderForUser: (...a: unknown[]) => resolveProviderForUser(...a),
  resolveProviderForPurpose: (...a: unknown[]) => resolveProviderForUser(...a),
  resolveProviderForPurposeWithOwnership: async (params: unknown) => ({
    provider: await resolveProviderForUser(params as any),
    owned: false,
  }),
  /**
   * The ownership matters: the environment-configured provider is the
   * operator's account, and it may only be used when the user has no
   * provider of their own. A provider that came back is the user's own.
   */
  resolveProviderForUserWithOwnership: async (params: unknown) => {
    const provider = await resolveProviderForUser(params as any);
    return { provider, owned: Boolean(provider) };
  },
}));

vi.mock("./llm", () => ({
  llmService: {
    invoke: (...a: unknown[]) => invoke(...a),
    invokeWithProvider: (provider: any, params: any) =>
      provider?.invoke?.(params?.messages, params?.options) ?? Promise.resolve(""),
  },
}));

import { buildFarewellPrompt, fallbackFarewellLetter, writeFarewellLetter } from "./chat/farewell";
import { copy } from "@shared/copy";

/**
 * The layout these snapshots were written for.
 *
 * `buildFarewellPrompt` assembles its system prompt with
 * `buildSystemPrompt`, which falls back to `process.env.PROMPT_LAYOUT`.
 * With `PROMPT_LAYOUT=cache` exported the paragraphs were reordered and
 * the snapshot below failed — the file was only green on a machine that
 * happened not to set the variable. `buildFarewellPrompt` takes no
 * layout option, so the environment is the only seam; pin it here and
 * put it back afterwards (B2.9 test isolation).
 */
const previousPromptLayout = process.env.PROMPT_LAYOUT;

beforeEach(() => {
  process.env.PROMPT_LAYOUT = "classic";
});

afterEach(() => {
  if (previousPromptLayout === undefined) delete process.env.PROMPT_LAYOUT;
  else process.env.PROMPT_LAYOUT = previousPromptLayout;
});

/**
 * The farewell letter.
 *
 * It is the one artefact the graduation mechanism produces, and it used to
 * be written by a persona that had forgotten everything — no memories, no
 * anchors, no summary — so every farewell came out in the same words. And
 * it was written with the server's provider, so a user who had configured
 * their own key got an error at the one moment the product exists for.
 */
function persona(overrides: Record<string, any> = {}) {
  return {
    id: 1,
    userId: 1,
    name: "小A",
    relationshipDesc: "前女友",
    togetherFrom: "2021-06-15",
    togetherTo: null,
    emotionalState: "warm",
    llmProvider: null,
    personaData: { personality: "温柔", speakingStyle: "口语" },
    // The prompt renders "now" in the persona's time zone; without one it
    // falls back to the host TZ and the snapshot differs between a
    // developer machine in Asia/Shanghai and CI in UTC. 12:00Z is 20:00
    // there, which is the 傍晚 the snapshot was written for.
    timezone: "Asia/Shanghai",
    ...overrides,
  } as any;
}

describe("buildFarewellPrompt", () => {
  beforeEach(() => {
    getMemoriesByPersonaId.mockReset();
    getLatestChatSummary.mockReset();
    retrieveMemories.mockReset();
    getMemoriesByPersonaId.mockResolvedValue([]);
    getLatestChatSummary.mockResolvedValue(null);
    getRelationshipEvents.mockResolvedValue([]);
    retrieveMemories.mockResolvedValue([]);
  });

  it("adds the paragraph for each ending, and nothing for a farewell (C6.6)", async () => {
    const now = new Date("2026-06-01T12:00:00Z");
    const base = await buildFarewellPrompt({ persona: persona(), userId: 1, now });
    expect(base.userPrompt).toBe(copy("zh", "prompts.farewellLetter"));
    expect(base.userPrompt).not.toContain("不要说真人现在怎么想");
    // The whole prompt for the default ending is snapshotted: the
    // farewell path must stay exactly what it was.
    expect(base).toMatchSnapshot();

    for (const kind of ["said_it", "reconciled", "not_afraid"] as const) {
      const built = await buildFarewellPrompt({
        persona: persona({ settings: { graduationKind: kind } }),
        userId: 1,
        now,
      });
      expect(built.userPrompt).toContain(copy("zh", `prompt.farewellKind.${kind}`));
      expect(built.userPrompt).toContain("不要说真人现在怎么想");
      expect(built.userPrompt).not.toBe(base.userPrompt);
    }
  });

  it("puts the milestones into the letter's context", async () => {
    getMemoriesByPersonaId.mockResolvedValue([
      { id: 1, title: "第一次一起看海", category: "milestone", description: "在青岛" },
    ]);
    retrieveMemories.mockResolvedValue([
      { id: 1, title: "第一次一起看海", category: "milestone" },
    ]);

    const result = await buildFarewellPrompt({ persona: persona(), userId: 1 });

    expect(result.memoryCount).toBe(1);
    expect(result.systemPrompt).toContain("第一次一起看海");
    // The name is not in the instruction — see above.
    expect(result.userPrompt).not.toContain("小A");
  });

  it("asks for the letter in the persona's own voice", async () => {
    const result = await buildFarewellPrompt({ persona: persona(), userId: 1 });
    /**
     * "Your own voice" — not the name.
     *
     * The name is the user's own writing, or a character's name out of
     * a PNG card somebody else made, and interpolated into an
     * instruction it was an instruction the app handed to the model on
     * purpose.
     */
    expect(result.userPrompt).toContain("你自己的口吻");
    expect(result.userPrompt).not.toContain("小A");
    expect(result.userPrompt).toMatch(/200-400/);
  });

  it("writes an English letter for an English user", async () => {
    const result = await buildFarewellPrompt({
      persona: persona(),
      userId: 1,
      locale: "en",
    });
    expect(result.userPrompt).toMatch(/farewell letter/i);
    expect(result.userPrompt).toMatch(/200 and 400/);
  });
});

describe("writeFarewellLetter", () => {
  beforeEach(() => {
    getMemoriesByPersonaId.mockReset();
    getLatestChatSummary.mockReset();
    retrieveMemories.mockReset();
    resolveProviderForUser.mockReset();
    invoke.mockReset();
    getMemoriesByPersonaId.mockResolvedValue([]);
    getLatestChatSummary.mockResolvedValue(null);
    getRelationshipEvents.mockResolvedValue([]);
    retrieveMemories.mockResolvedValue([]);
  });

  it("uses the user's own provider when there is one", async () => {
    resolveProviderForUser.mockResolvedValue({
      invoke: vi.fn().mockResolvedValue("用户的供应商写的信"),
    });

    const letter = await writeFarewellLetter({ persona: persona(), userId: 1 });

    expect(letter).toBe("用户的供应商写的信");
    expect(resolveProviderForUser).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 1 }),
    );
    expect(invoke).not.toHaveBeenCalled();
  });

  it("falls back to the server's provider when the user has none", async () => {
    resolveProviderForUser.mockResolvedValue(undefined);
    invoke.mockResolvedValue("服务器供应商写的信");

    const letter = await writeFarewellLetter({ persona: persona(), userId: 1 });

    expect(letter).toBe("服务器供应商写的信");
    expect(invoke).toHaveBeenCalled();
  });

  it("still writes a letter when every provider fails", async () => {
    // The user has already said goodbye. A broken provider must not undo
    // the ritual.
    resolveProviderForUser.mockRejectedValue(new Error("no key"));
    invoke.mockRejectedValue(new Error("no key either"));

    const letter = await writeFarewellLetter({ persona: persona(), userId: 1 });

    expect(letter).toContain("小A");
    expect(letter.length).toBeGreaterThan(20);
  });

  it("still writes a letter when the provider returns nothing", async () => {
    resolveProviderForUser.mockResolvedValue({
      invoke: vi.fn().mockResolvedValue("   "),
    });

    const letter = await writeFarewellLetter({ persona: persona(), userId: 1 });

    expect(letter).toContain("小A");
  });

  it("speaks in the persona's voice in the fallback letter", () => {
    const letter = fallbackFarewellLetter(persona());
    expect(letter).toContain("小A");
    expect(letter).not.toContain("Error");
  });
});
