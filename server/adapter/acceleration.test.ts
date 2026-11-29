import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  ACCELERATION_STATE_FILE,
  installAcceleration,
  planAcceleration,
  readAccelerationState,
  removeAcceleration,
  runtimeUvPath,
} from "./acceleration";
import { readAdapterRuntime } from "./runtime";
import { adapterStateDirectory } from "./state";
import type { HardwareReport } from "./hardware";

/**
 * The optional GPU build (B9.1).
 *
 * The install writes a separate accelerator layer, verifies it can actually
 * import a CUDA-aware torch, and leaves the shipped CPU runtime untouched on
 * every failure. The tests drive the process runner, so no GPU and no real
 * download is needed.
 */

const roots: string[] = [];
function tempRoot(): string {
  const root = mkdtempSync(path.join(os.tmpdir(), "mirrai-acceleration-"));
  roots.push(root);
  return root;
}
afterEach(() => {
  while (roots.length) rmSync(roots.pop()!, { recursive: true, force: true });
});

function makeRuntime(platform: "win32-x64" | "darwin-arm64" = "win32-x64"): { root: string; runtime: NonNullable<ReturnType<typeof readAdapterRuntime>> } {
  const root = tempRoot();
  mkdirSync(path.join(root, "python"), { recursive: true });
  writeFileSync(path.join(root, "python", "python.exe"), "");
  mkdirSync(path.join(root, "site"), { recursive: true });
  writeFileSync(path.join(root, "uv.exe"), "");
  writeFileSync(path.join(root, "runtime.json"), JSON.stringify({
    version: 1,
    platform,
    pythonRelPath: "python/python.exe",
    siteDir: "site",
    accelSiteDir: "site-gpu",
    packages: { torch: "2.9.1" },
  }));
  const runtime = readAdapterRuntime(root);
  if (!runtime) throw new Error("the test runtime did not read");
  return { root, runtime };
}

function hardware(overrides: Partial<HardwareReport> = {}): HardwareReport {
  return {
    platform: "win32-x64",
    arch: "x64",
    cpu: "Intel Core i7",
    totalMemoryMb: 32 * 1024,
    gpus: [{ vendor: "nvidia", name: "NVIDIA GeForce RTX 4070", memoryMb: 12282, driverVersion: "566.03", cudaVersion: "12.7" }],
    accelerator: "nvidia-cuda",
    recommendedEngine: "peft",
    ...overrides,
  };
}

describe("planAcceleration", () => {
  it("offers nothing extra on an Apple Silicon Mac (MLX is already in the runtime)", () => {
    const { runtime } = makeRuntime("darwin-arm64");
    const plan = planAcceleration({
      hardware: hardware({ platform: "darwin-arm64", accelerator: "apple-mlx", gpus: [] }),
      runtime,
      region: "global",
    });
    expect(plan.installable).toBe(false);
    expect(plan.reason).toBe("apple-mlx");
  });

  it("plans the CUDA wheel from the driver's CUDA version and the region", () => {
    const { runtime } = makeRuntime();
    const plan = planAcceleration({ hardware: hardware(), runtime, region: "cn" });
    expect(plan.installable).toBe(true);
    expect(plan.vendor).toBe("nvidia");
    expect(plan.command![0]).toBe(path.join(runtime.root, "uv.exe"));
    expect(plan.command!.join(" ")).toContain("torch==2.9.1+cu126");
    expect(plan.command!.join(" ")).toContain("https://mirrors.aliyun.com/pytorch-wheels/cu126/");
    expect(plan.targetDirectory).toBe(path.join(runtime.root, "site-gpu"));
  });

  it("plans the official AMD ROCm wheels on Windows x64 only", () => {
    const { runtime } = makeRuntime();
    const plan = planAcceleration({
      hardware: hardware({
        accelerator: "amd-rocm",
        gpus: [{ vendor: "amd", name: "AMD Radeon RX 7900 XTX", memoryMb: null, driverVersion: "31.0.24027.1012", cudaVersion: null }],
      }),
      runtime,
      region: "global",
    });
    expect(plan.installable).toBe(true);
    expect(plan.vendor).toBe("amd");
    expect(plan.driverMinimum).toBe("26.2.2");
    expect(plan.command!.join(" ")).toContain("rocm_sdk_core-7.2.1-py3-none-win_amd64.whl");

    const linux = planAcceleration({
      hardware: hardware({ platform: "linux-x64", accelerator: "amd-rocm", gpus: [] }),
      runtime,
      region: "global",
    });
    expect(linux.installable).toBe(false);
    expect(linux.reason).toBe("unsupported-platform");
  });

  it("does not pretend to accelerate a CPU-only machine or an Intel GPU", () => {
    const { runtime } = makeRuntime();
    expect(planAcceleration({ hardware: hardware({ accelerator: "cpu", gpus: [] }), runtime, region: "global" }).reason)
      .toBe("no-gpu");
    expect(planAcceleration({
      hardware: hardware({
        accelerator: "cpu",
        gpus: [{ vendor: "intel", name: "Intel Arc A770", memoryMb: null, driverVersion: null, cudaVersion: null }],
      }),
      runtime,
      region: "global",
    }).reason).toBe("no-gpu");
  });

  it("needs the bundled runtime and its uv", () => {
    expect(planAcceleration({ hardware: hardware(), runtime: null, region: "global" }).reason).toBe("no-runtime");
    const { root, runtime } = makeRuntime();
    rmSync(path.join(root, "uv.exe"));
    expect(runtimeUvPath(runtime)).toBeNull();
    expect(planAcceleration({ hardware: hardware(), runtime, region: "global" }).reason).toBe("no-uv");
  });
});

