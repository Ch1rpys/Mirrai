/**
 * Downloading the local voice model (B7.7).
 *
 * The weights are not in the installer: they are several gigabytes and
 * most accounts never turn the local route on. The first use asks, then
 * this module runs the download in the background (the bundled runtime's
 * Python, `huggingface_hub`, a fixed repository) and the panel polls its
 * state. A download that fails leaves what it wrote; the next attempt
 * resumes from the same snapshot cache.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { resolveVoiceRuntime, voiceModelDir } from "./runtime";
import { readVoiceModel } from "./runtime";

/** The pinned model the local engine runs. */
export const VOICE_MODEL_REPO = "Qwen/Qwen3-TTS-12Hz-0.6B-Base";
/**
 * The MLX conversion used on Apple Silicon.
 *
 * The bridge prefers MLX on a Mac (roughly twice as fast as the PyTorch
 * MPS path); the weights are a converted copy of the same model, so the
 * download has to fetch the conversion, not the original.
 */
export const VOICE_MODEL_REPO_MLX = "mlx-community/Qwen3-TTS-12Hz-0.6B-Base-bf16";

/** The repository to download for a platform, or the original by default. */
export function voiceModelRepo(platform: string = process.platform): string {
  return platform === "darwin" ? VOICE_MODEL_REPO_MLX : VOICE_MODEL_REPO;
}

export interface VoiceModelDownloadStatus {
  state: "idle" | "downloading" | "ready" | "failed";
  modelDir: string;
  error: string | null;
  startedAt: string | null;
  finishedAt: string | null;
}

export interface VoiceModelDownloadDeps {
  runtimePath?: string | null;
  modelDir?: string;
  spawnProcess?: (command: string, args: string[], options: { env: NodeJS.ProcessEnv }) => ChildProcess;
  now?: () => Date;
}

let job: {
  state: VoiceModelDownloadStatus;
  child: ChildProcess | null;
} = { state: { state: "idle", modelDir: "", error: null, startedAt: null, finishedAt: null }, child: null };

function nowOf(deps: VoiceModelDownloadDeps | null): string {
  return (deps?.now ?? (() => new Date()))().toISOString();
}

/** What the download status is right now. */
export function voiceModelDownloadStatus(): VoiceModelDownloadStatus {
  return { ...job.state };
}

/** Resets the module between tests. */
export function resetVoiceModelDownloadForTests(): void {
  if (job.child) {
    try {
      job.child.kill("SIGTERM");
    } catch {
      // Already gone.
    }
  }
  job = { state: { state: "idle", modelDir: "", error: null, startedAt: null, finishedAt: null }, child: null };
}

function downloadPython(modelDir: string, platform: string = process.platform): string {
  return [
    "import json, sys",
    "from huggingface_hub import snapshot_download",
    `snapshot_download(${JSON.stringify(voiceModelRepo(platform))}, local_dir=${JSON.stringify(modelDir)}, local_dir_use_symlinks=False)`,
    'print("mirrai-voice-model-download-done", flush=True)',
  ].join("\n");
}

/**
 * Starts the download once. A second press while one is running returns the
 * running status rather than starting a parallel copy of the same files.
 */
export async function startVoiceModelDownload(
  deps: VoiceModelDownloadDeps = {},
): Promise<VoiceModelDownloadStatus> {
  const runtime = deps.runtimePath
    ? { python: deps.runtimePath }
    : resolveVoiceRuntime();
  const modelDir = deps.modelDir ?? voiceModelDir({ runtimeRoot: null });
  if (job.state.state === "downloading") return { ...job.state };
  if (!runtime) {
    job.state = {
      state: "failed",
      modelDir,
      error: "The local voice runtime is not installed.",
      startedAt: null,
      finishedAt: nowOf(deps),
    };
    return { ...job.state };
  }
  if (readVoiceModel(modelDir).downloaded) {
    job.state = {
      state: "ready",
      modelDir,
      error: null,
      startedAt: null,
      finishedAt: nowOf(deps),
    };
    return { ...job.state };
  }

  await mkdir(modelDir, { recursive: true, mode: 0o700 });
  const child = (deps.spawnProcess ?? ((command, args, options) => spawn(command, args, { ...options, stdio: ["ignore", "pipe", "pipe"] })))(
    runtime.python,
    ["-c", downloadPython(modelDir)],
    {
      env: {
        ...process.env,
        PYTHONUNBUFFERED: "1",
        // The operator may point the download at the mainland mirror.
        ...(process.env.HF_ENDPOINT ? { HF_ENDPOINT: process.env.HF_ENDPOINT } : {}),
      },
    },
  );
  job = {
    child,
    state: {
      state: "downloading",
      modelDir,
      error: null,
      startedAt: nowOf(deps),
      finishedAt: null,
    },
  };

  const finish = (error: string | null) => {
    const downloaded = error === null && readVoiceModel(modelDir).downloaded;
    job.child = null;
    job.state = {
      state: downloaded ? "ready" : "failed",
      modelDir,
      error: downloaded ? null : error ?? "The model download finished but the weights are not there.",
      startedAt: job.state.startedAt,
      finishedAt: nowOf(deps),
    };
  };

  child.on("error", (error) => finish(error.message));
  child.on("exit", (code) => {
    if (code === 0) finish(null);
    else finish(`The model download process stopped with code ${code ?? "?"}.`);
  });
  // The stream is only for diagnostics; the panel reads the state.
  child.stdout?.on("data", () => undefined);
  child.stderr?.on("data", () => undefined);
  return { ...job.state };
}

/** Whether the model directory already has the weights. */
export function voiceModelReady(modelDir: string): boolean {
  return readVoiceModel(modelDir).downloaded;
}

/** The model directory the download writes to (diagnostics). */
export function voiceDownloadModelDir(): string {
  return voiceModelDir();
}

/** A download process exists only while it is downloading. */
export function voiceDownloadRunning(): boolean {
  return job.child !== null || job.state.state === "downloading";
}

/** Exposed for the build script's structure test. */
export const VOICE_MODEL_DOWNLOAD_DIR_NAME = path.basename(VOICE_MODEL_REPO);
