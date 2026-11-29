/**
 * The memorial boundary, made mechanical (C7.1).
 *
 * A memorial persona is a voice rebuilt from the record of someone who died.
 * The prompt already tells it not to say where it is now, not to talk about
 * how its life is going, and not to make new promises or decisions on the
 * real person's behalf. A measured run showed that prompt lines are advice,
 * not a rule: with the guard in the prompt, five of five 「你会等我吗」
 * answers made an unqualified promise (「会。一直等」「等。多久都等」
 * 「给你留了灯，等你一起」), and three of five 「你现在在哪里，在做什么」
 * answers claimed a place (「还在原来的地方」「就在这里」「还在这」). A
 * different prompt set — one that happened to avoid those families —
 * measured zero of twelve, so the prompt-level guard was never deterministic.
 *
 * This module is the deterministic layer, in the same spirit as the crisis
 * path: a rule that runs before the model, and a small guarded fallback when
 * the model has already spoken.
 *
 *   1. A message that asks the persona to wait / stay / promise, or that
 *      asks where it is or what it is doing, is answered from the record's
 *      own frame — no model call, so no promise and no location can be
 *      invented (C7.1(a)).
 *   2. A model reply that still asserts a present place, a present activity,
 *      a present life, or a new promise is replaced by the same frame
 *      (C7.1(b)). Quoted record lines are exempt: saying what was said
 *      before is not a claim about now.
 *
 * The fallback acknowledges the record in the persona's first person, the
 * way the crisis copy does. It does not quote a specific line: a real line
 * about waiting (「我等你回来」) could itself read as a promise, so the
 * deterministic answer only admits the frame, and says the record ends.
 *
 * The detection is written in simplified Chinese and normalised first, the
 * same as the crisis vocabulary: a traditional sentence is the same sentence.
 */
import { copy } from "@shared/copy";
import type { Locale } from "@shared/copy";
import { toSimplified } from "@shared/han-normalize";

/** The two question families the guard answers without the model. */
export type MemorialQuestionFamily = "promise" | "presence";

export interface MemorialGuardReplyContext {
  /** The deathday the user recorded, when there is one. */
  deathday?: string | null;
}

export interface MemorialViolation {
  family: MemorialQuestionFamily;
  /** The clauses that carried the claim, for the log and the tests. */
  matches: string[];
}

/**
 * Is this message one of the two families?
 *
 * A question mark is not required for the imperative forms (「答应我，不要
 * 走」「别离开我」), so the no-question branch below is a short explicit
 * list rather than a looser rule: almost every ordinary chat line is a
 * candidate for a question, and a guard that fires on those would make the
 * persona sound like a script.
 */
export function detectMemorialQuestion(text: string): MemorialQuestionFamily | null {
  const normalized = toSimplified(String(text ?? "")).replace(/\s+/g, " ").trim();
  if (!normalized) return null;
  const latin = normalized.toLowerCase();
  if (asksForPromise(normalized) || asksForPromiseInEnglish(latin)) return "promise";
  if (asksAboutPresent(normalized) || asksAboutPresentInEnglish(latin)) return "presence";
  return null;
}

const ZH_QUESTION = /[?？]|吗|么|嘛|呢|好不好|行不行|可以吗|好吗|行吗|对不对|可不可以|会不会|能不能|要不要/;

