/**
 * Whether they used to start a topic in the middle of a chat.
 *
 * A reply that only answers what was just asked is not them bringing
 * something up. This counts the turns where they did — so a later turn
 * can decide, at their own rate, whether to add one thing of their own.
 *
 * ## The measurable definition (round 7, B4.8)
 *
 * The first definition — an assistant turn whose character bigrams do not
 * overlap the user's previous line — was not stable. It moved with how
 * often the record alternates speakers (0.915 / 0.625 / 0.850 against
 * independent proxies of 0.86 / 0.80 / 0.885), and the effect built on it
 * was judged negative in the act layer.
 *
 * The definition this file now also measures is the behaviour the product
 * actually wants: **they speak first after the other person has been quiet
 * for more than five minutes, and what they say stays on the topic.** It
 * is deterministic and needs no model:
 *
 * - **Silent start** — a text-bearing turn by them whose first line lands
 *   more than five minutes after the other person's last line, in the same
 *   scene (the six-hour scene break is the ceiling; a longer gap is a new
 *   scene, not a mid-chat restart).
 * - **Topic related** — the opening shares a content character or a
 *   content character-bigram with the previous three turns, or it refers
 *   back to them (third-person pronoun / "刚才", "上次"), or it asks about
 *   what was just said ("咋了", "什么猫"), or it answers a question the
 *   other person ended their turn with. A daily check-in ("吃了没"),
 *   a bare acknowledgement ("哦", "笑死") or a brand-new topic is not
 *   counted.
 *
 * `relatedRate = relatedStarts / silentStarts` is the new measure. The old
 * `samples` / `selfStartRate` fields are kept unchanged so old stored
 * profiles, the prompt layer and their tests keep working.
 */
import { charBigrams, jaccard } from "./act-clusters";
import { toSimplified } from "./han-normalize";
import { inProgressLife, openLoops, type LifeEvent } from "./life-events";
import { isTextRecord } from "./records";
import { DEFAULT_SCENE_BREAK_HOURS, toTurns } from "./scenes";
import { isUserAsking } from "./speech-acts";

export const IN_SESSION_MIN_SAMPLES = 100;
export const IN_SESSION_OVERLAP_MAX = 0.1;

/** The other person has to have been quiet for longer than this. */
export const SILENT_RESTART_MIN_MS = 5 * 60_000;
/** A gap this long is a scene break, not a restart inside the chat. */
export const SILENT_RESTART_MAX_MS = DEFAULT_SCENE_BREAK_HOURS * 3_600_000;
/** How many opening lines are read as "what they said first". */
export const SILENT_OPENING_MAX_LINES = 3;
/** Opening lines this long after the first line are a later thought, not the opener. */
export const SILENT_OPENING_SPAN_MS = 10 * 60_000;
/** The topic the opening has to connect to: the previous turns of the scene. */
export const SILENT_RELATED_WINDOW_TURNS = 3;

export interface InSessionLine {
  role: string;
  content?: string | null;
  kind?: string | null;
  /** When the line was said. The silent-restart measure needs it. */
  timestamp?: Date | string | null;
  /** Who said it, when a row carries a name rather than only a role. */
  speaker?: string | null;
}

export interface InSessionProfile {
  /** Old measure: text-bearing turns where they could have added something. */
  samples: number;
  /** Old measure: chance the turn is theirs, by the no-shared-bigram rule. */
  selfStartRate: number;
  /** New measure: times they spoke first after >5 min of the other person's silence. */
  silentStarts: number;
  /** New measure: of those, how many stayed on the previous topic. */
  relatedStarts: number;
  /** New measure: `relatedStarts / silentStarts`; null when nothing was observed. */
  relatedRate: number | null;
}

export interface SilentRestartCounts {
  silentStarts: number;
  relatedStarts: number;
}

/** One observed silent start, kept for measurement scripts and tests. */
export interface SilentStart {
  /** Index of their turn in the scene. */
  turnIndex: number;
  /** Milliseconds between the other person's last line and their first. */
  gapMs: number;
  /** The words they opened with, media placeholders removed. */
  opener: string;
  /** The content of the previous few turns, which the opener has to hold. */
  window: string;
  /** The turn before the silence, for the answer-a-question rule. */
  previousUser: string;
  related: boolean;
}

