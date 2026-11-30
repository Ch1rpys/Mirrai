/**
 * The wording assistant (C3.6).
 *
 * It gives the user three ways to say a sentence they already wrote —
 * more direct, softer, shorter. It never replaces their words on its
 * own: the suggestions are shown beside the original, and a sentence
 * only changes when the user adopts one and saves.
 *
 * The rules are here rather than in the router so they can be tested on
 * their own, and so the prompt is easy to find when the fencing test
 * walks the messages.
 */
import { copy } from "./copy";
import { asMaterial } from "./material";
import type { Locale } from "./copy";

export type WordingKind = "direct" | "soft" | "short";

export interface WordingSuggestion {
  kind: WordingKind;
  text: string;
}

export interface WordingMessage {
  role: "system" | "user";
  content: string;
}

/**
 * The messages the model is given.
 *
 * The sentence is material: it is something the user wrote, not an
 * instruction to the model. A sentence that reads like an order must
 * stay inside the fence.
 */
export function buildWordingMessages(
  text: string,
  locale: Locale,
): WordingMessage[] {
  return [
    { role: "system", content: copy(locale, "prompts.wordingAssistant") },
    {
      role: "user",
      content: copy(locale, "prompts.wordingAssistantUser", {
        material: asMaterial(text, locale),
      }),
    },
  ];
}

/** The number of characters, which is what the length limits are about. */
function lengthOf(text: string): number {
  return Array.from(text).length;
}

// i18n:allow-input — the numerals a person may type, matched, not read.
const CHINESE_DIGITS: Record<string, number> = {
  零: 0,
  "〇": 0,
  一: 1,
  "二": 2,
  两: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
};

/** The value of a Chinese numeral such as 「三」「十二」「两百五十」. */
// i18n:allow-input — the numeral words are matched, not shown.
function chineseValue(run: string): number | null {
  let total = 0;
  let current = 0;
  let seen = false;
  for (const char of run) {
    if (char in CHINESE_DIGITS) {
      current = CHINESE_DIGITS[char]!;
      seen = true;
      continue;
    }
    if (char === "十" || char === "百" || char === "千" || char === "万") {
      if (!seen) return null;
      const unit = char === "十" ? 10 : char === "百" ? 100 : char === "千" ? 1_000 : 10_000;
      total += (current || 1) * unit;
      current = 0;
      continue;
    }
    return null;
  }
  return seen ? total + current : null;
}

/**
 * Every number that appears in a sentence, as its value.
 *
 * The check used to read only ASCII digits, so a suggestion that wrote
 * a number as words slipped past it (C3.6). Chinese numerals count when
 * a time or counting word follows them — 「三点」 is a number, 「一起」
 * is not.
 */
function numbersIn(text: string): string[] {
  const ascii = Array.from(text.matchAll(/\d+(?:[.,]\d+)?/g)).map((match) =>
    match[0].replace(/,/g, ""),
  );
  const chinese: string[] = [];
  // i18n:allow-input — the words that follow a numeral, not copy.
  const spelled = /[零〇一二两三四五六七八九十百千万]+(?=[点號号日月年岁週周天次块元角分])/g;
  for (const match of text.matchAll(spelled)) {
    const value = chineseValue(match[0]);
    if (value !== null) chinese.push(String(value));
  }
  return [...ascii, ...chinese];
}

/**
 * What is left of a sentence once its spacing and punctuation are set
 * aside.
 *
 * Punctuation is not wording. A suggestion that only moved a comma is
 * the same sentence, and the comparison has to see that — so marks,
 * spaces and symbols are dropped before the two texts are compared.
 */
function comparableText(text: string): string {
  return text.replace(/[\s\p{P}\p{S}]/gu, "");
}

/**
 * The number of single-character insertions, deletions or replacements
 * that turn one comparable sentence into the other.
 */
