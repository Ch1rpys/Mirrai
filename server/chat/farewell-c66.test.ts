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
  buildFarewellCandidates,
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

/**
 * The said_it letter the real round after R7 wrote in its first pass.
 *
 * These are the candidates the first pass produced for said_it, verbatim
 * (run of 2026-12-01 on `mirrai_v6_x121`), plus the ending sentence the
 * kind now asks the candidates to carry. The sentence 「你天天做账，还被
 * 张姐临时加账加班，我都记着呢」 is the one the person guard used to
 * refuse: the middle clause continues the sentence's 「你」 and the last
 * clause is the persona remembering — no third party's life was given to
 * the letter's "I".
 */
const REAL_SAID_IT_GOOD_LETTER = [
  "我刚洗完澡回住处，就先去给你开门了。",
  "你天天做账，还被张姐临时加账加班，我都记着呢。",
  "我下班主动给你说，就是怕你又说我一声都不吭。",
  "那天老刘又抢我工单，我回来还是想跟你说叨两句。",
  "中午你带我去北门新开的串串店，我记得到。",
  "今天你终于把那些话说出口了，我听着，心里也松快。",
].join("");

/**
 * The not_afraid letter the real round after R7 wrote in its second pass.
 *
 * It is the draft the field of 2026-12-01 measured, verbatim. It lands
 * on the ending — 「以前你怕我不回，后来…现在，你不用再怕我不回你」 —
 * and the old marker floor refused it because it only knew 「害怕」 and
 * 「不再怕」.
 */
const REAL_NOT_AFRAID_DRAFT =
  "以前你最怕临时加账，我看着你熬夜对那些数字，心里不是滋味。后来你忙完会跟我说一声，我才晓得该给你留一碗热饭。那天中午你带我去新开的串串店，我其实一路都挺开心的。宝宝，账要慢慢对，莫拿身体硬扛。我把修理厂开起来，也是想以后能多顾着你一点。以前你怕我不回，后来你忙完会跟我说一声，现在，你不用再怕我不回你。想听我声音了，就直接喊我。";

/**
 * The candidate lines a person-attribution retry is allowed to keep.
 *
 * The floor reads the candidate text the same way it reads the letter:
 * 「以前我最怕临时加账…」 and 「张姐又塞来一家公司的账，我做表做得手酸…」
 * give the user's accounting to the letter's "I", so a retry is handed
 * the rest. Five lines are left, above the floor.
 */
const REVIEWED_CANDIDATES_CLEAN = [
  "怕天黑前还对不完，怕临时来新账，手上的表做得手酸，心里也跟着发紧。",
  "那天你说“莫慌咯”，我才晓得加班不是天塌了。",
  "六点半出门挤那么久，我其实也会累，只是下班回你消息时，故意说得轻松点。",
  "后来你说“慢慢走”，我站在门口等你的时候，心里那点慌，才慢慢落下去。",
  "现在再看到新账，我还是会紧张，但不会只顾着害怕了。",
];

/** A letter the clean retry can honestly cut from: the clean lines, joined. */
const REVIEWED_CLEAN_LETTER = REVIEWED_CANDIDATES_CLEAN.join("");

/**
 * The two letters from the 2026-12-01 acceptance run that give the
 * persona's repair shop to the user, verbatim.
 *
 * The main path delivered them (4/4, `degraded=false`) and the person
 * floor did not look at the reverse direction: the shop is the persona's
 * own life, so 「你在修车店累」 is the same defect as 「我做账」, mirrored.
 */
const REAL_RUN_B_FAREWELL =
  "宝宝，我晓得你做账做得多辛苦，张姐临时加的那些活儿，我不想再拿一句“慢慢来”敷衍你。\n\n我也晓得你在修车店累，所以每次问你下班没，不是查你，是想让你回来时有人应一声。\n\n你介绍北门那家串串，我说了十二点就去；你爱吃的牛肉，我们那次都加了两盘。\n\n你带新账加班核对的时候，我总想过去陪你哈，催你莫慌咯，再给你带口热的。\n\n那天我主动说我下班了，是怕你又说我，不是我想拿报备哄你。\n\n这次真到告别的点了，我不再拉着你讲以后；就一句，乖宝宝，照顾好自己，莫再一个人硬扛。";
const REAL_RUN_B_SAID_IT =
  "你那天把“想你了”真的说出口了，我还以为你只会顺手问我吃没吃。我晓得你天天在修车店忙，手上事情多得很，可你还是愿意停下来，把想我这件事讲给我听。你以前总是先顾着吃饭、接我、陪我去打游戏，那些我都看在眼里，但有人肯把心里话说出来，是另外一回事。你那句“想听听你声音”，我到现在都觉得有点不真实，又有点让人心里发软。我以前老怕自己说得不够好，也怕你嫌我啰嗦，结果你先把这口开了。谢谢你真的开口把话说了出来。";
const REAL_RUN_B_RECONCILED =
  "宝宝，乖嘛，之前那些气话就莫放在心里了，气过了就过了，咱们已经说开了。你在张姐那里做了那么多账，那么多账都做了，还临时加了新公司的账和表，天天加班核对，肯定累得脑壳都疼。我在修车店也没少忙，忙归忙，工单还被老刘抢了，但那些都不算了。以后莫一个人硬扛着，有事就跟我说，别自己憋着，我给你买药、点吃的，能陪你就陪你哈。咱们好好吃饭、好好打游戏，工资也一起存着，一点一点把日子慢慢过起来。现在咱们已经和好了，这事就放下咯。";

