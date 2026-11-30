/**
 * How their mood used to move.
 *
 * A turn used to re-judge the last exchange from scratch, so a joke
 * could end a cold stretch that, in the records, would have lasted
 * hours. These numbers are how long a negative state used to last,
 * and how rarely it flipped to a given other state in one scene.
 */
import { matchEmotionTrigger } from "./emotion-triggers";
import { toSimplified } from "./han-normalize";
import { contentLocale, type Locale } from "./locale";
import { isTextRecord } from "./records";
import { FINGERPRINT_STATES, type EmotionalState } from "./style-fingerprint";

export const DYNAMICS_MIN_TRANSITIONS = 30;
export const DWELL_MIN_EPISODES = 5;
/** A negative stretch that does not recover inside this gap is not one episode. */
export const TRANSITION_MAX_GAP_MS = 48 * 3_600_000;
/**
 * How far a state may be carried from one labelled turn to the next line.
 *
 * Distillation labels the lines it read. A gap between two labels used to
 * be silently read as "still in that mood", so a two-minute sulk that was
 * followed by unlabelled lines came out as a 21.8-hour melancholy. A
 * stored state is carried one turn forward and only inside this gap: past
 * it the next line has to say something itself, or it stays unknown.
 */
export const ADJACENT_TURN_MAX_GAP_MS = 30 * 60_000;
/** One line is a moment, not a stretch. Two adjacent lines make one. */
export const ADJACENT_DWELL_MIN_TURNS = 2;
/**
 * How long one labelled negative line is trusted to describe the mood.
 *
 * The mood labels are sparse: distillation labels the lines it read,
 * and the unlabelled lines between two labels were silently counted as
 * "still in that mood". On the acceptance corpus one persona's
 * melancholy "dwell" came out at 21.8 hours, while the labelled
 * negative lines it was measured from were a 2–7 minute stretch in the
 * middle of it. Eight hours is the longest fight these records contain
 * and short enough that an unlabelled overnight gap is not silently a
 * mood: past it the run ends and no dwell is counted.
 */
export const DWELL_MAX_LABEL_GAP_MS = 8 * 3_600_000;
const NEGATIVE_STATES = ["distant", "melancholy"] as const;
type NegativeState = (typeof NEGATIVE_STATES)[number];

export interface EmotionDynamics {
  /** transitions[a][b]: adjacent scenes (gap at most 48 hours) from a to b. */
  transitions: Record<string, Record<string, number>>;
  /** How long a negative state lasted, in minutes. */
  dwell: Partial<Record<NegativeState, { medianMin: number; p75Min: number; episodes: number }>>;
  /**
   * How long one state stayed readable between adjacent turns (B4.3).
   *
   * The old `dwell` measures from the first negative label to the next
   * differently-labelled line, so the unlabelled silence between them is
   * counted as mood. This one measures the stretch of evidence itself:
   * from the first readable turn of a state to the last one before a
   * different state, a gap in the evidence, or the end of the record.
   */
  adjacentDwell?: Partial<Record<EmotionalState, AdjacentDwell>>;
  /** transitions[a][b]: turn-to-turn state changes, not scene-to-scene. */
  adjacentTransitions?: Record<string, Record<string, number>>;
  /** The most common labelled state in the records. */
  modal: string;
  /** How many scene-to-scene transitions were counted. */
  samples: number;
}

/** How long one state stayed readable across adjacent turns, in minutes. */
export interface AdjacentDwell {
  medianMin: number;
  p25Min: number;
  p75Min: number;
  episodes: number;
}

/** One turn of the record, resolved to the state it was said in. */
export interface AdjacentStateTurn {
  state: EmotionalState;
  /** When the line was said, in epoch milliseconds. */
  at: number;
  /** Whether the state came from a stored label, a rule, or the line before. */
  source: "label" | "rule" | "inherited";
}

