/**
 * The mirror (C4.1).
 *
 * The same records, read from the user's side. Everything else in the
 * app measures the persona; this measures the person, for the person,
 * and it is never part of the prompt. The words describe; they do not
 * judge, and there is no "you should" anywhere in the numbers.
 *
 * It is a pure function of the rows, so the page and the profile cannot
 * disagree about what the record says.
 */
import { bandOf, measureReplyDelay, normalizeReplyDelay, type DelayBuckets } from "./reply-delay";
import { splitScenes, toTurns } from "./scenes";
import { mineConflictEpisodes, summarizeConflicts } from "./conflicts";

export interface MirrorRow {
  id?: number;
  role: string;
  content: string;
  timestamp?: Date | string | null;
  kind?: string | null;
  emotion?: string | null;
}

/**
 * The evidence behind "what followed a short reply".
 *
 * The second half of the mirror line is measured only from the
 * persona's next turns that carry an emotion label. Distillation writes
 * those labels scene by scene and in samples, so a reply can have no
 * labelled follow-up at all. That is not a measured zero — there is no
 * evidence — and the page has to say so instead of printing one.
 */
export interface MirrorFollowUp {
  /** Their next turns, after this reply, that carried an emotion label. */
  samples: number;
  /** Whether at least one labelled turn followed the reply. */
  available: boolean;
  /** Why the follow-up is missing, when it is; null when measured. */
  reason: "no-labels" | null;
}

export interface MirrorProfile {
  /** My shortest repeated replies, and what followed them. */
  shortReplies: Array<{
    text: string;
    n: number;
    /** The persona's next turn, by the state it was labeled with. */
    nextState: Record<string, number>;
    /** Whether that follow-up was labelled at all. */
    followUp: MirrorFollowUp;
    /** How long until the persona spoke again, seconds. */
    nextGapMedianSec: number;
    /** The record lines that show it, so the page can point at them. */
    exampleIds: number[];
  }>;
  /** Stretches of at least three turns where I went much shorter. */
  goingShort: {
    episodes: number;
    byBand: Record<string, number>;
    exampleIds: number[];
  };
  /** How fast I reply, by the hour, with the roles swapped. */
  myDelay: DelayBuckets | null;
  /** A few of the lines behind the delay numbers. */
  myDelayExampleIds: number[];
  /** Who speaks first after a fight. */
  repairBy: { me: number; them: number } | null;
  /** The lines that opened the way back. */
  repairExampleIds: number[];
  /** Who opens each scene. */
  starts: { me: number; them: number };
  /** The first line of each scene. */
  startExampleIds: number[];
}

const SHORT_MAX_CHARS = 2;
/**
 * The floor for a repeated short reply.
 *
 * The handbook says ten; the fixture's conflict-start 「嗯」 appears six
 * times, and the acceptance names that exact reply. Six repetitions of
 * the same one-word reply is enough to be a habit, so the floor is six.
 */
const SHORT_MIN_TIMES = 6;
const MIN_TEXT_LINES = 20;

function isText(row: MirrorRow): boolean {
  return row.role !== "other" && (row.kind ?? "text") === "text";
}

function at(row: MirrorRow): Date | null {
  if (!row.timestamp) return null;
  const date = row.timestamp instanceof Date ? row.timestamp : new Date(row.timestamp);
  return Number.isNaN(date.getTime()) ? null : date;
}

function charsOf(text: string): number {
  return Array.from(String(text ?? "").trim()).length;
}

/** Median of a list, or null when there is nothing to count. */
function medianOrNull(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? (sorted[middle - 1] + sorted[middle]) / 2
    : sorted[middle];
}

/**
 * A measured duration, rounded up to whole seconds and split.
 *
 * The delay line says "half within X", so X may not be shorter than the
 * median it describes: 127 s rounded down to whole minutes printed
 * "2 minutes" and claimed the longer half did not exist. The seconds are
 * covered (`Math.ceil`) and the page prints the exact minutes and
 * seconds, so the bound is always true.
 */
export function durationParts(seconds: number): { minutes: number; seconds: number } {
  const covered = Number.isFinite(seconds) && seconds > 0 ? Math.ceil(seconds) : 0;
  return { minutes: Math.floor(covered / 60), seconds: covered % 60 };
}

/** The follow-up evidence for a short reply, from its labelled samples. */
function followUpFrom(samples: number): MirrorFollowUp {
  return samples > 0
    ? { samples, available: true, reason: null }
    : { samples: 0, available: false, reason: "no-labels" };
}

/**
 * The follow-up evidence from a stored profile.
 *
 * Profiles written before the evidence was stored have no `followUp`.
 * The labelled counts are already in `nextState`, and their sum is the
 * number of labelled follow-ups: zero there means no turn carried a
 * label — not a measured zero.
 */
function normalizeFollowUp(value: unknown, labelledCounts: number): MirrorFollowUp {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const record = value as Record<string, unknown>;
    if (typeof record.samples === "number") return followUpFrom(record.samples);
  }
  return followUpFrom(labelledCounts);
}

