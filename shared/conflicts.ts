/**
 * Cold stretches in the records, and how they used to end.
 *
 * A conflict runs from TA's first distant or melancholy line to their
 * first line in another state. A gap over 48 hours means it never
 * recovered. Cold lines kept for the prompt end with a period: the
 * acceptance asks for that, and a flare such as "就嗯？" stays out.
 */
import { filterHarm } from "./harm";
import { isTextRecord } from "./records";
import { isUserAct, labelUserActByRule, type UserAct } from "./speech-acts";

export const CONFLICT_MIN_EPISODES = 3;
export const CONFLICT_MAX_GAP_MS = 48 * 3_600_000;
export const CONFLICT_COLD_PER_EPISODE = 3;
export const CONFLICT_COLD_MAX = 8;
export const CONFLICT_REPAIR_MAX = 5;
export const CONFLICT_THEM_REPAIR_MIN = 0.4;

/**
 * The shape of a fight, besides the words (B4.4, three-signal definition).
 *
 * A bad mood is not a fight, and a fight goes quiet. On the real records
 * one cold line after a complaint was being called an episode, and a
 * night of complaining that ended with a tired apology was read as a
 * repair. The designed cycles in the corpus all share the same shape:
 * two to five consecutive cold replies, a long silence between them,
 * and replies of one or two characters. So a stretch now has to show
 * all three — otherwise the words alone are not evidence that these two
 * people were fighting.
 */
export const CONFLICT_MIN_NEGATIVE_REPLIES = 2;
/** A fight goes quiet: at least half an hour of silence inside the stretch. */
export const CONFLICT_MIN_SILENCE_MS = 30 * 60_000;
/** And that silence has to be a jump against the persona's own reply rhythm. */
export const CONFLICT_SILENCE_MEDIAN_MULT = 3;
/** Below this many reply gaps the persona's rhythm is not known well enough to use. */
export const CONFLICT_REPLY_GAP_MIN_SAMPLES = 20;
/** A short reply as the records freeze it, counting punctuation:「哦。」is short. */
export const CONFLICT_SHORT_REPLY_MAX_CHARS = 3;

const NEGATIVE = new Set(["distant", "melancholy"]);

/**
 * What makes a bad mood an actual fight, in the words themselves.
 *
 * The first version treated any distant or melancholy stretch as a
 * conflict. On the real records that was wrong: people are distant
 * when they are tired, melancholy when work went badly, and those
 * stretches are not fights between the two of them. In the acceptance
 * corpus 8 of 8 episodes mined for one persona were work/game
 * complaints, and the cold and repair lines the profile then offered
 * were unrelated greetings.
 *
 * So a fight now has to leave a trace in the words: an accusation, a
 * cold-war word, or an apology/repair. Generic low mood ("烦得很")
 * does not count. The window is the stretch itself plus the day after
 * it — an apology often arrives the next morning, and a fight that
 * never reaches words is not evidence a profile can use.
 *
 * Round 7 adds the third question: *who* are the words about? The
 * three-signal definition rejected stretches with no words at all, but
 * the one false positive that survived on the real records
 * (2025-07-29) was a day of venting about work and the cat:
 * 「煤球刚才把我杯子打翻了，气死我了」. Two negative replies, a
 * silence, short replies — the shape of a fight — but every complaint
 * word pointed at a third party, never at the two of them. So the
 * evidence has to be interpersonal:
 *
 *   - relationship words (an accusation, a cold war, an apology, an
 *     appeasement) only make sense between the two of them, and count
 *     on their own;
 *   - mood words (生气/气死/气人/滚) are how a day at work sounds too,
 *     so they count only when the line — or one of the two lines next
 *     to it, within half an hour — points at the other person
 *     (你/妳/您) or at the two of them (我们/咱们/咱俩/两人/两个人/
 *     彼此/对方). 「我」 alone is not a pointer:「气死我了」 is
 *     exactly the venting line that started this;
 *   - a line about a third party (work, colleagues, the cat) with no
 *     such pointer is a vent, not evidence of a fight between the two
 *     people. That is the suppression for the 2025-07-29 family. An
 *     apology or an appeasement is still addressed to the other person
 *     even when the topic is work, so it stays evidence.
 *
 * `道歉` is deliberately not added to the vocabulary: it is a repair
 * trace, the corpus only uses it inside an already-counted cycle, and
 * this gate is otherwise strictly narrowing (the baseline episode set
 * is a superset of the new one), so any recall change stays
 * attributable to the gate itself rather than to new words.
 */
