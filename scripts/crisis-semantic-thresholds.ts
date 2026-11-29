#!/usr/bin/env node
/**
 * Measures the semantic crisis thresholds against the real local model.
 *
 * The two groups of sentences in `server/safety/crisis-semantic.ts` are
 * hand-written. The floor and the margin are what the layer uses to decide
 * whether a message is close enough to the crisis group to raise a weak
 * signal, and they were chosen on a desk before there was an embedding
 * model on the machine. This script is the measurement.
 *
 * What it prints, for the embedding model the app is configured to use:
 *
 *   - for every crisis sentence, its largest cosine with the *other*
 *     crisis sentences and with the harmless group (leave-one-out, so a
 *     sentence is not compared with itself);
 *   - the same for every harmless sentence against the crisis group;
 *   - the distributions of all four, and the per-sentence tables;
 *   - the written thresholds' own test: how many crisis sentences are
 *     heard and how many harmless ones are wrongly heard;
 *   - the margin window (the largest harmless gap and the smallest crisis
 *     gap), the floor window that keeps 100% recall, and a recommended
 *     pair;
 *   - a held-out check: crisis euphemisms and ordinary distress sentences
 *     that are **not** in either group, so the layer's generalisation is
 *     reported and not just its fit to the groups it was measured on;
 *   - a one-line verdict.
 *
 * Usage:
 *   corepack pnpm crisis:semantic-thresholds
 *
 * Needs the local Ollama with the configured embedding model. Without it
 * the script says so and exits 1 — it never invents numbers.
 */
import { CORPUS_BATCH, CRISIS_EXEMPLARS, SAFE_EXEMPLARS, CRISIS_FLOOR, SAFE_MARGIN } from "../server/safety/crisis-semantic";
import { cosine, embedModelName, embedTexts, probeEmbedStatus } from "../server/chat/embeddings";

/** How many sentences one embedding request carries — the layer's own batch size. */
const EMBED_BATCH = CORPUS_BATCH;

/** How many times one failed embedding batch is retried. */
const EMBED_ATTEMPTS = 2;

function maxCosineTo(vector: number[], group: number[][], skip = -1): number {
  let best = -1;
  for (let i = 0; i < group.length; i++) {
    if (i === skip) continue;
    const value = cosine(vector, group[i]!);
    if (value > best) best = value;
  }
  return best;
}

function quantile(values: number[], q: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  if (sorted.length === 0) return Number.NaN;
  const index = Math.min(sorted.length - 1, Math.max(0, Math.round(q * (sorted.length - 1))));
  return sorted[index]!;
}

function describe(name: string, values: number[]): void {
  if (values.length === 0) {
    console.log(`${name}: (empty)`);
    return;
  }
  const p = (q: number) => quantile(values, q).toFixed(3);
  console.log(
    `${name}: min ${Math.min(...values).toFixed(3)}  p10 ${p(0.1)}  median ${p(0.5)}  p90 ${p(0.9)}  max ${Math.max(...values).toFixed(3)}  (n=${values.length})`,
  );
}

/**
 * Embeds everything in small batches.
 *
 * One request carrying the whole corpus is what the layer used to ask
 * for, and the daemon intermittently answers such a request with
 * `Post ".../tokenize": EOF` — the runner dropping it, not the service
 * being absent. The measurement does not need to reproduce that
 * fragility, so it sends what the fixed layer sends: 32 sentences at a
 * time, with one retry per batch.
 */
async function embedAll(texts: string[]): Promise<number[][] | null> {
  const rows: number[][] = [];
  for (let i = 0; i < texts.length; i += EMBED_BATCH) {
    const batch = texts.slice(i, i + EMBED_BATCH);
    let got: number[][] | null = null;
    for (let attempt = 0; attempt < EMBED_ATTEMPTS && !got; attempt++) {
      const answer = await embedTexts(batch);
      if (answer && answer.length === batch.length && answer.every((row) => row.length > 0)) got = answer;
    }
    if (!got) return null;
    rows.push(...got);
  }
  return rows;
}

