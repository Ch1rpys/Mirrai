/**
 * Converting the downloaded model to the 4-bit MLX form (B9.1).
 *
 * The Windows/Linux route loads the Hugging Face weights through
 * bitsandbytes and quantizes them on the fly, so it needs no conversion file.
 * Apple Silicon trains and serves through MLX instead; MLX wants a converted
 * model directory, and QLoRA means that directory is 4-bit (the `-q` flag of
 * `mlx_lm convert`). The conversion is a one-time, local, CPU/GPU step of a
 * few minutes; the result is cached next to the downloaded model and the
 * original bf16 files stay in place so the user can delete/redownload later.
 */
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";

/** The directory (inside the downloaded model) that holds the 4-bit MLX copy. */
export const MLX_QUANTIZED_DIR = "mlx-4bit";

/** The 4-bit bits per weight used for QLoRA. */
export const MLX_QUANT_BITS = 4;
/**
 * The template line that makes Qwen3 answer directly instead of "thinking".
 *
 * Qwen3's chat template defaults to a thinking block; serving the adapter
 * with that default makes a small max-tokens budget fill with reasoning and
 * leaves `content` empty (observed end-to-end on the 1.7B model). The local
 * adapter only needs the tone sample/reply, so the template is pinned to
 * non-thinking for the whole route (training and inference both use this
 * converted directory).
 */
export const NON_THINKING_TEMPLATE_PREFIX = "{%- set enable_thinking = false %}\n";

export interface QuantizeCommand {
  command: string;
  args: string[];
}

/** Where the 4-bit MLX model lives for a downloaded model directory. */
export function mlxQuantizedModelDirectory(modelDirectory: string): string {
  return path.join(modelDirectory, MLX_QUANTIZED_DIR);
}

/**
 * The conversion command.
 *
 * `mlx_lm convert` is the supported entry point in the installed 0.32.2
 * (the old `python -m mlx_lm.convert` form warns and is deprecated). It reads
 * the Hugging Face directory and writes the quantized MLX directory.
 */
export function buildMlxQuantizeCommand(input: {
  python: string;
  modelDirectory: string;
}): QuantizeCommand {
  return {
    command: input.python,
    args: [
      "-m",
      "mlx_lm",
      "convert",
      "--hf-path",
      input.modelDirectory,
      "--mlx-path",
      mlxQuantizedModelDirectory(input.modelDirectory),
      "-q",
      "--q-bits",
      String(MLX_QUANT_BITS),
    ],
  };
}

/** A converted model has a config and at least one weighted file. */
export function isMlxQuantizedModel(directory: string): boolean {
  if (!existsSync(path.join(directory, "config.json"))) return false;
  try {
    return readdirSync(directory).some((name) => name.endsWith(".safetensors"));
  } catch {
    return false;
  }
}

export interface QuantizeRunResult {
  code: number;
  output: string;
}

/**
 * Makes the tokenizer template default to no thinking.
 *
 * The MLX conversion copies the tokenizer; newer tokenizer helpers keep the
 * Jinja template in `chat_template.jinja`, older ones in
 * `tokenizer_config.json`. Either form is patched once, idempotently.
 */
