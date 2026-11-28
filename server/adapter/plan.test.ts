import { describe, expect, it } from "vitest";
import {
  MIN_TA_TEXT_LINES,
  PLAN_BATCH_SIZE,
  PLAN_EPOCHS,
  PLAN_MAX_STEPS,
  describeAdapterPlan,
  estimateTokens,
  planAdapterTraining,
} from "./plan";
import type { AdapterDatasetStats, AdapterEnvironmentReport } from "./types";

/**
 * The training plan (B9.1).
 *
 * The plan is what the user sees before approving the dependencies: the
 * blockers are stable codes (the CLI turns them into sentences), and the
 * estimate is arithmetic over the dataset, not a promise.
 */

function stats(overrides: Partial<AdapterDatasetStats> = {}): AdapterDatasetStats {
  return {
    records: 4_000,
    assistantTextRows: 1_500,
    bursts: 900,
    keptBursts: 800,
    skippedHeldOut: 20,
    skippedNoContext: 5,
    skippedTooShort: 3,
    heldOutLines: 20,
    examples: 800,
    preferences: 30,
    averageContextChars: 120,
    averageCompletionChars: 30,
    ...overrides,
  };
}

const READY_ENVIRONMENT: AdapterEnvironmentReport = {
  pythonVersion: "Python 3.12.4",
  modules: { "mlx-lm": true, mlx: true, transformers: true, peft: true, torch: true, datasets: false },
  binaries: { "llama-finetune": true },
  missing: ["datasets"],
  ready: true,
};

describe("estimateTokens", () => {
  it("counts a CJK character as about one token and Latin as about a quarter", () => {
    expect(estimateTokens("你好")).toBe(2);
    expect(estimateTokens("hello")).toBe(2);
    expect(estimateTokens("")).toBe(0);
  });
});

describe("planAdapterTraining", () => {
  it("is ready when the data, the stack and the approval are all there", () => {
    const plan = planAdapterTraining({
      stats: stats(),
      engine: "mlx",
      baseModel: "local-instruct",
      approved: true,
      environment: READY_ENVIRONMENT,
    });
    expect(plan.ready).toBe(true);
    expect(plan.blockers).toEqual([]);
    expect(plan.estimate.epochs).toBe(PLAN_EPOCHS);
    expect(plan.estimate.batchSize).toBe(PLAN_BATCH_SIZE);
    expect(plan.estimate.steps).toBe(Math.min(PLAN_MAX_STEPS, Math.ceil((800 * PLAN_EPOCHS) / PLAN_BATCH_SIZE)));
    expect(plan.estimate.approximateTokens).toBe((120 + 30) * 800);
    expect(plan.dependencies.map((dependency) => dependency.name)).toEqual(["mlx-lm", "mlx", "transformers"]);
  });

  it("names each blocker once", () => {
    const plan = planAdapterTraining({
      stats: stats({ assistantTextRows: 10, examples: 0 }),
      engine: "mlx",
      baseModel: null,
      approved: false,
      environment: { ...READY_ENVIRONMENT, modules: {}, ready: false },
    });
    expect(plan.ready).toBe(false);
    expect(plan.blockers).toEqual([
      "dependencies-missing",
      "training-not-approved",
      "base-model-missing",
      "data-too-small",
      "no-examples",
    ]);
  });

  it("blocks a persona whose voice is under the v5 data line", () => {
    const plan = planAdapterTraining({
      stats: stats({ assistantTextRows: MIN_TA_TEXT_LINES - 1 }),
      engine: "mlx",
      baseModel: "local-instruct",
      approved: true,
      environment: READY_ENVIRONMENT,
    });
    expect(plan.blockers).toEqual(["data-too-small"]);
  });

  it("does not require a dataset reader the route can live without", () => {
    const plan = planAdapterTraining({
      stats: stats(),
      engine: "mlx",
      baseModel: "local-instruct",
      approved: true,
      environment: READY_ENVIRONMENT,
    });
    // The environment lists datasets as missing, but MLX reads JSONL.
    expect(plan.ready).toBe(true);
  });

  it("never claims readiness from the environment alone", () => {
    const plan = planAdapterTraining({
      stats: stats(),
      engine: "llama.cpp",
      baseModel: "local-instruct",
      approved: true,
      environment: { ...READY_ENVIRONMENT, binaries: {}, ready: false },
    });
    expect(plan.ready).toBe(false);
    expect(plan.blockers).toContain("dependencies-missing");
  });

  it("summarises itself for a machine-readable line", () => {
    const plan = planAdapterTraining({
      stats: stats(),
      engine: "mlx",
      baseModel: "local-instruct",
      approved: true,
      environment: READY_ENVIRONMENT,
    });
    expect(describeAdapterPlan(plan)).toEqual({
      ready: true,
      blockers: [],
      examples: 800,
      steps: plan.estimate.steps,
      dependencyNames: ["mlx-lm", "mlx", "transformers"],
    });
  });
});