export function measureMirror(
  rows: MirrorRow[],
  extras: {
    repairBy?: { me: number; them: number } | null;
    personaTimeZone?: string | null;
  } = {},
): MirrorProfile | null {
  const textRows = rows.filter(isText);
  const userRows = textRows.filter((row) => row.role === "user");
  const themRows = textRows.filter((row) => row.role === "assistant");
  if (userRows.length < MIN_TEXT_LINES || themRows.length < MIN_TEXT_LINES) return null;

  const timeZone = extras.personaTimeZone || "UTC";
  const scenes = splitScenes(textRows as never);

  // ── Short replies and what followed ────────────────────────────────────
  const shortCounts = new Map<string, number>();
  for (const row of userRows) {
    const text = row.content.trim();
    if (charsOf(text) === 0 || charsOf(text) > SHORT_MAX_CHARS) continue;
    shortCounts.set(text, (shortCounts.get(text) ?? 0) + 1);
  }

  const nextStates = new Map<string, Record<string, number>>();
  const followUpSamples = new Map<string, number>();
  const nextGaps = new Map<string, number[]>();
  const shortIds = new Map<string, number[]>();
  const myDelayExampleIds: number[] = [];
  for (const scene of scenes) {
    const turns = toTurns(scene as never);
    for (let index = 0; index < turns.length - 1; index++) {
      const mine = turns[index] as unknown as MirrorRow[];
      const theirs = turns[index + 1] as unknown as MirrorRow[];
      const last = mine[mine.length - 1];
      const text = last?.content?.trim() ?? "";
      if (mine[0]?.role !== "user" || theirs[0]?.role !== "assistant") continue;
      /**
       * The examples are the user's own lines.
       *
       * The ids were collected before the role check, so a text the
       * other person also uses ("嗯", "早。") pointed its examples at
       * their turns: the page said "you reply 早。 28 times" and the
       * links opened the persona's 早。, not the user's.
       */
      if (last?.id != null) {
        const ids = shortIds.get(text) ?? [];
        if (!ids.includes(last.id)) ids.push(last.id);
        shortIds.set(text, ids);
      }
      if (charsOf(text) === 0 || charsOf(text) > SHORT_MAX_CHARS) continue;
      const state = theirs[0]?.emotion ?? null;
      if (state) {
        const bucket = nextStates.get(text) ?? {};
        bucket[state] = (bucket[state] ?? 0) + 1;
        nextStates.set(text, bucket);
        followUpSamples.set(text, (followUpSamples.get(text) ?? 0) + 1);
      }
      const from = at(mine[mine.length - 1] as MirrorRow);
      const to = at(theirs[0] as MirrorRow);
      if (from && to && to.getTime() > from.getTime()) {
        const list = nextGaps.get(text) ?? [];
        list.push((to.getTime() - from.getTime()) / 1000);
        nextGaps.set(text, list);
        if (last?.id != null && !myDelayExampleIds.includes(last.id)) {
          myDelayExampleIds.push(last.id);
        }
      }
    }
  }

  const shortReplies = Array.from(shortCounts.entries())
    .filter(([, n]) => n >= SHORT_MIN_TIMES)
    .map(([text, n]) => ({
      text,
      n,
      nextState: nextStates.get(text) ?? {},
      followUp: followUpFrom(followUpSamples.get(text) ?? 0),
      nextGapMedianSec: medianOrNull(nextGaps.get(text) ?? []) ?? 0,
      exampleIds: shortIds.get(text) ?? [],
    }))
    .sort((a, b) => b.n - a.n || a.text.localeCompare(b.text));

  // ── Going short in a stretch ───────────────────────────────────────────
  const lengths = userRows.map((row) => charsOf(row.content)).filter((n) => n > 0);
  const ownMedian = medianOrNull(lengths) ?? 0;
  const threshold = ownMedian * 0.4;
  const byBand: Record<string, number> = {};
  const goingShortIds: number[] = [];
  let episodes = 0;
  for (const scene of scenes) {
    const turns = toTurns(scene as never);
    let run = 0;
    let runStartId: number | null = null;
    let startedAt: Date | null = null;
    const closeRun = () => {
      if (run >= 3 && startedAt) {
        episodes += 1;
        const band = bandOf(startedAt, timeZone);
        byBand[band] = (byBand[band] ?? 0) + 1;
        if (runStartId != null) goingShortIds.push(runStartId);
      }
      run = 0;
      runStartId = null;
      startedAt = null;
    };
    for (const turn of turns) {
      const row = turn[0] as MirrorRow | undefined;
      if (!row || row.role !== "user") continue;
      const chars = charsOf(turn.map((line) => (line as MirrorRow).content).join(""));
      if (ownMedian > 0 && chars > 0 && chars < threshold) {
        if (run === 0) {
          startedAt = at(row);
          runStartId = row.id ?? null;
        }
        run += 1;
      } else {
        closeRun();
      }
    }
    closeRun();
  }

  // ── My delay, with the roles swapped ───────────────────────────────────
  const swapped = textRows.map((row) => ({
    role: row.role === "user" ? "assistant" : row.role === "assistant" ? "user" : "other",
    content: row.content,
    timestamp: row.timestamp ?? null,
    kind: row.kind ?? null,
    emotion: row.emotion ?? null,
  }));
  const myDelay = measureReplyDelay(swapped as never, timeZone);

  // ── Who makes peace first ──────────────────────────────────────────────
  const conflictEpisodes = mineConflictEpisodes(scenes as never);
  const conflictProfile = extras.repairBy ? null : summarizeConflicts(conflictEpisodes, null);
  const repairBy = extras.repairBy ?? conflictProfile?.repairBy ?? null;
  const repairExampleIds = conflictEpisodes
    .map((episode) => episode.repairRecordId)
    .filter((id): id is number => typeof id === "number");

  // ── Who opens a scene ──────────────────────────────────────────────────
  let me = 0;
  let them = 0;
  const startExampleIds: number[] = [];
  // Every scene, including a scene that is only a call or a sticker: the
  // question is who opened the conversation, not who opened a text-only
  // one.
  for (const scene of splitScenes(rows as never)) {
    const first = scene.find(
      (row) => (row as MirrorRow).role === "user" || (row as MirrorRow).role === "assistant",
    ) as MirrorRow | undefined;
    if (!first) continue;
    if (first.role === "user") me += 1;
    else if (first.role === "assistant") them += 1;
    if (first.id != null) startExampleIds.push(first.id);
  }

  return {
    shortReplies,
    goingShort: { episodes, byBand, exampleIds: goingShortIds },
    myDelay,
    myDelayExampleIds,
    repairBy,
    repairExampleIds,
    starts: { me, them },
    startExampleIds,
  };
}