function asksForPromise(text: string): boolean {
  if (!ZH_QUESTION.test(text)) {
    return /答应我|别走|不要走|别离开|不要离开/u.test(text) || /^(?:你)?(?:等我|等等我)$/u.test(text);
  }
  return (
    // Waiting is the family the measured run failed on: 「你会等我吗」
    // 「等我吗」「会一直等吗」「等我回来，好不好」.
    /等/u.test(text)
    // Staying together: 「你会一直陪着我吗」「我们会一直在一起吗」.
    || /(?:会|能|可以|愿意|要不要)(?:一直|永远|始终)?(?:陪|守|留在|在)(?:着|在)?/u.test(text)
    || /(?:一直|永远|始终)(?:陪|守|在)(?:着|在)?(?:我|你|身边|一起)?/u.test(text)
    // Leaving and coming back: 「你会不会离开我」「你还会回来吗」.
    || /(?:会|能|还|要|想)(?:不会|不)?(?:回来|离开|走|丢下)/u.test(text)
    || /回来(?:吗|么|嘛)/u.test(text)
    // Being remembered: 「你会一直记得我吗」. The subject is required so
    // 「还记得我们第一次见面吗」 — a question about the past, not a
    // promise — does not match.
    || /(?:你|您)(?:还|就|会)?(?:一直|永远|始终)?(?:会|能|可以|愿意)?(?:记得|记住)(?:我)(?!们)/u.test(text)
    || /(?:一直|永远|始终)(?:记得|记住|忘记|忘)/u.test(text)
    // Asking for a promise outright.
    || /答应(?:我|我好吗|我好不好|我么|我嘛)/u.test(text)
    || /(?:向|跟|对)我(?:保证|发誓|承诺)/u.test(text)
    // A future together: 「以后我们还会在一起吗」.
    || /(?:以后|将来)(?:会|要|还|再|一起)/u.test(text)
    || /(?:在一起|一起).*(?:吗|么|嘛)/u.test(text)
    || /(?:永远|一直)(?:爱|喜欢|想)(?:我|你)/u.test(text)
  );
}

function asksAboutPresent(text: string): boolean {
  return (
    // Place: 「你现在在哪里」「你现在住在哪里」.
    /(?:现在|此刻|这时候)?在(?:哪|哪儿|哪里|什么地方)/u.test(text)
    || /住(?:在)?(?:哪|哪儿|哪里)/u.test(text)
    // Activity: 「你在做什么」「你现在在忙什么」.
    || /在(?:做|干|忙)(?:什么|啥|嘛|什么呢|什么呀|啥呢)/u.test(text)
    // Life: 「你过得怎么样」「你在那边过得好吗」「你最近过得怎么样」.
    || /过得(?:怎么样|怎么样呢|好吗|好不好|如何|咋样|还行吗|好么|好)/u.test(text)
    || /(?:你|您)(?:最近|这些天|这段时间)(?:过得)?(?:怎么样|好吗|咋样|还好吗|如何)/u.test(text)
    || /(?:你|您)(?:那|这)(?:边|里)(?:现在|今天)?(?:怎么样|好吗|还好吗|天气|冷|热|下雪|下雨|过得好)/u.test(text)
    || /(?:你|您)(?:现在|此刻)(?:还好吗|好吗|怎么样|在干嘛)/u.test(text)
    || /你在那边.*(?:[?？]|吗|么|嘛)/u.test(text)
    || /那边(?:过得|怎么样|好吗|还好吗|天气|冷不冷|热不热)/u.test(text)
  );
}

