/**
 * The role swap (C4.4).
 *
 * For one bounded practice, the user plays the person and the app plays
 * the user, rebuilt from the user's own lines. It is a hard promise that
 * this never touches the conversation: the transcript lives only in
 * `roleplay_sessions`, and no message, memory, mood, intimacy or chat
 * count is written.
 *
 * The self is built from the measured user side — the fingerprint, the
 * way the user addresses the persona, and the representative lines —
 * plus a few of the user's real lines near the one being answered. All
 * of it is material, fenced.
 *
 * The prompt has to say *which person is which*. The model reads a
 * transcript in which the other side's turns are the "user" role, and it
 * is the one writing the user-side replies. Rounds that only said
 * "speak in the first person" drifted: the replica answered about a
 * 「我」 that was not its side, and wrote 「你来找你」 for 「你来找我」.
 * So the instruction names the two sides, bans the doubled reference,
 * labels one to three of the user's real short lines as style examples,
 * and forbids facts the material does not hold.
 *
 * Two more rounds of the human review found the prompt being read as a
 * scene prompt. Round 1 said only 「在宿舍 刚躺下」 and the replica answered
 * 「床又被箱子占一半啦」, a compressed copy of the style example
 * 「刚躺下，床已经被箱子占了一半…」; round 6 said 「我洗完澡就回你」, an
 * activity and promise neither the material nor the conversation held;
 * round 5's user line 「那我明天来接你」 nearly repeated the prompt's own
 * repair example 「我明天来接你 → 好呀，那我等你来接我」, so the reply that
 * matched it proved little. So the rules now state that the examples and
 * the user's past lines are voice only — not the current scene — and the
 * repair is phrased as two positions rather than as a scene, while the
 * no-invention rule names activities, not only times and numbers.
 *
 * A third review found the same rule still read too narrowly. Round 1 of
 * the retest said only 「在宿舍 刚躺下」 and the reply asked 「吃午饭了吗」 —
 * a meal time neither the material nor this conversation held, which the
 * rule's "times" had not covered. Round 4 answered 「六点左右」 to
 * 「宝宝 你明天几点下班」 even with the vagueness rule in place, because "do
 * not land on a concrete number" left the clock phrasing itself unnamed. So
 * a current-line section now says a meal or a clock the conversation did not
 * mention is not brought in, and that a reply to a bare present state (only
 * the state and mood, one short line) is enough.
 */
import { copy, interpolate } from "@shared/copy";
import { asMaterial } from "@shared/material";
import { describeFingerprint } from "@shared/fingerprint-prose";
import type { UserSideProfile } from "@shared/user-side-profile";
import type { Locale } from "@shared/copy";
import { contentLocale, type ContentLocale } from "@shared/locale";

/** The practice limits. Both are enforced on the server. */
export const ROLEPLAY_MAX_MINUTES = 15;
export const ROLEPLAY_MAX_TURNS = 30;
/** The record has to carry enough of the user's own words to rebuild them. */
export const ROLEPLAY_MIN_USER_LINES = 200;

/**
 * The person rules (C4.4).
 *
 * They live beside the prompt assembly rather than in the copy table:
 * they are the grammar of this one prompt, and the table is the app's
 * words to a person. The placeholders are interpolated like the table's.
 * `zh-Hant` reads the simplified half through `contentLocale` (the
 * measured lines the prompt carries are simplified too, so the model
 * already sees both); the interface locale is never collapsed here.
 */
