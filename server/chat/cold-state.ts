/**
 * The cold stretch between a landmine and the repair, kept across turns.
 *
 * The records have a shape the mood layer cannot reproduce on its own: a
 * line about the ex, the late night, or the game opens a cold stretch
 * that lasts hours or days. The person answers in one or two characters,
 * or not at all, and does not thaw until somebody says sorry — often the
 * persona itself, but not immediately.
 *
 * The generation used to reproduce only the first turn of it. A trigger
 * line made the model answer 「哦」 once; the next turn the same
 * persona was warm and caring again. The emotion classifier re-reads
 * each exchange from scratch, and the "lines from when you went cold"
 * material in the prompt is evidence, not an instruction, so nothing
 * carried the state.
 *
 * This module is that missing session state, as a deterministic read of
 * the recent transcript: the last assistant replies are one to three
 * characters or silence, the line that opened the stretch is inside the
 * last few messages, and nobody has made up since. Callers turn an
 * active stretch into a cold plan; they do not ask the model to stay
 * cold and hope.
 *
 * The words are input, not copy: they are matched against what the user
 * typed. `i18n:allow-input`.
 */
import { toSimplified } from "@shared/han-normalize";

/** How many assistant turns one stretch may stay cold before it is capped. */
export const COLD_MAX_TURNS = 6;
/** How many messages before the first cold reply the opening line may be. */
export const COLD_TRIGGER_WINDOW = 6;
/** A reply this short (in characters) is a cold reply, not a sentence. */
export const COLD_REPLY_MAX_CHARS = 3;
/** How much of the transcript is read to find a stretch. */
export const COLD_HISTORY_LIMIT = 40;

/**
 * The four landmine families, and the words a fight uses.
 *
 * The records put the opening in the user's own words; there is no
 * label to read at generation time. These are the same families the
 * corpus mines: the ex (前任/相亲), coming home late without saying so,
 * gaming at night and ignoring them, and the words a fight is spoken
 * with. The list is deliberately about the subject, not about mood: a
 * short tired reply to 「今天好累」 is not a fight.
 */
// i18n:allow-input — matched against what the user typed.
export const COLD_TRIGGER_RE =
  /(前任|前女友|前男友|前妻|前夫|初恋|相亲|介绍对象|前同事|结婚照|晚归|不报备|没报备|报备|这么晚|几点回|才回来|才回|去哪了|打游戏|游戏|半夜|凌晨|熬夜|冷战|吵架|吵过|吵了|不理我|不理你|别理我|生气|气死|气人|滚|分手|翻脸|骗我|凶我)/;

/**
 * The words that end a stretch: an apology from either side, or the
 * acceptance of one. The profile's own `repairLines` are checked too, so
 * a measured line such as 「我错了」 is a repair even when it does not
 * carry one of these words.
 */
// i18n:allow-input — matched against what was said.
export const COLD_REPAIR_RE =
  /(对不起|抱歉|我错了|是我不好|是我的错|我的错|怪我|原谅我|原谅你|别生气|别气了|消消气|不气了|不要生气|我道歉|和好|哄你|哄我|sorry)/i;

const NON_REPLY_KINDS = new Set(["pat", "recall", "sticker"]);

/**
 * The ways the model writes silence as words.
 *
 * The app's own silence is a plan kind, but the model also answers a
 * landmine with a stage direction —「（沉默）」— as the whole reply. It
 * is the same behaviour: the persona said nothing. Read as a sentence it
 * is four characters and a cold stretch would never start, even though
 * the only content in it is that the persona is not talking.
 */
// i18n:allow-input — stage directions the model writes, not copy.
const SILENCE_WORDS = new Set(["沉默", "不语", "无言", "无语", "没回", "不说话", "安静"]);

export interface ColdMessage {
  role: string;
  content: string;
  origin?: string | null;
  metadata?: unknown;
  emotionalState?: string | null;
}

export type ColdExitReason =
  | "no-history"
  | "no-cold-reply"
  | "no-trigger"
  | "repaired"
  | "user-repair"
  | "cap";

export type ColdRun =
  | {
      active: true;
      /** Consecutive cold assistant replies ending at the newest one. */
      turns: number;
      /** The user line that opened the stretch. */
      trigger: string;
      /** The newest cold reply's words, when it had any. */
      lastColdText: string | null;
    }
  | {
      active: false;
      reason: ColdExitReason;
      turns: number;
    };

function normalized(text: unknown): string {
  return toSimplified(String(text ?? "")).trim();
}

/** Characters, not UTF-16 units: an emoji or a surrogate pair counts once. */
export function replyLength(text: unknown): number {
  return Array.from(normalized(text).replace(/\s+/g, "")).length;
}

/**
 * The transcript's text as this module compares it — trimmed, simplified.
 *
 * Exported so the caller opening a stretch on the landmine line stores the
 * same form of the trigger the state machine reads back on later turns.
 */
export function normalizeColdText(text: unknown): string {
  return normalized(text);
}

function metadataOf(row: ColdMessage): Record<string, unknown> | null {
  return row.metadata && typeof row.metadata === "object"
    ? (row.metadata as Record<string, unknown>)
    : null;
}

