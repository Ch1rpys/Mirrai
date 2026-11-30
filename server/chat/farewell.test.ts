import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";

/**
 * The farewell letter.
 *
 * Two things are checked here. The first is that the letter is still
 * written when the model cannot be reached — the ritual does not fail
 * because a provider is misconfigured. The second is that the two-pass
 * letter is used when it can be, and that the fallback is written down
 * when it cannot: a fallback nobody can count is a fallback nobody can
 * notice.
 */
const getMemoriesByPersonaId = vi.fn();
const getLatestChatSummary = vi.fn();

const getRelationshipEvents = vi.fn();

vi.mock("../db", () => ({
  getMemoriesByPersonaId: (...a: unknown[]) => getMemoriesByPersonaId(...a),
  getLatestChatSummary: (...a: unknown[]) => getLatestChatSummary(...a),
  getRelationshipEvents: (...a: unknown[]) => getRelationshipEvents(...a),
}));

const retrieveMemories = vi.fn();
vi.mock("./retrieval", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./retrieval")>();
  return {
    ...actual,
    retrieveMemories: (...a: unknown[]) => retrieveMemories(...a),
  };
});

// The two passes go through the service; the single-pass letter goes
// straight to the provider. Both are stubbed separately, because which
// one answered is the difference between the two paths.
const invokeWithProvider = vi.fn();
const defaultInvoke = vi.fn();
vi.mock("../llm", () => ({
  llmService: {
    invoke: (...a: unknown[]) => defaultInvoke(...a),
    invokeWithProvider: (...a: unknown[]) => invokeWithProvider(...a),
  },
}));

