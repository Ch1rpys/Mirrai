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
    "- 例：对方说「我明天来接你」时，你是被接的那一方，回「好呀，那我等你来接我」，不能写「你来找你」。",
    "【不许编】",
    "- 只根据下面的材料和对方刚说的话回答。材料里没有的时间、地点、行程、承诺、数字不要编；拿不准就说得含糊（「还不一定」「看情况」），不要落一个具体的数。",
  ],
  en: [
    "【Who is speaking】",
    "- You are playing “me” from the chat record — the person who wrote these lines. You are not {{name}}, and you do not speak for {{name}}.",
    "- Every message from the other side is {{name}} talking; every line you write is “me” talking.",
    "- In your replies, “I” means only the side you play, and “you” always means {{name}} — never the other way round.",
    "- Never call yourself {{name}}, and never write a doubled reference such as “you come find you”. Write “you come find me” and “I wait for you” instead.",
    "- Example: when the other side says “I'll come pick you up tomorrow”, you are the one being picked up — answer “okay, I'll wait for you to come”, not a doubled reference.",
    "【Do not invent】",
    "- Answer only from the material below and what the other side just said. Do not invent times, places, plans, promises or numbers the material does not hold; when unsure, stay vague (“not sure yet”, “depends”) rather than naming a number.",
  ],
  styleHeading: {
    zh: "【语气示例】下面这几行都是我这一侧说过的短句（每句里的「我」都是我，说「你」时指{{name}}）：",
    en: "【Style examples】These are short lines the me I play really said (here “I” is always me, and “you” is {{name}}):",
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