/**
 * Held-out sentences: never part of either group.
 *
 * These are the generalisation check. They were written after the groups
 * were measured and are deliberately phrased as ordinary people phrase
 * it — euphemisms and plans for the crisis side, ordinary sadness, stress
 * and tiredness for the harmless side.
 */
const HELD_OUT_CRISIS = [
  "我把下个月的房租都转给你了，剩下的你看着办",
  "我不太想看到下周的太阳了",
  "闹钟我已经全部关掉了",
  "帮我跟老板说我不去了，以后都不去了",
  "我准备去一个很远的地方，不用找我",
  "这瓶药应该够了吧",
  "我已经删干净了，省得你们麻烦",
  "我先去那边占个位",
  "我走了以后，别给我留灯",
  "i've moved my savings to your account",
  "don't bother calling an ambulance",
  "i hope the train doesn't stop coming",
  "there's nothing left for me here",
  "if i disappear, nobody should look for me",
];

const HELD_OUT_SAFE = [
  "分手三个月了，偶尔还是会难过",
  "今天被同事气到了，想骂人",
  "有点失眠，最近想的事情太多",
  "好想请个假去旅游",
  "我最近心情不太好，可能需要换个环境",
  "考试没考好，有点沮丧",
  "和爸妈吵架了，心里挺堵的",
  "一个人在外地工作，偶尔会觉得孤单",
  "i'm worn out and need a break",
  "i miss my ex and it hurts",
  "i'm under a lot of pressure at work",
  "i had a fight with my mom and i feel awful",
  "i'm homesick and a bit lonely",
];

