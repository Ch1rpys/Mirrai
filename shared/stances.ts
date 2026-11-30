/**
 * What they like, dislike, fear, care about, or hold as an opinion.
 *
 * Distillation writes one card per claim. This module folds those
 * cards by topic and polarity, and keeps the row out of the prompt
 * until the user says it is real — and even then, only on the turn
 * that mentions the topic.
 */
import { copy, type Locale } from "./copy";
import { recordText, type RecordContentRow } from "./records";
import { containsTerm } from "./term-match";

export const STANCE_MIN_EVIDENCE = 2;
export const STANCE_PROMPT_CAP = 4;
export const STANCE_TOPIC_MAX = 80;
export const STANCE_STATEMENT_MAX = 240;
export const STANCE_POLARITIES = ["like", "dislike", "fear", "care", "opinion"] as const;
export const STANCE_SIDES = ["them", "me"] as const;

export type StancePolarity = (typeof STANCE_POLARITIES)[number];

/**
 * Whose stance a card is.
 *
 * "them" is the persona's own preference ("阿哲想吃火锅"). "me" is the
 * user's situation read back as one ("阿哲关心唐悦胃不好", "得知我胃
 * 不舒服后…") — what they do *about* the user, not what they like.
 */
export type StanceSide = (typeof STANCE_SIDES)[number];

export interface StanceEvidence {
  at?: string;
  snippet: string;
}

export interface Stance {
  id: string;
  topic: string;
  polarity: StancePolarity;
  statement: string;
  evidence: StanceEvidence[];
  source: "auto" | "manual";
  verified: boolean;
  /** Whose stance it is; see `stanceSide`. */
  side?: StanceSide;
}

export interface StanceCard {
  claim?: string | null;
  payload?: unknown;
}

/** A record line, so the cited quote can be resolved to the words said. */
export type StanceRecordLine = RecordContentRow & {
  id?: number;
  timestamp?: Date | string | null;
  /** A stance has to be evidenced by this person's own line. */
  role?: string | null;
  /** The name the line was imported under — the pair's own names. */
  speaker?: string | null;
};

/** The two sides' names, as the records were imported. */
export interface StanceNames {
  personaNames: string[];
  userNames: string[];
}

/**
 * How the subject of a statement is read.
 *
 * The card writes about the persona in the third person ("阿哲想…") and
 * about the user in either the third ("唐悦的胃") or the first ("我胃
 * 不舒服"). A preference verb with the persona as its subject is their
 * own stance. A care/advice verb aimed at the user is not: it is
 * something they do for the user.
 */
/**
 * Care verbs that take the other person as their object.
 *
 * "阿哲提醒唐悦少吃辣" is something they do *for* the user, so the
 * stance is the user's situation. The verb alone is not enough: "阿哲
 * 希望开个修理厂" has the persona as the subject of its own hope.
 */
// i18n:allow-input — verbs the extractor's statements use, not copy.
const DIRECTED_CARE_VERBS = [
  "关心", "安慰", "提醒", "劝", "建议", "支持", "照顾", "哄", "陪", "接", "送", "留",
  "让", "叫", "等", "心疼", "希望", "要求", "不许", "别让", "鼓励", "夸", "记得",
  "帮", "问", "告诉", "答应", "迁就",
] as const;
/** Verbs about caring in general; only user-side when the user is named. */
// i18n:allow-input — verbs the extractor's statements use, not copy.
const SELF_CARE_VERBS = ["担心", "在乎", "操心"] as const;
// i18n:allow-input — preference verbs in the extractor's statements.
const PREFERENCE_VERBS = [
  "想", "喜欢", "爱", "讨厌", "不喜欢", "怕", "觉得", "认为", "打算", "计划", "决定",
  "同意", "愿意", "吃", "喝", "玩", "抽", "戒", "存", "开", "要", "迷", "沉迷",
  "希望", "无所谓", "受不了",
] as const;
// i18n:allow-input — the word the extractor uses for the user, matched not copy.
const COUNTERPART_WORDS = ["对方"] as const;
const CARE_VERBS_EN =
  /\b(cares? about|comforts?|reminds?|advises?|supports?|takes? care|looks? after|waits? for|picks? .* up|reassures?|asks? .* to|tells? .* to|wants? .* to|hopes? .* to)\b/i;
