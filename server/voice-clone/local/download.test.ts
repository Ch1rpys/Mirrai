import { EventEmitter } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ChildProcess } from "node:child_process";
import {
  resetVoiceModelDownloadForTests,
  startVoiceModelDownload,
  voiceModelDownloadStatus,
} from "./download";

/**
 * The model download's state machine.
 *
 * The Python child is stubbed; the state ("downloading" → "ready" or
 * "failed") is what the settings panel reads, so it is what these tests
 * pin. Nothing here downloads anything.
 */

class FakeChild extends EventEmitter {
  stdin = { write: () => true };
  stdout = new PassThrough();
  stderr = new PassThrough();
  kill = () => true;
}

let tempRoot = "";

beforeEach(async () => {
  resetVoiceModelDownloadForTests();
  tempRoot = await mkdtemp(path.join(tmpdir(), "mirrai-voice-download-"));
});

afterEach(async () => {
  resetVoiceModelDownloadForTests();
  await rm(tempRoot, { recursive: true, force: true });
});

async function writeModel(dir: string): Promise<void> {
  await writeFile(path.join(dir, "config.json"), "{}");
  await writeFile(path.join(dir, "model.safetensors"), Buffer.alloc(16));
}

describe("startVoiceModelDownload", () => {
  it("fails loudly when no runtime is installed", async () => {
    const status = await startVoiceModelDownload({
      runtimePath: null,
      modelDir: tempRoot,
    });
    expect(status.state).toBe("failed");
    expect(status.error).toMatch(/runtime/);
  });

  it("reports downloading, then ready once the weights exist", async () => {
    const modelDir = path.join(tempRoot, "model");
    const child = new FakeChild();
    const started = await startVoiceModelDownload({
      runtimePath: "/fake/python",
      modelDir,
      spawnProcess: () => child as unknown as ChildProcess,
    });
    expect(started.state).toBe("downloading");

    await writeModel(modelDir);
    child.emit("exit", 0);
    // The exit listener updates the state synchronously.
    expect(voiceModelDownloadStatus().state).toBe("ready");
  });

  it("reports failed when the child exits with an error", async () => {
    const modelDir = path.join(tempRoot, "model-failed");
    const child = new FakeChild();
    await startVoiceModelDownload({
      runtimePath: "/fake/python",
      modelDir,
      spawnProcess: () => child as unknown as ChildProcess,
    });
    child.emit("exit", 2);
    expect(voiceModelDownloadStatus().state).toBe("failed");
  });

  it("returns the running state instead of starting a second download", async () => {
    const modelDir = path.join(tempRoot, "model-running");
    const child = new FakeChild();
    const started = await startVoiceModelDownload({
      runtimePath: "/fake/python",
      modelDir,
      spawnProcess: () => child as unknown as ChildProcess,
    });
    const again = await startVoiceModelDownload({
      runtimePath: "/fake/python",
      modelDir,
      spawnProcess: () => {
        throw new Error("should not spawn twice");
      },
    });
    expect(again.state).toBe("downloading");
    expect(again.startedAt).toBe(started.startedAt);
  });
});
