import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";

/**
 * The two defects R7 found in the letter that reached the user (C6.6),
 * and the bounded retry that tries to keep the main path alive.
 *
 * The reviewed run delivered exactly one letter from the two-pass main
 * path, and it:
 *
 *   - opened with a duplicated stretch
 *     (「怕天黑前还对不完。怕天黑前还对不完」), and
 *   - gave the user's work to the letter's "I"
 *     (「张姐又塞来一家公司的账，我做表做得手酸」), while the same
 *     persona's other three letters said 「你做账」 and 「我修车」.
 *
 * The tests are written against the reviewed text itself, so the red
 * state is a real defect and not a made-up fixture. Both checks are
 * lexical floors, like the subtraction's new-content check: there is no
 * model left to ask.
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

const invokeWithProvider = vi.fn();
vi.mock("../llm", () => ({
  llmService: {
    invoke: (...a: unknown[]) => invokeWithProvider(...a),
    invokeWithProvider: (...a: unknown[]) => invokeWithProvider(...a),
  },
}));

const resolveProviderForUser = vi.fn();
vi.mock("../llm/user-provider", () => ({
  resolveProviderForUser: (...a: unknown[]) => resolveProviderForUser(...a),
  resolveProviderForPurpose: (...a: unknown[]) => resolveProviderForUser(...a),
  resolveProviderForPurposeWithOwnership: async (params: unknown) => ({
    provider: await resolveProviderForUser(params as any),
    owned: false,
  }),
  resolveProviderForUserWithOwnership: async (params: unknown) => {
    const provider = await resolveProviderForUser(params as any);
    return { provider, owned: Boolean(provider) };
  },
}));

import {
  editFarewellCandidates,
  introducesNewContent,
  parseFarewellEdit,
  writeFarewellLetterInTwoPasses,
  FAREWELL_TWO_PASS_TIMEOUT_MS,
} from "./farewell-candidates";

/**
 * The new guards are reached through the module object.
 *
 * Doing it this way keeps the file runnable against the code before the
 * fix (where these symbols do not exist), so every case below can be
 * shown red on the old commit instead of failing to import.
 */
async function guardsModule() {
  return import("./farewell-candidates");
}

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
    people: [
      { name: "张姐", relation: "对方的上司" },
      { name: "老刘", relation: "小A的同事" },
    ],
  },
} as any;

/**
 * The memories the two defects are read against.
 *
 * The user's memories are the accounting work; the persona's are the
 * repair shop and the colleague who steals his tickets. This is the same
 * shape the real acceptance corpus has ("me" = the user's own life,
 * "them" = the persona's), and the second defect is exactly the model
 * reading the first group as the letter's "I".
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
 * The reviewed not_afraid letter, character for character.
 *
 * This is the only two-pass letter the reviewed run delivered, and two
 * things are wrong with it: sentence one repeats 「怕天黑前还对不完」,
 * and 「我做表」 / 「我最怕临时加账」 are the user's work in the
 * letter's first person.
 */
const REVIEWED_NOT_AFRAID = [
  "以前我最怕临时加账，怕天黑前还对不完。怕天黑前还对不完，怕临时来新账，手上的表做得手酸，心里也跟着发紧。",
  "",
  "那天你说“莫慌咯”，我才晓得加班不是天塌了。六点半出门挤那么久，我其实也会累，只是下班回你消息时，故意说得轻松点。",
  "",
  "张姐又塞来一家公司的账，我做表做得手酸，也怕你觉得我抱怨。后来你说“慢慢走”，我站在门口等你的时候，心里那点慌，才慢慢落下去。",
  "",
  "现在再看到新账，我还是会紧张，但不会只顾着害怕了。",
].join("\n");

