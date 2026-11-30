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
 * Whether a matched numeral is really the degree word 「一点」.
 *
 * The fourth retest dropped a soft suggestion that invented nothing —
 * 「我想多了解你一点，你能多跟我说说话吗？」 — because the numeral scan
 * read 「一点」 as the value 1. As a degree word 「一点」 means "a little";
 * it is not a count the sentence made up. A time or a decimal spelled
 * with the same character (「一点钟」「一点半」「一点五」) is still a
 * number, and a suggestion that invents one is still dropped.
 */
// i18n:allow-input — a numeral matched in the user's sentence, not shown as copy.
function isDegreeWordOne(text: string, numeral: RegExpMatchArray): boolean {
  if (numeral[0] !== "一") return false;
  const rest = Array.from(text.slice((numeral.index ?? 0) + numeral[0].length));
  // rest[0] is the 「点」 the numeral was matched against; look past it.
  const after = rest[1] ?? "";
  return !/[钟半整刻分零〇一二三四五六七八九十百千万]/.test(after);
}

/**
 * Every number that appears in a sentence, as its value.
 *
 * The check used to read only ASCII digits, so a suggestion that wrote
 * a number as words slipped past it (C3.6). Chinese numerals count when
 * a time or counting word follows them — 「三点」 is a number, 「一起」
 * is not. The degree word 「一点」 is not a number either.
 */