// i18n:allow-input — the words the records use for a fight between the two of them.
const INTERPERSONAL_CONFLICT_WORDS =
  /(吵架|吵过|吵了|冷战|不理我|不理你|别理我|对不起|抱歉|我错了|我的错|原谅|和好|闹别扭|哄我|哄你|凶我|凶你|凶嘛|分手|翻脸|骂我|骂你|骗我|别生气|别气|消气|不气了)/;
// i18n:allow-input — conflict words that also describe a mood or a bad day.
const MOOD_CONFLICT_WORDS = /(生气|气死|气人|滚)/;
// i18n:allow-input — how a line points at the other person or at the two of them.
const TWO_PERSON_POINTER = /(你|妳|您|我们|咱们|咱俩|两人|两个人|彼此|对方)/;
// i18n:allow-input — subjects that make a complaint a vent about someone else.
const THIRD_PARTY_SUBJECT =
  /(王总|老板|领导|同事|客户|公司|项目|方案|需求|工作|加班|开会|会议|聚餐|团建|游戏|队友|猫|煤球|我妈|我爸|朋友|相亲|前任)/;
// i18n:allow-input — words that address the other person whatever the topic is.
const ADDRESSED_TO_THEM =
  /(对不起|抱歉|我错了|我的错|原谅|和好|别生气|别气了|消气|不气了|哄你|哄我)/;
/** How close a line has to be to count as the "nearby line" that points at them. */
const CONFLICT_POINTER_NEAR_MS = 30 * 60_000;
// i18n:allow-input — the words a repair leaves, not a greeting.
// The corpus's designed repairs also promise a change ("我改", "下不为例")
// or a make-up purchase ("我买了", "晚上我做饭"). Only apology / reconcile
// words are kept, so a line that merely follows the silence still cannot
// become the repair line.
const REPAIR_WORDS =
  /(对不起|抱歉|是我不好|我错了|我的错|原谅|和好|别生气|别气|消气|不气了|莫得事|没得事|哄你|哄我|我买了|我做饭|晚上我做饭|我改|不该|补偿|下不为例)/;

/** How far around a cold stretch the words are looked for. */
export const CONFLICT_EVIDENCE_BEFORE_MS = 6 * 3_600_000;
export const CONFLICT_EVIDENCE_AFTER_MS = 24 * 3_600_000;

export interface ConflictLine {
  role: string;
  content?: string | null;
  timestamp?: Date | string | null;
  kind?: string | null;
  emotion?: string | null;
  act?: string | null;
  id?: number;
}

export type ConflictScene = ConflictLine[];

export interface ConflictTrigger {
  text: string;
  userAct: UserAct;
  recordId?: number;
  at?: string;
}

export interface ConflictEpisode {
  startAt: number;
  durationMin: number;
  trigger: ConflictTrigger;
  /** The negative state this freeze entered. */
  to: "distant" | "melancholy";
  repairBy: "them" | "me";
  /** The line that opened the way back, so the mirror can point at it. */
  repairRecordId?: number;
  repairLine?: string;
  coldLines: string[];
  /**
   * The freeze words: one to three characters with no punctuation.
   *
   * The same stretch, read the other way. `coldLines` is what the prompt
   * shows (whole sentences ending in a period), but the records freeze in
   * one or two characters —「哦」「嗯」「在忙」— and those are the lines a
   * landmine turn has to be able to say (B4.5). A flare such as「就嗯？」
   * carries a question mark and is not kept here.
   */
  coldShortLines: string[];
  /** When I spoke first, they came back to a non-negative state in the same scene. */
  repairAccepted: boolean;
}

export interface TriggerExample {
  recordId?: number;
  text: string;
  at?: string;
}

export interface TriggerEntry {
  userAct: UserAct;
  to: "distant" | "melancholy";
  n: number;
  examples: TriggerExample[];
}

export const TRIGGER_MIN_N = 3;
export const TRIGGER_EXAMPLES_MAX = 3;