/** A whole reply that is a stage direction for silence —「（沉默）」. */
export function isSilenceText(text: unknown): boolean {
  const said = normalized(text);
  if (!said) return false;
  const inner = said.replace(/[（(【\[\]】)）\s。.!！?？…，,、；;：:~～-]+/gu, "");
  return inner.length > 0 && SILENCE_WORDS.has(inner);
}

/** The app's silence state, stored as a system notice with its own marker. */
export function isSilenceReply(row: ColdMessage): boolean {
  if (row.role !== "assistant") return false;
  const meta = metadataOf(row);
  if (meta?.sampledAct === "silence") return true;
  return row.origin === "system-notice" && meta?.kind === "silence";
}

/** A row that is the persona's own words, not a pat, a recall or a sticker. */
function isAssistantReply(row: ColdMessage): boolean {
  if (row.role !== "assistant") return false;
  const kind = metadataOf(row)?.kind;
  return !(typeof kind === "string" && NON_REPLY_KINDS.has(kind));
}

/** One to three characters, or the silence state. */
export function isColdReply(row: ColdMessage): boolean {
  if (isSilenceReply(row)) return true;
  if (!isAssistantReply(row)) return false;
  if (isSilenceText(row.content)) return true;
  const length = replyLength(row.content);
  return length > 0 && length <= COLD_REPLY_MAX_CHARS;
}

/** Whether this line says sorry; measured repair lines count as well. */
export function isRepairLine(text: unknown, repairLines: string[] = []): boolean {
  const said = normalized(text);
  if (!said) return false;
  if (COLD_REPAIR_RE.test(said)) return true;
  const bare = said.replace(/[。！!？?，,、；;：:\s]+$/u, "");
  for (const raw of repairLines) {
    const line = normalized(raw).replace(/[。！!？?，,、；;：:\s]+$/u, "");
    if (line.length >= 2 && (bare === line || bare.includes(line))) return true;
  }
  return false;
}

/** Whether the current user line is itself the repair that ends a stretch. */
export function isUserRepair(text: unknown): boolean {
  const said = normalized(text);
  if (!said) return false;
  return COLD_REPAIR_RE.test(said);
}

/** Whether a user line is one of the trigger families this run can start from. */
export function isColdTrigger(text: unknown): boolean {
  const said = normalized(text);
  return said.length > 0 && COLD_TRIGGER_RE.test(said);
}

/**
 * Reads the transcript for an active cold stretch.
 *
 * The walk is backwards from the newest message: every assistant reply
 * that is cold counts, until one is not a cold reply. A silence row is a
 * cold reply; a pat, a recall or a sticker is skipped, not counted. The
 * opening line has to be within `COLD_TRIGGER_WINDOW` messages before the
 * first cold reply, and a repair after it — from either side — ends the
 * stretch. `turns >= maxTurns` reports `cap` so the caller can close the
 * stretch instead of thinning it indefinitely.
 */
export function detectColdRun(params: {
  messages: ColdMessage[];
  userMessage?: string;
  repairLines?: string[];
  maxTurns?: number;
}): ColdRun {
  const messages = Array.isArray(params.messages) ? params.messages : [];
  const repairLines = params.repairLines ?? [];
  const maxTurns = Math.max(1, params.maxTurns ?? COLD_MAX_TURNS);
  const inactive = (reason: ColdExitReason, turns = 0): ColdRun => ({
    active: false,
    reason,
    turns,
  });

  /**
   * Their apology ends the stretch before any counting: it is the one
   * thing that lets the persona be warm again on its own terms.
   */
  if (isUserRepair(params.userMessage)) return inactive("user-repair");

  let turns = 0;
  let firstCold = -1;
  let lastColdText: string | null = null;
  let last = -1;
  for (let i = messages.length - 1; i >= 0; i--) {
    const row = messages[i]!;
    if (isSilenceReply(row)) {
      turns += 1;
      if (last < 0) {
        last = i;
        lastColdText = null;
      }
      firstCold = i;
      continue;
    }
    if (!isAssistantReply(row)) continue;
    if (!isColdReply(row)) break;
    turns += 1;
    if (last < 0) {
      last = i;
      lastColdText = normalized(row.content) || null;
    }
    firstCold = i;
  }
  if (turns === 0 || firstCold < 0) return inactive("no-cold-reply");

  /**
   * The opening line is looked for before the newest cold reply, as far
   * back as the start of this cold run plus the window. Searching from
   * the run's start would miss the ordinary case where the reply before
   * the trigger —「在的」— is itself only two characters and therefore
   * counted as cold.
   */
  const windowStart = Math.max(0, firstCold - COLD_TRIGGER_WINDOW);
  let triggerIndex = -1;
  let trigger = "";
  for (let i = last - 1; i >= windowStart; i--) {
    const row = messages[i]!;
    /**
     * An apology is not the line that opened the fight, even though it
     * says one of the same words —「别生气」reads as a trigger and as a
     * repair at once. The repair side wins.
     */
    if (row.role === "user" && !isUserRepair(row.content) && isColdTrigger(row.content)) {
      triggerIndex = i;
      trigger = normalized(row.content);
      break;
    }
  }
  if (triggerIndex < 0) return inactive("no-trigger", turns);

  /**
   * Only the cold replies after the opening line are this stretch. A
   * short greeting from before it is not.
   */
  let stretch = 0;
  for (let i = last; i > triggerIndex; i--) {
    const row = messages[i]!;
    if (isSilenceReply(row)) {
      stretch += 1;
      continue;
    }
    if (!isAssistantReply(row)) continue;
    if (!isColdReply(row)) break;
    stretch += 1;
  }
  turns = Math.max(1, stretch);

  /**
   * Either side can end it. The persona's repair line is the records'
   * usual ending; the user's apology is the other one. Both have to stay
   * ended: the turn straight after an apology can still come out cold —
   * the model is working from a prompt whose mood is still distant — and
   * reading only the newest user message would start the stretch again
   * from that one cold answer.
   */
  for (let i = triggerIndex + 1; i < messages.length; i++) {
    const row = messages[i]!;
    if (row.role === "user" && isUserRepair(row.content)) {
      return inactive("user-repair", turns);
    }
    if (isAssistantReply(row) && isRepairLine(row.content, repairLines)) {
      return inactive("repaired", turns);
    }
  }

  if (turns >= maxTurns) return inactive("cap", turns);
  return { active: true, turns, trigger, lastColdText };
}

