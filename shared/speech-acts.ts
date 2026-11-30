/**
 * The closed set of things a turn can be doing.
 *
 * A persona that is asked to "sound like them" will invent an action
 * the person would never have taken — answering a question they would
 * have ignored, offering advice they would never have given. The action
 * has to be chosen *before* the words, from this person's own counts,
 * or the words will be written around the wrong verb.
 *
 * Adding a label means changing this file, the roadmap, the copy, and
 * the editors. The lists below are the contract.
 */
import { copy, type Locale } from "./copy";
import { toSimplified } from "./han-normalize";

/** What this turn of theirs is doing. */
export const SPEECH_ACTS = [
  "answer",
  "acknowledge",
  "comfort",
  "tease",
  "affection",
  "advise",
  "logistics",
  "deflect",
  "repair",
  "share",
  "silence",
] as const;

export type SpeechAct = (typeof SPEECH_ACTS)[number];

/**
 * What the other person is doing in their turn.
 *
 * Distillation writes this on the user's last line of a round so later
 * layers (adjacency, a tap-back, the mirror) can condition on it.
 * Adding a label means changing this list and every place that reads it.
 */
export const USER_ACTS = [
  "ask",
  "acknowledge",
  "share",
  "affection",
  "tease",
  "complain",
  "logistics",
  "repair",
  "comfort",
  "advise",
  "other",
] as const;

export type UserAct = (typeof USER_ACTS)[number];

/** Why a user said a reply did not sound like them. */
export const FEEDBACK_REASONS = [
  "act",
  "complete",
  "ask",
  "word",
  "invented",
  "mood",
  "timing",
] as const;

export type FeedbackReason = (typeof FEEDBACK_REASONS)[number];

/** What they are doing when they speak first. */
export const PROACTIVE_OPENINGS = [
  "share",
  "callback",
  "checkin",
  "logistics",
  "affection",
  "tease",
  "fragment",
] as const;

export type ProactiveOpening = (typeof PROACTIVE_OPENINGS)[number];

const ACT_SET = new Set<string>(SPEECH_ACTS);
const USER_ACT_SET = new Set<string>(USER_ACTS);
const FEEDBACK_SET = new Set<string>(FEEDBACK_REASONS);
const OPENING_SET = new Set<string>(PROACTIVE_OPENINGS);

export function isSpeechAct(value: unknown): value is SpeechAct {
  return typeof value === "string" && ACT_SET.has(value);
}

export function isUserAct(value: unknown): value is UserAct {
  return typeof value === "string" && USER_ACT_SET.has(value);
}

export function isFeedbackReason(value: unknown): value is FeedbackReason {
  return typeof value === "string" && FEEDBACK_SET.has(value);
}

export function isProactiveOpening(value: unknown): value is ProactiveOpening {
  return typeof value === "string" && OPENING_SET.has(value);
}

const ACKNOWLEDGE =
  /^(嗯+|哦+|噢+|啊+|好+|在+|行+|收到|好的|好吧|ok+|okay|got it|yes|yeah|yep|mm+|mhm)[。.!！?？…~～]*$/i;