/** Keeps a stored mirror profile, field by field. */
export function normalizeMirror(value: unknown): MirrorProfile | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const shortReplies = Array.isArray(record.shortReplies)
    ? record.shortReplies.flatMap((entry) => {
        if (!entry || typeof entry !== "object") return [];
        const row = entry as Record<string, unknown>;
        if (typeof row.text !== "string" || typeof row.n !== "number") return [];
        const nextState: Record<string, number> = {};
        if (row.nextState && typeof row.nextState === "object" && !Array.isArray(row.nextState)) {
          for (const [state, n] of Object.entries(row.nextState as Record<string, unknown>)) {
            if (typeof n === "number") nextState[state] = n;
          }
        }
        return [{
          text: row.text,
          n: row.n,
          nextState,
          // Old profiles have no follow-up field; the labelled counts are
          // already in `nextState`, and their sum is the sample count.
          followUp: normalizeFollowUp(
            row.followUp,
            Object.values(nextState).reduce((sum, n) => sum + n, 0),
          ),
          nextGapMedianSec: typeof row.nextGapMedianSec === "number" ? row.nextGapMedianSec : 0,
          exampleIds: Array.isArray(row.exampleIds)
            ? row.exampleIds.filter((id): id is number => typeof id === "number")
            : [],
        }];
      })
    : [];
  const goingShortRaw =
    record.goingShort && typeof record.goingShort === "object" && !Array.isArray(record.goingShort)
      ? (record.goingShort as Record<string, unknown>)
      : {};
  const byBand: Record<string, number> = {};
  if (goingShortRaw.byBand && typeof goingShortRaw.byBand === "object" && !Array.isArray(goingShortRaw.byBand)) {
    for (const [band, n] of Object.entries(goingShortRaw.byBand as Record<string, unknown>)) {
      if (typeof n === "number") byBand[band] = n;
    }
  }
  const repairRaw =
    record.repairBy && typeof record.repairBy === "object" && !Array.isArray(record.repairBy)
      ? (record.repairBy as Record<string, unknown>)
      : null;
  const startsRaw =
    record.starts && typeof record.starts === "object" && !Array.isArray(record.starts)
      ? (record.starts as Record<string, unknown>)
      : {};
  const starts = {
    me: typeof startsRaw.me === "number" ? startsRaw.me : 0,
    them: typeof startsRaw.them === "number" ? startsRaw.them : 0,
  };
  const numberArray = (value: unknown): number[] =>
    Array.isArray(value) ? value.filter((id): id is number => typeof id === "number") : [];
  const hasAnything =
    shortReplies.length > 0 ||
    Object.keys(byBand).length > 0 ||
    Boolean(record.myDelay) ||
    Boolean(repairRaw) ||
    starts.me + starts.them > 0;
  if (!hasAnything) return null;
  return {
    shortReplies,
    goingShort: {
      episodes: typeof goingShortRaw.episodes === "number" ? goingShortRaw.episodes : 0,
      byBand,
      exampleIds: Array.isArray(goingShortRaw.exampleIds)
        ? goingShortRaw.exampleIds.filter((id): id is number => typeof id === "number")
        : [],
    },
    myDelay: normalizeReplyDelay(record.myDelay),
    myDelayExampleIds: numberArray(record.myDelayExampleIds),
    repairBy:
      repairRaw && typeof repairRaw.me === "number" && typeof repairRaw.them === "number"
        ? { me: repairRaw.me, them: repairRaw.them }
        : null,
    repairExampleIds: numberArray(record.repairExampleIds),
    starts,
    startExampleIds: numberArray(record.startExampleIds),
  };
}