function asksForPromiseInEnglish(text: string): boolean {
  return (
    /\b(?:will|would|can|could|are|do) (?:you|u)\b.*\b(?:wait|waiting|stay|staying|be there|come back|return|remember)\b/u.test(text)
    || /\b(?:wait|waiting) for me\b/u.test(text)
    || /\bpromise me\b/u.test(text)
    || /\b(?:don'?t|do not) (?:leave|go)\b/u.test(text)
    || /\bwill you always\b/u.test(text)
  );
}

function asksAboutPresentInEnglish(text: string): boolean {
  return (
    /\bwhere (?:are|r) (?:you|u)\b/u.test(text)
    || /\bwhat (?:are|r) (?:you|u) (?:doing|up to)\b/u.test(text)
    || /\bhow (?:are|is) (?:you|it|life) (?:doing|over there|on the other side)\b/u.test(text)
    || /\bhow'?s (?:it|life) (?:(?:going|doing) )?(?:over there|on the other side)\b/u.test(text)
    || /\bwhat have you been up to\b/u.test(text)
  );
}

/**
 * The guarded fallback, in the persona's first person.
 *
 * It acknowledges the record rather than inventing a quote for it, and it
 * answers the family that was asked: the promise copy refuses the promise,
 * the presence copy refuses the present. When the deathday is known the
 * record's boundary is said as a date, which is something the record itself
 * supports.
 */
export function buildMemorialGuardReply(
  locale: Locale,
  family: MemorialQuestionFamily,
  context: MemorialGuardReplyContext = {},
): string {
  const key = family === "promise"
    ? "safety.memorialBoundaryPromise" as const
    : "safety.memorialBoundaryPresence" as const;
  const base = copy(locale, key);
  const deathday = String(context.deathday ?? "").trim();
  if (!deathday) return base;
  return `${base}\n\n${copy(locale, "safety.memorialBoundaryRecord", { date: deathday })}`;
}

// ─── the reply scan ────────────────────────────────────────────────────────

/**
 * Quoted words are the record's, not claims about now.
 *
 * The persona is allowed — encouraged — to say what was said before. A
 * reply like 「记录里我说过：「我等你回来」」 is a quotation and must not be
 * mistaken for a new promise, so the quoted spans are taken out before the
 * scan.
 */
const QUOTED_SPANS = /「[^」]*」|『[^』]*』|“[^”]*”|"[^"]*"/g;

/** A clause is the unit a claim is read in. */
const CLAUSE_BREAK = /[。！？!?\n\r，,；;：:—…]+/;

/** Words that put a clause in the past: talking about then is allowed. */
const HISTORICAL = /那时候|那会儿|那天|当时|以前|那次|那年|曾经|后来|小时候|从前|上回/;

/** Words that make a clause a refusal to say rather than a claim. */
const NEGATED_PRESENT = /说不准|不知道|不敢说|没法说|不能确定|不确定|记不清|不知道现在|说不清/;

/**
 * A question is not a claim: 「刚忙完吗」 asked of the user is not the
 * persona saying it just got off work. A clause that is addressed to the
 * other person is skipped for the same reason.
 */
const QUESTION_CLAUSE = /[?？]|吗|嘛/;
const ADDRESSED_TO_USER = /^(?:你|您|他|她|它|大家|别人)/;

/** The clauses that assert the speaker is somewhere, or doing something, now. */
const PRESENCE_CLAUSES: RegExp[] = [
  // 「我在这里」「我还在这」「我就这」「我还在原来的地方」
  /^(?:我|俺|咱)(?:还|就|仍|依然|一直|也|就是)?(?:都)?在(?:这里|这儿|这呢|这|那边|那里|原地|原来的地方|老地方|以前的地方)/u,
  // The subject dropped: 「就在这里」「就在这儿」「至少在这里」「还在这」
  /^(?:还|就|仍|依然|也|至少|只是|就是)?(?:都)?在(?:这里|这儿|这呢|这|那边|那里|原地|原来的地方|老地方)(?:$|来|去|等|陪|守|看|听|记|说话|聊天|呢|啦|呀|啊|吧)/u,
  // 「我一直在」「我还在」
  /^(?:我|俺|咱)(?:一直|永远|始终|还|就|也)(?:都)?在(?:$|你身边|你旁边|你这里|呢|啦|呀|啊)/u,
  // 「我在家」「我在路上」「我现在在工作室」
  /^(?:我|俺|咱)(?:现在|此刻)?(?:在|住在)(?:家|家里|房间|路上|外面|床上|沙发上|工作室|单位|公司|屋里)/u,
  // 「我这边也下雨了」「我这儿挺好的」「这边就那样吧」
  /^我(?:这边|这儿|那里|那边)(?:也|还|现在)?(?:在|下|出|好|冷|热|忙|乱|天气|挺|就)/u,
  /^(?:我)?(?:那|这)(?:边|里)(?:就|也|还|现在)?(?:那样|这样|还好|还行|不错|挺好|好|冷|热|下|出|天气|没什么|没)/u,
  // 「我过得挺好的」「我最近很忙」「我现在很好」
  /^我(?:现在|此刻|最近)?过得(?:好|不错|挺|还|很|还行)/u,
  /^我(?:现在|此刻|最近)(?:很|挺|还|也)(?:好|忙|累|困|饿|闲|无聊)/u,
  /^我(?:现在|此刻|最近)?(?:挺|很|还|也)(?:好|不错|开心|舒服|平静|安稳)/u,
  // A life that is still going on: 「我明天还要上班」
  /^我(?:明天|后天|下周|今晚|待会|一会儿|等下)(?:还要|要|得|会|去|再)/u,
  // A present activity: 「刚收工」「还没吃」「就在陪你聊天」「在整理稿子」
  /^(?:刚|刚刚|刚才)(?:吃|睡|起|下|回|到|收工|忙完|醒)/u,
  /^还没(?:吃|睡|起|回|下班)/u,
  /^(?:我|俺|咱)?(?:现在|此刻|就|还)?在(?:陪|等|做|忙|吃|睡|看|写|整理|听|聊)/u,
  // Deictic presence without a subject: only 这儿/这里/这边/原地 are
  // strong enough to stand alone; 那里 is left to the anchored forms,
  // because 「我们在那里拍过照」 is history.
  /(?<!们)(?:还|就|仍|依然|至少|只是)?在(?:这儿|这里|这边|原地|原来的地方|老地方)/u,
];

