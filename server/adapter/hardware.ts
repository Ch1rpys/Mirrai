/**
 * What the machine can do for the local adapter (B9.1).
 *
 * The Windows one-click package has to decide, without asking the user to
 * read a GPU spec sheet, whether the CPU runtime that ships in the package is
 * enough or whether it should offer the CUDA/ROCm acceleration download. This
 * module only *detects*: it runs read-only queries (`nvidia-smi`,
 * `Get-CimInstance Win32_VideoController`) and parses the answer. The caller
 * shows the result and the user decides; nothing is installed here.
 *
 * Every command is injectable so the parsing can be tested on a machine with
 * no NVIDIA card (this one) and the Windows paths can be checked on CI.
 */
import os from "node:os";
import { spawnSync } from "node:child_process";
import { adapterPlatform, recommendedAdapterEngine, type AdapterPlatform } from "./platform";
import type { AdapterEngine } from "./types";

export type GpuVendor = "nvidia" | "amd" | "apple" | "intel" | "unknown";

export interface GpuInfo {
  vendor: GpuVendor;
  name: string;
  memoryMb: number | null;
  driverVersion: string | null;
  /** The highest CUDA version `nvidia-smi` reports, when it reports one. */
  cudaVersion: string | null;
}

/** The acceleration the app can offer for this machine. */
export type Accelerator = "apple-mlx" | "nvidia-cuda" | "amd-rocm" | "cpu";

export interface HardwareReport {
  platform: AdapterPlatform;
  arch: string;
  cpu: string;
  totalMemoryMb: number;
  gpus: GpuInfo[];
  accelerator: Accelerator;
  /** The engine the adapter should default to on this machine. */
  recommendedEngine: AdapterEngine;
}

/** The result of one command, as the parser sees it. */
export interface CommandResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

export interface HardwareDeps {
  platform?: NodeJS.Platform;
  arch?: string;
  cpu?: string;
  totalMemoryMb?: number;
  run?: (command: string, args: string[], timeoutMs: number) => CommandResult;
}

