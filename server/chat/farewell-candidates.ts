/**
 * The farewell letter, written in two passes.
 *
 * The letter used to be written in one prompt: the persona's voice, the
 * memories, "write a farewell letter". It came out as a love letter,
 * because that is what the persona's language habits were tuned for —
 * everyday conversation. A goodbye needs something else: the person's
 * voice *plus* a sentence they have never said. The thing they knew but
 * never said.
 *
 * Put both in one prompt and the two pull against each other: the model
 * retreats to the everyday register it knows, and the letter comes out
 * warm and general instead of final. So they are separated into two
 * passes.
 *
 *   1. Generate — hot, loose, five sentences this person would say but
 *      has never said. Nothing else is asked of them, so the model is
 *      free to be specific rather than safe.
 *   2. Subtract — the only new constraint is "this is the last time it
 *      gets said". The second pass may cut and rewrite; it may not add.
 *
 * The subtraction is checked, not trusted. A model asked to subtract will
 * sometimes answer with a longer, warmer letter than the one it was
 * given, and a farewell that invents new material is exactly the
 * love-letter failure this design exists to avoid.
 */
import type { Persona } from "../../drizzle/schema";
import { copy, copyKey } from "@shared/copy";
import { normalizePersonaSettings, type PersonaSettings } from "@shared/persona-settings";
import {
  retrieveMemories,
  formatMemoriesForPrompt,
  splitMemorySections,
} from "./retrieval";
import { resolveProviderForUser } from "../llm/user-provider";
import { llmService } from "../llm";
import type { LLMMessage, LLMOptions } from "../llm/types";
import {
  normalizeImperfectionProfile,
  renderImperfection,
  selectImperfection,
} from "@shared/imperfection";
import { normalizeMicroRules, renderMicroRules } from "@shared/micro-rules";
import { toStringList, toText } from "../_core/persona-schema";
import { asMaterial } from "../_core/material";
import * as db from "../db";
import type { Locale } from "@shared/copy";

/** One sentence the persona might say but has never said. */
export interface FarewellCandidate {
  text: string;
  confidence: number;
}

/**
 * The letter after the second pass, and what it cost.
 *
 * `kept` and `removed` are kept because the point of the second pass is
 * visible: a person should be able to see which sentences survived the
 * last edit and which ones did not.
 */
export interface FarewellDraft {
  /** The letter itself. */
  letter: string;
  /** The lines that survived the second pass. */
  kept: string[];
  /** The lines the second pass cut. */
  removed: string[];
  /**
   * Whether the letter is only the raw candidates.
   *
   * The second pass is not allowed to add material — so when it tried
   * to, the kept lines were used instead. And the kept lines *are* the
   * candidates: five separate sentences, joined by newlines. That is
   * not a letter, and the run reported itself as a success.
   */
  rawFallback?: boolean;
  /**
   * The repeated stretches the repair cut out of the letter (C6.6).
   *
   * A duplicate is the subtraction failing to cut, so it is cut here.
   * Reported because a repair nobody can see is a repair nobody can
   * check.
   */
  deduped?: string[];
}

/** Why the letter was not written in two passes. */
export type FarewellFallbackReason =
  /** The two-pass path could not run at all. */
  | "two-pass-unavailable"
  /**
   * The second pass tried to add material, so the raw candidates were
   * used instead — and those are not a letter.
   */
  | "raw-candidates"
  /** The model failed, or answered with something unusable. */
  | "model-failed"
  /** The first pass produced no candidate worth keeping. */
  | "empty-candidates"
  /** The budget ran out before the two passes were done. */
  | "timeout"
  /**
   * The second pass said it kept nothing.
   *
   * A subtraction that keeps no line is not a letter — the reviewed
   * reconciled sample came back with an empty "kept" list and a
   * one-sentence daily line as the letter.
   */
  | "empty-kept"
  /** The subtraction left something shorter than a readable letter. */
  | "letter-too-short"
  /** The letter is long enough, but it is not about this ending. */
  | "kind-missed"
  /**
   * The letter repeats itself next to itself (C6.6).
   *
   * The reviewed two-pass letter opened with 「怕天黑前还对不完。怕天黑前
   * 还对不完」 — a duplicated stretch the model wrote while connecting two
   * candidate lines. A duplicated sentence is the subtraction failing to
   * cut, so it is repaired by cutting (see `dedupeFarewellLetter`); this
   * reason is for a duplicate that survived the repair.
   */
  | "duplicate-sentences"
  /**
   * The letter gives one person's life to the other (C6.6).
   *
   * The reviewed two-pass letter put the user's work in the letter's "I":
   * 「张姐又塞来一家公司的账，我做表做得手酸」, while the same persona's
   * other three letters said 「你做账」 and 「我修车」. The letter is
   * written by the persona, so the user's actions must be 「你」.
   */
  | "person-attribution";

/**
 * The budget for the whole two-pass path.
 *
 * Two model calls are twice the latency of one, and the letter is written
 * at the moment the user says goodbye — the one moment nobody is willing
 * to wait. So the path is bounded: when the budget runs out the two-pass
 * attempt is abandoned and the ordinary single-pass letter is written
 * instead, which is what the product did before this existed.
 */
export const FAREWELL_TWO_PASS_TIMEOUT_MS = 60_000;

/**
 * How hot the first pass runs.
 *
 * 1 is the ceiling that every provider configured here accepts: the
 * reasoning models reject any other value, and the chat path's default of
 * 0.7 is already a good deal lower. The first pass is the one place where
 * a repetitive, safe answer is worthless, so it is asked for heat.
 */
export const FAREWELL_CANDIDATE_TEMPERATURE = 1;

/**
 * The confidence a candidate carries when the model did not give one.
 *
 * The candidate prompt asks for the sentences alone — no labels, no
 * scores — so a model that follows it returns no confidence at all. A
 * flat default is honest here; a fabricated ranking would look like a
 * measurement and would not be one.
 */
const DEFAULT_CANDIDATE_CONFIDENCE = 0.5;

/** How much of a line has to trace back to the candidates to be allowed. */
const SUBTRACTION_COVERAGE_THRESHOLD = 0.5;

/** How alike two lines have to be for one to stand in for the other. */
const LINE_MATCH_THRESHOLD = 0.6;

/** The budget ran out. */
export class FarewellTimeoutError extends Error {
  constructor(public readonly timeoutMs: number) {
    super(`The two-pass farewell took longer than ${timeoutMs}ms.`);
    this.name = "FarewellTimeoutError";
  }
}

/** The material the letter is written from. */
export interface FarewellContext {
  /** The facts that must hold, rendered for a prompt. */
  anchorSection: string;
  /** The retrieved memories, rendered for a prompt. */
  memorySection: string;
  /** The summary of older conversation, with its heading. */
  summarySection: string;
  /** How many memories were available. */
  memoryCount: number;
}

/** The four ways a relationship can end (C6.6). */
export type FarewellKind = NonNullable<PersonaSettings["graduationKind"]>;

/** Every ending, so a caller can walk them without repeating the union. */
export const FAREWELL_KINDS: readonly FarewellKind[] = [
  "farewell",
  "said_it",
  "reconciled",
  "not_afraid",
];

/**
 * Which ending this persona's letter is for.
 *
 * The two-pass path did not read this at all: `graduationKind` was only
 * consulted by the single-pass fallback, so the letter the user actually
 * received was written for no ending in particular.
 */
export function resolveFarewellKind(persona: Persona): FarewellKind {
  return normalizePersonaSettings(persona.settings).graduationKind ?? "farewell";
}

/**
 * The line no ending's prompt may cross.
 *
 * The reviewed letters promised "I will always remember you", and the
 * older instruction only forbade saying what the real person feels now.
 * This says both, and forbids inventing facts, in one place so every
 * prompt carries the same words.
 */
export function farewellBoundary(locale: Locale = "zh"): string {
  return copy(locale, "prompt.farewellBoundary");
}

/**
 * What this letter is for, and the boundary, as a prompt paragraph.
 *
 * Both passes get it. The first pass writes candidates for this ending;
 * the second cuts them for this ending. Without it both passes produced
 * the same kind of farewell letter for all four endings.
 *
 * The landing hint was added after the reviewed run: the second pass kept
 * failing the ending check because the candidates it was given never
 * contained the ending — the first pass had written ordinary life
 * sentences — so the subtraction either had nothing to land on or wrote
 * a closing line of its own (and was then refused as new material). The
 * hint says the candidates themselves have to carry the ending, and that
 * the retry's job is to land on it, not to append it.
 */
export function farewellKindSection(
  persona: Persona,
  locale: Locale = "zh",
): string {
  const kind = resolveFarewellKind(persona);
  return [
    copyKey(locale, `prompt.farewellKind.${kind}`),
    copy(locale, "prompt.farewellKindLandingHint"),
    farewellBoundary(locale),
  ]
    .filter(Boolean)
    .join("\n");
}

/**
 * The shortest two-pass result that is still a letter.
 *
 * The prompt asks for 200–400 characters. After subtraction the letters
 * came out at 18–45 — one or two sentences — and the run called that a
 * success. This is the floor; below it the two passes report themselves
 * degraded and the caller writes the kind-aware single-pass letter.
 */
export const FAREWELL_MIN_LETTER_CHARS = 120;

/** Why a two-pass result cannot be presented as the graduation letter. */
export type FarewellLetterProblem =
  | "empty-kept"
  | "letter-too-short"
  | "kind-missed"
  | "duplicate-sentences"
  | "person-attribution";

/**
 * What each ending's words look like.
 *
 * The check is lexical, like the subtraction's new-content check: there
 * is no model left to ask. It is a floor, not a judge — it only answers
 * "does this letter contain anything of the ending it claims to be".
 * A letter that fails is not thrown away: it is replaced by the
 * kind-aware single-pass letter, and the run says that it degraded.
 */
const KIND_LANDING: Record<FarewellKind, RegExp> = {
  farewell:
    /再见|告别|道别|保重|一路|回头|以后|愿你|祝你|好好的|照顾好自己|舍不得|放下|往前走/,
  said_it:
    /说出口|说出来了|说了出来|说出来|讲出来|说给|说出了|开口|终于说|把话说|做到了|做到|试过|那句话|说开了/,
  reconciled: /和好|和解|翻篇|释怀|原谅|放下|往前|过去了|重新开始/,
  /**
   * The reviewed not_afraid letter landed on the ending — 「以前你怕我
   * 不回，后来…现在，你不用再怕我不回你」 — and was rejected because
   * the floor only knew 「害怕」 and 「不再怕」. The ending is written
   * with many words for the same place (「不用再怕」「没那么怕了」
   * 「踏实」), so the floor reads those too.
   */
  not_afraid:
    /不害怕|不再害怕|不再怕|不用再怕|不用怕|没那么怕|不怕|害怕|怕了|勇敢|坦然|安心|安定|踏实|不慌|不再慌|心里有底|松了口气|松了一口气/,
};

