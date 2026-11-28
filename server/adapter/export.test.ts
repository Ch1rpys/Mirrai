import { describe, expect, it } from "vitest";
import { datasetToJsonl, preferencesToJsonl, planToFile } from "./export";
import { planAdapterTraining } from "./plan";
import { sha256 } from "./manifest";
import type { AdapterDataset, AdapterEnvironmentReport } from "./types";

/**
 * The exported files (B9.1).
 *
 * The training command runs outside the app and reads JSONL. The format is
 * the chat format (a list of messages, the completion last) and the
 * preference file is the usual prompt/chosen/rejected triple. The bytes are
 * deterministic, so the manifest's dataset hash can be recomputed later.
 */

const env: AdapterEnvironmentReport = {
  pythonVersion: "Python 3.12",
  modules: { "mlx-lm": true, mlx: true, transformers: true },
  binaries: {},
  missing: [],
  ready: true,
};

function dataset(): AdapterDataset {
  return {
    examples: [
      {
        context: [{ role: "user", content: "在吗" }],
        completion: "在的呀",
        recordIds: [1],
      },
      {
        context: [
          { role: "user", content: "今天好累" },
          { role: "assistant", content: "怎么啦" },
        ],
        completion: "抱抱\n早点睡",
        recordIds: [2, 3],
      },
    ],
    preferences: [
      {
        context: [{ role: "user", content: "晚安" }],
        chosen: "晚安，做个好梦",
        rejected: "晚安",
        source: "ab",
        recordIds: [9],
      },
    ],
    stats: {
      records: 10,
      assistantTextRows: 1200,
      bursts: 4,
      keptBursts: 2,
      skippedHeldOut: 1,
      skippedNoContext: 1,
      skippedTooShort: 0,
      heldOutLines: 1,
      examples: 2,
      preferences: 1,
      averageContextChars: 10,
      averageCompletionChars: 8,
    },
  };
}

describe("datasetToJsonl", () => {
  it("writes one chat line per example, with the completion last", () => {
    const text = datasetToJsonl(dataset());
    const lines = text.trimEnd().split("\n").map((line) => JSON.parse(line));
    expect(lines).toHaveLength(2);
    expect(lines[0]).toEqual({ messages: [
      { role: "user", content: "在吗" },
      { role: "assistant", content: "在的呀" },
    ] });
    expect(lines[1].messages[2]).toEqual({ role: "assistant", content: "抱抱\n早点睡" });
  });

  it("is deterministic", () => {
    expect(sha256(datasetToJsonl(dataset()))).toBe(sha256(datasetToJsonl(dataset())));
    expect(sha256(datasetToJsonl(dataset()))).toMatch(/^[0-9a-f]{64}$/);
  });

  it("writes an empty string when there is nothing to train on", () => {
    const empty = dataset();
    empty.examples = [];
    expect(datasetToJsonl(empty)).toBe("");
  });
});

describe("preferencesToJsonl", () => {
  it("writes the prompt, the chosen answer and the rejected one", () => {
    const text = preferencesToJsonl(dataset());
    const line = JSON.parse(text.trim());
    expect(line).toMatchObject({
      chosen: "晚安，做个好梦",
      rejected: "晚安",
      source: "ab",
    });
    expect(line.prompt).toEqual([{ role: "user", content: "晚安" }]);
  });
});

describe("planToFile", () => {
  it("carries the numbers and the dependency list, but no record text", () => {
    const plan = planAdapterTraining({
      stats: dataset().stats,
      engine: "mlx",
      baseModel: "local-instruct",
      approved: true,
      environment: env,
    });
    const file = planToFile(7, plan, new Date("2026-11-28T00:00:00Z"));
    expect(file).toMatchObject({
      version: 1,
      personaId: 7,
      engine: "mlx",
      ready: true,
      examples: 2,
      steps: plan.estimate.steps,
      generatedAt: "2026-11-28T00:00:00.000Z",
    });
    expect(file.dependencies.map((dependency) => dependency.name)).toEqual(["mlx-lm", "mlx", "transformers"]);
    const serialized = JSON.stringify(file);
    expect(serialized).not.toContain("在吗");
    expect(serialized).not.toContain("抱抱");
  });
});