export function disableThinkingInChatTemplate(directory: string): boolean {
  const jinja = path.join(directory, "chat_template.jinja");
  if (existsSync(jinja)) {
    const text = readFileSync(jinja, "utf8");
    if (text.includes("enable_thinking") && !text.includes("set enable_thinking")) {
      writeFileSync(jinja, NON_THINKING_TEMPLATE_PREFIX + text, "utf8");
      return true;
    }
    return false;
  }
  const configPath = path.join(directory, "tokenizer_config.json");
  if (!existsSync(configPath)) return false;
  try {
    const config = JSON.parse(readFileSync(configPath, "utf8")) as Record<string, unknown>;
    const template = config.chat_template;
    if (typeof template !== "string" || !template.includes("enable_thinking") || template.includes("set enable_thinking")) {
      return false;
    }
    config.chat_template = NON_THINKING_TEMPLATE_PREFIX + template;
    writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`, "utf8");
    return true;
  } catch {
    return false;
  }
}

export interface QuantizeDeps {
  exists?: (file: string) => boolean;
  /** The process runner; production spawns `mlx_lm convert`. */
  run?: (
    command: string,
    args: string[],
    options: { onLine?: (line: string) => void; signal?: AbortSignal; timeoutMs?: number },
  ) => Promise<QuantizeRunResult>;
  onLog?: (line: string) => void;
  signal?: AbortSignal;
  timeoutMs?: number;
  now?: () => Date;
}

const QUANTIZE_TIMEOUT_MS = 30 * 60 * 1_000;

function spawnRun(
  command: string,
  args: string[],
  options: { onLine?: (line: string) => void; signal?: AbortSignal; timeoutMs?: number },
): Promise<QuantizeRunResult> {
  return new Promise((resolve) => {
    const child = spawn(command, args, {
      windowsHide: true,
      env: { ...process.env, PYTHONIOENCODING: "utf-8", PYTHONDONTWRITEBYTECODE: "1" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    let settled = false;
    const timer = setTimeout(() => child.kill(), options.timeoutMs ?? QUANTIZE_TIMEOUT_MS);
    const onAbort = () => child.kill();
    options.signal?.addEventListener("abort", onAbort, { once: true });
    const consume = (chunk: Buffer) => {
      const text = chunk.toString("utf8");
      output = `${output}${text}`.slice(-20_000);
      for (const line of text.split(/\r?\n/)) {
        if (line.trim()) options.onLine?.(line);
      }
    };
    child.stdout?.on("data", consume);
    child.stderr?.on("data", consume);
    const finish = (code: number) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", onAbort);
      resolve({ code, output });
    };
    child.on("error", (error) => {
      output += `\n${error.message}`;
      finish(1);
    });
    child.on("close", (code) => finish(typeof code === "number" ? code : 1));
  });
}

/**
 * Makes sure the 4-bit MLX copy exists; converts it once if needed.
 *
 * A partial conversion (the process died halfway) is removed before retrying,
 * so the cached directory always means "complete".
 */
export async function ensureMlxQuantizedModel(input: {
  python: string;
  modelDirectory: string;
  deps?: QuantizeDeps;
}): Promise<{ directory: string; converted: boolean }> {
  const deps = input.deps ?? {};
  const exists = deps.exists ?? existsSync;
  if (!exists(path.join(input.modelDirectory, "config.json"))) {
    throw new Error(`The downloaded model has no config.json: ${input.modelDirectory}`);
  }
  const directory = mlxQuantizedModelDirectory(input.modelDirectory);
  if (isMlxQuantizedModel(directory)) {
    disableThinkingInChatTemplate(directory);
    return { directory, converted: false };
  }

  const log = deps.onLog ?? (() => undefined);
  log("[MLX] converting the model to 4-bit (one time, a few minutes)...");
  const built = buildMlxQuantizeCommand({ python: input.python, modelDirectory: input.modelDirectory });
  log(`[MLX] ${built.command} ${built.args.join(" ")}`);
  const result = await (deps.run ?? spawnRun)(built.command, built.args, {
    onLine: (line) => log(line),
    ...(deps.signal ? { signal: deps.signal } : {}),
    ...(deps.timeoutMs ? { timeoutMs: deps.timeoutMs } : {}),
  });
  if (result.code !== 0) {
    rmSync(directory, { recursive: true, force: true });
    throw new Error(`The 4-bit MLX conversion failed (exit ${result.code}). ${result.output.slice(-2_000)}`);
  }
  if (!isMlxQuantizedModel(directory)) {
    rmSync(directory, { recursive: true, force: true });
    throw new Error("The 4-bit MLX conversion finished but wrote no model files.");
  }
  disableThinkingInChatTemplate(directory);
  return { directory, converted: true };
}