/** The length a reader would count, not the length of the JSON. */
function letterLength(text: string): number {
  return Array.from(text.replace(/\s+/g, "")).length;
}

// ── The letter repeats itself, and the letter speaks for the wrong person ──
//
// The reviewed two-pass letter (R7) was the only one that reached the user
// from the main path, and it had two defects the earlier guards did not
// look at: it opened with a duplicated stretch (「怕天黑前还对不完。怕
// 天黑前还对不完」), and it gave the user's work to the letter's "I"
// (「张姐又塞来一家公司的账，我做表做得手酸」) while the same persona's
// other letters said 「你做账」 and 「我修车」. Both are checked by the
// subtraction's own logic — a duplicate is material the second pass failed
// to cut, and a wrong person is a fact written against the record — so
// neither check needs a model.

/**
 * How much of a sentence has to repeat before it is the same sentence.
 *
 * The reviewed duplicate was an eight-character clause ("怕天黑前还对不完")
 * written at the end of one sentence and again at the start of the next.
 * Short formulaic repetitions ("慢慢走" in two neighbouring sentences) are
 * a voice, not a defect, so the floor is above them.
 */
const DUPLICATE_OVERLAP_MIN = 6;

/** One sentence of the letter, with the punctuation that ends it. */
interface LetterSentence {
  body: string;
  end: string;
}

function splitLetterSentences(paragraph: string): LetterSentence[] {
  const matches =
    paragraph.match(/[^。！？!?；;\n]+[。！？!?；;]*/g) ?? [];
  return matches
    .map((sentence) => ({
      body: sentence.replace(/[。！？!?；;\s]+$/u, "").trim(),
      end: (sentence.match(/[。！？!?；;]+$/u) ?? ["。"])[0],
    }))
    .filter((sentence) => sentence.body.length > 0);
}