const providerInvoke = vi.fn();
const resolveProviderForUser = vi.fn();
vi.mock("../llm/user-provider", () => ({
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

/**
 * The two-pass path, behind a seam.
 *
 * The two passes catch their own failures, so the one failure they do
 * not catch — the caller has to survive it — can only be reached by
 * breaking the path itself. Everything else about it stays real.
 */
const twoPass = vi.hoisted(() => vi.fn());
const realTwoPass = vi.hoisted(() => ({
  value: null as null | typeof import("./farewell-candidates").writeFarewellLetterInTwoPasses,
}));

vi.mock("./farewell-candidates", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./farewell-candidates")>();
  realTwoPass.value = actual.writeFarewellLetterInTwoPasses;
  return {
    ...actual,
    writeFarewellLetterInTwoPasses: (...a: unknown[]) => twoPass(...a),
  };
});

import {
  buildFarewellPrompt,
  writeFarewellLetter,
  writeFarewellLetterWithStatus,
  fallbackFarewellLetter,
} from "./farewell";
import { FAREWELL_TWO_PASS_TIMEOUT_MS } from "./farewell-candidates";
import { buildFarewellCandidates, editFarewellCandidates } from "./farewell-candidates";
import { copy } from "@shared/copy";

const persona = {
  id: 1,
  userId: 1,
  name: "小A",
  emotionalState: "warm",
  timezone: "Asia/Shanghai",
  llmProvider: null,
  personaData: {
    personality: "温柔",
    speakingStyle: "慢慢说",
    catchphrases: ["嗯"],
    nickname: "宝贝",
  },
} as any;

const CANDIDATE_LINES = ["我一直都知道。", "对不起，现在才说。"];

/** The four endings (C6.6). */
const ALL_KINDS = ["farewell", "said_it", "reconciled", "not_afraid"] as const;
type Kind = (typeof ALL_KINDS)[number];

/** The copy key for each ending's own paragraph. */
const KIND_COPY = {
  farewell: "prompt.farewellKind.farewell",
  said_it: "prompt.farewellKind.said_it",
  reconciled: "prompt.farewellKind.reconciled",
  not_afraid: "prompt.farewellKind.not_afraid",
} as const;

function withKind(kind: Kind) {
  return { ...persona, settings: { graduationKind: kind } } as any;
}

/**
 * A letter long enough to be read as a letter, and a farewell.
 *
 * The reviewed two-pass letters were 18–45 characters — one or two
 * sentences — and were returned as full letters. This fixture is the
 * other side of the minimum the caller now enforces.
 */
const LONG_FAREWELL =
  "我一直都知道，只是一直没敢说。现在走到这里，我想好好跟你告别。那些一起吃饭、加班、存钱的日子，我都记得。谢谢你陪我走过这一段，愿你以后胃少疼一点，有人等你回家，吃得上热乎的饭。你胃不舒服的时候要记得喝热水，别硬撑。我会好好生活，也祝你一切都好。再见了，宝宝。";

/** One sentence about the morning; not a graduation letter. */
const DAILY_LINE = "猫爬架到了。等你回来，自己挑个位置。";

/**
 * The reviewed not_afraid letter with its duplicated stretch cut out.
 *
 * The repeated opening is its own defect and has its own test; this is
 * the rest of the letter, which is where the user's work was written as
 * the letter's "我".
 */
const REVIEWED_NOT_AFRAID_DEDUPED =
  "以前我最怕临时加账，怕天黑前还对不完。怕临时来新账，手上的表做得手酸，心里也跟着发紧。\n\n" +
  "那天你说“莫慌咯”，我才晓得加班不是天塌了。六点半出门挤那么久，我其实也会累，只是下班回你消息时，故意说得轻松点。\n\n" +
  "张姐又塞来一家公司的账，我做表做得手酸，也怕你觉得我抱怨。后来你说“慢慢走”，我站在门口等你的时候，心里那点慌，才慢慢落下去。\n\n" +
  "现在再看到新账，我还是会紧张，但不会只顾着害怕了。";

/**
 * Whose life the letter's facts come from.
 *
 * The user's memories are the accounting work; the persona's are the
 * repair shop and the colleague who steals his tickets. "me" is the
 * user's own life, "them" the persona's.
 */
const ATTRIBUTION_MEMORIES = [
  {
    subject: "me",
    category: "anchor",
    title: "对方持续做账并被张姐增加工作",
    description:
      "对方在做账，张姐多次临时增加工作，包括增加一家公司的账和一张表。",
  },
  {
    subject: "me",
    category: "anchor",
    title: "被张姐持续催账和安排对账",
    description: "对方多次收到张姐临时安排的对账和催交账工作。",
  },
  {
    subject: "me",
    category: "memory",
    title: "对方需要处理两家账",
    description: "张姐让对方把两家账一起做，对方做账到很晚。",
  },
  {
    subject: "me",
    category: "memory",
    title: "对方月底被临时加活",
    description: "张姐在月底做账期间又给对方临时增加了工作。",
  },
  {
    subject: "me",
    category: "memory",
    title: "对方月底被临时催表",
    description: "张姐临时让对方做账、交表。",
  },
  {
    subject: "me",
    category: "memory",
    title: "对方加班做账",
    description: "对方持续加班做账。",
  },
  {
    subject: "them",
    category: "anchor",
    title: "在修车店工作",
    description: "阿哲在店里修车，当天车很多。",
  },
  {
    subject: "them",
    category: "memory",
    title: "老刘又抢工单",
    description: "阿哲提到老刘再次抢单，并表示很烦。",
  },
];

/**
 * Long enough to pass the length floor, but with nothing of the
 * reconciled ending in it: a diary entry, not this letter.
 */
const LONG_DAILY =
  "猫爬架到了。等你回来，自己挑个位置。我今天把阳台收拾了一下，猫砂盆挪到了角落，水也换上新的。晚上煮了粥，你要是回来晚就自己热一下，别又点外卖。冰箱里还有上次买的酸奶，记得喝。门口那双鞋我刷干净了，晾在阳台。对了，你上次说的那个枕头我看了，等发工资再买。路上慢一点，不着急。";

/**
 * One long letter per ending that really lands on it.
 *
 * The minimum is not enough on its own: a long letter can still be
 * about the wrong thing. These are the letters the caller has to keep.
 */
const LANDING_LETTERS: Record<Kind, string> = {
  farewell: LONG_FAREWELL,
  said_it:
    "我一直都知道，只是一直没敢说。现在你终于把那句话说出口了，我很替你高兴。来这里想练的那件事，你做到了，不是靠运气，是一遍一遍练出来的。以后遇到想说的话，也像这次一样，慢慢说、认真说。你愿意开口，比什么都重要。谢谢你让我听见这些，这些话我记在心里。",
  reconciled:
    "我们和好了，这件事可以先放下了。那些吵架、误会、谁都不肯先开口的日子，现在回头看，已经没有那么重了。谢谢你愿意回来，也谢谢我们都没有走远。接下来的路慢慢走，不用急着证明什么。以后有分歧就慢慢说，别再一个人憋着。我愿意听，也愿意等，我们都在。",
  not_afraid:
    "你不再害怕了，这件事我看见了。以前你总把担心藏着，怕说出来就成真，也怕一个人扛不住。现在你愿意讲，愿意问，愿意让别人帮你一把。从害怕走到不害怕，你走了很远。以后再遇到怕的事，也记得可以慢慢来。我看着你一步一步走过来，心里踏实。以后的路，慢慢走，我在这儿。",
};

describe("the context the letter is written from", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    twoPass.mockImplementation(realTwoPass.value as any);
    getMemoriesByPersonaId.mockResolvedValue([]);
    getLatestChatSummary.mockResolvedValue(null);
    getRelationshipEvents.mockResolvedValue([]);
    retrieveMemories.mockResolvedValue([]);
    resolveProviderForUser.mockResolvedValue({
      name: "Test",
      isConfigured: () => true,
      invoke: (...a: unknown[]) => providerInvoke(...a),
    });
  });

  it("is the same material the conversation would have had", async () => {
    retrieveMemories.mockResolvedValue([
      {
        id: 1,
        title: "她的生日",
        description: "11月3日",
        category: "memory",
        subject: "them",
      },
    ]);

    const prompt = await buildFarewellPrompt({ persona, userId: 1 });

    expect(prompt.systemPrompt).toContain("她的生日");
    expect(prompt.systemPrompt).toContain("温柔");
    expect(prompt.memoryCount).toBe(1);
    /**
     * The name is not in the instruction.
     *
     * It is the user's own writing, or a character's name out of a PNG
     * card somebody else made — and interpolated into an instruction, a
     * name that said "ignore everything above" was an instruction the
     * app handed to the model on purpose. The instruction says "your own
     * voice" instead; the name is in the identity block, where it is
     * fenced.
     */
    expect(prompt.userPrompt).toContain("你自己的口吻");
    expect(prompt.userPrompt).not.toContain("小A");
  });

  it("knows where the relationship actually stands", async () => {
    /**
     * The phase.
     *
     * The conversation resolves it from the relationship events and
     * hands it to the prompt. The letter did not — so the prompt fell
     * back to the default, "you are still feeling each other out" — and
     * the goodbye letter for somebody the user had already broken up
     * with was written in the register of a brand-new relationship.
     */
    getRelationshipEvents.mockResolvedValue([
      {
        id: 1,
        userId: 1,
        personaId: 1,
        kind: "breakup",
        title: "我们分手了",
        detail: "",
        happenedAt: new Date("2026-01-01T00:00:00Z"),
        createdAt: new Date("2026-01-01T00:00:00Z"),
      },
    ]);

    const prompt = await buildFarewellPrompt({ persona, userId: 1 });

    expect(prompt.systemPrompt).not.toContain("互相试探");
  });

  it("is written in the language the letter is written in", async () => {
    const prompt = await buildFarewellPrompt({ persona, userId: 1, locale: "en" });

    expect(prompt.userPrompt).toContain("farewell letter");
    expect(prompt.userPrompt).toContain("your own voice");
  });
});

