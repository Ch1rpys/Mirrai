/**
 * The optional GPU build of the adapter runtime (B9.1).
 *
 * The shipped runtime is CPU-only on purpose: it is the same bytes on every
 * Windows machine and cannot conflict with a driver. A machine with an NVIDIA
 * or a supported AMD card can install a faster torch into a separate
 * `site-gpu` directory, which the runtime puts in front of the CPU layer —
 * the base layer is never overwritten, and deleting the GPU layer is a
 * complete rollback.
 *
 * This module only plans and installs; the settings page asks the user first
 * (the user has to confirm the download) and the route stores that approval.
 * After the install it runs a real `import torch; torch.cuda.is_available()`
 * check and only then marks the layer usable.
 */
import { existsSync, mkdirSync, renameSync, rmSync } from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import type { AdapterRuntime } from "./runtime";
import type { AdapterRegion } from "./state";
import { adapterStateDirectory, readAdapterState, writeAdapterState } from "./state";
import {
  AMD_ROCM_WINDOWS_MIN_DRIVER,
  AMD_ROCM_WINDOWS_TORCH_VERSION,
  PYTORCH_CUDA_VERSION,
  adapterMirrors,
  amdRocmWindowsWheels,
} from "./mirrors";
import type { HardwareReport } from "./hardware";
import type { LocalizedText } from "./types";

export type AccelerationVendor = "nvidia-cuda" | "amd-rocm";

export interface AccelerationState {
  version: 1;
  vendor: AccelerationVendor;
  torchVersion: string;
  cudaVersion: string | null;
  rocmVersion: string | null;
  installedAt: string;
  /** The real import check passed after the install. */
  verified: boolean;
}

export const ACCELERATION_STATE_FILE = "acceleration.json";

function validateAccelerationState(value: unknown): AccelerationState | null {
  if (!value || typeof value !== "object") return null;
  const row = value as Record<string, unknown>;
  if (row.version !== 1) return null;
  if (row.vendor !== "nvidia-cuda" && row.vendor !== "amd-rocm") return null;
  if (typeof row.torchVersion !== "string" || !row.torchVersion) return null;
  return {
    version: 1,
    vendor: row.vendor,
    torchVersion: row.torchVersion,
    cudaVersion: typeof row.cudaVersion === "string" ? row.cudaVersion : null,
    rocmVersion: typeof row.rocmVersion === "string" ? row.rocmVersion : null,
    installedAt: typeof row.installedAt === "string" ? row.installedAt : "",
    verified: row.verified === true,
  };
}

export function readAccelerationState(dataRoot?: string): AccelerationState | null {
  return readAdapterState(ACCELERATION_STATE_FILE, validateAccelerationState, dataRoot);
}

function writeAccelerationState(state: AccelerationState, dataRoot?: string): AccelerationState {
  writeAdapterState(ACCELERATION_STATE_FILE, state, dataRoot);
  return state;
}

export type AccelerationReason =
  | "ok"
  | "no-gpu"
  | "apple-mlx"
  | "unsupported-vendor"
  | "no-runtime"
  | "no-uv"
  | "unsupported-platform";

export interface AccelerationPlan {
  vendor: "none" | "nvidia" | "amd" | "apple" | "intel";
  /** Whether the app can install it automatically. */
  installable: boolean;
  reason: AccelerationReason;
  region: AdapterRegion;
  downloadMb: number | null;
  driverMinimum: string | null;
  label: LocalizedText;
  detail: LocalizedText;
  /** The exact command, for the confirmation dialog and the job log. */
  command: string[] | null;
  targetDirectory: string | null;
}

