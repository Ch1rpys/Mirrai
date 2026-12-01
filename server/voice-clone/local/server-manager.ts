/**
 * The warm Python worker behind local voice cloning (B7.7).
 *
 * Loading Qwen3-TTS costs seconds; synthesising a sentence after that is
 * cheap. So one Python process per running worker is started on demand,
 * kept warm, and stopped when it has been idle for a while. Only one
 * request is in flight at a time: the bridge is single-threaded and a
 * voice note is short.
 *
 * The process speaks JSON lines (see `qwen_tts_bridge.py`): requests on
 * stdin, replies on stdout. The first reply is the ready notice after the
 * model loaded.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { resolveVoiceRuntime, readVoiceModel, voiceModelDir, type VoiceRuntime } from "./runtime";

/** How long a worker may sit unused before it is stopped. */
export const VOICE_WORKER_IDLE_MS = 10 * 60 * 1000;
/** How long the model may take to load before the start is a failure. */
export const VOICE_WORKER_START_TIMEOUT_MS = 180 * 1000;
/** How long one synthesis may take. */
export const VOICE_WORKER_REQUEST_TIMEOUT_MS = 120 * 1000;

export interface VoiceWorkerStatus {
  state: "stopped" | "starting" | "running" | "failed";
  modelDir: string | null;
  error: string | null;
  startedAt: string | null;
  lastUsedAt: string | null;
}

export interface VoiceWorkerDeps {
  spawnProcess?: (command: string, args: string[], options: { env: NodeJS.ProcessEnv }) => ChildProcess;
  runtime?: VoiceRuntime | null;
  modelDir?: string;
  startTimeoutMs?: number;
  requestTimeoutMs?: number;
  idleMs?: number;
  now?: () => Date;
}

interface Pending {
  id: number;
  resolve: (reply: Record<string, unknown>) => void;
  reject: (error: Error) => void;
}

interface WorkerState {
  child: ChildProcess;
  modelDir: string;
  buffer: string;
  pending: Pending | null;
  nextId: number;
  stderr: string[];
  startedAt: Date;
  lastUsedAt: Date;
  idleTimer: NodeJS.Timeout | null;
  ready: boolean;
}

let worker: WorkerState | null = null;
let starting: Promise<WorkerState> | null = null;
let lastError: string | null = null;
let depsForTests: VoiceWorkerDeps | null = null;

/** Lets tests inject a stub process and clock; pass null to reset. */
export function configureVoiceWorkerForTests(deps: VoiceWorkerDeps | null): void {
  depsForTests = deps;
}

/** Stops the worker (if any) and forgets the failure; used by tests. */
export async function resetVoiceWorker(): Promise<void> {
  await stopVoiceWorker();
  starting = null;
  lastError = null;
}

function defaultSpawn(command: string, args: string[], options: { env: NodeJS.ProcessEnv }): ChildProcess {
  return spawn(command, args, { ...options, stdio: ["pipe", "pipe", "pipe"] });
}

function nowOf(deps: VoiceWorkerDeps | null): Date {
  return (deps?.now ?? (() => new Date()))();
}

function workerEnv(): NodeJS.ProcessEnv {
  return {
    ...process.env,
    // The bridge loads local weights only; a missing file must be a clear
    // local error rather than a silent download.
    HF_HUB_OFFLINE: "1",
    TOKENIZERS_PARALLELISM: "false",
    PYTHONUNBUFFERED: "1",
  };
}

/** Kills the process quietly; used on failure, idle timeout and tests. */
export async function stopVoiceWorker(): Promise<void> {
  const current = worker;
  worker = null;
  if (!current) return;
  if (current.idleTimer) clearTimeout(current.idleTimer);
  if (current.pending) {
    current.pending.reject(new Error("The local voice worker was stopped."));
    current.pending = null;
  }
  try {
    current.child.stdin?.write(JSON.stringify({ id: 0, cmd: "shutdown" }) + "\n");
  } catch {
    // The pipe may already be closed; killing below is the real stop.
  }
  try {
    current.child.kill("SIGTERM");
  } catch {
    // Already gone.
  }
}

