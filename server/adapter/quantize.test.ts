import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  MLX_QUANTIZED_DIR,
  NON_THINKING_TEMPLATE_PREFIX,
  disableThinkingInChatTemplate,
  buildMlxQuantizeCommand,
  ensureMlxQuantizedModel,
  isMlxQuantizedModel,
  mlxQuantizedModelDirectory,
} from "./quantize";

/**
 * The one-time MLX 4-bit conversion (B9.1).
 *
 * Apple Silicon trains/serves through MLX; QLoRA means a converted 4-bit
 * model directory. The command is checked against the installed mlx-lm
 * 0.32.2 CLI (`mlx_lm convert -q --q-bits`), and the caching/failure paths are
 * driven with an injected runner so no model is needed.
 */

const roots: string[] = [];
function tempDir(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), "mirrai-quantize-"));
  roots.push(dir);
  return dir;
}
afterEach(() => {
  while (roots.length) rmSync(roots.pop()!, { recursive: true, force: true });
});

function makeModel(): string {
  const dir = tempDir();
  writeFileSync(path.join(dir, "config.json"), JSON.stringify({ model_type: "qwen3" }));
  writeFileSync(path.join(dir, "model.safetensors"), "bf16");
  return dir;
}

function writeConverted(dir: string): void {
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, "config.json"), JSON.stringify({ quantization: { bits: 4 } }));
  writeFileSync(path.join(dir, "model.safetensors"), "4bit");
}

describe("the 4-bit MLX conversion", () => {
  it("uses the installed mlx-lm convert command with -q --q-bits 4", () => {
    const model = makeModel();
    const command = buildMlxQuantizeCommand({ python: "/runtime/python", modelDirectory: model });
    expect(command.command).toBe("/runtime/python");
    expect(command.args.slice(0, 3)).toEqual(["-m", "mlx_lm", "convert"]);
    expect(command.args).toContain("--hf-path");
    expect(command.args).toContain("--mlx-path");
    expect(command.args).toContain("-q");
    expect(command.args[command.args.indexOf("--q-bits") + 1]).toBe("4");
    expect(command.args).toContain(mlxQuantizedModelDirectory(model));
  });

  it("returns the cached conversion without running the command", async () => {
    const model = makeModel();
    writeConverted(mlxQuantizedModelDirectory(model));
    const run = vi.fn();
    const result = await ensureMlxQuantizedModel({
      python: "/runtime/python",
      modelDirectory: model,
      deps: { run },
    });
    expect(result.converted).toBe(false);
    expect(result.directory).toBe(mlxQuantizedModelDirectory(model));
    expect(run).not.toHaveBeenCalled();
  });

  it("runs the conversion once and verifies the output", async () => {
    const model = makeModel();
    const run = vi.fn(async (_command: string, _args: string[], options: { onLine?: (line: string) => void }) => {
      options.onLine?.("converting...");
      writeConverted(mlxQuantizedModelDirectory(model));
      return { code: 0, output: "ok" };
    });
    const logs: string[] = [];
    const result = await ensureMlxQuantizedModel({
      python: "/runtime/python",
      modelDirectory: model,
      deps: { run, onLog: (line) => logs.push(line) },
    });
    expect(result.converted).toBe(true);
    expect(isMlxQuantizedModel(result.directory)).toBe(true);
    expect(run).toHaveBeenCalledTimes(1);
    expect(logs.join("\n")).toContain("4-bit");
  });

  it("removes a partial conversion when the command fails", async () => {
    const model = makeModel();
    const target = mlxQuantizedModelDirectory(model);
    const run = vi.fn(async () => {
      mkdirSync(target, { recursive: true });
      writeFileSync(path.join(target, "config.json"), "{}");
      return { code: 3, output: "out of memory" };
    });
    await expect(ensureMlxQuantizedModel({
      python: "/runtime/python",
      modelDirectory: model,
      deps: { run },
    })).rejects.toThrow(/conversion failed/);
    expect(existsSync(target)).toBe(false);
  });

  it("refuses a model directory without a config", async () => {
    const empty = tempDir();
    await expect(ensureMlxQuantizedModel({
      python: "/runtime/python",
      modelDirectory: empty,
    })).rejects.toThrow(/config\.json/);
  });

  it("does not treat a directory without weights as converted", () => {
    const dir = tempDir();
    writeFileSync(path.join(dir, "config.json"), "{}");
    expect(isMlxQuantizedModel(dir)).toBe(false);
    writeFileSync(path.join(dir, "weights.safetensors"), "");
    expect(isMlxQuantizedModel(dir)).toBe(true);
    expect(MLX_QUANTIZED_DIR).toBe("mlx-4bit");
  });
});

