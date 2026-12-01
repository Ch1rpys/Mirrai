import { EventEmitter } from "node:events";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChildProcess } from "node:child_process";
import {
  configureVoiceWorkerForTests,
  resetVoiceWorker,
  stopVoiceWorker,
  synthesizeLocalVoice,
  voiceWorkerStatus,
  warmLocalVoice,
  type VoiceWorkerDeps,
} from "./server-manager";
import type { VoiceRuntime } from "./runtime";

/**
 * The warm worker's process protocol.
 *
 * The Python side is replaced by a fake child that speaks the same JSON
 * lines; that is enough to pin the start/ready/request/failure states the
 * Node side has to handle, without loading a model in tests.
 */

let tempRoot = "";
let modelDir = "";
let runtime: VoiceRuntime;
const children: FakeChild[] = [];

class FakeChild extends EventEmitter {
  stdin = { write: vi.fn() };
  stdout = new PassThrough();
  stderr = new PassThrough();
  kill = vi.fn();
  constructor() {
    super();
    children.push(this);
  }
}

function reply(child: FakeChild, payload: Record<string, unknown>): void {
  child.stdout.write(JSON.stringify(payload) + "\n");
}

async function makeModelDir(): Promise<void> {
  modelDir = await mkdtemp(path.join(tempRoot, "model-"));
  await writeFile(path.join(modelDir, "config.json"), "{}");
  await writeFile(path.join(modelDir, "model.safetensors"), Buffer.alloc(16));
}

function deps(overrides: Partial<VoiceWorkerDeps> = {}): VoiceWorkerDeps {
  return {
    runtime,
    modelDir,
    spawnProcess: () => {
      const child = new FakeChild();
      queueMicrotask(() => reply(child, { id: 0, ok: true, ready: true }));
      return child as unknown as ChildProcess;
    },
    startTimeoutMs: 1_000,
    requestTimeoutMs: 1_000,
    idleMs: 60_000,
    ...overrides,
  };
}

/** Waits until the fake child has received a request line. */
async function nextRequest(child: FakeChild): Promise<Record<string, unknown>> {
  for (let i = 0; i < 50; i += 1) {
    const call = child.stdin.write.mock.calls.find((entry: unknown[]) =>
      String(entry[0]).startsWith("{"),
    ) as unknown[] | undefined;
    if (call) {
      const parsed = JSON.parse(String(call[0]));
      if (parsed.cmd !== "shutdown") return parsed;
    }
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error("the worker never received a request");
}

beforeEach(async () => {
  await resetVoiceWorker();
  tempRoot = await mkdtemp(path.join(tmpdir(), "mirrai-voice-worker-"));
  await makeModelDir();
  runtime = {
    root: tempRoot,
    python: path.join(tempRoot, "python"),
    bridge: path.join(tempRoot, "qwen_tts_bridge.py"),
    development: true,
    manifest: null,
  };
  await writeFile(runtime.python, "");
  await writeFile(runtime.bridge, "");
  children.length = 0;
});

afterEach(async () => {
  // Tests that never start a worker still have to clear test deps.
  configureVoiceWorkerForTests(null);
  await resetVoiceWorker();
  await rm(tempRoot, { recursive: true, force: true });
});

describe("the warm worker", () => {
  it("waits for ready, then routes one request and its reply", async () => {
    configureVoiceWorkerForTests(deps());
    const result = synthesizeLocalVoice({
      text: "今天天气不错。",
      refs: ["/tmp/ref.wav"],
      refText: "今天天气不错。",
    });
    const child = children[0]!;
    const request = await nextRequest(child);
    expect(request.cmd).toBe("synth");
    expect(request.text).toBe("今天天气不错。");
    reply(child, {
      id: request.id,
      ok: true,
      sample_rate: 24000,
      audio_wav_b64: Buffer.from("wav").toString("base64"),
    });
    const audio = await result;
    expect(audio.wav.toString()).toBe("wav");
    expect(audio.sampleRate).toBe(24000);
    await stopVoiceWorker();
  });

  it("reports running after ready and stopped after stop", async () => {
    configureVoiceWorkerForTests(deps());
    const warm = warmLocalVoice(["/tmp/ref.wav"], "文本");
    const child = children[0]!;
    const request = await nextRequest(child);
    reply(child, { id: request.id, ok: true });
    await warm;
    await vi.waitFor(() => expect(voiceWorkerStatus().state).toBe("running"));
    await stopVoiceWorker();
    expect(voiceWorkerStatus().state).not.toBe("running");
  });

  it("rejects a request when the worker process dies", async () => {
    configureVoiceWorkerForTests(deps());
    const result = synthesizeLocalVoice({ text: "hi", refs: ["/tmp/a.wav"], refText: "hi" });
    const child = children[0]!;
    const request = await nextRequest(child);
    queueMicrotask(() => child.emit("exit", 1));
    await expect(result).rejects.toThrow(/stopped/);
    // Consume the request id so an unhandled rejection is impossible.
    expect(request.id).toBeTypeOf("number");
  });

  it("refuses to start without a runtime", async () => {
    configureVoiceWorkerForTests(deps({ runtime: null }));
    await expect(warmLocalVoice(["/tmp/a.wav"], "x")).rejects.toThrow(/runtime is not installed/);
  });

  it("refuses to start when the weights are missing", async () => {
    await rm(path.join(modelDir, "model.safetensors"));
    configureVoiceWorkerForTests(deps());
    await expect(warmLocalVoice(["/tmp/a.wav"], "x")).rejects.toThrow(/not been downloaded/);
  });

  it("passes a start timeout to the failure state", async () => {
    configureVoiceWorkerForTests(
      deps({
        spawnProcess: () => new FakeChild() as unknown as ChildProcess,
        startTimeoutMs: 30,
      }),
    );
    await expect(warmLocalVoice(["/tmp/a.wav"], "x")).rejects.toThrow(/ready in time/);
    expect(voiceWorkerStatus().state).toBe("failed");
  });
});
