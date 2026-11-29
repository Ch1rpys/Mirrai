/**
 * The training config and the command file `export` writes (B9.1).
 *
 * The training itself is a separate, user-installed stack; the app only
 * prepares the files that stack reads. Two of them are generated here:
 *
 *   - `mlx_lora_config.yaml` — an `mlx_lm.lora --config` file. The keys are the
 *     ones mlx-lm fills in when its own command line left them unset
 *     (`CONFIG_DEFAULTS` in `mlx_lm/lora.py`), and the data directory is the
 *     one `mlx_lm/tuner/datasets.py` reads `train.jsonl` / `valid.jsonl` /
 *     `test.jsonl` from. Verified against the installed mlx-lm 0.32.2 on
 *     2026-11-28, not against a blog post.
 *   - `train-command.json` — the command `pnpm adapter train` runs (the same
 *     shape `runAdapterTraining` already accepts), so the user does not have
 *     to hand-write it.
 *
 * Nothing here is record text: the config only names paths, counts and
 * hyper-parameters. It is deterministic, so the same plan always produces the
 * same bytes and the file can be re-generated and diffed.
 */
import path from "node:path";
import type { AdapterEngine, AdapterTrainingEstimate } from "./types";
import { PLAN_EPOCHS, PLAN_MAX_STEPS } from "./plan";
import { defaultSystemPython } from "./platform";
import { adapterScriptsDirectory } from "./runtime";
import type { TrainingCommand } from "./train";

/** The config file name, next to the exported JSONL. */
export const MLX_TRAINING_CONFIG_FILE = "mlx_lora_config.yaml";
/** The command file name, next to the exported JSONL. */
export const TRAINING_COMMAND_FILE = "train-command.json";
/** The weight file mlx-lm writes into `adapter_path`. */
export const MLX_ADAPTER_ARTIFACT = "adapters.safetensors";
/**
 * The adapter's own config, written next to the weights by `mlx_lm.lora`.
 *
 * `mlx_lm.server --adapter-path <dir>` and `mlx_lm generate --adapter-path`
 * load the adapter through `mlx_lm.utils.load_adapters`, which reads
 * `adapter_config.json` to rebuild the LoRA layers before it applies
 * `adapters.safetensors`. Copying only the weights produced a directory the
 * app's own server command could not load: the first request died with
 * `FileNotFoundError: adapter_config.json`. The config is therefore part of
 * the manifest's artifact list, not an extra.
 */
export const MLX_ADAPTER_CONFIG_FILE = "adapter_config.json";
/** The weight file the llama.cpp route writes. */
export const LLAMA_CPP_ADAPTER_ARTIFACT = "adapter.gguf";
/** The PEFT route's adapter weights, as `PeftModel.save_pretrained` names them. */
export const PEFT_ADAPTER_ARTIFACT = "adapter_model.safetensors";
/** The PEFT adapter's own config file; the model cannot be loaded without it. */
export const PEFT_ADAPTER_CONFIG_FILE = "adapter_config.json";
/** The JSON config the PEFT training script reads. */
export const PEFT_TRAINING_CONFIG_FILE = "peft_train_config.json";

/**
 * The defaults this stage picked, with the reason.
 *
 * `num_layers: 16` matches mlx-lm's own default and is what a 7B model can
 * train on a 32 GB machine with gradient checkpointing; the rank and the
 * learning rate are the ones mlx-lm's LoRA examples use.
 */
export const MLX_DEFAULT_NUM_LAYERS = 16;
export const MLX_DEFAULT_LEARNING_RATE = 1e-5;
export const MLX_DEFAULT_MAX_SEQ_LENGTH = 2048;
export const MLX_DEFAULT_SEED = 7;
export const MLX_LORA_PARAMETERS = { rank: 8, dropout: 0, scale: 20 } as const;

export interface TrainingConfigInput {
  engine: AdapterEngine;
  /** The directory the bundled Python scripts live in; tests pass one. */
  scriptsDir?: string;
  baseModel: string;
  /** The directory the JSONL was written to (the command's `--data`). */
  datasetDir: string;
  /** The directory the training writes its weights into. */
  adapterDir: string;
  /** The plan's numbers, so the config matches what the CLI showed. */
  estimate: Pick<AdapterTrainingEstimate, "steps" | "batchSize">;
  /** The interpreter to name in the command file; the CLI resolves it. */
  python?: string;
  seed?: number;
  numLayers?: number;
  learningRate?: number;
  maxSeqLength?: number;
}

/** One key of the mlx-lm config; values are YAML scalars or one flat map. */
export type MlxLoraConfig = Record<string, string | number | boolean | Record<string, number>>;