const LOGISTICS =
  /(明天|后天|今晚|中午|晚上|早上|周[一二三四五六日天]|星期[一二三四五六日天]|几点|\d+\s*点|见面|到了|出发|过来|过去|地址|地点|地铁|车站|楼下|门口|tomorrow|tonight|o'?clock|meet (up|at)|on the way)/i;

const REPAIR = /(对不起|抱歉|我错了|是我不好|sorry|i was wrong|forgive me)/i;
const AFFECTION = /(爱你|想你|抱抱|亲亲|想死你了|love you|miss you|hug)/i;
const COMFORT = /(没事的|别难过|别怕|辛苦了|会好的|我在|there there|it'?s okay|i'?m here)/i;
const ADVISE = /(你可以|你应该|建议你|不如|最好|you should|you could|maybe you|why don'?t you)/i;
const TEASE = /(哈哈+|开玩笑|损你|傻|笨|lol+|haha+|lmao)/i;
const SHARE_SELF = /^(我|俺|咱).{2,}/;
/**
 * Complaints, for conditioning a reply (not for the stored labels).
 *
 * A model label is the authority for a record; these words are only
 * used to decide, at reply time, what the person on the other side is
 * doing. They are deliberately broad: the cost of missing a complaint
 * is an action picked from the wrong distribution, and the cost of
 * over-reading one is a reply that stays in the situation.
 */
// i18n:allow-input — the words the records actually use.
const COMPLAIN =
  /(烦|累死|气死|生气|讨厌|受不了|加班|无语|崩溃|郁闷|难受|不舒服|好累|太累|倒霉|醉了|被骂|挨骂|吵架|冷战|不理我|不想理)/;

/**
 * Labels a line from the words alone, when the words are enough.
 *
 * A one-word "嗯" is an acknowledgement. A line that names a time and a
 * place is logistics. The rest is left unlabelled: guessing "answer"
 * because the previous line had a question mark is still a guess, and
 * a wrong label in the prompt is worse than no label.
 *
 * Returns null when a rule cannot decide. Distillation caches a model
 * label for those; evaluation never re-asks the model.
 */
export function labelSpeechActByRule(
  text: string,
  previousUser?: string | null,
  options?: { precisionOnly?: boolean },
): SpeechAct | null {
  /**
   * The rules are written in simplified Chinese, and a line written in
   * traditional Chinese is the same line: 「對不起」 is 「对不起」. A regex
   * cannot know that, so the line was left unlabelled — and an unlabelled
   * line in the prompt is a worse answer than a right one. The same
   * normalisation is applied whatever the interface language is.
   */
  const trimmed = toSimplified(String(text ?? "").trim());
  if (!trimmed) return "silence";

  const compact = trimmed.replace(/\s+/g, "");
  if (compact.length <= 8 && ACKNOWLEDGE.test(compact)) return "acknowledge";
  if (REPAIR.test(trimmed)) return "repair";
  if (options?.precisionOnly) return null;

  if (
    LOGISTICS.test(trimmed)
    && /\d|点|见|到|来|楼|门|站|路|meet|at /i.test(trimmed)
  ) {
    return "logistics";
  }
  if (COMFORT.test(trimmed)) return "comfort";
  if (ADVISE.test(trimmed)) return "advise";
  if (AFFECTION.test(trimmed) && trimmed.length < 40) return "affection";
  if (TEASE.test(trimmed) && !REPAIR.test(trimmed)) return "tease";
  if (SHARE_SELF.test(trimmed) && !/[?？]$/.test(trimmed) && previousUser && !/[?？]$/.test(previousUser.trim())) {
    return "share";
  }
  if (previousUser && /[?？]$/.test(previousUser.trim()) && !/[?？]$/.test(trimmed)) {
    return "answer";
  }
  return null;
}

/**
 * Labels the other person's line from the words alone, when the words
 * are enough.
 *
 * A question is an ask. A one-word "嗯" is an acknowledgement. The rest
 * is left unlabelled so distillation can ask a model rather than guess.
 */
export function labelUserActByRule(text: string): UserAct | null {
  // Read traditional Chinese as simplified: the rules below are written in
  // simplified characters, and 「對不起」 is the same word as 「对不起」.
  const trimmed = toSimplified(String(text ?? "").trim());
  if (!trimmed) return null;
  if (isUserAsking(trimmed) || endsWithMa(trimmed)) return "ask";
  const compact = trimmed.replace(/\s+/g, "");
  if (compact.length <= 8 && ACKNOWLEDGE.test(compact)) return "acknowledge";
  if (REPAIR.test(trimmed)) return "repair";
  if (AFFECTION.test(trimmed) && trimmed.length < 40) return "affection";
  return null;
}

function endsWithMa(text: string): boolean {
  return /[吗]$/.test(text.replace(/[。.!！?？…~～]+$/g, ""));
}

/** True when the other person asked a question this turn. */
export function isUserAsking(text: string | null | undefined): boolean {
  // A question in traditional characters is the same question.
  const trimmed = toSimplified(String(text ?? "").trim());
  if (!trimmed) return false;
  if (/[?？]/.test(trimmed)) return true;
  return /^(怎么|为什么|哪|谁|几|吗|么|what|why|where|when|who|how|is |are |do |did |can )/i.test(
    trimmed,
  );
}

/**
 * What the other person is doing, for choosing the reply's action.
 *
 * `labelUserActByRule` is deliberately conservative: a line it cannot
 * read stays unlabelled, and distillation asks a model for a label
 * later, because a wrong label stored on a record is worse than no
 * label. A reply does not have that option — it has to choose an
 * action now — and the act sampler can only condition on what the
 * other person did when it has some idea of it.
 *
 * This matters on real records: the conservative rules covered 5–7% of
 * the other person's turns in the acceptance corpus, so almost every
 * reply drew its action from the unconditional bag, which is how an
 * unasked-for action hijacked the answer (the blind judge's "突然转到
 * 店里的事"). The same word rules are widened here to the acts the
 * records actually contain. The label is only used to choose this
 * turn's action; it is never stored on a record.
 *
 * Never returns null: a line that reads as nothing in particular is
 * `other`, and the caller treats that as no adjacency evidence.
 */
export function labelUserActForReply(text: string | null | undefined): UserAct {
  const labelled = labelUserActByRule(text ?? "");
  if (labelled) return labelled;
  const trimmed = toSimplified(String(text ?? "").trim());
  if (!trimmed) return "other";
  /**
   * A complaint is read before a self-share: "我好烦" is both, and the
   * reply to a complaint is comfort, not a story of their own.
   */
  if (COMPLAIN.test(trimmed)) return "complain";
  if (
    LOGISTICS.test(trimmed)
    && /\d|点|见|到|来|楼|门|站|路|meet|at /i.test(trimmed)
  ) {
    return "logistics";
  }
  if (COMFORT.test(trimmed)) return "comfort";
  if (ADVISE.test(trimmed)) return "advise";
  if (TEASE.test(trimmed) && !REPAIR.test(trimmed)) return "tease";
  if (SHARE_SELF.test(trimmed) && !/[?？]$/.test(trimmed)) return "share";
  return "other";
}

/**
 * Precision cue tables for the act layer's second evidence gate (B4.1).
 *
 * `labelUserActForReply` above is allowed to widen: a reply has to choose
 * an action now, so the read guesses where the conservative rules stay
 * silent. The action itself is only *imposed* on the reply when the other
 * person's line carries real evidence for what it was read as — otherwise
 * the widened cue was incidental, and the reply is asked to answer a turn
 * nobody made.
 *
 * These tables are narrower than the widened cues on purpose:
 * - laughter is not evidence of teasing (it is evidence of laughing);
 * - a place mentioned in passing is not evidence of logistics (a plan
 *   needs a time, or a movement towards the place);
 * - the complaint needs an explicit complaint word, not just a bad day.
 *
 * They are only used to decide whether a sampled action may be imposed.
 * The label itself is still the widened read; nothing here is stored.
 */
// i18n:allow-input — the words the records actually use.
const COMPLAINT_EVIDENCE =
  /(烦得很|烦死|气死|累死|好烦|太烦|真烦|受不了|崩溃|无语|郁闷|难受|不舒服|好累|太累|累坏|被骂|挨骂|吵架|冷战|不理我|不想理|加班|倒霉|醉了|生气)/;
// i18n:allow-input — an explicit tease (laughter alone is not one).
const TEASE_EVIDENCE =
  /(开玩笑|逗你|逗我|损你|损我|嘲笑|嘲讽|嫌弃|笑你|笑我|就你|你可真|你也太|飘了|傻|笨|憨|欠揍|坏蛋|坏人)/;
// i18n:allow-input — a time or an arrangement is evidence by itself.
const LOGISTICS_EVIDENCE_TIME =
  /(几点|点见|点到达|明天|后天|今晚|中午|早上|周末|周[一二三四五六日天]|星期[一二三四五六日天]|见面|见个面|地址|地点|出发|约好|约了|安排)/;
// i18n:allow-input — a place only counts with a movement towards it.
const LOGISTICS_EVIDENCE_PLACE =
  /(门口|楼下|地铁|车站|机场|公司|小区|家|路上|单位|这儿|那儿)/;
// i18n:allow-input — the movement that turns a place into a plan.
const LOGISTICS_EVIDENCE_MOTION = /(到|来|去|回|接|送|出发|赶|走)/;

/**
 * What has to be true in the line before an `advise` action may be attached
 * (B4.1 follow-up, from the independent round-6 review).
 *
 * The review found two advice attachments with no trigger: a joking cat
 * anecdote with a mock "I should change jobs" remark, and a warm arrival
 * update carrying a milk tea. Neither asks for a method. The bucket said
 * "after turns like this, they gave a way" — but the other premise of the
 * bucket is that the turn really is a problem or a request. A stated
 * problem, a request, or a question is evidence; an incidental "should"
 * is not.
 */
// i18n:allow-input — the words the records actually use.
const ADVICE_REQUEST_EVIDENCE =
  /(怎么办|咋办|怎么弄|怎么处理|怎么选|选哪个|该不该|要不要|有什么办法|有办法|建议|求助|帮我|拿不准|拿不定|纠结|发愁|犯愁|愁|好难|太难|难办|不知道怎么办|怎么办才好|咋整|出主意)/;
/** Whether the line states a problem or asks for a way (see above). */
export function hasAdviceRequestEvidence(text: string | null | undefined): boolean {
  // A traditional-Chinese problem is the same problem.
  const trimmed = toSimplified(String(text ?? "").trim());
  if (!trimmed) return false;
  return ADVICE_REQUEST_EVIDENCE.test(trimmed);
}

/**
 * Whether the line actually carries evidence for this kind of turn.
 *
 * `ask` is not answered here: the wider question read (`isQuestionTurn`)
 * lives in `reply-delay`, which already imports this module, so the turn
 * gate supplies that read and the cue table returns false for it. `other`
 * is never evidence of anything.
 */
export function hasUserActCueEvidence(
  text: string | null | undefined,
  act: UserAct,
): boolean {
  // Read traditional Chinese as simplified: the cues are written in
  // simplified characters, and 「對不起」 is the same word as 「对不起」.
  const trimmed = toSimplified(String(text ?? "").trim());
  if (!trimmed) return false;
  const compact = trimmed.replace(/\s+/g, "");
  switch (act) {
    case "ask":
    case "other":
      return false;
    case "acknowledge":
      return compact.length <= 8 && ACKNOWLEDGE.test(compact);
    case "complain":
      return COMPLAINT_EVIDENCE.test(trimmed);
    case "share":
      return SHARE_SELF.test(trimmed) && !/[?？]$/.test(trimmed);
    case "affection":
      return AFFECTION.test(trimmed) && trimmed.length < 40;
    case "tease":
      return TEASE_EVIDENCE.test(trimmed) && !REPAIR.test(trimmed);
    case "logistics":
      return (
        LOGISTICS_EVIDENCE_TIME.test(trimmed) ||
        (LOGISTICS_EVIDENCE_PLACE.test(trimmed) && LOGISTICS_EVIDENCE_MOTION.test(trimmed))
      );
    case "repair":
      return REPAIR.test(trimmed);
    case "comfort":
      return COMFORT.test(trimmed);
    case "advise":
      return ADVISE.test(trimmed);
  }
  return false;
}

const ACT_COPY_KEYS: Record<SpeechAct, `prompt.act.${SpeechAct}`> = {
  answer: "prompt.act.answer",
  acknowledge: "prompt.act.acknowledge",
  comfort: "prompt.act.comfort",
  tease: "prompt.act.tease",
  affection: "prompt.act.affection",
  advise: "prompt.act.advise",
  logistics: "prompt.act.logistics",
  deflect: "prompt.act.deflect",
  repair: "prompt.act.repair",
  share: "prompt.act.share",
  silence: "prompt.act.silence",
};

const USER_ACT_COPY_KEYS: Record<UserAct, `prompt.act.${SpeechAct}` | `prompt.userAct.${"ask" | "complain" | "other"}`> = {
  ask: "prompt.userAct.ask",
  acknowledge: "prompt.act.acknowledge",
  share: "prompt.act.share",
  affection: "prompt.act.affection",
  tease: "prompt.act.tease",
  complain: "prompt.userAct.complain",
  logistics: "prompt.act.logistics",
  repair: "prompt.act.repair",
  comfort: "prompt.act.comfort",
  advise: "prompt.act.advise",
  other: "prompt.userAct.other",
};

const OPENING_COPY_KEYS: Record<ProactiveOpening, `prompt.opening.${ProactiveOpening}`> = {
  share: "prompt.opening.share",
  callback: "prompt.opening.callback",
  checkin: "prompt.opening.checkin",
  logistics: "prompt.opening.logistics",
  affection: "prompt.opening.affection",
  tease: "prompt.opening.tease",
  fragment: "prompt.opening.fragment",
};

/** The instruction that says this turn does one thing. */
export function renderActInstruction(act: SpeechAct, locale: Locale = "zh"): string {
  return [
    copy(locale, "prompt.actHeading"),
    copy(locale, "prompt.actOnly", { act: copy(locale, ACT_COPY_KEYS[act]) }),
    copy(locale, "prompt.actKeepVoice"),
  ].join("\n");
}

export function renderOpeningInstruction(
  opening: ProactiveOpening,
  locale: Locale = "zh",
): string {
  return copy(locale, "prompt.openingOnly", {
    opening: copy(locale, OPENING_COPY_KEYS[opening]),
  });
}

export { ACT_COPY_KEYS, OPENING_COPY_KEYS, USER_ACT_COPY_KEYS };