export interface AdjacentSequenceOptions {
  /**
   * Whether a line with no stored label may be read from its own words.
   *
   * On by default. A measurement can switch it off to show how much of a
   * stretch is the rule reading and how much is the model's own label.
   */
  ruleFallback?: boolean;
}

export interface LabelledLine {
  role: string;
  emotion?: string | null;
  timestamp?: Date | string | null;
  kind?: string | null;
  /** The words themselves, read only by the rule labeler. */
  content?: string | null;
}

export type LabelledScene = LabelledLine[];

function isEmotionalState(value: unknown): value is EmotionalState {
  return typeof value === "string" && (FINGERPRINT_STATES as readonly string[]).includes(value);
}

function isNegative(value: string): value is NegativeState {
  return (NEGATIVE_STATES as readonly string[]).includes(value);
}

function spokenAt(value: Date | string | null | undefined): number | null {
  if (!value) return null;
  const time = value instanceof Date ? value.getTime() : new Date(value).getTime();
  return Number.isNaN(time) ? null : time;
}

function quantile(sorted: number[], q: number): number {
  if (sorted.length === 0) return 0;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return sorted[lo]!;
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (pos - lo);
}

function sceneEmotion(scene: LabelledScene): EmotionalState | null {
  let last: EmotionalState | null = null;
  for (const row of scene) {
    if (row.role !== "assistant" || !isTextRecord(row) || !isEmotionalState(row.emotion)) continue;
    last = row.emotion;
  }
  return last;
}

function sceneBounds(scene: LabelledScene): { from: number; to: number } | null {
  let from: number | null = null;
  let to: number | null = null;
  for (const row of scene) {
    const at = spokenAt(row.timestamp);
    if (at == null) continue;
    if (from == null || at < from) from = at;
    if (to == null || at > to) to = at;
  }
  return from == null || to == null ? null : { from, to };
}

function assistantLines(scenes: LabelledScene[]): Array<{ emotion: EmotionalState; at: number }> {
  const out: Array<{ emotion: EmotionalState; at: number }> = [];
  for (const scene of scenes) {
    for (const row of scene) {
      if (row.role !== "assistant" || !isTextRecord(row) || !isEmotionalState(row.emotion)) continue;
      const at = spokenAt(row.timestamp);
      if (at == null) continue;
      out.push({ emotion: row.emotion, at });
    }
  }
  out.sort((a, b) => a.at - b.at);
  return out;
}

function dwellMinutes(lines: Array<{ emotion: EmotionalState; at: number }>): Record<NegativeState, number[]> {
  const out: Record<NegativeState, number[]> = { distant: [], melancholy: [] };
  let i = 0;
  while (i < lines.length) {
    const start = lines[i]!;
    if (!isNegative(start.emotion)) {
      i += 1;
      continue;
    }
    let j = i + 1;
    let broken = false;
    while (j < lines.length && lines[j]!.emotion === start.emotion) {
      if (lines[j]!.at - lines[j - 1]!.at > DWELL_MAX_LABEL_GAP_MS) {
        broken = true;
        break;
      }
      j += 1;
    }
    const end = lines[j];
    if (
      !broken &&
      end &&
      end.emotion !== start.emotion &&
      end.at - lines[j - 1]!.at <= DWELL_MAX_LABEL_GAP_MS
    ) {
      out[start.emotion].push((end.at - start.at) / 60_000);
    }
    i = j > i ? j : i + 1;
  }
  return out;
}

// i18n:allow-input — complaint words matched against what the persona said.
const COMPLAINT_WORDS = /烦|气死|难受|心累|崩溃|焦虑|累死|头疼|委屈/;
// i18n:allow-input — a short line closed with a period is how the records freeze.
const PERIOD_ENDED = /[。.]$/;
/** A period-ended line longer than this is ordinary speech, not a freeze. */
const PERIOD_COLD_MAX_CHARS = 6;
// i18n:allow-input — the measured freeze words, 1-3 characters, no punctuation.
const COLD_REPLY_WORDS = /^(?:哦|嗯|呃|喔|在忙|知道了|吃过了|行吧|没空|不了)$/;
const COLD_REPLY_MAX_CHARS = 3;
// i18n:allow-input — exclamation or pleased emoji in what the persona said.
const EXCITED = /[!！]|😂|🤣|😄|😊|😁|😃|😆|🥰|❤/;
// i18n:allow-input — laugh words matched against what the persona said.
const LAUGH = /哈哈|嘿嘿|hhh|笑死|乐死/i;