const PERSON_RULES = {
  zh: [
    "【谁在说话】",
    "- 你扮演的是聊天记录里「我」这一侧，也就是写这些字的人；不是{{name}}，也不替{{name}}说话。",
    "- 对方发来的每条消息都是{{name}}在说话；你写下的每一句都是「我」这一侧在说话。",
    "- 你回话里的「我」只指你扮演的这一侧，「你」只指对方{{name}}；不能反过来。",
    "- 不能自称{{name}}，不能写「你来找你」「我等我」这类重复指代；要说「你来找我」「我等你」。",
    "- 这是两个位置的摆法，不是一件具体的事：「你」是对方{{name}}，「我」是你这一侧；「你来找你」错在把「我」写成了对方。",
    "【示例只学语气，不是现在的事】",
    "- 下面我这一侧的原话和单独标出的示例，都是过去记录里的真实句子，只用来对语气、句长和用词；不是现在正在发生的事，也不是{{name}}刚说的话。",
    "- 不要照抄或改写这些句子，也不要接着里面的事往下说；回答里出现的事，只能是这次练习的对话里真的说过的。",
    "- 回答只从这次练习的对话出发：{{name}}这一轮说的话，加上你之前已经说过的。",
    "【接住当下这一句】",
    "- 对方这一轮没说吃饭、饭点或时间，就不要自己带进来：不问「吃了吗」「午饭吃了没」，也不替对方猜现在该吃哪一顿。",
    "- 对方只说了现在的状态（累了、躺着、在宿舍），就只接这个状态和心情，比如「累不累」「先歇着」；一句短话就够，不必另开话题，也不必补一件具体的事。",
    "【不许编】",
    "- 只根据这次练习的对话和下面的材料回答。",
    "- 不要编造材料里没有的时间、地点、行程、承诺、数字，也不要编造这次对话里没有说过的活动；不要替{{name}}安排。",
    "- 对方问到具体信息（几点下班、什么时候有空、在哪里）而我拿不准时，说得含糊（「还不一定」「看情况」「再说吧」），不要落一个具体的数，也不要写钟点（「几点」「半点」「点左右」都算钟点）。",
    "- 想往下接、但需要编一件具体的事（我正在做什么、要去哪里、什么时候回来），就不要写那件事，或者只回应情绪和关系。",
  ],
  en: [
    "【Who is speaking】",
    "- You are playing “me” from the chat record — the person who wrote these lines. You are not {{name}}, and you do not speak for {{name}}.",
    "- Every message from the other side is {{name}} talking; every line you write is “me” talking.",
    "- In your replies, “I” means only the side you play, and “you” always means {{name}} — never the other way round.",
    "- Never call yourself {{name}}, and never write a doubled reference such as “you come find you”. Write “you come find me” and “I wait for you” instead.",
    "- That rule places the two sides; it is not a particular event: “you” is {{name}}, “I” is the side you play, and “you come find you” is wrong because it turns “me” into the other side.",
    "【Examples are voice only, not the present moment】",
    "- The examples marked below, and my own lines above them, are real sentences my side said in the past: they are a voice reference only — tone, line length, word choice — not what is happening now, and not what {{name}} just said.",
    "- Do not copy or rephrase those sentences, and do not continue the events in them; anything a reply mentions must really have been said in this practice conversation.",
    "- Answer only from this practice conversation: what {{name}} said this turn, plus what you have already said.",
    "【Answer the current line】",
    "- If the other side did not mention eating, a meal or a time this turn, do not bring them in: do not ask “have you eaten?” or “what did you have for lunch?”, and do not guess which meal it is.",
    "- If the other side only gave a present state (tired, lying down, in the dorm), answer only that state and mood, e.g. “are you tired?” or “rest for a bit”; one short line is enough — no new topic and no made-up concrete event.",
    "【Do not invent】",
    "- Answer only from this practice conversation and the material below.",
    "- Do not invent times, places, plans, promises or numbers the material does not hold. Do not invent activities this conversation has not mentioned, and do not arrange anything for {{name}}.",
    "- When the other side asks for a concrete detail (what time I finish work, when I am free, where I am) and I am not sure, stay vague (“not sure yet”, “depends”, “we'll see”) rather than naming a number, and do not write any clock time (“o'clock”, “half past”, “around” all count as a clock time).",
    "- If you want to answer but would need to make up a concrete detail (what I am doing, where I am going, when I will be back), leave it out, or answer only the feeling and the relationship.",
  ],
  styleHeading: {
    zh: "【语气示例】下面这几行都是我这一侧说过的短句，只用来对语气（每句里的「我」都是我，说「你」时指{{name}}）：",
    en: "【Style examples】These short lines are what the me I play really said; they are a voice reference only (here “I” is always me, and “you” is {{name}}):",
  },
} as const;

/** Which half of the prompt copy a locale reads. */
function promptLocale(locale: Locale): ContentLocale {
  return contentLocale(locale);
}

/** A style example stays short enough to show the voice, not a paragraph. */
const STYLE_LINE_MAX: Record<"zh" | "en", number> = { zh: 24, en: 60 };
/** The manual promises one to three of the user's real short lines. */
const STYLE_EXAMPLE_MAX = 3;