/** The same letter with the duplicated stretch already cut out. */
const REVIEWED_NOT_AFRAID_DEDUPED =
  "以前我最怕临时加账，怕天黑前还对不完。怕临时来新账，手上的表做得手酸，心里也跟着发紧。\n\n" +
  "那天你说“莫慌咯”，我才晓得加班不是天塌了。六点半出门挤那么久，我其实也会累，只是下班回你消息时，故意说得轻松点。\n\n" +
  "张姐又塞来一家公司的账，我做表做得手酸，也怕你觉得我抱怨。后来你说“慢慢走”，我站在门口等你的时候，心里那点慌，才慢慢落下去。\n\n" +
  "现在再看到新账，我还是会紧张，但不会只顾着害怕了。";

/**
 * The three kinds of red the fixed path has to turn green.
 *
 * Each fixture is long enough to be a letter and lands on its ending, so
 * the checks below are about the duplicate and the person, not about
 * the older length/ending guards.
 */
const LONG_FAREWELL =
  "我一直都知道，只是一直没敢说。现在走到这里，我想好好跟你告别。那些一起吃饭、加班、存钱的日子，我都记得。谢谢你陪我走过这一段，愿你以后胃少疼一点，有人等你回家，吃得上热乎的饭。你胃不舒服的时候要记得喝热水，别硬撑。我会好好生活，也祝你一切都好。再见了，宝宝。";

/** A long farewell with one sentence written twice in a row. */
const LONG_FAREWELL_REPEATED = LONG_FAREWELL.replace(
  "再见了，宝宝。",
  "再见了，宝宝。再见了，宝宝。",
);

/** What the retry's stricter answer for the reviewed letter looks like: the same letter, right person. */
const REVIEWED_NOT_AFRAID_CORRECTED = REVIEWED_NOT_AFRAID_DEDUPED.replace(
  "以前我最怕临时加账",
  "以前你最怕临时加账",
).replace("我做表做得手酸", "你做表做得手酸");

/**
 * The candidates the second pass was given.
 *
 * The reviewed letter was accepted by the no-new-content guard in the
 * real run, which means every stretch of it traced back to the six
 * candidate lines. The bytes of those candidate lines were not in the
 * review package, so the fixture takes the letter's own sentences: the
 * duplicate is the one defect this test is about, and the coverage the
 * guard needs is preserved exactly.
 */
const REVIEWED_CANDIDATES = [
  "以前我最怕临时加账，怕天黑前还对不完。",
  "怕天黑前还对不完，怕临时来新账，手上的表做得手酸，心里也跟着发紧。",
  "那天你说“莫慌咯”，我才晓得加班不是天塌了。",
  "六点半出门挤那么久，我其实也会累，只是下班回你消息时，故意说得轻松点。",
  "张姐又塞来一家公司的账，我做表做得手酸，也怕你觉得我抱怨。",
  "后来你说“慢慢走”，我站在门口等你的时候，心里那点慌，才慢慢落下去。",
  "现在再看到新账，我还是会紧张，但不会只顾着害怕了。",
];

/** The same persona with one ending chosen (C6.6). */
function withKind(kind: "farewell" | "said_it" | "reconciled" | "not_afraid") {
  return { ...persona, settings: { graduationKind: kind } } as any;
}

function candidatesLine() {
  return REVIEWED_CANDIDATES.join("\n");
}

function jsonLetter(letter: string, kept: string[] = REVIEWED_CANDIDATES) {
  return JSON.stringify({ letter, kept, removed: [] });
}

