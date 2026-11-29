/**
 * The guard that makes a style pass a *style* pass.
 *
 * The two-stage layer's second call used to write a whole new reply from
 * a description of what to say. Blind measurement found the content moved
 * with it: likelihood and length were worse on than off (bgen §2.4).
 * The fix is to keep the first pass's text and only let the second call
 * touch the parts a voice pass should touch — punctuation, line length,
 * and sentence particles.
 *
 * `styleOnlyEdit(original, edited)` is the whole check:
 *
 *   - the content tokens of both texts must be equal, in order, so no
 *     word can be added, dropped, swapped, or reordered;
 *   - the character edit distance must stay under a cap, so a reply
 *     cannot be padded with punctuation until it is unrecognisable;
 *   - the edited text must not grow beyond twice the draft.
 *
 * On a rejection the caller keeps the draft as the reply.
 */
import { PARTICLES } from "./style-fingerprint";

/** Content keeps a token; punctuation, symbols and particles do not. */
// i18n:allow-input — matched against the person's own lines, never shown.
const STYLE_ONLY_CHARS = new Set<string>([
  ...PARTICLES,
  // Sentence particles the fingerprint's table does not list.
  "嗯",
  "唔",
  "嗷",
  "咯",
  "嘞",
  "哒",
  "吖",
]);

/**
 * Above this share of characters changed, the "edit" is a rewrite.
 *
 * Punctuation-only edits measured on the corpus sit far below it; a
 * rephrased sentence sits far above. 0.55 lets a line swap every mark
 * and add/remove a particle per clause, and rejects anything that trades
 * away half its characters.
 */
export const STYLE_EDIT_MAX_RATIO = 0.55;

/** Longer than draft × this means the pass padded rather than edited. */
export const STYLE_EDIT_MAX_GROWTH = 2;

/** Bigger than this many characters, the edit distance is not computed. */
export const STYLE_EDIT_MAX_CHARS = 1200;

/**
 * Answer a reviewer can act on, kept short on purpose.
 *
 * The caller records the reason as turn metadata only when it is useful;
 * `ok` carries the measured distance too, for the same reason.
 */
export type StyleEditReason =
  | "empty"
  | "content_changed"
  | "too_far"
  | "too_long";

export interface StyleEditGuard {
  ok: boolean;
  reason?: StyleEditReason;
  /** Character edit distance, when it was measured. */
  distance?: number;
  /** `distance / max(len)`, 0–1. */
  ratio?: number;
}

function asCodePoints(text: string): string[] {
  return Array.from(text);
}

/**
 * The characters that carry meaning, with every style-only character
 * removed. Everything else here — CJK characters, Latin letters,
 * digits — has to come out identical and in the same order.
 */
export function contentTokens(text: string): string[] {
  const out: string[] = [];
  for (const char of asCodePoints(String(text ?? ""))) {
    if (STYLE_ONLY_CHARS.has(char)) continue;
    // `P` is punctuation and `S` is symbols (currency, math, emoji).
    // Both are the kind of character a voice pass may add or drop.
    if (/[\p{P}\p{S}\s]/u.test(char)) continue;
    out.push(char);
  }
  return out;
}

/** Levenshtein distance with early exit once `cap` is exceeded. */
function editDistance(a: string[], b: string[], cap: number): number | null {
  const n = a.length;
  const m = b.length;
  if (Math.abs(n - m) > cap) return null;
  let previous = Array.from({ length: m + 1 }, (_, i) => i);
  for (let i = 1; i <= n; i++) {
    const current = new Array<number>(m + 1);
    current[0] = i;
    let rowMin = current[0]!;
    const ai = a[i - 1]!;
    for (let j = 1; j <= m; j++) {
      const cost = ai === b[j - 1] ? 0 : 1;
      const value = Math.min(
        previous[j]! + 1,
        current[j - 1]! + 1,
        previous[j - 1]! + cost,
      );
      current[j] = value;
      if (value < rowMin) rowMin = value;
    }
    if (rowMin > cap) return null;
    previous = current;
  }
  return previous[m]!;
}

/**
 * Whether `edited` only touched punctuation, length and particles of
 * `original`. The token-order check runs first because it is the one that
 * can never be traded away.
 */
export function styleOnlyEdit(original: string, edited: string): StyleEditGuard {
  const draft = String(original ?? "").trim();
  const revision = String(edited ?? "").trim();
  if (!revision) return { ok: false, reason: "empty" };

  const draftChars = asCodePoints(draft);
  const revisionChars = asCodePoints(revision);
  if (draftChars.length > STYLE_EDIT_MAX_CHARS || revisionChars.length > STYLE_EDIT_MAX_CHARS) {
    return { ok: false, reason: "too_long" };
  }
  if (
    revisionChars.length > draftChars.length * STYLE_EDIT_MAX_GROWTH + 8 ||
    revisionChars.length * STYLE_EDIT_MAX_GROWTH + 8 < draftChars.length
  ) {
    return { ok: false, reason: "too_long" };
  }

  const before = contentTokens(draft);
  const after = contentTokens(revision);
  if (before.length !== after.length || before.some((char, index) => char !== after[index])) {
    return { ok: false, reason: "content_changed" };
  }
  // Only particle churn and no content is a real style-only edit, but it
  // still has to stay close enough to be recognisable.
  if (draft.length === 0) return { ok: true, distance: 0, ratio: 0 };

  const cap = Math.floor(Math.max(draftChars.length, revisionChars.length) * STYLE_EDIT_MAX_RATIO);
  const distance = editDistance(draftChars, revisionChars, cap);
  if (distance == null) {
    return { ok: false, reason: "too_far" };
  }
  const ratio = distance / Math.max(1, draftChars.length, revisionChars.length);
  return { ok: true, distance, ratio };
}