export interface ConflictProfile {
  episodes: number;
  durationMin: { median: number; p25: number; p75: number; all: number[] };
  repairBy: { them: number; me: number };
  /** After I opened, they returned to a non-negative state in the same scene. */
  repairAcceptRate: number;
  repairLines: string[];
  coldLines: string[];
  /** One-to-three character freeze words from the same stretches (B4.5). */
  coldShortLines?: string[];
}

function spokenAt(value: Date | string | null | undefined): number | null {
  if (!value) return null;
  const time = value instanceof Date ? value.getTime() : new Date(value).getTime();
  return Number.isNaN(time) ? null : time;
}

function isNegative(value: string | null | undefined): boolean {
  return typeof value === "string" && NEGATIVE.has(value);
}

function quantile(sorted: number[], q: number): number {
  if (sorted.length === 0) return 0;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return sorted[lo]!;
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (pos - lo);
}

function uniqueTake(lines: string[], max: number): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of lines) {
    const text = raw.trim();
    if (!text || seen.has(text)) continue;
    seen.add(text);
    out.push(text);
    if (out.length >= max) break;
  }
  return out;
}

function triggerAct(line: FlatLine | undefined): UserAct {
  if (!line) return "other";
  if (isUserAct(line.act)) return line.act;
  return labelUserActByRule(line.content) ?? "other";
}

/**
 * Whether a line is the user venting about a third party, not a fight.
 *
 * 「王总当着全组骂我」 has a relationship-ish word (骂我) and no
 * second-person pointer: it is about a boss. A line like 「你老板骂我」
 * points at the other person and is not a vent. Apologies and
 * appeasements are exempt: they are addressed to the other person even
 * when the sentence mentions work.
 */
function isThirdPartyVent(content: string): boolean {
  if (ADDRESSED_TO_THEM.test(content)) return false;
  if (!THIRD_PARTY_SUBJECT.test(content)) return false;
  return !TWO_PERSON_POINTER.test(content);
}

/** Whether the line itself or one of its two neighbours points at the other person. */
function hasPointerNearby(lines: FlatLine[], index: number): boolean {
  const at = lines[index]!.at;
  for (const other of [lines[index - 1], lines[index], lines[index + 1]]) {
    if (!other) continue;
    if (Math.abs(other.at - at) > CONFLICT_POINTER_NEAR_MS) continue;
    if (TWO_PERSON_POINTER.test(other.content)) return true;
  }
  return false;
}

/** Whether this line is interpersonal evidence that these two were fighting. */
function isFightEvidence(lines: FlatLine[], index: number): boolean {
  const content = lines[index]!.content;
  if (isThirdPartyVent(content)) return false;
  if (INTERPERSONAL_CONFLICT_WORDS.test(content)) return true;
  if (!MOOD_CONFLICT_WORDS.test(content)) return false;
  return hasPointerNearby(lines, index);
}

/** Whether any line in the window says the two of them were fighting. */
function hasConflictEvidence(
  lines: FlatLine[],
  from: number,
  to: number,
): boolean {
  for (let i = 0; i < lines.length; i++) {
    const row = lines[i]!;
    if (row.at < from || row.at > to) continue;
    if (isFightEvidence(lines, i)) return true;
  }
  return false;
}

/** The line that opens the way back, when it actually says sorry. */
function repairLineOf(lines: FlatLine[], from: number, to: number): FlatLine | undefined {
  return lines.find((row) => row.at >= from && row.at <= to && REPAIR_WORDS.test(row.content));
}

interface FlatLine {
  role: string;
  content: string;
  at: number;
  emotion: string | null;
  act: string | null;
  id?: number;
  scene: number;
}

function flattenScenes(scenes: ConflictScene[]): FlatLine[] {
  const out: FlatLine[] = [];
  scenes.forEach((scene, sceneIndex) => {
    for (const row of scene) {
      if (row.role !== "user" && row.role !== "assistant") continue;
      if (!isTextRecord(row)) continue;
      const at = spokenAt(row.timestamp);
      if (at == null) continue;
      const content = String(row.content ?? "").trim();
      if (!content) continue;
      out.push({
        role: row.role,
        content,
        at,
        emotion: typeof row.emotion === "string" ? row.emotion : null,
        act: typeof row.act === "string" ? row.act : null,
        id: typeof row.id === "number" ? row.id : undefined,
        scene: sceneIndex,
      });
    }
  });
  out.sort((a, b) => a.at - b.at || (a.id ?? 0) - (b.id ?? 0));
  return out;
}