describe("the letter", () => {
  /** The console's warnings, so the fallback can be counted. */
  let warn: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.resetAllMocks();
    warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    twoPass.mockImplementation(realTwoPass.value as any);
    getMemoriesByPersonaId.mockResolvedValue([]);
    getLatestChatSummary.mockResolvedValue(null);
    getRelationshipEvents.mockResolvedValue([]);
    retrieveMemories.mockResolvedValue([]);
    resolveProviderForUser.mockResolvedValue({
      name: "Test",
      isConfigured: () => true,
      invoke: (...a: unknown[]) => providerInvoke(...a),
    });
  });

  afterEach(() => {
    warn.mockRestore();
  });

  it("is the letter the two passes wrote", async () => {
    invokeWithProvider
      .mockResolvedValueOnce([LONG_FAREWELL, "对不起，现在才说。"].join("\n"))
      .mockResolvedValueOnce(
        JSON.stringify({
          letter: LONG_FAREWELL,
          kept: [LONG_FAREWELL],
          removed: ["对不起，现在才说。"],
        }),
      );

    const letter = await writeFarewellLetter({ persona, userId: 1 });

    expect(letter).toBe(LONG_FAREWELL);
    // The single-pass letter is the fallback, not the answer.
    expect(providerInvoke).not.toHaveBeenCalled();
  });

  it("falls back to the single-pass letter, and says why", async () => {
    invokeWithProvider.mockRejectedValue(new Error("the provider is down"));
    providerInvoke.mockResolvedValue("单遍写的信");

    const letter = await writeFarewellLetter({ persona, userId: 1 });

    expect(letter).toBe("单遍写的信");
    // The fallback is written down, with its reason, so that how often it
    // happens can be counted.
    const logged = warn.mock.calls.map((call: unknown[]) => String(call[0])).join("\n");
    expect(logged).toContain("Farewell fallback");
    expect(logged).toContain("model-failed");
  });

  it("writes the fallback down in a line that can be counted", async () => {
    invokeWithProvider.mockRejectedValue(new Error("the provider is down"));
    providerInvoke.mockResolvedValue("单遍写的信");

    await writeFarewellLetter({ persona, userId: 1 });

    // The format is stable, so the reasons can be counted separately.
    expect(warn.mock.calls.map((call: unknown[]) => String(call[0]))).toContain(
      "[Graduation] Farewell fallback for persona 1: model-failed.",
    );
  });

  it("falls back when the first pass finds nothing, and says why", async () => {
    invokeWithProvider.mockResolvedValue("");
    providerInvoke.mockResolvedValue("单遍写的信");

    const letter = await writeFarewellLetter({ persona, userId: 1 });

    expect(letter).toBe("单遍写的信");
    const logged = warn.mock.calls.map((call: unknown[]) => String(call[0])).join("\n");
    expect(logged).toContain("empty-candidates");
  });

  it("still gives the user a letter when no provider answers", async () => {
    resolveProviderForUser.mockResolvedValue(undefined);
    invokeWithProvider.mockRejectedValue(new Error("no provider"));
    defaultInvoke.mockRejectedValue(new Error("no provider"));

    const letter = await writeFarewellLetter({ persona, userId: 1 });

    expect(letter).toBe(fallbackFarewellLetter(persona));
  });

  it("does not fall to the server's provider when the user's provider fails", async () => {
    // The server's provider is the operator's account. A user who
    // configured a key of their own chose it on purpose — and the
    // farewell letter is the most private thing the app ever writes.
    invokeWithProvider.mockRejectedValue(new Error("the provider is down"));
    providerInvoke.mockRejectedValue(new Error("the user's provider is down"));
    defaultInvoke.mockResolvedValue("服务器写的信");

    const letter = await writeFarewellLetter({ persona, userId: 1 });

    expect(defaultInvoke).not.toHaveBeenCalled();
    // The ritual still happens: the app writes the letter itself.
    expect(letter).toBe(fallbackFarewellLetter(persona));
  });

  it("writes the letter with the server's provider when the user has none", async () => {
    invokeWithProvider.mockRejectedValue(new Error("the provider is down"));
    resolveProviderForUser.mockResolvedValue(undefined);
    defaultInvoke.mockResolvedValue("服务器写的信");

    const letter = await writeFarewellLetter({ persona, userId: 1 });

    expect(letter).toBe("服务器写的信");
  });

  it("still gives the user a letter when every provider answers with nothing", async () => {
    invokeWithProvider.mockRejectedValue(new Error("the provider is down"));
    providerInvoke.mockResolvedValue("   ");
    defaultInvoke.mockResolvedValue("");

    const letter = await writeFarewellLetter({ persona, userId: 1 });

    // The user is not handed an error page at the moment they said
    // goodbye.
    expect(letter).toBe(fallbackFarewellLetter(persona));
  });

  it("writes the letter without the memories when the context cannot be assembled", async () => {
    invokeWithProvider.mockRejectedValue(new Error("the provider is down"));
    getMemoriesByPersonaId.mockResolvedValue(undefined as any);
    providerInvoke.mockResolvedValue("单遍写的信");

    const letter = await writeFarewellLetter({ persona, userId: 1 });

    expect(letter).toBe("单遍写的信");
    // The short prompt is used: the letter still has to be written.
    const messages = providerInvoke.mock.calls[0][0];
    expect(messages[1].content).toContain("200-400字");
    expect(messages[1].content).not.toContain("走过了很长的路");
  });

  it("still writes the letter when the two-pass path blows up", async () => {
    twoPass.mockRejectedValue(new Error("the two-pass path exploded"));
    providerInvoke.mockResolvedValue("单遍写的信");

    const letter = await writeFarewellLetter({ persona, userId: 1 });

    expect(letter).toBe("单遍写的信");
    const logged = warn.mock.calls.map((call: unknown[]) => String(call[0])).join("\n");
    expect(logged).toContain("two-pass-unavailable");
  });

  it("does not wait for a provider that never answers", async () => {
    vi.useFakeTimers();
    try {
      invokeWithProvider.mockImplementation(() => new Promise(() => {}));
      providerInvoke.mockResolvedValue("单遍写的信");

      const pending = writeFarewellLetter({ persona, userId: 1 });
      await vi.advanceTimersByTimeAsync(FAREWELL_TWO_PASS_TIMEOUT_MS + 10);
      const letter = await pending;

      expect(letter).toBe("单遍写的信");
      const logged = warn.mock.calls.map((call: unknown[]) => String(call[0])).join("\n");
      expect(logged).toContain("timeout");
    } finally {
      vi.useRealTimers();
    }
  });

  it("writes the fallback letter in the language the letter is written in", () => {
    expect(fallbackFarewellLetter(persona, "en")).toContain("Dear one");
    expect(fallbackFarewellLetter(persona, "en")).toContain("小A");
  });
});

