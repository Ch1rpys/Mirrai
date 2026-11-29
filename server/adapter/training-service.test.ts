import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { trainAdapterForPersona, TrainingRefusedError } from "./training-service";
import { adapterModelDirectory, MODEL_MANIFEST_FILE } from "./model-registry";

/**
 * The settings-page training path (B9.1).
 *
 * These are the refusals: the user has not downloaded the model, has not
 * approved this model/engine, or picked the removed llama.cpp route. The full
 * run needs a real model and torch, which this machine does not have; the
 * orchestration beyond these checks is exercised by the plan/runner tests and
 * recorded as unverified for a real training run.
 */

const roots: string[] = [];
function tempRoot(): string {
  const root = mkdtempSync(path.join(os.tmpdir(), "mirrai-training-service-"));
  roots.push(root);
  return root;
}
afterEach(() => {
  while (roots.length) rmSync(roots.pop()!, { recursive: true, force: true });
});

function downloadFakeModel(root: string): void {
  const directory = adapterModelDirectory("qwen2.5-1.5b-instruct", root);
  mkdirSync(directory, { recursive: true });
  writeFileSync(path.join(directory, "config.json"), "{}");
  writeFileSync(path.join(directory, MODEL_MANIFEST_FILE), JSON.stringify({
    version: 1,
    id: "qwen2.5-1.5b-instruct",
    repo: "Qwen/Qwen2.5-1.5B-Instruct",
    revision: "989aa7980e4cf806f80c7fef2b1adb7bc71aa306",
    endpoint: "https://hf-mirror.com",
    files: [{ name: "config.json", bytes: 2, sha256: "a".repeat(64) }],
    downloadedAt: "2026-11-29T00:00:00.000Z",
  }));
}

describe("trainAdapterForPersona refusals", () => {
  it("refuses an unknown model", async () => {
    await expect(trainAdapterForPersona({
      personaId: 7,
      userId: 1,
      modelId: "not-a-model",
      dataRoot: tempRoot(),
    })).rejects.toMatchObject({ code: "model-unknown" });
  });

  it("refuses before the model is downloaded", async () => {
    await expect(trainAdapterForPersona({
      personaId: 7,
      userId: 1,
      modelId: "qwen2.5-1.5b-instruct",
      dataRoot: tempRoot(),
    })).rejects.toBeInstanceOf(TrainingRefusedError);
    await expect(trainAdapterForPersona({
      personaId: 7,
      userId: 1,
      modelId: "qwen2.5-1.5b-instruct",
      dataRoot: tempRoot(),
    })).rejects.toMatchObject({ code: "model-missing" });
  });

  it("refuses a model the user has not approved", async () => {
    const root = tempRoot();
    downloadFakeModel(root);
    await expect(trainAdapterForPersona({
      personaId: 7,
      userId: 1,
      modelId: "qwen2.5-1.5b-instruct",
      dataRoot: root,
    })).rejects.toMatchObject({ code: "not-approved" });
  });

  it("refuses the removed llama.cpp route even with an approval", async () => {
    const root = tempRoot();
    downloadFakeModel(root);
    // An approval for another engine must not unlock the removed route.
    const { writeAdapterApproval } = await import("./state");
    writeAdapterApproval(
      { action: "training", engine: "peft", modelId: "qwen2.5-1.5b-instruct" },
      { dataRoot: root },
    );
    await expect(trainAdapterForPersona({
      personaId: 7,
      userId: 1,
      modelId: "qwen2.5-1.5b-instruct",
      engine: "llama.cpp",
      dataRoot: root,
    })).rejects.toMatchObject({ code: "plan-not-ready" });
  });
});