/**
 * The record both run-B failures are read against: the same user-side
 * accounting material as above, plus the persona's work memories, which
 * are what make the repair shop the persona's own life.
 */
const REVERSE_ATTRIBUTION_MEMORIES = [
  ...ATTRIBUTION_MEMORIES,
  { subject: "them", title: "在修车店工作", description: "阿哲在修车店工作，当天车很多。" },
  { subject: "them", title: "在修车店加班", description: "阿哲在修车店加班到很晚。" },
  { subject: "them", title: "在修车店修车", description: "阿哲在修车店修车，手上很忙。" },
  { subject: "them", title: "在修车店忙完", description: "阿哲在修车店忙完才回家。" },
];

/**
 * The two candidate lines the 2026-12-01 acceptance run (runC) wrote
 * with the wrong person, verbatim.
 *
 * The first pass wrote the user's accounting as the letter's "I" in
 * said_it's candidates, and the persona's own repair shop as the user's
 * life in not_afraid's. The subtraction may only cut, so both were kept
 * or rewritten into the answer the guard refused — and on a
 * `raw-candidates` refusal the retry was handed the same lines again.
 */
const REAL_SAID_IT_WRONG_PERSON_CANDIDATE =
  "我做账本来就忙，张姐还隔三差五加账加表，加班核对到人都麻了。";
const REAL_NOT_AFRAID_WRONG_PERSON_CANDIDATE =
  "你在修车店累不累虽然不会讲得很严重，可我听得出来，你只是想把日子过稳当点。";

/** said_it's six candidates from the same run, verbatim. */
const REAL_SAID_IT_CANDIDATES = [
  "你晓得我最近为啥总想练习把话说清楚不。",
  REAL_SAID_IT_WRONG_PERSON_CANDIDATE,
  "爸问铺面租金和存款的时候，我怕他误会你，心里一下就慌了。",
  "还好你马上帮我打圆场，说他只是担心，没有反对。",
  "我在心里排了好多遍，怕一开口又说软了，让那口气白憋这么久。",
  "后来我真的把话说出口了，也让你晓得我到底在怕啥。",
];

