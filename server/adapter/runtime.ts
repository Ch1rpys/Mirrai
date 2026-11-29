/**
 * The bundled adapter runtime (B9.1).
 *
 * A release has to work for someone who is not on macOS and has no Python
 * or PyTorch installed: the Windows/macOS packages carry an `adapter-runtime`
 * directory (built by `scripts/adapter/prepare-runtime.mjs`) with a
 * standalone Python, the CPU training packages, the bundled training and
 * serving scripts, and a small manifest. This module is the read side:
 * where the runtime is, which Python to use, and which `PYTHONPATH` makes
 * the base and GPU package layers importable.
 *
 * Nothing here installs anything, and a missing/corrupt runtime is not an
 * error: the caller falls back to whatever Python the machine has (the
 * development venv or the system one), exactly like before the runtime
 * existed.
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { adapterRuntimeSearchPaths } from "./platform";

/** The environment variable the launcher and the build set. */
export const ADAPTER_RUNTIME_ENV = "MIRRAI_ADAPTER_RUNTIME";
/** The manifest file inside the runtime directory. */
export const ADAPTER_RUNTIME_MANIFEST = "runtime.json";

export interface AdapterRuntimeManifest {
  version: number;
  platform: string;
  /** The Python executable inside the runtime, POSIX-style (e.g. python/bin/python3). */
  pythonRelPath: string;
  /** The directory holding the base packages (`uv pip install --target`). */
  siteDir: string;
  /** The directory GPU packages are installed into later (may not exist yet). */
  accelSiteDir?: string;
  /** Top-level package versions the runtime was built with. */
  packages?: Record<string, string>;
  /** The mirror used at build time, for the record. */
  mirror?: string;
  uvVersion?: string;
  builtAt?: string;
}

export interface AdapterRuntime {
  root: string;
  manifest: AdapterRuntimeManifest;
  /** Absolute path to the runtime's Python. */
  python: string;
  /** Absolute paths of the package layers, base first. */
  siteDirs: string[];
  /** The directory the bundled Python scripts live in (if present). */
  scriptsDir: string | null;
}

function isSafeRelative(value: unknown): value is string {
  if (typeof value !== "string" || !value.trim()) return false;
  if (path.isAbsolute(value)) return false;
  const normalized = path.normalize(value);
  return normalized !== ".." && !normalized.startsWith(`..${path.sep}`);
}

/**
 * Reads a runtime manifest and checks that its Python exists.
 *
 * A manifest that points outside its own directory, or names a missing
 * interpreter, reads as "no runtime" — the same as a corrupt adapter
 * manifest reading as "no adapter".
 */
export function readAdapterRuntime(
  root: string,
  options: { exists?: (file: string) => boolean; readFile?: (file: string) => string } = {},
): AdapterRuntime | null {
  const exists = options.exists ?? existsSync;
  const readFile = options.readFile ?? ((file: string) => readFileSync(file, "utf8"));
  const absoluteRoot = path.resolve(root);
  const manifestFile = path.join(absoluteRoot, ADAPTER_RUNTIME_MANIFEST);
  if (!exists(manifestFile)) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFile(manifestFile));
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  const row = parsed as Record<string, unknown>;
  if (row.version !== 1) return null;
  if (typeof row.platform !== "string") return null;
  if (!isSafeRelative(row.pythonRelPath)) return null;
  if (!isSafeRelative(row.siteDir)) return null;
  const python = path.join(absoluteRoot, row.pythonRelPath);
  if (!exists(python)) return null;
  const siteDirs = [path.join(absoluteRoot, row.siteDir)];
  if (isSafeRelative(row.accelSiteDir)) {
    const accel = path.join(absoluteRoot, row.accelSiteDir);
    if (exists(accel)) siteDirs.unshift(accel);
  }
  const scriptsCandidate = path.join(absoluteRoot, "scripts");
  return {
    root: absoluteRoot,
    manifest: {
      version: 1,
      platform: row.platform,
      pythonRelPath: row.pythonRelPath,
      siteDir: row.siteDir,
      ...(isSafeRelative(row.accelSiteDir) ? { accelSiteDir: row.accelSiteDir } : {}),
      ...(row.packages && typeof row.packages === "object"
        ? { packages: row.packages as Record<string, string> }
        : {}),
      ...(typeof row.mirror === "string" ? { mirror: row.mirror } : {}),
      ...(typeof row.uvVersion === "string" ? { uvVersion: row.uvVersion } : {}),
      ...(typeof row.builtAt === "string" ? { builtAt: row.builtAt } : {}),
    },
    python,
    siteDirs,
    scriptsDir: exists(scriptsCandidate) ? scriptsCandidate : null,
  };
}

/** The first usable runtime among the search paths. */
export function resolveAdapterRuntime(options: {
  env?: NodeJS.ProcessEnv;
  cwd?: string;
  execPath?: string;
  appRoot?: string;
  dataRoot?: string;
  exists?: (file: string) => boolean;
  readFile?: (file: string) => string;
} = {}): AdapterRuntime | null {
  for (const candidate of adapterRuntimeSearchPaths(options)) {
    const runtime = readAdapterRuntime(candidate, options);
    if (runtime) return runtime;
  }
  return null;
}

/**
 * The environment for a Python process using the runtime.
 *
 * GPU packages in `accelSiteDir` win over the base layer, so a CUDA/ROCm
 * torch can shadow the bundled CPU torch; the base layer stays intact for
 * when the GPU install is rolled back.
 */
export function adapterRuntimeEnvironment(runtime: AdapterRuntime): NodeJS.ProcessEnv {
  return {
    [ADAPTER_RUNTIME_ENV]: runtime.root,
    PYTHONPATH: runtime.siteDirs.join(path.delimiter),
    PYTHONDONTWRITEBYTECODE: "1",
    PYTHONIOENCODING: "utf-8",
    // The training and inference scripts never need telemetry or a network
    // call; the model downloader is Node code with its own mirror handling.
    HF_HUB_DISABLE_TELEMETRY: "1",
  };
}

/** Where the bundled `train_peft.py` / `serve_peft.py` live, if any. */
export function adapterScriptsDirectory(options: Parameters<typeof resolveAdapterRuntime>[0] = {}): string {
  const runtime = resolveAdapterRuntime(options);
  if (runtime?.scriptsDir) return runtime.scriptsDir;
  // Development checkout: the scripts sit next to the other adapter CLI code.
  return path.resolve(options.cwd ?? process.cwd(), "scripts", "adapter");
}
