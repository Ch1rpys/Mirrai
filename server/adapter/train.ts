/**
 * Running the training command once the user has approved it (B9.1).
 *
 * This module never installs anything and never downloads a model. The user
 * installs the packages listed in `dependencies.ts`, sets the approval
 * variable, and supplies the training command (or takes the suggested one).
 * What is checked here is that:
 *
 *   - the plan says ready (dependencies present, approval set, data enough);
 *   - the command is one of the engines' expected entry points;
 *   - the command runs in the exported dataset's directory with a timeout;
 *   - a successful run produced the named weight files, which are then hashed
 *     into the adapter manifest;
 *   - a failed run writes no manifest at all, so "trained" never means "half
 *     trained".
 *
 * The runner is injectable so tests exercise all of that without Python, MLX
 * or a GPU.
 */
import { spawnSync } from "node:child_process";
import path from "node:path";
import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import type { AdapterEngine, AdapterManifest, AdapterTrainingPlan } from "./types";
import { adapterDirectory, describeArtifacts, writeAdapterManifest } from "./manifest";
import { commandBasename, defaultSystemPython } from "./platform";
import { adapterScriptsDirectory } from "./runtime";

/** The commands an engine may be started with. */
const ENGINE_COMMANDS: Record<AdapterEngine, Set<string>> = {
  mlx: new Set(["python3", "python"]),
  peft: new Set(["python3", "python"]),
  "llama.cpp": new Set(["llama-finetune"]),
};

export interface TrainingCommand {
  command: string;
  args: string[];
  /** The weights the command writes, as bare file names in `outputDir`. */
  artifacts: string[];
}

export interface TrainingRunResult {
  code: number;
  stdout: string;
  stderr: string;
}

/** Runs one command; production spawns it, a test fakes it. */
export interface TrainingRunner {
  run(command: string, args: string[], options: {
    cwd: string;
    env: NodeJS.ProcessEnv;
    timeoutMs: number;
    /** Present when the caller supports cancellation (the settings page). */
    signal?: AbortSignal;
    /** Called for each stdout/stderr chunk; a streaming runner implements it. */
    onOutput?: (stream: "stdout" | "stderr", chunk: string) => void;
  }): TrainingRunResult | Promise<TrainingRunResult>;
}

export const DEFAULT_TRAINING_TIMEOUT_MS = 6 * 60 * 60 * 1000;

/** The real runner: spawnSync, no shell, captured output. */
export function createSpawnTrainingRunner(): TrainingRunner {
  return {
    run(command, args, options) {
      const result = spawnSync(command, args, {
        cwd: options.cwd,
        env: options.env,
        timeout: options.timeoutMs,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      });
      if (result.error) {
        return { code: 1, stdout: result.stdout ?? "", stderr: result.error.message };
      }
      return {
        code: typeof result.status === "number" ? result.status : 1,
        stdout: result.stdout ?? "",
        stderr: result.stderr ?? "",
      };
    },
  };
}

export type TrainingRefusal =
  | "plan-not-ready"
  | "not-approved"
  | "unknown-command"
  | "dataset-missing"
  | "output-dir-missing";

export type TrainingOutcome =
  | { started: false; refusal: TrainingRefusal; blockers?: string[] }
  | { started: true; ok: true; manifest: AdapterManifest; output: string }
  | { started: true; ok: false; code: number; output: string };

export interface RunTrainingInput {
  plan: AdapterTrainingPlan;
  personaId: number;
  datasetPath: string;
  outputDir: string;
  command: TrainingCommand;
  runner?: TrainingRunner;
  timeoutMs?: number;
  now?: () => Date;
  /** Where the exported dataset's hash came from. */
  datasetSha256: string;
  /** The data root the manifest is written under (tests inject a temp one). */
  dataRoot?: string;
  /** Extra environment for the command (the bundled runtime's PYTHONPATH). */
  env?: NodeJS.ProcessEnv;
  /** Cancels the training; the streaming runner kills the child process. */
  signal?: AbortSignal;
  /** Receives the raw output as it happens (the job parses it). */
  onOutput?: (stream: "stdout" | "stderr", chunk: string) => void;
}

/**
 * Runs one training command.
 *
 * The dataset hash is passed in instead of recomputed here so the manifest
 * records exactly the file the plan was made for.
 */
