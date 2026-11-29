/**
 * Training one persona's adapter from the settings page (B9.1).
 *
 * This is the piece that turns "there is a plan" into a real run: it checks
 * the model is downloaded, the user approved this model/engine, cuts the
 * dataset from the records (read-only), writes the JSONL and the config, and
 * runs the training with the bundled runtime while reporting step progress to
 * the job manager. The exported dataset is deleted afterwards — it is a copy
 * of the records and has no reason to stay on disk.
 *
 * The CLI path (`pnpm adapter`) stays as it was: this is the same plan and the
 * same runner, with the UI's job wrapper and the bundled Python.
 */
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { resolveDataRoot } from "../bootstrap/bootstrap";
import { loadAdapterDataset } from "./data";
import { planAdapterTraining } from "./plan";
import { datasetToJsonl, planToFile, preferencesToJsonl } from "./export";
import {
  TRAINING_COMMAND_FILE,
  buildMlxLoraConfig,
  buildPeftTrainingConfig,
  buildTrainingCommand,
  commandPath,
  mlxLoraConfigYaml,
  peftConfigPath,
  yamlPath,
} from "./training-config";
import { adapterModelById, adapterModelPath } from "./model-registry";
import { createStreamingTrainingRunner } from "./training-runner";
import { runAdapterTraining } from "./train";
import {
  adapterRuntimeEnvironment,
  adapterScriptsDirectory,
  resolveAdapterRuntime,
} from "./runtime";
import { detectTrainingEnvironment, resolvePythonInterpreter } from "./dependencies";
import { recommendedAdapterEngine } from "./platform";
import { ensureMlxQuantizedModel } from "./quantize";
import { sha256 } from "./manifest";
import { readAdapterApproval } from "./state";
import type { AdapterJobReporter } from "./jobs";
import type { AdapterEngine } from "./types";

export interface TrainingRequest {
  personaId: number;
  userId: number;
  modelId: string;
  engine?: AdapterEngine;
  dataRoot?: string;
  reporter?: AdapterJobReporter;
  signal?: AbortSignal;
  now?: () => Date;
}

export interface TrainingOutcome {
  engine: AdapterEngine;
  modelId: string;
  examples: number;
  steps: number;
  /** Where the verified weights and the manifest live. */
  manifestPath: string;
}

/** The refusal the settings page shows as a toast, with a stable code. */
export class TrainingRefusedError extends Error {
  constructor(readonly code:
    | "model-missing"
    | "model-unknown"
    | "not-approved"
    | "plan-not-ready"
    | "runtime-script-missing"
    | "training-failed", message: string) {
    super(message);
    this.name = "TrainingRefusedError";
  }
}

function parseStep(line: string): { step: number; total: number; loss: number } | null {
  if (!line.trim().startsWith("{")) return null;
  try {
    const row = JSON.parse(line) as Record<string, unknown>;
    if (row.type !== "progress") return null;
    const step = typeof row.step === "number" ? row.step : Number(row.step);
    const total = typeof row.total === "number" ? row.total : Number(row.total);
    const loss = typeof row.loss === "number" ? row.loss : Number(row.loss);
    if (!Number.isFinite(step) || !Number.isFinite(total) || total <= 0) return null;
    return { step, total, loss: Number.isFinite(loss) ? loss : 0 };
  } catch {
    return null;
  }
}

/**
 * Runs one training job for a persona.
 *
 * Throws `TrainingRefusedError` for every "the user has to fix something
 * first" case; the job manager turns that into the failed job the page polls.
 */