describe("4-bit everywhere", () => {
  it("ships 4-bit loading in both the training and the serving script", () => {
    const train = readFileSync(new URL("../../scripts/adapter/train_peft.py", import.meta.url), "utf8");
    expect(train).toContain("enable_thinking");
    expect(train).toContain("_chat_template");
    expect(train).toContain("BitsAndBytesConfig");
    expect(train).toContain("load_in_4bit=True");
    expect(train).toContain("prepare_model_for_kbit_training");
    expect(train).toContain("bnb_4bit_quant_type");
    const serve = readFileSync(new URL("../../scripts/adapter/serve_peft.py", import.meta.url), "utf8");
    expect(serve).toContain("enable_thinking");
    expect(serve).toContain("render_chat_prompt");
    expect(serve).toContain("BitsAndBytesConfig");
    expect(serve).toContain("load_in_4bit=True");
    // The app always asks for 4-bit; the escape hatch is debug-only.
    expect(serve).toContain('"--no-4bit"');
  });

  it("puts bitsandbytes into the Windows/Linux release runtime, not the MLX one", () => {
    const prep = readFileSync(new URL("../../scripts/adapter/prepare-runtime.mjs", import.meta.url), "utf8");
    const winBlock = prep.slice(prep.indexOf('"win32-x64": ['), prep.indexOf('"linux-x64": ['));
    const linuxBlock = prep.slice(prep.indexOf('"linux-x64": ['), prep.indexOf('"darwin-arm64": ['));
    const macBlock = prep.slice(prep.indexOf('"darwin-arm64": ['));
    expect(winBlock).toContain('["bitsandbytes", "0.50.2"]');
    expect(linuxBlock).toContain('["bitsandbytes", "0.50.2"]');
    expect(macBlock).not.toContain("bitsandbytes");
  });
});

describe("the thinking template", () => {
  it("makes the converted tokenizer default to no thinking, once", () => {
    const dir = tempDir();
    writeFileSync(path.join(dir, "chat_template.jinja"), "{%- if enable_thinking %}...{%- endif %}");
    expect(disableThinkingInChatTemplate(dir)).toBe(true);
    const patched = readFileSync(path.join(dir, "chat_template.jinja"), "utf8");
    expect(patched.startsWith(NON_THINKING_TEMPLATE_PREFIX)).toBe(true);
    // Cached conversions patch once and are not patched again.
    expect(disableThinkingInChatTemplate(dir)).toBe(false);
  });

  it("patches the older tokenizer_config.json form too", () => {
    const dir = tempDir();
    writeFileSync(path.join(dir, "tokenizer_config.json"), JSON.stringify({
      chat_template: "{%- if enable_thinking %}think{%- endif %}",
    }));
    expect(disableThinkingInChatTemplate(dir)).toBe(true);
    const config = JSON.parse(readFileSync(path.join(dir, "tokenizer_config.json"), "utf8"));
    expect(String(config.chat_template).startsWith(NON_THINKING_TEMPLATE_PREFIX)).toBe(true);
    expect(disableThinkingInChatTemplate(dir)).toBe(false);
  });
});
