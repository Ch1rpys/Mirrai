/**
 * The unlike/rewrite pairs, indexed and retrieved for the contrast block.
 *
 * B2.5 used to read the three most recent pairs and put all of them in
 * the prompt, whatever the turn was about. Blind measurement found the
 * block helped one persona and hurt another (bgen §2.5, 14/23 = 60.9%,
 * p2 37.5%) — a fixed three rows are three unrelated lessons on most
 * turns.
 *
 * This file treats each pair as a tiny document: its `unlike` line is
 * the off-voice reply in a situation, its `rewrite` the line the person
 * says instead. Retrieval is the same two-term hybrid the exemplars
 * use — character-bigram coverage and a local bge-m3 cosine — scored
 * against the current turn's words and recent context, and only the top
 * few pairs are shown.
 *
 * A persona needs a real corpus before the block is allowed at all:
 * fewer than `MIN_CONTRAST_PAIRS` indexed pairs and the section is
 * absent rather than guessed from one or two marks.
 */
import { cosine, embedTexts } from "./embeddings";
import { keywordCoverage, tokenize } from "./retrieval";
import * as db from "../db";

/**
 * A persona needs this many real unlike/rewrite pairs before the
 * contrast block is switched on at all. Below it the sample is one or
 * two opinions, and a wrong-row prompt is worse than no row.
 */
export const MIN_CONTRAST_PAIRS = 12;

/** How many pairs the prompt shows. */
export const MAX_CONTRAST_PAIRS = 3;

/** Share of the score from the literal half; the rest is the embedding. */
export const CONTRAST_LEXICAL_WEIGHT = 0.6;

/** The `unlike` line is the situation; the `rewrite` only supports it. */
export const CONTRAST_LIKE_WEIGHT = 0.3;

/** Below this the row is not about this turn and is not shown. */
export const CONTRAST_MIN_SCORE = 0.05;

export interface ContrastPair {
  id: number;
  unlike: string;
  rewrite: string;
}

export interface ScoredContrastPair extends ContrastPair {
  score: number;
  lexical: number;
  /** `null` when the local embedder was unavailable for this turn. */
  cosine: number | null;
}

function cleanPair(pair: ContrastPair): ContrastPair | null {
  const unlike = String(pair.unlike ?? "").replace(/\s+/g, " ").trim().slice(0, 200);
  const rewrite = String(pair.rewrite ?? "").replace(/\s+/g, " ").trim().slice(0, 200);
  if (!unlike || !rewrite) return null;
  return { id: pair.id, unlike, rewrite };
}

/** Stable order for ties: highest score, then the older pair id. */
function compareScored(a: ScoredContrastPair, b: ScoredContrastPair): number {
  if (b.score !== a.score) return b.score - a.score;
  return a.id - b.id;
}

/**
 * Rank pairs for this turn. Pure: the caller supplies the query vector
 * and the pair vectors, so the ranking is testable without Ollama.
 */
export function rankContrastPairs(params: {
  pairs: ContrastPair[];
  query: string;
  queryEmbedding?: number[] | null;
  pairEmbeddings?: Array<number[] | null | undefined>;
}): ScoredContrastPair[] {
  const queryTokens = tokenize(params.query);
  const scored: ScoredContrastPair[] = [];
  params.pairs.forEach((raw, sourceIndex) => {
    const pair = cleanPair(raw);
    if (!pair) return;
    const lexical = Math.min(
      1,
      0.7 * keywordCoverage(pair.unlike, queryTokens) +
        CONTRAST_LIKE_WEIGHT * keywordCoverage(pair.rewrite, queryTokens),
    );
    const pairVector = params.pairEmbeddings?.[sourceIndex] ?? null;
    const queryVector = params.queryEmbedding ?? null;
    const cosineScore =
      queryVector && pairVector ? Math.max(0, cosine(queryVector, pairVector)) : null;
    const score =
      cosineScore == null
        ? lexical
        : CONTRAST_LEXICAL_WEIGHT * lexical + (1 - CONTRAST_LEXICAL_WEIGHT) * cosineScore;
    scored.push({ ...pair, score, lexical, cosine: cosineScore });
  });
  scored.sort(compareScored);
  return scored.filter((item) => item.score >= CONTRAST_MIN_SCORE).slice(0, MAX_CONTRAST_PAIRS);
}

/**
 * Embedding vectors for the indexed pairs, kept in process memory.
 *
 * The pairs are the user's own marks; they change only when a rethink
 * writes a new rewrite. The cache is keyed by the text too, so a changed
 * pair is re-embedded. A failed embed is never cached.
 */
const embeddingCache = new Map<string, number[]>();

/** Test hook and a cheap way to drop memory after a persona deletion. */
export function clearContrastEmbeddingCache(): void {
  embeddingCache.clear();
}

function hashText(text: string): string {
  let hash = 5381;
  for (let i = 0; i < text.length; i++) {
    hash = ((hash << 5) + hash) ^ text.charCodeAt(i);
  }
  return (hash >>> 0).toString(36);
}

function cacheKey(personaId: number, pair: ContrastPair): string {
  return `${personaId}:${pair.id}:${hashText(pair.unlike)}`;
}

/** Read and rank the persona's indexed pairs for this turn. */
export async function contrastPairsForTurn(params: {
  personaId: number;
  userId: number;
  /** The current words plus the last few context lines, joined. */
  query: string;
  /** Test seam; defaults to the real database. */
  listPairs?: (
    personaId: number,
    userId: number,
    limit: number,
  ) => Promise<ContrastPair[]>;
  /** Test seam; defaults to the local Ollama embedder. */
  embed?: (texts: string[]) => Promise<number[][] | null>;
}): Promise<ScoredContrastPair[]> {
  const listPairs = params.listPairs ?? db.listFidelityRewritePairs;
  let pairs: ContrastPair[] = [];
  try {
    pairs = await listPairs(params.personaId, params.userId, 1000);
  } catch {
    return [];
  }
  const usable = pairs
    .map((pair) => cleanPair(pair))
    .filter((pair): pair is ContrastPair => pair != null);
  // The corpus gate: a couple of marks are not a corpus.
  if (usable.length < MIN_CONTRAST_PAIRS) return [];
  if (!params.query.trim()) return [];

  const embed = params.embed ?? embedTexts;
  const missing = usable.filter((pair) => !embeddingCache.has(cacheKey(params.personaId, pair)));
  if (missing.length > 0) {
    try {
      const vectors = await embed(missing.map((pair) => pair.unlike));
      if (vectors && vectors.length === missing.length) {
        missing.forEach((pair, index) => {
          const vector = vectors[index];
          if (vector && vector.length > 0) {
            embeddingCache.set(cacheKey(params.personaId, pair), vector);
          }
        });
      }
    } catch {
      // Lexical retrieval below is still a real ranking.
    }
  }

  let queryEmbedding: number[] | null = null;
  try {
    const vectors = await embed([params.query]);
    queryEmbedding = vectors?.[0] ?? null;
  } catch {
    queryEmbedding = null;
  }

  return rankContrastPairs({
    pairs: usable,
    query: params.query,
    queryEmbedding,
    pairEmbeddings: usable.map(
      (pair) => embeddingCache.get(cacheKey(params.personaId, pair)) ?? null,
    ),
  });
}
