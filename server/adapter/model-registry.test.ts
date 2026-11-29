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
  it("pins one revision, one licence and the canonical and mirror URLs", () => {
    // One model on purpose: the download, the plan and the support text all
    // talk about the same bytes.
    expect(ADAPTER_MODELS).toHaveLength(1);
    const model = ADAPTER_MODELS[0]!;
    expect(model.repo).toBe("Qwen/Qwen3-4B-Instruct-2507");
    expect(model.revision).toBe("cdbee75f17c01a7cc42f958dc650907174af0554");
    expect(model.license).toBe("Apache-2.0");
    expect(model.paramsB).toBe(4);
    expect(model.contextTokens).toBeGreaterThan(100_000);
    expect(model.approxDownloadMb).toBeGreaterThan(7_000);
    expect(model.huggingFaceUrl).toBe("https://huggingface.co/Qwen/Qwen3-4B-Instruct-2507");
    expect(model.mirrorUrls.hfMirror).toBe("https://hf-mirror.com/Qwen/Qwen3-4B-Instruct-2507");
    expect(model.mirrorUrls.modelScope).toContain("modelscope.cn");
    expect(model.label.zh.length).toBeGreaterThan(0);
    expect(model.label.en.length).toBeGreaterThan(0);
    expect(adapterModelById(model.id)?.repo).toBe(model.repo);
    expect(adapterModelById("not-a-model")).toBeNull();
  });

  it("recommends the same pinned model whatever the machine", () => {
    expect(recommendedAdapterModel({ accelerator: "cpu", totalMemoryMb: 128 * 1024 }).id)
      .toBe("qwen3-4b-instruct-2507");
    expect(recommendedAdapterModel({ accelerator: "nvidia-cuda", totalMemoryMb: 64 * 1024 }).id)
      .toBe("qwen3-4b-instruct-2507");
  });

  it("keeps the model directory under the data root and validates the id", () => {
    expect(adapterModelDirectory("qwen3-4b-instruct-2507", "/data"))
      .toBe(path.join("/data", "models", "qwen3-4b-instruct-2507"));
    expect(() => adapterModelDirectory("../escape", "/data")).toThrow();
  });

  it("only hands a completely downloaded model to a trainer", () => {
    const root = tempRoot();
    expect(adapterModelPath("qwen3-4b-instruct-2507", root)).toBeNull();
    const directory = adapterModelDirectory("qwen3-4b-instruct-2507", root);
    mkdirSync(directory, { recursive: true });
    writeFileSync(path.join(directory, "config.json"), "{}");
    expect(adapterModelPath("qwen3-4b-instruct-2507", root)).toBeNull();
    const manifest: DownloadedModel = {
      version: 1,
      id: "qwen3-4b-instruct-2507",
      repo: "Qwen/Qwen3-4B-Instruct-2507",
      revision: "cdbee75f17c01a7cc42f958dc650907174af0554",
      endpoint: "https://hf-mirror.com",
      files: [{ name: "config.json", bytes: 2, sha256: "a".repeat(64) }],
      downloadedAt: "2026-11-29T00:00:00.000Z",
    };
    writeFileSync(path.join(directory, "model.json"), JSON.stringify(manifest));
    expect(readDownloadedModel("qwen3-4b-instruct-2507", root)).toEqual(manifest);
    expect(adapterModelPath("qwen3-4b-instruct-2507", root)).toBe(directory);
    writeFileSync(path.join(directory, "model.json"), JSON.stringify({ version: 2 }));
    expect(readDownloadedModel("qwen3-4b-instruct-2507", root)).toBeNull();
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