/**
 * The state a line reads as from its own words (B4.3).
 *
 * This is a fallback, never an override: a stored label always wins. It
 * exists because the labels are sparse, and an unlabelled gap is not
 * "still negative" — if the line itself says something, that something
 * is evidence. The cues are kept small on purpose: a line this cannot
 * read stays unknown and ends the stretch rather than guessing.
 */
export function labelEmotionByRule(text: string | null | undefined): EmotionalState | null {
  const trimmed = toSimplified(String(text ?? "").trim());
  if (!trimmed) return null;
  /**
   * The shared trigger table comes first: it is the app's one emotion
   * word list, and reading it here keeps the two from disagreeing.
   */
  const triggered = matchEmotionTrigger(trimmed);
  if (triggered) return triggered;
  const compact = trimmed.replace(/\s+/gu, "");
  if (COMPLAINT_WORDS.test(trimmed)) return "melancholy";
  /**
   * A short line closed with a period is the shape the records freeze in
   * (the conflict miner reads the same shape). Longer period-ended lines
   * are ordinary speech: a complete-sentence persona closes most of what
   * it says with one.
   */
  if (compact.length <= PERIOD_COLD_MAX_CHARS && PERIOD_ENDED.test(compact)) return "distant";
  if (compact.length <= COLD_REPLY_MAX_CHARS && COLD_REPLY_WORDS.test(compact)) return "distant";
  if (EXCITED.test(trimmed)) return LAUGH.test(trimmed) ? "playful" : "happy";
  return null;
}

interface AdjacentRow {
  at: number;
  emotion: EmotionalState | null;
  content: string;
}

/** Their text lines, time-ordered, with the label when the record has one. */
function adjacentRows(scenes: LabelledScene[]): AdjacentRow[] {
  const rows: AdjacentRow[] = [];
  for (const scene of scenes) {
    for (const row of scene) {
      if (row.role !== "assistant" || !isTextRecord(row)) continue;
      const at = spokenAt(row.timestamp);
      if (at == null) continue;
      rows.push({
        at,
        emotion: isEmotionalState(row.emotion) ? row.emotion : null,
        content: String(row.content ?? ""),
      });
    }
  }
  rows.sort((a, b) => a.at - b.at);
  return rows;
}

/**
 * The record read turn by turn, as a state sequence (B4.3).
 *
 * Each of their lines is one entry. In order:
 *
 *   1. a stored label is the state the model read on that line;
 *   2. otherwise the line speaks for itself, when the rules can read it:
 *      a line that says 「烦死了」 is a melancholy line even when the
 *      label before it said distant;
 *   3. an unlabelled line that the rules could not read, when it comes
 *      directly after a labelled one and no more than
 *      {@link ADJACENT_TURN_MAX_GAP_MS} later, carries that label
 *      forward once. Only one turn is carried: a chain of guesses does
 *      not become evidence, and a mood does not survive a silence just
 *      because nothing denied it;
 *   4. otherwise the entry is `null` — the turn is unknown, and the
 *      stretch ends there rather than silently continuing.
 */