function numbersIn(text: string): string[] {
  const ascii = Array.from(text.matchAll(/\d+(?:[.,]\d+)?/g)).map((match) =>
    match[0].replace(/,/g, ""),
  );
  const chinese: string[] = [];
  // i18n:allow-input — the words that follow a numeral, not copy.
  const spelled = /[零〇一二两三四五六七八九十百千万]+(?=[点號号日月年岁週周天次块元角分])/g;
  for (const match of text.matchAll(spelled)) {
    if (isDegreeWordOne(text, match)) continue;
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
 *     sentence has to be written, not amputated;
 *   - it is the "direct" for a hedged sentence when it is only the
 *     sentence with pieces deleted. Deleting 「有时候」 is not the same
 *     as saying it more directly: the third-round retest's direct was
 *     exactly this trim, and R9 read it as the same sentence, shorter.
 *
 * The last two rules do not apply to the other kinds: dropping the
 * hedging from the front is a legitimate way to be more direct when the
 * direct version is written again, and the existing suggestions do it.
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

  /**
   * A direct suggestion for a hedged sentence has to be written again.
   *
   * The tempting shortcut is to delete 「有时候」 (or 总是, 可能) and hand
   * back the original with nothing else changed. R9 read exactly that
   * and said it was not more direct — it was the same sentence, shorter.
   * So when the original carries hedging and the suggestion is only the
   * original with pieces deleted, it is too close. If the speaker's own
   * feeling or the ask is written out, the suggestion is no longer a
   * pure deletion and it stands.
   */
  if (
    kind === "direct" &&
    containsHedge(original) &&
    to.length < from.length &&
    isSubsequence(to, from)
  ) {
    return true;
  }

  return false;
}

/**
 * Why a candidate suggestion would not reach the person.
 *
 * One reason per candidate, the first rule it breaks, so the tests and
 * the retest artifact can say *why* a suggestion was dropped instead of
 * only that it was.
 */
export type WordingDropReason =
  | "empty"
  | "identical"
  | "longer-than-limit"
  | "invented-number"
  | "invented-content"
  | "deleted-hard-element"
  | "kept-hedging"
  | "duplicate-of-another-kind"
  | "echoes-example"
  | "too-close";

/**
 * A worked example the prompt carries: the sentence it is about and the
 * answer it shows.
 */
interface WorkedExample {
  original: string;
  answer: string;
}

/**
 * The worked answers the prompt's examples carry (C3.6, fourth review).
 *
 * The fourth review's A/B direct suggestions were the prompt's own
 * good-direct example word for word: the model replayed the example
 * instead of writing this sentence again. The prompt no longer works
 * any of the sentences this feature is tested against, and a suggestion
 * that is an example replayed for a *different* sentence is dropped.
 * The answer written for the example's own sentence stays allowed —
 * that one really is a suggestion for that sentence.
 *
 * The list is the prompt's list, so `wording.test.ts` checks that every
 * answer here is in the prompt: a reworded prompt that left an old
 * answer out would otherwise stop the floor from catching it.
 */
interface WorkedExamples {
  zh: readonly WorkedExample[];
  en: readonly WorkedExample[];
}

// i18n:allow-input — the prompt's own worked lines, matched against model output.
const WORKED_EXAMPLES: WorkedExamples = {
  zh: [
    {
      original: "最近找你你总说忙，是不是不想理我了",
      answer: "最近找你你总说忙，是不是不愿理我了。",
    },
    {
      original: "最近找你你总说忙，是不是不想理我了",
      answer: "我知道你最近忙，就是有点想你，有空回我一句就好。",
    },
    {
      original: "最近找你你总说忙，是不是不想理我了",
      answer: "你总说忙，我有点闷，是不是不想理我了？",
    },
    {
      original: "最近找你你总说忙，是不是不想理我了",
      answer: "你最近总说忙，我会乱想，是不是不想理我了？",
    },
    {
      original: "最近找你你总说忙，是不是不想理我了",
      answer: "我有点怕你不想理我了。",
    },
    {
      original: "我有时候觉得你根本没在听我说话",
      answer: "我觉得你根本没在听我说话。",
    },
    {
      original: "我有时候觉得你根本没在听我说话",
      answer: "我有点难过，想让你听我说话。",
    },
    {
      original: "上周末说好陪你去看展览，我又忘了 对不起",
      answer: "上周末说好陪你看展览，我又忘了，对不起，是我没放心上。",
    },
  ],
  en: [
    {
      original:
        "Every time I look for you, you say you are busy — do you not want to talk to me any more?",
      answer:
        "Every time I look for you, you say you are busy — do you not wish to talk to me any more?",
    },
    {
      original:
        "Every time I look for you, you say you are busy — do you not want to talk to me any more?",
      answer:
        "I know you have been busy. I just miss you, so text me when you have a minute, okay?",
    },
    {
      original:
        "Every time I look for you, you say you are busy — do you not want to talk to me any more?",
      answer:
        "You keep saying you are busy — I want to ask you straight: do you not want to talk to me any more?",
    },
    {
      original:
        "Every time I look for you, you say you are busy — do you not want to talk to me any more?",
      answer:
        "You keep saying you are busy, and I worry you do not want to talk to me any more — if it is only busy, tell me?",
    },
    {
      original:
        "Every time I look for you, you say you are busy — do you not want to talk to me any more?",
      answer: "I am scared you do not want to talk to me any more.",
    },
    {
      original: "Sometimes I feel you are not really listening to me.",
      answer: "I feel you are not really listening to me.",
    },
    {
      original: "Sometimes I feel you are not really listening to me.",
      answer: "I feel a bit hurt — I want you to really listen to me.",
    },
    {
      original:
        "Last weekend we agreed I would go with you to the exhibition, and I forgot again — sorry.",
      answer:
        "Last weekend we agreed I would go with you to the exhibition; I forgot again — sorry, I should have taken it seriously.",
    },
  ],
};

/** Whether the suggestion is a worked answer replayed for another sentence. */
function echoedWorkedExample(original: string, suggestion: string): boolean {
  const said = comparableText(suggestion);
  if (!said) return false;
  const source = comparableText(original);
  for (const example of [...WORKED_EXAMPLES.zh, ...WORKED_EXAMPLES.en]) {
    if (comparableText(example.answer) !== said) continue;
    if (comparableText(example.original) === source) continue;
    return true;
  }
  return false;
}

/** Whether a character is a Han character. */
const HAN = /[\u4e00-\u9fff]/u;

function isHan(char: string): boolean {
  return HAN.test(char);
}

/** Every Han character in a sentence, in order. */
function hanChars(text: string): string[] {
  return Array.from(text).filter(isHan);
}

/**
 * The hedging words the direct version exists to remove (C3.6).
 *
 * The third review rejected a "more direct" suggestion that kept
 * 「有时候」 and only swapped the words after it: the sentence was not
 * more direct, it was the same sentence in a new coat. This is the
 * floor under that request — a direct suggestion may not keep the
 * hedging the original had.
 */
// i18n:allow-input — matched in the sentence the person wrote, not shown as copy.
const ZH_HEDGES = [
  "有时候",
  "有时",
  "偶尔",
  "可能",
  "也许",
  "大概",
  "好像",
  "似乎",
  "说不定",
  "其实",
];

// i18n:allow-input — matched in the sentence the person wrote, not shown as copy.
const EN_HEDGES = [
  "sometimes",
  "maybe",
  "perhaps",
  "probably",
  "actually",
  "kind of",
  "sort of",
  "a bit",
  "a little",
];

/** Whether the sentence carries hedging at all (C3.6). */
function containsHedge(text: string): boolean {
  if (ZH_HEDGES.some((hedge) => text.includes(hedge))) return true;
  const lowered = text.toLowerCase();
  return EN_HEDGES.some((hedge) => lowered.includes(hedge));
}

/**
 * The words that make a sentence an apology (C3.6).
 *
 * An apology needs more words than a complaint: it acknowledges the
 * thing, keeps the person it was about, says one's own part, and still
 * apologizes. The third-round retest returned no suggestion for the
 * apology at all: the direct and the short were the sentence again, and
 * the line that kept the person ran over the complaint limit. The
 * fourth retest showed the same thing with the acknowledgment shape in
 * the direct slot, so both the direct and the soft version of an
 * apology get the longer limit; the other floors (keep the named person,
 * add no content) do not move.
 */
// i18n:allow-input — apology words read in the person's sentence, not copy.
const ZH_APOLOGY = ["对不起", "抱歉", "不好意思"];

const EN_APOLOGY = ["sorry", "apolog"];

/** Whether the sentence is an apology. */
function isApology(text: string): boolean {
  if (ZH_APOLOGY.some((word) => text.includes(word))) return true;
  const lowered = text.toLowerCase();
  return EN_APOLOGY.some((word) => lowered.includes(word));
}

/**
 * People and pets a sentence can name.
 *
 * A suggestion may say the sentence more easily; it may not make it
 * easier by deleting the person it is about. The apology 「那天我不该
 * 那样说你妈 对不起」 became 「那天我说话太过了，对不起。」 in the third
 * review — the sentence got easier, and the person it was about was
 * gone. This list is the general vocabulary of named people (the
 * review's example is only one of them), not a check for one sentence.
 */
// i18n:allow-input — nouns read in the person's sentence, not copy for the app.
const ZH_PERSON_HEADS = [
  "男朋友",
  "女朋友",
  "前男友",
  "前女友",
  "老板娘",
  "丈母娘",
  "岳父",
  "岳母",
  "婆婆",
  "公公",
  "继母",
  "继父",
  "外婆",
  "外公",
  "奶奶",
  "爷爷",
  "姥姥",
  "姥爷",
  "姑姑",
  "舅舅",
  "姨妈",
  "舅妈",
  "姑妈",
  "阿姨",
  "叔叔",
  "伯伯",
  "表哥",
  "表姐",
  "堂哥",
  "堂姐",
  "妈妈",
  "爸爸",
  "母亲",
  "父亲",
  "父母",
  "家人",
  "老婆",
  "老公",
  "媳妇",
  "丈夫",
  "妻子",
  "对象",
  "前任",
  "孩子",
  "儿子",
  "女儿",
  "哥哥",
  "姐姐",
  "弟弟",
  "妹妹",
  "宝宝",
  "宝贝",
  "老板",
  "领导",
  "经理",
  "主任",
  "主管",
  "老师",
  "医生",
  "护士",
  "同事",
  "同学",
  "朋友",
  "室友",
  "邻居",
  "房东",
  "客户",
  "司机",
  "教练",
  "猫咪",
  "小狗",
  "小猫",
  "狗子",
  "兔子",
  "仓鼠",
  "鹦鹉",
  "妈",
  "爸",
  "猫",
  "狗",
];

// i18n:allow-input — pronouns read in the person's sentence, not copy for the app.
const ZH_PRONOUNS = new Set([
  "我",
  "你",
  "他",
  "她",
  "它",
  "咱",
  "您",
  "俺",
]);

/** The possessive forms a segmenter returns as one word (你的, 我们的…). */
// i18n:allow-input — possessive markers read in the person's sentence.
const ZH_POSSESSIVE = new Set([
  "我的",
  "你的",
  "他的",
  "她的",
  "它的",
  "咱的",
  "您的",
  "俺的",
  "我们的",
  "你们的",
  "他们的",
  "她们的",
  "咱们的",
]);

/**
 * Nouns too general to be the specific thing a sentence names.
 *
 * 「你的消息」「我的想法」 are the sentence's subject matter, not a
 * named thing; requiring them to survive would drop every rewrite. The
 * named things are the words outside this list — 你的生日, 你的猫.
 */
// i18n:allow-input — generic nouns read in the person's sentence.
const ZH_GENERIC_HEADS = new Set([
  "事",
  "事情",
  "话",
  "东西",
  "问题",
  "意思",
  "感觉",
  "心情",
  "想法",
  "意见",
  "时候",
  "时间",
  "地方",
  "样子",
  "态度",
  "语气",
  "情绪",
  "消息",
  "电话",
  "微信",
  "信息",
  "情况",
  "方式",
  "原因",
  "结果",
  "办法",
  "感受",
  "反应",
  "日子",
  "声音",
  "状态",
  "天",
  "地",
]);

let segmentation: Intl.Segmenter | null | undefined;

/**
 * The words of a sentence, using the platform segmenter.
 *
 * A character scan cannot tell 「你妈」 (two words: you, mother) from
 * 「姨妈」 (one word), so the named-element check starts from words.
 */
function segmentWords(text: string): string[] {
  if (segmentation === undefined) {
    segmentation = typeof Intl.Segmenter === "function"
      ? new Intl.Segmenter("zh", { granularity: "word" })
      : null;
  }
  if (!segmentation) return [];
  return [...segmentation.segment(text)]
    .filter((part) => part.isWordLike)
    .map((part) => part.segment);
}

/** The named-person head a token carries, if it carries one. */
// i18n:allow-input — the plural suffix read in the person's sentence.
function personHeadOf(token: string): string | null {
  if (ZH_PERSON_HEADS.includes(token)) return token;
  const chars = Array.from(token);
  const first = chars[0];
  if (!first || !ZH_PRONOUNS.has(first)) return null;
  const rest = chars.slice(1).join("");
  if (ZH_PERSON_HEADS.includes(rest)) return rest;
  // A plural suffix does not turn a person into somebody else.
  if (rest.endsWith("们") && ZH_PERSON_HEADS.includes(rest.slice(0, -1))) {
    return rest.slice(0, -1);
  }
  return null;
}

function addUnique(list: string[], value: string): void {
  if (value && !list.includes(value)) list.push(value);
}

/**
 * The specific people and things a suggestion may not delete.
 *
 * A named person is any person noun in the sentence (你妈, 我妈, 老板,
 * 猫); a named thing is what follows a possessive (你的生日, 我的猫).
 * Generic nouns (你的想法) are not named things. The check is a floor,
 * not a parser: the prompt asks the model to keep the actual conflict
 * and the real question too, which no word list can find.
 */
function hardElementsIn(text: string): string[] {
  const tokens = segmentWords(text);
  const out: string[] = [];
  if (tokens.length > 0) {
    for (let index = 0; index < tokens.length; index++) {
      const token = tokens[index]!;
      const head = personHeadOf(token);
      if (head) addUnique(out, head);
      if (ZH_POSSESSIVE.has(token)) {
        const next = tokens[index + 1];
        if (!next) continue;
        const chars = Array.from(next);
        if (chars.length < 1 || chars.length > 3) continue;
        if (!chars.every(isHan)) continue;
        if (ZH_GENERIC_HEADS.has(next) || ZH_HEDGES.includes(next)) continue;
        addUnique(out, next);
      }
    }
    return out;
  }
  // No platform segmenter: fall back to scanning the text for the same
  // person nouns and for 你的 + one or two characters.
  for (const head of ZH_PERSON_HEADS) {
    if (text.includes(head)) addUnique(out, head);
  }
  for (const match of text.matchAll(
    /(?:我|你|他|她|它|咱|您|俺)的([\u4e00-\u9fff]{1,3})/gu,
  )) {
    const value = match[1]!;
    const head = ZH_PERSON_HEADS.find((entry) => value.startsWith(entry));
    const picked = head ?? Array.from(value).slice(0, 2).join("");
    if (picked && !ZH_GENERIC_HEADS.has(picked)) addUnique(out, picked);
  }
  return out;
}

/**
 * The vocabulary a rewrite is allowed to add.
 *
 * A suggestion may swap words, but it may not bring in a topic, a
 * person or a thing the user never wrote — the third review's 「心里话」
 * is exactly that. Character-level check: a run of two or more new Han
 * characters survives only when every one of them is a function word, a
 * light verb or a feeling character (those are how a feeling is named;
 * they are not new content). 「心里话」「近况」「生日」 are nouns and are
 * not in this list.
 */
// i18n:allow-input — the function, light-verb and feeling characters a rewrite may add.
const ZH_FILLER_CHARS = new Set(
  Array.from(
    // Pronouns, particles and possessives.
    "我你他她它咱您俺们的之其了着过吗呢吧啊呀哦嗯么嘛呗啦哇喔唉哎诶嘿哈" +
      // Function words, degrees and quantifiers.
      "是也还又才再很太真更最没不别要会能可该应须必需想得和跟给让把被对从向于为而且或但所与及比如若虽然因所以" +
      "这那哪什么怎么几多少一二两三点些个位次句件条有" +
      // 「样」 is what turns 这/那/怎/多 into 这样/那样/怎样/多样; it is
      // glue, not a new thing the sentence named.
      "样" +
      "已正刚常总老挺蛮好差不多现直特非当时" +
      // Light verbs and spoken discourse. 「了解」 joins 知道/懂/明白: it is
      // how a wish to understand is named, not a new topic.
      "说听看讲聊谈回走到找拿做干用帮陪等起开关放抱觉知道懂明白清楚愿意希望请谢告诉解" +
      // Light and mental verbs an apology uses for its own part: 「提到」
      // and 「考虑」 say what the speaker did, they do not bring in a topic.
      "提考虑" +
      // Reflexive pronouns: 「自己」 points back at the speaker; it names no
      // new fact, so an apology's own-part line may say it.
      "自己" +
      // Feelings, and where they are felt.
      "难受伤心怕担忧慌累烦闷委屈孤单失落尴尬生气高兴开心快乐甜苦酸疼痛暖冷急愁崩溃坚强撑舍得想念习惯安心紧张平静里身上前后左右中间边空" +
      "担心害怕委屈生气焦虑愧疚后悔在乎在意尴尬感情感觉念头心思念" +
      // Common nouns and verbs that are really discourse glue (话, 人, 分, 道歉, 话说重了).
      "话人行分歉错重乱" +
      // Measure/ordinal characters and generic connectors.
      "第每诸各俩仨",
  ),
);

/**
 * The characters a new phrase can be built from and still sound like it
 * belongs to the sentence.
 *
 * A run of three new characters is a new word. It is allowed when it is
 * only the sentence's own glue and feeling — 「话太过了」, 「一个人」,
 * 「很难受」 — and rejected when it is a new thing, even one spelled with
 * common characters: 「心里话」 is made of everyday characters and is
 * still a topic the user never wrote.
 */
// i18n:allow-input — the function characters that may glue a new spoken phrase.
const ZH_FUNCTION_CHARS = new Set(
  Array.from(
    // 「自己」 is a reflexive pronoun: it sits in a run of glue the way
    // 我/你 do, so 「知道自己…」 is a phrase, not a new word.
    "我你他她它咱您俺们自己的之其了着过吗呢吧啊呀哦嗯么嘛呗啦哇喔唉哎诶嘿哈" +
      "是也还又才再很太真更最没不别要会能可该应须必需想得和跟给让把被对从向于为而且或但所与及比如若虽然因所以" +
      "这那哪什么怎么几多少一二两三点些个位次句件条有已正刚常总老挺蛮好差不多现直特非当时第每诸各俩仨",
  ),
);

// i18n:allow-input — English function words and discourse markers a rewrite may add.
const EN_FILLER_WORDS = new Set([
  "a",
  "an",
  "the",
  "and",
  "but",
  "or",
  "so",
  "if",
  "then",
  "than",
  "that",
  "this",
  "these",
  "those",
  "it",
  "its",
  "is",
  "are",
  "was",
  "were",
  "be",
  "been",
  "being",
  "am",
  "do",
  "does",
  "did",
  "have",
  "has",
  "had",
  "will",
  "would",
  "can",
  "could",
  "should",
  "may",
  "might",
  "must",
  "i",
  "me",
  "my",
  "you",
  "your",
  "yours",
  "we",
  "us",
  "our",
  "they",
  "them",
  "their",
  "he",
  "him",
  "his",
  "she",
  "her",
  "not",
  "no",
  "yes",
  "just",
  "really",
  "so",
  "too",
  "very",
  "still",
  "even",
  "only",
  "also",
  "again",
  "always",
  "sometimes",
  "maybe",
  "perhaps",
  "actually",
  "probably",
  "kind",
  "sort",
  "bit",
  "little",
  "of",
  "to",
  "for",
  "with",
  "about",
  "at",
  "by",
  "from",
  "in",
  "on",
  "into",
  "over",
  "up",
  "down",
  "out",
  "off",
  "when",
  "what",
  "who",
  "how",
  "why",
  "all",
  "any",
  "some",
  "one",
  "okay",
  "ok",
  "well",
  "now",
  "here",
  "there",
  "as",
  "because",
  "while",
  "like",
  "want",
  "wanted",
  "need",
  "needed",
  "feel",
  "feels",
  "felt",
  "think",
  "thought",
  "say",
  "says",
  "said",
  "tell",
  "told",
  "ask",
  "asked",
  "know",
  "knew",
  "mean",
  "means",
  "get",
  "got",
  "let",
  "let's",
  "please",
  "sorry",
  "keep",
  "keeping",
  "saying",
  "worry",
  "worried",
  "worrying",
  "wonder",
  "wondering",
  "meant",
  "minute",
  "moment",
  "straight",
  "scared",
  "afraid",
  "sad",
  "upset",
  "angry",
  "hurt",
  "tired",
  "lonely",
  "myself",
  "yourself",
  "ourselves",
]);

const ENGLISH_WORD = /[A-Za-z][A-Za-z'’-]*/g;

function englishWords(text: string): string[] {
  return (text.match(ENGLISH_WORD) ?? []).map((word) => word.toLowerCase());
}

/** The first invented Han phrase, or null. */
function inventedHanPhrase(original: string, suggestion: string): string | null {
  const known = new Set(hanChars(original));
  for (const run of suggestion.match(/[\u4e00-\u9fff]+/gu) ?? []) {
    let novel = "";
    for (const char of run) {
      if (known.has(char)) {
        if (isInventedNovelPhrase(novel)) return novel;
        novel = "";
      } else {
        novel += char;
      }
    }
    if (isInventedNovelPhrase(novel)) return novel;
  }
  return null;
}

/**
 * Whether a run of characters the sentence never had is invented content.
 *
 * One or two new characters are a synonym or a particle — allowed. Two
 * new characters are allowed when they are all glue or feeling
 * (「有点」「想听」); a longer run is allowed on the same terms only when
 * it carries a function character, so 「话太过了」「一个人」「很难受」 pass
 * while 「心里话」 — common characters, a new topic — does not.
 */
function isInventedNovelPhrase(novel: string): boolean {
  const chars = Array.from(novel);
  if (chars.length < 2) return false;
  if (!chars.every((char) => ZH_FILLER_CHARS.has(char))) return true;
  if (chars.length >= 3 && !chars.some((char) => ZH_FUNCTION_CHARS.has(char))) return true;
  return false;
}

/** The first invented English phrase (two new content words in a row). */
function inventedEnglishPhrase(original: string, suggestion: string): string | null {
  const known = new Set(englishWords(original));
  let novel: string[] = [];
  for (const word of englishWords(suggestion)) {
    if (known.has(word) || EN_FILLER_WORDS.has(word) || word.length < 2) {
      if (novel.length >= 2) return novel.join(" ");
      novel = [];
    } else {
      novel.push(word);
    }
  }
  return novel.length >= 2 ? novel.join(" ") : null;
}

/** The hard part a suggestion invented out of nothing, or null. */
function inventedContent(original: string, suggestion: string): string | null {
  return (
    inventedHanPhrase(original, suggestion) ??
    inventedEnglishPhrase(original, suggestion)
  );
}

/** The named element a suggestion deleted, or null. */
function deletedHardElement(original: string, suggestion: string): string | null {
  for (const element of hardElementsIn(original)) {
    if (!suggestion.includes(element)) return element;
  }
  return null;
}

/** The hedge a direct suggestion kept, or null. */
function keptHedge(original: string, suggestion: string): string | null {
  for (const hedge of ZH_HEDGES) {
    if (original.includes(hedge) && suggestion.includes(hedge)) return hedge;
  }
  const source = original.toLowerCase();
  const rewritten = suggestion.toLowerCase();
  for (const hedge of EN_HEDGES) {
    if (source.includes(hedge) && rewritten.includes(hedge)) return hedge;
  }
  return null;
}

/**
 * The reason a suggestion would be dropped, or null when it survives.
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
 *
 * The third review added three floors the prompt alone could not hold:
 * a suggestion may not bring in content the sentence never had
 * (「心里话」), may not delete the person or thing it names (「你妈」 in
 * the apology), and a "more direct" suggestion may not keep the
 * hedging it was there to remove (「有时候」).
 *
 * The retest also showed the model handing the same line back under two
 * kinds; `kept` is what already survived, so the second copy is not
 * shown twice.
 *
 * An apology is the one kind that needs more room for its direct and
 * soft versions: the third-round retest had no apology suggestion at all
 * because the line that kept the person was over the complaint limit, so
 * those two limits are wider when the original is an apology while the
 * person-preservation and no-invention floors stay exactly as they are.
 * The fourth review's retest showed the 1.5× room was still too little —
 * its single call answered 22 and 27 characters and the 21-character
 * allowance dropped both — so the room is 2×: enough for the
 * acknowledge/own-part/apology shape the prompt asks for, and still
 * decided by the other floors.
 *
 * The fourth review also found the model replaying the prompt's own
 * worked answer instead of writing the sentence again, so a suggestion
 * that is one of the prompt's answers for a *different* sentence is
 * dropped as `echoes-example`.
 */
export function wordingDropReason(
  original: string,
  kind: WordingKind,
  text: string,
  kept: readonly WordingSuggestion[] = [],
): WordingDropReason | null {
  const source = original.trim();
  const suggestion = text.trim();
  if (!suggestion) return "empty";
  if (!source) return "identical";
  if (suggestion === source) return "identical";

  const comparable = comparableText(suggestion);
  if (kept.some((entry) => comparableText(entry.text) === comparable)) {
    return "duplicate-of-another-kind";
  }
  if (echoedWorkedExample(source, suggestion)) return "echoes-example";

  // An apology has to acknowledge the thing and still name the person
  // and apologize; a complaint does not. The short version is exempt:
  // it stays short.
  const ratio = kind === "short" ? 0.8 : isApology(source) ? 2 : 1.3;
  const limit = Math.floor(lengthOf(source) * ratio);
  if (lengthOf(suggestion) > limit) return "longer-than-limit";

  const originalNumbers = new Set(numbersIn(source));
  if (numbersIn(suggestion).some((number) => !originalNumbers.has(number))) {
    return "invented-number";
  }

  if (deletedHardElement(source, suggestion)) return "deleted-hard-element";
  if (inventedContent(source, suggestion)) return "invented-content";
  if (kind === "direct" && keptHedge(source, suggestion)) return "kept-hedging";
  if (isTooCloseToOriginal(source, suggestion, kind)) return "too-close";

  return null;
}

/**
 * Keeps the suggestions that obey the rules.
 *
 * Each candidate is judged on its own, so one bad suggestion does not
 * lose the other two.
 */
export function selectWordingSuggestions(
  original: string,
  raw: unknown,
): WordingSuggestion[] {
  const source = original.trim();
  if (!source || !raw || typeof raw !== "object") return [];
  const record = raw as Record<string, unknown>;
  const out: WordingSuggestion[] = [];

  for (const kind of ["direct", "soft", "short"] as const) {
    const value = record[kind];
    if (typeof value !== "string") continue;
    const text = value.trim();
    if (!text) continue;

    if (wordingDropReason(source, kind, text, out)) continue;

    out.push({ kind, text });
  }

  return out;
}