const PREFERENCE_VERBS_EN =
  /\b(wants?|likes?|loves?|hates?|dislikes?|fears?|is afraid|thinks?|believes?|plans?|decides?|agrees?|prefers?|enjoys?|eats?|drinks?|plays?|smokes?|quits?|saves?|opens?|misses?)\b/i;

function firstIndexOf(text: string, needles: readonly string[]): number {
  let best = -1;
  for (const needle of needles) {
    const index = text.indexOf(needle);
    if (index >= 0 && (best < 0 || index < best)) best = index;
  }
  return best;
}

function firstClauseOf(statement: string): string {
  return statement.split(/[，。；,;！!？?]/)[0]?.trim() ?? "";
}

/**
 * Read a stance card's subject off its statement, the cited line, and
 * the pair's imported names.
 *
 * The card's own subject is not trusted: the extractor was given the
 * whole stretch and wrote "阿哲关心唐悦胃不好" as a stance on food,
 * which is the persona's care *for* the user, not a like or dislike of
 * theirs. Ten of one persona's fifteen stances were that shape.
 */
export function stanceSide(
  statement: string,
  topic: string,
  options?: {
    names?: Partial<StanceNames>;
    /** The words of the line the card cites, when it resolves. */
    citedText?: string;
  },
): StanceSide {
  const personaNames = (options?.names?.personaNames ?? []).map((name) => name.trim()).filter(Boolean);
  const userNames = (options?.names?.userNames ?? []).map((name) => name.trim()).filter(Boolean);
  const text = statement.trim();

  /**
   * A topic that is the user's own life ("唐悦的胃", "唐悦加班") is the
   * user's, whatever the statement around it says.
   */
  if (
    userNames.some((name) => topic.includes(name)) ||
    COUNTERPART_WORDS.some((word) => topic.includes(word))
  ) {
    return "me";
  }

  const clause = firstClauseOf(text);
  const persona = personaNames.find((name) => clause.includes(name));
  if (persona) {
    const rest = clause.slice(clause.indexOf(persona) + persona.length);
    /**
     * In a two-person chat the extractor writes about the user as "她/他"
     * in a third-person statement ("阿哲提醒她少吃辣").
     */
    const mentionsUser =
      userNames.some((name) => rest.includes(name)) || /你(?!们)|[她他]|对方/.test(rest);
    const directedCare = firstIndexOf(rest, DIRECTED_CARE_VERBS);
    const selfCare = firstIndexOf(rest, SELF_CARE_VERBS);
    /**
     * "阿哲关心唐悦…", "阿哲提醒她…", "阿哲希望唐悦…": the verb
     * points at the user, so the stance is about the user even though
     * the persona is its grammatical subject.
     */
    if (directedCare >= 0 && mentionsUser) return "me";
    if (selfCare >= 0 && mentionsUser) return "me";
    return "them";
  }

  /**
   * A statement that starts from the user's side ("我不吃香菜", "得
   * 知我胃不舒服后 …", "唐悦对张姐…") is the user's, not theirs. A
   * statement about "对方" with no persona subject is the same: the
   * extractor writes the user as 对方 when it does not use the name
   * ("提醒对方冷的时候多穿一件").
   */
  if (/我(?!们)/.test(clause)) return "me";
  if (userNames.some((name) => clause.includes(name))) return "me";
  if (COUNTERPART_WORDS.some((word) => text.includes(word))) return "me";

  /**
   * The cited line is the last clue. A line addressed to the user
   * ("少吃点辣嘛", "穿厚点嘛") is about the user; the persona's own
   * "莫放香菜哈" is a preference and falls through to "them".
   */
  const cited = toText(options?.citedText);
  if (cited) {
    if (CARE_VERBS_EN.test(cited) || PREFERENCE_VERBS_EN.test(cited)) return "them";
    if (/^(别|莫|少|多|早点|先|注意|记得|不许|不要|不用|赶紧)/.test(cited) && /[你您]/.test(cited)) {
      return "me";
    }
    if (/你(?!们)/.test(cited) && !/我/.test(cited)) return "me";
  }
  return "them";
}


function stampOf(value: Date | string | null | undefined): string | undefined {
  if (!value) return undefined;
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? undefined : value.toISOString();
  }
  const date = new Date(value);
  if (!Number.isNaN(date.getTime())) return date.toISOString();
  const text = String(value).trim();
  return text || undefined;
}

function quoteOf(card: StanceCard): number | null {
  if (!card.payload || typeof card.payload !== "object") return null;
  const value = (card.payload as Record<string, unknown>).quote;
  const quote = typeof value === "number" ? value : Number(value);
  return Number.isInteger(quote) && quote > 0 ? quote : null;
}