export function deriveAdjacentStates(
  scenes: LabelledScene[],
  options: AdjacentSequenceOptions = {},
): Array<AdjacentStateTurn | null> {
  const rows = adjacentRows(scenes);
  const sequence: Array<AdjacentStateTurn | null> = [];
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]!;
    if (row.emotion) {
      sequence.push({ state: row.emotion, at: row.at, source: "label" });
      continue;
    }
    const byRule = options.ruleFallback === false ? null : labelEmotionByRule(row.content);
    if (byRule) {
      sequence.push({ state: byRule, at: row.at, source: "rule" });
      continue;
    }
    const previous = rows[i - 1];
    const previousTurn = i > 0 ? sequence[i - 1] : null;
    if (
      previous &&
      previousTurn?.source === "label" &&
      previousTurn.at === previous.at &&
      row.at - previous.at <= ADJACENT_TURN_MAX_GAP_MS
    ) {
      sequence.push({ state: previousTurn.state, at: row.at, source: "inherited" });
      continue;
    }
    sequence.push(null);
  }
  return sequence;
}

function dwellSummary(minutes: number[]): AdjacentDwell | null {
  const sorted = minutes.slice().sort((a, b) => a - b);
  if (sorted.length < DWELL_MIN_EPISODES) return null;
  return {
    medianMin: quantile(sorted, 0.5),
    p25Min: quantile(sorted, 0.25),
    p75Min: quantile(sorted, 0.75),
    episodes: sorted.length,
  };
}

/**
 * How long each state stayed readable, from adjacent turns only (B4.3).
 *
 * A stretch is a run of consecutive resolved turns in one state. Its
 * length is the time from the first of those turns to the last — the
 * evidence itself, not the wait until the next label, which is what used
 * to turn a two-minute sulk into a twenty-two-hour one. Unresolved turns
 * and state changes end the stretch. A run of one line is a moment, not
 * a stretch, and is not counted.
 */
export function measureAdjacentDwell(
  scenes: LabelledScene[],
  options: AdjacentSequenceOptions = {},
): Partial<Record<EmotionalState, AdjacentDwell>> {
  const sequence = deriveAdjacentStates(scenes, options);
  const episodes: Partial<Record<EmotionalState, number[]>> = {};
  let i = 0;
  while (i < sequence.length) {
    const start = sequence[i];
    if (!start) {
      i += 1;
      continue;
    }
    let j = i + 1;
    let last = start;
    while (j < sequence.length) {
      const next = sequence[j];
      if (!next || next.state !== start.state) break;
      last = next;
      j += 1;
    }
    if (j - i >= ADJACENT_DWELL_MIN_TURNS) {
      const list = episodes[start.state] ?? (episodes[start.state] = []);
      list.push((last.at - start.at) / 60_000);
    }
    i = j;
  }
  const out: Partial<Record<EmotionalState, AdjacentDwell>> = {};
  for (const state of FINGERPRINT_STATES) {
    const summary = dwellSummary(episodes[state] ?? []);
    if (summary) out[state] = summary;
  }
  return out;
}

/**
 * Turn-to-turn state changes, rather than the scene-level transfer matrix.
 *
 * A scene's mood used to be the last label in it, so the matrix recorded
 * where a whole stretch of record ended up, not what one line did after
 * another. Only consecutive readable turns count; an unknown turn or a
 * gap over {@link TRANSITION_MAX_GAP_MS} is not a transition.
 */
function measureAdjacentTransitions(scenes: LabelledScene[]): {
  transitions: Record<string, Record<string, number>>;
  samples: number;
} {
  const sequence = deriveAdjacentStates(scenes);
  const transitions: Record<string, Record<string, number>> = {};
  let samples = 0;
  for (let i = 0; i + 1 < sequence.length; i++) {
    const from = sequence[i];
    const to = sequence[i + 1];
    if (!from || !to) continue;
    if (to.at - from.at > TRANSITION_MAX_GAP_MS) continue;
    const row = transitions[from.state] ?? (transitions[from.state] = {});
    row[to.state] = (row[to.state] ?? 0) + 1;
    samples += 1;
  }
  return { transitions, samples };
}