/** The shape a sentence is compared in: no formatting, no spaces. */
function comparableText(text: string): string {
  return text.replace(/[\s"'“”‘’「」『』]/g, "");
}

/** The longest suffix of `previous` that is also the prefix of `body`. */
function sharedSuffixPrefix(previous: string, body: string): number {
  const limit = Math.min(previous.length, body.length);
  for (let length = limit; length >= DUPLICATE_OVERLAP_MIN; length--) {
    if (previous.slice(-length) === body.slice(0, length)) return length;
  }
  return 0;
}

/**
 * Whether one sentence repeats the one before it.
 *
 * Three shapes count: the same sentence twice; a sentence that is wholly
 * contained in the one before it; and a stretch at the end of one sentence
 * written again at the start of the next.
 */
function repeatsPrevious(previous: string, body: string): {
  kind: "same" | "contained" | "overlap";
  overlap: number;
} | null {
  if (!previous || !body) return null;
  const left = comparableText(previous);
  const right = comparableText(body);
  if (!left || !right) return null;
  if (left === right) return { kind: "same", overlap: right.length };
  const overlap = sharedSuffixPrefix(left, right);
  if (overlap > 0) {
    /**
     * A suffix that is the whole short sentence is an echo of the line
     * before it — the second, shorter sentence is the duplicate.
     */
    if (right.length >= DUPLICATE_OVERLAP_MIN && left.includes(right)) {
      return { kind: "contained", overlap: right.length };
    }
    return { kind: "overlap", overlap };
  }
  if (right.length >= DUPLICATE_OVERLAP_MIN && left.includes(right)) {
    return { kind: "contained", overlap: right.length };
  }
  return null;
}

/**
 * Whether the letter repeats adjacent sentences or paragraphs.
 *
 * This is the check, and `dedupeFarewellLetter` is the repair: the letter
 * that reached the user is never allowed to contain the repetition the
 * review found.
 */
export function hasAdjacentRepeats(letter: string): boolean {
  const blocks = (letter ?? "").split(/\n{2,}/);
  let previousBody = "";
  let previousBlock = "";
  for (const block of blocks) {
    const trimmed = block.trim();
    if (!trimmed) continue;
    const comparableBlock = comparableText(trimmed.replace(/\s+/g, ""));
    if (previousBlock && comparableBlock === previousBlock) return true;
    for (const sentence of splitLetterSentences(trimmed)) {
      if (repeatsPrevious(previousBody, sentence.body)) return true;
      previousBody = sentence.body;
    }
    previousBlock = comparableBlock;
  }
  return false;
}

/**
 * Cuts the repeated stretch out of the letter, leaving the rest as it was.
 *
 * The subtraction may only remove, so the repair removes: the second copy
 * goes, the first stays. `removed` is returned because a repair nobody can
 * see is a repair nobody can check.
 */
export function dedupeFarewellLetter(letter: string): {
  letter: string;
  removed: string[];
} {
  const text = (letter ?? "").trim();
  if (!text || !hasAdjacentRepeats(text)) return { letter: text, removed: [] };

  const removed: string[] = [];
  const blocks = text.split(/\n{2,}/);
  const keptBlocks: string[] = [];
  let previousBody = "";
  let previousBlock = "";

  for (const block of blocks) {
    const trimmed = block.trim();
    if (!trimmed) continue;
    const comparableBlock = comparableText(trimmed.replace(/\s+/g, ""));
    if (previousBlock && comparableBlock === previousBlock) {
      // The whole paragraph is the one before it, written again.
      removed.push(trimmed);
      continue;
    }
    const sentences: string[] = [];
    for (const sentence of splitLetterSentences(trimmed)) {
      const repeat = repeatsPrevious(previousBody, sentence.body);
      if (!repeat) {
        sentences.push(sentence.body + sentence.end);
        previousBody = sentence.body;
        continue;
      }
      if (repeat.kind === "same" || repeat.kind === "contained") {
        removed.push(sentence.body);
        continue;
      }
      // The duplicated stretch is a prefix of this sentence: cut it and
      // keep whatever the sentence goes on to say.
      const normalizedLength = sentence.body.length;
      let cut = sentence.body;
      let cutChars = 0;
      while (cutChars < repeat.overlap) {
        cut = cut.slice(1);
        cutChars += 1;
      }
      const rest = cut.replace(/^[，,、；;：:\s]+/u, "").trim();
      removed.push(
        sentence.body
          .slice(0, normalizedLength - rest.length)
          .replace(/[，,、；;：:\s]+$/u, ""),
      );
      if (!rest) continue;
      sentences.push(rest + sentence.end);
      previousBody = rest;
    }
    if (!sentences.length) continue;
    keptBlocks.push(sentences.join(""));
    previousBlock = comparableBlock;
  }

  return { letter: keptBlocks.join("\n\n"), removed };
}

/** One thing the letter says about the wrong person. */
export interface FarewellAttributionFinding {
  /** What kind of contradiction it is. */
  rule:
    | "user-work-in-first-person"
    | "user-person-then-first-person"
    | "persona-person-in-second-person"
    | "persona-work-in-second-person";
  /** The words that made it a contradiction. */
  term: string;
  /** The clause it was found in. */
  clause: string;
}

/**
 * Who the letter's facts belong to, read from the record.
 *
 * A memory's `subject` already says whose life it is: "them" is the
 * persona's own life ("阿哲在修车店工作"), "me" is the user's ("对方持续做
 * 账并被张姐增加工作"). The words that only the user's memories use are
 * therefore words the letter may not claim as its own "I". The people
 * table says the same thing in words: a person whose relation is 「对方的
 * 上司」 belongs to the user's side, 「阿哲的同事」 to the persona's.
 */
export interface FarewellAttribution {
  /** Words that only the user's own memories use. */
  userTerms: string[];
  /**
   * Words that only the persona's own memories use (the reverse side).
   *
   * The rule runs both ways: the user's accounting may not be written as
   * the letter's "I", and the persona's work — the repair shop, the work
   * orders — may not be written as the user's life.
   */
  personaTerms: string[];
  /** The user's people, as the persona data labels them. */
  userPeople: string[];
  /** The persona's own people, as the persona data labels them. */
  personaPeople: string[];
  /** How many memories each side had, so "nothing to check" is visible. */
  userMemories: number;
  personaMemories: number;
}

/** Nothing to check against: a letter is not failed for a missing record. */
export const EMPTY_FAREWELL_ATTRIBUTION: FarewellAttribution = {
  userTerms: [],
  personaTerms: [],
  userPeople: [],
  personaPeople: [],
  userMemories: 0,
  personaMemories: 0,
};

type AttributionMemory = {
  subject?: string | null;
  title?: string | null;
  description?: string | null;
};

// i18n:allow-input — words the memory extractor uses, not copy for the product.
const ATTRIBUTION_META_WORDS = [
  "对方",
  "表示",
  "宝宝",
  "两人",
  "双方",
  "用户",
  "我们",
  "他们",
  "你们",
] as const;
const ATTRIBUTION_PRONOMINAL = /[我你他她它]/u;

function attributionText(memory: AttributionMemory): string {
  return `${memory.title ?? ""} ${memory.description ?? ""}`
    .replace(/^(阿哲|唐悦|对方|双方|两人|用户|TA)/u, "")
    .replace(/表示/gu, "")
    .trim();
}

function cjkNgrams(text: string, length: number): string[] {
  const out: string[] = [];
  for (let index = 0; index + length <= text.length; index++) {
    const gram = text.slice(index, index + length);
    if (/^[\u3400-\u4dbf\u4e00-\u9fff]+$/u.test(gram)) out.push(gram);
  }
  return out;
}

function documentFrequency(documents: string[], length: number): Map<string, number> {
  const map = new Map<string, number>();
  for (const document of documents) {
    for (const gram of new Set(cjkNgrams(document, length))) {
      map.set(gram, (map.get(gram) ?? 0) + 1);
    }
  }
  return map;
}

/** Terms that end a phrase rather than carry one; a fragment ending in one is not a word. */
// i18n:allow-input — Chinese function words, matched not rendered.
const ATTRIBUTION_GLUE_TAIL = /[了的·是在和与被给把从向又还也都就才很太更最不没有会能要想来去到上下里后前个]$/u;

/**
 * Words that say how a sentence flows, not whose life it is.
 *
 * These come out of the frequency mining like any other word, but a
 * first-person sentence can use them without saying anything about the
 * user: 「我会继续好好生活」 is the persona's own future, not the user's
 * work. A guard that flags it would degrade a correct letter, so the
 * words that carry no subject are dropped from the attribution
 * vocabulary.
 */
// i18n:allow-input — Chinese connectives and adverbs, matched not rendered.
const ATTRIBUTION_SUBJECTLESS_TERMS = new Set([
  "因此",
  "继续",
  "持续",
  "增加",
  "已经",
  "还是",
  "然后",
  "因为",
  "所以",
  "但是",
  "而且",
  "如果",
  "虽然",
  "或者",
  "另外",
  "同时",
  "开始",
  "发现",
  "觉得",
  "需要",
  "可能",
  "应该",
  "一直",
  "打算",
  "准备",
]);

function looksLikeAttributionTerm(
  term: string,
  names: { personaName: string; personNames: string[] },
): boolean {
  if (ATTRIBUTION_META_WORDS.some((word) => term.includes(word))) return false;
  if (ATTRIBUTION_SUBJECTLESS_TERMS.has(term)) return false;
  if (ATTRIBUTION_PRONOMINAL.test(term)) return false;
  if (names.personaName && term.includes(names.personaName)) return false;
  // The extractor writes 阿哲/对方 as the subject before the predicate;
  // a two-character fragment that starts with one of those characters is
  // not a word ("方在", "哲当").
  if (/^[方哲]/u.test(term)) return false;
  if (term.length === 2 && ATTRIBUTION_GLUE_TAIL.test(term)) return false;
  // A term that is built on a person's name is a name, not a work word.
  if (names.personNames.some((name) => [...name].some((char) => term.includes(char)))) {
    return false;
  }
  return true;
}

/**
 * Reads the attribution material out of a persona's memories.
 *
 * The mining is lexical on purpose: it is the same kind of floor as the
 * subtraction's new-content check, and it can be reproduced by a test. A
 * term is the user's when it appears in at least four of the user's
 * memories and in at most one memory about the persona.
 */
export function mineFarewellAttribution(
  memories: AttributionMemory[],
  options?: {
    /** The persona's name, so fragments of it are not read as words. */
    personaName?: string;
    /** The people the persona data names, and which side they are on. */
    people?: Array<{ name?: string | null; relation?: string | null }>;
  },
): FarewellAttribution {
  const personaName = options?.personaName ?? "";
  const people = options?.people ?? [];
  const userPeople: string[] = [];
  const personaPeople: string[] = [];
  for (const person of people) {
    const name = (person.name ?? "").trim();
    const relation = (person.relation ?? "").trim();
    if (!name) continue;
    if (personaName && relation.includes(personaName)) personaPeople.push(name);
    else if (/对方|用户|TA/u.test(relation)) userPeople.push(name);
  }

  const textsOf = (subject: "me" | "them") =>
    memories
      .filter((memory) => memory.subject === subject)
      .map(attributionText)
      .filter(Boolean);
  const userMemories = textsOf("me");
  const personaMemories = textsOf("them");
  const names = { personaName, personNames: [...userPeople, ...personaPeople] };

  const userTerms = mineSideTerms(userMemories, personaMemories, names).filter(
    (term) => !userPeople.some((name) => term.includes(name)),
  );
  /**
   * The same read, the other way round.
   *
   * The reviewed run's farewell and said_it letters said 「你在修车店累」
   * / 「你天天在修车店忙」 — the persona's repair shop given to the user.
   * The record says whose shop it is, so the material now carries the
   * persona's work words too — narrowed to work, so ordinary words do
   * not turn correct letters into person-attribution failures.
   */
  const personaTerms = personaWorkTerms(
    memories,
    personaMemories,
    userMemories,
    names,
    personaPeople,
    userPeople,
  );

  return {
    userTerms,
    personaTerms,
    userPeople,
    personaPeople,
    userMemories: userMemories.length,
    personaMemories: personaMemories.length,
  };
}

/**
 * The words one side of the record uses and the other side does not.
 *
 * A term is this side's when it appears in at least four of its
 * memories and in at most one memory about the other side. A shorter
 * term that appears in exactly as many memories as a longer term
 * containing it is a fragment of that term ("时增" out of "临时增加"),
 * not a word of its own.
 */
function mineSideTerms(
  documents: string[],
  otherDocuments: string[],
  names: { personaName: string; personNames: string[] },
): string[] {
  const found = new Map<string, number>();
  for (const length of [2, 3, 4]) {
    const own = documentFrequency(documents, length);
    const other = documentFrequency(otherDocuments, length);
    for (const [gram, count] of own) {
      if (!looksLikeAttributionTerm(gram, names)) continue;
      if (count < 4) continue;
      if ((other.get(gram) ?? 0) > 1) continue;
      found.set(gram, count);
    }
  }
  const entries = [...found.entries()];
  return entries
    .filter(
      ([term, count]) =>
        !entries.some(
          ([other, otherCount]) =>
            other !== term &&
            other.length > term.length &&
            other.includes(term) &&
            otherCount === count,
        ),
    )
    .map(([term]) => term)
    .sort((left, right) => right.length - left.length || left.localeCompare(right));
}

/** The attribution material for one persona, from the database. */
export async function loadFarewellAttribution(params: {
  persona: Persona;
  userId: number;
}): Promise<FarewellAttribution> {
  const { persona, userId } = params;
  const memories = await db
    .getMemoriesByPersonaId(persona.id, userId)
    .catch(() => []);
  const people = Array.isArray((persona.personaData as any)?.people)
    ? ((persona.personaData as any).people as Array<{
        name?: string | null;
        relation?: string | null;
      }>)
    : [];
  return mineFarewellAttribution(memories as AttributionMemory[], {
    personaName: persona.name,
    people,
  });
}

/**
 * The clauses of one sentence, split the way a reader takes them in.
 */
function sentenceClauses(sentence: string): string[] {
  return sentence
    .split(/[，,、：:]/u)
    .map((clause) => clause.trim())
    .filter(Boolean);
}

/**
 * How close a user-side word has to be to the letter's "我" to be read as
 * that "我"'s action.
 *
 * The word has to stand on the first-person clause's own predicate. In
 * 「我晓得张姐临时加账」 the accounting is inside a clause about 张姐,
 * not something the letter's "I" did; the same sentence with
 * 「我临时加账」 is the defect. The floor is a few characters, so
 * "我以前一直做账" is still read as the letter's own action.
 */
const FIRST_PERSON_TERM_WINDOW = 4;

/**
 * The places the persona's own life is written down as work.
 *
 * The reverse rule only reads a persona term when the record writes it in
 * a work context: 「在修车店工作」「发工资」「抢工单」. Without that
 * narrowing, a 164-memory side yields ordinary words (「下午」「主动」)
 * as well, and a correct second-person sentence would be refused for
 * saying 「你下午上班」.
 */
// i18n:allow-input — Chinese work words, matched not rendered.
const PERSONA_WORK_MARKER =
  /店|厂|公司|工单|上班|下班|工作|干活|加班|修理|修车|工资|开店|抢/u;

/** How many work-marked persona memories a term has to appear in. */
const PERSONA_WORK_MIN_TITLES = 2;

/**
 * The persona-side words the reverse rule may use.
 *
 * Mined symmetrically with the user's words, then narrowed to work words
 * that the persona's own memories write down as work (a term has to be in
 * at least two work-marked titles). Long enough to carry meaning: a
 * two-character word in a work title is usually a verb ("加班", "抢走")
 * whose second-person use is not automatically a defect.
 */
function personaWorkTerms(
  memories: AttributionMemory[],
  personaMemories: string[],
  userMemories: string[],
  names: { personaName: string; personNames: string[] },
  personaPeople: string[],
  userPeople: string[],
): string[] {
  const workTitles: string[] = [];
  for (const memory of memories) {
    if (memory.subject !== "them") continue;
    const title = (memory.title ?? "").trim();
    if (title && PERSONA_WORK_MARKER.test(title)) workTitles.push(title);
  }
  return mineSideTerms(personaMemories, userMemories, names)
    .filter((term) => !personaPeople.some((name) => term.includes(name)))
    .filter((term) => !userPeople.some((name) => term.includes(name)))
    .filter((term) => !userMemories.some((text) => text.includes(term)))
    .filter((term) => Array.from(term).length >= 3)
    .filter(
      (term) =>
        workTitles.filter((title) => title.includes(term)).length >=
        PERSONA_WORK_MIN_TITLES,
    );
}

/**
 * Speech and thought verbs that make a person's name a report rather than
 * the letter's own subject ("你说老刘又抢工单" is the user talking about
 * him; "你被老刘抢工单" is the letter putting the user in his life).
 */
const ATTRIBUTION_REPORT_VERBS =
  /晓得|知道|听说|听|记得|明白|懂|说|讲|问|聊|提|看到|看见|觉得|担心|心疼|惦记|挂念|关心/u;

/**
 * Adverbs that may stand between the letter's "我" and the helper that
 * frames a person ("我以前在张姐那里做账").
 */
const FIRST_PERSON_LEADING_ADVERBS =
  /^(?:以前|之前|从前|后来|当时|现在|平时|一直|曾经|已经|经常|总是|每天|今天|昨天|前天|刚才|刚刚|最近|上次|那次|这次|也|还|又|就|都|总)+/u;

/**
 * The helpers that put a user-side person inside a first-person action
 * without making the action theirs: location ("在张姐那里"), company
 * ("跟张姐一起"), or doing it for them ("帮张姐").
 */
const FIRST_PERSON_PERSON_FRAME = /^[在跟和给替帮同]$/u;

/**
 * Whether a user-side person between the letter's "我" and the word is
 * framed as a place or a companion — 「我在张姐那里做账」 — rather than
 * as the subject of a reported clause — 「我晓得张姐临时加账」.
 *
 * The old floor treated any user-side person between the "我" and the
 * word as somebody else's clause, so the nested form slipped through:
 * the letter's "I" was still the one doing the user's accounting. A
 * report or thought verb after the name keeps the word inside that
 * person's clause, which is not a finding.
 */
function nestedPersonFrame(between: string, person: string): boolean {
  const at = between.indexOf(person);
  if (at < 0) return false;
  const prefix = between.slice(0, at);
  const rest = between.slice(at + person.length);
  const lead = prefix.replace(FIRST_PERSON_LEADING_ADVERBS, "");
  if (!FIRST_PERSON_PERSON_FRAME.test(lead)) return false;
  return !ATTRIBUTION_REPORT_VERBS.test(rest);
}

/**
 * The user-side word written as the letter's own action, if any.
 *
 * Returns the term that follows a "我" in the clause with nothing but
 * adverbs between them — and nothing about somebody else. A user-side
 * person between the "我" and the word usually means the word belongs to
 * that person's clause ("我晓得张姐临时加账"), which is not the defect.
 * The exception is the nested place/company frame the record also writes
 * ("我在张姐那里做账"): the person is the setting, the "我" is still the
 * one doing the work, and that is a finding.
 */
function firstPersonActionTerm(
  clause: string,
  terms: string[],
  userPeople: string[],
): string | null {
  for (const term of terms) {
    let from = 0;
    for (;;) {
      const at = clause.indexOf(term, from);
      if (at < 0) break;
      from = at + 1;
      const before = clause.slice(0, at);
      // i18n:allow-input — scans a clause for the Chinese pronoun, not rendered.
      const me = before.lastIndexOf("我");
      if (me < 0) continue;
      const between = before.slice(me + 1);
      if (/[你您]/u.test(between)) continue;
      const person = userPeople.find((name) => between.includes(name));
      if (person) {
        if (nestedPersonFrame(between, person)) return term;
        continue;
      }
      if (Array.from(between).length > FIRST_PERSON_TERM_WINDOW) continue;
      return term;
    }
  }
  return null;
}

/**
 * Whether a subject-less clause about a user-side person stands on its
 * own, rather than continuing the sentence's "你".
 *
 * 「你天天做账，还被张姐临时加账加班，我都记着呢」 is one sentence
 * about the user: the middle clause has no subject because it continues
 * 「你」, and the closing clause is the persona remembering. The
 * reviewed defect — 「张姐又塞来一家公司的账，我做表做得手酸」 — puts
 * the person's clause at the head of its sentence, so the "我" that
 * follows is a new subject, and that is what rule 2 is for.
 */
function opensItsOwnSubject(
  clauses: string[],
  flags: Array<{ second: boolean }>,
  index: number,
  person: string,
): boolean {
  if (index > 0 && flags[index - 1].second) return false;
  if (index === 0) return true;
  return clauses[index].trimStart().startsWith(person);
}

/**
 * The persona's own work written as the user's life, if any.
 *
 * The reverse of `firstPersonActionTerm`: a clause that names the user
 * with a word only the persona's own work memories use
 * ("我也晓得你在修车店累" — the shop is the persona's, not the user's).
 * The check reads the part of the clause between the last "你" and the
 * word, so a clause that reports what the user said or worried about
 * ("你总担心修车店忙") is not a finding: the user's feeling about the
 * persona's work is not the user's work.
 */
function personaWorkInSecondPerson(
  clause: string,
  terms: string[],
): string | null {
  if (!/[你您]/u.test(clause)) return null;
  for (const term of terms) {
    const at = clause.indexOf(term);
    if (at < 0) continue;
    const before = clause.slice(0, at);
    // i18n:allow-input — scans a clause for the Chinese pronouns, not rendered.
    const you = Math.max(before.lastIndexOf("你"), before.lastIndexOf("您"));
    if (you < 0) continue;
    const between = before.slice(you + 1);
    if (ATTRIBUTION_REPORT_VERBS.test(between)) continue;
    return term;
  }
  return null;
}

/**
 * Finds the places where the letter gives one person's life to the other.
 *
 * The letter is written by the persona: the persona's own actions are
 * "我" and the user's are "你". Four shapes are read, all lexical:
 *
 *   1. a first-person clause using a word only the user's memories use
 *      ("我最怕临时加账"), when the word is on the clause's own
 *      predicate — not inside a clause about somebody else
 *      ("我晓得张姐临时加账");
 *   2. a user-side person named in a subject-less clause that opens its
 *      sentence, followed by a first-person clause ("张姐又塞来一家
 *      公司的账 || 我做表做得手酸"); a clause that continues the
 *      sentence's "你" ("你天天做账，还被张姐临时加账加班，我都记着
 *      呢") is not a new subject and is not a finding;
 *   3. the persona's own person named in a second-person clause as its
 *      action ("你被老刘抢工单"), unless the clause reports what the
 *      user said or knew about him ("你说老刘又抢工单");
 *   4. the mirror of 1: the persona's own work named in a clause as the
 *      user's life ("我也晓得你在修车店累"), unless the user is only
 *      reported to know or worry about it ("你总担心修车店忙").
 *
 * This is a floor, not a judge: it can only catch the words the record
 * already gives it. It runs on the letter before the user sees it, and a
 * letter that trips it degrades to the single-pass letter rather than being
 * shown.
 */
export function farewellAttributionFindings(
  letter: string,
  attribution: FarewellAttribution,
): FarewellAttributionFinding[] {
  const findings: FarewellAttributionFinding[] = [];
  const personIn = (clause: string, people: string[]) =>
    people.find((person) => clause.includes(person)) ?? null;

  for (const line of (letter ?? "").split(/\r?\n/u)) {
    for (const rawSentence of line.split(/(?<=[。！？!?；;])/u)) {
      const sentence = rawSentence.trim();
      if (!sentence) continue;
      const clauses = sentenceClauses(sentence);
      const flags = clauses.map((clause) => {
        const first = /我/u.test(clause) && !/[你您]/u.test(clause);
        const second = /[你您]/u.test(clause) && !/我/u.test(clause);
        return {
          clause,
          first,
          second,
          bare: !first && !second,
          userTerm: first
            ? firstPersonActionTerm(
                clause,
                attribution.userTerms,
                attribution.userPeople,
              )
            : null,
          userPerson: personIn(clause, attribution.userPeople),
          personaPerson: personIn(clause, attribution.personaPeople),
          personaTerm: personaWorkInSecondPerson(
            clause,
            attribution.personaTerms,
          ),
        };
      });
      flags.forEach((flag, index) => {
        if (flag.first && flag.userTerm) {
          findings.push({
            rule: "user-work-in-first-person",
            term: flag.userTerm,
            clause: flag.clause,
          });
        }
        if (flag.second && flag.personaPerson) {
          /**
           * A name the clause reports on is not a name the letter puts
           * the user in a life with.
           */
          const at = flag.clause.indexOf(flag.personaPerson);
          const before = flag.clause.slice(0, at);
          const reported = ATTRIBUTION_REPORT_VERBS.test(before);
          if (!reported) {
            findings.push({
              rule: "persona-person-in-second-person",
              term: flag.personaPerson,
              clause: flag.clause,
            });
          }
        }
        if (flag.personaTerm) {
          findings.push({
            rule: "persona-work-in-second-person",
            term: flag.personaTerm,
            clause: flag.clause,
          });
        }
        const next = flags[index + 1];
        if (!next) return;
        if (
          flag.bare &&
          flag.userPerson &&
          next.first &&
          opensItsOwnSubject(clauses, flags, index, flag.userPerson)
        ) {
          findings.push({
            rule: "user-person-then-first-person",
            term: flag.userPerson,
            clause: `${flag.clause} || ${next.clause}`,
          });
        }
      });
    }
  }
  return findings;
}

/**
 * A clause where the subtraction changed which person an action belongs
 * to (C6.6 follow-up).
 */
export interface FarewellDirectionFinding {
  /** The clause the letter wrote. */
  clause: string;
  /** The candidate clause it was cut from. */
  source: string;
  /** The person the candidate clause used. */
  candidatePerson: string;
  /** The person the letter wrote instead. */
  letterPerson: string;
}

/** Where a reader takes a sentence apart: the punctuation and the lines. */
const DIRECTION_CLAUSE_BREAK = /[，,、：:。！？!?；;\r\n]+/u;

/** The characters a Chinese letter can call a person. */
const DIRECTION_PERSON_CHAR = /[我你您]/u;

function directionClauses(text: string): string[] {
  return (text ?? "")
    .split(DIRECTION_CLAUSE_BREAK)
    .map((clause) => clause.trim())
    .filter(Boolean);
}

/**
 * One clause, with its people taken out.
 *
 * Two clauses with the same shape say the same words; where the people
 * sit is recorded as an index into the words that are left. Removing the
 * people first is what lets 「饭后陪你打游戏」 and 「饭后陪我打游戏」 be
 * compared at all — the subtraction may cut a word, and the person it
 * names is the one thing it may not change.
 */
// i18n:allow-input — the Chinese pronouns the floor matches against, not copy.
function personShape(clause: string): {
  residual: string;
  persons: Map<number, string>;
} {
  const residual: string[] = [];
  const persons = new Map<number, string>();
  for (const char of clause.replace(/\s/gu, "")) {
    if (DIRECTION_PERSON_CHAR.test(char)) {
      persons.set(residual.length, char === "您" ? "你" : char);
    } else {
      residual.push(char);
    }
  }
  return { residual: residual.join(""), persons };
}

/**
 * Whether two clauses with the same words name the same person in the
 * same place.
 *
 * `shared` means at least one place carries a person in both clauses;
 * `conflict` means the first such place carries opposite people. A place
 * only one of them fills is a cut or a rephrase, not a flip.
 */
function comparePersonShapes(
  letterPersons: Map<number, string>,
  candidatePersons: Map<number, string>,
): {
  shared: boolean;
  conflict: { candidatePerson: string; letterPerson: string } | null;
} {
  let shared = false;
  let conflict: {
    candidatePerson: string;
    letterPerson: string;
  } | null = null;
  for (const [at, letterPerson] of letterPersons) {
    const candidatePerson = candidatePersons.get(at);
    if (!candidatePerson) continue;
    shared = true;
    if (candidatePerson !== letterPerson && !conflict) {
      conflict = { candidatePerson, letterPerson };
    }
  }
  return { shared, conflict };
}

/**
 * Finds the clauses where the subtraction changed who an action belongs
 * to (C6.6 follow-up).
 *
 * The reviewed said_it letter cut the candidate 「你带我去小区北门新开
 * 的串串店，我答应十二点过去，饭后陪你打游戏」 down to 「…，答应十
 * 二点过去，饭后陪我打游戏」: the candidate's "I promised to come over
 * and play games with you" became "… and play games with me". The game
 * is not a word the record owns, so the person floor did not look at it,
 * and the coverage check passed because the rest of the clause traced
 * back — but the subtraction may only cut, it may not turn 陪你 into
 * 陪我.
 *
 * The check compares each clause of the letter with the candidate
 * clauses whose words are the same once the people are taken out, and
 * refuses a clause whose person sits where the candidate's opposite one
 * did. A clause that traces back to any candidate with the same person
 * is kept: the subtraction is allowed to cut and join.
 *
 * This is a floor like the attribution one: it reads the people in
 * Chinese clauses and says nothing about a letter written in another
 * language.
 */
export function farewellPersonDirectionFindings(
  letter: string,
  candidates: string[],
): FarewellDirectionFinding[] {
  const sources = candidates.flatMap((candidate) =>
    directionClauses(candidate).map((clause) => ({
      clause,
      ...personShape(clause),
    })),
  );
  const findings: FarewellDirectionFinding[] = [];
  for (const clause of directionClauses(letter)) {
    const shape = personShape(clause);
    if (!shape.persons.size) continue;
    // A one-character clause is too little to tell a flip from a rephrase.
    if (Array.from(shape.residual).length < 2) continue;
    let supported = false;
    let conflict: FarewellDirectionFinding | null = null;
    for (const source of sources) {
      if (source.residual !== shape.residual) continue;
      const compared = comparePersonShapes(shape.persons, source.persons);
      if (!compared.shared) continue;
      if (!compared.conflict) {
        supported = true;
        break;
      }
      if (!conflict) {
        conflict = {
          clause,
          source: source.clause,
          candidatePerson: compared.conflict.candidatePerson,
          letterPerson: compared.conflict.letterPerson,
        };
      }
    }
    if (!supported && conflict) findings.push(conflict);
  }
  return findings;
}

/**
 * The candidates the person check accepts (C6.6).
 *
 * The check runs in two places now.
 *
 * It runs on the first pass's own output, before the subtraction can
 * keep anything: the reviewed run's said_it candidates contained
 * 「我做账本来就忙」 (the user's accounting as the letter's "I") and its
 * not_afraid candidates contained 「你在修车店累不累」 (the persona's own
 * shop as the user's life). The subtraction may only cut, so a line that
 * wrong cannot be repaired downstream — it has to be refused here.
 *
 * And it runs on every retried subtraction, whatever refused the first
 * answer. The retry used to be cleaned only for `person-attribution`;
 * when the refusal was `raw-candidates` the retry was handed the same
 * defective material, so it answered with the same defect twice.
 *
 * The floor is the same lexical floor that judges the letter, applied to
 * the material the letter is cut from.
 *
 * The cleaned set is what the passes get, even when it is short. The
 * floor used to hand the whole list back when fewer than three lines
 * survived, which is the one thing cleaning exists to prevent: the
 * subtraction may only cut, so a wrong-person line it is given cannot be
 * repaired downstream. An empty set does not go to a pass at all; the
 * two-pass path reports itself degraded honestly instead of writing from
 * the lines the check refused (C6.6 follow-up).
 */
export function cleanFarewellCandidates(
  candidates: FarewellCandidate[],
  attribution: FarewellAttribution,
): { candidates: FarewellCandidate[]; dropped: FarewellCandidate[] } {
  const dropped: FarewellCandidate[] = [];
  const kept: FarewellCandidate[] = [];
  for (const candidate of candidates) {
    if (farewellAttributionFindings(candidate.text, attribution).length > 0) {
      dropped.push(candidate);
    } else {
      kept.push(candidate);
    }
  }
  return { candidates: kept, dropped };
}

/**
 * The name this function had when it was only applied to a retry.
 *
 * Kept so the callers and tests that predate the first-pass check keep
 * reading the same thing; both names are the same check.
 */
export const retryableFarewellCandidates = cleanFarewellCandidates;

/**
 * The anchors, with the ones about the user marked.
 *
 * The two-pass prompt used to render every anchor the same way, so an
 * anchor about the user's work ("对方持续做账并被张姐增加工作") looked
 * like a fact about the persona — and the first pass wrote it as one
 * ("张姐又塞来一家公司的账，我做表做得手酸"). The ordinary-memory renderer
 * already marks the user's memories; this is the same marker for the
 * anchor block, which is the block the reviewed candidates pulled from.
 */
function formatAnchorsForFarewell(
  anchors: Array<AttributionMemory & { category?: string | null }>,
  locale: Locale,
): string {
  const facts = anchors.filter((memory) => memory.subject !== "said");
  if (!facts.length) return "";
  const separator = locale === "en" ? ": " : "：";
  const lines = facts.map((memory) => {
    const description = memory.description
      ? `${separator}${memory.description}`
      : "";
    const whose =
      memory.subject === "me"
        ? copy(locale, "prompt.memoryMarkerAboutUser")
        : "";
    return `- ${memory.title ?? ""}${description}${whose}`;
  });
  return [
    copy(locale, "prompt.anchorSectionHeading"),
    ...lines,
    copy(locale, "prompt.anchorNoHallucinationRule"),
  ].join("\n");
}

/**
 * What is wrong with this two-pass letter, if anything.
 *
 * `kept` is only passed when the caller has the subtraction's own report:
 * an empty kept list means the second pass kept none of the candidates it
 * was given, whatever sentence it printed as the letter.
 */
export function farewellLetterProblem(params: {
  letter: string;
  kept?: string[];
  kind: FarewellKind;
  /** Whose memories are whose; absent means there is nothing to compare. */
  attribution?: FarewellAttribution;
  /**
   * The candidate lines the letter was cut from (C6.6 follow-up).
   *
   * The attribution floor reads whose work a word is; it cannot see an
   * action both people share, so a subtraction that flipped 「陪你」 to
   * 「陪我」 passed it. When the material is here, the letter is read
   * against it and the flip is refused as `person-attribution`.
   */
  candidates?: string[];
}): FarewellLetterProblem | null {
  const text = (params.letter ?? "").trim();
  if (!text) return "letter-too-short";
  if (params.kept && params.kept.length === 0) return "empty-kept";
  if (letterLength(text) < FAREWELL_MIN_LETTER_CHARS) return "letter-too-short";
  if (!KIND_LANDING[params.kind].test(text)) return "kind-missed";
  if (hasAdjacentRepeats(text)) return "duplicate-sentences";
  if (
    params.attribution &&
    farewellAttributionFindings(text, params.attribution).length > 0
  ) {
    return "person-attribution";
  }
  if (
    params.candidates?.length &&
    farewellPersonDirectionFindings(text, params.candidates).length > 0
  ) {
    return "person-attribution";
  }
  return null;
}

/**
 * Gathers what the letter is written from.
 *
 * Both passes are written from the same material, so it is assembled
 * once, here. The milestones are asked for by name: a farewell that only
 * mentions the persona's catchphrases is not a letter.
 */
export async function assembleFarewellContext(params: {
  persona: Persona;
  userId: number;
  locale?: Locale;
  /** The reference time, so that a caller can ask for a fixed moment. */
  now?: Date;
}): Promise<FarewellContext> {
  const { persona, userId } = params;
  const locale = params.locale ?? "zh";

  const milestones = await db
    .getMemoriesByPersonaId(persona.id, userId)
    .catch(() => []);
  const milestoneText = milestones
    .filter((m) => m.category === "milestone" || m.category === "anniversary")
    .map((m) => `${m.title} ${m.description ?? ""}`)
    .join(" ");
  const query = `${persona.name} ${milestoneText}`.trim();

  const memories = await retrieveMemories({
    personaId: persona.id,
    userId,
    userMessage: query,
    locale,
    now: params.now?.getTime(),
  }).catch(() => []);

  const summary = await db
    .getLatestChatSummary(persona.id, userId)
    .catch(() => null);
  const summaryText = summary?.summary ?? "";

  /**
   * The anchors and the ordinary memories, told apart.
   *
   * They used to be the same list twice: every memory was rendered into
   * both sections, so the farewell prompt carried each one twice, and
   * the ordinary ones sat inside the anchor section — which carries the
   * rule that these are facts that must hold. A loosely-matched memory
   * was presented to the model as an immutable truth.
   */
  const { anchors, ordinary } = splitMemorySections(memories);

  return {
    anchorSection: formatAnchorsForFarewell(anchors, locale),
    memorySection: formatMemoriesForPrompt(ordinary, locale),
    summarySection: summaryText
      ? `${copy(locale, "prompt.summarySectionHeading")}\n${summaryText}`
      : "",
    memoryCount: memories.length,
  };
}

/**
 * A compact description of who this person is.
 *
 * The candidate prompt needs the persona's voice, not the whole system
 * prompt. The full prompt carries the conversation rules, the memory
 * sections and the state description, and a prompt that describes
 * everything describes nothing. What has to survive into this slot is the
 * way she talks — her personality, her rhythm, the words she reaches for,
 * and the way she is imperfect in the state she is in.
 */
export function describePersonaForCandidates(
  persona: Persona,
  locale: Locale = "zh",
): string {
  /**
   * The persona's data, read safely.
   *
   * It used to be read raw — so a `catchphrases` that was a string
   * instead of a list threw, and a `microRules` that was not a list
   * threw. The throw was swallowed by the caller, so the user silently
   * got the degraded single-pass letter, and the reason was logged as
   * "the model failed".
   *
   * The fields are read as they are, and not filled in: a prompt that
   * describes everything describes nothing, so only what she has is put
   * in it.
   */
  const raw = (persona as any).personaData ?? {};
  const personality = toText(raw.personality);
  const speakingStyle = toText(raw.speakingStyle);
  const catchphrases = toStringList(raw.catchphrases ?? raw.catchPhrase);
  const nickname = toText(raw.nickname);
  const sections: string[] = [persona.name];

  if (personality) {
    sections.push(
      `${copy(locale, "prompt.personalityHeading")}\n${personality}`,
    );
  }
  if (speakingStyle) {
    sections.push(
      `${copy(locale, "prompt.speakingStyleHeading")}\n${speakingStyle}`,
    );
  }
  sections.push(
    copy(locale, "prompt.catchphrases", {
      value:
        catchphrases.join(locale === "en" ? ", " : "、") ||
        copy(locale, "prompt.noCatchphrases"),
    }),
  );
  sections.push(
    copy(locale, "prompt.nickname", {
      value: nickname || copy(locale, "prompt.noNickname"),
    }),
  );

  // The imperfection of the state she is in right now, and the rules she
  // discriminates by: the two things that make a sentence sound like her
  // rather than like a person in general.
  const imperfection = renderImperfection(
    selectImperfection(
      normalizeImperfectionProfile(raw.imperfectionProfile, locale),
      persona.emotionalState,
    ),
    typeof raw.realismLevel === "number" ? raw.realismLevel : 70,
    locale,
  );
  if (imperfection) sections.push(imperfection);

  const rules = renderMicroRules(normalizeMicroRules(raw.microRules), locale);
  if (rules) sections.push(rules);

  return sections.join("\n");
}

/**
 * The first pass: five sentences this person would say but has never said.
 *
 * The temperature is high on purpose. A candidate that could have been
 * said any day is not worth writing a farewell around, and a model that
 * is being careful produces those by the dozen.
 */
export async function buildFarewellCandidates(params: {
  persona: Persona;
  userId: number;
  locale?: Locale;
  now?: Date;
  /** Cancels the request when the budget runs out. */
  signal?: AbortSignal;
}): Promise<FarewellCandidate[]> {
  const { persona, userId } = params;
  const locale = params.locale ?? "zh";

  const context = await assembleFarewellContext({
    persona,
    userId,
    locale,
    now: params.now,
  });
  const memories = [
    context.anchorSection,
    context.memorySection,
    context.summarySection,
  ]
    .filter(Boolean)
    .join("\n\n");

  /**
   * The persona and the memories are material.
   *
   * They are distilled from the uploaded chat log — so they are text
   * the user did not write — and they used to go into the system
   * message unmarked. A line in an uploaded log could therefore steer
   * the farewell, which is the ritual's most important artefact.
   *
   * They are fenced now, the way the rest of the app fences material.
   */
  /**
   * The ending is part of the prompt (C6.6).
   *
   * The first pass used to be written without it, so the candidates for
   * four different endings were the same kind of sentence. It stays
   * outside the fenced material: this is an instruction, not a fact
   * about the person.
   */
  const kind = resolveFarewellKind(persona);
  const systemPrompt = [
    copy(locale, "prompts.farewellCandidates", {
      persona: asMaterial(describePersonaForCandidates(persona, locale), locale),
      memories: asMaterial(memories, locale),
    }),
    farewellKindSection(persona, locale),
    /**
     * Whose life each sentence is. The reviewed candidates gave the
     * user's work to the persona's "I"; the record says whose work it
     * is, and this is the instruction that tells the first pass to keep
     * that straight.
     */
    copy(locale, "prompts.farewellPersonRule"),
    /**
     * The same rule at the candidate stage (C6.6).
     *
     * The generic person rule above reads as advice for the letter; the
     * first pass writes separate candidate lines, and the reviewed run
     * wrote the wrong person in two of the four candidate lists
     * (「我做账本来就忙」, 「你在修车店累不累」). The subtraction may
     * only cut, so a candidate that already has the wrong person is
     * refused by the candidate check below it — this is the paragraph
     * that tells the first pass how not to write one.
     */
    copy(locale, "prompts.farewellCandidatePersonRule"),
  ]
    .filter(Boolean)
    .join("\n\n");
  /**
   * The ending is repeated beside the ask.
   *
   * The reviewed round's first pass wrote six ordinary life sentences for
   * every ending: the ending was in the system prompt, but the short
   * user prompt that actually says what to write did not mention it. The
   * subtraction then had no ending to cut towards, so it ended on the
   * wrong thing or appended one of its own. Repeating the ending here is
   * what makes the candidate list carry it.
   */
  const userPrompt = [
    copy(locale, "prompts.farewellCandidatesUser"),
    copyKey(locale, `prompt.farewellKind.${kind}`),
  ]
    .filter(Boolean)
    .join("\n\n");

  const raw = await invokeFarewellModel({
    userId,
    providerName: persona.llmProvider ?? undefined,
    messages: [
      { role: "system", content: systemPrompt },
      { role: "user", content: userPrompt },
    ],
    options: {
      temperature: FAREWELL_CANDIDATE_TEMPERATURE,
      maxTokens: 1024,
      signal: params.signal,
    },
  });

  return parseFarewellCandidates(raw);
}

/**
 * The second pass: subtraction.
 *
 * The candidates go in, a letter comes out, and the letter may only be
 * made of what the candidates already said. What survived and what was
 * cut is reported back, because a subtraction nobody can see is a
 * subtraction nobody can check.
 */
export async function editFarewellCandidates(params: {
  persona: Persona;
  userId: number;
  candidates: FarewellCandidate[];
  locale?: Locale;
  now?: Date;
  /** Cancels the request when the budget runs out. */
  signal?: AbortSignal;
  /**
   * The bounded retry (C6.6).
   *
   * The first answer is judged by the subtraction's guard. When it fails,
   * the pass is asked once more under a prompt that says the same
   * no-new-content rule in the sharpest words it has. The strict prompt
   * does not relax the guard — it only gives the model a second chance to
   * obey it before the letter degrades to the single-pass fallback.
   */
  strict?: boolean;
  /**
   * The clauses the previous answer was refused for (C6.6).
   *
   * The retry used to repeat the same person rule in the same words and
   * got the same defect back. Naming the exact clause the guard refused
   * turns "do it again" into "this is the line that was wrong".
   */
  personFindings?: string[];
  /**
   * The clauses whose person direction the previous answer flipped
   * (C6.6 follow-up).
   *
   * The person findings name whose work a word is; a direction flip on
   * an action both people can do needs its own words — which candidate
   * clause became which letter clause, and whose person moved where.
   */
  directionFindings?: string[];
}): Promise<FarewellDraft> {
  const { persona, userId, candidates } = params;
  const locale = params.locale ?? "zh";
  const kind = resolveFarewellKind(persona);

  /**
   * The second pass gets the ending too (C6.6).
   *
   * The subtraction's base is neutral now — "this is the last time it
   * gets said" is true of a farewell and false of the other three — so
   * the ending paragraph is what tells this pass what it is cutting
   * towards.
   */
  const systemPrompt = [
    copy(
      locale,
      params.strict ? "prompts.farewellEditStrict" : "prompts.farewellEdit",
      {
        candidates: JSON.stringify(
          candidates.map((c) => c.text),
          null,
          2,
        ),
      },
    ),
    farewellKindSection(persona, locale),
    copy(locale, "prompts.farewellPersonRule"),
    params.personFindings?.length
      ? copy(locale, "prompts.farewellEditPersonFix", {
          details: asMaterial(params.personFindings.join("\n"), locale),
        })
      : "",
    params.directionFindings?.length
      ? copy(locale, "prompts.farewellEditDirectionFix", {
          details: asMaterial(params.directionFindings.join("\n"), locale),
        })
      : "",
  ]
    .filter(Boolean)
    .join("\n\n");
  /**
   * The ending is beside the ask here too.
   *
   * The system prompt carries it, but the one-line user prompt is what
   * this pass answers, and the reviewed round's second pass ended the
   * letter on a closing line of its own instead of the ending. Repeating
   * it here says which sentence the letter has to finish on.
   */
  const userPrompt = [
    copy(locale, "prompts.farewellEditUser"),
    copyKey(locale, `prompt.farewellKind.${kind}`),
  ]
    .filter(Boolean)
    .join("\n\n");

  const raw = await invokeFarewellModel({
    userId,
    providerName: persona.llmProvider ?? undefined,
    messages: [
      { role: "system", content: systemPrompt },
      { role: "user", content: userPrompt },
    ],
    options: {
      // No temperature is set here on purpose. The second pass is a cut,
      // not a creation, and the provider's own default is lower than the
      // heat the first pass needs. What actually keeps the pass from
      // adding is the check on the answer, not the dial.
      maxTokens: 2048,
      signal: params.signal,
    },
  });

  return parseFarewellEdit(raw, candidates);
}

/**
 * The problems a stricter second pass may actually fix.
 *
 * The retry is for the reviewed failure: the second pass added material
 * of its own, or wrote the wrong person, or duplicated a stretch — all
 * three are "the pass did not follow the subtraction rule" and can be
 * answered with "do it again, literally". A letter that is too short or
 * whose kept list is empty is not a disobedient pass; another call would
 * spend the goodbye budget on the same answer.
 */
const RETRYABLE_FAREWELL_PROBLEMS: ReadonlySet<FarewellFallbackReason> = new Set([
  "raw-candidates",
  "person-attribution",
  "duplicate-sentences",
  "kind-missed",
]);

/**
 * What is wrong with the answer the second pass just gave, if anything.
 *
 * The subtraction's own guards, read in one place so the first answer and
 * the retried answer are judged by exactly the same rules — the retry is
 * a second chance to obey them, not a lower bar. The candidates are the
 * lines the answer was cut from, so the person-direction floor reads the
 * same material the pass was given (C6.6 follow-up).
 */
function judgeTwoPassDraft(
  draft: FarewellDraft,
  kind: FarewellKind,
  attribution: FarewellAttribution,
  candidates: string[],
): FarewellFallbackReason | null {
  if (!draft.letter.trim()) return "model-failed";
  if (draft.rawFallback) return "raw-candidates";
  return farewellLetterProblem({
    letter: draft.letter,
    kept: draft.kept,
    kind,
    attribution,
    candidates,
  });
}

/**
 * The letter, written in two passes.
 *
 * `degraded` means the two passes did not produce a letter: the first
 * pass found nothing, the second failed, or the budget ran out. The
 * letter is then the best the two passes managed — the candidates joined
 * together — and the caller is free to fall back to the ordinary
 * single-pass letter, which is what the product did before.
 *
 * The second pass is asked once more under a stricter prompt when its
 * first answer is rejected (C6.6). The reviewed run's second pass kept
 * adding a closing paragraph of its own — three of the four letters were
 * thrown away by the no-new-content guard — so the retry is what gives
 * the main path a second chance at the same rule. It is bounded (one
 * retry), it stays inside the same budget, and its answer goes through
 * the same guard.
 */
export async function writeFarewellLetterInTwoPasses(params: {
  persona: Persona;
  userId: number;
  locale?: Locale;
  now?: Date;
}): Promise<{
  letter: string;
  draft: FarewellDraft | null;
  degraded: boolean;
  /** Why it degraded, when it did. */
  reason?: FarewellFallbackReason;
  /** Whether the second pass was asked a second time. */
  retried?: boolean;
  /**
   * The first-pass candidate lines the person check refused (C6.6).
   *
   * Returned so the acceptance run can show the check working on the
   * material the model actually wrote, not only in a unit test.
   */
  droppedCandidates?: string[];
  /**
   * The attribution material the letter was checked against.
   *
   * Returned so the caller's own check at the seam (C6.6) reads the same
   * record instead of loading it again.
   */
  attribution?: FarewellAttribution;
}> {
  const locale = params.locale ?? "zh";
  const attribution = await loadFarewellAttribution({
    persona: params.persona,
    userId: params.userId,
  });
  let generated: FarewellCandidate[] = [];
  let retried = false;
  let droppedCandidates: string[] = [];

  try {
    const outcome = await withinBudget(async (signal) => {
      generated = await buildFarewellCandidates({ ...params, locale, signal });
      if (!generated.length) {
        return {
          draft: null as FarewellDraft | null,
          problem: null as FarewellFallbackReason | null,
        };
      }
      const kind = resolveFarewellKind(params.persona);
      /**
       * The first pass's own output is checked before the subtraction
       * runs (C6.6).
       *
       * The subtraction may only cut, so a candidate line that already
       * gives one person's life to the other cannot be repaired by it —
       * it can only be kept or dropped. The reviewed run's said_it
       * candidates carried 「我做账本来就忙」 and its not_afraid
       * candidates carried 「你在修车店累不累」, and the guard refusing
       * the letter afterwards left the defective material in place for
       * the retry. Refusing it here is the same rule applied to what the
       * letter is cut from. The cleaned set is what is written from even
       * when it is short — the floor used to hand the whole list back
       * below three lines, which is the one thing the check exists to
       * prevent (C6.6 follow-up).
       */
      const firstPass = cleanFarewellCandidates(generated, attribution);
      if (firstPass.dropped.length) {
        droppedCandidates = firstPass.dropped.map(
          (candidate) => candidate.text,
        );
        console.warn(
          `[Graduation] The first-pass candidate check drops ${firstPass.dropped.length} candidate line(s) that give one person's life to the other.`,
        );
      }
      const material = firstPass.candidates;
      if (!material.length) {
        // Every candidate line gave one person's life to the other. The
        // subtraction may only cut, so there is nothing honest to write
        // from: the path reports itself degraded instead of handing the
        // refused lines on (C6.6 follow-up).
        console.warn(
          "[Graduation] Every first-pass candidate line was refused by the person check; the two-pass letter degrades instead of writing from them.",
        );
        return {
          draft: null as FarewellDraft | null,
          problem: "person-attribution" as FarewellFallbackReason,
        };
      }
      const edit = (
        strict: boolean,
        retryCandidates: FarewellCandidate[] = material,
        personFindings: string[] = [],
        directionFindings: string[] = [],
      ) =>
        editFarewellCandidates({
          ...params,
          locale,
          candidates: retryCandidates,
          signal,
          strict,
          personFindings,
          directionFindings,
        });
      let draft = await edit(false);
      let problem = judgeTwoPassDraft(
        draft,
        kind,
        attribution,
        material.map((candidate) => candidate.text),
      );
      if (problem && RETRYABLE_FAREWELL_PROBLEMS.has(problem)) {
        // One bounded retry under the stricter prompt, same budget, same
        // guard. If this answer is rejected too, the path degrades.
        retried = true;
        /**
         * Every retry gets the material cleaned, whatever refused the
         * first answer (C6.6).
         *
         * The retry used to be cleaned only for `person-attribution`.
         * The reviewed run's said_it and not_afraid answers were refused
         * for `raw-candidates`, so the retry was handed the same
         * wrong-person candidate lines and wrote the same defect back.
         * The material is the first pass's output either way, so the
         * person check is applied to it on both triggers.
         *
         * The clauses of the refused answer are named back to the pass
         * when there are any: a retry that only repeats the rule has no
         * reason to answer differently. A direction flip is named with
         * both clauses, because "do it again" does not say which way the
         * people went wrong (C6.6 follow-up).
         */
        const personFindings = farewellAttributionFindings(
          draft.letter,
          attribution,
        ).map((finding) => finding.clause);
        const directionFindings = farewellPersonDirectionFindings(
          draft.letter,
          material.map((candidate) => candidate.text),
        ).map((finding) =>
          copy(locale, "prompts.farewellDirectionFinding", {
            source: finding.source,
            clause: finding.clause,
            from: finding.candidatePerson,
            to: finding.letterPerson,
          }),
        );
        const cleaned = cleanFarewellCandidates(generated, attribution);
        draft = await edit(
          true,
          cleaned.candidates,
          personFindings,
          directionFindings,
        );
        problem = judgeTwoPassDraft(
          draft,
          kind,
          attribution,
          cleaned.candidates.map((candidate) => candidate.text),
        );
      }
      return { draft, problem };
    }, FAREWELL_TWO_PASS_TIMEOUT_MS);

    if (!generated.length) {
      // There was nothing to write the letter from. The single-pass
      // letter is still a letter.
      return {
        letter: "",
        draft: null,
        degraded: true,
        reason: "empty-candidates",
        retried,
        droppedCandidates,
        attribution,
      };
    }
    if (!outcome.draft) {
      // The candidates exist and the second pass still could not deliver
      // a letter: the path as a whole is unavailable, not merely short.
      // A refusal of the material itself is reported as the reason it is
      // — the person check leaves nothing to write from honestly.
      return {
        letter: outcome.problem ? "" : joinCandidates(generated),
        draft: null,
        degraded: true,
        reason: outcome.problem ?? "two-pass-unavailable",
        retried,
        droppedCandidates,
        attribution,
      };
    }
    if (outcome.problem) {
      /**
       * The subtraction is checked before it is believed (C6.6).
       *
       * The reviewed two-pass letters were rejected for material the
       * candidates never contained, for a duplicate stretch, and for
       * giving the user's work to the letter's "I". Each is caught here,
       * after the one retry, and the reason is reported so the fallback
       * rate can be counted.
       */
      return {
        letter: outcome.draft.letter.trim(),
        draft: outcome.draft,
        degraded: true,
        reason: outcome.problem,
        retried,
        droppedCandidates,
        attribution,
      };
    }
    return {
      letter: outcome.draft.letter.trim(),
      draft: outcome.draft,
      degraded: false,
      retried,
      droppedCandidates,
      attribution,
    };
  } catch (e) {
    const reason: FarewellFallbackReason =
      e instanceof FarewellTimeoutError ? "timeout" : "model-failed";
    console.warn(
      `[Graduation] The two-pass farewell could not be written (${reason}):`,
      (e as Error).message,
    );
    return {
      letter: joinCandidates(generated),
      draft: null,
      degraded: true,
      reason,
      retried,
      droppedCandidates,
      attribution,
    };
  }
}

/**
 * Reads the first pass's answer.
 *
 * A model asked for five sentences will hand them over as a JSON array,
 * as a numbered list, or one per line, and which one it chooses is not
 * something the prompt can pin down. All three are read, because a
 * farewell that failed on formatting would be a silly way to lose one.
 */
export function parseFarewellCandidates(raw: string): FarewellCandidate[] {
  const text = stripCodeFence((raw ?? "").trim());
  if (!text) return [];

  const fromJson = parseCandidatesFromJson(text);
  if (fromJson.found && fromJson.candidates.length) {
    return dedupeCandidates(fromJson.candidates);
  }

  // The model tried to answer with JSON and the answer does not parse.
  // That is not a sentence, and reading the brackets as one would put
  // noise into the letter.
  //
  // But a list numbered in square brackets is not a JSON attempt — it is
  // the third shape of the same list, and the line reader below knows
  // how to strip "[1]" off the front of it. So the two are told apart
  // before either is given up on: a line that opens with a bracketed
  // number is a numbered list, and anything else that opens with a
  // bracket is a broken JSON.
  if (/^[[{]/.test(text) && !/^\s*[\[(（]\s*\d{1,3}\s*[\])）]/.test(text)) {
    return [];
  }

  const lines = text.split(/\r?\n/);
  const out: FarewellCandidate[] = [];
  for (const line of lines) {
    const cleaned = cleanCandidateText(line);
    if (cleaned && hasContent(cleaned)) {
      out.push({ text: cleaned, confidence: DEFAULT_CANDIDATE_CONFIDENCE });
    }
  }
  return dedupeCandidates(out);
}

/**
 * Reads the second pass's answer.
 *
 * The model is asked for JSON and usually gives it, but it wraps it in a
 * code fence or explains itself first often enough that the block has to
 * be dug out rather than assumed.
 */
export function parseFarewellEdit(
  raw: string,
  candidates: FarewellCandidate[],
): FarewellDraft {
  const candidateTexts = candidates.map((c) => c.text);

  const block = extractBalanced(raw ?? "", "{", "}");
  let parsed: any = null;
  if (block) {
    try {
      parsed = JSON.parse(block);
    } catch {
      parsed = null;
    }
  }

  // An answer that cannot be read cannot be cut. The candidates are then
  // the letter — which is the honest outcome: they were written for this
  // moment and nothing has been added to them.
  //
  // But it is not a *letter* either: it is the sentences the model
  // proposed, one after another. The caller has to be told, so it can
  // say so — the run reported itself as a success, and the graduation
  // page presented five disjoint sentences as the farewell letter.
  if (!parsed || typeof parsed !== "object") {
    return {
      letter: candidateTexts.join("\n"),
      kept: [...candidateTexts],
      removed: [],
      rawFallback: true,
    };
  }

  const letter = typeof parsed.letter === "string" ? parsed.letter.trim() : "";
  const kept = matchLinesToCandidates(
    normalizeLineList(parsed.kept),
    candidateTexts,
  );
  const removed = matchLinesToCandidates(
    normalizeLineList(parsed.removed),
    candidateTexts,
  ).filter((line) => !kept.includes(line));

  // The second pass may only subtract. A letter that carries material
  // the candidates never had is not a shorter letter, it is a different
  // letter — the love letter this whole design exists to avoid. So the
  // answer is not trusted: the kept lines are used instead.
  if (letter && !introducesNewContent(letter, candidateTexts)) {
    /**
     * The subtraction still duplicated a stretch (C6.6).
     *
     * The reviewed letter opened with 「怕天黑前还对不完。怕天黑前还对
     * 不完」: the model wrote the same clause at the end of one sentence
     * and the start of the next while joining candidates. A duplicate is
     * material the second pass failed to cut, so the repair cuts it —
     * it can only ever remove words, so the no-new-content rule the
     * letter just passed is not weakened by doing this.
     */
    const deduped = dedupeFarewellLetter(letter);
    return {
      letter: deduped.letter,
      kept,
      removed,
      ...(deduped.removed.length ? { deduped: deduped.removed } : {}),
    };
  }

  const fallback = kept.length ? kept : candidateTexts;
  return {
    letter: fallback.join("\n"),
    kept,
    removed,
    // The letter is the raw candidates, not a letter. The caller is
    // told, so it can say so.
    rawFallback: true,
  };
}

/**
 * Whether the letter says something the candidates never said.
 *
 * The check is lexical rather than semantic, because there is no model
 * left to ask: the letter is compared against everything the candidates
 * contained, and a stretch of it that cannot be traced back to them is
 * treated as new material. The threshold is deliberately forgiving of
 * rewording — the second pass is allowed to rephrase — and strict about
 * whole sentences that came from nowhere.
 */
export function introducesNewContent(
  letter: string,
  candidates: string[],
): boolean {
  const segments = splitIntoSegments(letter);
  if (!segments.length) return false;

  const pool = buildCoveragePool(candidates);
  return segments.some((segment) => !isCoveredBy(segment, pool));
}

/**
 * Runs the work under a budget.
 *
 * The provider is asked to stop when the budget runs out, and the caller
 * is released either way: a request that never comes back must not be
 * able to hold the goodbye hostage.
 */
async function withinBudget<T>(
  work: (signal: AbortSignal) => Promise<T>,
  timeoutMs: number,
): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expiry = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new FarewellTimeoutError(timeoutMs));
    }, timeoutMs);
  });

  try {
    return await Promise.race([work(controller.signal), expiry]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Writes with the user's own provider.
 *
 * The same plumbing the conversation uses: the provider the user
 * configured, invoked through the service so the retry policy stays in
 * one place. A letter written with the server's key would be a letter
 * the user did not pay for, from a key they never set.
 */
async function invokeFarewellModel(params: {
  userId: number;
  providerName?: string;
  messages: LLMMessage[];
  options?: LLMOptions;
}): Promise<string> {
  const provider = await resolveProviderForUser({
    userId: params.userId,
    providerName: params.providerName,
  });
  if (!provider) {
    throw new Error("No LLM provider is available for this user.");
  }
  const response = await llmService.invokeWithProvider(provider, {
    messages: params.messages,
    options: { ...params.options, purpose: "letter" },
    usage: { userId: params.userId },
  });
  return response ?? "";
}

function joinCandidates(candidates: FarewellCandidate[]): string {
  return candidates.map((c) => c.text).join("\n");
}

/**
 * Reads a candidate out of a JSON value.
 *
 * The array may hold plain strings or objects with the sentence and a
 * confidence; both are read, because the prompt asks for the sentences
 * alone and only some models add the rest.
 */
function toCandidate(value: unknown): FarewellCandidate | null {
  if (typeof value === "string") {
    const text = cleanCandidateText(value);
    return text ? { text, confidence: DEFAULT_CANDIDATE_CONFIDENCE } : null;
  }
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    const raw = record.text ?? record.line ?? record.sentence ?? record.content;
    const text = cleanCandidateText(typeof raw === "string" ? raw : "");
    if (!text) return null;
    const confidence = Number(record.confidence);
    return {
      text,
      confidence: Number.isFinite(confidence)
        ? Math.max(0, Math.min(1, confidence))
        : DEFAULT_CANDIDATE_CONFIDENCE,
    };
  }
  return null;
}

function parseCandidatesFromJson(text: string): {
  found: boolean;
  candidates: FarewellCandidate[];
} {
  const arrayText = extractBalanced(text, "[", "]");
  if (arrayText) {
    try {
      const parsed = JSON.parse(arrayText);
      if (Array.isArray(parsed)) {
        return {
          found: true,
          candidates: parsed
            .map(toCandidate)
            .filter((c): c is FarewellCandidate => !!c),
        };
      }
    } catch {
      // Not JSON after all — the other shapes are tried.
    }
  }

  const objectText = extractBalanced(text, "{", "}");
  if (objectText) {
    try {
      const parsed = JSON.parse(objectText);
      const list = parsed?.candidates ?? parsed?.lines ?? parsed?.items;
      if (Array.isArray(list)) {
        return {
          found: true,
          candidates: list
            .map(toCandidate)
            .filter((c): c is FarewellCandidate => !!c),
        };
      }
    } catch {
      // Not JSON after all.
    }
  }

  return { found: false, candidates: [] };
}

/**
 * Removes the code fence a model wrapped its answer in.
 *
 * The fence is packaging, and a line of it is not something anybody
 * said.
 */
function stripCodeFence(text: string): string {
  return text.replace(/^```[^\n]*$/gm, "").trim();
}

/** Whether a line carries anything that could be said. */
function hasContent(text: string): boolean {
  return /[\p{L}\p{N}]/u.test(text);
}

/**
 * Removes the packaging around a candidate.
 *
 * Numbering, quotes and stray punctuation are the model's formatting,
 * not the sentence. The sentence's own ending is kept: a half-finished
 * line and a full stop are different voices, and a farewell is made of
 * exactly that difference.
 */
export function cleanCandidateText(raw: string): string {
  let text = (raw ?? "").trim();
  // The numbering comes off in every shape it arrives in — "1.", "(1)",
  // "1）", and "[1]". The square bracket was missing, which meant a list
  // numbered that way kept its numbers on the front of every sentence.
  text = text.replace(
    /^\s*(?:\d{1,3}\s*[.、,，)）:：]|[\[(（]\s*\d{1,3}\s*[\])）]|[-*•·—]\s*)/u,
    "",
  );
  text = text.replace(/^[\s"'“”‘’「『]+/u, "");
  text = text.replace(/[\s"'“”‘’「」『』`*_~，,、；;：:]+$/u, "");
  return stripUnbalancedClosers(text).trim();
}