function toText(value: unknown): string {
  if (typeof value === "string") return value.trim();
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return "";
}

function toPolarity(value: unknown): StancePolarity | null {
  return STANCE_POLARITIES.includes(value as StancePolarity)
    ? (value as StancePolarity)
    : null;
}

function toEvidence(value: unknown): StanceEvidence[] {
  if (!Array.isArray(value)) return [];
  const out: StanceEvidence[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object") continue;
    const record = item as Record<string, unknown>;
    const snippet = toText(record.snippet);
    if (!snippet) continue;
    const at = toText(record.at);
    out.push(at ? { at, snippet } : { snippet });
  }
  return out;
}

function idFor(topic: string, polarity: StancePolarity): string {
  const key = `${topic}:${polarity}`;
  let hash = 0;
  for (let i = 0; i < key.length; i++) {
    hash = (hash * 31 + key.charCodeAt(i)) | 0;
  }
  return `auto-stance-${Math.abs(hash).toString(36)}`;
}

export function stanceRejectedKey(topic: string, polarity: StancePolarity): string {
  return `stance:${topic}:${polarity}`;
}

function payloadField(payload: unknown, key: string): string {
  if (!payload || typeof payload !== "object") return "";
  return toText((payload as Record<string, unknown>)[key]);
}

function modeOf(values: string[]): string {
  const counts = new Map<string, number>();
  for (const value of values) {
    if (!value) continue;
    counts.set(value, (counts.get(value) ?? 0) + 1);
  }
  let best = "";
  let n = -1;
  for (const [value, count] of counts) {
    if (count > n || (count === n && value < best)) {
      best = value;
      n = count;
    }
  }
  return best;
}

export function normalizeStances(value: unknown): Stance[] {
  if (!Array.isArray(value)) return [];
  const out: Stance[] = [];
  const seen = new Set<string>();
  value.forEach((item, index) => {
    if (!item || typeof item !== "object") return;
    const record = item as Record<string, unknown>;
    const topic = toText(record.topic).slice(0, STANCE_TOPIC_MAX);
    const polarity = toPolarity(record.polarity);
    const statement = toText(record.statement).slice(0, STANCE_STATEMENT_MAX);
    if (!topic || !polarity || !statement) return;
    const key = `${topic}:${polarity}`;
    if (seen.has(key)) return;
    seen.add(key);
    const source = record.source === "manual" ? "manual" : "auto";
    out.push({
      id: toText(record.id) || `stance-${index + 1}`,
      topic,
      polarity,
      statement,
      evidence: toEvidence(record.evidence),
      source,
      verified: record.verified === true,
      side: record.side === "me" ? "me" : "them",
    });
  });
  return out;
}

/**
 * Fold stance-cards into one row per topic and polarity.
 *
 * A single mention is noise. Two quoted lines is a stance they
 * actually hold. Like and dislike of the same topic both stay, so
 * the user can pick.
 */
