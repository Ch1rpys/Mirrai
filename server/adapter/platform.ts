/**
 * The platform facts the adapter cares about (B9.1).
 *
 * The app runs on macOS, Windows and Linux, and the adapter stack differs
 * per platform: Apple Silicon has MLX, everything else uses the HF PEFT
 * route (llama.cpp removed its own finetune example upstream — commit
 * be6d7c07d, PR #8669 — so it cannot be the non-Apple training path any
 * more). A Python on Windows is `python`, not `python3`, the documented venv
 * path is `Scripts\python.exe`, and binaries carry `.exe`. Everything that
 * used the POSIX spelling lives here so there is one answer per platform.
 */
import os from "node:os";
import path from "node:path";
import { existsSync } from "node:fs";
import type { AdapterEngine } from "./types";

export type AdapterPlatform =
  | "darwin-arm64"
  | "darwin-x64"
  | "win32-x64"
  | "win32-arm64"
  | "linux-x64"
  | "linux-arm64"
  | "unknown";

/** The platform in the `os-cpu` form the release packages use. */
export function adapterPlatform(platform = process.platform, arch: string = process.arch): AdapterPlatform {
  if (platform === "darwin" && arch === "arm64") return "darwin-arm64";
  if (platform === "darwin" && arch === "x64") return "darwin-x64";
  if (platform === "win32" && arch === "x64") return "win32-x64";
  if (platform === "win32" && arch === "arm64") return "win32-arm64";
  if (platform === "linux" && arch === "x64") return "linux-x64";
  if (platform === "linux" && arch === "arm64") return "linux-arm64";
  return "unknown";
}

/**
 * The engine a new training plan should default to on this machine.
 *
 * MLX only exists on Apple Silicon; everywhere else the PEFT route (torch +
 * transformers + peft) is the one whose dependencies the release runtime
 * carries. `--engine` still overrides this.
 */
export function recommendedAdapterEngine(platform = process.platform, arch: string = process.arch): AdapterEngine {
  return platform === "darwin" && arch === "arm64" ? "mlx" : "peft";
}

/** Whether this platform is the non-Apple PEFT route. */
export function usesPeftEngine(platform = process.platform): boolean {
  return platform !== "darwin";
}

/** `python` on Windows, `python3` elsewhere. */
export function defaultSystemPython(platform = process.platform): string {
  return platform === "win32" ? "python" : "python3";
}

/** The documented machine-local venv, in the platform's layout. */
export function venvPythonPath(options: {
  platform?: NodeJS.Platform;
  home?: string;
} = {}): string {
  const platform = options.platform ?? process.platform;
  const home = options.home ?? os.homedir();
  return platform === "win32"
    ? path.join(home, ".mirrai-adapter", "Scripts", "python.exe")
    : path.join(home, ".mirrai-adapter", "bin", "python3");
}

/** The file names a command may have on this platform. */
export function binaryNames(name: string, platform = process.platform): string[] {
  if (platform !== "win32") return [name];
  if (/\.(exe|cmd|bat)$/i.test(name)) return [name];
  return [name, `${name}.exe`, `${name}.cmd`, `${name}.bat`];
}

/** Finds a binary on PATH, honouring the Windows extensions. */
export function findBinaryOnPath(
  name: string,
  options: {
    platform?: NodeJS.Platform;
    pathValue?: string;
    exists?: (file: string) => boolean;
  } = {},
): string | null {
  const platform = options.platform ?? process.platform;
  const pathValue = options.pathValue ?? process.env.PATH ?? "";
  const exists = options.exists ?? existsSync;
  for (const dir of pathValue.split(path.delimiter)) {
    if (!dir) continue;
    for (const candidate of binaryNames(name, platform)) {
      const file = path.join(dir, candidate);
      if (exists(file)) return file;
    }
  }
  return null;
}

/**
 * The comparable name of a command.
 *
 * `python.exe` on Windows, `python3` on POSIX and `PYTHON` all compare equal
 * after this; the extension and the case are not part of the decision.
 */
export function commandBasename(command: string, platform = process.platform): string {
  // A Windows path may be tested from a POSIX machine (the release build is
  // checked on CI too), where path.basename does not split backslashes.
  const parts = command.split(/[\\/]/);
  const base = parts[parts.length - 1] ?? command;
  const withoutExtension = platform === "win32" || /\.(exe|cmd|bat)$/i.test(base)
    ? base.replace(/\.(exe|cmd|bat)$/i, "")
    : base;
  return platform === "win32" ? withoutExtension.toLowerCase() : withoutExtension;
}

/** Whether a command name is one of the Python launchers. */
export function isPythonCommand(command: string, platform = process.platform): boolean {
  const base = commandBasename(command, platform);
  return base === "python" || base === "python3" || base === "py";
}

/**
 * The places a packaged or development runtime is looked for, in order.
 *
 * The launcher sets `MIRRAI_ADAPTER_RUNTIME`; the other candidates make the
 * unpacked release and `pnpm dev` work without it. None of them are created
 * here: a missing runtime means "fall back to the system Python".
 */
export function adapterRuntimeSearchPaths(options: {
  env?: NodeJS.ProcessEnv;
  cwd?: string;
  execPath?: string;
  appRoot?: string;
  dataRoot?: string;
} = {}): string[] {
  const env = options.env ?? process.env;
  const paths: string[] = [];
  const explicit = env.MIRRAI_ADAPTER_RUNTIME?.trim();
  if (explicit) paths.push(explicit);
  const appRoot = options.appRoot;
  if (appRoot) paths.push(path.join(appRoot, "adapter-runtime"));
  const cwd = options.cwd ?? process.cwd();
  paths.push(path.join(cwd, "adapter-runtime"));
  if (options.execPath) {
    paths.push(path.join(path.dirname(options.execPath), "..", "adapter-runtime"));
  }
  if (options.dataRoot) paths.push(path.join(options.dataRoot, "adapter-runtime"));
  return [...new Set(paths.map((entry) => path.resolve(entry)))];
}
