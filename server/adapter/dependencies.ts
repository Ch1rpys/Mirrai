/**
 * The training dependencies the user has to approve (B9.1).
 *
 * The v5 plan said the local adapter would be QLoRA: on Apple Silicon with
 * MLX, everywhere else with the llama.cpp family. None of those packages are
 * on the handbook's dependency whitelist, so this module does not install or
 * import any of them. It only:
 *
 *   - lists exactly what the training would need, with the purpose, the
 *     licence and a rough size, so the approval can be given with the facts;
 *   - probes what this machine already has (read-only: `python3 -c import`
 *     and a PATH look-up, no installs, no downloads);
 *   - reports the gap.
 *
 * The training path refuses to start unless the dependencies are present and
 * the explicit approval variable is set. Nothing here is imported by the app
 * at boot: the adapter is a command-line step, like `pnpm eval`.
 */
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import type { AdapterDependency, AdapterEngine, AdapterEnvironmentReport } from "./types";
import {
  adapterPlatform,
  defaultSystemPython,
  findBinaryOnPath,
  venvPythonPath,
} from "./platform";
import { adapterRuntimeEnvironment, resolveAdapterRuntime } from "./runtime";

/**
 * The environment variable that records the user's approval.
 *
 * It is deliberately awkward: the user has to read the dependency list in
 * `docs/local-adapter.md`, install them, and then set this to the exact word.
 * The approval is for these packages, not for "some training stack".
 */
export const ADAPTER_APPROVAL_ENV = "MIRRAI_ADAPTER_TRAINING_APPROVED";
export const ADAPTER_APPROVAL_VALUE = "yes";

/**
 * Which Python to probe and train with.
 *
 * The system Python on this machine is 3.9.6 (shipped with Xcode), and
 * `mlx-lm` needs 3.11 or newer — so the documented setup is a dedicated
 * virtual environment at `~/.mirrai-adapter`. A probe that always looked at
 * `python3` would report the dependencies as missing even after the user
 * installed them there, so the order is:
 *
 *   1. `MIRRAI_ADAPTER_PYTHON` — an explicit interpreter, if set;
 *   2. `~/.mirrai-adapter/bin/python3` — the documented venv, if it exists;
 *   3. `python3` — whatever is on PATH.
 *
 * Nothing is imported or executed at module load: this only resolves a path.
 */
export const ADAPTER_PYTHON_ENV = "MIRRAI_ADAPTER_PYTHON";
export const ADAPTER_VENV_PYTHON = venvPythonPath();

export function resolvePythonInterpreter(options: {
  env?: NodeJS.ProcessEnv;
  venvPython?: string;
  exists?: (file: string) => boolean;
} = {}): string {
  const env = options.env ?? process.env;
  const explicit = env[ADAPTER_PYTHON_ENV]?.trim();
  if (explicit) return explicit;
  // A release package brings its own interpreter; prefer it over anything
  // installed on the machine so "one-click" really is one click.
  const runtime = resolveAdapterRuntime({ env, exists: options.exists });
  if (runtime) return runtime.python;
  const venvPython = options.venvPython ?? ADAPTER_VENV_PYTHON;
  const exists = options.exists ?? existsSync;
  if (exists(venvPython)) return venvPython;
  return defaultSystemPython();
}

