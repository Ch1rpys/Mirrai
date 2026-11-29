import { describe, expect, it } from "vitest";
import {
  describeHardware,
  detectHardware,
  gpuVendorFromName,
  parseDisplayedCudaVersion,
  parseNvidiaSmiQuery,
  type CommandResult,
} from "./hardware";

/**
 * GPU detection (B9.1).
 *
 * The release has to offer the CUDA/ROCm download on the right machines and
 * keep the CPU runtime everywhere else. These cases feed the driver output the
 * real commands print; no GPU is needed.
 */

const ok = (stdout: string): CommandResult => ({ status: 0, stdout, stderr: "" });
const fail: CommandResult = { status: 1, stdout: "", stderr: "not found" };

const windowsNvidia = (query: string) => (command: string, args: string[]): CommandResult => {
  if (command === "nvidia-smi" && args.includes("--query-gpu=name,memory.total,driver_version")) {
    return ok(query);
  }
  if (command === "nvidia-smi") {
    return ok([
      "+-----------------------------------------------------------------------------+",
      "| NVIDIA-SMI 566.03       Driver Version: 566.03       CUDA Version: 12.7     |",
      "+-----------------------------------------------------------------------------+",
    ].join("\n"));
  }
  if (command === "powershell.exe") return fail;
  return fail;
};

describe("gpuVendorFromName", () => {
  it("recognises the four vendors from the names the drivers print", () => {
    expect(gpuVendorFromName("NVIDIA GeForce RTX 4070")).toBe("nvidia");
    expect(gpuVendorFromName("AMD Radeon RX 7900 XTX")).toBe("amd");
    expect(gpuVendorFromName("AMD RYZEN 9 7945HX with Radeon Graphics")).toBe("amd");
    expect(gpuVendorFromName("Apple M5 Max")).toBe("apple");
    expect(gpuVendorFromName("Intel(R) Arc(TM) A770 Graphics")).toBe("intel");
    expect(gpuVendorFromName("Microsoft Basic Display Adapter")).toBe("unknown");
  });
});

describe("parsing the driver output", () => {
  it("reads one nvidia-smi line per GPU", () => {
    expect(parseNvidiaSmiQuery("NVIDIA GeForce RTX 4070, 12282, 566.03\nNVIDIA RTX A6000, 49140, 566.03\n"))
      .toEqual([
        { vendor: "nvidia", name: "NVIDIA GeForce RTX 4070", memoryMb: 12282, driverVersion: "566.03", cudaVersion: null },
        { vendor: "nvidia", name: "NVIDIA RTX A6000", memoryMb: 49140, driverVersion: "566.03", cudaVersion: null },
      ]);
    // A broken line is skipped, not turned into a zero-byte GPU.
    expect(parseNvidiaSmiQuery("garbage\nNVIDIA GeForce RTX 3060, 12288, 560.1\n")).toHaveLength(1);
  });

  it("reads the CUDA version from the plain output", () => {
    expect(parseDisplayedCudaVersion("| CUDA Version: 12.7 |")).toBe("12.7");
    expect(parseDisplayedCudaVersion("| CUDA Version: 13.0.1 |")).toBe("13.0.1");
    expect(parseDisplayedCudaVersion("no gpu here")).toBeNull();
  });
});

describe("detectHardware", () => {
  it("uses MLX on Apple Silicon", () => {
    const report = detectHardware({ platform: "darwin", arch: "arm64", totalMemoryMb: 128 * 1024, cpu: "Apple M5 Max" });
    expect(report.accelerator).toBe("apple-mlx");
    expect(report.recommendedEngine).toBe("mlx");
    expect(report.gpus[0]!.vendor).toBe("apple");
    expect(report.platform).toBe("darwin-arm64");
  });

  it("finds an NVIDIA GPU on Windows and reads its CUDA version", () => {
    const report = detectHardware({
      platform: "win32",
      arch: "x64",
      totalMemoryMb: 64 * 1024,
      run: windowsNvidia("NVIDIA GeForce RTX 4070, 12282, 566.03"),
    });
    expect(report.accelerator).toBe("nvidia-cuda");
    expect(report.recommendedEngine).toBe("peft");
    expect(report.gpus).toHaveLength(1);
    expect(report.gpus[0]!.cudaVersion).toBe("12.7");
  });

  it("finds an AMD GPU from the Windows video-controller list", () => {
    const run = (command: string): CommandResult => {
      if (command === "nvidia-smi") return fail;
      if (command === "powershell.exe") {
        return ok(JSON.stringify([
          { Name: "AMD Radeon RX 7900 XTX", AdapterRAM: 4294967295, DriverVersion: "31.0.24027.1012" },
          { Name: "Microsoft Basic Display Adapter", AdapterRAM: 0, DriverVersion: "10.0.1" },
        ]));
      }
      return fail;
    };
    const report = detectHardware({ platform: "win32", arch: "x64", totalMemoryMb: 32 * 1024, run });
    expect(report.accelerator).toBe("amd-rocm");
    expect(report.gpus).toHaveLength(1);
    expect(report.gpus[0]!.vendor).toBe("amd");
  });

  it("falls back to the CPU when nothing is detected or a command fails", () => {
    const report = detectHardware({
      platform: "win32",
      arch: "x64",
      totalMemoryMb: 16 * 1024,
      run: () => fail,
    });
    expect(report.accelerator).toBe("cpu");
    expect(report.gpus).toEqual([]);
    expect(report.recommendedEngine).toBe("peft");
  });

  it("summarises the machine without any record data", () => {
    const summary = describeHardware({
      platform: "win32-x64",
      arch: "x64",
      cpu: "Intel Core i7",
      totalMemoryMb: 32 * 1024,
      gpus: [{ vendor: "nvidia", name: "NVIDIA GeForce RTX 4070", memoryMb: 12282, driverVersion: "566.03", cudaVersion: "12.7" }],
      accelerator: "nvidia-cuda",
      recommendedEngine: "peft",
    });
    expect(summary).toContain("win32-x64");
    expect(summary).toContain("GeForce RTX 4070");
    expect(summary).toContain("32 GB RAM");
  });
});