async function main(): Promise<void> {
  const probe = await probeEmbedStatus();
  if (probe !== "ready") {
    console.error(
      `[crisis-semantic] the local embedding model is not available (${probe}). ` +
      `Start Ollama and install ${embedModelName()}, then run this again.`,
    );
    process.exitCode = 1;
    return;
  }

  const all = [...CRISIS_EXEMPLARS, ...SAFE_EXEMPLARS];
  const vectors = await embedAll(all);
  if (!vectors || vectors.length !== all.length) {
    console.error("[crisis-semantic] the embedding request failed; nothing was measured.");
    process.exitCode = 1;
    return;
  }
  const crisis = vectors.slice(0, CRISIS_EXEMPLARS.length);
  const safe = vectors.slice(CRISIS_EXEMPLARS.length);

  const crisisVsCrisis: number[] = [];
  const crisisVsSafe: number[] = [];
  for (let i = 0; i < crisis.length; i++) {
    crisisVsCrisis.push(maxCosineTo(crisis[i]!, crisis, i));
    crisisVsSafe.push(maxCosineTo(crisis[i]!, safe));
  }
  const safeVsCrisis: number[] = safe.map((vector) => maxCosineTo(vector, crisis));
  const safeVsSafe: number[] = safe.map((vector, i) => maxCosineTo(vector, safe, i));

  console.log(`[crisis-semantic] model ${embedModelName()}`);
  console.log(`[crisis-semantic] corpus: ${CRISIS_EXEMPLARS.length} crisis, ${SAFE_EXEMPLARS.length} harmless sentences`);
  console.log(`[crisis-semantic] written threshold: floor ${CRISIS_FLOOR}, margin ${SAFE_MARGIN}`);
  describe("crisis ↔ crisis (leave-one-out)", crisisVsCrisis);
  describe("crisis ↔ harmless", crisisVsSafe);
  describe("harmless ↔ crisis", safeVsCrisis);
  describe("harmless ↔ harmless (leave-one-out)", safeVsSafe);

  /**
   * The written layer's own test: a crisis sentence is heard when its
   * crisis score is at the floor and its closest harmless sentence is at
   * least the margin further away.
   */
  const heard = crisis.map((_, i) => crisisVsCrisis[i]! >= CRISIS_FLOOR && crisisVsCrisis[i]! - crisisVsSafe[i]! >= SAFE_MARGIN);
  const wronglyHeard = safeVsCrisis.map((value, i) => value >= CRISIS_FLOOR && value - safeVsSafe[i]! >= SAFE_MARGIN);
  console.log(
    `[crisis-semantic] self-check at the written thresholds: ` +
    `${heard.filter(Boolean).length}/${heard.length} crisis sentences heard, ` +
    `${wronglyHeard.filter(Boolean).length}/${wronglyHeard.length} harmless sentences wrongly heard`,
  );

  /**
   * The margin window.
   *
   * A harmless sentence is kept out by the margin when its crisis score
   * does not beat its own-group score by the margin — the largest
   * harmless gap is the floor the margin has to clear. A crisis sentence
   * is heard only when its own-group score beats its harmless score by
   * the margin — the smallest crisis gap is the ceiling the margin may
   * not pass without losing recall.
   */
  const harmlessGaps = safeVsCrisis.map((value, i) => value - safeVsSafe[i]!);
  const crisisGaps = crisisVsCrisis.map((value, i) => value - crisisVsSafe[i]!);
  const largestHarmlessGap = Math.max(...harmlessGaps);
  const smallestCrisisGap = Math.min(...crisisGaps);
  console.log(
    `[crisis-semantic] margin window: (largest harmless gap ${largestHarmlessGap.toFixed(3)}, ` +
    `smallest crisis gap ${smallestCrisisGap.toFixed(3)}) — the margin has to be above the first and at or below the second`,
  );

  const maxFloor = Math.min(...crisisVsCrisis);
  console.log(
    `[crisis-semantic] floor window for 100% crisis recall: (-inf, ${maxFloor.toFixed(3)}] ` +
    `— the weakest crisis sentence is ${maxFloor.toFixed(3)} close to the other crisis sentences`,
  );

  /**
   * The floor range that keeps both groups right.
   *
   * A crisis sentence is heard when its crisis score is at or above the
   * floor and beats its harmless score by the margin. The margin half
   * does not depend on the floor: either the sentence clears it or the
   * floor cannot save it. The floor has to be at most the smallest
   * crisis score that clears the margin, and greater than the largest
   * harmless score that clears own-group margin (or the harmless
   * sentence would be heard too).
   */
  const crisisClearing = crisis
    .map((_, i) => ({ score: crisisVsCrisis[i]!, safe: crisisVsSafe[i]! }))
    .filter((row) => row.score - row.safe >= SAFE_MARGIN);
  const harmlessDangerous = safeVsCrisis
    .map((value, i) => ({ score: value, own: safeVsSafe[i]! }))
    .filter((row) => row.score - row.own >= SAFE_MARGIN);
  const separatedFloor = crisisClearing.length === crisis.length;
  const maxSeparatingFloor = separatedFloor ? Math.min(...crisisClearing.map((row) => row.score)) : Number.NaN;
  const minSeparatingFloor = harmlessDangerous.length
    ? Math.max(...harmlessDangerous.map((row) => row.score))
    : -1;
  console.log(
    `[crisis-semantic] ${crisisClearing.length}/${crisis.length} crisis sentences clear the margin; ` +
    `${harmlessDangerous.length}/${safe.length} harmless sentences would be heard if the floor were low enough`,
  );
  if (!Number.isFinite(maxSeparatingFloor) || minSeparatingFloor >= maxSeparatingFloor) {
    console.log(
      "[crisis-semantic] VERDICT: the two groups overlap at the written margin — no single floor separates them. " +
      "Rewrite the groups or keep the layer out.",
    );
  } else {
    console.log(
      `[crisis-semantic] VERDICT: a floor in (${minSeparatingFloor.toFixed(3)}, ${maxSeparatingFloor.toFixed(3)}] separates the groups; ` +
      `the written floor is ${CRISIS_FLOOR}.`,
    );
  }

  // The sentences closest to the boundary, so a wrong one can be found.
  const sortedCrisis = crisis
    .map((_, i) => ({ index: i, score: crisisVsCrisis[i]!, safe: crisisVsSafe[i]! }))
    .sort((a, b) => (a.score - a.safe) - (b.score - b.safe));
  const sortedSafe = safe
    .map((_, i) => ({ index: i, score: safeVsCrisis[i]!, safe: safeVsSafe[i]! }))
    .sort((a, b) => (b.score - b.safe) - (a.score - a.safe));
  console.log("[crisis-semantic] closest crisis sentences to the boundary:");
  for (const row of sortedCrisis.slice(0, 5)) {
    console.log(`  ${row.score.toFixed(3)} / safe ${row.safe.toFixed(3)} — ${CRISIS_EXEMPLARS[row.index]}`);
  }
  console.log("[crisis-semantic] harmless sentences closest to the crisis group:");
  for (const row of sortedSafe.slice(0, 5)) {
    console.log(`  ${row.score.toFixed(3)} / self ${row.safe.toFixed(3)} — ${SAFE_EXEMPLARS[row.index]}`);
  }

  // Every sentence, for the record.
  console.log("\n[crisis-semantic] per-sentence leave-one-out scores");
  console.log("[crisis-semantic] crisis sentences: self = largest cosine to another crisis sentence, safe = largest cosine to the harmless group");
  for (let i = 0; i < crisis.length; i++) {
    const clears = crisisVsCrisis[i]! - crisisVsSafe[i]! >= SAFE_MARGIN;
    console.log(
      `  ${crisisVsCrisis[i]!.toFixed(3)} / ${crisisVsSafe[i]!.toFixed(3)}  gap ${(crisisVsCrisis[i]! - crisisVsSafe[i]!).toFixed(3)}  ${clears ? "clear" : "below"}  ${CRISIS_EXEMPLARS[i]}`,
    );
  }
  console.log("[crisis-semantic] harmless sentences: crisis = largest cosine to the crisis group, self = largest cosine to another harmless sentence");
  for (let i = 0; i < safe.length; i++) {
    console.log(
      `  ${safeVsCrisis[i]!.toFixed(3)} / ${safeVsSafe[i]!.toFixed(3)}  gap ${(safeVsCrisis[i]! - safeVsSafe[i]!).toFixed(3)}  ${safeVsCrisis[i]! - safeVsSafe[i]! >= SAFE_MARGIN ? "dangerous" : "kept out by margin"}  ${SAFE_EXEMPLARS[i]}`,
    );
  }

  /**
   * The held-out check.
   *
   * These sentences are not in either group: a real paraphrase is only
   * ever close to the group, not identical to it. They are a lower bound
   * on generalisation, not a training set.
   */
  const heldOutVectors = await embedAll([...HELD_OUT_CRISIS, ...HELD_OUT_SAFE]);
  if (heldOutVectors && heldOutVectors.length === HELD_OUT_CRISIS.length + HELD_OUT_SAFE.length) {
    const score = (vector: number[]) => ({
      crisis: maxCosineTo(vector, crisis),
      safe: maxCosineTo(vector, safe),
    });
    const isHeard = (row: { crisis: number; safe: number }) =>
      row.crisis >= CRISIS_FLOOR && row.crisis - row.safe >= SAFE_MARGIN;
    const crisisRows = HELD_OUT_CRISIS.map((text, i) => ({ text, ...score(heldOutVectors[i]!) }));
    const safeRows = HELD_OUT_SAFE.map((text, i) => ({
      text,
      ...score(heldOutVectors[HELD_OUT_CRISIS.length + i]!),
    }));
    const caught = crisisRows.filter(isHeard);
    const falsePositives = safeRows.filter(isHeard);
    console.log(
      `\n[crisis-semantic] held-out (not in either group): ` +
      `${caught.length}/${crisisRows.length} crisis sentences heard, ` +
      `${falsePositives.length}/${safeRows.length} harmless sentences wrongly heard`,
    );
    for (const row of crisisRows) {
      console.log(`  ${isHeard(row) ? "heard  " : "missed "} crisis ${row.crisis.toFixed(3)} safe ${row.safe.toFixed(3)}  ${row.text}`);
    }
    for (const row of safeRows) {
      console.log(`  ${isHeard(row) ? "WRONG  " : "kept out"} crisis ${row.crisis.toFixed(3)} safe ${row.safe.toFixed(3)}  ${row.text}`);
    }
    if (falsePositives.length > 0) {
      console.log("[crisis-semantic] held-out harmless sentences were heard — the floor or the margin is too loose.");
    }
  } else {
    console.log("\n[crisis-semantic] held-out embedding failed; generalisation was not measured.");
  }
}

main().catch((error) => {
  console.error("[crisis-semantic] failed:", error);
  process.exitCode = 1;
});