/** The packages and tools a training machine needs. */
export const ADAPTER_TRAINING_DEPENDENCIES: AdapterDependency[] = [
  {
    name: "mlx-lm",
    moduleName: "mlx_lm",
    kind: "python-module",
    purpose: {
      zh: "Apple Silicon 上做 QLoRA 微调与本地推理（本机路线）",
      en: "QLoRA fine-tuning and local inference on Apple Silicon (this machine's route)",
    },
    license: {
      zh: "MIT（Apple 的 mlx-examples 仓库）",
      en: "MIT (Apple's mlx-examples repository)",
    },
    approxDownloadMb: 80,
    note: {
      zh: "只支持 Apple Silicon；训练与推理都要它。本机已按用户批准装在独立 venv（~/.mirrai-adapter，mlx-lm 0.32.2）；实际版本、许可证与体积见 docs/local-adapter.md。",
      en: "Apple Silicon only; needed for both training and inference. Installed on this machine with the user's approval in an isolated venv (~/.mirrai-adapter, mlx-lm 0.32.2); the actual versions, licences and sizes are in docs/local-adapter.md.",
    },
  },
  {
    name: "mlx",
    kind: "python-module",
    purpose: {
      zh: "mlx-lm 的底层数组与 Metal 运行时",
      en: "The array and Metal runtime under mlx-lm",
    },
    license: { zh: "MIT", en: "MIT" },
    approxDownloadMb: 40,
    note: { zh: "随 mlx-lm 一起安装。", en: "Installed together with mlx-lm." },
  },
  {
    name: "transformers",
    kind: "python-module",
    purpose: {
      zh: "读取本地 instruct 模型的 tokenizer 与权重配置（两条路线都会用到）",
      en: "Reads the tokenizer and weight configuration of the local instruct model (used by both routes)",
    },
    license: { zh: "Apache-2.0", en: "Apache-2.0" },
    approxDownloadMb: 500,
    note: { zh: "体积是估计值，以下载时为准。", en: "The size is an estimate; the download decides." },
  },
  {
    name: "peft",
    kind: "python-module",
    purpose: {
      zh: "非 MLX 路线的 LoRA/QLoRA 适配层",
      en: "The LoRA/QLoRA adapter layer for the non-MLX route",
    },
    license: { zh: "Apache-2.0", en: "Apache-2.0" },
    approxDownloadMb: 40,
  },
  {
    name: "accelerate",
    kind: "python-module",
    purpose: {
      zh: "PEFT 训练时的设备放置与混合精度（Windows/Linux 路线）",
      en: "Device placement and mixed precision for the PEFT route (Windows/Linux)",
    },
    license: { zh: "Apache-2.0", en: "Apache-2.0" },
    approxDownloadMb: 20,
    note: { zh: "随发布运行时一起打包，不需要用户单独安装。", en: "Shipped in the release runtime; the user does not install it." },
  },
  {
    name: "safetensors",
    kind: "python-module",
    purpose: {
      zh: "读写本地 instruct 模型的权重与 LoRA 适配器文件",
      en: "Reads and writes the local instruct model weights and the LoRA adapter files",
    },
    license: { zh: "Apache-2.0", en: "Apache-2.0" },
    approxDownloadMb: 10,
    note: { zh: "随发布运行时一起打包。", en: "Shipped in the release runtime." },
  },
  {
    name: "datasets",
    kind: "python-module",
    purpose: {
      zh: "读本模块导出的 JSONL 训练集（可选；mlx-lm 与 llama.cpp 也能直接读 JSONL）",
      en: "Reads the exported JSONL dataset (optional; mlx-lm and llama.cpp can read JSONL directly)",
    },
    license: { zh: "Apache-2.0", en: "Apache-2.0" },
    approxDownloadMb: 60,
    note: { zh: "可选依赖：不装时用导出的 JSONL 直接跑训练命令。", en: "Optional: without it, the training command reads the exported JSONL directly." },
  },
  {
    name: "torch",
    kind: "python-module",
    purpose: {
      zh: "非 Apple 平台用 PyTorch 训练时的后端（Apple Silicon 路线不需要）",
      en: "The backend for training with PyTorch on non-Apple platforms (not needed on the Apple Silicon route)",
    },
    license: { zh: "BSD-3-Clause", en: "BSD-3-Clause" },
    approxDownloadMb: 2_500,
    note: { zh: "体积与 CUDA 版本相关；本机不装。", en: "The size depends on the CUDA build; not installed here." },
  },
  {
    name: "llama.cpp",
    kind: "binary",
    purpose: {
      zh: "旧的非 Apple 训练路线；上游已移除 finetune（PR #8669），只保留用来读已有清单",
      en: "The old non-Apple training route; upstream removed finetune (PR #8669), kept only for reading existing manifests",
    },
    license: { zh: "MIT", en: "MIT" },
    note: {
      zh: "上游提交 be6d7c07d 移除了 finetune，新的非 Apple 计划改用 peft 路线；本机没有安装 llama.cpp。",
      en: "Upstream commit be6d7c07d removed finetune; new non-Apple plans use the peft route. llama.cpp is not installed here.",
    },
  },
];

/** The dependencies for one engine, in the order they are needed. */
export function dependenciesForEngine(engine: AdapterEngine): AdapterDependency[] {
  if (engine === "mlx") {
    const wanted = new Set(["mlx-lm", "mlx", "transformers"]);
    return ADAPTER_TRAINING_DEPENDENCIES.filter((dependency) => wanted.has(dependency.name));
  }
  if (engine === "peft") {
    const wanted = new Set(["torch", "transformers", "peft", "accelerate", "safetensors"]);
    return ADAPTER_TRAINING_DEPENDENCIES.filter((dependency) => wanted.has(dependency.name));
  }
  const wanted = new Set(["transformers", "peft", "torch", "llama.cpp"]);
  return ADAPTER_TRAINING_DEPENDENCIES.filter((dependency) => wanted.has(dependency.name));
}

/**
 * What the probe can answer. Injectable so the tests do not spawn Python.
 */
export interface DependencyProbe {
  pythonPath?: () => string;
  pythonVersion?: () => string | null;
  moduleAvailable?: (name: string) => boolean;
  binaryAvailable?: (name: string) => boolean;
}