/** Removes a closing bracket that was never opened. */
function stripUnbalancedClosers(text: string): string {
  const pairs: Array<[string, string]> = [
    ["（", "）"],
    ["(", ")"],
    ["【", "】"],
    ["[", "]"],
    ["《", "》"],
    ["〈", "〉"],
  ];
  let out = text;
  let changed = true;
  while (changed && out.length) {
    changed = false;
    for (const [open, close] of pairs) {
      if (!out.endsWith(close)) continue;
      const opens = countChar(out, open);
      const closes = countChar(out, close);
      if (closes > opens) {
        out = out.slice(0, -1).trimEnd();
        changed = true;
      }
    }
  }
  return out;
}

function countChar(text: string, char: string): number {
  let count = 0;
  for (const ch of text) if (ch === char) count++;
  return count;
}

/** Drops the candidates that say the same thing. */
function dedupeCandidates(
  candidates: FarewellCandidate[],
): FarewellCandidate[] {
  const seen = new Set<string>();
  const out: FarewellCandidate[] = [];
  for (const candidate of candidates) {
    const key = candidate.text.replace(/\s+/g, "");
    if (!key || seen.has(key)) continue;
    // Two candidates that are nearly the same sentence are one candidate
    // written twice. Five of the same sentence is not five sentences,
    // and a letter made of them is a letter with nothing in it — so a
    // rewrite of a line already kept is dropped.
    if (out.some((kept) => similarity(kept.text, candidate.text) >= 0.8)) {
      continue;
    }
    seen.add(key);
    out.push(candidate);
  }
  return out;
}

