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
  it("pins revisions and licences", () => {
    expect(ADAPTER_MODELS.length).toBeGreaterThanOrEqual(2);
    for (const model of ADAPTER_MODELS) {
      expect(model.repo).toMatch(/^Qwen\//);
      expect(model.revision).toMatch(/^[0-9a-f]{40}$/);
      expect(model.license).toBe("Apache-2.0");
      expect(model.approxDownloadMb).toBeGreaterThan(1_000);
      expect(model.label.zh.length).toBeGreaterThan(0);
      expect(model.label.en.length).toBeGreaterThan(0);
    }
    expect(adapterModelById("qwen2.5-1.5b-instruct")?.repo).toBe("Qwen/Qwen2.5-1.5B-Instruct");
    expect(adapterModelById("qwen2.5-7b-instruct")?.approxDownloadMb).toBeGreaterThan(10_000);
    expect(adapterModelById("not-a-model")).toBeNull();
  });

  it("recommends the small model on CPU and the 7B on a GPU machine", () => {
    expect(recommendedAdapterModel({ accelerator: "cpu", totalMemoryMb: 128 * 1024 }).id)
      .toBe("qwen2.5-1.5b-instruct");
    expect(recommendedAdapterModel({ accelerator: "nvidia-cuda", totalMemoryMb: 64 * 1024 }).id)
      .toBe("qwen2.5-7b-instruct");
    // A GPU machine with little RAM still gets the small model.
    expect(recommendedAdapterModel({ accelerator: "nvidia-cuda", totalMemoryMb: 16 * 1024 }).id)
      .toBe("qwen2.5-1.5b-instruct");
  });

  it("keeps the model directory under the data root and validates the id", () => {
    expect(adapterModelDirectory("qwen2.5-1.5b-instruct", "/data"))
      .toBe(path.join("/data", "models", "qwen2.5-1.5b-instruct"));
    expect(() => adapterModelDirectory("../escape", "/data")).toThrow();
  });

  it("only hands a completely downloaded model to a trainer", () => {
    const root = tempRoot();
    expect(adapterModelPath("qwen2.5-1.5b-instruct", root)).toBeNull();
    const directory = adapterModelDirectory("qwen2.5-1.5b-instruct", root);
    mkdirSync(directory, { recursive: true });
    writeFileSync(path.join(directory, "config.json"), "{}");
    expect(adapterModelPath("qwen2.5-1.5b-instruct", root)).toBeNull();
    const manifest: DownloadedModel = {
      version: 1,
      id: "qwen2.5-1.5b-instruct",
      repo: "Qwen/Qwen2.5-1.5B-Instruct",
      revision: "989aa7980e4cf806f80c7fef2b1adb7bc71aa306",
      endpoint: "https://hf-mirror.com",
      files: [{ name: "config.json", bytes: 2, sha256: "a".repeat(64) }],
      downloadedAt: "2026-11-29T00:00:00.000Z",
    };
    writeFileSync(path.join(directory, "model.json"), JSON.stringify(manifest));
    expect(readDownloadedModel("qwen2.5-1.5b-instruct", root)).toEqual(manifest);
    expect(adapterModelPath("qwen2.5-1.5b-instruct", root)).toBe(directory);
    writeFileSync(path.join(directory, "model.json"), JSON.stringify({ version: 2 }));
    expect(readDownloadedModel("qwen2.5-1.5b-instruct", root)).toBeNull();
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
