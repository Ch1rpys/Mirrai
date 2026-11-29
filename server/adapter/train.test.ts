import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { planAdapterTraining } from "./plan";
import { readAdapterManifest } from "./manifest";
import {
  DEFAULT_TRAINING_TIMEOUT_MS,
  commandAllowedForEngine,
  runAdapterTraining,
  suggestedTrainingCommand,
  type TrainingRunner,
} from "./train";
import type { AdapterDatasetStats, AdapterEnvironmentReport } from "./types";

/**
 * Running a training command (B9.1).
 *
 * Nothing here trains anything: the runner is injected. What is checked is
 * the gate around it — no plan, no approval, no known command means no
 * process is started — and that a successful run produces a manifest only
 * when the weight files are really there.
 */

const dirs: string[] = [];
function tempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "mirrai-adapter-train-"));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const env: AdapterEnvironmentReport = {
  pythonVersion: "Python 3.12",
  modules: { "mlx-lm": true, mlx: true, transformers: true },
  binaries: {},
  missing: [],
  ready: true,
};

const stats: AdapterDatasetStats = {
  records: 2_000,
  assistantTextRows: 1_500,
  bursts: 1_000,
  keptBursts: 900,
  skippedHeldOut: 10,
  skippedNoContext: 2,
  skippedTooShort: 0,
  heldOutLines: 10,
  examples: 900,
  preferences: 10,
  averageContextChars: 100,
  averageCompletionChars: 20,
};

function plan(ready = true, approved = true) {
  return planAdapterTraining({
    stats,
    engine: "mlx",
    baseModel: "local-instruct",
    approved,
    environment: ready ? env : { ...env, modules: {}, ready: false },
  });
}

function fakeRunner(writeArtifacts = true, code = 0): {
  runner: TrainingRunner;
  calls: Array<{ command: string; args: string[]; cwd: string }>;
} {
  const calls: Array<{ command: string; args: string[]; cwd: string }> = [];
  return {
    calls,
    runner: {
      run(command, args, options) {
        calls.push({ command, args, cwd: options.cwd });
        if (writeArtifacts) writeFileSync(path.join(options.cwd, "adapters.safetensors"), "weights");
        return { code, stdout: code === 0 ? "done" : "boom", stderr: "" };
      },
    },
  };
}

function datasetFile(dir: string): string {
  const file = path.join(dir, "train.jsonl");
  writeFileSync(file, '{"messages":[]}\n');
  return file;
}

describe("the gate", () => {
  it("does not start when the plan is not ready", async () => {
    const dir = tempDir();
    const { runner, calls } = fakeRunner();
    const outcome = await runAdapterTraining({
      plan: plan(false),
      personaId: 7,
      datasetPath: datasetFile(dir),
      outputDir: path.join(dir, "out"),
      command: { command: "python3", args: [], artifacts: ["adapters.safetensors"] },
      runner,
      datasetSha256: "a".repeat(64),
      dataRoot: dir,
    });
    expect(outcome).toMatchObject({ started: false, refusal: "plan-not-ready" });
    expect(calls).toEqual([]);
  });

  it("does not start without the approval", async () => {
    const dir = tempDir();
    const { runner, calls } = fakeRunner();
    const outcome = await runAdapterTraining({
      plan: plan(true, false),
      personaId: 7,
      datasetPath: datasetFile(dir),
      outputDir: path.join(dir, "out"),
      command: { command: "python3", args: [], artifacts: ["adapters.safetensors"] },
      runner,
      datasetSha256: "a".repeat(64),
      dataRoot: dir,
    });
    expect(outcome).toEqual({ started: false, refusal: "not-approved" });
    expect(calls).toEqual([]);
  });

  it("refuses a command that is not the engine's entry point", async () => {
    const dir = tempDir();
    const { runner, calls } = fakeRunner();
    const outcome = await runAdapterTraining({
      plan: plan(),
      personaId: 7,
      datasetPath: datasetFile(dir),
      outputDir: path.join(dir, "out"),
      command: { command: "curl", args: ["https://example.com"], artifacts: ["x"] },
      runner,
      datasetSha256: "a".repeat(64),
      dataRoot: dir,
    });
    expect(outcome).toEqual({ started: false, refusal: "unknown-command" });
    expect(calls).toEqual([]);
  });

  it("refuses when the exported dataset is gone", async () => {
    const dir = tempDir();
    const { runner } = fakeRunner();
    const outcome = await runAdapterTraining({
      plan: plan(),
      personaId: 7,
      datasetPath: path.join(dir, "missing.jsonl"),
      outputDir: path.join(dir, "out"),
      command: { command: "python3", args: [], artifacts: ["adapters.safetensors"] },
      runner,
      datasetSha256: "a".repeat(64),
      dataRoot: dir,
    });
    expect(outcome).toEqual({ started: false, refusal: "dataset-missing" });
  });
});