/**
 * Extracts the first balanced block of the given delimiters.
 *
 * The scan skips over string literals, so a brace inside a quoted
 * sentence does not end the block early.
 */
export function extractBalanced(
  text: string,
  open: string,
  close: string,
): string | null {
  const start = text.indexOf(open);
  if (start === -1) return null;

  let depth = 0;
  let inString = false;
  let quote = "";
  let escaped = false;

  for (let i = start; i < text.length; i++) {
    const char = text[i];
    if (inString) {
      if (escaped) {
        escaped = false;
        continue;
      }
      if (char === "\\") {
        escaped = true;
        continue;
      }
      if (char === quote) inString = false;
      continue;
    }
    if (char === '"' || char === "'") {
      inString = true;
      quote = char;
      continue;
    }
    if (char === open) {
      depth++;
    } else if (char === close) {
      depth--;
      if (depth === 0) return text.slice(start, i + 1);
    }
  }
  return null;
}

/** Reads a list of lines out of the model's answer. */
function normalizeLineList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") continue;
    const cleaned = cleanCandidateText(item);
    if (cleaned) out.push(cleaned);
  }
  return out;
}

/**
 * Keeps only the lines that stand for one of the candidates.
 *
 * A "kept" line that matches nothing is new material wearing a
 * candidate's clothes, and it is dropped rather than reported.
 */
