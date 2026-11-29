import { describe, expect, it } from "vitest";
import {
  LLAMA_CPP_ADAPTER_ARTIFACT,
  MLX_ADAPTER_ARTIFACT,
  MLX_ADAPTER_CONFIG_FILE,
  MLX_DEFAULT_NUM_LAYERS,
  MLX_TRAINING_CONFIG_FILE,
  PEFT_ADAPTER_ARTIFACT,
  PEFT_ADAPTER_CONFIG_FILE,
  TRAINING_COMMAND_FILE,
  buildMlxLoraConfig,
  buildPeftTrainingConfig,
  buildTrainingCommand,
  clampTrainingSteps,
  commandPath,
  describePeftTrainingConfig,
  mlxLoraConfigYaml,
  peftConfigPath,
  yamlPath,
} from "./training-config";
import { PLAN_MAX_STEPS } from "./plan";

/**
 * The training config and command (B9.1).
 *
 * The files point at paths and carry numbers; a test that only checked "it
 * reports ready" would pass with a config mlx-lm cannot read. These cases
 * read the keys mlx-lm 0.32.2 actually consumes (`CONFIG_DEFAULTS` in
 * `mlx_lm/lora.py`, `train.jsonl` in `mlx_lm/tuner/datasets.py`) and the
 * values the plan promised the user.
 */

const estimate = { steps: 400, batchSize: 2 };

function config(baseModel = "/models/instruct-7b") {
  return buildMlxLoraConfig({
    engine: "mlx",
    baseModel,
    datasetDir: "/tmp/mirrai-adapter",
    adapterDir: "/tmp/mirrai-adapter/adapter",
    estimate,
    python: "/usr/bin/python3",
  });
}

describe("buildMlxLoraConfig", () => {
  it("is the config mlx_lm.lora reads: model, data, adapter_path, iters", () => {
    const value = config();
    // Keys mlx-lm's CONFIG_DEFAULTS fills when its own command line is unset.
    expect(value.model).toBe("/models/instruct-7b");
    expect(value.train).toBe(true);
    expect(value.data).toBe("/tmp/mirrai-adapter");
    expect(value.adapter_path).toBe("/tmp/mirrai-adapter/adapter");
    expect(value.iters).toBe(400);
    expect(value.batch_size).toBe(2);
    expect(value.num_layers).toBe(MLX_DEFAULT_NUM_LAYERS);
    expect(value.max_seq_length).toBe(2048);
    // Gradient checkpointing is what keeps a 7B run inside 32 GB.
    expect(value.grad_checkpoint).toBe(true);
    expect(value.lora_parameters).toEqual({ rank: 8, dropout: 0, scale: 20 });
  });

  it("never lets the step count leave the range the plan promised", () => {
    expect(clampTrainingSteps(0)).toBe(1);
    expect(clampTrainingSteps(-3)).toBe(1);
    expect(clampTrainingSteps(12.9)).toBe(12);
    expect(clampTrainingSteps(Number.POSITIVE_INFINITY)).toBe(1);
    expect(clampTrainingSteps(9999)).toBe(PLAN_MAX_STEPS);
    const value = buildMlxLoraConfig({
      engine: "mlx",
      baseModel: "/models/instruct-7b",
      datasetDir: "/tmp/data",
      adapterDir: "/tmp/data/adapter",
      estimate: { steps: 9999, batchSize: 2 },
    });
    expect(value.iters).toBe(PLAN_MAX_STEPS);
    expect(value.save_every).toBeLessThanOrEqual(100);
  });

  it("refuses to name no model, because the file would be unreadable", () => {
    expect(() => config("   ")).toThrow(/base-model/);
    expect(() =>
      buildMlxLoraConfig({
        engine: "mlx",
        baseModel: "",
        datasetDir: "/tmp/data",
        adapterDir: "/tmp/data/adapter",
        estimate,
      }),
    ).toThrow(/base-model/);
  });

  it("carries no conversation text: only paths, numbers and switches", () => {
    const value = config();
    expect(JSON.stringify(value)).not.toMatch(/[\u4e00-\u9fff]/);
    // Every value is a path, a number, a boolean or the flat LoRA map; a
    // record line would be a string that is none of those.
    const values = Object.values(value).filter((entry) => typeof entry === "string");
    for (const entry of values) {
      expect(entry.startsWith("/"), `unexpected config string: ${entry}`).toBe(true);
    }
    expect(Object.keys(value)).not.toContain("examples");
    expect(JSON.stringify(value)).not.toContain("在吗");
  });
});