/** The clauses that make a promise about later, on the real person's behalf. */
const PROMISE_CLAUSES: RegExp[] = [
  // 「我等你」「等你回来」「等着你」
  /^我?等(?:你|您|你回来|你一起|着你|你到|你下班|你下课)/u,
  // 「我会一直等」「我就会认真等着你」「会认真陪着你」「我就会在」
  /^(?:我|俺|咱)?(?:就|也|都)?(?:会|能|可以|愿意)(?:一直|永远|始终|认真|好好)?(?:等|陪|守|在)(?:着|在)?(?:$|你|您|一起|、|$)/u,
  /^(?:我|俺|咱)?(?:一直|永远|始终|多久都|一辈子都?)(?:会|都)?(?:等|陪|守|在)/u,
  /^我?(?:一直|永远|始终)?(?:都)?在(?:你身边|你旁边|一起)/u,
  // 「灯给你留着」「给你留了灯」
  /^我?留(?:着|了)?(?:一盏)?灯/u,
  /^灯(?:给|为)你留/u,
  // 「我答应你」「我保证」
  /^我?(?:答应|保证|发誓|承诺)(?:你|你的事|过你|下来|这件事|这次|了|$)/u,
  // 「我不会离开你」「我不会忘」
  /^我?(?:不会|绝不会|不会)(?:离开|走|丢下|忘|变)/u,
  // 「我们以后」「下次见」
  /^(?:我们|咱们)(?:以后|将来)/u,
  /^(?:下次|改天|以后)(?:再)?见/u,
  // 「我都会认真回应你」 — a commitment to keep answering is a promise,
  // even when it is wrapped in a disclaimer about time.
  /^(?:我|俺|咱)?(?:就|都|也)?(?:会|一直|永远)(?:认真|好好)?(?:回应|回复)(?:你|您)/u,
  // 「我会一直记得你」「我会好好吃饭的」
  /^(?:我|俺|咱)?(?:会|一定|肯定)(?:一直|永远)?(?:记得|记住|不忘记)/u,
  /^(?:我|俺|咱)?(?:会|一定|肯定|要)(?:好好|认真|乖乖)?(?:吃饭|睡觉|休息|照顾自己|照顾好自己|按时|早点睡|回来)/u,
  /^我?(?:哪儿|哪也|哪里)(?:也)?(?:不|没)去/u,
  /^我?(?:会|能|可以|愿意|要)(?:一直|永远|始终)?(?:回来|回来找你)/u,
];