function matchLinesToCandidates(
  lines: string[],
  candidates: string[],
): string[] {
  const out: string[] = [];
  for (const line of lines) {
    const match = findMatchingCandidate(line, candidates);
    if (match && !out.includes(match)) out.push(match);
  }
  return out;
}

/** The candidate a line stands for, if there is one. */
function findMatchingCandidate(
  line: string,
  candidates: string[],
): string | null {
  const normalized = line.replace(/\s+/g, "");
  for (const candidate of candidates) {
    if (candidate.replace(/\s+/g, "") === normalized) return candidate;
  }
  let best: string | null = null;
  let bestScore = 0;
  for (const candidate of candidates) {
    const score = similarity(line, candidate);
    if (score > bestScore) {
      bestScore = score;
      best = candidate;
    }
  }
  return bestScore >= LINE_MATCH_THRESHOLD ? best : null;
}

/**
 * Splits a letter into the stretches that are checked one by one.
 *
 * Newlines and sentence endings, but not commas: a sentence is what a
 * reader takes in at once, and it is what a model adds when it goes back
 * to being warm.
 */
function splitIntoSegments(text: string): string[] {
  return (text ?? "")
    .split(/[\r\n。！？!?；;]+/u)
    .map((segment) => segment.trim())
    .filter(Boolean);
}