describe("a finished run", () => {
  it("writes a manifest only after the artifacts exist", async () => {
    const dir = tempDir();
    const { runner, calls } = fakeRunner();
    const outputDir = path.join(dir, "out");
    const outcome = await runAdapterTraining({
      plan: plan(),
      personaId: 7,
      datasetPath: datasetFile(dir),
      outputDir,
      command: { command: "python3", args: ["-m", "mlx_lm.lora"], artifacts: ["adapters.safetensors"] },
      runner,
      datasetSha256: "b".repeat(64),
      now: () => new Date("2026-11-28T00:00:00Z"),
      dataRoot: dir,
    });
    expect(outcome.started).toBe(true);
    if (!outcome.started || !outcome.ok) throw new Error("expected a successful run");
    expect(outcome.manifest).toMatchObject({
      personaId: 7,
      engine: "mlx",
      baseModel: "local-instruct",
      datasetSha256: "b".repeat(64),
      examples: 900,
      preferences: 10,
      trainedAt: "2026-11-28T00:00:00.000Z",
    });
    expect(outcome.manifest.artifacts).toHaveLength(1);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ command: "python3", cwd: outputDir });
    // The manifest is readable back and points at the weights.
    expect(readAdapterManifest(7, dir)).toMatchObject({
      personaId: 7,
      artifacts: [{ name: "adapters.safetensors" }],
    });
  });

  it("writes no manifest when the command fails", async () => {
    const dir = tempDir();
    const { runner } = fakeRunner(true, 2);
    const outputDir = path.join(dir, "out");
    const outcome = await runAdapterTraining({
      plan: plan(),
      personaId: 7,
      datasetPath: datasetFile(dir),
      outputDir,
      command: { command: "python3", args: [], artifacts: ["adapters.safetensors"] },
      runner,
      datasetSha256: "c".repeat(64),
      dataRoot: dir,
    });
    expect(outcome).toMatchObject({ started: true, ok: false, code: 2 });
    expect(readAdapterManifest(7, dir)).toBeNull();
  });

  it("writes no manifest when the command forgot the weights", async () => {
    const dir = tempDir();
    const { runner } = fakeRunner(false);
    const outcome = await runAdapterTraining({
      plan: plan(),
      personaId: 7,
      datasetPath: datasetFile(dir),
      outputDir: path.join(dir, "out"),
      command: { command: "python3", args: [], artifacts: ["adapters.safetensors"] },
      runner,
      datasetSha256: "d".repeat(64),
      dataRoot: dir,
    });
    expect(outcome.started).toBe(true);
    if (!outcome.started) throw new Error("expected the run to start");
    expect(outcome.ok).toBe(false);
    expect(readAdapterManifest(7, dir)).toBeNull();
  });
});

describe("the command helpers", () => {
  it("knows the engine entry points", () => {
    expect(commandAllowedForEngine("mlx", "python3")).toBe(true);
    expect(commandAllowedForEngine("mlx", "/usr/bin/python3")).toBe(true);
    expect(commandAllowedForEngine("mlx", "llama-finetune")).toBe(false);
    expect(commandAllowedForEngine("llama.cpp", "llama-finetune")).toBe(true);
    expect(commandAllowedForEngine("llama.cpp", "python3")).toBe(false);
    expect(commandAllowedForEngine("peft", "python3")).toBe(true);
    expect(commandAllowedForEngine("peft", "python.exe")).toBe(true);
    expect(commandAllowedForEngine("peft", "llama-finetune")).toBe(false);
  });

  it("suggests a command per engine without running it", () => {
    const mlx = suggestedTrainingCommand("mlx", {
      datasetPath: "/tmp/out/train.jsonl",
      outputDir: "/tmp/out/adapter",
      baseModel: "local-instruct",
      steps: 120,
    });
    expect(mlx[0]).toBe("python3");
    expect(mlx).toContain("mlx_lm.lora");
    expect(mlx).toContain("--iters");
    const llama = suggestedTrainingCommand("llama.cpp", {
      datasetPath: "/tmp/out/train.jsonl",
      outputDir: "/tmp/out/adapter",
      baseModel: "local-instruct",
      steps: 120,
    });
    expect(llama[0]).toBe("llama-finetune");
    const peft = suggestedTrainingCommand("peft", {
      datasetPath: "/tmp/out/train.jsonl",
      outputDir: "/tmp/out/adapter",
      baseModel: "local-instruct",
      steps: 120,
      scriptsDir: "/runtime/scripts",
    });
    expect(peft[1]).toBe("/runtime/scripts/train_peft.py");
    expect(peft).toContain("--config");
    expect(DEFAULT_TRAINING_TIMEOUT_MS).toBeGreaterThan(60 * 60 * 1000);
  });
});

describe("the output directory", () => {
  it("is created when missing", async () => {
    const dir = tempDir();
    const outputDir = path.join(dir, "deep", "out");
    const { runner } = fakeRunner();
    const outcome = await runAdapterTraining({
      plan: plan(),
      personaId: 7,
      datasetPath: datasetFile(dir),
      outputDir,
      command: { command: "python3", args: [], artifacts: ["adapters.safetensors"] },
      runner,
      datasetSha256: "e".repeat(64),
      dataRoot: dir,
    });
    expect(outcome.started).toBe(true);
  });
});