/** The uv executable inside the runtime, or on PATH. */
export function runtimeUvPath(runtime: AdapterRuntime): string | null {
  const candidates = [
    path.join(runtime.root, "uv.exe"),
    path.join(runtime.root, "bin", "uv.exe"),
    path.join(runtime.root, "bin", "uv"),
    path.join(runtime.root, "uv"),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

function accelSiteDirectory(runtime: AdapterRuntime): string {
  return path.join(runtime.root, runtime.manifest.accelSiteDir ?? "site-gpu");
}

/**
 * What can be installed on this machine.
 *
 * AMD is only offered on Windows x64 and only for the ROCm Windows edition
 * (official AMD wheels, Python 3.12, a recent Radeon/Ryzen driver); anything
 * else keeps the CPU runtime rather than pretending to accelerate.
 */
export function planAcceleration(input: {
  hardware: HardwareReport;
  runtime: AdapterRuntime | null;
  region: AdapterRegion;
}): AccelerationPlan {
  const { hardware, runtime, region } = input;
  const cudaVersion = hardware.gpus.find((gpu) => gpu.vendor === "nvidia")?.cudaVersion ?? null;
  const mirrors = adapterMirrors(region, { cudaVersion });

  if (hardware.accelerator === "apple-mlx") {
    return {
      vendor: "apple",
      installable: false,
      reason: "apple-mlx",
      region,
      downloadMb: null,
      driverMinimum: null,
      label: { zh: "Apple Silicon（MLX）", en: "Apple Silicon (MLX)" },
      detail: {
        zh: "这台 Mac 用 MLX 路线，运行时里已经包含 mlx-lm，不需要额外的 GPU 安装。",
        en: "This Mac uses the MLX route; the runtime already includes mlx-lm, so there is nothing extra to install.",
      },
      command: null,
      targetDirectory: null,
    };
  }
  if (hardware.accelerator === "cpu") {
    return {
      vendor: "none",
      installable: false,
      reason: "no-gpu",
      region,
      downloadMb: null,
      driverMinimum: null,
      label: { zh: "只用 CPU", en: "CPU only" },
      detail: {
        zh: "没有检测到可加速的显卡；CPU 运行时可以下载模型和训练，只是比较慢。",
        en: "No usable GPU was detected. The CPU runtime can still download and train a model, just slowly.",
      },
      command: null,
      targetDirectory: null,
    };
  }
  if (!runtime) {
    return {
      vendor: hardware.accelerator === "nvidia-cuda" ? "nvidia" : "amd",
      installable: false,
      reason: "no-runtime",
      region,
      downloadMb: null,
      driverMinimum: null,
      label: { zh: "找不到随包运行时", en: "The bundled runtime is missing" },
      detail: {
        zh: "先让应用找到 adapter-runtime（重装发布包或用 MIRRAI_ADAPTER_RUNTIME 指定），再安装显卡加速。",
        en: "Let the app find adapter-runtime first (reinstall the release package or set MIRRAI_ADAPTER_RUNTIME), then install GPU acceleration.",
      },
      command: null,
      targetDirectory: null,
    };
  }
  const uv = runtimeUvPath(runtime);
  if (!uv) {
    return {
      vendor: hardware.accelerator === "nvidia-cuda" ? "nvidia" : "amd",
      installable: false,
      reason: "no-uv",
      region,
      downloadMb: null,
      driverMinimum: null,
      label: { zh: "运行时缺少 uv", en: "The runtime has no uv" },
      detail: {
        zh: "发布包里的运行时应当带 uv；请重新安装发布包，或把 uv 放进 adapter-runtime。",
        en: "The release runtime should carry uv; reinstall the package or put uv into adapter-runtime.",
      },
      command: null,
      targetDirectory: null,
    };
  }
  const target = accelSiteDirectory(runtime);

  if (hardware.accelerator === "nvidia-cuda") {
    const tag = mirrors.cudaTag;
    return {
      vendor: "nvidia",
      installable: true,
      reason: "ok",
      region,
      downloadMb: 2_600,
      driverMinimum: null,
      label: {
        zh: `NVIDIA CUDA（${tag}）`,
        en: `NVIDIA CUDA (${tag})`,
      },
      detail: {
        zh: "会下载 CUDA 版 PyTorch 到独立的加速目录；不覆盖自带的 CPU 版，装失败就删掉。",
        en: `Downloads the CUDA build of PyTorch (about 2.6 GB, ${tag}) into a separate accelerator layer; the bundled CPU build is not touched, and a failed install is removed.`,
      },
      command: [
        uv,
        "pip",
        "install",
        "--python",
        runtime.python,
        "--target",
        target,
        "--no-deps",
        `torch==${PYTORCH_CUDA_VERSION}+${tag}`,
        "--index-url",
        mirrors.pytorchIndexes[0]!,
      ],
      targetDirectory: target,
    };
  }

  if (hardware.accelerator === "amd-rocm") {
    if (hardware.platform !== "win32-x64" || hardware.arch !== "x64") {
      return {
        vendor: "amd",
        installable: false,
        reason: "unsupported-platform",
        region,
        downloadMb: null,
        driverMinimum: AMD_ROCM_WINDOWS_MIN_DRIVER,
        label: { zh: "AMD GPU（暂不支持这个平台）", en: "AMD GPU (unsupported platform)" },
        detail: {
          zh: "AMD 的官方 Windows PyTorch 只提供 Windows x64 版本；这台机器继续用 CPU。",
          en: "AMD's official Windows PyTorch wheels are Windows x64 only; this machine keeps using the CPU.",
        },
        command: null,
        targetDirectory: null,
      };
    }
    const wheels = amdRocmWindowsWheels();
    return {
      vendor: "amd",
      installable: true,
      reason: "ok",
      region,
      downloadMb: 4_000,
      driverMinimum: AMD_ROCM_WINDOWS_MIN_DRIVER,
      label: {
        zh: `AMD ROCm（${wheels.release}）`,
        en: `AMD ROCm (${wheels.release})`,
      },
      detail: {
        zh: "会从 AMD 官方 repo.radeon.com 下载 ROCm 与 PyTorch 到独立加速目录。需要 AMD 显卡在官方支持列表里、驱动足够新；装失败自动回退 CPU。",
        en: `Downloads ROCm ${wheels.release} + PyTorch ${AMD_ROCM_WINDOWS_TORCH_VERSION} from AMD's repo.radeon.com (about 4 GB) into a separate accelerator layer. The card must be on AMD's supported list and the driver ${AMD_ROCM_WINDOWS_MIN_DRIVER} or newer; a failed install falls back to CPU.`,
      },
      command: [
        uv,
        "pip",
        "install",
        "--python",
        runtime.python,
        "--target",
        target,
        "--no-deps",
        ...wheels.sdkWheels,
        ...wheels.torchWheels,
      ],
      targetDirectory: target,
    };
  }

  return {
    vendor: "intel",
    installable: false,
    reason: "unsupported-vendor",
    region,
    downloadMb: null,
    driverMinimum: null,
    label: { zh: "Intel 显卡（暂不支持）", en: "Intel GPU (not supported)" },
    detail: {
      zh: "目前只为 NVIDIA 和 AMD 提供加速；Intel 显卡继续用 CPU 运行时。",
      en: "Acceleration is offered for NVIDIA and AMD only; Intel GPUs keep using the CPU runtime.",
    },
    command: null,
    targetDirectory: null,
  };
}

export interface CommandExecution {
  code: number;
  output: string;
}

export interface AccelerationDeps {
  dataRoot?: string;
  signal?: AbortSignal;
  onLog?: (line: string) => void;
  /** Injectable for tests; production spawns a child process. */
  run?: (
    command: string,
    args: string[],
    options: { signal?: AbortSignal; onLine?: (line: string) => void; env?: NodeJS.ProcessEnv },
  ) => Promise<CommandExecution>;
  now?: () => Date;
}

const INSTALL_TIMEOUT_MS = 2 * 60 * 60 * 1000;

function spawnRun(
  command: string,
  args: string[],
  options: { signal?: AbortSignal; onLine?: (line: string) => void; env?: NodeJS.ProcessEnv },
): Promise<CommandExecution> {
  return new Promise((resolve) => {
    const child = spawn(command, args, {
      windowsHide: true,
      env: {
        ...process.env,
        PYTHONIOENCODING: "utf-8",
        PYTHONDONTWRITEBYTECODE: "1",
        ...(options.env ?? {}),
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    let settled = false;
    const timer = setTimeout(() => {
      child.kill();
    }, INSTALL_TIMEOUT_MS);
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
 * Installs the GPU layer and verifies it really sees a GPU.
 *
 * The files go into a temporary directory next to the real one; only a
 * successful `import torch; torch.cuda.is_available()` promotes it. That
 * means a broken download, a too-old driver or a wheel that does not support
 * the card leaves the CPU runtime exactly as it was.
 */
export async function installAcceleration(
  plan: AccelerationPlan,
  runtime: AdapterRuntime,
  deps: AccelerationDeps = {},
): Promise<AccelerationState> {
  if (!plan.installable || !plan.command || !plan.targetDirectory) {
    throw new Error(`GPU acceleration is not installable here (${plan.reason}).`);
  }
  const run = deps.run ?? spawnRun;
  const log = deps.onLog ?? (() => undefined);
  const dataRoot = deps.dataRoot;
  const baseSite = path.join(runtime.root, runtime.manifest.siteDir);
  const target = plan.targetDirectory;
  const staging = `${target}.installing`;
  rmSync(staging, { recursive: true, force: true });
  mkdirSync(staging, { recursive: true, mode: 0o700 });

  // The command was planned with the final directory; point it at the
  // staging directory for the install.
  const command = plan.command.map((part) => (part === target ? staging : part));
  log(`[GPU] ${command[0]} ${command.slice(1).join(" ")}`);
  const install = await run(command[0]!, command.slice(1), {
    ...(deps.signal ? { signal: deps.signal } : {}),
    onLine: (line) => log(line),
  });
  if (install.code !== 0) {
    rmSync(staging, { recursive: true, force: true });
    throw new Error(`The GPU runtime install failed (exit ${install.code}). The CPU runtime is unchanged.`);
  }

  const check = await run(
    runtime.python,
    ["-c", "import torch; print(torch.__version__); print(torch.cuda.is_available())"],
    {
      ...(deps.signal ? { signal: deps.signal } : {}),
      onLine: (line) => log(line),
      env: { PYTHONPATH: [staging, baseSite].join(path.delimiter) },
    },
  );
  const lines = check.output.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const available = lines.includes("True");
  if (check.code !== 0 || !available) {
    rmSync(staging, { recursive: true, force: true });
    throw new Error("The GPU build installed but PyTorch cannot see the card; the CPU runtime is unchanged.");
  }
  const torchVersion = lines.find((line) => /^\d+\.\d+/.test(line)) ?? "unknown";

  rmSync(target, { recursive: true, force: true });
  renameSync(staging, target);
  const cudaMatch = /\+cu(\d{3})/.exec(plan.command.join(" "));
  const state: AccelerationState = {
    version: 1,
    vendor: plan.vendor === "amd" ? "amd-rocm" : "nvidia-cuda",
    torchVersion,
    cudaVersion: plan.vendor === "nvidia" && cudaMatch ? `${cudaMatch[1]!.slice(0, 2)}.${cudaMatch[1]!.slice(2)}` : null,
    rocmVersion: plan.vendor === "amd" ? amdRocmWindowsWheels().release : null,
    installedAt: (deps.now?.() ?? new Date()).toISOString(),
    verified: true,
  };
  writeAccelerationState(state, dataRoot);
  log(`[GPU] verified: torch ${torchVersion}, acceleration layer at ${target}`);
  return state;
}

/** Removes the accelerator layer and its state; the CPU layer keeps working. */
export function removeAcceleration(runtime: AdapterRuntime | null, dataRoot?: string): void {
  if (runtime) {
    rmSync(accelSiteDirectory(runtime), { recursive: true, force: true });
  }
  rmSync(path.join(adapterStateDirectory(dataRoot), ACCELERATION_STATE_FILE), { force: true });
}