export async function trainAdapterForPersona(input: TrainingRequest): Promise<TrainingOutcome> {
  const dataRoot = input.dataRoot ?? resolveDataRoot();
  const reporter = input.reporter;
  const model = adapterModelById(input.modelId);
  if (!model) throw new TrainingRefusedError("model-unknown", `Unknown local model: ${input.modelId}`);
  const modelPath = adapterModelPath(model.id, dataRoot);
  if (!modelPath) {
    throw new TrainingRefusedError(
      "model-missing",
      `The model ${model.repo} is not downloaded yet. Download it first.`,
    );
  }
  const engine = input.engine ?? recommendedAdapterEngine();
  if (engine === "llama.cpp") {
    throw new TrainingRefusedError(
      "plan-not-ready",
      "The llama.cpp training route was removed upstream; use the peft engine.",
    );
  }
  const approval = readAdapterApproval(dataRoot);
  if (!approval || approval.action !== "training" || approval.modelId !== model.id || approval.engine !== engine) {
    throw new TrainingRefusedError(
      "not-approved",
      "Training this model is not approved. Open the local adapter settings and confirm the training.",
    );
  }

  reporter?.log(`[Training] persona ${input.personaId}, ${engine}, ${model.repo}, 4-bit QLoRA`);
  /**
   * The MLX route trains on a converted 4-bit model directory (QLoRA through
   * `mlx_lm convert -q`); the Hugging Face route quantizes on load through
   * bitsandbytes, so only the MLX path needs a conversion step here.
   */
  let baseModelPath = modelPath;
  if (engine === "mlx") {
    const converted = await ensureMlxQuantizedModel({
      python: resolvePythonInterpreter(),
      modelDirectory: modelPath,
      ...(input.signal ? { deps: { signal: input.signal, onLog: (line) => reporter?.log(line) } } : { deps: { onLog: (line) => reporter?.log(line) } }),
    });
    baseModelPath = converted.directory;
    reporter?.log(`[Training] 4-bit MLX model: ${baseModelPath}`);
  }
  const { dataset } = await loadAdapterDataset(input.personaId, input.userId);
  const environment = detectTrainingEnvironment();
  const plan = planAdapterTraining({
    stats: dataset.stats,
    engine,
    baseModel: baseModelPath,
    approved: true,
    environment,
    // The model's defaults keep the run inside the memory budget the settings
    // page quotes: an 8 GB card gets batch 1 / seq 1536 with the 1.7B, a 16 GB
    // card batch 1 / seq 1024 with the 4B.
    batchSize: model.training.batchSize,
  });
  if (!plan.ready) {
    throw new TrainingRefusedError("plan-not-ready", `The training plan is not ready: ${plan.blockers.join(", ")}`);
  }
  const runtime = resolveAdapterRuntime();
  const python = resolvePythonInterpreter();
  const scriptsDir = adapterScriptsDirectory();
  if (engine === "peft" && !existsSync(path.join(scriptsDir, "train_peft.py"))) {
    throw new TrainingRefusedError(
      "runtime-script-missing",
      `The bundled training script is missing (${path.join(scriptsDir, "train_peft.py")}).`,
    );
  }

  const workDir = path.join(dataRoot, "adapter-work", String(input.personaId));
  rmSync(workDir, { recursive: true, force: true });
  mkdirSync(workDir, { recursive: true, mode: 0o700 });
  const outputDir = path.join(workDir, "adapter");
  mkdirSync(outputDir, { recursive: true, mode: 0o700 });
  try {
    const trainJsonl = datasetToJsonl(dataset);
    writeFileSync(path.join(workDir, "train.jsonl"), trainJsonl, { mode: 0o600 });
    writeFileSync(path.join(workDir, "preferences.jsonl"), preferencesToJsonl(dataset), { mode: 0o600 });
    writeFileSync(
      path.join(workDir, "plan.json"),
      `${JSON.stringify(planToFile(input.personaId, plan, input.now?.() ?? new Date()), null, 2)}\n`,
      { mode: 0o600 },
    );

    const command = buildTrainingCommand({
      engine,
      baseModel: baseModelPath,
      datasetDir: workDir,
      adapterDir: outputDir,
      steps: plan.estimate.steps,
      python,
      scriptsDir,
    });
    writeFileSync(commandPath(workDir), `${JSON.stringify(command, null, 2)}\n`, { mode: 0o600 });
    if (engine === "mlx") {
      const config = buildMlxLoraConfig({
        engine,
        baseModel: baseModelPath,
        datasetDir: workDir,
        adapterDir: outputDir,
        estimate: plan.estimate,
        python,
      });
      writeFileSync(yamlPath(workDir), mlxLoraConfigYaml(config), { mode: 0o600 });
    } else if (engine === "peft") {
      const config = buildPeftTrainingConfig({
        engine,
        baseModel: baseModelPath,
        datasetDir: workDir,
        adapterDir: outputDir,
        estimate: plan.estimate,
        python,
        maxSeqLength: model.training.maxSeqLength,
      });
      writeFileSync(peftConfigPath(workDir), `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
    }

    reporter?.progress({
      phase: "training",
      percent: 0,
      detail: `${plan.estimate.examples} examples · about ${plan.estimate.steps} steps`,
    });
    const outcome = await runAdapterTraining({
      plan,
      personaId: input.personaId,
      datasetPath: path.join(workDir, "train.jsonl"),
      outputDir,
      command,
      runner: createStreamingTrainingRunner(),
      datasetSha256: sha256(trainJsonl),
      dataRoot,
      ...(runtime ? { env: adapterRuntimeEnvironment(runtime) } : {}),
      ...(input.signal ? { signal: input.signal } : {}),
      onOutput: (stream, chunk) => {
        for (const line of chunk.split(/\r?\n/)) {
          if (!line.trim()) continue;
          const step = parseStep(line);
          if (step) {
            reporter?.progress({
              phase: "training",
              percent: Math.min(99, Math.round((step.step / step.total) * 100)),
              detail: `step ${step.step}/${step.total} · loss ${step.loss.toFixed(3)}`,
            });
            continue;
          }
          // Only the tail of stderr/stdout is interesting; the JSON progress
          // lines were already consumed above.
          reporter?.log(line.slice(0, 1_000));
        }
        if (stream === "stderr" && chunk.trim() && !chunk.trim().startsWith("{")) {
          // Keep the stderr lines as logs too; they were handled in the loop.
        }
      },
    });
    if (!outcome.started || outcome.ok !== true) {
      const detail = outcome.started ? outcome.output : outcome.refusal;
      throw new TrainingRefusedError("training-failed", `The training did not finish: ${detail}`);
    }
    return {
      engine,
      modelId: model.id,
      examples: plan.estimate.examples,
      steps: plan.estimate.steps,
      manifestPath: outcome.output,
    };
  } finally {
    // The JSONL is a copy of the records; it does not stay behind.
    rmSync(workDir, { recursive: true, force: true });
  }
}