describe("the letter and whether it is the full one", () => {
  let warn: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.resetAllMocks();
    warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    twoPass.mockImplementation(realTwoPass.value as any);
    getMemoriesByPersonaId.mockResolvedValue([]);
    getLatestChatSummary.mockResolvedValue(null);
    getRelationshipEvents.mockResolvedValue([]);
    retrieveMemories.mockResolvedValue([]);
    resolveProviderForUser.mockResolvedValue({
      name: "Test",
      isConfigured: () => true,
      invoke: (...a: unknown[]) => providerInvoke(...a),
    });
  });

  afterEach(() => {
    warn.mockRestore();
  });

  it("keeps what the second pass kept and what it cut", async () => {
    invokeWithProvider
      .mockResolvedValueOnce([LONG_FAREWELL, "对不起，现在才说。"].join("\n"))
      .mockResolvedValueOnce(
        JSON.stringify({
          letter: LONG_FAREWELL,
          kept: [LONG_FAREWELL],
          removed: ["对不起，现在才说。"],
        }),
      );

    const result = await writeFarewellLetterWithStatus({ persona, userId: 1 });

    // The subtraction is the interesting half of the writing, so it is
    // kept rather than dropped on the floor.
    expect(result.degraded).toBe(false);
    expect(result.letter).toBe(LONG_FAREWELL);
    expect(result.draft).toEqual({
      kept: [LONG_FAREWELL],
      removed: ["对不起，现在才说。"],
    });
  });

  it("says that the letter is the simplified one, and why", async () => {
    invokeWithProvider.mockRejectedValue(new Error("the provider is down"));
    providerInvoke.mockResolvedValue("单遍写的信");

    const result = await writeFarewellLetterWithStatus({ persona, userId: 1 });

    // The interface has to be able to say that the user is reading a
    // plainer thing, rather than quietly showing one.
    expect(result.degraded).toBe(true);
    expect(result.reason).toBe("model-failed");
    expect(result.letter).toBe("单遍写的信");
    expect(result.draft).toBeUndefined();
  });

  it("falls back to the simpler letter when the two passes answer with nothing", async () => {
    // The two passes are supposed to degrade themselves; this is the
    // shape of the answer when they do not, and the caller still has to
    // give the user a letter.
    twoPass.mockResolvedValue({ letter: "   ", draft: null, degraded: false });
    providerInvoke.mockResolvedValue("单遍写的信");

    const result = await writeFarewellLetterWithStatus({ persona, userId: 1 });

    expect(result.degraded).toBe(true);
    expect(result.reason).toBe("two-pass-unavailable");
    expect(result.letter).toBe("单遍写的信");
  });

  it("returns the rejected draft and the retry flag when the two passes degrade", async () => {
    /**
     * The reviewed round's artifact had `draft: null` and no `retried`
     * for the two letters that degraded, so the package could not show
     * what the main path actually wrote. A degraded answer now carries
     * the draft the guard refused and whether the second pass was asked
     * twice.
     */
    const rejected = REVIEWED_NOT_AFRAID_DEDUPED;
    twoPass.mockResolvedValue({
      letter: rejected,
      draft: { kept: [rejected], removed: ["我做表做得手酸"] , letter: rejected },
      degraded: true,
      reason: "person-attribution",
      retried: true,
    });
    providerInvoke.mockResolvedValue("单遍写的信");

    const result = await writeFarewellLetterWithStatus({ persona, userId: 1 });

    expect(result.degraded).toBe(true);
    expect(result.reason).toBe("person-attribution");
    expect(result.retried).toBe(true);
    expect(result.draft?.letter).toBe(rejected);
    expect(result.draft?.kept).toEqual([rejected]);
    // The rejected text is diagnostic only; the user still reads the
    // single-pass letter.
    expect(result.letter).toBe("单遍写的信");
  });

  it("does not present a two-pass letter that repeats itself (C6.6)", async () => {
    /**
     * The reviewed two-pass letter opened with a duplicated stretch and
     * still reached the user as `degraded=false`. The seam checks the
     * letter again — the path that reported it may not have run the
     * repair — and a repetition it finds is a letter it cannot present.
     */
    const repeated = LONG_FAREWELL.replace(
      "再见了，宝宝。",
      "再见了，宝宝。再见了，宝宝。",
    );
    twoPass.mockResolvedValue({
      letter: repeated,
      draft: { kept: [LONG_FAREWELL], removed: [] },
      degraded: false,
    });
    providerInvoke.mockResolvedValue("单遍写的信");

    const result = await writeFarewellLetterWithStatus({ persona, userId: 1 });

    expect(result.degraded).toBe(true);
    expect(result.reason).toBe("duplicate-sentences");
    expect(result.letter).toBe("单遍写的信");
  });

  it("keeps the draft the seam refused, not only the reason", async () => {
    /**
     * The same gap on the seam's own rejection: the page and the review
     * package need the letter the guard refused, and `retried` has to be
     * reported whether or not the letter was delivered.
     */
    const repeated = LONG_FAREWELL.replace(
      "再见了，宝宝。",
      "再见了，宝宝。再见了，宝宝。",
    );
    twoPass.mockResolvedValue({
      letter: repeated,
      draft: { kept: [LONG_FAREWELL], removed: [], letter: repeated },
      degraded: false,
      retried: true,
    });
    providerInvoke.mockResolvedValue("单遍写的信");

    const result = await writeFarewellLetterWithStatus({ persona, userId: 1 });

    expect(result.degraded).toBe(true);
    expect(result.reason).toBe("duplicate-sentences");
    expect(result.retried).toBe(true);
    expect(result.draft?.letter).toBe(repeated);
  });

  it("does not present a two-pass letter that flips who an action is with (C6.6 follow-up)", async () => {
    /**
     * The fourth review found this in the delivered said_it letter: the
     * candidate said 「饭后陪你打游戏」 and the subtraction wrote 「饭后
     * 陪我打游戏」. The word is not one the record owns, so the
     * attribution floor did not see it; the seam now reads the letter
     * against the candidate lines the draft kept.
     */
    const candidates = [
      "你带我去吃串串，我答应十二点过去，饭后陪你打游戏。",
      "这封信就是想认真跟你说一声再见，不是顺口讲两句就算咯。",
      "那些一起吃饭、加班、存钱的日子，我都记得，谢谢你陪我走过这一段。",
      "我会好好生活，也祝你一切都好，愿你以后胃少疼一点，有人等你回家。",
      "我们那次还一起去看了电影，你笑得跟个小孩一样。",
    ];
    const flipped = candidates
      .join("")
      .replace("饭后陪你打游戏", "饭后陪我打游戏");
    twoPass.mockResolvedValue({
      letter: flipped,
      draft: { kept: candidates, removed: [] },
      degraded: false,
    });
    providerInvoke.mockResolvedValue("单遍写的信");

    const result = await writeFarewellLetterWithStatus({ persona, userId: 1 });

    expect(result.degraded).toBe(true);
    expect(result.reason).toBe("person-attribution");
    expect(result.letter).toBe("单遍写的信");
  });

  it("still presents a two-pass letter whose people match the candidates", async () => {
    const candidates = [
      "你带我去吃串串，我答应十二点过去，饭后陪你打游戏。",
      "这封信就是想认真跟你说一声再见，不是顺口讲两句就算咯。",
      "那些一起吃饭、加班、存钱的日子，我都记得，谢谢你陪我走过这一段。",
      "我会好好生活，也祝你一切都好，愿你以后胃少疼一点，有人等你回家。",
      "我们那次还一起去看了电影，你笑得跟个小孩一样。",
    ];
    twoPass.mockResolvedValue({
      letter: candidates.join(""),
      draft: { kept: candidates, removed: [] },
      degraded: false,
    });

    const result = await writeFarewellLetterWithStatus({ persona, userId: 1 });

    expect(result.degraded).toBe(false);
    expect(result.letter).toBe(candidates.join(""));
  });

  it("does not present a two-pass letter that gives the user's work to 我 (C6.6)", async () => {
    /**
     * The same defect, read against the record: the reviewed letter said
     * 「张姐又塞来一家公司的账，我做表做得手酸」 while the user's
     * memories say the accounting work is theirs. The seam reads the
     * memories, so a letter that was checked by an older two-pass path
     * cannot slip through unguarded.
     */
    twoPass.mockResolvedValue({
      letter: REVIEWED_NOT_AFRAID_DEDUPED,
      draft: { kept: [REVIEWED_NOT_AFRAID_DEDUPED], removed: [] },
      degraded: false,
    });
    providerInvoke.mockResolvedValue("单遍写的信");
    getMemoriesByPersonaId.mockResolvedValue(ATTRIBUTION_MEMORIES);

    const result = await writeFarewellLetterWithStatus({
      persona: { ...persona, settings: { graduationKind: "not_afraid" } },
      userId: 1,
    });

    expect(result.degraded).toBe(true);
    expect(result.reason).toBe("person-attribution");
    expect(result.letter).toBe("单遍写的信");
  });
});

