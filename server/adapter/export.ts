/**
 * The exported dataset and the training plan file (B9.1).
 *
 * The training stack is user-installed and runs as a separate command, so it
 * cannot read the database: it reads the JSONL this module writes. The format
 * is the one MLX/llama.cpp chat tooling expects (one object per line, each a
 * list of `{role, content}` messages, the last one being the completion), and
 * the preference pairs are a separate JSONL file in the usual DP O shape.
 *
 * Deterministic: the same dataset always serialises to the same bytes, so the
 * SHA-256 in the adapter manifest is stable and `plan` can be re-run to prove
 * the data did not change.
 */
import type { AdapterDataset, AdapterEngine, AdapterTrainingPlan } from "./types";

/** One supervised line, in the shape a chat trainer reads. */
export interface AdapterJsonlLine {
  messages: Array<{ role: "user" | "assistant"; content: string }>;
}

/** One preference line. */
export interface AdapterPreferenceJsonlLine {
  prompt: Array<{ role: "user" | "assistant"; content: string }>;
  chosen: string;
  rejected: string;
  source: "ab" | "rewrite";
}

/** The JSONL for the supervised examples. */
export function datasetToJsonl(dataset: AdapterDataset): string {
  const lines = dataset.examples.map((example) => JSON.stringify({
    messages: [
      ...example.context,
      { role: "assistant", content: example.completion },
    ],
  } satisfies AdapterJsonlLine));
  return lines.length ? `${lines.join("\n")}\n` : "";
}

/** The JSONL for the preference pairs. */
export function preferencesToJsonl(dataset: AdapterDataset): string {
  const lines = dataset.preferences.map((pair) => JSON.stringify({
    prompt: pair.context,
    chosen: pair.chosen,
    rejected: pair.rejected,
    source: pair.source,
  } satisfies AdapterPreferenceJsonlLine));
  return lines.length ? `${lines.join("\n")}\n` : "";
}

/**
 * The plan file next to the dataset.
 *
 * It carries the numbers and the dependency list, not any of the record text:
 * the plan may be shown to a person or pasted into a ticket without leaking
 * the conversation.
 */
export interface AdapterPlanFile {
  version: 1;
  personaId: number;
  engine: AdapterEngine;
  baseModel: string | null;
  ready: boolean;
  blockers: string[];
  examples: number;
  preferences: number;
  epochs: number;
  batchSize: number;
  steps: number;
  approximateTokens: number;
  dependencies: Array<{
    name: string;
    kind: string;
    license: string;
    approxDownloadMb: number | null;
  }>;
  generatedAt: string;
}

export function planToFile(
  personaId: number,
  plan: AdapterTrainingPlan,
  now = new Date(),
): AdapterPlanFile {
  return {
    version: 1,
    personaId,
    engine: plan.engine,
    baseModel: plan.baseModel,
    ready: plan.ready,
    blockers: plan.blockers,
    examples: plan.estimate.examples,
    preferences: plan.estimate.preferences,
    epochs: plan.estimate.epochs,
    batchSize: plan.estimate.batchSize,
    steps: plan.estimate.steps,
    approximateTokens: plan.estimate.approximateTokens,
    dependencies: plan.dependencies.map((dependency) => ({
      name: dependency.name,
      kind: dependency.kind,
      license: dependency.license.en,
      approxDownloadMb: dependency.approxDownloadMb ?? null,
    })),
    generatedAt: now.toISOString(),
  };
}