beforeEach(() => {
  vi.resetAllMocks();
  getMemoriesByPersonaId.mockResolvedValue(ATTRIBUTION_MEMORIES);
  getLatestChatSummary.mockResolvedValue(null);
  getRelationshipEvents.mockResolvedValue([]);
  retrieveMemories.mockResolvedValue([]);
  resolveProviderForUser.mockResolvedValue({
    name: "Test",
    isConfigured: () => true,
    invoke: vi.fn(),
  });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("the letter that repeats itself (C6.6 red→green)", () => {
  it("cuts the duplicated stretch the review found, and reports what it cut", async () => {
    const { dedupeFarewellLetter } = await guardsModule();

    const fixed = dedupeFarewellLetter(REVIEWED_NOT_AFRAID);

    // Red on the reviewed text: the same clause is written at the end of
    // one sentence and the start of the next.
    expect(REVIEWED_NOT_AFRAID).toContain("怕天黑前还对不完。怕天黑前还对不完");
    expect(fixed.removed.join("")).toContain("怕天黑前还对不完");
    expect(fixed.letter).not.toContain("怕天黑前还对不完。怕天黑前还对不完");
    // The repair removes; whatever the letter goes on to say is kept.
    expect(fixed.letter).toContain("怕临时来新账");
    expect(fixed.letter).toContain("现在再看到新账，我还是会紧张");
  });

  it("leaves a letter with no repetition exactly as it was", async () => {
    const { dedupeFarewellLetter, hasAdjacentRepeats } = await guardsModule();

    const fixed = dedupeFarewellLetter(LONG_FAREWELL);

    expect(fixed.removed).toEqual([]);
    expect(fixed.letter).toBe(LONG_FAREWELL);
    expect(hasAdjacentRepeats(LONG_FAREWELL)).toBe(false);
  });

  it("repairs the repetition inside the second pass's letter", async () => {
    /**
     * The reviewed letter is made of the candidates it was given — the
     * run accepted it through the no-new-content guard — so the duplicate
     * is the subtraction failing to cut, not new material.
     */
    const draft = parseFarewellEdit(
      jsonLetter(REVIEWED_NOT_AFRAID),
      REVIEWED_CANDIDATES.map((text) => ({ text, confidence: 0.5 })),
    );

    expect(draft.rawFallback).toBeUndefined();
    expect(draft.deduped?.length ?? 0).toBeGreaterThan(0);
    expect(draft.letter).not.toContain("怕天黑前还对不完。怕天黑前还对不完");
    // Dedupe only removes, so it cannot smuggle in new content.
    expect(introducesNewContent(draft.letter, REVIEWED_CANDIDATES)).toBe(false);
  });

  it("treats a surviving repetition as a letter it cannot present", async () => {
    const { farewellLetterProblem: problem } = await import(
      "./farewell-candidates"
    );

    // The old path returned this letter as the graduation letter.
    expect(
      problem({
        letter: LONG_FAREWELL_REPEATED,
        kept: [LONG_FAREWELL],
        kind: "farewell",
      }),
    ).toBe("duplicate-sentences");
  });
});

describe("the letter that speaks for the wrong person (C6.6 red→green)", () => {
  it("reads whose work the letter is about from the memories and the person table", async () => {
    const { mineFarewellAttribution } = await guardsModule();

    const attribution = mineFarewellAttribution(ATTRIBUTION_MEMORIES as any, {
      personaName: "小A",
      people: [
        { name: "张姐", relation: "对方的上司" },
        { name: "老刘", relation: "小A的同事" },
      ],
    });

    // The user's accounting work is in the user's memories, not the
    // persona's.
    expect(attribution.userTerms).toContain("做账");
    expect(attribution.userTerms).toContain("临时");
    expect(attribution.userMemories).toBe(6);
    expect(attribution.personaMemories).toBe(2);
    // The people table says 张姐 is the user's boss and 老刘 is the
    // persona's colleague.
    expect(attribution.userPeople).toContain("张姐");
    expect(attribution.personaPeople).toContain("老刘");
  });

  it("rejects the reviewed letter that gives the user's work to 我", async () => {
    const { mineFarewellAttribution, farewellLetterProblem: problem } =
      await guardsModule();
    const attribution = mineFarewellAttribution(ATTRIBUTION_MEMORIES as any, {
      personaName: "小A",
      people: [
        { name: "张姐", relation: "对方的上司" },
        { name: "老刘", relation: "小A的同事" },
      ],
    });

    // Red on the reviewed letter (the duplicate is already cut so this is
    // the person check, not the repetition check).
    expect(
      problem({
        letter: REVIEWED_NOT_AFRAID_DEDUPED,
        kept: REVIEWED_CANDIDATES,
        kind: "not_afraid",
        attribution,
      }),
    ).toBe("person-attribution");
  });

  it("keeps the same letter when every action is the right person's", async () => {
    const { mineFarewellAttribution, farewellLetterProblem: problem } =
      await guardsModule();
    const attribution = mineFarewellAttribution(ATTRIBUTION_MEMORIES as any, {
      personaName: "小A",
      people: [
        { name: "张姐", relation: "对方的上司" },
        { name: "老刘", relation: "小A的同事" },
      ],
    });

    expect(
      problem({
        letter: REVIEWED_NOT_AFRAID_CORRECTED,
        kept: REVIEWED_CANDIDATES,
        kind: "not_afraid",
        attribution,
      }),
    ).toBeNull();
  });

  it("does not read an ordinary connective as the user's work", async () => {
    const { mineFarewellAttribution, farewellAttributionFindings } =
      await guardsModule();
    const memories = [
      { subject: "me", title: "对方继续做账", description: "对方继续做账到很晚。" },
      { subject: "me", title: "对方继续对账", description: "对方继续对账。" },
      { subject: "me", title: "对方继续核账", description: "对方继续核账。" },
      { subject: "me", title: "对方继续做账到深夜", description: "对方继续做账。" },
      { subject: "me", title: "对方继续加班", description: "对方继续加班做账。" },
    ];
    const attribution = mineFarewellAttribution(memories as any, {
      personaName: "小A",
    });

    // "继续" is mined like any other word, but it says nothing about
    // whose life the sentence is: 「我会继续好好生活」 is the persona's
    // own future, not the user's work.
    expect(attribution.userTerms).not.toContain("继续");
    expect(
      farewellAttributionFindings(
        "我会继续好好生活，也祝你一切都好。",
        attribution,
      ),
    ).toEqual([]);
  });

  it("catches the persona's own person put in the user's mouth", async () => {
    const { mineFarewellAttribution, farewellAttributionFindings } =
      await guardsModule();
    const attribution = mineFarewellAttribution(ATTRIBUTION_MEMORIES as any, {
      personaName: "小A",
      people: [
        { name: "张姐", relation: "对方的上司" },
        { name: "老刘", relation: "小A的同事" },
      ],
    });

    const findings = farewellAttributionFindings(
      "你被老刘抢工单的时候，我其实一直记着。",
      attribution,
    );

    expect(findings.map((finding) => finding.rule)).toContain(
      "persona-person-in-second-person",
    );
  });

  it("turns the wrong person into the right one through the bounded retry", async () => {
    invokeWithProvider
      .mockResolvedValueOnce(candidatesLine())
      .mockResolvedValueOnce(jsonLetter(REVIEWED_NOT_AFRAID))
      .mockResolvedValueOnce(jsonLetter(REVIEWED_NOT_AFRAID_CORRECTED));

    const result = await writeFarewellLetterInTwoPasses({
      persona: withKind("not_afraid"),
      userId: 1,
    });

    // Red on the old path: the only delivered two-pass letter gave the
    // user's work to "我".
    expect(result.degraded).toBe(false);
    expect(result.retried).toBe(true);
    expect(result.letter).not.toContain("我做表");
    expect(result.letter).toContain("你做表");
    expect(invokeWithProvider).toHaveBeenCalledTimes(3);
  });

  it("rejects the letter when the retry still speaks for the wrong person", async () => {
    invokeWithProvider
      .mockResolvedValueOnce(candidatesLine())
      .mockResolvedValueOnce(jsonLetter(REVIEWED_NOT_AFRAID))
      .mockResolvedValueOnce(jsonLetter(REVIEWED_NOT_AFRAID_DEDUPED));

    const result = await writeFarewellLetterInTwoPasses({
      persona: withKind("not_afraid"),
      userId: 1,
    });

    expect(result.degraded).toBe(true);
    expect(result.reason).toBe("person-attribution");
    expect(result.retried).toBe(true);
  });
});

describe("the bounded retry (C6.6)", () => {
  it("asks the second pass once more, with the stricter prompt, when it added material", async () => {
    const ADDED =
      "我会永远记得你笑起来的样子，那些日子我不会忘。";
    invokeWithProvider
      .mockResolvedValueOnce(LONG_FAREWELL)
      .mockResolvedValueOnce(
        jsonLetter(`${LONG_FAREWELL}\n\n${ADDED}`, [LONG_FAREWELL]),
      )
      .mockResolvedValueOnce(jsonLetter(LONG_FAREWELL, [LONG_FAREWELL]));

    const result = await writeFarewellLetterInTwoPasses({
      persona,
      userId: 1,
    });

    expect(result.degraded).toBe(false);
    expect(result.retried).toBe(true);
    expect(result.letter).toBe(LONG_FAREWELL);
    expect(invokeWithProvider).toHaveBeenCalledTimes(3);

    const prompts = invokeWithProvider.mock.calls.map(
      (call: any[]) => call[1].messages[0].content as string,
    );
    // The retry is the strict prompt; the first try is the ordinary one.
    expect(prompts[1]).not.toContain("一个字的信息都不许新增");
    expect(prompts[2]).toContain("一个字的信息都不许新增");
    // The retry is still fenced by the same ending and boundary.
    expect(prompts[2]).toContain("这是告别");
    expect(prompts[2]).toContain("会一直记得你");
  });

  it("does not lower the no-new-content bar for the retry", async () => {
    const ADDED = "我会永远记得你笑起来的样子，那些日子我不会忘。";
    invokeWithProvider
      .mockResolvedValueOnce(LONG_FAREWELL)
      .mockResolvedValueOnce(
        jsonLetter(`${LONG_FAREWELL}\n\n${ADDED}`, [LONG_FAREWELL]),
      )
      .mockResolvedValueOnce(
        jsonLetter(`${LONG_FAREWELL}\n\n${ADDED}`, [LONG_FAREWELL]),
      );

    const result = await writeFarewellLetterInTwoPasses({
      persona,
      userId: 1,
    });

    // The stricter prompt is a second chance to obey the guard, not a
    // lower bar: the added promise is still refused.
    expect(result.degraded).toBe(true);
    expect(result.reason).toBe("raw-candidates");
    expect(result.retried).toBe(true);
    expect(result.letter).not.toContain("永远记得");
  });

  it("does not spend the budget on a letter that is merely too short", async () => {
    const DAILY = "猫爬架到了。等你回来，自己挑个位置。";
    invokeWithProvider
      .mockResolvedValueOnce(DAILY)
      .mockResolvedValueOnce(jsonLetter(DAILY, [DAILY]));

    const result = await writeFarewellLetterInTwoPasses({
      persona,
      userId: 1,
    });

    expect(result.degraded).toBe(true);
    expect(result.reason).toBe("letter-too-short");
    expect(result.retried).toBe(false);
    // A short letter is not a disobedient pass: one call to write it,
    // one to try to cut it, and no retry.
    expect(invokeWithProvider).toHaveBeenCalledTimes(2);
  });

  it("keeps the retry inside the same budget", async () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      invokeWithProvider
        .mockResolvedValueOnce(LONG_FAREWELL)
        .mockResolvedValueOnce(
          jsonLetter(
            `${LONG_FAREWELL}\n\n我会永远记得你笑起来的样子。`,
            [LONG_FAREWELL],
          ),
        )
        .mockImplementationOnce(() => new Promise(() => {}));

      const pending = writeFarewellLetterInTwoPasses({
        persona,
        userId: 1,
      });
      await vi.advanceTimersByTimeAsync(FAREWELL_TWO_PASS_TIMEOUT_MS + 10);
      const result = await pending;

      // The retry is bounded by the same budget as the first answer.
      expect(result.degraded).toBe(true);
      expect(result.reason).toBe("timeout");
      expect(result.retried).toBe(true);
      expect(invokeWithProvider).toHaveBeenCalledTimes(3);
    } finally {
      warn.mockRestore();
      vi.useRealTimers();
    }
  });
});