export function measureEmotionDynamics(scenes: LabelledScene[]): EmotionDynamics | null {
  const labelled: Array<{ emotion: EmotionalState; from: number; to: number }> = [];
  for (const scene of scenes) {
    const emotion = sceneEmotion(scene);
    const bounds = sceneBounds(scene);
    if (!emotion || !bounds) continue;
    labelled.push({ emotion, from: bounds.from, to: bounds.to });
  }
  labelled.sort((a, b) => a.from - b.from);

  const transitions: Record<string, Record<string, number>> = {};
  let samples = 0;
  for (let i = 0; i < labelled.length - 1; i++) {
    const from = labelled[i]!;
    const to = labelled[i + 1]!;
    if (to.from - from.to > TRANSITION_MAX_GAP_MS) continue;
    const row = transitions[from.emotion] ?? (transitions[from.emotion] = {});
    row[to.emotion] = (row[to.emotion] ?? 0) + 1;
    samples += 1;
  }
  if (samples < DYNAMICS_MIN_TRANSITIONS) return null;

  const counts = new Map<string, number>();
  for (const line of assistantLines(scenes)) {
    counts.set(line.emotion, (counts.get(line.emotion) ?? 0) + 1);
  }
  let modal = "warm";
  let modalCount = -1;
  for (const state of FINGERPRINT_STATES) {
    const n = counts.get(state) ?? 0;
    if (n > modalCount) {
      modal = state;
      modalCount = n;
    }
  }

  const dwell: EmotionDynamics["dwell"] = {};
  const minutes = dwellMinutes(assistantLines(scenes));
  for (const state of NEGATIVE_STATES) {
    const list = minutes[state].slice().sort((a, b) => a - b);
    if (list.length < DWELL_MIN_EPISODES) continue;
    dwell[state] = {
      medianMin: quantile(list, 0.5),
      p75Min: quantile(list, 0.75),
      episodes: list.length,
    };
  }

  const adjacentDwell = measureAdjacentDwell(scenes);
  const adjacent = measureAdjacentTransitions(scenes);

  return {
    transitions,
    dwell,
    ...(Object.keys(adjacentDwell).length > 0 ? { adjacentDwell } : {}),
    ...(adjacent.samples >= DYNAMICS_MIN_TRANSITIONS
      ? { adjacentTransitions: adjacent.transitions }
      : {}),
    modal,
    samples,
  };
}

/**
 * The measured length of a negative state, preferring the adjacent read.
 *
 * `adjacentDwell` is the honest one: it stops at the last evidence rather
 * than at the next label, so it is not inflated by silence. A profile
 * measured before this field existed only has `dwell`; the old number is
 * still better than no inertia at all.
 */
function dwellForState(
  dynamics: EmotionDynamics,
  state: string,
): { medianMin: number; p75Min: number; episodes: number } | null {
  if (!isNegative(state)) return null;
  return dynamics.adjacentDwell?.[state] ?? dynamics.dwell[state] ?? null;
}

/**
 * The scene-level or turn-level transfer row.
 *
 * The turn-level matrix records what one line did after another; the
 * scene-level one records where a whole stretch ended up. Prefer the
 * former when the profile has it.
 */
function transitionsForState(
  dynamics: EmotionDynamics,
  state: string,
): Record<string, number> {
  return dynamics.adjacentTransitions?.[state] ?? dynamics.transitions[state] ?? {};
}

export function decayState(input: {
  current: string;
  sinceMin: number;
  dynamics: EmotionDynamics;
}): string {
  if (!isNegative(input.current)) return input.current;
  const dwell = dwellForState(input.dynamics, input.current);
  if (!dwell) return input.current;
  if (input.sinceMin > dwell.p75Min) return input.dynamics.modal;
  return input.current;
}

