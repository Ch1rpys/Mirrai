/**
 * The bundled local voice runtime (B7.7).
 *
 * A release cannot assume the person has Python, PyTorch or the Qwen3-TTS
 * package: the installer carries a `voice-runtime` directory (built by
 * `scripts/voice/prepare-runtime.mjs`) with a standalone Python, the
 * inference packages, `qwen_tts_bridge.py` and a small manifest. This
 * module is the read side: where the runtime is, which Python to use, and
 * whether the model weights are in place.
 *
 * In development there is no packaged runtime. The developer can point
 * `MIRRAI_VOICE_PYTHON` at a virtualenv and the repo's bridge file is
 * used directly, so the feature can be exercised without building an
 * installer. A missing runtime is not an error: the panel says what is
 * missing and the cloud route stays available.
 */
import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { ENV } from "../../_core/env";

/** The environment variable an installer or a developer sets. */
export const VOICE_RUNTIME_ENV = "MIRRAI_VOICE_RUNTIME";
/** A development interpreter, used when no packaged runtime exists. */
export const VOICE_PYTHON_ENV = "MIRRAI_VOICE_PYTHON";
/** Overrides the model directory (tests, operators with a shared cache). */
export const VOICE_MODEL_DIR_ENV = "MIRRAI_VOICE_MODEL_DIR";

const MANIFEST_NAME = "runtime.json";
const BRIDGE_NAME = "qwen_tts_bridge.py";

export interface VoiceRuntimeManifest {
  version: number;
  platform: string;
  /** The interpreter inside the runtime, POSIX-style. */
  pythonRelPath: string;
  /** Top-level package versions the runtime was built with. */
  packages?: Record<string, string>;
  builtAt?: string;
}

export interface VoiceRuntime {
  root: string;
  python: string;
  bridge: string;
  /** True when this is a developer venv rather than a packaged runtime. */
  development: boolean;
  manifest: VoiceRuntimeManifest | null;
}

function isSafeRelative(value: unknown): value is string {
  if (typeof value !== "string" || !value.trim()) return false;
  if (path.isAbsolute(value)) return false;
  const normalized = path.normalize(value);
  return normalized !== ".." && !normalized.startsWith(`..${path.sep}`);
}

function existsFn(options: { exists?: (file: string) => boolean }): (file: string) => boolean {
  return options.exists ?? existsSync;
}

function readFn(options: { readFile?: (file: string) => string }): (file: string) => string {
  return options.readFile ?? ((file: string) => readFileSync(file, "utf8"));
}

/** Removes duplicate and non-directory candidates while keeping the order. */
function uniquePaths(paths: string[]): string[] {
  return [...new Set(paths.map((entry) => path.resolve(entry)))];
}

/** The places a packaged runtime may live, in priority order. */
export function voiceRuntimeSearchPaths(options: {
  env?: NodeJS.ProcessEnv;
  cwd?: string;
  execPath?: string;
  appRoot?: string;
  dataRoot?: string;
} = {}): string[] {
  const env = options.env ?? process.env;
  const paths: string[] = [];
  const explicit = env[VOICE_RUNTIME_ENV]?.trim();
  if (explicit) paths.push(explicit);
  const appRoot = options.appRoot;
  if (appRoot) paths.push(path.join(appRoot, "voice-runtime"));
  paths.push(path.join(options.cwd ?? process.cwd(), "voice-runtime"));
  if (options.execPath) paths.push(path.join(path.dirname(options.execPath), "..", "voice-runtime"));
  if (options.dataRoot) paths.push(path.join(options.dataRoot, "voice-runtime"));
  return [...new Set(paths.map((entry) => path.resolve(entry)))];
}

/**
 * Reads one runtime directory, or null when it is not a usable runtime.
 *
 * A manifest pointing outside its own directory, a missing interpreter or
 * a missing bridge all read as "not a runtime": a half-copied installer
 * directory must not make the panel claim the local route is ready.
 */