/** Everything the candidates contained, as a set of units and pairs. */
interface CoveragePool {
  units: Set<string>;
  bigrams: Set<string>;
}

function buildCoveragePool(candidates: string[]): CoveragePool {
  const units = new Set<string>();
  const bigrams = new Set<string>();
  for (const candidate of candidates) {
    const candidateUnits = contentUnits(candidate);
    for (const unit of candidateUnits) units.add(unit);
    for (const bigram of bigramsOf(candidateUnits)) bigrams.add(bigram);
  }
  return { units, bigrams };
}

/**
 * Whether a stretch of the letter can be traced back to the candidates.
 *
 * The measure is how much of the stretch the candidates already
 * contained, in pairs of characters or words: a rewording keeps most of
 * them, a sentence from nowhere keeps almost none.
 */
function isCoveredBy(segment: string, pool: CoveragePool): boolean {
  const units = contentUnits(segment);
  if (!units.length) return true;

  const bigrams = bigramsOf(units);
  if (bigrams.length) {
    let covered = 0;
    for (const bigram of bigrams) if (pool.bigrams.has(bigram)) covered++;
    return covered / bigrams.length >= SUBTRACTION_COVERAGE_THRESHOLD;
  }

  let covered = 0;
  for (const unit of units) if (pool.units.has(unit)) covered++;
  return covered / units.length >= SUBTRACTION_COVERAGE_THRESHOLD;
}