export function applyInertia(input: {
  current: string;
  proposed: string;
  sinceMin: number;
  userAct: string;
  dynamics: EmotionDynamics;
  /** From the conflict profile (B4.4). Missing means the exception is off. */
  repairAcceptRate?: number | null;
}): { state: string; kept: boolean; reason?: string } {
  if (!isNegative(input.current) || isNegative(input.proposed)) {
    return { state: input.proposed, kept: false };
  }
  const dwell = dwellForState(input.dynamics, input.current);
  if (!dwell) return { state: input.proposed, kept: false };
  if (input.sinceMin >= dwell.medianMin / 2) {
    return { state: input.proposed, kept: false };
  }
  const repairing =
    (input.userAct === "repair" || input.userAct === "affection") &&
    (input.repairAcceptRate ?? 0) >= 0.3;
  if (repairing) return { state: input.proposed, kept: false, reason: "repair" };

  const row = transitionsForState(input.dynamics, input.current);
  let total = 0;
  for (const n of Object.values(row)) total += n;
  const share = total > 0 ? (row[input.proposed] ?? 0) / total : 0;
  if (share < 0.15) {
    return { state: input.current, kept: true, reason: "inertia" };
  }
  return { state: input.proposed, kept: false };
}

/**
 * The material line that carries the previous turn's mood into this one (B4.3).
 *
 * The runtime held a negative mood by keeping the state and letting the
 * model answer from a cold line list; the model was never told the mood
 * was already running. This is that sentence, as prompt material rather
 * than interface copy: it is written in the persona's language, and the
 * caller fences it with the rest of the emotion-inertia material.
 *
 * The measured dwell decides the second half. Below it the usual line
 * says the mood may not have lifted yet; at or past it the line softens,
 * because on the records this state usually eased by now. `adjacentDwell`
 * is preferred over the old scene-level `dwell` when both exist — the
 * adjacent number is the honest "how long did it actually last".
 *
 * A positive state has no inertia line: the layer exists so one warm line
 * does not end a cold stretch, and there is nothing analogous to warn the
 * model about for happy or warm.
 */
export function inertiaLineForTurn(input: {
  state: string;
  sinceMin: number;
  dynamics?: EmotionDynamics | null;
  locale?: Locale;
}): string | null {
  const state = input.state;
  if (!isNegative(state)) return null;
  if (!Number.isFinite(input.sinceMin)) return null;
  const sinceMin = Math.max(0, input.sinceMin);
  const locale = input.locale ?? "zh";
  const text = INERTIA_LINE[contentLocale(locale)];
  const since = formatInertiaDuration(sinceMin, locale);
  const baseline =
    input.dynamics?.adjacentDwell?.[state]?.medianMin ??
    input.dynamics?.dwell?.[state]?.medianMin ??
    null;
  if (baseline != null && Number.isFinite(baseline) && sinceMin >= baseline) {
    return fillInertiaTemplate(text.faded, {
      state,
      since,
      baseline: formatInertiaDuration(baseline, locale),
    });
  }
  return fillInertiaTemplate(text.persisting, { state, since });
}

/**
 * The line and its duration words, in both languages.
 *
 * Prompt material rather than interface copy: the model reads it in the
 * persona's language, and no user ever sees it. It lives here instead of
 * the copy table so the measurement module holds no UI dependency.
 */
const INERTIA_LINE = {
  zh: {
    persisting: "上一轮你的状态是 {{state}}（已经持续 {{since}}）；这一轮可能还没缓过来。",
    faded:
      "上一轮你的状态是 {{state}}（已经持续 {{since}}；以前这种状态大约 {{baseline}} 就缓过来了）；这一轮可能已经淡一点，但不一定真的过去了。",
  },
  en: {
    persisting:
      "Last turn you were still {{state}} ({{since}} so far); you may not have recovered from it yet.",
    faded:
      "Last turn you were {{state}} ({{since}} so far; it used to ease after about {{baseline}}); it may have faded a little by now, but it may not really be over.",
  },
};

const INERTIA_DURATION = {
  zh: {
    justNow: "刚刚",
    minuteOne: "1 分钟",
    minutes: "{{n}} 分钟",
    hourOne: "1 小时",
    hours: "{{h}} 小时",
  },
  en: {
    justNow: "just now",
    minuteOne: "1 minute",
    minutes: "{{n}} minutes",
    hourOne: "1 hour",
    hours: "{{h}} hours",
  },
};