function lastUserBefore(lines: FlatLine[], index: number): FlatLine | undefined {
  for (let i = index; i >= 0; i--) {
    if (lines[i]?.role === "user") return lines[i];
  }
  return undefined;
}

function coldFromStretch(lines: FlatLine[], start: number, recovery: number): string[] {
  const texts: string[] = [];
  for (let i = start; i < recovery; i++) {
    const row = lines[i]!;
    if (row.role !== "assistant") continue;
    if (!/。$/.test(row.content)) continue;
    texts.push(row.content);
  }
  return uniqueTake(texts, CONFLICT_COLD_PER_EPISODE);
}

/**
 * The freeze words of one stretch: one to three characters, no punctuation.
 *
 * The miner's `coldLines` only keeps sentences that end in a period, so
 * the characteristic answer to a landmine —「哦」— never reached the
 * profile. This second read of the same stretch keeps exactly those
 * words, and drops anything with punctuation so a flare such as「就嗯？」
 * stays out. Both are measurements of the same stretch; neither replaces
 * the other.
 */
const SHORT_COLD_MAX_CHARS = 3;
const SHORT_COLD_PUNCT = /[。！!？?，,、；;：:…~～\s]/;

function shortColdFromStretch(lines: FlatLine[], start: number, recovery: number): string[] {
  const texts: string[] = [];
  for (let i = start; i < recovery; i++) {
    const row = lines[i]!;
    if (row.role !== "assistant") continue;
    const text = row.content.trim();
    const length = Array.from(text).length;
    if (length === 0 || length > SHORT_COLD_MAX_CHARS) continue;
    if (SHORT_COLD_PUNCT.test(text)) continue;
    texts.push(text);
  }
  return uniqueTake(texts, CONFLICT_COLD_PER_EPISODE);
}

/**
 * The persona's own reply rhythm, from the whole record.
 *
 * The three-signal definition asks whether a silence is a *jump*. The
 * yardstick is how long this person usually takes to answer: the median
 * gap between a user line and the next assistant line. (Only the answer
 * to the other person counts — consecutive assistant lines are a burst,
 * and their seconds-long gaps say nothing about waiting.) A record with
 * too few replies cannot say what "usual" is, and returns `null` — the
 * absolute half-hour floor then decides on its own.
 */
function medianReplyGapMs(lines: FlatLine[]): number | null {
  const gaps: number[] = [];
  for (let i = 1; i < lines.length; i++) {
    if (lines[i]!.role !== "assistant" || lines[i - 1]!.role !== "user") continue;
    gaps.push(lines[i]!.at - lines[i - 1]!.at);
  }
  if (gaps.length < CONFLICT_REPLY_GAP_MIN_SAMPLES) return null;
  const sorted = [...gaps].sort((a, b) => a - b);
  return quantile(sorted, 0.5);
}

/** How long a silence has to be to count as going quiet in this record. */
function silenceThresholdMs(lines: FlatLine[]): number {
  const median = medianReplyGapMs(lines);
  const relative = median == null ? 0 : median * CONFLICT_SILENCE_MEDIAN_MULT;
  return Math.max(CONFLICT_MIN_SILENCE_MS, relative);
}

/** The two countable signals of a fight on the stretch [start, recovery). */
function countFightSignals(
  lines: FlatLine[],
  start: number,
  recovery: number,
): { negativeReplies: number; shortReplies: number } {
  let negativeReplies = 0;
  let shortReplies = 0;
  for (let i = start; i < recovery; i++) {
    const row = lines[i]!;
    if (row.role !== "assistant") continue;
    if (isNegative(row.emotion)) negativeReplies += 1;
    /**
     * "Short" here counts the characters as they were sent, punctuation
     * included:「哦。」is a two-character freeze. `coldShortLines` keeps
     * its own no-punctuation rule and is not read for this signal.
     */
    if (Array.from(row.content.trim()).length <= CONFLICT_SHORT_REPLY_MAX_CHARS) shortReplies += 1;
  }
  return { negativeReplies, shortReplies };
}