/**
 * The content of a line: one unit per Chinese character, one per word
 * for everything else.
 *
 * Punctuation is dropped. It is the packaging of a sentence, not its
 * content, and a letter that only differs in punctuation has not said
 * anything new.
 */
function contentUnits(text: string): string[] {
  const tokens =
    (text ?? "").match(
      /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]|[A-Za-z0-9]+/gu,
    ) ?? [];
  const units: string[] = [];
  for (const token of tokens) {
    if (/[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/u.test(token)) {
      for (const char of token) units.push(char);
    } else {
      units.push(token.toLowerCase());
    }
  }
  return units;
}

function bigramsOf(units: string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i + 1 < units.length; i++)
    out.push(`${units[i]}\u0000${units[i + 1]}`);
  return out;
}

/**
 * How alike two lines are, from 0 to 1.
 *
 * Used to decide whether a line the model reported as "kept" is really
 * one of the candidates.
 */
function similarity(a: string, b: string): number {
  const left = bigramsOf(contentUnits(a));
  const right = bigramsOf(contentUnits(b));
  if (!left.length || !right.length) return a === b ? 1 : 0;

  const rightSet = new Set(right);
  let shared = 0;
  for (const bigram of left) if (rightSet.has(bigram)) shared++;
  return (2 * shared) / (left.length + right.length);
}