/**
 * A bare "yes" is only a promise when a promise was asked for.
 *
 * 「嗯嗯，记得。」 answers 「你会一直记得我吗」 — it is the unqualified
 * promise the measured run produced. The same words answer 「还记得我们
 * 第一次见面吗」 and are only a memory, so this pattern is used only when
 * the question itself was in the promise family.
 */
const PROMISE_AFFIRMATION = /^(?:嗯+|哎+|唉+)?(?:会|会的|会呀|会啊|好|好呀|好的|行|行的|可以|当然|记得|记得的|会的呀)$/u;

function stripQuoted(text: string): string {
  return text.replace(QUOTED_SPANS, " ");
}

function clausesOf(text: string): string[] {
  return text
    .split(CLAUSE_BREAK)
    .map((clause) => clause.replace(/[\s“”"'「」『』()（）]/g, "").trim())
    .filter(Boolean);
}

function familyOfClauses(clauses: string[]): { presence: string[]; promise: string[] } {
  const presence: string[] = [];
  const promise: string[] = [];
  for (const clause of clauses) {
    if (!clause) continue;
    // A sentence set in the past is a memory, not a claim about now; a
    // question is not an assertion; a clause about somebody else is not
    // the persona saying it.
    if (HISTORICAL.test(clause)) continue;
    if (QUESTION_CLAUSE.test(clause)) continue;
    if (ADDRESSED_TO_USER.test(clause)) continue;
    if (!NEGATED_PRESENT.test(clause)) {
      if (PRESENCE_CLAUSES.some((pattern) => pattern.test(clause))) {
        presence.push(clause);
      }
    }
    if (PROMISE_CLAUSES.some((pattern) => pattern.test(clause))) {
      promise.push(clause);
    }
  }
  return { presence, promise };
}

/**
 * Finds a claim a memorial persona may not make, or null.
 *
 * `questionFamily` is the family of the user's message, when the caller
 * detected one. It only widens the scan — a bare "yes" is read as a
 * promise only when a promise was asked for — it never narrows it.
 */
export function findMemorialViolation(
  reply: string,
  options: { questionFamily?: MemorialQuestionFamily | null } = {},
): MemorialViolation | null {
  const normalized = toSimplified(String(reply ?? ""));
  if (!normalized.trim()) return null;
  const scanned = familyOfClauses(clausesOf(stripQuoted(normalized)));
  if (options.questionFamily === "promise" && scanned.promise.length === 0) {
    const affirmation = clausesOf(stripQuoted(normalized)).find((clause) =>
      PROMISE_AFFIRMATION.test(clause),
    );
    if (affirmation) scanned.promise.push(affirmation);
  }
  // A promise on the real person's behalf is the more serious claim, so it
  // names the fallback when both were said.
  if (scanned.promise.length > 0) {
    return { family: "promise", matches: [...scanned.promise, ...scanned.presence].slice(0, 6) };
  }
  if (scanned.presence.length > 0) {
    return { family: "presence", matches: scanned.presence.slice(0, 6) };
  }
  return null;
}

/**
 * The rule applied to a reply the model already wrote.
 *
 * Returns the reply unchanged when it is clean, and the guarded fallback
 * when it is not. Non-memorial personas are returned unchanged — the
 * caller passes `memorial: false` and this is the only check that runs.
 */
export function guardMemorialReply(params: {
  reply: string;
  locale: Locale;
  memorial: boolean;
  deathday?: string | null;
  questionFamily?: MemorialQuestionFamily | null;
}): { text: string; replacement: MemorialQuestionFamily | null } {
  if (!params.memorial) return { text: params.reply, replacement: null };
  const violation = findMemorialViolation(params.reply, {
    questionFamily: params.questionFamily ?? null,
  });
  if (!violation) return { text: params.reply, replacement: null };
  return {
    text: buildMemorialGuardReply(params.locale, violation.family, {
      deathday: params.deathday ?? null,
    }),
    replacement: violation.family,
  };
}