function defaultRun(command: string, args: string[], timeoutMs: number): CommandResult {
  try {
    const result = spawnSync(command, args, {
      encoding: "utf8",
      timeout: timeoutMs,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    return {
      status: result.status,
      stdout: result.stdout ?? "",
      stderr: result.stderr ?? result.error?.message ?? "",
    };
  } catch (error) {
    return {
      status: null,
      stdout: "",
      stderr: error instanceof Error ? error.message : String(error),
    };
  }
}

/** The vendor a GPU name belongs to, from the strings the drivers print. */
export function gpuVendorFromName(name: string): GpuVendor {
  const lower = name.toLowerCase();
  if (lower.includes("nvidia") || lower.includes("geforce") || lower.includes("quadro") || lower.includes("tesla")) {
    return "nvidia";
  }
  if (lower.includes("amd") || lower.includes("radeon") || lower.includes("ryzen")) return "amd";
  if (lower.includes("apple")) return "apple";
  if (lower.includes("intel") || lower.includes("arc graphics") || lower.includes("iris")) return "intel";
  return "unknown";
}

/**
 * Parses `nvidia-smi --query-gpu=name,memory.total,driver_version --format=csv,noheader,nounits`.
 *
 * One line per GPU: `NVIDIA GeForce RTX 4070, 12282, 566.03`.
 */
export function parseNvidiaSmiQuery(output: string): GpuInfo[] {
  const gpus: GpuInfo[] = [];
  for (const line of output.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const parts = trimmed.split(",").map((part) => part.trim());
    if (parts.length < 3) continue;
    const name = parts[0]!;
    const memory = Number(parts[1]);
    gpus.push({
      vendor: "nvidia",
      name,
      memoryMb: Number.isFinite(memory) && memory > 0 ? Math.round(memory) : null,
      driverVersion: parts[2] || null,
      cudaVersion: null,
    });
  }
  return gpus;
}

/** The `CUDA Version: X.Y` line from the plain `nvidia-smi` output. */
export function parseDisplayedCudaVersion(output: string): string | null {
  const match = output.match(/CUDA Version:\s*([0-9]+(?:\.[0-9]+){1,2})/i);
  return match ? match[1]! : null;
}

interface VideoControllerRow {
  Name?: unknown;
  AdapterRAM?: unknown;
  DriverVersion?: unknown;
}

function parseVideoControllers(raw: string): GpuInfo[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  const rows: VideoControllerRow[] = Array.isArray(parsed)
    ? (parsed as VideoControllerRow[])
    : parsed && typeof parsed === "object"
      ? [parsed as VideoControllerRow]
      : [];
  const gpus: GpuInfo[] = [];
  for (const row of rows) {
    const name = typeof row.Name === "string" ? row.Name.trim() : "";
    if (!name) continue;
    const vendor = gpuVendorFromName(name);
    // A virtual/remote display adapter is not a GPU to train on.
    if (vendor === "unknown" || /virtual|remote|basic display|microsoft/i.test(name)) continue;
    const ram = typeof row.AdapterRAM === "number" ? row.AdapterRAM : Number(row.AdapterRAM);
    gpus.push({
      vendor,
      name,
      memoryMb: Number.isFinite(ram) && ram > 0 ? Math.round(ram / (1024 * 1024)) : null,
      driverVersion: typeof row.DriverVersion === "string" ? row.DriverVersion : null,
      cudaVersion: null,
    });
  }
  return gpus;
}

/**
 * Looks at the machine.
 *
 * On macOS the answer is the Intel/AMD/Apple GPU from the system profile only
 * when it is an Apple Silicon Mac (that is where MLX runs); on Windows the
 * NVIDIA query comes first because it also carries the CUDA version, then the
 * video-controller list catches AMD. Anything that fails is simply "no GPU
 * found": the CPU runtime always remains the safe choice.
 */
export function detectHardware(deps: HardwareDeps = {}): HardwareReport {
  const platform = deps.platform ?? process.platform;
  const arch = deps.arch ?? process.arch;
  const run = deps.run ?? defaultRun;
  const totalMemoryMb = deps.totalMemoryMb ?? Math.round(os.totalmem() / (1024 * 1024));
  const cpu = deps.cpu ?? (os.cpus()[0]?.model?.trim() || "unknown");
  const gpus: GpuInfo[] = [];

  if (platform === "darwin" && arch === "arm64") {
    gpus.push({
      vendor: "apple",
      name: "Apple Silicon (MLX)",
      memoryMb: null,
      driverVersion: null,
      cudaVersion: null,
    });
  } else if (platform === "win32" || platform === "linux") {
    const smi = run(
      "nvidia-smi",
      ["--query-gpu=name,memory.total,driver_version", "--format=csv,noheader,nounits"],
      5_000,
    );
    if (smi.status === 0 && smi.stdout.trim()) {
      const nvidia = parseNvidiaSmiQuery(smi.stdout);
      if (nvidia.length) {
        const plain = run("nvidia-smi", [], 5_000);
        const cuda = plain.status === 0 ? parseDisplayedCudaVersion(plain.stdout) : null;
        for (const gpu of nvidia) gpus.push({ ...gpu, cudaVersion: cuda });
      }
    }
    if (platform === "win32") {
      const controllers = run(
        "powershell.exe",
        [
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          "Get-CimInstance Win32_VideoController | Select-Object Name,AdapterRAM,DriverVersion | ConvertTo-Json -Compress",
        ],
        8_000,
      );
      if (controllers.status === 0 && controllers.stdout.trim()) {
        for (const gpu of parseVideoControllers(controllers.stdout)) {
          // nvidia-smi already named the NVIDIA cards with their memory.
          if (gpus.some((known) => known.name.toLowerCase() === gpu.name.toLowerCase())) continue;
          gpus.push(gpu);
        }
      }
    }
  }

  const nvidia = gpus.find((gpu) => gpu.vendor === "nvidia");
  const amd = gpus.find((gpu) => gpu.vendor === "amd");
  const accelerator: Accelerator = platform === "darwin" && arch === "arm64"
    ? "apple-mlx"
    : nvidia
      ? "nvidia-cuda"
      : amd
        ? "amd-rocm"
        : "cpu";

  return {
    platform: adapterPlatform(platform, arch),
    arch,
    cpu,
    totalMemoryMb,
    gpus,
    accelerator,
    recommendedEngine: recommendedAdapterEngine(platform, arch),
  };
}

/** A one-line machine summary for the job log (no personal data). */
export function describeHardware(report: HardwareReport): string {
  const gpu = report.gpus.map((entry) => entry.name).join(" / ");
  return `${report.platform} · ${report.cpu} · ${Math.round(report.totalMemoryMb / 1024)} GB RAM${gpu ? ` · ${gpu}` : " · no GPU detected"}`;
}