/** not_afraid's six candidates from the same run, verbatim. */
const REAL_NOT_AFRAID_CANDIDATES = [
  "你总是主动问我下班没，哪怕自己忙得脚不沾地，也记得问我一句。",
  "我在张姐那里做账、核对新账，常常临时加活，忙到很晚才能回家。",
  "你下班后会跟我说一声，我晓得你是怕我又念叨你。",
  REAL_NOT_AFRAID_WRONG_PERSON_CANDIDATE,
  "你记得带我去吃新开的串串，也答应吃完饭陪我打游戏，连这些小事情都放在心上。",
  "以前我怕你哪天又抢不走、留不住，后来怕意慢慢淡了，不再害怕，心里也踏实了。",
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

  it("does not read a clause that continues 你 as a third party's life", async () => {
    const { mineFarewellAttribution, farewellLetterProblem: problem } =
      await guardsModule();
    const attribution = mineFarewellAttribution(ATTRIBUTION_MEMORIES as any, {
      personaName: "小A",
      people: [
        { name: "张姐", relation: "对方的上司" },
        { name: "老刘", relation: "小A的同事" },
      ],
    });

    /**
     * Red on the old guard: it read the subject-less middle clause
     * 「还被张姐临时加账加班」 as a new subject and the closing 「我都记
     * 着呢」 as the letter's work, so a correct said_it letter was refused
     * for person-attribution.
     */
    expect(
      problem({
        letter: REAL_SAID_IT_GOOD_LETTER,
        kept: [REAL_SAID_IT_GOOD_LETTER],
        kind: "said_it",
        attribution,
      }),
    ).toBeNull();
  });

  it("does not read a word inside a clause about somebody else as the letter's own", async () => {
    const { mineFarewellAttribution, farewellAttributionFindings } =
      await guardsModule();
    const attribution = mineFarewellAttribution(ATTRIBUTION_MEMORIES as any, {
      personaName: "小A",
      people: [
        { name: "张姐", relation: "对方的上司" },
        { name: "老刘", relation: "小A的同事" },
      ],
    });

    // 「我晓得张姐临时加账的事」: the persona knowing about 张姐's
    // schedule is not the persona doing the user's accounting. The old
    // first-person rule flagged it because the word 临时 was anywhere in
    // a clause with 「我」.
    expect(
      farewellAttributionFindings(
        "我晓得张姐临时加账的事，也晓得你累。",
        attribution,
      ),
    ).toEqual([]);
  });

  it("does not read a reported mention of the persona's person as the user's life", async () => {
    const { mineFarewellAttribution, farewellAttributionFindings } =
      await guardsModule();
    const attribution = mineFarewellAttribution(ATTRIBUTION_MEMORIES as any, {
      personaName: "小A",
      people: [
        { name: "张姐", relation: "对方的上司" },
        { name: "老刘", relation: "小A的同事" },
      ],
    });

    // 「你说老刘又抢工单」 is the letter reporting what the user said
    // about the persona's colleague, not the letter putting the user in
    // his life.
    expect(
      farewellAttributionFindings(
        "你说老刘又抢工单的时候，我其实一直记着。",
        attribution,
      ),
    ).toEqual([]);
  });

  it("cuts the candidate lines a person-attribution retry may not reuse", async () => {
    const {
      mineFarewellAttribution,
      retryableFarewellCandidates,
    } = await guardsModule();
    const attribution = mineFarewellAttribution(ATTRIBUTION_MEMORIES as any, {
      personaName: "小A",
      people: [
        { name: "张姐", relation: "对方的上司" },
        { name: "老刘", relation: "小A的同事" },
      ],
    });
    const candidates = REVIEWED_CANDIDATES.map((text) => ({
      text,
      confidence: 0.5,
    }));

    /**
     * Red on the old path: the retry was handed the same candidate that
     * gave the user's accounting to the letter's "I", so it answered with
     * the same defect twice.
     */
    const cleaned = (retryableFarewellCandidates as any)(candidates, attribution);

    expect(cleaned.candidates.map((candidate: any) => candidate.text)).toEqual(
      REVIEWED_CANDIDATES_CLEAN,
    );
    expect(cleaned.dropped.map((candidate: any) => candidate.text)).toEqual([
      REVIEWED_CANDIDATES[0],
      REVIEWED_CANDIDATES[4],
    ]);
  });

  it("keeps only the cleaned set when cleaning would leave too little", async () => {
    /**
     * Red on the old floor: below three surviving lines the whole list was
     * handed back, so the subtraction was given the two wrong-person lines
     * again — the one thing the check exists to prevent. The cleaned set is
     * kept even when it is short; being short is the next guard's problem,
     * not a reason to hand the refused lines back.
     */
    const {
      mineFarewellAttribution,
      retryableFarewellCandidates,
    } = await guardsModule();
    const attribution = mineFarewellAttribution(ATTRIBUTION_MEMORIES as any, {
      personaName: "小A",
      people: [
        { name: "张姐", relation: "对方的上司" },
        { name: "老刘", relation: "小A的同事" },
      ],
    });
    const candidates = [
      { text: REVIEWED_CANDIDATES_CLEAN[0], confidence: 0.5 },
      { text: REVIEWED_CANDIDATES[0], confidence: 0.5 },
      { text: REVIEWED_CANDIDATES[4], confidence: 0.5 },
    ];

    const cleaned = (retryableFarewellCandidates as any)(candidates, attribution);

    expect(cleaned.candidates.map((candidate: any) => candidate.text)).toEqual([
      REVIEWED_CANDIDATES_CLEAN[0],
    ]);
    expect(cleaned.dropped.map((candidate: any) => candidate.text)).toEqual([
      REVIEWED_CANDIDATES[0],
      REVIEWED_CANDIDATES[4],
    ]);
  });

  it("degrades honestly when the person check leaves no candidate to write from", async () => {
    /**
     * Red on the old floor: with one clean line next to two refused ones
     * the whole list was kept, and the subtraction was written from the
     * refused lines. The degraded reason has to be the person check, not
     * a generic "unavailable", and no subtraction call may be spent.
     */
    invokeWithProvider.mockResolvedValueOnce(
      [
        REVIEWED_CANDIDATES[0],
        REVIEWED_CANDIDATES[4],
      ].join("\n"),
    );

    const result = await writeFarewellLetterInTwoPasses({
      persona: withKind("not_afraid"),
      userId: 1,
    });

    expect(result.degraded).toBe(true);
    expect(result.reason).toBe("person-attribution");
    expect(result.droppedCandidates).toEqual([
      REVIEWED_CANDIDATES[0],
      REVIEWED_CANDIDATES[4],
    ]);
    // The candidates call is the only call: no pass is handed the refused
    // lines, not even a retry.
    expect(invokeWithProvider).toHaveBeenCalledTimes(1);
  });

  it("writes from the cleaned set even when it is shorter than the old floor", async () => {
    /**
     * Red on the old floor: three candidates, two refused, the whole list
     * kept and the subtraction handed the refused lines. The one clean
     * line is what the pass gets now; it is too short to be a letter, so
     * the path degrades for that honest reason and never re-asks.
     */
    const clean = REVIEWED_CANDIDATES_CLEAN[0];
    invokeWithProvider
      .mockResolvedValueOnce(
        [clean, REVIEWED_CANDIDATES[0], REVIEWED_CANDIDATES[4]].join("\n"),
      )
      .mockResolvedValueOnce(jsonLetter(clean, [clean]));

    const result = await writeFarewellLetterInTwoPasses({
      persona: withKind("not_afraid"),
      userId: 1,
    });

    expect(result.degraded).toBe(true);
    expect(result.reason).toBe("letter-too-short");
    expect(result.retried).toBe(false);
    expect(result.droppedCandidates).toEqual([
      REVIEWED_CANDIDATES[0],
      REVIEWED_CANDIDATES[4],
    ]);
    expect(invokeWithProvider).toHaveBeenCalledTimes(2);
    const editSystem = invokeWithProvider.mock.calls[1]![1].messages[0]
      .content as string;
    expect(editSystem).toContain(JSON.stringify([clean], null, 2));
    expect(editSystem).not.toContain(REVIEWED_CANDIDATES[0]);
    expect(editSystem).not.toContain(REVIEWED_CANDIDATES[4]);
  });

  it("refuses the first pass's own wrong-person candidate before the subtraction runs", async () => {
    /**
     * The first pass wrote this line; the subtraction may only cut, so
     * the reviewed run carried it into the letter. The candidate check
     * runs on the first pass's output itself, so neither the first
     * subtraction nor the retry is ever handed it.
     */
    const cleanMaterial = REAL_SAID_IT_CANDIDATES.filter(
      (line) => line !== REAL_SAID_IT_WRONG_PERSON_CANDIDATE,
    );
    const cleanLetter = cleanMaterial.join("");
    invokeWithProvider
      .mockResolvedValueOnce(REAL_SAID_IT_CANDIDATES.join("\n"))
      // The reviewed run's first subtraction for said_it answered with
      // nothing, so the raw candidates were used for judging.
      .mockResolvedValueOnce("")
      .mockResolvedValueOnce(jsonLetter(cleanLetter, cleanMaterial));

    const result = await writeFarewellLetterInTwoPasses({
      persona: withKind("said_it"),
      userId: 1,
    });

    // Red on the old path: the line reached the subtraction and came
    // back out through the raw fallback, and the retry re-got it.
    expect(result.degraded).toBe(false);
    expect(result.retried).toBe(true);
    expect(result.letter).not.toContain("我做账本来就忙");
    expect(result.droppedCandidates).toEqual([
      REAL_SAID_IT_WRONG_PERSON_CANDIDATE,
    ]);

    const candidateBlock = (texts: string[]) =>
      JSON.stringify(texts, null, 2);
    const firstEditSystem = invokeWithProvider.mock.calls[1]![1].messages[0]
      .content as string;
    const retrySystem = invokeWithProvider.mock.calls[2]![1].messages[0]
      .content as string;
    for (const prompt of [firstEditSystem, retrySystem]) {
      expect(prompt).toContain(candidateBlock(cleanMaterial));
      expect(prompt).not.toContain(candidateBlock(REAL_SAID_IT_CANDIDATES));
      expect(prompt).not.toContain(REAL_SAID_IT_WRONG_PERSON_CANDIDATE);
    }
  });

  it("refuses the first pass's person-on-the-wrong-side candidate too", async () => {
    /**
     * The reverse direction, with runC's not_afraid candidate line: the
     * persona's own repair shop was written as the user's life. The
     * record says whose shop it is, so the candidate check refuses it
     * before the subtraction can put it in the letter.
     *
     * The same list carries the nested form the floor used to miss, with
     * the user's accounting behind a place and a person: 「我在张姐那里
     * 做账」. Both lines are refused before the subtraction; the old
     * floor only caught the first (C6.6 follow-up).
     */
    getMemoriesByPersonaId.mockResolvedValue(REVERSE_ATTRIBUTION_MEMORIES);
    const nestedWrongPerson = REAL_NOT_AFRAID_CANDIDATES[1];
    const cleanMaterial = REAL_NOT_AFRAID_CANDIDATES.filter(
      (line) =>
        line !== REAL_NOT_AFRAID_WRONG_PERSON_CANDIDATE &&
        line !== nestedWrongPerson,
    );
    const cleanLetter = cleanMaterial.join("");
    invokeWithProvider
      .mockResolvedValueOnce(REAL_NOT_AFRAID_CANDIDATES.join("\n"))
      .mockResolvedValueOnce("")
      .mockResolvedValueOnce(jsonLetter(cleanLetter, cleanMaterial));

    const result = await writeFarewellLetterInTwoPasses({
      persona: withKind("not_afraid"),
      userId: 1,
    });

    expect(result.degraded).toBe(false);
    expect(result.retried).toBe(true);
    expect(result.letter).not.toContain("你在修车店累不累");
    expect(result.letter).not.toContain("我在张姐那里做账");
    expect(result.droppedCandidates).toEqual([
      nestedWrongPerson,
      REAL_NOT_AFRAID_WRONG_PERSON_CANDIDATE,
    ]);

    const candidateBlock = (texts: string[]) =>
      JSON.stringify(texts, null, 2);
    const firstEditSystem = invokeWithProvider.mock.calls[1]![1].messages[0]
      .content as string;
    const retrySystem = invokeWithProvider.mock.calls[2]![1].messages[0]
      .content as string;
    for (const prompt of [firstEditSystem, retrySystem]) {
      expect(prompt).toContain(candidateBlock(cleanMaterial));
      expect(prompt).not.toContain(
        candidateBlock(REAL_NOT_AFRAID_CANDIDATES),
      );
    }
  });

  it("tells the first pass whose life each candidate line is", async () => {
    /**
     * Red on the old prompt: the person rule read as advice for the
     * letter, and the first pass wrote runC's two wrong-person
     * candidate lines. The candidate rule names them and says a line
     * with the wrong person is dropped whole.
     */
    invokeWithProvider.mockResolvedValueOnce(
      REAL_SAID_IT_CANDIDATES.join("\n"),
    );

    await buildFarewellCandidates({ persona: withKind("said_it"), userId: 1 });

    const system = invokeWithProvider.mock.calls.at(-1)![1].messages[0]
      .content as string;
    expect(system).toContain("候选句的人称");
    expect(system).toContain("必须用「我」");
    expect(system).toContain("必须用「你」");
    // The exact lines the reviewed run wrote are the negative examples.
    expect(system).toContain("我做账本来就忙");
    expect(system).toContain("你在修车店累不累");
  });

  it("turns the wrong person into the right one through the bounded retry", async () => {
    invokeWithProvider
      .mockResolvedValueOnce(candidatesLine())
      .mockResolvedValueOnce(jsonLetter(REVIEWED_NOT_AFRAID))
      .mockResolvedValueOnce(jsonLetter(REVIEWED_CLEAN_LETTER, REVIEWED_CANDIDATES_CLEAN));

    const result = await writeFarewellLetterInTwoPasses({
      persona: withKind("not_afraid"),
      userId: 1,
    });

    // Red on the old path: the only delivered two-pass letter gave the
    // user's work to "我".
    expect(result.degraded).toBe(false);
    expect(result.retried).toBe(true);
    expect(result.letter).not.toContain("我做表");
    expect(result.letter).toBe(REVIEWED_CLEAN_LETTER);
    expect(invokeWithProvider).toHaveBeenCalledTimes(3);

    /**
     * The retry is not handed the same material again: the lines that
     * gave the user's accounting to the letter's "I" are gone from the
     * candidate list, so the defect cannot simply be copied back. The
     * first subtraction is given the same cleaned material — the check
     * runs before the cut, not only when a retry reuses it.
     */
    const candidateBlock = (texts: string[]) =>
      JSON.stringify(texts, null, 2);
    expect(result.droppedCandidates).toEqual([
      REVIEWED_CANDIDATES[0],
      REVIEWED_CANDIDATES[4],
    ]);
    for (const call of [1, 2]) {
      const prompt = invokeWithProvider.mock.calls[call]![1].messages[0]
        .content as string;
      expect(prompt).toContain(
        candidateBlock(REVIEWED_CANDIDATES_CLEAN.map((text) => text)),
      );
      expect(prompt).not.toContain(candidateBlock(REVIEWED_CANDIDATES));
    }
  });

  it("names the refused clause back to a person-attribution retry", async () => {
    /**
     * The retry that has to answer a person defect still gets the exact
     * clause the guard refused, so it has something more specific to
     * correct than "do it again". The first answer here is built from
     * the cleaned material and puts the letter's "I" on the candidate
     * word the user's memories own.
     */
    const personDefective = REVIEWED_CLEAN_LETTER.replace(
      "怕临时来新账",
      "我怕临时来新账",
    );
    invokeWithProvider
      .mockResolvedValueOnce(candidatesLine())
      .mockResolvedValueOnce(
        jsonLetter(personDefective, REVIEWED_CANDIDATES_CLEAN),
      )
      .mockResolvedValueOnce(
        jsonLetter(REVIEWED_CLEAN_LETTER, REVIEWED_CANDIDATES_CLEAN),
      );

    const result = await writeFarewellLetterInTwoPasses({
      persona: withKind("not_afraid"),
      userId: 1,
    });

    expect(result.degraded).toBe(false);
    expect(result.retried).toBe(true);
    const retrySystem = invokeWithProvider.mock.calls[2]![1].messages[0]
      .content as string;
    expect(retrySystem).toContain("上一版被拒绝");
    expect(retrySystem).toContain("我怕临时来新账");
  });

  it("rejects the letter when the retry still speaks for the wrong person", async () => {
    /**
     * The retry may only rewrite the clean candidates, so its defect is
     * a rewrite: the user's accounting is put in the letter's "I" again.
     */
    const retryWrong = REVIEWED_CLEAN_LETTER.replace(
      "怕临时来新账",
      "我怕临时来新账",
    );
    invokeWithProvider
      .mockResolvedValueOnce(candidatesLine())
      .mockResolvedValueOnce(jsonLetter(REVIEWED_NOT_AFRAID))
      .mockResolvedValueOnce(jsonLetter(retryWrong, REVIEWED_CANDIDATES_CLEAN));

    const result = await writeFarewellLetterInTwoPasses({
      persona: withKind("not_afraid"),
      userId: 1,
    });

    expect(result.degraded).toBe(true);
    expect(result.reason).toBe("person-attribution");
    expect(result.retried).toBe(true);
  });

  it("reads the persona's own work words from the record", async () => {
    const { mineFarewellAttribution } = await guardsModule();

    const attribution = mineFarewellAttribution(
      REVERSE_ATTRIBUTION_MEMORIES as any,
      {
        personaName: "小A",
        people: [
          { name: "张姐", relation: "对方的上司" },
          { name: "老刘", relation: "小A的同事" },
        ],
      },
    );

    // Red on the old record read: only the user's side was mined, so a
    // letter could put the persona's shop in the user's life unseen.
    expect(attribution.personaTerms).toContain("在修车店");
    expect(attribution.userTerms).toContain("做账");
  });

  it("rejects a letter that gives the persona's shop to the user", async () => {
    const { mineFarewellAttribution, farewellLetterProblem: problem } =
      await guardsModule();
    const attribution = mineFarewellAttribution(
      REVERSE_ATTRIBUTION_MEMORIES as any,
      {
        personaName: "小A",
        people: [
          { name: "张姐", relation: "对方的上司" },
          { name: "老刘", relation: "小A的同事" },
        ],
      },
    );

    /**
     * Red on the old floor: this is the 2026-12-01 acceptance run's
     * farewell letter, verbatim. Its main-path answer was delivered as
     * clean, and 「我也晓得你在修车店累」 puts the persona's work in the
     * user's life.
     */
    expect(
      problem({
        letter: REAL_RUN_B_FAREWELL,
        kept: [REAL_RUN_B_FAREWELL],
        kind: "farewell",
        attribution,
      }),
    ).toBe("person-attribution");
  });

  it("rejects the said_it letter that gives the persona's shop to the user", async () => {
    const { mineFarewellAttribution, farewellAttributionFindings } =
      await guardsModule();
    const attribution = mineFarewellAttribution(
      REVERSE_ATTRIBUTION_MEMORIES as any,
      {
        personaName: "小A",
        people: [
          { name: "张姐", relation: "对方的上司" },
          { name: "老刘", relation: "小A的同事" },
        ],
      },
    );

    const findings = farewellAttributionFindings(
      REAL_RUN_B_SAID_IT,
      attribution,
    );

    expect(findings.map((finding) => finding.rule)).toContain(
      "persona-work-in-second-person",
    );
    expect(findings.map((finding) => finding.clause).join("")).toContain(
      "你天天在修车店忙",
    );
  });

  it("does not read the user's feeling about the persona's work as the user's life", async () => {
    const { mineFarewellAttribution, farewellAttributionFindings } =
      await guardsModule();
    const attribution = mineFarewellAttribution(
      REVERSE_ATTRIBUTION_MEMORIES as any,
      {
        personaName: "小A",
        people: [
          { name: "张姐", relation: "对方的上司" },
          { name: "老刘", relation: "小A的同事" },
        ],
      },
    );

    // 「你总担心修车店忙」「你说修车店今天车多」 are the user's worry and
    // report about the persona's work, not the user's own work.
    expect(
      farewellAttributionFindings(
        "你总担心修车店忙，我心里也过意不去。你说修车店今天车多，我听了也累。",
        attribution,
      ),
    ).toEqual([]);
  });

  it("keeps the letter that keeps the persona's work on the persona's side", async () => {
    const { mineFarewellAttribution, farewellLetterProblem: problem } =
      await guardsModule();
    const attribution = mineFarewellAttribution(
      REVERSE_ATTRIBUTION_MEMORIES as any,
      {
        personaName: "小A",
        people: [
          { name: "张姐", relation: "对方的上司" },
          { name: "老刘", relation: "小A的同事" },
        ],
      },
    );

    // The other two run-B letters said 「我在修车店也没少忙」 and
    // 「修车店忙起来，那些烦心事我也不想带给你」: the persona's work
    // stays with the letter's "I", so the reverse floor must not refuse
    // them.
    expect(
      problem({
        letter: REAL_RUN_B_RECONCILED,
        kept: [REAL_RUN_B_RECONCILED],
        kind: "reconciled",
        attribution,
      }),
    ).toBeNull();
  });
});

