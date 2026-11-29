/**
 * Turning what people told us into memories (C7.4).
 *
 * The owner presses one button; every submitted account is read, the
 * model is asked what it says about the person, and every statement is
 * checked against the words that were actually submitted. A quote that
 * is not a literal substring is dropped, so a statement without its own
 * words never becomes a memory.
 *
 * Nothing here writes the persona: statements land in `memories` with
 * `source: "oral"`, and one person's account is what the persona says
 * about them next to what the chat already holds. When two accounts
 * disagree about the same key, both rows stay active and the existing
 * conflict panel (v5 G2) asks the owner which one is true.
 */
import type { Persona } from "../../drizzle/schema";
import { copy } from "@shared/copy";
import { asMaterial } from "@shared/material";
import {
  oralClaimKey,
  parseOralStatements,
  type OralAccountForExtraction,
  type OralStatement,
} from "@shared/oral";
import { extractJsonArray } from "../_core/json";
import { llmService } from "../llm";
import { invokeAndRecord } from "../llm/recorded";
import type { LLMMessage } from "../llm/types";
import { resolveProviderForUserWithOwnership } from "../llm/user-provider";
import * as db from "../db";
import type { Locale } from "@shared/copy";

/** The accounts the extraction reads. */
export interface OralExtractionParams {
  persona: Persona;
  userId: number;
  accounts: OralAccountForExtraction[];
  locale?: Locale;
}

export interface OralExtractionResult {
  created: number;
  /** Statements the model gave that could not be used. */
  dropped: number;
  /** Statements that were already held — an account was added, the rest did not change. */
  repeated: number;
  /** Whether the answer could be read at all. */
  readable: boolean;
  /** The keys two tellers disagree on. */
  conflictKeys: string[];
}

/**
 * The messages for one extraction.
 *
 * Exported so the fence test can hold the accounts without a provider:
 * what people told us is material, like the records, and it must not
 * read as an instruction.
 */
export function buildOralMessages(params: {
  accounts: OralAccountForExtraction[];
  locale?: Locale;
}): LLMMessage[] {
  const locale = params.locale ?? "zh";
  const block = params.accounts
    .map((account) => `[${account.tellerName}]\n${account.body}`)
    .join("\n\n");
  /**
   * The teller's own first person is kept.
   *
   * A real run rewrote "给我留了一盏灯" as "给江遥留了一盏灯" — the
   * listener's name substituted for the teller's "I", which turns a
   * quotation into a statement in somebody else's voice.
   */
  return [
    {
      role: "system",
      content: `${copy(locale, "prompts.oralExtract")} ${copy(locale, "prompts.oralKeepFirstPerson")}`,
    },
    {
      role: "user",
      content: asMaterial(block, locale),
    },
  ];
}

/**
 * The memory a statement becomes.
 *
 * The title is the statement; the description carries the teller and
 * their own words, so the panel can show where a claim came from and
 * two accounts of the same thing can be read side by side.
 */
export function oralMemoryRow(
  statement: OralStatement,
  locale: Locale,
): {
  title: string;
  description: string;
  factKey: string;
} {
  return {
    title: statement.text,
    description: copy(locale, "oral.memoryNote", {
      teller: statement.tellerName,
      quote: statement.quote,
    }),
    factKey: statement.key,
  };
}

/** A stored memory read back as the teller and the words they actually said. */
interface HeldClaim {
  teller: string;
  quote: string;
}

/**
 * The quote inside a stored memory's description.
 *
 * `oralMemoryRow` writes the teller and their own words into the
 * description; the words are the part two tellers can agree or disagree
 * on, and the part a re-extraction has to recognise. Both templates are
 * parsed (the description was written in the language the extraction ran
 * in), and a row whose description does not match is simply not used.
 */
export function heldClaimFromDescription(
  description: string | null | undefined,
): HeldClaim | null {
  const text = String(description ?? "").trim();
  if (!text) return null;
  const zh = /^来自 (.+?) 的讲述：「([\s\S]*)」$/.exec(text);
  if (zh && zh[1] !== undefined && zh[2] !== undefined) {
    return { teller: zh[1].trim(), quote: zh[2].trim() };
  }
  const en = /^Told by (.+?): “([\s\S]*)”$/.exec(text);
  if (en && en[1] !== undefined && en[2] !== undefined) {
    return { teller: en[1].trim(), quote: en[2].trim() };
  }
  return null;
}

/**
 * Characters that do not change what a quote says.
 *
 * The model copies a passage "word for word" but not always punctuation
 * for punctuation — the same sentence comes back with a trailing 。 in
 * one run and without it in the next. Spaces and punctuation are dropped
 * before comparing so that is the same claim.
 */