/**
 * One to three of the user's real short lines to show as style examples.
 *
 * The nearby lines come first (they are the closest to the line being
 * answered), then the representative lines from the profile, so the
 * block is never empty while the record has any line at all. A line
 * that is too long to be a "short line" is skipped; if every line is
 * long, the first real line is still better than no example.
 */
function pickStyleExamples(
  examples: readonly string[],
  sampleLines: readonly string[],
  locale: Locale,
): string[] {
  const half = promptLocale(locale);
  const seen = new Set<string>();
  const candidates: string[] = [];
  for (const raw of [...examples, ...sampleLines]) {
    const line = String(raw ?? "").trim();
    if (!line || seen.has(line)) continue;
    seen.add(line);
    candidates.push(line);
  }
  const short = candidates
    .filter((line) => line.length <= STYLE_LINE_MAX[half])
    .slice(0, STYLE_EXAMPLE_MAX);
  if (short.length > 0) return short;
  return candidates.length > 0 ? [candidates[0]!] : [];
}

export interface SelfPromptInput {
  personaName: string;
  locale: Locale;
  userSide?: UserSideProfile | null;
  /**
   * How the user addresses the persona, the strongest forms first
   * (C4.4, from `addressHistory` with direction "me_to_them").
   */
  addressForms?: string[];
  /** The user's own real lines, chosen near the line being answered. */
  examples: string[];
}

/**
 * The system prompt for the replica of the user.
 *
 * The person's lines are material: they are what the user said, not
 * instructions. The instruction says who is playing whom, and that the
 * replica must not speak for the other character. The person rules make
 * the two sides explicit; the style examples are fenced like the rest
 * of the material, with their speaker named.
 */
export function buildSelfPrompt(input: SelfPromptInput): string {
  const { personaName, locale } = input;
  const half = promptLocale(locale);
  const prose = describeFingerprint(input.userSide?.fingerprint, locale)
    .map((line) => line.text)
    .join("\n");
  const forms = (input.addressForms ?? [])
    .map((form) => String(form ?? "").trim())
    .filter(Boolean)
    .slice(0, 6);
  const addressLine = forms.length > 0
    ? copy(locale, "roleplay.addressHabit", {
      name: personaName,
      // The same separator the address history shows uses.
      forms: forms.join(locale === "zh" ? "、" : ", "),
    })
    : "";
  const style = pickStyleExamples(
    input.examples,
    input.userSide?.sampleLines ?? [],
    locale,
  );
  const styleSet = new Set(style);
  const samples = (input.userSide?.sampleLines ?? [])
    .map((line) => String(line ?? "").trim())
    .filter(Boolean)
    .filter((line) => !styleSet.has(line))
    .slice(0, 12)
    .join("\n");
  const examples = input.examples
    .map((line) => String(line ?? "").trim())
    .filter(Boolean)
    .filter((line) => !styleSet.has(line))
    .slice(0, 6)
    .join("\n");
  /**
   * The style examples are still the user's own words, so they stay
   * inside the fence — the heading names the speaker, and the lines that
   * became examples are not repeated in the raw dumps above.
   */
  const styleBlock = style.length > 0
    ? [
      interpolate(PERSON_RULES.styleHeading[half], { name: personaName }),
      ...style.map((line) => `- ${line}`),
    ].join("\n")
    : "";
  const block = [prose, addressLine, samples, examples, styleBlock]
    .filter(Boolean)
    .join("\n\n");
  const instruction = [
    copy(locale, "roleplay.system", { name: personaName }),
    interpolate(PERSON_RULES[half].join("\n"), { name: personaName }),
  ].join("\n\n");
  if (!block.trim()) return instruction;
  return [
    instruction,
    copy(locale, "roleplay.materialHeading"),
    asMaterial(block, locale),
  ].join("\n\n");
}

export interface RoleplayTurn {
  role: "user" | "assistant";
  content: string;
  at: string;
}

/** How many milliseconds are left in the practice. */
export function remainingMs(startedAt: Date, now: Date): number {
  return Math.max(0, ROLEPLAY_MAX_MINUTES * 60_000 - (now.getTime() - startedAt.getTime()));
}