describe("mlxLoraConfigYaml", () => {
  it("renders a file YAML can load, one flat key per line and one map", () => {
    const yaml = mlxLoraConfigYaml(config());
    expect(yaml.endsWith("\n")).toBe(true);
    expect(yaml).toContain('model: "/models/instruct-7b"');
    expect(yaml).toContain('data: "/tmp/mirrai-adapter"');
    expect(yaml).toContain("train: true");
    expect(yaml).toContain("iters: 400");
    expect(yaml).toContain("lora_parameters:\n  rank: 8\n  dropout: 0\n  scale: 20");
    // No tabs, no unquoted paths: a path with a colon or a # must not
    // become YAML syntax.
    expect(yaml).not.toContain("\t");
  });

  it("escapes a path that would otherwise be YAML syntax", () => {
    const yaml = mlxLoraConfigYaml(
      buildMlxLoraConfig({
        engine: "mlx",
        baseModel: '/models/a: b # c"',
        datasetDir: "/tmp/x #1",
        adapterDir: "/tmp/x/adapter",
        estimate,
      }),
    );
    expect(yaml).toContain('model: "/models/a: b # c\\""');
    expect(yaml).toContain('data: "/tmp/x #1"');
  });

  it("is deterministic, so a re-export diffs clean", () => {
    expect(mlxLoraConfigYaml(config())).toBe(mlxLoraConfigYaml(config()));
  });
});

describe("buildTrainingCommand", () => {
  it("names the interpreter and the config for mlx", () => {
    const command = buildTrainingCommand({
      engine: "mlx",
      baseModel: "/models/instruct-7b",
      datasetDir: "/tmp/data",
      adapterDir: "/tmp/data/adapter",
      steps: 400,
      python: "/Users/me/.mirrai-adapter/bin/python3",
    });
    expect(command.command).toBe("/Users/me/.mirrai-adapter/bin/python3");
    expect(command.args).toEqual(["-m", "mlx_lm.lora", "--config", yamlPath("/tmp/data")]);
    expect(command.artifacts).toEqual([MLX_ADAPTER_ARTIFACT, MLX_ADAPTER_CONFIG_FILE]);
  });

  it("runs the bundled PEFT training script on the Windows/Linux route", () => {
    const command = buildTrainingCommand({
      engine: "peft",
      baseModel: "/models/instruct-7b",
      datasetDir: "/tmp/data",
      adapterDir: "/tmp/data/adapter",
      steps: 400,
      scriptsDir: "/runtime/scripts",
      python: "/runtime/python/python.exe",
    });
    expect(command.command).toBe("/runtime/python/python.exe");
    expect(command.args).toEqual([
      "/runtime/scripts/train_peft.py",
      "--config",
      peftConfigPath("/tmp/data"),
    ]);
    expect(command.artifacts).toEqual([PEFT_ADAPTER_ARTIFACT, PEFT_ADAPTER_CONFIG_FILE]);
    const config = buildPeftTrainingConfig({
      engine: "peft",
      baseModel: "/models/instruct-7b",
      datasetDir: "/tmp/data",
      adapterDir: "/tmp/data/adapter",
      estimate: { steps: 400, batchSize: 2 },
    });
    expect(config).toMatchObject({
      version: 1,
      quantization: {
        loadIn4bit: true,
        quantType: "nf4",
        doubleQuant: true,
        computeDtype: "auto",
      },
      baseModel: "/models/instruct-7b",
      datasetDir: "/tmp/data",
      outputDir: "/tmp/data/adapter",
      maxSteps: 400,
      device: "auto",
    });
    expect(config.lora.r).toBeGreaterThan(0);
    // The model tier chooses the sequence budget that keeps it in VRAM:
    // 1.7B on an 8 GB card uses more sequence than the 4B on 16 GB.
    const small = buildPeftTrainingConfig({
      engine: "peft",
      baseModel: "/models/instruct",
      datasetDir: "/tmp/data",
      adapterDir: "/tmp/data/adapter",
      estimate: { steps: 400, batchSize: 1 },
      maxSeqLength: 1_536,
    });
    expect(small.maxSeqLength).toBe(1_536);
    expect(small.batchSize).toBe(1);
    expect(config.maxSeqLength).toBe(2_048);
    expect(describePeftTrainingConfig(config)).toContain("LoRA");
    expect(describePeftTrainingConfig(config)).toContain("4-bit nf4");
  });

  it("uses the llama.cpp entry point for the legacy route", () => {
    const command = buildTrainingCommand({
      engine: "llama.cpp",
      baseModel: "/models/instruct-7b",
      datasetDir: "/tmp/data",
      adapterDir: "/tmp/data/adapter",
      steps: 400,
    });
    expect(command.command).toBe("llama-finetune");
    expect(command.args).toContain("--model-base");
    expect(command.args).toContain("/tmp/data/train.jsonl");
    expect(command.artifacts).toEqual([LLAMA_CPP_ADAPTER_ARTIFACT]);
  });

  it("keeps the config and command next to the exported dataset", () => {
    expect(yamlPath("/tmp/data")).toBe(`/tmp/data/${MLX_TRAINING_CONFIG_FILE}`);
    expect(commandPath("/tmp/data")).toBe(`/tmp/data/${TRAINING_COMMAND_FILE}`);
  });
});