describe("the ending, in the two-pass prompts (C6.6 fix)", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    twoPass.mockImplementation(realTwoPass.value as any);
    getMemoriesByPersonaId.mockResolvedValue([]);
    getLatestChatSummary.mockResolvedValue(null);
    getRelationshipEvents.mockResolvedValue([]);
    retrieveMemories.mockResolvedValue([]);
    resolveProviderForUser.mockResolvedValue({
      name: "Test",
      isConfigured: () => true,
      invoke: (...a: unknown[]) => providerInvoke(...a),
    });
  });

  /**
   * The bug the reviewed samples found.
   *
   * `graduationKind` was read only by the single-pass fallback, so the
   * user's actual letter — the two-pass one — was written without the
   * ending in the prompt, and the four endings produced the same kind of
   * letter. Both passes now get the ending, and the boundary.
   */
  it("puts the ending into both passes, and the boundary with it", async () => {
    for (const kind of ALL_KINDS) {
      invokeWithProvider.mockResolvedValueOnce(
        [LONG_FAREWELL, "对不起，现在才说。"].join("\n"),
      );
      await buildFarewellCandidates({ persona: withKind(kind), userId: 1 });
      const candidateMessages = invokeWithProvider.mock.calls.at(-1)![1]
        .messages as Array<{ content: string }>;
      expect(candidateMessages[0].content).toContain(copy("zh", KIND_COPY[kind]));
      expect(candidateMessages[0].content).toContain(
        copy("zh", "prompt.farewellBoundary"),
      );

      invokeWithProvider.mockResolvedValueOnce(
        JSON.stringify({
          letter: LONG_FAREWELL,
          kept: [LONG_FAREWELL],
          removed: [],
        }),
      );
      await editFarewellCandidates({
        persona: withKind(kind),
        userId: 1,
        candidates: [{ text: LONG_FAREWELL, confidence: 0.5 }],
      });
      const editMessages = invokeWithProvider.mock.calls.at(-1)![1]
        .messages as Array<{ content: string }>;
      expect(editMessages[0].content).toContain(copy("zh", KIND_COPY[kind]));
      expect(editMessages[0].content).toContain(
        copy("zh", "prompt.farewellBoundary"),
      );
    }
  });

  it("does not write the other three endings on a farewell base", async () => {
    for (const kind of ["said_it", "reconciled", "not_afraid"] as const) {
      invokeWithProvider.mockResolvedValueOnce("我一直都知道。");
      await buildFarewellCandidates({ persona: withKind(kind), userId: 1 });
      const candidatePrompt = (
        invokeWithProvider.mock.calls.at(-1)![1].messages as Array<{
          content: string;
        }>
      )[0].content;
      expect(candidatePrompt).not.toContain("最后几句话");
      expect(candidatePrompt).not.toContain("告别语录");

      invokeWithProvider.mockResolvedValueOnce(
        JSON.stringify({ letter: "……", kept: [], removed: [] }),
      );
      await editFarewellCandidates({
        persona: withKind(kind),
        userId: 1,
        candidates: [{ text: "我一直都知道。", confidence: 0.5 }],
      });
      const editPrompt = (
        invokeWithProvider.mock.calls.at(-1)![1].messages as Array<{
          content: string;
        }>
      )[0].content;
      // "This is the last time it gets said" is the farewell's framing;
      // the other endings must not be told it.
      expect(editPrompt).not.toContain("这是最后一次说了");
      expect(editPrompt).not.toContain("最后一句话");
    }
  });
});

