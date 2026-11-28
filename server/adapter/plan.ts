/**
 * What a training run would take, before anything is trained (B9.1).
 *
 * The plan is the thing the user approves the dependencies against: it names
 * the packages, counts the examples, estimates the steps and tokens, and
 * lists the blockers. It is pure: the caller injects the dataset stats, the
 * environment probe and the approval flag.
 *
 * The estimates are deliberately rough: characters to tokens is a heuristic
 * (CJK ≈ 1 token per character, Latin ≈ 1/4), and the step count is the
 * usual epochs × examples / batch size. The point is the order of magnitude,
 * not a promise of a training time.
 */
import { dependenciesForEngine, engineReady, type DependencyProbe, detectTrainingEnvironment } from "./dependencies";
import { UNLOCK_TA_LINES } from "../eval/unlock-check";
import type {
  AdapterBlockerCode,
  AdapterDatasetStats,
  AdapterEngine,
  AdapterEnvironmentReport,
  AdapterTrainingEstimate,
  AdapterTrainingPlan,
} from "./types";

/** A supervised example count below this is too little for a voice. */
export const MIN_SFT_EXAMPLES = 100;
/** The data condition from v5: roughly a thousand lines of their replies. */
export const MIN_TA_TEXT_LINES = UNLOCK_TA_LINES;
/** Defaults for the estimate; the training command may use others. */
export const PLAN_EPOCHS = 3;
export const PLAN_BATCH_SIZE = 2;
export const PLAN_MAX_STEPS = 400;

/** Characters per token, by script: CJK is mostly one char per token. */
export function estimateTokens(text: string): number {
  const cjk = (text.match(/[\u3400-\u9fff\uf900-\ufaff]/g) ?? []).length;
  const other = Math.max(0, text.length - cjk);
  return Math.ceil(cjk + other / 4);
}

export interface AdapterPlanInput {
  stats: AdapterDatasetStats;
  engine: AdapterEngine;
  baseModel: string | null;
  approved: boolean;
  environment?: AdapterEnvironmentReport;
  probe?: DependencyProbe;
  epochs?: number;
  batchSize?: number;
}

/** The plan: blockers are stable codes, estimates are numbers. */
export function planAdapterTraining(input: AdapterPlanInput): AdapterTrainingPlan {
  const environment = input.environment ?? detectTrainingEnvironment(input.probe ?? {});
  const engine = input.engine;
  const dependencies = dependenciesForEngine(engine);
  const blockers: AdapterBlockerCode[] = [];

  if (!engineReady(environment, engine)) blockers.push("dependencies-missing");
  if (!input.approved) blockers.push("training-not-approved");
  if (!input.baseModel || !input.baseModel.trim()) blockers.push("base-model-missing");
  if (input.stats.assistantTextRows < MIN_TA_TEXT_LINES) blockers.push("data-too-small");
  if (input.stats.examples === 0) blockers.push("no-examples");

  const epochs = Math.max(1, input.epochs ?? PLAN_EPOCHS);
  const batchSize = Math.max(1, input.batchSize ?? PLAN_BATCH_SIZE);
  const estimate: AdapterTrainingEstimate = {
    examples: input.stats.examples,
    preferences: input.stats.preferences,
    epochs,
    batchSize,
    steps: Math.min(
      PLAN_MAX_STEPS,
      Math.ceil((input.stats.examples * epochs) / batchSize),
    ),
    approximateTokens:
      (input.stats.averageContextChars + input.stats.averageCompletionChars) * input.stats.examples,
  };

  return {
    ready: blockers.length === 0,
    blockers,
    dependencies,
    environment,
    approved: input.approved,
    engine,
    baseModel: input.baseModel && input.baseModel.trim() ? input.baseModel.trim() : null,
    estimate,
  };
}

/** A short, machine-readable line for the CLI and the batch log. */
export function describeAdapterPlan(plan: AdapterTrainingPlan): {
  ready: boolean;
  blockers: AdapterBlockerCode[];
  examples: number;
  steps: number;
  dependencyNames: string[];
} {
  return {
    ready: plan.ready,
    blockers: plan.blockers,
    examples: plan.estimate.examples,
    steps: plan.estimate.steps,
    dependencyNames: plan.dependencies.map((dependency) => dependency.name),
  };
}