export function readVoiceRuntime(
  root: string,
  options: { exists?: (file: string) => boolean; readFile?: (file: string) => string } = {},
): VoiceRuntime | null {
  const exists = existsFn(options);
  const readFile = readFn(options);
  const absoluteRoot = path.resolve(root);
  const manifestFile = path.join(absoluteRoot, MANIFEST_NAME);
  if (!exists(manifestFile)) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(readFile(manifestFile));
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const row = parsed as Record<string, unknown>;
  if (row.version !== 1) return null;
  if (typeof row.platform !== "string" || !isSafeRelative(row.pythonRelPath)) return null;
  const python = path.join(absoluteRoot, row.pythonRelPath);
  if (!exists(python)) return null;
  const bridge = path.join(absoluteRoot, BRIDGE_NAME);
  if (!exists(bridge)) return null;
  return {
    root: absoluteRoot,
    python,
    bridge,
    development: false,
    manifest: {
      version: 1,
      platform: row.platform,
      pythonRelPath: row.pythonRelPath,
      ...(row.packages && typeof row.packages === "object"
        ? { packages: row.packages as Record<string, string> }
        : {}),
      ...(typeof row.builtAt === "string" ? { builtAt: row.builtAt } : {}),
    },
  };
}

/**
 * The first usable runtime, or a development fallback, or null.
 *
 * The development fallback is deliberately last: a packaged runtime wins,
 * so a release build can never accidentally run against a machine's venv.
 */
export function resolveVoiceRuntime(options: {
  env?: NodeJS.ProcessEnv;
  cwd?: string;
  execPath?: string;
  appRoot?: string;
  dataRoot?: string;
  exists?: (file: string) => boolean;
  readFile?: (file: string) => string;
} = {}): VoiceRuntime | null {
  const env = options.env ?? process.env;
  for (const candidate of voiceRuntimeSearchPaths(options)) {
    const runtime = readVoiceRuntime(candidate, options);
    if (runtime) return runtime;
  }

  const python = env[VOICE_PYTHON_ENV]?.trim();
  if (!python) return null;
  const exists = existsFn(options);
  if (!exists(python)) return null;
  // In development the bridge is the checked-in file next to this module.
  const bridge = path.resolve(__dirname, "qwen_tts_bridge.py");
  if (exists(bridge)) {
    return { root: path.dirname(bridge), python, bridge, development: true, manifest: null };
  }
  return null;
}

/** The model directory for the small Qwen3-TTS model. */
export function voiceModelDir(options: {
  env?: NodeJS.ProcessEnv;
  dataRoot?: string;
  runtimeRoot?: string | null;
} = {}): string {
  const env = options.env ?? process.env;
  const explicit = env[VOICE_MODEL_DIR_ENV]?.trim();
  if (explicit) return path.resolve(explicit);
  const dataRoot = options.dataRoot ?? ENV.dataRoot ?? "";
  if (dataRoot) return path.join(path.resolve(dataRoot), "voice-models", "qwen3-tts-0.6b", "base");
  if (options.runtimeRoot) return path.join(options.runtimeRoot, "models", "qwen3-tts-0.6b-base");
  return path.join(process.cwd(), "voice-models", "qwen3-tts-0.6b", "base");
}

export interface VoiceModelInfo {
  dir: string;
  downloaded: boolean;
  /** The size of the weights file when it exists. */
  bytes: number | null;
  /** Small pieces of the model that must exist beside the weights. */
  missing: string[];
}

/**
 * Whether the model weights are fully present.
 *
 * The check is file-based on purpose: a half-downloaded snapshot has a
 * directory but no usable weights, and the download is resumable, so
 * "directory exists" cannot mean "ready".
 */
export function readVoiceModel(dir: string, options: { exists?: (file: string) => boolean; stat?: (file: string) => { size: number } } = {}): VoiceModelInfo {
  const exists = options.exists ?? existsSync;
  const missing: string[] = [];
  const required = ["config.json", "model.safetensors"];
  for (const name of required) {
    if (!exists(path.join(dir, name))) missing.push(name);
  }
  const weights = path.join(dir, "model.safetensors");
  let bytes: number | null = null;
  try {
    if (exists(weights)) {
      bytes = options.stat ? options.stat(weights).size : statSync(weights).size;
    }
  } catch {
    bytes = null;
  }
  return { dir, downloaded: missing.length === 0, bytes, missing };
}
