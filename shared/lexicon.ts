/**
 * Private words — nicknames, in-jokes, phrases that only these two use.
 *
 * Everyday language is dropped against a built-in list. What remains is
 * still only a candidate until the user confirms it, and only then does
 * it reach the prompt.
 */
import { COMMON_WORDS_EN } from "./data/common-words-en";
import { COMMON_WORDS_ZH } from "./data/common-words-zh";
import { copy, type Locale } from "./copy";
import { isTextRecord } from "./records";

export const LEXICON_MIN_COUNT = 5;
/**
 * A candidate needs this many distinct sightings before the confirm list
 * may offer it.
 *
 * One sighting is one line at one instant. The same line reprinted (an
 * import that copies a row) or one line that happens to say the word
 * twice is one thing a person can read, not two example lines. 「冰的」
 * reached the confirm list with its first two examples both being
 * 「冰的 冬天冰的」 at 2025-12-20 14:42 — one line saying the word twice —
 * and the human read the word as a drink word, not a phrase (B3.7 / R1).
 * A genuine phrase repeats across lines or across days.
 */
export const LEXICON_MIN_EVIDENCE = 2;
export const LEXICON_CANDIDATE_CAP = 80;
export const LEXICON_PROMPT_CAP = 12;
export const LEXICON_GLOSS_MAX = 20;

export type LexiconWho = "them" | "me" | "both";

export interface LexiconEvidence {
  at?: string;
  snippet: string;
}

export interface LexiconEntry {
  id: string;
  term: string;
  gloss: string;
  who: LexiconWho;
  count: number;
  firstAt?: string;
  evidence: LexiconEvidence[];
  source: "auto" | "manual";
  verified: boolean;
}

export interface LexiconRow {
  role?: string | null;
  content?: string | null;
  timestamp?: Date | string | null;
  kind?: string | null;
}

export interface LexiconCandidate {
  term: string;
  count: number;
  them: number;
  me: number;
  firstAt?: string;
  examples: LexiconEvidence[];
}

const WHO: readonly LexiconWho[] = ["them", "me", "both"];

const COMMON = new Set<string>([
  ...(COMMON_WORDS_ZH as readonly string[]),
  ...(COMMON_WORDS_EN as readonly string[]).map((word) => word.toLowerCase()),
]);

// i18n:allow-input — particles wrapping a private term, not shown as copy.
const WRAP_CHARS = new Set(
  Array.from("了的着过啊呀呢吧哦哈嗯么嘛咯啦又也都不没很就才还再吗哇欸嘿哼在着"),
);

const CJK_RUN = /[\u4e00-\u9fff]+/g;
const LATIN_WORD = /[A-Za-z]{2,}/g;

function toText(value: unknown): string {
  if (typeof value === "string") return value.trim();
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return "";
}