function scheduleIdleStop(state: WorkerState, idleMs: number): void {
  if (state.idleTimer) clearTimeout(state.idleTimer);
  state.idleTimer = setTimeout(() => {
    if (worker === state) void stopVoiceWorker();
  }, idleMs);
  state.idleTimer.unref?.();
}

/** Routes one complete stdout line to the ready waiter or the pending call. */
function takeLine(state: WorkerState, line: string): void {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    state.stderr.push(line.slice(0, 400));
    return;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return;
  const reply = parsed as Record<string, unknown>;

  if (!state.ready) {
    if (reply.ready !== true) {
      state.stderr.push("worker replied before ready");
      return;
    }
    state.ready = true;
    state.startedAt = nowOf(depsForTests);
    state.lastUsedAt = state.startedAt;
    scheduleIdleStop(state, depsForTests?.idleMs ?? VOICE_WORKER_IDLE_MS);
    onReadyResolve?.(state);
    onReadyResolve = null;
    onReadyReject = null;
    if (worker === null) worker = state;
    return;
  }

  state.lastUsedAt = nowOf(depsForTests);
  const pending = state.pending;
  if (!pending) return;
  state.pending = null;
  pending.resolve(reply);
}

let onReadyResolve: ((state: WorkerState) => void) | null = null;
let onReadyReject: ((error: Error) => void) | null = null;

function startWorker(deps: VoiceWorkerDeps | null): Promise<WorkerState> {
  const runtime = deps?.runtime ?? resolveVoiceRuntime();
  const modelDir = deps?.modelDir ?? voiceModelDir({ runtimeRoot: runtime?.root ?? null });
  if (!runtime) return Promise.reject(new Error("The local voice runtime is not installed."));
  if (!readVoiceModel(modelDir).downloaded) {
    return Promise.reject(new Error("The local voice model has not been downloaded yet."));
  }
  if (!existsSync(runtime.bridge)) {
    return Promise.reject(new Error("The local voice bridge is missing from the runtime."));
  }

  const spawnProcess = deps?.spawnProcess ?? defaultSpawn;
  const child = spawnProcess(runtime.python, [runtime.bridge, modelDir], {
    env: workerEnv(),
  });
  const startedAt = nowOf(deps);
  const state: WorkerState = {
    child,
    modelDir,
    buffer: "",
    pending: null,
    nextId: 1,
    stderr: [],
    startedAt,
    lastUsedAt: startedAt,
    idleTimer: null,
    ready: false,
  };

  return new Promise<WorkerState>((resolve, reject) => {
    const timeoutMs = deps?.startTimeoutMs ?? VOICE_WORKER_START_TIMEOUT_MS;
    const timer = setTimeout(() => {
      lastError = "The local voice worker did not become ready in time.";
      onReadyResolve = null;
      onReadyReject = null;
      void stopVoiceWorker();
      reject(new Error(lastError));
    }, timeoutMs);

    onReadyResolve = (readyState) => {
      clearTimeout(timer);
      resolve(readyState);
    };
    onReadyReject = (error) => {
      clearTimeout(timer);
      reject(error);
    };

    child.stdout?.on("data", (chunk: Buffer) => {
      state.buffer += chunk.toString("utf8");
      let newline = state.buffer.indexOf("\n");
      while (newline >= 0) {
        const line = state.buffer.slice(0, newline).trim();
        state.buffer = state.buffer.slice(newline + 1);
        if (line) takeLine(state, line);
        newline = state.buffer.indexOf("\n");
      }
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      state.stderr.push(chunk.toString("utf8").slice(0, 2000));
      if (state.stderr.length > 20) state.stderr.shift();
    });
    child.on("error", (error) => {
      lastError = `The local voice worker could not start: ${error.message}`;
      if (!state.ready) onReadyReject?.(new Error(lastError));
      if (state.pending) {
        state.pending.reject(new Error(lastError));
        state.pending = null;
      }
    });
    child.on("exit", (code) => {
      const detail = state.stderr.join("").trim().slice(-800);
      lastError = `The local voice worker stopped (code ${code ?? "?"})${detail ? `: ${detail}` : ""}`;
      if (!state.ready) {
        onReadyReject?.(new Error(lastError));
      } else if (state.pending) {
        state.pending.reject(new Error(lastError));
        state.pending = null;
      }
      if (worker === state) worker = null;
    });
  }).finally(() => {
    onReadyResolve = null;
    onReadyReject = null;
  });
}