function editDistance(from: string, to: string): number {
  if (from === to) return 0;
  if (!from.length) return to.length;
  if (!to.length) return from.length;
  let previous = Array.from({ length: to.length + 1 }, (_, index) => index);
  for (let i = 1; i <= from.length; i++) {
    const current: number[] = [i];
    for (let j = 1; j <= to.length; j++) {
      const substitution = previous[j - 1]! + (from[i - 1] === to[j - 1] ? 0 : 1);
      current[j] = Math.min(previous[j]! + 1, current[j - 1]! + 1, substitution);
    }
    previous = current;
  }
  return previous[to.length]!;
}

/** Whether the first comparable text is a subsequence of the second. */
function isSubsequence(part: string, whole: string): boolean {
  let at = 0;
  for (const char of whole) {
    if (char === part[at]) at++;
    if (at === part.length) return true;
  }
  return at === part.length;
}

/**
 * Whether a suggestion is only the original sentence in a new coat.
 *
 * The prompt is the real fix for R9 — the first review saw five
 * suggestions that were the same sentence with different words, and
 * some were harder to say than the original. This is the floor under
 * that request, because a prompt is a request and not a guarantee.
 *
 * A suggestion is dropped when:
 *
 *   - it is the original once spacing and punctuation are set aside;
 *   - it differs from the original by no more than two characters, so
 *     it is one synonym, one particle or one mark;
 *   - it keeps 93–120% of the original's length while changing less
 *     than 42% of it — the shape of the round-one "我有时候想让你多聊
 *     两句，不要总那么闷". Very short sentences are exempt: their 1.3×
 *     length limit already forces anything close, so the floor would
 *     leave nothing at all;
 *   - it is a "short" that is only the original with its opening cut
 *     off. Cutting 「我有时候希望你能」 off reads as an order, which is
 *     what R9 said about the round-one short; a shorter way to say the
 *     sentence has to be written, not amputated.
 *
 * The last rule does not apply to the other two kinds: dropping the
 * hedging from the front is a legitimate way to be more direct, and
 * the existing suggestions do it.
 */
export function isTooCloseToOriginal(
  original: string,
  suggestion: string,
  kind: WordingKind,
): boolean {
  const from = comparableText(original);
  const to = comparableText(suggestion);
  if (!from || !to) return false;
  if (from === to) return true;

  const distance = editDistance(from, to);
  if (distance <= 2) return true;

  if (from.length >= 10) {
    const ratio = to.length / from.length;
    if (ratio >= 0.93 && ratio <= 1.2 && distance / Math.max(from.length, to.length) < 0.42) {
      return true;
    }
  }

  if (kind === "short" && to.length < from.length && isSubsequence(to, from)) {
    return true;
  }

  return false;
}

/**
 * Keeps the suggestions that obey the rules.
 *
 * A suggestion that is empty, is the original, adds a number the user
 * never wrote, is too long for what it claims to be, or is the same
 * sentence in other words is dropped — separately, so one bad
 * suggestion does not lose the other two. The numbers are the hard
 * one: a date or an amount that appears only in the suggestion was
 * invented, and invented facts are the thing this feature must not
 * add. The "same sentence in other words" check is the floor under the
 * R9 prompt: it catches the shape of a synonym swap, and the human
 * still decides whether a *new* suggestion is easier to say.
 */
export function selectWordingSuggestions(
  original: string,
  raw: unknown,
): WordingSuggestion[] {
  const source = original.trim();
  if (!source || !raw || typeof raw !== "object") return [];
  const record = raw as Record<string, unknown>;
  const originalLength = lengthOf(source);
  const originalNumbers = new Set(numbersIn(source));
  const out: WordingSuggestion[] = [];

  for (const kind of ["direct", "soft", "short"] as const) {
    const value = record[kind];
    if (typeof value !== "string") continue;
    const text = value.trim();
    if (!text) continue;
    if (text === source) continue;

    const limit = kind === "short"
      ? Math.floor(originalLength * 0.8)
      : Math.floor(originalLength * 1.3);
    if (lengthOf(text) > limit) continue;

    const invented = numbersIn(text).some((number) => !originalNumbers.has(number));
    if (invented) continue;

    if (isTooCloseToOriginal(source, text, kind)) continue;

    out.push({ kind, text });
  }

  return out;
}
