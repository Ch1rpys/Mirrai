/**
 * Six of their usual lines, and a nudge when the last few drifted.
 *
 * The pool is measured; this file only picks the six and reads the
 * residue of the live replies.
 */
import { copy, type Locale } from "./copy";
import { scoreResidue } from "./assistant-residue";
import {
  endingClassOf,
  FINGERPRINT_STATES,
  lineSurprise,
  type EmotionalState,
  type StyleFingerprint,
  type StyleFingerprintCore,
} from "./style-fingerprint";
import type { SamplePool } from "./sample-pool";

export const STYLE_REMINDER_COUNT = 6;
export const STYLE_REMINDER_BATCH = 6;
/** How many recent replies the drift ruler reads at most. */
export const REANCHOR_WINDOW = 8;
/**
 * Below this the drift reminder is guessed rather than measured.
 *
 * The old ruler needed eight assistant lines, which is more context than
 * a stored evaluation case carries, so it triggered 0/24 times (bgen
 * §2.6). Two replies are the smallest window where a *pattern* rather
 * than one long line is visible.
 */
export const REANCHOR_MIN_REPLIES = 2;
/**
 * The share of recent replies that must sit measurably away from the
 * fingerprint before the reminder fires.
 *
 * Each reply is judged against thresholds measured from this persona:
 * length above their p90, an ending class they use in under
 * `REANCHOR_RARE_ENDING` of lines, a `lineSurprise` above 1.5× their
 * stored p75, or a formula opening. The aggregate is their share, so
 * 0.5 means "half of the last few lines do not look like them" — the
 * point at which a reminder is describing a trend instead of one line.
 */
export const REANCHOR_DISTANCE = 0.5;
/** An ending the person uses on fewer than this share of lines is rare. */
export const REANCHOR_RARE_ENDING = 0.05;
/** Surprise has to clear this multiple of their measured 75th percentile. */
export const REANCHOR_SURPRISE_MULT = 1.5;

export const REANCHOR_ISSUES = ["long", "question", "period", "cliche"] as const;
export type ReanchorIssue = (typeof REANCHOR_ISSUES)[number];

export const REANCHOR_ISSUE_COPY = {
  long: "prompt.reanchorIssueLong",
  question: "prompt.reanchorIssueQuestion",
  period: "prompt.reanchorIssuePeriod",
  cliche: "prompt.reanchorIssueCliche",
} as const satisfies Record<ReanchorIssue, "prompt.reanchorIssueLong" | "prompt.reanchorIssueQuestion" | "prompt.reanchorIssuePeriod" | "prompt.reanchorIssueCliche">;

function isEmotionalState(value: unknown): value is EmotionalState {
  return typeof value === "string" && (FINGERPRINT_STATES as readonly string[]).includes(value);
}

function shuffle<T>(items: T[], rng: () => number): T[] {
  const copyItems = items.slice();
  for (let i = copyItems.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const swap = copyItems[i]!;
    copyItems[i] = copyItems[j]!;
    copyItems[j] = swap;
  }
  return copyItems;
}

export function styleReminderSeed(personaId: number, chatCount: number): string {
  const count = Number.isFinite(chatCount) ? Math.max(0, chatCount) : 0;
  return `${personaId}:${Math.floor(count / STYLE_REMINDER_BATCH)}`;
}

/**
 * Prefer the current mood's pool, fill from `any`, skip lines already
 * sitting in the exemplar section or the seed turns.
 */
export function pickStyleReminderLines(params: {
  pool: SamplePool;
  state?: string | null;
  rng: () => number;
  skip?: Iterable<string>;
  count?: number;
}): string[] {
  const skip = new Set(
    [...(params.skip ?? [])].map((line) => line.trim()).filter(Boolean),
  );
  const take = (lines: string[], seen: Set<string>): string[] => {
    const out: string[] = [];
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed || skip.has(trimmed) || seen.has(trimmed)) continue;
      seen.add(trimmed);
      out.push(trimmed);
    }
    return out;
  };
  const seen = new Set<string>();
  const preferred = take(
    isEmotionalState(params.state) ? (params.pool[params.state] ?? []) : [],
    seen,
  );
  const any = take(params.pool.any ?? [], seen);
  const count = params.count ?? STYLE_REMINDER_COUNT;
  if (preferred.length >= count) return shuffle(preferred, params.rng).slice(0, count);
  const fill = shuffle(any, params.rng).slice(0, Math.max(0, count - preferred.length));
  return [...preferred, ...fill];
}

export function formatReanchorIssues(issues: ReanchorIssue[], locale: Locale): string {
  const joiner = locale === "en" ? ", " : "、";
  return issues.map((issue) => copy(locale, REANCHOR_ISSUE_COPY[issue])).join(joiner);
}