async function ensureWorker(deps: VoiceWorkerDeps | null): Promise<WorkerState> {
  if (worker) return worker;
  if (starting) return starting;
  starting = startWorker(deps)
    .then((state) => {
      starting = null;
      return state;
    })
    .catch((error: Error) => {
      starting = null;
      lastError = error.message;
      throw error;
    });
  return starting;
}

/** Sends one request to the worker and waits for its reply. */
async function request(
  payload: Record<string, unknown>,
  deps: VoiceWorkerDeps | null,
): Promise<Record<string, unknown>> {
  const state = await ensureWorker(deps);
  if (state.pending) throw new Error("The local voice worker is busy with another request.");
  const timeoutMs = deps?.requestTimeoutMs ?? VOICE_WORKER_REQUEST_TIMEOUT_MS;
  const id = state.nextId++;
  return new Promise<Record<string, unknown>>((resolve, reject) => {
    const timer = setTimeout(() => {
      if (state.pending?.id === id) state.pending = null;
      reject(new Error("The local voice worker did not answer in time."));
    }, timeoutMs);
    state.pending = {
      id,
      resolve: (reply) => {
        clearTimeout(timer);
        resolve(reply);
      },
      reject: (error) => {
        clearTimeout(timer);
        reject(error);
      },
    };
    try {
      state.child.stdin?.write(JSON.stringify({ id, ...payload }) + "\n");
    } catch (error) {
      clearTimeout(timer);
      state.pending = null;
      reject(error instanceof Error ? error : new Error(String(error)));
    }
  });
}

/** Makes sure the reference prompt is built (and the model warm). */
export async function warmLocalVoice(
  refs: string[],
  refText: string,
  deps: VoiceWorkerDeps | null = depsForTests,
): Promise<void> {
  const reply = await request({ cmd: "prepare", refs, ref_text: refText }, deps);
  if (reply.ok !== true) throw new Error(String(reply.error ?? "The local voice could not be prepared."));
}

/** Synthesises one sentence with the warm worker. */
export async function synthesizeLocalVoice(
  input: { text: string; refs: string[]; refText: string; speed?: number },
  deps: VoiceWorkerDeps | null = depsForTests,
): Promise<{ wav: Buffer; sampleRate: number }> {
  const reply = await request(
    {
      cmd: "synth",
      text: input.text,
      refs: input.refs,
      ref_text: input.refText,
      speed: input.speed ?? 1,
    },
    deps,
  );
  if (reply.ok !== true) throw new Error(String(reply.error ?? "The local voice could not be synthesised."));
  const encoded = typeof reply.audio_wav_b64 === "string" ? reply.audio_wav_b64 : "";
  if (!encoded) throw new Error("The local voice returned no audio.");
  const sampleRate = typeof reply.sample_rate === "number" ? reply.sample_rate : 24000;
  return { wav: Buffer.from(encoded, "base64"), sampleRate };
}

/** What the settings panel shows: whether a worker is running, and why not. */
export function voiceWorkerStatus(): VoiceWorkerStatus {
  if (worker) {
    return {
      state: "running",
      modelDir: worker.modelDir,
      error: null,
      startedAt: worker.startedAt.toISOString(),
      lastUsedAt: worker.lastUsedAt !== null ? worker.lastUsedAt.toISOString() : null,
    };
  }
  if (starting) {
    return { state: "starting", modelDir: null, error: null, startedAt: null, lastUsedAt: null };
  }
  return {
    state: lastError ? "failed" : "stopped",
    modelDir: null,
    error: lastError,
    startedAt: null,
    lastUsedAt: null,
  };
}

/** The bridge path in the current runtime (diagnostics only). */
export function voiceBridgePath(): string | null {
  return resolveVoiceRuntime()?.bridge ?? null;
}

/** The model directory the worker would use. */
export function voiceWorkerModelDir(): string {
  return voiceModelDir({ runtimeRoot: resolveVoiceRuntime()?.root ?? null });
}

/** The runtime root for diagnostics. */
export function voiceRuntimeRoot(): string | null {
  return resolveVoiceRuntime()?.root ?? null;
}