/** Punctuation that turns a freeze word into a sentence or a flare（就嗯？). */
const COLD_WORD_PUNCT = /[。！!？?，,、；;：:…~～\s]/;

/** FNV-1a over the transcript's text: the same line always names the same word. */
function stableTextHash(text: string): number {
  let hash = 0x811c9dc5;
  for (const char of text) {
    hash ^= char.codePointAt(0) ?? 0;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

/**
 * The word a cold stretch says on the landmine line itself.
 *
 * The records go cold in one or two characters —「哦」「嗯」「在忙」— and
 * `coldShortLines` is that measurement. The word is chosen by a stable
 * hash of the trigger text, so one landmine always gets the same freeze
 * word and different landmines spread across the measured ones instead of
 * every fight saying the first entry. `coldLines` is what the prompt
 * shows (whole sentences ending in a period), which is why it can only
 * answer here in the rare case where the sentence itself is still short
 * enough; otherwise the caller answers with silence.
 *
 * A measured short line can be a repair line — the real profile kept
 * 「我错了」 among the freeze words. That line ends a stretch instead of
 * opening one: saying it on the landmine turn would make the state
 * machine read the next turn as already repaired. Repair lines are
 * therefore not candidate opening words.
 */
export function coldOpeningLineFor(
  conflict:
    | {
        coldShortLines?: string[] | null;
        coldLines?: string[] | null;
        repairLines?: string[] | null;
      }
    | null
    | undefined,
  triggerText?: string | null,
): string | null {
  if (!conflict) return null;
  const repairLines = conflict.repairLines ?? [];
  const shortWords = (conflict.coldShortLines ?? [])
    .map((raw) => normalized(raw))
    .filter(
      (line) =>
        line.length > 0 &&
        replyLength(line) <= COLD_REPLY_MAX_CHARS &&
        !COLD_WORD_PUNCT.test(line) &&
        !isRepairLine(line, repairLines),
    );
  const words =
    shortWords.length > 0
      ? shortWords
      : (conflict.coldLines ?? [])
          .map((raw) => normalized(raw))
          .filter(
            (line) =>
              line.length > 0 &&
              replyLength(line) <= COLD_REPLY_MAX_CHARS &&
              !isRepairLine(line, repairLines),
          );
  if (words.length === 0) return null;
  const said = normalized(triggerText ?? "");
  const index = said ? stableTextHash(said) % words.length : 0;
  return words[index]!;
}

/**
 * The line a cold turn says, in order of preference.
 *
 * The profile's own measured cold lines come first — they are the
 * persona's words — but only when one to three characters long, because
 * anything longer is a sentence, not a freeze. When the records kept no
 * such line (the miner only keeps lines that end in a period, and a
 * one-character reply does not), the newest cold reply from this very
 * conversation is repeated: the persona already chose that word. No
 * words at all is not a failure — the caller answers with silence.
 */
export function coldLineFor(
  run: Extract<ColdRun, { active: true }>,
  coldLines: string[] = [],
): string | null {
  const measured = coldLines
    .map((line) => normalized(line))
    .filter((line) => line.length > 0 && replyLength(line) <= COLD_REPLY_MAX_CHARS);
  if (measured.length > 0) return measured[run.turns % measured.length]!;
  if (run.lastColdText && replyLength(run.lastColdText) <= COLD_REPLY_MAX_CHARS) {
    return run.lastColdText;
  }
  return null;
}

/**
 * The persona's own repair line, for the turn the cap is reached.
 *
 * The records have the persona apologise first more often than the user
 * does; closing the stretch with one of the measured lines is the way
 * the freeze actually ended.
 */
export function repairLineFor(repairLines: string[] = []): string | null {
  for (const raw of repairLines) {
    const line = normalized(raw);
    if (line) return line;
  }
  return null;
}