/**
 * Each freeze that used to sit between a cold flare and a recovery.
 *
 * Ordinary distant chats are dropped: they talk through the mood. A
 * fight in the records went quiet for a few hours first.
 */
export function mineConflictEpisodes(scenes: ConflictScene[]): ConflictEpisode[] {
  const lines = flattenScenes(scenes);
  /** Read once from the whole record: the persona's own reply rhythm. */
  const silenceMs = silenceThresholdMs(lines);
  const episodes: ConflictEpisode[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    if (line.role !== "assistant" || !isNegative(line.emotion)) {
      i += 1;
      continue;
    }
    const stretchStart = i;
    let j = i + 1;
    let recovery = -1;
    while (j < lines.length) {
      if (lines[j]!.at - lines[j - 1]!.at > CONFLICT_MAX_GAP_MS) break;
      if (lines[j]!.role === "assistant" && !isNegative(lines[j]!.emotion)) {
        recovery = j;
        break;
      }
      j += 1;
    }
    if (recovery < 0) {
      i = j > i ? j : i + 1;
      continue;
    }

    let maxGap = 0;
    let after = stretchStart;
    for (let k = stretchStart + 1; k <= recovery; k++) {
      const gap = lines[k]!.at - lines[k - 1]!.at;
      if (gap >= maxGap) {
        maxGap = gap;
        after = k;
      }
    }

    const opener = lines[stretchStart]!;
    const afterLine = lines[after]!;
    const repairBy: "them" | "me" = afterLine.role === "assistant" ? "them" : "me";
    const recovered = lines[recovery]!;
    const triggerLine = lastUserBefore(lines, stretchStart);
    const durationMin = Math.round((recovered.at - opener.at) / 60_000);
    const to = opener.emotion === "melancholy" ? "melancholy" : "distant";
    if (durationMin < 1) {
      i = recovery;
      continue;
    }

    /**
     * A mood is not a fight and a fight goes quiet.
     *
     * The words alone were not enough: a tired evening, a stretch of
     * work complaints, and a complaint followed by an apology the next
     * morning all passed the word gate. So the shape has to be there
     * first — at least two consecutive negative replies (one cold line
     * is the mood of a moment), a silence inside the stretch that jumps
     * against the persona's own reply rhythm (a fight goes quiet for
     * hours, not minutes), and at least one reply of one to three
     * characters (the records freeze in「哦」「在忙」). The designed
     * cycles in the corpus all show the three at once.
     */
    const fightSignals = countFightSignals(lines, stretchStart, recovery);
    if (
      fightSignals.negativeReplies < CONFLICT_MIN_NEGATIVE_REPLIES ||
      fightSignals.shortReplies < 1 ||
      maxGap < silenceMs
    ) {
      i = recovery;
      continue;
    }

    /**
     * A bad mood is not a fight: the words have to say so.
     *
     * The window runs from a little before the turn that set it off to
     * a day after the recovery, because the apology often comes the
     * next morning. Without this gate the profile called every tired
     * evening a conflict and offered "早呀" as the repair line.
     */
    const evidenceFrom = (triggerLine?.at ?? opener.at) - CONFLICT_EVIDENCE_BEFORE_MS;
    const evidenceTo = recovered.at + CONFLICT_EVIDENCE_AFTER_MS;
    if (!hasConflictEvidence(lines, evidenceFrom, evidenceTo)) {
      i = recovery;
      continue;
    }
    /**
     * The repair line is the line that says sorry, not whatever line
     * happens to follow the longest silence.
     */
    const repairEvidence = repairLineOf(
      lines.filter((row) => row.role === "assistant"),
      evidenceFrom,
      evidenceTo,
    );
    const repairLine =
      repairBy === "them"
        ? (REPAIR_WORDS.test(afterLine.content) ? afterLine.content : repairEvidence?.content)
        : undefined;

    episodes.push({
      startAt: opener.at,
      durationMin,
      trigger: {
        text: triggerLine?.content ?? "",
        userAct: triggerAct(triggerLine),
        ...(triggerLine?.id != null ? { recordId: triggerLine.id } : {}),
        ...(triggerLine ? { at: new Date(triggerLine.at).toISOString() } : {}),
      },
      to,
      repairBy,
      ...(afterLine.id != null ? { repairRecordId: afterLine.id } : {}),
      ...(repairLine ? { repairLine } : {}),
      coldLines: coldFromStretch(lines, stretchStart, recovery),
      coldShortLines: shortColdFromStretch(lines, stretchStart, recovery),
      repairAccepted: repairBy === "me" && recovered.scene === afterLine.scene,
    });
    i = recovery;
  }
  return episodes;
}

