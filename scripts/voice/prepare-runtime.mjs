#!/usr/bin/env node
/**
 * Prepare the bundled local voice runtime (B7.7).
 *
 * The local voice route has to work on a machine that has no Python and
 * no PyTorch: the installer carries a self-contained directory with a
 * standalone Python, the inference packages, the Qwen3-TTS bridge and a
 * manifest. This script builds that directory at release time.
 *
 *   <out>/python/bin/python3   a virtualenv created by uv
 *   <out>/qwen_tts_bridge.py   the JSON-lines worker
 *   <out>/runtime.json         the manifest the app reads
 *
 * The model weights are *not* included: they are several gigabytes and
 * are downloaded from the UI on first use, with the user's confirmation.
 *
 * Usage:
 *   node scripts/voice/prepare-runtime.mjs \
 *     --platform <darwin-arm64|win32-x64|linux-x64> \
 *     --out <dir> [--python 3.12] [--mirror global|cn] [--dry-run] [--force]
 *
 * The build machine needs `uv` on PATH (the adapter runtime build uses the
 * same tool). Only Node's standard library is used from this script.
 */
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_DIR = path.resolve(SCRIPT_DIR, "..", "..");
const BRIDGE_SOURCE = path.join(PROJECT_DIR, "server", "voice-clone", "local", "qwen_tts_bridge.py");
const RUNTIME_VERSION = 1;

const PLATFORM_NAMES = {
  "darwin-arm64": "darwin-arm64",
  "win32-x64": "win32-x64",
  "linux-x64": "linux-x64",
};

const MIRRORS = {
  global: "https://pypi.org/simple",
  cn: "https://pypi.tuna.tsinghua.edu.cn/simple",
};

/** The Python side of each backend: MLX on Apple Silicon, torch elsewhere. */
const MLX_PACKAGES = ["mlx-audio", "soundfile", "numpy<2", "huggingface_hub"];
const TORCH_PACKAGES = ["qwen-tts==1.0.0", "torch", "soundfile", "numpy<2", "huggingface_hub"];

function packagesFor(platform) {
  return platform === "darwin-arm64" ? MLX_PACKAGES : TORCH_PACKAGES;
}

function parseArgs(argv) {
  const options = { platform: "", out: "", python: "3.12", mirror: "global", dryRun: false, force: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--platform") options.platform = argv[++index] ?? "";
    else if (arg === "--out") options.out = argv[++index] ?? "";
    else if (arg === "--python") options.python = argv[++index] ?? "3.12";
    else if (arg === "--mirror") options.mirror = argv[++index] ?? "global";
    else if (arg === "--dry-run") options.dryRun = true;
    else if (arg === "--force") options.force = true;
    else throw new Error(`Unknown argument: ${arg}`);
  }
  if (!options.platform || !PLATFORM_NAMES[options.platform]) {
    throw new Error(`--platform must be one of ${Object.keys(PLATFORM_NAMES).join(", ")}`);
  }
  if (!options.out) throw new Error("--out is required");
  if (!MIRRORS[options.mirror]) throw new Error(`--mirror must be one of ${Object.keys(MIRRORS).join(", ")}`);
  return options;
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    stdio: "inherit",
    env: { ...process.env, ...options.env },
  });
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(" ")} failed with exit code ${result.status}`);
  }
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  const out = path.resolve(options.out);
  const manifestPath = path.join(out, "runtime.json");
  if (!options.force && existsSync(manifestPath)) {
    const existing = JSON.parse(readFileSync(manifestPath, "utf8"));
    if (existing.version === RUNTIME_VERSION && existing.platform === options.platform) {
      console.log(`[voice-runtime] already prepared at ${out}`);
      return;
    }
  }
  if (options.dryRun) {
    console.log(`[voice-runtime] would build ${options.platform} into ${out} (python ${options.python}, mirror ${options.mirror})`);
    return;
  }
  if (!existsSync(BRIDGE_SOURCE)) throw new Error(`The bridge script is missing: ${BRIDGE_SOURCE}`);

  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  // A bundled Python has to be inside the app. A uv-managed interpreter is
  // normally installed into ~/.local/share/uv, and a virtualenv made from it
  // symlinks back there — a macOS bundle with such a symlink is rejected by
  // `codesign --verify --deep`, and the link would break when the app moves
  // to /Applications. So install the standalone Python under the runtime
  // directory and point the virtualenv's interpreter at it with a *relative*
  // symlink.
  const pythonBase = path.join(out, "python-base");
  console.log("[voice-runtime] installing a standalone Python…");
  run("uv", ["python", "install", "--install-dir", pythonBase, options.python]);
  // uv also drops an alias such as `cpython-3.12-macos-aarch64-none ->
  // cpython-3.12.16-...`, and that alias is an *absolute* symlink to the
  // build path. Inside an app bundle macOS rejects it, and after the app
  // moves it would dangle. Pick the real directory and remove the aliases.
  const cpythonEntries = readdirSync(pythonBase).filter((entry) => entry.startsWith("cpython-"));
  for (const entry of cpythonEntries) {
    const entryPath = path.join(pythonBase, entry);
    if (lstatSync(entryPath).isSymbolicLink()) rmSync(entryPath, { force: true });
  }
  const cpythonDir = cpythonEntries
    .filter((entry) => existsSync(path.join(pythonBase, entry)))
    .sort()
    .find((entry) => lstatSync(path.join(pythonBase, entry)).isDirectory());
  if (!cpythonDir) throw new Error(`uv did not install a Python into ${pythonBase}`);
  const basePython = path.join(
    pythonBase,
    cpythonDir,
    options.platform === "win32-x64" ? "python.exe" : path.join("bin", "python3"),
  );
  if (!existsSync(basePython)) throw new Error(`The installed Python is missing: ${basePython}`);

  // A uv-created virtualenv puts the interpreter under bin/ on POSIX and
  // under Scripts/ on Windows. Derive it from the target platform, not the
  // build host.
  const python =
    options.platform === "win32-x64"
      ? path.join("Scripts", "python.exe")
      : path.join("bin", "python3");
  const pythonPath = path.join(out, "python", python);

  console.log("[voice-runtime] creating the virtualenv…");
  run("uv", ["venv", "--python", basePython, path.join(out, "python")]);
  if (options.platform !== "win32-x64") {
    const interpreterLink = path.join(out, "python", "bin", "python");
    const relativeToBase = path.relative(path.dirname(interpreterLink), basePython);
    rmSync(interpreterLink, { force: true });
    symlinkSync(relativeToBase, interpreterLink);
  }
  console.log("[voice-runtime] installing the inference packages…");
  run("uv", [
    "pip",
    "install",
    "--python",
    pythonPath,
    "--index-url",
    MIRRORS[options.mirror],
    ...packagesFor(options.platform),
  ]);
  copyFileSync(BRIDGE_SOURCE, path.join(out, "qwen_tts_bridge.py"));
  writeFileSync(
    manifestPath,
    `${JSON.stringify(
      {
        version: RUNTIME_VERSION,
        platform: options.platform,
        pythonRelPath: path.join("python", python).split(path.sep).join("/"),
        packages: { "qwen-tts": "1.0.0", torch: "unpinned", soundfile: "unpinned" },
        builtAt: new Date().toISOString(),
      },
      null,
      2,
    )}\n`,
  );
  console.log(`[voice-runtime] ready at ${out}`);
}

try {
  main();
} catch (error) {
  console.error(`[voice-runtime] ${error instanceof Error ? error.message : error}`);
  process.exit(1);
}