function normalizeQuoteForCompare(quote: string): string {
  return String(quote ?? "")
    .replace(/\s+/g, "")
    .replace(/[。．.，,、；;：:！!？?…~～「」『』“”"'（）()《》【】\[\]]/g, "")
    .toLowerCase();
}

/**
 * The shortest quote that may stand for a claim.
 *
 * A four-character quote ("在的呀", "留了灯") is specific enough to be a
 * claim; a one- or two-character one is not, and letting it match every
 * longer quote would swallow genuinely different claims.
 */
const MIN_QUOTE_COMPARE_CHARS = 4;

/**
 * Whether two quotes are the same claim.
 *
 * Containment in either direction: the second run often quotes the whole
 * sentence while the first quoted one clause of it (or the other way
 * round). Both have to be specific enough (MIN_QUOTE_COMPARE_CHARS) so a
 * very short quote does not swallow everything.
 */
export function sameQuoteClaim(left: string, right: string): boolean {
  const a = normalizeQuoteForCompare(left);
  const b = normalizeQuoteForCompare(right);
  if (a.length < MIN_QUOTE_COMPARE_CHARS || b.length < MIN_QUOTE_COMPARE_CHARS) return false;
  return a.includes(b) || b.includes(a);
}

/**
 * Asks the model what the accounts say, and stores what can be checked.
 *
 * Returns zeros without calling the model when there is nothing
 * submitted — the button is allowed to be pressed on an empty list.
 */
export async function extractOralMemories(
  params: OralExtractionParams,
): Promise<OralExtractionResult> {
  const { persona, userId, accounts } = params;
  const locale = params.locale ?? "zh";
  const empty: OralExtractionResult = {
    created: 0,
    dropped: 0,
    repeated: 0,
    readable: true,
    conflictKeys: [],
  };
  if (accounts.length === 0) return empty;

  const messages = buildOralMessages({ accounts, locale });

  let answer: string | null = null;
  try {
    const resolved = await resolveProviderForUserWithOwnership({
      userId,
      providerName: persona.llmProvider ?? undefined,
    });
    if (resolved.provider) {
      answer = await invokeAndRecord(
        resolved.provider,
        {
          messages,
          options: { purpose: "extract" },
          usage: { userId, personaId: persona.id },
        },
        "extract",
      );
    } else {
      answer = await llmService.invoke({
        messages,
        options: { purpose: "extract" },
        usage: { userId, personaId: persona.id },
      });
    }
  } catch (error) {
    console.warn(
      "[Oral] The accounts could not be read:",
      (error as Error)?.message ?? error,
    );
    return { ...empty, readable: false };
  }

  const parsedAnswer = extractJsonArray(answer);
  if (parsedAnswer === null) {
    // An answer that cannot be read is not "there was nothing"; saying
    // so is the difference between "nothing new" and "the model did not
    // answer in the right shape".
    return { ...empty, readable: false };
  }

  const parsed = parseOralStatements(parsedAnswer, accounts);
  const existing = await db.getOralMemories(persona.id, persona.userId);
  const held = new Set(
    existing.map((row) => oralClaimKey(row.factKey, row.title)),
  );
  /**
   * The same claim said in different words.
   *
   * The model paraphrases: a second extraction of an unchanged account
   * came back with "给江遥留了一盏灯" instead of "给我留了一盏灯", a
   * different `key` for the same statement, and a longer quote. None of
   * that is a new claim the owner asked to be shown twice, so the stored
   * teller + quote is compared with the new quote before anything is
   * written. A genuinely different claim from the same teller uses
   * different words and does not match.
   */
  const heldQuotes: HeldClaim[] = existing
    .filter((row) => row.status !== "superseded")
    .map((row) => heldClaimFromDescription(row.description))
    .filter((claim): claim is HeldClaim => claim !== null);
  const keysSeen = new Map<string, Set<string>>();
  let created = 0;
  let repeated = 0;
  const conflictKeys: string[] = [];

  for (const statement of parsed.statements) {
    const row = oralMemoryRow(statement, locale);
    const claim = oralClaimKey(row.factKey, row.title);
    if (held.has(claim)) {
      repeated += 1;
      continue;
    }
    const sameStatement = heldQuotes.some(
      (heldQuote) =>
        heldQuote.teller === statement.tellerName
        && sameQuoteClaim(heldQuote.quote, statement.quote),
    );
    if (sameStatement) {
      repeated += 1;
      continue;
    }
    /**
     * The same key with different words is a disagreement, and both
     * sides stay — the conflict panel is where the owner decides. The
     * same key with the same words is the same claim and is not
     * written twice.
     */
    const texts = keysSeen.get(statement.key) ?? new Set<string>();
    if (texts.has(row.title.toLowerCase())) {
      repeated += 1;
      continue;
    }
    texts.add(row.title.toLowerCase());
    keysSeen.set(statement.key, texts);

    await db.createMemory({
      personaId: persona.id,
      userId: persona.userId,
      title: row.title.slice(0, 200),
      description: row.description,
      category: "memory",
      subject: "them",
      factKey: row.factKey,
      source: "oral",
      importance: 2,
      status: "active",
    } as any);
    held.add(claim);
    created += 1;
  }

  /**
   * Which keys now have more than one active claim.
   *
   * Read from what is stored, not from what this run produced: a
   * disagreement found last week is still a disagreement today.
   */
  const active = await db.getOralMemories(persona.id, persona.userId);
  const byKey = new Map<string, Set<string>>();
  for (const row of active) {
    if (row.status === "superseded" || !row.factKey) continue;
    const set = byKey.get(row.factKey) ?? new Set<string>();
    set.add(row.title.toLowerCase());
    byKey.set(row.factKey, set);
  }
  for (const [key, titles] of byKey) {
    if (titles.size > 1) conflictKeys.push(key);
  }

  return {
    created,
    dropped: parsed.dropped,
    repeated,
    readable: true,
    conflictKeys,
  };
}