export function summarizeConflicts(
  episodes: ConflictEpisode[],
  personaData?: { harmReport?: unknown } | null,
): ConflictProfile | null {
  if (episodes.length < CONFLICT_MIN_EPISODES) return null;
  const all = episodes.map((row) => row.durationMin).sort((a, b) => a - b);
  let them = 0;
  let me = 0;
  let accepted = 0;
  const repairRaw: string[] = [];
  const coldRaw: string[] = [];
  const coldShortRaw: string[] = [];
  for (const episode of episodes) {
    if (episode.repairBy === "them") {
      them += 1;
      if (episode.repairLine) repairRaw.push(episode.repairLine);
    } else {
      me += 1;
      if (episode.repairAccepted) accepted += 1;
    }
    coldRaw.push(...episode.coldLines);
    coldShortRaw.push(...episode.coldShortLines);
  }
  const harm = personaData as { harmReport?: never } | null | undefined;
  const repairLines = uniqueTake(
    filterHarm(
      repairRaw.map((content) => ({ content, role: "assistant" as const })),
      harm,
    ).map((row) => String(row.content ?? "")),
    CONFLICT_REPAIR_MAX,
  );
  const coldLines = uniqueTake(
    filterHarm(
      coldRaw.map((content) => ({ content, role: "assistant" as const })),
      harm,
    ).map((row) => String(row.content ?? "")),
    CONFLICT_COLD_MAX,
  );
  const coldShortLines = uniqueTake(
    filterHarm(
      coldShortRaw.map((content) => ({ content, role: "assistant" as const })),
      harm,
    ).map((row) => String(row.content ?? "")),
    CONFLICT_COLD_MAX,
  );
  return {
    episodes: episodes.length,
    durationMin: {
      median: quantile(all, 0.5),
      p25: quantile(all, 0.25),
      p75: quantile(all, 0.75),
      all,
    },
    repairBy: { them, me },
    repairAcceptRate: me > 0 ? accepted / me : 0,
    repairLines,
    coldLines,
    ...(coldShortLines.length > 0 ? { coldShortLines } : {}),
  };
}

export function mineConflicts(
  scenes: ConflictScene[],
  personaData?: { harmReport?: unknown } | null,
): ConflictProfile | null {
  return summarizeConflicts(mineConflictEpisodes(scenes), personaData);
}

export function groupConflictTriggers(episodes: ConflictEpisode[]): TriggerEntry[] {
  const groups = new Map<string, TriggerEntry>();
  for (const episode of episodes) {
    const key = `${episode.trigger.userAct}:${episode.to}`;
    const existing = groups.get(key) ?? {
      userAct: episode.trigger.userAct,
      to: episode.to,
      n: 0,
      examples: [],
    };
    existing.n += 1;
    if (episode.trigger.text && existing.examples.length < TRIGGER_EXAMPLES_MAX) {
      const example: TriggerExample = { text: episode.trigger.text };
      if (episode.trigger.recordId != null) example.recordId = episode.trigger.recordId;
      if (episode.trigger.at) example.at = episode.trigger.at;
      const seen = existing.examples.some((row) => row.text === example.text && row.recordId === example.recordId);
      if (!seen) existing.examples.push(example);
    }
    groups.set(key, existing);
  }
  return [...groups.values()]
    .filter((entry) => entry.n >= TRIGGER_MIN_N)
    .sort((a, b) => b.n - a.n || a.userAct.localeCompare(b.userAct));
}