describe("installAcceleration", () => {
  it("installs into a staging layer, verifies a GPU torch and promotes it", async () => {
    const { root, runtime } = makeRuntime();
    const dataRoot = tempRoot();
    const plan = planAcceleration({ hardware: hardware(), runtime, region: "global" });
    const calls: Array<{ command: string; args: string[]; env?: NodeJS.ProcessEnv }> = [];
    const state = await installAcceleration(plan, runtime, {
      dataRoot,
      now: () => new Date("2026-11-29T00:00:00.000Z"),
      run: async (command, args, options) => {
        calls.push({ command, args, env: options.env });
        if (args[0] === "pip") return { code: 0, output: "installed" };
        return { code: 0, output: "2.9.1+cu126\nTrue\n" };
      },
    });
    expect(state.verified).toBe(true);
    expect(state.vendor).toBe("nvidia-cuda");
    expect(state.cudaVersion).toBe("12.6");
    const target = path.join(runtime.root, "site-gpu");
    expect(existsSync(target)).toBe(true);
    expect(existsSync(`${target}.installing`)).toBe(false);
    // The install command pointed at the staging directory, never the live one.
    expect(calls[0]!.args[calls[0]!.args.indexOf("--target") + 1]).toBe(`${target}.installing`);
    // The verification imported torch from the staging layer, not the CPU layer.
    expect(calls[1]!.env?.PYTHONPATH?.split(path.delimiter)[0]).toBe(`${target}.installing`);
    expect(readAccelerationState(dataRoot)).toEqual(state);
    expect(JSON.parse(readFileSync(path.join(adapterStateDirectory(dataRoot), ACCELERATION_STATE_FILE), "utf8")).verified).toBe(true);
  });

  it("keeps the CPU runtime when the verification cannot see the GPU", async () => {
    const { runtime } = makeRuntime();
    const dataRoot = tempRoot();
    const plan = planAcceleration({ hardware: hardware(), runtime, region: "global" });
    await expect(installAcceleration(plan, runtime, {
      dataRoot,
      run: async (_command, args) => (args[0] === "pip"
        ? { code: 0, output: "installed" }
        : { code: 0, output: "2.9.1+cu126\nFalse\n" }),
    })).rejects.toThrow(/cannot see the card/);
    expect(existsSync(path.join(runtime.root, "site-gpu"))).toBe(false);
    expect(existsSync(`${path.join(runtime.root, "site-gpu")}.installing`)).toBe(false);
    expect(readAccelerationState(dataRoot)).toBeNull();
  });

  it("removes the layer and the state on rollback", async () => {
    const { runtime } = makeRuntime();
    const dataRoot = tempRoot();
    mkdirSync(path.join(runtime.root, "site-gpu"), { recursive: true });
    mkdirSync(adapterStateDirectory(dataRoot), { recursive: true });
    writeFileSync(path.join(adapterStateDirectory(dataRoot), ACCELERATION_STATE_FILE), JSON.stringify({
      version: 1, vendor: "nvidia-cuda", torchVersion: "2.9.1", cudaVersion: "12.6", rocmVersion: null, installedAt: "x", verified: true,
    }));
    removeAcceleration(runtime, dataRoot);
    expect(existsSync(path.join(runtime.root, "site-gpu"))).toBe(false);
    expect(readAccelerationState(dataRoot)).toBeNull();
  });
});