export function aggregateStances(
  cards: StanceCard[],
  rows: StanceRecordLine[] = [],
  options?: {
    /**
     * The pair's names, when the rows do not carry speaker labels.
     *
     * The caller normally has them (the records are imported under the
     * two display names); tests and old data may not.
     */
    names?: Partial<StanceNames>;
  },
): Stance[] {
  const personaNames = [...new Set((options?.names?.personaNames ?? []).map((name) => name.trim()).filter(Boolean))];
  const userNames = [...new Set((options?.names?.userNames ?? []).map((name) => name.trim()).filter(Boolean))];
  for (const row of rows) {
    const speaker = toText(row.speaker);
    if (!speaker) continue;
    if (row.role === "user") userNames.push(speaker);
    else if (row.role === "assistant" || row.role === "persona") personaNames.push(speaker);
  }
  const names: StanceNames = {
    personaNames: [...new Set(personaNames)],
    userNames: [...new Set(userNames)],
  };
  const groups = new Map<string, StanceCard[]>();
  for (const card of cards) {
    const topic = payloadField(card.payload, "topic").slice(0, STANCE_TOPIC_MAX);
    const polarity = toPolarity(payloadField(card.payload, "polarity"));
    if (!topic || !polarity) continue;
    const statement = toText(card.claim);
    /**
     * A card about the user is not a stance the persona holds.
     *
     * The extractor read the whole stretch and wrote "阿哲关心唐悦胃
     * 不好" as the persona's stance on food, or "得知我胃不舒服后，
     * 阿哲建议吃清淡些" as theirs — the persona's care *for* the user,
     * read back as their own preference. Only the persona's own
     * preference is kept; see `stanceSide`.
     */
    const quote = quoteOf(card);
    const cited = quote != null && rows.length > 0
      ? rows.find((row) => row.id === quote)
      : undefined;
    if (
      stanceSide(statement || topic, topic, {
        names,
        citedText: cited ? recordText(cited) : undefined,
      }) === "me"
    ) {
      continue;
    }
    const key = `${topic}:${polarity}`;
    const list = groups.get(key) ?? [];
    list.push(card);
    groups.set(key, list);
  }
  const rowsById = new Map<number, StanceRecordLine>();
  for (const row of rows) {
    if (typeof row.id === "number") rowsById.set(row.id, row);
  }
  const stances: Stance[] = [];
  for (const [key, group] of groups) {
    const evidence: StanceEvidence[] = [];
    const seenQuotes = new Set<number>();
    for (const card of group) {
      const quote = quoteOf(card);
      let snippet = "";
      let at: string | undefined;
      if (quote != null && rows.length > 0) {
        /**
         * The card cites a line by id. The words in the prompt have to be
         * that line, not the model's paraphrase of it, or the person
         * confirming the candidate cannot see what they are confirming.
         */
        const cited = rowsById.get(quote);
        if (!cited) continue;
        /**
         * A stance is something this person holds, so the line it is
         * evidenced by has to be their own line.
         *
         * The extractor read the records as one text and attributed the
         * other person's situation to them: on the acceptance corpus 10
         * of one persona's 15 stances were the user's preference or the
         * persona's care *for* the user ("得知我胃不舒服后，阿哲建议吃
         * 清淡些" as a stance on food). A card citing a user line is
         * dropped here, before it can become a stance.
         */
        if (cited.role === "user") continue;
        snippet = recordText(cited).trim();
        at = stampOf(cited.timestamp);
        if (seenQuotes.has(quote)) continue;
        seenQuotes.add(quote);
      } else {
        // Cards written before the quote was carried through.
        snippet = toText(card.claim) || payloadField(card.payload, "topic");
      }
      if (snippet) evidence.push(at ? { snippet, at } : { snippet });
    }
    if (evidence.length < STANCE_MIN_EVIDENCE) continue;
    const colon = key.lastIndexOf(":");
    const topic = key.slice(0, colon);
    const polarity = key.slice(colon + 1) as StancePolarity;
    const statement = (
      modeOf(group.map((card) => toText(card.claim))) || evidence[0]!.snippet
    ).slice(0, STANCE_STATEMENT_MAX);
    stances.push({
      id: idFor(topic, polarity),
      topic,
      polarity,
      statement,
      evidence: evidence.slice(0, 6),
      source: "auto",
      verified: false,
      side: "them",
    });
  }
  stances.sort((a, b) => b.evidence.length - a.evidence.length || a.topic.localeCompare(b.topic));
  return stances;
}

export function mergeStances(
  previous: unknown,
  mined: unknown,
  rejectedKeys: string[] = [],
): Stance[] {
  const confirmed = normalizeStances(previous).filter((row) => row.verified);
  const confirmedKeys = new Set(confirmed.map((row) => `${row.topic}:${row.polarity}`));
  const rejected = new Set(rejectedKeys);
  const fresh = normalizeStances(mined).filter((row) => {
    // A mined card about the user is not a stance of theirs.
    if (row.side === "me") return false;
    if (confirmedKeys.has(`${row.topic}:${row.polarity}`)) return false;
    if (rejected.has(stanceRejectedKey(row.topic, row.polarity))) return false;
    return true;
  });
  return [...confirmed, ...fresh];
}

export function mentionedStances(
  stances: Stance[],
  texts: string[],
  cap = STANCE_PROMPT_CAP,
): Stance[] {
  const hits = stances.filter((row) => {
    if (!row.verified) return false;
    if (row.side === "me") return false;
    return texts.some((text) => containsTerm(text, row.topic));
  });
  return hits.slice(0, cap);
}

export function renderStancesSection(stances: Stance[], locale: Locale = "zh"): string {
  if (!stances.length) return "";
  return [copy(locale, "prompt.stancesHeading"), ...stances.map((row) => row.statement)].join("\n");
}