function toEvidence(value: unknown): LexiconEvidence[] {
  if (!Array.isArray(value)) return [];
  const out: LexiconEvidence[] = [];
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

function toWho(value: unknown): LexiconWho {
  return WHO.includes(value as LexiconWho) ? (value as LexiconWho) : "both";
}

function toCount(value: unknown): number {
  const n = typeof value === "number" ? value : Number(String(value ?? "").trim());
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.floor(n);
}

function isWho(value: unknown): value is LexiconWho {
  return WHO.includes(value as LexiconWho);
}

export function lexiconRejectedKey(term: string): string {
  return `lexicon:${term}`;
}

export function normalizeLexicon(value: unknown): LexiconEntry[] {
  if (!Array.isArray(value)) return [];
  const out: LexiconEntry[] = [];
  const seen = new Set<string>();
  value.forEach((item, index) => {
    if (!item || typeof item !== "object") return;
    const record = item as Record<string, unknown>;
    const term = toText(record.term);
    if (!term || seen.has(term)) return;
    seen.add(term);
    const source = record.source === "manual" ? "manual" : "auto";
    const gloss = toText(record.gloss).slice(0, LEXICON_GLOSS_MAX);
    const entry: LexiconEntry = {
      id: toText(record.id) || `lexicon-${index + 1}`,
      term,
      gloss,
      who: toWho(record.who),
      count: toCount(record.count),
      evidence: toEvidence(record.evidence),
      source,
      verified: source === "manual" ? record.verified !== false : record.verified === true,
    };
    const firstAt = toText(record.firstAt);
    if (firstAt) entry.firstAt = firstAt;
    out.push(entry);
  });
  return out;
}

export function verifiedLexiconForPrompt(entries: LexiconEntry[] | null | undefined): LexiconEntry[] {
  return normalizeLexicon(entries)
    .filter((row) => row.verified && (row.who === "them" || row.who === "both"))
    .sort((a, b) => b.count - a.count || a.term.localeCompare(b.term))
    .slice(0, LEXICON_PROMPT_CAP);
}

/**
 * Render the confirmed private words for the prompt.
 *
 * The direction is part of the material: `them` words are the persona's own
 * phrases and are meant to be used by the persona; `both` words are shared.
 * Rendering both as "a phrase between you" left the model unable to tell
 * whose habit it was reading, so a word the person uses when talking to the
 * user could come back as a word about the user (B3.7).
 */
export function renderLexicon(entries: LexiconEntry[], locale: Locale = "zh"): string {
  const rows = verifiedLexiconForPrompt(entries);
  if (!rows.length) return "";
  return rows
    .map((row) =>
      copy(locale, row.who === "them" ? "prompt.lexiconLineThem" : "prompt.lexiconLineBoth", {
        term: row.term,
        gloss: row.gloss,
      }),
    )
    .join("\n");
}

export function hasPromptLexicon(value: unknown): boolean {
  return verifiedLexiconForPrompt(normalizeLexicon(value)).length > 0;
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

/**
 * Cover common words in a Chinese run so "今天还好今天晚上" does not
 * mint 3–4 character concatenations that drown a real 2-character
 * slang in the top eighty.
 */
function maskCommonSpans(run: string): boolean[] {
  const mask = Array.from({ length: run.length }, () => false);
  for (let n = 4; n >= 2; n--) {
    for (let i = 0; i + n <= run.length; i++) {
      let blocked = false;
      for (let j = i; j < i + n; j++) {
        if (mask[j]) {
          blocked = true;
          break;
        }
      }
      if (blocked) continue;
      if (!isCommon(run.slice(i, i + n))) continue;
      for (let j = i; j < i + n; j++) mask[j] = true;
    }
  }
  return mask;
}

function termsIn(text: string): string[] {
  const out: string[] = [];
  const runs = text.match(CJK_RUN) ?? [];
  for (const run of runs) {
    const mask = maskCommonSpans(run);
    let i = 0;
    while (i < run.length) {
      if (mask[i]) {
        i += 1;
        continue;
      }
      let j = i;
      while (j < run.length && !mask[j]) j += 1;
      const span = run.slice(i, j);
      for (let n = 2; n <= 4 && n <= span.length; n++) {
        for (let k = 0; k + n <= span.length; k++) {
          out.push(span.slice(k, k + n));
        }
      }
      i = j;
    }
  }
  const latin = text.match(LATIN_WORD) ?? [];
  for (const word of latin) {
    if (!isCommon(word)) out.push(word);
  }
  return out;
}

function isCommon(term: string): boolean {
  return COMMON.has(term) || COMMON.has(term.toLowerCase());
}

function leftoverAfter(longer: string, shorter: string): string {
  const i = longer.indexOf(shorter);
  if (i < 0) return longer;
  return longer.slice(0, i) + longer.slice(i + shorter.length);
}

function isWrapperLeftover(text: string): boolean {
  if (!text) return true;
  if (isCommon(text)) return true;
  return Array.from(text).every((ch) => WRAP_CHARS.has(ch));
}

/**
 * Drop a short fragment when a longer compound accounts for it, and
 * drop a longer wrapper when the extra characters are particles or a
 * common word ("又咕咕了" around "咕咕").
 */
export function dropLexiconFragments(
  counts: Map<string, number>,
  linesByTerm?: Map<string, string[]>,
): string[] {
  const terms = [...counts.keys()].sort((a, b) => {
    if (a.length !== b.length) return a.length - b.length;
    return (counts.get(b) ?? 0) - (counts.get(a) ?? 0);
  });
  const kept: string[] = [];
  /**
   * Longer terms dropped as a wrapper around a shorter word.
   *
   * A two-character piece of such a wrapper is not a word of its own —
   * 咕了 existed only inside 咕咕了 — so the removed long term takes its
   * fragments with it (B3.7).
   */
  const dropped: Array<{ term: string; core: string }> = [];
  for (const term of terms) {
    const count = counts.get(term) ?? 0;
    const wrapperOf = kept.find((short) => {
      if (term === short || !term.includes(short)) return false;
      const longCount = count;
      const shortCount = counts.get(short) ?? 0;
      return longCount >= shortCount * 0.8 && isWrapperLeftover(leftoverAfter(term, short));
    });
    if (wrapperOf) {
      dropped.push({ term, core: wrapperOf });
      continue;
    }
    const fragments = kept.filter((short) => {
      if (term === short || !term.includes(short)) return false;
      const shortCount = counts.get(short) ?? 0;
      return count >= shortCount * 0.8 && !isWrapperLeftover(leftoverAfter(term, short));
    });
    for (const fragment of fragments) {
      const i = kept.indexOf(fragment);
      if (i >= 0) kept.splice(i, 1);
    }
    const insideCompound = kept.some((long) => {
      if (term === long || !long.includes(term)) return false;
      const longCount = counts.get(long) ?? 0;
      return longCount >= count * 0.8 && !isWrapperLeftover(leftoverAfter(long, term));
    });
    if (insideCompound) continue;
    kept.push(term);
  }
  for (const { term, core } of dropped) {
    for (const fragment of [...kept]) {
      if (fragment === core || !term.includes(fragment)) continue;
      // A fragment that is at least as common as the wrapper may be a
      // word in its own right; only a piece carried by the wrapper goes.
      if ((counts.get(fragment) ?? 0) > (counts.get(term) ?? 0)) continue;
      const i = kept.indexOf(fragment);
      if (i >= 0) kept.splice(i, 1);
    }
  }
  /**
   * A short piece that only ever shows up inside longer words is a
   * fragment too.
   *
   * 点睡 is what the counter sees between 几/早 and 睡 in 「几点睡」
   * 「早点睡」; it is not a word either side uses, but the 8% rule kept
   * it because no single longer form accounted for it on its own. The
   * occurrence lines are what settle it: if most of a term's lines also
   * hold a longer term around it (and that longer term is not just a
   * particle wrapper — 要得 in 要得嘛 stays, because 嘛 carries no
   * content), the short piece is a cut through the longer word.
   */
  if (linesByTerm) {
    return kept.filter((term) => !isCutFromLongerTerm(term, counts, linesByTerm));
  }
  return kept;
}

/** The share of a term's lines that must sit inside longer terms. */
const LONGER_COVER_SHARE = 0.6;

function isCutFromLongerTerm(
  term: string,
  counts: Map<string, number>,
  linesByTerm: Map<string, string[]>,
): boolean {
  const lines = linesByTerm.get(term) ?? [];
  if (lines.length === 0) return false;
  const longer = [...counts.keys()].filter(
    (other) =>
      other !== term &&
      other.length > term.length &&
      other.includes(term) &&
      !isWrapperLeftover(leftoverAfter(other, term)),
  );
  if (longer.length === 0) return false;
  let covered = 0;
  for (const line of lines) {
    if (longer.some((other) => line.includes(other))) covered += 1;
  }
  return covered / lines.length >= LONGER_COVER_SHARE;
}

/**
 * A name the records mention is not a private word (B3.7).
 *
 * The people table already owns 张姐 / 老刘 / 布丁 / 煤球; letting them
 * into the lexicon confirm list asked the user to confirm a person as a
 * phrase. A piece that opens or closes with a name and keeps the rest of
 * the sentence around it (张姐又, 煤球把, 王总又改) is a fragment of
 * that sentence, not a term.
 */
export function dropLexiconNamedForms(
  candidates: LexiconCandidate[],
  names: string[],
): LexiconCandidate[] {
  const clean = [...new Set(names.map((name) => String(name ?? "").trim()).filter((name) => name.length >= 2))];
  if (clean.length === 0) return candidates;
  return candidates.filter(
    (row) => !clean.some((name) => row.term.includes(name)),
  );
}

/**
 * Whether a term is a one-character stem plus the attributive particle 的.
 *
 * 的 turns whatever precedes it into a modifier: 你的 / 我的 are possessive
 * pronouns, 牛的 is the colloquial "awesome", 冰的 the ordinary drink word.
 * Any single-character stem can take 的, so the pair is grammar either of
 * these two can produce, not a phrase only they share, and the confirm
 * list must not ask the user (or the model) to confirm grammar (B3.7,
 * third review). A two-character stem plus 的 can be lexicalised (a whole
 * nickname or in-joke ending in 的), so it is left to the human confirm
 * step instead of being dropped here.
 */
// i18n:allow-input — compares one character of a candidate, not shown as copy.
export function isLexiconGrammarForm(term: string): boolean {
  const chars = Array.from(term);
  return chars.length === 2 && chars[1] === "的";
}

/** Drop the 的 grammar forms from the confirm-list candidates. */
export function dropLexiconGrammarForms(candidates: LexiconCandidate[]): LexiconCandidate[] {
  return candidates.filter((row) => !isLexiconGrammarForm(row.term));
}

function whoOf(them: number, me: number): LexiconWho {
  const total = them + me;
  if (total <= 0) return "both";
  if (them / total >= 0.8) return "them";
  if (me / total >= 0.8) return "me";
  return "both";
}

/**
 * Whether the term was actually seen on two different lines or instants.
 *
 * The counter records one hit per occurrence, so the same line counts
 * twice when it says the word twice. A sighting is the rendered line at
 * its instant: duplicates of the same line at the same instant collapse.
 * Comparing against the first sighting is enough for "at least two", and
 * it avoids building a large temporary string set per candidate.
 */
function hasTwoDistinctSightings(hits: Array<{ at?: string; snippet: string }>): boolean {
  const first = hits[0];
  if (!first) return false;
  for (let index = 1; index < hits.length; index += 1) {
    const hit = hits[index];
    if (hit.at !== first.at || hit.snippet !== first.snippet) return true;
  }
  return false;
}

/**
 * What the caller wants the collector to insist on.
 *
 * The lexicon confirm list is the strict caller: it asks a person to
 * confirm a phrase from two example lines, so a term seen on one line
 * only is not evidence. The frequency lists (the year in words, the
 * counsellor's themes) count repeats of one line on purpose and leave
 * this off.
 */
export interface LexiconCollectOptions {
  /** Drop a candidate whose whole evidence is one line at one instant. */
  requireDistinctEvidence?: boolean;
}

/**
 * Count 2–4 character Chinese n-grams and Latin whole words on both
 * sides of the record, drop everyday language and fragments, and keep
 * the eighty most frequent with distinct example lines.
 *
 * Evidence lines are deduplicated before they are returned: one line
 * that says the word twice is still one line.
 */
export function collectLexiconCandidates(
  rows: LexiconRow[],
  options: LexiconCollectOptions = {},
): LexiconCandidate[] {
  type Hit = { at?: string; snippet: string; role: string; order: number };
  const hits = new Map<string, Hit[]>();
  let order = 0;
  for (const row of rows) {
    if (!isTextRecord(row)) continue;
    const snippet = String(row.content ?? "").trim();
    if (!snippet) continue;
    const role = row.role === "assistant" || row.role === "user" ? row.role : "other";
    const at = stampOf(row.timestamp);
    for (const raw of termsIn(snippet)) {
      const term = /[A-Za-z]/.test(raw) ? raw.toLowerCase() : raw;
      const list = hits.get(term) ?? [];
      list.push({ snippet, role, order, ...(at ? { at } : {}) });
      hits.set(term, list);
    }
    order += 1;
  }

  const counts = new Map<string, number>();
  const linesByTerm = new Map<string, string[]>();
  for (const [term, list] of hits) {
    if (list.length < LEXICON_MIN_COUNT) continue;
    if (isCommon(term)) continue;
    // The confirm list needs two sightings; a frequency list does not.
    if (options.requireDistinctEvidence && !hasTwoDistinctSightings(list)) {
      continue;
    }
    counts.set(term, list.length);
    linesByTerm.set(term, list.map((hit) => hit.snippet));
  }
  const kept = new Set(dropLexiconFragments(counts, linesByTerm));

  const candidates: LexiconCandidate[] = [];
  for (const term of kept) {
    const list = (hits.get(term) ?? []).slice().sort((a, b) => {
      if (a.at && b.at && a.at !== b.at) return a.at < b.at ? -1 : 1;
      return a.order - b.order;
    });
    const them = list.filter((hit) => hit.role === "assistant").length;
    const me = list.filter((hit) => hit.role === "user").length;
    const examples: LexiconEvidence[] = [];
    const shown = new Set<string>();
    for (const hit of list) {
      if (examples.length >= 3) break;
      // Two example lines means two a person can read as two.
      if (shown.has(hit.snippet)) continue;
      shown.add(hit.snippet);
      examples.push(hit.at ? { at: hit.at, snippet: hit.snippet } : { snippet: hit.snippet });
    }
    const first = list[0];
    candidates.push({
      term,
      count: list.length,
      them,
      me,
      examples,
      ...(first?.at ? { firstAt: first.at } : {}),
    });
  }
  candidates.sort((a, b) => b.count - a.count || a.term.localeCompare(b.term));
  return candidates.slice(0, LEXICON_CANDIDATE_CAP);
}

export function lexiconWho(candidate: Pick<LexiconCandidate, "them" | "me">): LexiconWho {
  return whoOf(candidate.them, candidate.me);
}

export function isLexiconWho(value: unknown): value is LexiconWho {
  return isWho(value);
}

/**
 * What the caller wants the merge to know about this run.
 *
 * The editor re-mines over the list it already stored, so the merge has
 * to know which candidates the current sieve still offers (B3.7, third
 * review). The distillation path passes a whole persona and leaves this
 * out, keeping the older contract where only verified rows survive.
 */
export interface MergeLexiconOptions {
  /**
   * The terms the current confirm-list sieve still offers.
   *
   * With this set, an unverified machine row outside it is stale: the
   * ordinary / evidence / named-form / 的-grammar sieve has moved past
   * it, so it leaves the confirm list on the re-mine instead of waiting
   * for a full re-distillation or a manual reject. Rows the user
   * confirmed stay, and rows the user typed stay too — the sieve is for
   * machine candidates, not for the user's own words. A row whose term
   * this run tagged is rebuilt from this run's count and evidence.
   */
  currentTerms?: Iterable<string>;
}

/**
 * Confirmed entries survive a re-run. Rejected terms stay gone.
 *
 * A re-mine (the editor's route) also passes `currentTerms`: a stale,
 * unverified candidate the sieve no longer offers is dropped there
 * (B3.7, third review).
 */
export function mergeLexicon(
  previous: unknown,
  mined: unknown,
  rejectedKeys: string[] = [],
  options: MergeLexiconOptions = {},
): LexiconEntry[] {
  const current = options.currentTerms ? new Set(options.currentTerms) : undefined;
  const minedRows = normalizeLexicon(mined);
  const minedTerms = new Set(minedRows.map((row) => row.term));
  const kept = normalizeLexicon(previous).filter((row) => {
    if (row.verified) return true;
    if (!current) return false;
    if (row.source === "manual") return true;
    // A candidate this run re-tagged is rebuilt below from this run's
    // count and evidence instead of keeping the old row.
    return current.has(row.term) && !minedTerms.has(row.term);
  });
  const keptTerms = new Set(kept.map((row) => row.term));
  const rejected = new Set(rejectedKeys);
  const fresh = minedRows.filter(
    (row) => !keptTerms.has(row.term) && !rejected.has(lexiconRejectedKey(row.term)),
  );
  return [...kept, ...fresh];
}

/**
 * The confirm list reads as one line per phrase.
 *
 * The counting stage deliberately keeps both 要得 and 要得嘛 (and the
 * user judged that right: they are two forms). The confirm list, though,
 * asked twice about the same in-joke. One group = one row = one confirm
 * decision, while the entries themselves stay separate for the prompt
 * (B3.7).
 */
export interface LexiconGroup {
  rows: LexiconEntry[];
}

export function groupLexiconEntries(entries: LexiconEntry[]): LexiconGroup[] {
  const rows = [...normalizeLexicon(entries)].sort(
    (a, b) => b.count - a.count || a.term.localeCompare(b.term),
  );
  const parent = rows.map((_, index) => index);
  const find = (index: number): number => {
    if (parent[index] === index) return index;
    parent[index] = find(parent[index]!);
    return parent[index]!;
  };
  const relates = (a: LexiconEntry, b: LexiconEntry): boolean =>
    a.term.includes(b.term) || b.term.includes(a.term);
  for (let i = 0; i < rows.length; i++) {
    for (let j = i + 1; j < rows.length; j++) {
      if (!relates(rows[i]!, rows[j]!)) continue;
      const a = find(i);
      const b = find(j);
      if (a !== b) parent[b] = a;
    }
  }
  const groups = new Map<number, LexiconEntry[]>();
  rows.forEach((row, index) => {
    const root = find(index);
    const list = groups.get(root) ?? [];
    list.push(row);
    groups.set(root, list);
  });
  return [...groups.values()].map((group) => ({
    rows: [...group].sort(
      (a, b) =>
        (b.verified ? 1 : 0) - (a.verified ? 1 : 0) ||
        Array.from(a.term).length - Array.from(b.term).length ||
        b.count - a.count,
    ),
  }));
}
