import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  ADAPTER_MODELS,
  adapterModelById,
  adapterModelDirectory,
  adapterModelPath,
  isAdapterModelFile,
  modelFitsHardware,
  readDownloadedModel,
  recommendedAdapterModel,
  type DownloadedModel,
} from "./model-registry";

/**
 * The model catalogue (B9.1).
 *
 * The download has to be reproducible, so the repository and revision are
 * pinned; only a complete download may be handed to a training command; and
 * the small CPU model is the default unless the machine has a real
 * accelerator and enough memory for the 7B.
 */

const roots: string[] = [];
function tempRoot(): string {
  const root = mkdtempSync(path.join(os.tmpdir(), "mirrai-model-registry-"));
  roots.push(root);
  return root;
}
afterEach(() => {
  while (roots.length) rmSync(roots.pop()!, { recursive: true, force: true });
});

describe("the catalogue", () => {
  it("pins the two hardware tiers: revisions, licences and URLs", () => {
    expect(ADAPTER_MODELS).toHaveLength(2);
    const small = adapterModelById("qwen3-1.7b")!;
    const large = adapterModelById("qwen3-4b-instruct-2507")!;
    expect(small.repo).toBe("Qwen/Qwen3-1.7B");
    expect(small.revision).toBe("70d244cc86ccca08cf5af4e1e306ecf908b1ad5e");
    expect(large.repo).toBe("Qwen/Qwen3-4B-Instruct-2507");
    expect(large.revision).toBe("cdbee75f17c01a7cc42f958dc650907174af0554");
    for (const model of [small, large]) {
      expect(model.license).toBe("Apache-2.0");
      expect(model.huggingFaceUrl).toBe(`https://huggingface.co/${model.repo}`);
      expect(model.mirrorUrls.hfMirror).toBe(`https://hf-mirror.com/${model.repo}`);
      expect(model.mirrorUrls.modelScope).toContain("modelscope.cn");
      expect(model.label.zh.length).toBeGreaterThan(0);
      expect(model.label.en.length).toBeGreaterThan(0);
      expect(model.minVramMb).toBeGreaterThan(0);
      expect(model.training.batchSize).toBe(1);
      expect(model.training.gradientCheckpointing).toBe(true);
    }
    expect(small.approxDownloadMb).toBeLessThan(5_000);
    expect(large.approxDownloadMb).toBeGreaterThan(7_000);
    expect(small.minVramMb).toBe(6 * 1024);
    expect(large.minVramMb).toBe(8 * 1024);
    expect(adapterModelById("not-a-model")).toBeNull();
  });

  it("picks the 4B for 8 GB+ GPUs under QLoRA, the 1.7B for smaller cards and CPUs", () => {
    const gpu = (memoryMb: number) => ({
      accelerator: "nvidia-cuda" as const,
      totalMemoryMb: 64 * 1024,
      gpus: [{ vendor: "nvidia" as const, name: "NVIDIA GPU", memoryMb, driverVersion: "1", cudaVersion: "12.7" }],
    });
    expect(recommendedAdapterModel(gpu(4 * 1024)).id).toBe("qwen3-1.7b");
    expect(recommendedAdapterModel(gpu(8 * 1024)).id).toBe("qwen3-4b-instruct-2507");
    expect(recommendedAdapterModel(gpu(12 * 1024)).id).toBe("qwen3-4b-instruct-2507");
    expect(recommendedAdapterModel(gpu(16 * 1024)).id).toBe("qwen3-4b-instruct-2507");
    expect(recommendedAdapterModel(gpu(24 * 1024)).id).toBe("qwen3-4b-instruct-2507");
    expect(recommendedAdapterModel({
      accelerator: "cpu",
      totalMemoryMb: 64 * 1024,
      gpus: [],
    }).id).toBe("qwen3-1.7b");
    expect(recommendedAdapterModel({
      accelerator: "apple-mlx",
      totalMemoryMb: 16 * 1024,
      gpus: [{ vendor: "apple", name: "Apple Silicon (MLX)", memoryMb: null, driverVersion: null, cudaVersion: null }],
    }).id).toBe("qwen3-4b-instruct-2507");
    expect(recommendedAdapterModel({
      accelerator: "apple-mlx",
      totalMemoryMb: 24 * 1024,
      gpus: [{ vendor: "apple", name: "Apple Silicon (MLX)", memoryMb: null, driverVersion: null, cudaVersion: null }],
    }).id).toBe("qwen3-4b-instruct-2507");
    expect(recommendedAdapterModel({
      accelerator: "amd-rocm",
      totalMemoryMb: 64 * 1024,
      gpus: [{ vendor: "amd", name: "AMD Radeon", memoryMb: 8 * 1024, driverVersion: "1", cudaVersion: null }],
    }).id).toBe("qwen3-1.7b");
  });

  it("knows which tier the machine can actually train", () => {
    const nvidia = (memoryMb: number) => ({
      accelerator: "nvidia-cuda" as const,
      totalMemoryMb: 64 * 1024,
      gpus: [{ vendor: "nvidia" as const, name: "NVIDIA GPU", memoryMb, driverVersion: "1", cudaVersion: "12.7" }],
    });
    const small = adapterModelById("qwen3-1.7b")!;
    const large = adapterModelById("qwen3-4b-instruct-2507")!;
    expect(modelFitsHardware(small, nvidia(8 * 1024))).toBe(true);
    expect(modelFitsHardware(large, nvidia(8 * 1024))).toBe(true);
    expect(modelFitsHardware(large, nvidia(16 * 1024))).toBe(true);
    // CPU/Intel only gets the small tier; the 4B would take days.
    expect(modelFitsHardware(large, { accelerator: "cpu", totalMemoryMb: 64 * 1024, gpus: [] })).toBe(false);
    expect(modelFitsHardware(small, { accelerator: "cpu", totalMemoryMb: 16 * 1024, gpus: [] })).toBe(true);
  });

  it("keeps the model directory under the data root and validates the id", () => {
    expect(adapterModelDirectory("qwen3-1.7b", "/data"))
      .toBe(path.join("/data", "models", "qwen3-1.7b"));
    expect(() => adapterModelDirectory("../escape", "/data")).toThrow();
  });

  it("only hands a completely downloaded model to a trainer", () => {
    const root = tempRoot();
    expect(adapterModelPath("qwen3-1.7b", root)).toBeNull();
    const directory = adapterModelDirectory("qwen3-1.7b", root);
    mkdirSync(directory, { recursive: true });
    writeFileSync(path.join(directory, "config.json"), "{}");
    expect(adapterModelPath("qwen3-1.7b", root)).toBeNull();
    const manifest: DownloadedModel = {
      version: 1,
      id: "qwen3-1.7b",
      repo: "Qwen/Qwen3-1.7B",
      revision: "70d244cc86ccca08cf5af4e1e306ecf908b1ad5e",
      endpoint: "https://hf-mirror.com",
      files: [{ name: "config.json", bytes: 2, sha256: "a".repeat(64) }],
      downloadedAt: "2026-11-29T00:00:00.000Z",
    };
    writeFileSync(path.join(directory, "model.json"), JSON.stringify(manifest));
    expect(readDownloadedModel("qwen3-1.7b", root)).toEqual(manifest);
    expect(adapterModelPath("qwen3-1.7b", root)).toBe(directory);
    writeFileSync(path.join(directory, "model.json"), JSON.stringify({ version: 2 }));
    expect(readDownloadedModel("qwen3-1.7b", root)).toBeNull();
  });
});

describe("isAdapterModelFile", () => {
  it("keeps weights, tokenizer and config, and refuses paths", () => {
    expect(isAdapterModelFile("model.safetensors")).toBe(true);
    expect(isAdapterModelFile("tokenizer.json")).toBe(true);
    expect(isAdapterModelFile("merges.txt")).toBe(true);
    expect(isAdapterModelFile(".gitattributes")).toBe(false);
    expect(isAdapterModelFile("README.md")).toBe(false);
    expect(isAdapterModelFile("../evil.json")).toBe(false);
    expect(isAdapterModelFile("sub/dir/config.json")).toBe(false);
  });
});