function turnText(rows: InSessionLine[]): string {
  return rows
    .filter((row) => isTextRecord(row))
    .map((row) => String(row.content ?? "").trim())
    .filter(Boolean)
    .join("");
}

/**
 * Character bigrams of the *content* characters.
 *
 * A shared "嗯" or "你" says nothing about the topic, so particles,
 * pronouns, demonstratives and the light verbs go first, and the bigrams
 * are taken over what is left. This is the one ruler both the silent-start
 * measurement and its tests use.
 */
// i18n:allow-input — the particles and pronouns are their words.
const TOPIC_DROP = new Set(
  Array.from(
    "的了呢吧哦啊嘛呀哈嗯咦哎唉诶喂喔噢咯喽啦哇呗么着过地得之其而且并或所以因但如虽然后就是都在有会能要可没不很才把被给让对和跟与同这那哪个我你他她它您咱们们谁什怎啥几吗喏嘿还又再也只一来去说",
  ),
);
const MEDIA_PLACEHOLDER = /\[[^[\]]{1,16}\]/g;
const NON_WORD = /[^\p{L}\p{N}]+/gu;

function topicCharacters(text: string): string[] {
  const plain = toSimplified(String(text ?? ""))
    .replace(MEDIA_PLACEHOLDER, "")
    .replace(NON_WORD, "");
  return Array.from(plain).filter((char) => !TOPIC_DROP.has(char));
}

/** A character the topic can hang on: everything but the dropped ones. */
function topicSet(text: string): Set<string> {
  return new Set(topicCharacters(text));
}

function topicBigrams(text: string): Set<string> {
  const chars = topicCharacters(text);
  const out = new Set<string>();
  for (let i = 0; i + 1 < chars.length; i++) out.add(chars[i]! + chars[i + 1]!);
  return out;
}

// i18n:allow-input — the referring words are their words.
const REFERRING_OPENER = /(?:它|他|她|它们|他们|刚才|上次|这次|那次|那天|那时候)/;
// i18n:allow-input — the question words are their words.
const FOLLOW_UP_QUESTION =
  /(?:咋了|咋啦|怎么了|怎么啦|为什么|为啥|什么|啥|哪|谁|几点|多少|真的假的|然后呢|后来呢|怎么回事|怎么办)/;
// i18n:allow-input — a question the other person ended their own turn with.
const QUESTION_ENDING =
  /(?:吗|呢|么|吧|不|没|没有|是不是|有没有|好不好|行不行|要不要|对不对|在不在|啥|什么|怎么样|怎么|为什么|为啥|哪|哪儿|哪里|几点|多久|多远|多少|谁|干嘛|咋)[。.!！…~～\s]*$/;
// i18n:allow-input — the A-not-A shape, only at the end of the turn.
const QUESTION_A_NOT_A = /(?:([\u4e00-\u9fff])不\1|([\u4e00-\u9fff])没\2)[。.!！…~～\s]*$/;

/** Whether the other person ended their turn on a question. */
function endsWithQuestion(text: string): boolean {
  const trimmed = toSimplified(String(text ?? "").trim());
  if (!trimmed) return false;
  if (/[?？]\s*$/.test(trimmed)) return true;
  return QUESTION_ENDING.test(trimmed) || QUESTION_A_NOT_A.test(trimmed);
}

/**
 * Whether what they said first after the silence stays on the topic.
 *
 * Exported so the rule is testable on its own. The window is the text of
 * the previous `SILENT_RELATED_WINDOW_TURNS` turns; `previousUser` is the
 * turn that came right before the silence — when it ended on a question,
 * speaking at all is answering it.
 */
export function isRelatedOpening(opener: string, window: string, previousUser: string): boolean {
  if (!topicCharacters(opener).length) return false;
  const windowChars = topicSet(window);
  if (windowChars.size > 0) {
    const openerChars = topicSet(opener);
    for (const bigram of topicBigrams(opener)) {
      if (topicBigrams(window).has(bigram)) return true;
    }
    for (const char of openerChars) {
      if (windowChars.has(char)) return true;
    }
    if (REFERRING_OPENER.test(opener)) return true;
  }
  if (FOLLOW_UP_QUESTION.test(opener) && topicCharacters(opener).length <= 20) return true;
  if (endsWithQuestion(previousUser)) return true;
  return false;
}