export async function runAdapterTraining(input: RunTrainingInput): Promise<TrainingOutcome> {
  if (!input.plan.approved) {
    return { started: false, refusal: "not-approved" };
  }
  if (!input.plan.ready) {
    return { started: false, refusal: "plan-not-ready", blockers: input.plan.blockers };
  }
  const allowed = ENGINE_COMMANDS[input.plan.engine];
  const executable = commandBasename(input.command.command);
  if (!allowed.has(executable)) {
    return { started: false, refusal: "unknown-command" };
  }
  // The PEFT route runs our own script; a plan must not be started with an
  // arbitrary Python file just because the interpreter is allowed.
  if (input.plan.engine === "peft") {
    const script = input.command.args[0] ?? "";
    if (!/train_peft\.py$/i.test(script)) {
      return { started: false, refusal: "unknown-command" };
    }
  }
  if (!existsSync(input.datasetPath)) {
    return { started: false, refusal: "dataset-missing" };
  }
  mkdirSync(input.outputDir, { recursive: true, mode: 0o700 });

  const runner = input.runner ?? createSpawnTrainingRunner();
  const result = await runner.run(input.command.command, input.command.args, {
    cwd: input.outputDir,
    env: { ...process.env, ...(input.env ?? {}) },
    timeoutMs: input.timeoutMs ?? DEFAULT_TRAINING_TIMEOUT_MS,
    ...(input.signal ? { signal: input.signal } : {}),
    ...(input.onOutput ? { onOutput: input.onOutput } : {}),
  });
  const output = `${result.stdout}${result.stderr}`.slice(-4_000);
  if (result.code !== 0) {
    return { started: true, ok: false, code: result.code, output };
  }
  let artifacts;
  try {
    // The weights are written by the training command into `outputDir`; the
    // manifest and the weights belong together under the data root, so they
    // are copied next to the manifest before they are hashed.
    const dataRoot = input.dataRoot;
    const adapterDir = adapterDirectory(input.personaId, dataRoot);
    mkdirSync(adapterDir, { recursive: true, mode: 0o700 });
    for (const name of input.command.artifacts) {
      if (!name || name.includes("/") || name.includes("\\")) throw new Error(`bad artifact name ${name}`);
      copyFileSync(path.join(input.outputDir, name), path.join(adapterDir, name));
    }
    artifacts = describeArtifacts(adapterDir, input.command.artifacts);
  } catch (error) {
    return {
      started: true,
      ok: false,
      code: 1,
      output: `The training command did not write the expected weight files: ${(error as Error).message}`,
    };
  }
  const manifest: AdapterManifest = {
    version: 1,
    personaId: input.personaId,
    engine: input.plan.engine,
    baseModel: input.plan.baseModel ?? "",
    datasetSha256: input.datasetSha256,
    examples: input.plan.estimate.examples,
    preferences: input.plan.estimate.preferences,
    artifacts,
    trainedAt: (input.now?.() ?? new Date()).toISOString(),
  };
  const file = writeAdapterManifest(manifest, input.dataRoot);
  return { started: true, ok: true, manifest, output: file };
}

/** Whether the command looks like the engine's entry point, for the plan. */
export function commandAllowedForEngine(engine: AdapterEngine, command: string): boolean {
  return ENGINE_COMMANDS[engine].has(commandBasename(command));
}

/** The suggested command, printed by the CLI; never run implicitly. */
export function suggestedTrainingCommand(
  engine: AdapterEngine,
  options: { datasetPath: string; outputDir: string; baseModel: string; steps: number; python?: string; scriptsDir?: string },
): string[] {
  if (engine === "mlx") {
    return [
      options.python ?? "python3", "-m", "mlx_lm.lora",
      "--model", options.baseModel,
      "--train",
      "--data", path.dirname(options.datasetPath),
      "--adapter-path", options.outputDir,
      "--iters", String(options.steps),
      "--batch-size", "2",
    ];
  }
  if (engine === "peft") {
    const scriptsDir = options.scriptsDir ?? adapterScriptsDirectory();
    return [
      options.python ?? defaultSystemPython(),
      path.join(scriptsDir, "train_peft.py"),
      "--config",
      path.join(path.dirname(options.datasetPath), "peft_train_config.json"),
    ];
  }
  return [
    "llama-finetune",
    "--model-base", options.baseModel,
    "--train-data", options.datasetPath,
    "--lora-out", path.join(options.outputDir, "adapter.gguf"),
    "--epochs", "3",
  ];
}