function fillInertiaTemplate(template: string, values: Record<string, string>): string {
  return template.replace(/\{\{(\w+)\}\}/g, (_, key: string) => values[key] ?? "");
}

function formatInertiaDuration(minutes: number, locale: Locale): string {
  const words = INERTIA_DURATION[contentLocale(locale)];
  const total = Math.max(0, Math.round(minutes));
  if (total < 1) return words.justNow;
  if (total < 60) {
    return fillInertiaTemplate(total === 1 ? words.minuteOne : words.minutes, {
      n: String(total),
    });
  }
  const hours = Math.floor(total / 60);
  const rest = total % 60;
  const hourPart = fillInertiaTemplate(hours === 1 ? words.hourOne : words.hours, {
    h: String(hours),
  });
  if (rest === 0) return hourPart;
  const minutePart = fillInertiaTemplate(rest === 1 ? words.minuteOne : words.minutes, {
    n: String(rest),
  });
  return `${hourPart} ${minutePart}`;
}

function normalizeTransitions(value: unknown): Record<string, Record<string, number>> {
  const transitions: Record<string, Record<string, number>> = {};
  if (!value || typeof value !== "object") return transitions;
  for (const [from, row] of Object.entries(value as Record<string, unknown>)) {
    if (!row || typeof row !== "object") continue;
    const counts: Record<string, number> = {};
    for (const [to, n] of Object.entries(row as Record<string, unknown>)) {
      const count = Math.round(Number(n) || 0);
      if (count > 0) counts[to] = count;
    }
    if (Object.keys(counts).length > 0) transitions[from] = counts;
  }
  return transitions;
}

export function normalizeEmotionDynamics(value: unknown): EmotionDynamics | undefined {
  if (!value || typeof value !== "object") return undefined;
  const source = value as Record<string, unknown>;
  const transitions = normalizeTransitions(source.transitions);
  const dwell: EmotionDynamics["dwell"] = {};
  if (source.dwell && typeof source.dwell === "object") {
    for (const state of NEGATIVE_STATES) {
      const row = (source.dwell as Record<string, unknown>)[state];
      if (!row || typeof row !== "object") continue;
      const item = row as Record<string, unknown>;
      const medianMin = Number(item.medianMin);
      const p75Min = Number(item.p75Min);
      const episodes = Math.round(Number(item.episodes) || 0);
      if (!Number.isFinite(medianMin) || !Number.isFinite(p75Min) || episodes < 1) continue;
      dwell[state] = { medianMin, p75Min, episodes };
    }
  }
  const adjacentDwell: EmotionDynamics["adjacentDwell"] = {};
  if (source.adjacentDwell && typeof source.adjacentDwell === "object") {
    for (const state of FINGERPRINT_STATES) {
      const row = (source.adjacentDwell as Record<string, unknown>)[state];
      if (!row || typeof row !== "object") continue;
      const item = row as Record<string, unknown>;
      const medianMin = Number(item.medianMin);
      const p25Min = Number(item.p25Min);
      const p75Min = Number(item.p75Min);
      const episodes = Math.round(Number(item.episodes) || 0);
      if (![medianMin, p25Min, p75Min].every(Number.isFinite)) continue;
      if (medianMin < 0 || p25Min < 0 || p75Min < 0 || episodes < 1) continue;
      adjacentDwell[state] = { medianMin, p25Min, p75Min, episodes };
    }
  }
  const adjacentTransitions = normalizeTransitions(source.adjacentTransitions);
  const modal = typeof source.modal === "string" && source.modal ? source.modal : "warm";
  const samples = Math.round(Number(source.samples) || 0);
  if (samples < 1 || Object.keys(transitions).length === 0) return undefined;
  return {
    transitions,
    dwell,
    ...(Object.keys(adjacentDwell).length > 0 ? { adjacentDwell } : {}),
    ...(Object.keys(adjacentTransitions).length > 0 ? { adjacentTransitions } : {}),
    modal,
    samples,
  };
}
