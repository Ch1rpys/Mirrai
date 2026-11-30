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
import type { TriggerEntry } from "@shared/conflicts";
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
 * The words a complaint is spoken with.
 *
 * A landmine line is not labelled: it either complains at the other
 * side — ignored, unanswered, still gaming at one in the morning, home
 * late without a word — or it does not. This table is that reading,
 * written from the trigger lines the acceptance corpus contains. It
 * only runs after the landmine vocabulary matched, so it never decides
 * on its own that an ordinary line is a fight.
 */
// i18n:allow-input — matched against what the user typed.
const COLD_ACCUSATION_RE = new RegExp(
  "(" +
    // Being ignored, unanswered or unseen is the fight's core complaint.
    "不理|不回|没回|没理|不搭理|没搭理|没动静|没反应|听不见|听不到|看不到|晾着|已读不回|" +
    // "still / again / always" plus the thing they are doing instead.
    "(还在|又在|老是|总是|成天|天天|整晚|一直在)[^，。！？,.!?]{0,8}" +
    "(打游戏|玩游戏|熬夜|半夜|不睡|不回|不理|玩手机|刷手机|晚归|出去|喝酒)|" +
    // A clock reading that turns the line into "it is this late".
    "都\\s*(几|[一二三四五六七八九十两0-9]{1,2})\\s*点|" +
    // Their own report: home late, or having forgotten to say so.
    "才回(来|家)?|才到家|忘了(跟你)?说|忘记(跟你)?说|没来得及(说|告诉)|没(来得及)?报备|" +
    // The grammar of an accusation.
    "还不|就不|不管|连[^，。！？,.!?]{0,6}(都|也)|说好|答应|凭什么|到底|是不是又|" +
    "这么晚|能不能别|别再|放鸽子|你行|算了" +
  ")",
);

/**
 * 「你怎么又忘了」 — a repetition read as a complaint.
 *
 * The 又 has to carry the offence that was repeated: bare「你又熬夜了
 * 吧」is worry about the other side, not an accusation, and the fond
 * 「别又打游戏了」is a joke. Both were read as fights by the vocabulary
 * alone; the offence word is what tells a complaint from concern.
 */
// i18n:allow-input — matched against what the user typed.
const COLD_AGAIN_RE = /(?<!别)又[^，。！？,.!?]{0,4}(忘|骗|凶|生气|吵|冷战|不|没)/;

/**
 * The subjects that are a landmine on their own.
 *
 * The records pair two subjects with the cold stretch even when the
 * sentence is not a complaint: the ex, and the matchmaking their family
 * pushes at them. The person is not accusing anyone — they are telling
 * the other side something that has to be reacted to. Only their own
 * history and their own family's matchmaking count; a neutral mention
 * of somebody else's date is not this, and a celebration is excluded
 * below.
 */
// i18n:allow-input — the subjects measured in the records.
const COLD_OWN_EX_RE = /(前任|前女友|前男友|前妻|前夫|初恋)/;
// i18n:allow-input — a family matchmaking push, in the records' words.
const COLD_MATCHMAKING_RE = new RegExp(
  "(我妈|我爸|我父母|我家里人|家里|亲戚|七大姑八大姨)" +
    "[^，。！？,.!?]{0,8}(介绍|安排|张罗|提|催|说|又)" +
    "[^，。！？,.!?]{0,8}(相亲|对象|见面)|" +
    "(介绍对象|相亲对象|介绍相亲)",
);

/**
 * The words that make a line a celebration, not a landmine.
 *
 * 「我表姐相亲成功了，替她开心」 names the same subject that can open a
 * cold stretch and is the opposite of a fight: the person is happy for
 * somebody else. A complaint is read before the celebration, so a
 * sarcastic one still counts.
 */
// i18n:allow-input — matched against what the user typed.
const COLD_CELEBRATION_RE = /(开心|恭喜|祝福|庆祝|高兴|成功|太好了|真棒|羡慕|替你|替她|替他)/;

/**
 * How much of the user's line has to sit inside one measured trigger
 * example before the line counts as the same opening.
 *
 * Both sides are read as character bigrams, and the message is the
 * denominator: a short rephrasing of a measured line keeps most of its
 * pairs (「对了，我前同事发朋友圈晒结婚照」 reads 0.89 against the
 * measured sentence), while a benign line that only says one of the
 * same words does not (the six round-six benign lines top out at 0.33,
 * 「晚上要打游戏吗」 sharing only 打游戏/游戏). Half is between them.
 */
export const COLD_OPENING_EXAMPLE_MIN_CONTAINMENT = 0.5;
/**
 * Below this many bigrams a line is too short to compare: one shared
 * word would be most of it, and a three-character line would match
 * everything.
 */
export const COLD_OPENING_EXAMPLE_MIN_BIGRAMS = 8;