function requireBaseModel(baseModel: string): string {
  const model = baseModel.trim();
  if (!model) {
    throw new Error("The training config needs the local instruct model path (--base-model).");
  }
  return model;
}

/** The plan's step count, kept inside the range the plan promised. */
export function clampTrainingSteps(steps: number): number {
  if (!Number.isFinite(steps)) return 1;
  return Math.max(1, Math.min(PLAN_MAX_STEPS, Math.floor(steps)));
}

/**
 * The `mlx_lm.lora` config for one persona.
 *
 * `train: true` is in the file because `mlx_lm.lora` parses it as a flag whose
 * default is `None`: the config value only applies when the command line did
 * not say otherwise, which is exactly what makes `--config` the whole command.
 */
export function buildMlxLoraConfig(input: TrainingConfigInput): MlxLoraConfig {
  const iterations = clampTrainingSteps(input.estimate.steps);
  return {
    model: requireBaseModel(input.baseModel),
    train: true,
    data: input.datasetDir,
    adapter_path: input.adapterDir,
    iters: iterations,
    batch_size: Math.max(1, Math.floor(input.estimate.batchSize || 1)),
    num_layers: Math.max(1, Math.floor(input.numLayers ?? MLX_DEFAULT_NUM_LAYERS)),
    learning_rate: Number(input.learningRate ?? MLX_DEFAULT_LEARNING_RATE),
    seed: Math.floor(input.seed ?? MLX_DEFAULT_SEED),
    max_seq_length: Math.max(128, Math.floor(input.maxSeqLength ?? MLX_DEFAULT_MAX_SEQ_LENGTH)),
    // A 7B QLoRA run keeps the activations down; without it the default
    // batch does not fit in a 32 GB machine.
    grad_checkpoint: true,
    save_every: Math.max(1, Math.min(100, iterations)),
    steps_per_report: 10,
    steps_per_eval: Math.max(10, Math.min(200, iterations)),
    val_batches: 10,
    lora_parameters: { ...MLX_LORA_PARAMETERS },
  };
}

/**
 * A YAML rendering of the config.
 *
 * Hand-written instead of a YAML dependency: the shape is one level of keys
 * plus one flat map, and no new dependency may be added for it. Strings are
 * emitted as JSON strings (which are valid YAML double-quoted scalars), so a
 * path with spaces, `:` or a `#` cannot break the file.
 */
export function mlxLoraConfigYaml(config: MlxLoraConfig): string {
  const lines: string[] = [];
  for (const [key, value] of Object.entries(config)) {
    if (typeof value === "object" && value !== null) {
      lines.push(`${key}:`);
      for (const [innerKey, innerValue] of Object.entries(value)) {
        lines.push(`  ${innerKey}: ${scalar(innerValue)}`);
      }
    } else {
      lines.push(`${key}: ${scalar(value)}`);
    }
  }
  return `${lines.join("\n")}\n`;
}

function scalar(value: string | number | boolean): string {
  if (typeof value === "string") return JSON.stringify(value);
  if (typeof value === "boolean") return value ? "true" : "false";
  if (!Number.isFinite(value)) throw new Error(`The training config has a non-finite number: ${value}`);
  return String(value);
}

/**
 * The command file `pnpm adapter train` runs.
 *
 * The mlx route runs `python -m mlx_lm.lora --config <yaml>`; the peft route
 * runs our bundled `train_peft.py` with its JSON config; the old llama.cpp
 * route names the upstream binary (kept only for legacy plans). All write
 * their weights into `adapterDir`, which `runAdapterTraining` then copies next
 * to the manifest.
 */
export function buildTrainingCommand(
  input: Omit<TrainingConfigInput, "estimate" | "seed" | "numLayers" | "learningRate" | "maxSeqLength"> & {
    steps: number;
  },
): TrainingCommand {
  if (input.engine === "mlx") {
    return {
      command: input.python ?? "python3",
      args: [
        "-m",
        "mlx_lm.lora",
        "--config",
        yamlPath(input.datasetDir),
      ],
      // Both files: `mlx_lm.server --adapter-path` needs the config to rebuild
      // the LoRA layers before it can apply the weights.
      artifacts: [MLX_ADAPTER_ARTIFACT, MLX_ADAPTER_CONFIG_FILE],
    };
  }
  if (input.engine === "peft") {
    const scriptsDir = input.scriptsDir ?? adapterScriptsDirectory();
    return {
      command: input.python ?? defaultSystemPython(),
      args: [path.join(scriptsDir, "train_peft.py"), "--config", peftConfigPath(input.datasetDir)],
      artifacts: [PEFT_ADAPTER_ARTIFACT, PEFT_ADAPTER_CONFIG_FILE],
    };
  }
  return {
    command: "llama-finetune",
    args: [
      "--model-base",
      requireBaseModel(input.baseModel),
      "--train-data",
      `${input.datasetDir}/train.jsonl`,
      "--lora-out",
      path.join(input.adapterDir, LLAMA_CPP_ADAPTER_ARTIFACT),
      "--epochs",
      "3",
    ],
    artifacts: [LLAMA_CPP_ADAPTER_ARTIFACT],
  };
}