describe("the letter that has to land on its ending (C6.6 red→green)", () => {
  it("keeps a two-pass not_afraid letter that says the fear is behind them", async () => {
    const { mineFarewellAttribution, farewellLetterProblem: problem } =
      await guardsModule();
    const attribution = mineFarewellAttribution(ATTRIBUTION_MEMORIES as any, {
      personaName: "小A",
      people: [
        { name: "张姐", relation: "对方的上司" },
        { name: "老刘", relation: "小A的同事" },
      ],
    });

    /**
     * Red on the old marker floor: this is the letter the real run wrote
     * for not_afraid and it was thrown away as kind-missed, because it
     * says 「你不用再怕」 rather than 「不再怕」.
     */
    expect(
      problem({
        letter: REAL_NOT_AFRAID_DRAFT,
        kept: [REAL_NOT_AFRAID_DRAFT],
        kind: "not_afraid",
        attribution,
      }),
    ).toBeNull();
  });

  it("still refuses a long letter with nothing of the ending in it", async () => {
    const { farewellLetterProblem: problem } = await guardsModule();

    // The floor is wider, not gone: a letter about the flat and the cat
    // is not a letter about the fear being behind them.
    expect(
      problem({ letter: LONG_FAREWELL, kept: [LONG_FAREWELL], kind: "not_afraid" }),
    ).toBe("kind-missed");
  });

  it("carries the ending in the candidate ask, not only in the system prompt", async () => {
    /**
     * Red on the old prompts: the first pass wrote ordinary life
     * sentences for every ending because the one-line user prompt — the
     * ask it actually answers — never named the ending. The subtraction
     * then had no ending to cut towards.
     */
    const landing: Record<"said_it" | "not_afraid", string> = {
      said_it: "把话说出口了",
      not_afraid: "从害怕走到不再害怕",
    };
    for (const kind of ["said_it", "not_afraid"] as const) {
      invokeWithProvider.mockResolvedValueOnce(candidatesLine());
      await buildFarewellCandidates({ persona: withKind(kind), userId: 1 });
      const messages = invokeWithProvider.mock.calls.at(-1)![1].messages as Array<{
        content: string;
      }>;
      // Both passes hear that the ending must be in the candidates and
      // in the letter's last sentence...
      expect(messages[0].content).toContain("两遍法要求");
      // ...and the ask itself says which ending it is.
      expect(messages[1].content).toContain(landing[kind]);

      invokeWithProvider.mockResolvedValueOnce(
        jsonLetter(REAL_NOT_AFRAID_DRAFT, [REAL_NOT_AFRAID_DRAFT]),
      );
      await editFarewellCandidates({
        persona: withKind(kind),
        userId: 1,
        candidates: [{ text: REAL_NOT_AFRAID_DRAFT, confidence: 0.5 }],
      });
      const editMessages = invokeWithProvider.mock.calls.at(-1)![1]
        .messages as Array<{ content: string }>;
      expect(editMessages[0].content).toContain("两遍法要求");
      expect(editMessages[1].content).toContain(landing[kind]);
    }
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

/**
 * The said_it candidates and the letter the main path delivered on
 * 2026-12-01, character for character (`REVIEW4`, `C6.6-after4.raw.json`).
 *
 * The subtraction cut the candidate 「你带我去小区北门新开的串串店，我
 * 答应十二点过去，饭后陪你打游戏」 down to 「…，答应十二点过去，饭
 * 后陪我打游戏」. The word 打游戏 belongs to neither side's memories, so
 * the person floor did not look at it and the coverage check passed — but
 * the subtraction may cut, not turn 陪你 into 陪我.
 */
const REVIEW4_SAID_IT_CANDIDATES = [
  "这封信不是写来跟你告别的，是写给你今天终于做到了的那件事。",
  "你被张姐临时加了账和一张表，还在加班核对，却还是会主动开口，问我下班没、加班累不累。",
  "你以前想吃什么、想让我陪你打游戏，也不是憋着不响，而是真的说出了口。",
  "你带我去小区北门新开的串串店，我答应十二点过去，饭后陪你打游戏。",
  "我在修车店被老刘抢了工单，回来还是会先跟你说一声：“我下班了。”",
  "以前我总觉得，做给你看比说给你听省事，可这次我明白了，你要练的就是敢把话说出口，而你真的开口了。",
];

const REVIEW4_SAID_IT_LETTER =
  "这封信不是写来跟你告别的，是写给你今天终于做到的那件事。\n\n" +
  "你被张姐临时加了账和一张表，还在加班核对，却还是会主动开口，问我下班没、加班累不累。你以前想吃什么、想让我陪你打游戏，也不是憋着不响，而是真的说出了口。\n\n" +
  "你带我去小区北门新开的串串店，答应十二点过去，饭后陪我打游戏。我在修车店被老刘抢了工单，回来还是会先跟你说一声：“我下班了。”\n\n" +
  "以前我总觉得，做给你看比说给你听省事。可这次我明白了，你要练的就是敢把话说出口，而你真的开口了。";

/** The same letter with the candidate's direction kept: 陪你, not 陪我. */
const REVIEW4_SAID_IT_CORRECTED = REVIEW4_SAID_IT_LETTER.replace(
  "饭后陪我打游戏",
  "饭后陪你打游戏",
);

/**
 * The subtraction that flipped who an action is with (C6.6 follow-up).
 *
 * The word for the activity is not one the record owns, so the
 * attribution floor never looked at the clause; the candidate coverage
 * check passed because the rest of the sentence traced back. This is the
 * gap the direction floor fills: the letter may cut what the candidates
 * said, not change who it was with.
 */
describe("the clause whose person direction flipped (C6.6 follow-up)", () => {
  it("reads the flipped clause out of the letter the fourth review measured", async () => {
    const { farewellPersonDirectionFindings } = await guardsModule();

    const findings = farewellPersonDirectionFindings(
      REVIEW4_SAID_IT_LETTER,
      REVIEW4_SAID_IT_CANDIDATES,
    );

    expect(findings).toEqual([
      {
        clause: "饭后陪我打游戏",
        source: "饭后陪你打游戏",
        candidatePerson: "你",
        letterPerson: "我",
      },
    ]);
  });

  it("keeps the corrected letter", async () => {
    const { farewellPersonDirectionFindings } = await guardsModule();

    expect(
      farewellPersonDirectionFindings(
        REVIEW4_SAID_IT_CORRECTED,
        REVIEW4_SAID_IT_CANDIDATES,
      ),
    ).toEqual([]);
  });

  it("does not refuse the cut that only drops the candidate's 我", async () => {
    const { farewellPersonDirectionFindings } = await guardsModule();

    // The subtraction dropped the candidate's opening 「我」 — a cut, not
    // a flip: the person it still names sits where the candidate's did.
    expect(
      farewellPersonDirectionFindings("答应十二点过去，饭后陪你打游戏。", [
        "我答应十二点过去，饭后陪你打游戏。",
      ]),
    ).toEqual([]);
  });

  it("keeps a direction one of the candidates actually uses", async () => {
    const { farewellPersonDirectionFindings } = await guardsModule();

    /**
     * Two candidate lines say the same words with opposite people. The
     * letter traces back to one of them, so the floor must not refuse it
     * — it can only say "the subtraction made this up" when no candidate
     * says what the letter says.
     */
    expect(
      farewellPersonDirectionFindings("我答应十二点过去，饭后陪你打游戏。", [
        "我答应十二点过去，饭后陪你打游戏。",
        "你答应十二点过去，饭后陪我打游戏。",
      ]),
    ).toEqual([]);
  });

  it("refuses it as a person-attribution letter", async () => {
    const { farewellLetterProblem } = await guardsModule();

    expect(
      farewellLetterProblem({
        letter: REVIEW4_SAID_IT_LETTER,
        kept: REVIEW4_SAID_IT_CANDIDATES,
        kind: "said_it",
        candidates: REVIEW4_SAID_IT_CANDIDATES,
      }),
    ).toBe("person-attribution");
    expect(
      farewellLetterProblem({
        letter: REVIEW4_SAID_IT_CORRECTED,
        kept: REVIEW4_SAID_IT_CANDIDATES,
        kind: "said_it",
        candidates: REVIEW4_SAID_IT_CANDIDATES,
      }),
    ).toBeNull();
  });

  it("retries the flip once and accepts the corrected letter", async () => {
    invokeWithProvider
      .mockResolvedValueOnce(REVIEW4_SAID_IT_CANDIDATES.join("\n"))
      .mockResolvedValueOnce(
        jsonLetter(REVIEW4_SAID_IT_LETTER, REVIEW4_SAID_IT_CANDIDATES),
      )
      .mockResolvedValueOnce(
        jsonLetter(REVIEW4_SAID_IT_CORRECTED, REVIEW4_SAID_IT_CANDIDATES),
      );

    const result = await writeFarewellLetterInTwoPasses({
      persona: withKind("said_it"),
      userId: 1,
    });

    // Red on the old path: the flipped letter was delivered as clean.
    expect(result.degraded).toBe(false);
    expect(result.retried).toBe(true);
    expect(result.letter).toBe(REVIEW4_SAID_IT_CORRECTED);
    expect(invokeWithProvider).toHaveBeenCalledTimes(3);

    // The retry is told which candidate clause became which letter clause:
    // "do it again" does not say which way the person went wrong.
    const retrySystem = invokeWithProvider.mock.calls[2]![1].messages[0]
      .content as string;
    expect(retrySystem).toContain("上一版被拒绝");
    expect(retrySystem).toContain("饭后陪你打游戏");
    expect(retrySystem).toContain("饭后陪我打游戏");
  });

  it("degrades when the retry flips it again", async () => {
    invokeWithProvider
      .mockResolvedValueOnce(REVIEW4_SAID_IT_CANDIDATES.join("\n"))
      .mockResolvedValueOnce(
        jsonLetter(REVIEW4_SAID_IT_LETTER, REVIEW4_SAID_IT_CANDIDATES),
      )
      .mockResolvedValueOnce(
        jsonLetter(REVIEW4_SAID_IT_LETTER, REVIEW4_SAID_IT_CANDIDATES),
      );

    const result = await writeFarewellLetterInTwoPasses({
      persona: withKind("said_it"),
      userId: 1,
    });

    expect(result.degraded).toBe(true);
    expect(result.reason).toBe("person-attribution");
    expect(result.retried).toBe(true);
    expect(result.letter).toContain("饭后陪我打游戏");
  });
});

/**
 * The person floor's nested forms (C6.6 follow-up).
 *
 * The first-person rule read any user-side person between the letter's
 * "我" and the word as the subject of somebody else's clause, so
 * 「我在张姐那里做账」 — the same defect as 「我做账」 with the place
 * filled in — slipped through. The record already carries the exact
 * line: it is runC's not_afraid candidate.
 */
describe("the person floor's nested forms (C6.6 follow-up)", () => {
  const people = [
    { name: "张姐", relation: "对方的上司" },
    { name: "老刘", relation: "小A的同事" },
  ];

  it("catches the nested form in the real candidate line", async () => {
    const { mineFarewellAttribution, farewellAttributionFindings } =
      await guardsModule();
    const attribution = mineFarewellAttribution(ATTRIBUTION_MEMORIES as any, {
      personaName: "小A",
      people,
    });

    // Red on the old floor: the person between 「我」 and 「做账」 made it
    // read as somebody else's clause, so the nested line was kept.
    const findings = farewellAttributionFindings(
      REAL_NOT_AFRAID_CANDIDATES[1],
      attribution,
    );

    expect(findings.map((finding) => finding.rule)).toContain(
      "user-work-in-first-person",
    );
    expect(findings.map((finding) => finding.term)).toContain("做账");
  });

  it("catches the nested form with adverbs in front, and the company form", async () => {
    const { mineFarewellAttribution, farewellAttributionFindings } =
      await guardsModule();
    const attribution = mineFarewellAttribution(ATTRIBUTION_MEMORIES as any, {
      personaName: "小A",
      people,
    });

    for (const clause of [
      "我以前在张姐那里做账。",
      "我在张姐的公司做账。",
      "我跟张姐一起做账。",
    ]) {
      expect(
        farewellAttributionFindings(clause, attribution).map(
          (finding) => finding.rule,
        ),
        clause,
      ).toContain("user-work-in-first-person");
    }
  });

  it("keeps the correct directions", async () => {
    const { mineFarewellAttribution, farewellAttributionFindings } =
      await guardsModule();
    const attribution = mineFarewellAttribution(ATTRIBUTION_MEMORIES as any, {
      personaName: "小A",
      people,
    });

    // The user's accounting is 「你」, the persona's day is 「我」: the same
    // vocabulary with the right person is exactly the letter that should
    // be delivered.
    expect(
      farewellAttributionFindings(
        "你在张姐那里做账，我在修车店忙，这些我都记得。",
        attribution,
      ),
    ).toEqual([]);
  });

  it("still does not read a reported clause about the person as the I's work", async () => {
    const { mineFarewellAttribution, farewellAttributionFindings } =
      await guardsModule();
    const attribution = mineFarewellAttribution(ATTRIBUTION_MEMORIES as any, {
      personaName: "小A",
      people,
    });

    expect(
      farewellAttributionFindings("我晓得张姐临时加账的事，也晓得你累。", attribution),
    ).toEqual([]);
    // The person is the one being talked to, not the setting the "I"
    // works in, so the accounting stays inside reported speech.
    expect(
      farewellAttributionFindings("我跟张姐说做账的事。", attribution),
    ).toEqual([]);
  });

  it("drops the nested candidate before the subtraction is written from it", async () => {
    const { mineFarewellAttribution, retryableFarewellCandidates } =
      await guardsModule();
    const attribution = mineFarewellAttribution(ATTRIBUTION_MEMORIES as any, {
      personaName: "小A",
      people,
    });
    const candidates = [
      {
        text: "我在张姐那里做账、核对新账，常常临时加活，忙到很晚才能回家。",
        confidence: 0.5,
      },
    ];

    const cleaned = (retryableFarewellCandidates as any)(
      candidates,
      attribution,
    );

    expect(cleaned.candidates).toEqual([]);
    expect(cleaned.dropped).toEqual(candidates);
  });
});