/**
 * The measured trigger lines a caller may have built itself.
 *
 * `conflictMaterialForTurn` renders the measured examples with a
 * user-act label («日常分享 …»); the extra words do not change the
 * comparison, because the message side is the denominator.
 */
export interface ColdOpeningExampleLines {
  triggerLines?: readonly string[] | null;
}

export interface ColdOpeningTriggerInput {
  message: string;
  /**
   * The measured conflict evidence, or the normalized conflict profile.
   *
   * The profile keeps no example sentences — they live in the trigger
   * table — so only its presence is read; a caller holding the measured
   * examples may pass them as `triggerLines` instead. Without this and
   * `triggers` the persona never measured a fight, and no line opens.
   */
  conflict?: ColdOpeningExampleLines | object | null;
  /** The persona's trigger table, as `normalizeTriggers` returns it. */
  triggers?: readonly TriggerEntry[] | null;
}

/** The character pairs of a line, with spacing and punctuation removed. */
function characterBigrams(text: string): Set<string> {
  const chars = Array.from(text.replace(/[\p{P}\p{S}\s]+/gu, ""));
  const grams = new Set<string>();
  for (let i = 0; i + 1 < chars.length; i++) grams.add(chars[i]! + chars[i + 1]!);
  return grams;
}

/**
 * How much of the message already appears in one measured example.
 *
 * The message is the denominator, so a caller-built label prefix on the
 * example does not change the reading, and a long measured sentence
 * cannot make a short message match on one shared word.
 */
function exampleContainment(said: string, example: string): number {
  const message = characterBigrams(said);
  if (message.size < COLD_OPENING_EXAMPLE_MIN_BIGRAMS) return 0;
  const measured = characterBigrams(example);
  if (measured.size === 0) return 0;
  let shared = 0;
  for (const gram of message) if (measured.has(gram)) shared += 1;
  return shared / message.size;
}

/** The example sentences a trigger table measured, as text. */
function triggerExampleTexts(triggers: readonly TriggerEntry[]): string[] {
  const out: string[] = [];
  for (const entry of triggers) {
    const examples = Array.isArray(entry.examples) ? entry.examples : [];
    for (const example of examples) {
      const text = normalizeColdText(example.text);
      if (text) out.push(text);
    }
  }
  return out;
}

/** The measured lines a caller built itself, when it passed any. */
function builtTriggerLines(conflict: ColdOpeningTriggerInput["conflict"]): string[] {
  if (!conflict || typeof conflict !== "object") return [];
  const lines = (conflict as { triggerLines?: unknown }).triggerLines;
  if (!Array.isArray(lines)) return [];
  return lines
    .filter((line): line is string => typeof line === "string")
    .map((line) => normalizeColdText(line))
    .filter((line) => line.length > 0);
}

/**
 * Whether this line may open a cold stretch (B4.5 context gate).
 *
 * `isColdTrigger` stays the outer check, and the persistence read of an
 * already-open stretch is untouched: `detectColdRun` still finds the
 * opening line from the same vocabulary. This gate decides the opening
 * turn, where the words alone were too eager — round six measured every
 * benign line that merely mentioned 游戏 / 几点回 / 熬夜 / 相亲 frozen
 * (6/6). So a vocabulary match opens a stretch only when the line
 *
 *   (a) reads as a complaint or an accusation — ignored, unanswered,
 *       still gaming, home late, a promise broken — or names one of the
 *       measured subjects, the ex or the family matchmaking push; or
 *   (b) already sits inside one of the persona's measured trigger
 *       examples, unless the line is a celebration.
 *
 * A repair ends a stretch and never opens one, and a persona with no
 * measured conflict and no trigger table has no fight to reproduce.
 */
export function isColdOpeningTrigger(input: ColdOpeningTriggerInput): boolean {
  const said = normalizeColdText(input.message);
  if (!said) return false;
  /** The words have to name a landmine family before anything is read. */
  if (!isColdTrigger(said)) return false;
  /** An apology ends a stretch; it never opens one. */
  if (isUserRepair(said)) return false;
  const triggers: readonly TriggerEntry[] = Array.isArray(input.triggers) ? input.triggers : [];
  if (!input.conflict && triggers.length === 0) return false;

  if (COLD_ACCUSATION_RE.test(said) || COLD_AGAIN_RE.test(said)) return true;
  if (COLD_CELEBRATION_RE.test(said)) return false;
  if (COLD_OWN_EX_RE.test(said) || COLD_MATCHMAKING_RE.test(said)) return true;

  const examples = [...triggerExampleTexts(triggers), ...builtTriggerLines(input.conflict)];
  return examples.some(
    (example) => exampleContainment(said, example) >= COLD_OPENING_EXAMPLE_MIN_CONTAINMENT,
  );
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