/** `python --version`, or null when there is no interpreter. */
function defaultPythonVersion(python = resolvePythonInterpreter()): string | null {
  try {
    const result = spawnSync(python, ["--version"], { encoding: "utf8", timeout: 5_000 });
    if (result.status !== 0) return null;
    const output = `${result.stdout ?? ""}${result.stderr ?? ""}`.trim();
    return output || null;
  } catch {
    return null;
  }
}

/** The environment a probe of the bundled runtime's Python needs. */
function probeEnvironment(python: string): NodeJS.ProcessEnv {
  const runtime = resolveAdapterRuntime();
  const base: NodeJS.ProcessEnv = { ...process.env, PYTHONDONTWRITEBYTECODE: "1" };
  if (runtime && runtime.python === python) Object.assign(base, adapterRuntimeEnvironment(runtime));
  return base;
}

/** Whether a Python module imports. Read-only; no install. */
function defaultModuleAvailable(name: string, python = resolvePythonInterpreter()): boolean {
  // A binary dependency's name is not a module name.
  if (name.includes("llama.cpp")) return defaultBinaryAvailable("llama-finetune");
  try {
    const result = spawnSync(python, ["-c", `import ${name}`], {
      encoding: "utf8",
      timeout: 30_000,
      env: probeEnvironment(python),
    });
    return result.status === 0;
  } catch {
    return false;
  }
}

/** Whether a binary is on PATH, looking for `.exe` on Windows. */
function defaultBinaryAvailable(name: string): boolean {
  return findBinaryOnPath(name) !== null;
}

/**
 * Probes the machine.
 *
 * It only reads: `python3 --version`, `import`ing a module, and looking for a
 * binary on PATH. It does not install anything, download anything, or call a
 * model.
 */
export function detectTrainingEnvironment(probe: DependencyProbe = {}): AdapterEnvironmentReport {
  const pythonPath = probe.pythonPath?.() ?? resolvePythonInterpreter();
  const pythonVersion = (probe.pythonVersion ?? (() => defaultPythonVersion(pythonPath)))();
  const modules: Record<string, boolean> = {};
  const binaries: Record<string, boolean> = {};
  const missing: string[] = [];
  for (const dependency of ADAPTER_TRAINING_DEPENDENCIES) {
    const binaryName = dependency.name.includes("llama.cpp")
      ? "llama-finetune"
      : dependency.name;
    const available = dependency.kind === "binary"
      ? (probe.binaryAvailable ?? defaultBinaryAvailable)(binaryName)
      : (probe.moduleAvailable ?? defaultModuleAvailable)(
          // The import name is not always the package name: `mlx-lm` is
          // imported as `mlx_lm`, and a hyphen is not a valid module name.
          dependency.moduleName ?? dependency.name,
        );
    if (dependency.kind === "binary") binaries[binaryName] = available;
    else modules[dependency.name] = available;
    if (!available) missing.push(dependency.name);
  }
  const runtime = resolveAdapterRuntime();
  const report: AdapterEnvironmentReport = {
    pythonPath,
    pythonVersion,
    modules,
    binaries,
    missing,
    ready: false,
    platform: adapterPlatform(),
    runtime: runtime ? { root: runtime.root, python: runtime.python } : null,
  };
  // Ready means "at least one of the engines has its whole stack"; a machine
  // with MLX is not required to have torch, and the other way round.
  report.ready = Boolean(pythonVersion)
    && (engineReady(report, "mlx") || engineReady(report, "peft") || engineReady(report, "llama.cpp"));
  return report;
}

/**
 * Whether one engine's stack is complete on this machine.
 *
 * MLX route: python + mlx-lm + mlx + transformers (mlx-lm reads the exported
 * JSONL directly). llama.cpp route: python + transformers + peft + torch + a
 * `llama-finetune` binary. `datasets` is optional on both.
 */
export function engineReady(
  environment: Pick<AdapterEnvironmentReport, "pythonVersion" | "modules" | "binaries">,
  engine: AdapterEngine,
): boolean {
  if (!environment.pythonVersion) return false;
  if (engine === "mlx") {
    return ["mlx-lm", "mlx", "transformers"].every((name) => environment.modules[name] === true);
  }
  if (engine === "peft") {
    // The PEFT route needs the three packages and a working interpreter; the
    // release runtime supplies all of them.
    return ["transformers", "peft", "torch"].every((name) => environment.modules[name] === true);
  }
  // Legacy llama.cpp plans also needed the (now removed) finetune binary.
  return ["transformers", "peft", "torch"].every((name) => environment.modules[name] === true)
    && environment.binaries["llama-finetune"] === true;
}

/** Whether the operator has approved the dependencies by setting the env var. */
export function isTrainingApproved(env: NodeJS.ProcessEnv = process.env): boolean {
  return (env[ADAPTER_APPROVAL_ENV] ?? "").trim().toLowerCase() === ADAPTER_APPROVAL_VALUE;
}