/**
 * The 4-bit QLoRA settings.
 *
 * The base model is frozen in 4-bit NF4; only the LoRA parameters train. This
 * is what the app ships: it is the difference between "4B needs 16 GB" and
 * "4B might fit on 8 GB" and it also gives CPU training a memory budget.
 * `computeDtype` auto picks bf16 on a capable CUDA card and fp32 on CPU.
 */
export interface PeftQuantizationConfig {
  loadIn4bit: boolean;
  quantType: "nf4" | "fp4";
  doubleQuant: boolean;
  computeDtype: "auto" | "bfloat16" | "float16" | "float32";
}

export const PEFT_QUANTIZATION: PeftQuantizationConfig = {
  loadIn4bit: true,
  quantType: "nf4",
  doubleQuant: true,
  computeDtype: "auto",
};

/** One PEFT training config, in the shape `train_peft.py` reads. */
export interface PeftTrainingConfig {
  version: 1;
  quantization: PeftQuantizationConfig;
  baseModel: string;
  datasetDir: string;
  outputDir: string;
  epochs: number;
  batchSize: number;
  maxSteps: number;
  maxSeqLength: number;
  learningRate: number;
  seed: number;
  lora: { r: number; alpha: number; dropout: number };
  device: "auto";
  dtype: "auto";
}

/** The LoRA defaults for the PEFT route on a local 7B-class model. */
export const PEFT_DEFAULT_LEARNING_RATE = 1e-4;
export const PEFT_DEFAULT_MAX_SEQ_LENGTH = 2048;
export const PEFT_DEFAULT_LORA = { r: 16, alpha: 32, dropout: 0.05 } as const;

/** The JSON the bundled PEFT training script reads. */
export function buildPeftTrainingConfig(input: TrainingConfigInput): PeftTrainingConfig {
  return {
    version: 1,
    quantization: { ...PEFT_QUANTIZATION },
    baseModel: requireBaseModel(input.baseModel),
    datasetDir: input.datasetDir,
    outputDir: input.adapterDir,
    epochs: PLAN_EPOCHS,
    batchSize: Math.max(1, Math.floor(input.estimate.batchSize || 1)),
    maxSteps: clampTrainingSteps(input.estimate.steps),
    maxSeqLength: Math.max(128, Math.floor(input.maxSeqLength ?? PEFT_DEFAULT_MAX_SEQ_LENGTH)),
    learningRate: PEFT_DEFAULT_LEARNING_RATE,
    seed: Math.floor(input.seed ?? MLX_DEFAULT_SEED),
    lora: { ...PEFT_DEFAULT_LORA },
    device: "auto",
    dtype: "auto",
  };
}

/** Where the PEFT training config sits for a dataset directory. */
export function peftConfigPath(datasetDir: string): string {
  return path.join(datasetDir, PEFT_TRAINING_CONFIG_FILE);
}

/** Where the YAML config sits for a dataset directory. */
export function yamlPath(datasetDir: string): string {
  return path.join(datasetDir, MLX_TRAINING_CONFIG_FILE);
}

/** Where the command file sits for a dataset directory. */
export function commandPath(datasetDir: string): string {
  return path.join(datasetDir, TRAINING_COMMAND_FILE);
}

/** A one-line description of what the config will do, for the CLI. */
export function describeTrainingConfig(engine: AdapterEngine, config: MlxLoraConfig): string {
  if (engine === "mlx") {
    return `iters ${String(config.iters)} / batch ${String(config.batch_size)} / ${String(config.num_layers)} layers / seq ${String(config.max_seq_length)}`;
  }
  return `${engine} engine with the exported train.jsonl`;
}

/** A one-line description of the PEFT config, for the CLI. */
export function describePeftTrainingConfig(config: PeftTrainingConfig): string {
  const quant = config.quantization.loadIn4bit ? `4-bit ${config.quantization.quantType}` : "full precision";
  return `${config.epochs} epochs / batch ${config.batchSize} / max ${config.maxSteps} steps / seq ${config.maxSeqLength} / LoRA r${config.lora.r} / ${quant}`;
}