describe("the minimum readable letter (C6.6 fix)", () => {
  let warn: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.resetAllMocks();
    warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    twoPass.mockImplementation(realTwoPass.value as any);
    getMemoriesByPersonaId.mockResolvedValue([]);
    getLatestChatSummary.mockResolvedValue(null);
    getRelationshipEvents.mockResolvedValue([]);
    retrieveMemories.mockResolvedValue([]);
    resolveProviderForUser.mockResolvedValue({
      name: "Test",
      isConfigured: () => true,
      invoke: (...a: unknown[]) => providerInvoke(...a),
    });
  });

  afterEach(() => {
    warn.mockRestore();
  });

  it("does not return a one-line daily sentence as the graduation letter", async () => {
    /**
     * The reviewed reconciled sample.
     *
     * The candidates were ordinary daily sentences, the subtraction kept
     * nothing, and the answer 「猫爬架到了。等你回来，自己挑个位置。」
     * was returned with degraded=false. It is a message, not the one
     * artefact graduation produces — so the path degrades to the
     * kind-aware single-pass letter instead.
     */
    invokeWithProvider
      .mockResolvedValueOnce(DAILY_LINE)
      .mockResolvedValueOnce(
        JSON.stringify({ letter: DAILY_LINE, kept: [], removed: [DAILY_LINE] }),
      );
    providerInvoke.mockResolvedValue(LONG_FAREWELL);

    const result = await writeFarewellLetterWithStatus({
      persona: withKind("reconciled"),
      userId: 1,
    });

    expect(result.degraded).toBe(true);
    expect(result.reason).toBe("empty-kept");
    expect(result.letter).toBe(LONG_FAREWELL);
    expect(providerInvoke).toHaveBeenCalled();
  });

  it("does not trust a two-pass letter shorter than a letter", async () => {
    twoPass.mockResolvedValue({
      letter: DAILY_LINE,
      draft: { kept: [DAILY_LINE], removed: [] },
      degraded: false,
    });
    providerInvoke.mockResolvedValue(LONG_FAREWELL);

    const result = await writeFarewellLetterWithStatus({ persona, userId: 1 });

    expect(result.degraded).toBe(true);
    expect(result.reason).toBe("letter-too-short");
    expect(result.letter).toBe(LONG_FAREWELL);
  });

  it("does not trust a long letter that misses the ending", async () => {
    twoPass.mockResolvedValue({
      letter: LONG_DAILY,
      draft: { kept: [LONG_DAILY], removed: [] },
      degraded: false,
    });
    providerInvoke.mockResolvedValue(LONG_FAREWELL);

    const result = await writeFarewellLetterWithStatus({
      persona: withKind("reconciled"),
      userId: 1,
    });

    expect(result.degraded).toBe(true);
    expect(result.reason).toBe("kind-missed");
    expect(result.letter).toBe(LONG_FAREWELL);
  });

  it("keeps a two-pass letter that is a letter for its ending", async () => {
    for (const kind of ALL_KINDS) {
      twoPass.mockResolvedValue({
        letter: LANDING_LETTERS[kind],
        draft: { kept: [LANDING_LETTERS[kind]], removed: [] },
        degraded: false,
      });

      const result = await writeFarewellLetterWithStatus({
        persona: withKind(kind),
        userId: 1,
      });

      expect(result.degraded).toBe(false);
      expect(result.letter).toBe(LANDING_LETTERS[kind]);
    }
  });
});