function rowTime(row: InSessionLine): number | null {
  if (row.timestamp === null || row.timestamp === undefined) return null;
  const time =
    row.timestamp instanceof Date ? row.timestamp.getTime() : new Date(row.timestamp).getTime();
  return Number.isNaN(time) ? null : time;
}

function turnStart(turn: InSessionLine[]): number | null {
  for (const row of turn) {
    const time = rowTime(row);
    if (time !== null) return time;
  }
  return null;
}

function turnEnd(turn: InSessionLine[]): number | null {
  for (let i = turn.length - 1; i >= 0; i--) {
    const time = rowTime(turn[i]!);
    if (time !== null) return time;
  }
  return null;
}

/**
 * The words they said first, not whatever the same burst turned into hours
 * later. A turn is grouped by speaker alone, so one turn can straddle a
 * long pause; only the lines within ten minutes of its first timestamp are
 * the opening.
 */
function openingText(turn: InSessionLine[]): string {
  const start = turnStart(turn);
  const lines: string[] = [];
  for (const row of turn) {
    if (!isTextRecord(row)) continue;
    const time = rowTime(row);
    if (start !== null && time !== null && time - start > SILENT_OPENING_SPAN_MS) break;
    const text = String(row.content ?? "")
      .replace(MEDIA_PLACEHOLDER, "")
      .trim();
    if (!text) continue;
    lines.push(text);
    if (lines.length >= SILENT_OPENING_MAX_LINES) break;
  }
  return lines.join("");
}

function recentWindow(turns: InSessionLine[][], index: number): string {
  const from = Math.max(0, index - SILENT_RELATED_WINDOW_TURNS);
  const parts: string[] = [];
  for (let i = from; i < index; i++) {
    const text = turnText(turns[i]!).replace(MEDIA_PLACEHOLDER, "").trim();
    if (text) parts.push(text);
  }
  return parts.join("");
}

/**
 * Counts the times they spoke first after more than five minutes of
 * silence, and how many of those openings held the topic.
 *
 * `turns` is already grouped by speaker (a scene put through `toTurns`);
 * a turn that is not the scene's first and follows the other person is a
 * chance. Timestamps are optional for the old measure, but without them
 * nothing can be counted here: a fixture that has no clock reports zeros
 * rather than a guess.
 */
export function listSilentStarts(
  turns: InSessionLine[][],
  options: { maxGapMs?: number } = {},
): SilentStart[] {
  const maxGapMs = options.maxGapMs ?? SILENT_RESTART_MAX_MS;
  const found: SilentStart[] = [];
  for (let i = 1; i < turns.length; i++) {
    const turn = turns[i]!;
    if (turn[0]?.role !== "assistant") continue;
    const previous = turns[i - 1]!;
    if (previous[0]?.role !== "user") continue;
    const start = turnStart(turn);
    const end = turnEnd(previous);
    if (start === null || end === null) continue;
    const gap = start - end;
    if (gap <= SILENT_RESTART_MIN_MS || gap > maxGapMs) continue;
    const opener = openingText(turn);
    if (!opener) continue;
    const window = recentWindow(turns, i);
    const previousUser = turnText(previous);
    found.push({
      turnIndex: i,
      gapMs: gap,
      opener,
      window,
      previousUser,
      related: isRelatedOpening(opener, window, previousUser),
    });
  }
  return found;
}

export function countSilentStarts(
  turns: InSessionLine[][],
  options: { maxGapMs?: number } = {},
): SilentRestartCounts {
  const found = listSilentStarts(turns, options);
  return {
    silentStarts: found.length,
    relatedStarts: found.filter((start) => start.related).length,
  };
}

function relatedRateFor(silentStarts: number, relatedStarts: number): number | null {
  if (silentStarts === 0) return null;
  return Math.max(0, Math.min(1, relatedStarts / silentStarts));
}