function assistantLines(
  history: Array<{ role?: string; content?: string | null }>,
): string[] {
  return history
    .filter((row) => row.role === "assistant")
    .map((row) => String(row.content ?? "").trim())
    .filter(Boolean)
    .slice(-REANCHOR_WINDOW);
}

/**
 * How far one reply sits from the persona's measured voice, 0–1.
 *
 * Each term is a measured threshold, never a fixed character count:
 * length past their own p90, an ending class they use on fewer than
 * 5% of lines, surprise past 1.5× their stored p75, and the two formula
 * tells `scoreResidue` already counts.
 */
export interface ReplyDistance {
  distance: number;
  issues: ReanchorIssue[];
  /** The flags each recent reply raised, for the metadata. */
  offLines: number;
  replies: number;
  terms: { long: number; rareEnding: number; surprise: number; cliche: number };
}

export function replyFingerprintDistance(params: {
  replies: string[];
  core: StyleFingerprintCore;
  fingerprint?: StyleFingerprint | null;
}): ReplyDistance {
  const { core } = params;
  const ceiling = core.length.p90;
  const surpriseP75 = params.fingerprint?.surpriseP75;
  const surpriseCut =
    typeof surpriseP75 === "number" && surpriseP75 > 0
      ? REANCHOR_SURPRISE_MULT * surpriseP75
      : Number.POSITIVE_INFINITY;
  const terms = { long: 0, rareEnding: 0, surprise: 0, cliche: 0 };
  const issues = new Set<ReanchorIssue>();
  let offLines = 0;
  for (const line of params.replies) {
    const residue = scoreResidue(line, { ceiling });
    const ending = endingClassOf(line);
    const rareEnding = (core.endings[ending] ?? 0) < REANCHOR_RARE_ENDING;
    const surprise = lineSurprise(line, core);
    const surpriseFar = Number.isFinite(surpriseCut) && surprise > surpriseCut;
    const cliche = residue.emotionCliche || residue.listed;
    const off = residue.tooLong || rareEnding || surpriseFar || cliche;
    if (!off) continue;
    offLines += 1;
    if (residue.tooLong) {
      terms.long += 1;
      issues.add("long");
    }
    if (rareEnding) {
      terms.rareEnding += 1;
      if (ending === "question") issues.add("question");
      if (ending === "period") issues.add("period");
    }
    if (surpriseFar) terms.surprise += 1;
    if (cliche) {
      terms.cliche += 1;
      issues.add("cliche");
    }
  }
  const replies = params.replies.length;
  return {
    distance: replies === 0 ? 0 : offLines / replies,
    issues: REANCHOR_ISSUES.filter((issue) => issues.has(issue)),
    offLines,
    replies,
    terms,
  };
}

/**
 * What fired the drift reminder, kept for the message metadata.
 *
 * Measurement used to see only the issue names, so a reminder that never
 * fired and one that fired for a guessed reason read the same in the
 * stored cases. The distance and the threshold are both written down.
 */
export interface ReanchorTrigger {
  source: "reply_distance";
  distance: number;
  threshold: number;
  replies: number;
  offLines: number;
}

export interface ReanchorDetection {
  issues: ReanchorIssue[];
  rollingResidue: number;
  rollingSurprise: number;
  trigger: ReanchorTrigger;
}

/**
 * Whether the last few replies have drifted far enough to say so.
 *
 * The trigger is the measured distance above, not the old "one long
 * line ended in a question" residue rule: a single assistant-shaped line
 * is common in a short context and was what made the reminder either
 * silent or noisy depending on how many lines the case happened to
 * carry. The trigger still needs a fingerprint — a reminder without a
 * measured voice would be a guess.
 */
export function detectReanchor(params: {
  history: Array<{ role?: string; content?: string | null }>;
  fingerprint?: StyleFingerprint | null;
  core?: StyleFingerprintCore | null;
}): ReanchorDetection | null {
  const recent = assistantLines(params.history);
  if (recent.length < REANCHOR_MIN_REPLIES) return null;
  const core = params.core ?? params.fingerprint ?? null;
  if (!core?.endings || !core.length) return null;
  const ceiling = core.length.p90;
  const residues = recent.map((line) => scoreResidue(line, { ceiling }));
  const surprises = recent.map((line) => lineSurprise(line, core));
  const rollingResidue = residues.reduce((sum, row) => sum + row.rate, 0) / residues.length;
  const rollingSurprise = surprises.reduce((sum, value) => sum + value, 0) / surprises.length;
  const measured = replyFingerprintDistance({
    replies: recent,
    core,
    fingerprint: params.fingerprint ?? null,
  });
  if (measured.issues.length === 0) return null;
  if (measured.distance < REANCHOR_DISTANCE) return null;
  return {
    issues: measured.issues,
    rollingResidue,
    rollingSurprise,
    trigger: {
      source: "reply_distance",
      distance: measured.distance,
      threshold: REANCHOR_DISTANCE,
      replies: measured.replies,
      offLines: measured.offLines,
    },
  };
}