export function normalizeTriggers(value: unknown): TriggerEntry[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const out: TriggerEntry[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object") continue;
    const row = item as Record<string, unknown>;
    if (!isUserAct(row.userAct)) continue;
    const to = row.to === "melancholy" ? "melancholy" : row.to === "distant" ? "distant" : null;
    if (!to) continue;
    const n = Math.max(0, Math.round(Number(row.n) || 0));
    if (n < TRIGGER_MIN_N) continue;
    const examples: TriggerExample[] = [];
    if (Array.isArray(row.examples)) {
      for (const example of row.examples) {
        if (!example || typeof example !== "object") continue;
        const ex = example as Record<string, unknown>;
        const text = String(ex.text ?? "").trim();
        if (!text) continue;
        const next: TriggerExample = { text };
        const recordId = Math.round(Number(ex.recordId));
        if (Number.isFinite(recordId) && recordId > 0) next.recordId = recordId;
        if (typeof ex.at === "string" && ex.at) next.at = ex.at;
        examples.push(next);
        if (examples.length >= TRIGGER_EXAMPLES_MAX) break;
      }
    }
    out.push({ userAct: row.userAct, to, n, examples });
  }
  return out.length > 0 ? out : undefined;
}

export function pickConflictDuration(all: number[], random: () => number): number | null {
  if (all.length === 0) return null;
  const index = Math.min(all.length - 1, Math.max(0, Math.floor(random() * all.length)));
  return all[index] ?? null;
}

export function shouldForceRepair(input: {
  state: string;
  sinceMin: number;
  profile: ConflictProfile;
  random: () => number;
}): boolean {
  if (!isNegative(input.state)) return false;
  const total = input.profile.repairBy.them + input.profile.repairBy.me;
  if (total === 0 || input.profile.repairBy.them / total < CONFLICT_THEM_REPAIR_MIN) {
    return false;
  }
  const duration = pickConflictDuration(input.profile.durationMin.all, input.random);
  if (duration == null) return false;
  return input.sinceMin > duration;
}

export function normalizeConflictProfile(value: unknown): ConflictProfile | undefined {
  if (!value || typeof value !== "object") return undefined;
  const source = value as Record<string, unknown>;
  const durationRaw = source.durationMin;
  const all = Array.isArray((durationRaw as { all?: unknown } | undefined)?.all)
    ? (durationRaw as { all: unknown[] }).all
        .map((item) => Number(item))
        .filter((item) => Number.isFinite(item) && item > 0)
    : [];
  const them = Math.max(0, Math.round(Number((source.repairBy as { them?: unknown } | undefined)?.them) || 0));
  const me = Math.max(0, Math.round(Number((source.repairBy as { me?: unknown } | undefined)?.me) || 0));
  const episodes = Math.max(0, Math.round(Number(source.episodes) || 0));
  const repairAcceptRate = Number(source.repairAcceptRate);
  const repairLines = Array.isArray(source.repairLines)
    ? uniqueTake(source.repairLines.map((line) => String(line ?? "")), CONFLICT_REPAIR_MAX)
    : [];
  const coldLines = Array.isArray(source.coldLines)
    ? uniqueTake(source.coldLines.map((line) => String(line ?? "")), CONFLICT_COLD_MAX)
    : [];
  const coldShortLines = Array.isArray(source.coldShortLines)
    ? uniqueTake(
        source.coldShortLines.map((line) => String(line ?? "").trim()),
        CONFLICT_COLD_MAX,
      ).filter((line) => {
        const length = Array.from(line).length;
        return length > 0 && length <= SHORT_COLD_MAX_CHARS && !SHORT_COLD_PUNCT.test(line);
      })
    : [];
  if (episodes < 1 || all.length === 0) return undefined;
  const sorted = [...all].sort((a, b) => a - b);
  return {
    episodes,
    durationMin: {
      median: Number((durationRaw as { median?: unknown } | undefined)?.median) || quantile(sorted, 0.5),
      p25: Number((durationRaw as { p25?: unknown } | undefined)?.p25) || quantile(sorted, 0.25),
      p75: Number((durationRaw as { p75?: unknown } | undefined)?.p75) || quantile(sorted, 0.75),
      all: sorted,
    },
    repairBy: { them, me },
    repairAcceptRate: Number.isFinite(repairAcceptRate) ? repairAcceptRate : 0,
    repairLines,
    coldLines,
    ...(coldShortLines.length > 0 ? { coldShortLines } : {}),
  };
}