export function countSelfStarts(turns: InSessionLine[][]): { samples: number; selfStarts: number } {
  let samples = 0;
  let selfStarts = 0;
  let seenAssistant = false;
  for (let i = 0; i < turns.length; i++) {
    const turn = turns[i]!;
    if (turn[0]?.role !== "assistant") continue;
    if (!seenAssistant) {
      seenAssistant = true;
      continue;
    }
    /**
     * A voice note or a sticker is not a line they said. `turnText`
     * already ignores it; counting the empty string as a turn would
     * turn "no words" into "a topic of their own", because an empty
     * bigram set overlaps nothing.
     */
    const currentText = turnText(turn);
    if (!currentText) continue;
    samples += 1;
    const previous = turns[i - 1];
    if (!previous || previous[0]?.role !== "user") continue;
    const previousText = turnText(previous);
    if (!previousText) continue;
    if (isUserAsking(previousText)) continue;
    const earlier = turns.slice(Math.max(0, i - 2), i).map(turnText).join("");
    const overlap = jaccard(charBigrams(currentText), charBigrams(earlier));
    if (overlap < IN_SESSION_OVERLAP_MAX) selfStarts += 1;
  }
  return { samples, selfStarts };
}

function profileFor(
  samples: number,
  selfStarts: number,
  silent: SilentRestartCounts,
): InSessionProfile {
  return {
    samples,
    selfStartRate: samples === 0 ? 0 : selfStarts / samples,
    silentStarts: silent.silentStarts,
    relatedStarts: silent.relatedStarts,
    relatedRate: relatedRateFor(silent.silentStarts, silent.relatedStarts),
  };
}

export function measureInSession(turns: InSessionLine[][]): InSessionProfile | null {
  const counted = countSelfStarts(turns);
  if (counted.samples < IN_SESSION_MIN_SAMPLES) return null;
  return profileFor(counted.samples, counted.selfStarts, countSilentStarts(turns));
}

export function measureInSessionFromScenes(scenes: InSessionLine[][]): InSessionProfile | null {
  let samples = 0;
  let selfStarts = 0;
  let silentStarts = 0;
  let relatedStarts = 0;
  for (const scene of scenes) {
    const turns = toTurns(scene);
    const counted = countSelfStarts(turns);
    samples += counted.samples;
    selfStarts += counted.selfStarts;
    const silent = countSilentStarts(turns);
    silentStarts += silent.silentStarts;
    relatedStarts += silent.relatedStarts;
  }
  if (samples < IN_SESSION_MIN_SAMPLES) return null;
  return profileFor(samples, selfStarts, { silentStarts, relatedStarts });
}

export function normalizeInSession(value: unknown): InSessionProfile | undefined {
  if (!value || typeof value !== "object") return undefined;
  const source = value as Record<string, unknown>;
  const samples = Math.round(Number(source.samples) || 0);
  const selfStartRate = Number(source.selfStartRate);
  if (samples < 1 || !Number.isFinite(selfStartRate)) return undefined;
  /**
   * The silent-start fields arrived after the stored profiles did. A
   * profile written before them normalises to zero starts, which reads as
   * "nothing observed" and never as a silent rate.
   */
  const silentStarts = Math.max(0, Math.round(Number(source.silentStarts) || 0));
  const storedRelated = Math.max(0, Math.round(Number(source.relatedStarts) || 0));
  const relatedStarts = Math.min(silentStarts, storedRelated);
  const storedRate = Number(source.relatedRate);
  const relatedRate =
    silentStarts === 0
      ? null
      : Math.max(
          0,
          Math.min(
            1,
            Number.isFinite(storedRate) ? storedRate : relatedStarts / silentStarts,
          ),
        );
  return {
    samples,
    selfStartRate: Math.max(0, Math.min(1, selfStartRate)),
    silentStarts,
    relatedStarts,
    relatedRate,
  };
}

/** Open loops first, then an in-progress life event, then the current routine. */
export function pickInSessionFact(
  events: LifeEvent[],
  now?: Date,
  timeZone?: string | null,
): string | null {
  const picked = openLoops(events)[0] ?? inProgressLife(events, now, timeZone)[0];
  if (!picked) return null;
  const text = (picked.detail || picked.title).trim();
  return text || null;
}
