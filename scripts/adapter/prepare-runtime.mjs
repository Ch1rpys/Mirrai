#!/usr/bin/env node
/**
 * Prepare the bundled local-adapter runtime (B9.1).
 *
 * The Windows and macOS releases have to run the adapter's CPU training and
 * local serving for someone who has no Python, no torch and no package
 * manager of their own. This script is what makes that true: it is run at
 * build time and produces one self-contained directory that travels inside
 * the app:
 *
 *   <out>/bin/uv[.exe]        the pinned uv, used at build time only
 *   <out>/python/...          a standalone CPython installed by uv
 *   <out>/site/               the base packages (uv pip install --target)
 *   <out>/site-gpu/           empty; the app fills it later with CUDA/ROCm
 *                             wheels when the user opts into GPU support
 *   <out>/scripts/            train_peft.py and serve_peft.py (copied)
 *   <out>/runtime.json        the manifest the app reads to find all this
 *
 * The macOS route is MLX (mlx-lm); the Windows/Linux route is HF PEFT
 * (torch + transformers + peft). llama.cpp removed its own `finetune` and
 * `train-text-from-scratch` examples upstream (commit be6d7c07d, PR #8669),
 * so it is not the non-Apple training path any more.
 *
 * The script never installs anything into the build machine's own Python:
 * uv is downloaded into <out>/bin, the interpreter lives under <out>/python
 * and every package goes into <out>/site. It is idempotent — a second run
 * with the same platform, Python version and pins exits without touching
 * anything (pass --force to rebuild).
 *
 * Usage:
 *   node scripts/adapter/prepare-runtime.mjs \
 *     --platform <win32-x64|darwin-arm64|linux-x64> \
 *     --out <dir> [--python 3.12.10] [--mirror global|cn] [--dry-run] [--force]
 *
 * Only Node's standard library is used: the build machine is not asked to
 * install anything before it can build.
 */
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  createReadStream,
  createWriteStream,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import https from "node:https";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_DIR = path.resolve(SCRIPT_DIR, "..", "..");

/** The uv release the runtime is built with. */
const UV_VERSION = "0.13.10";
/** The Python the base packages are built against. */
const DEFAULT_PYTHON = "3.12.10";
/** The manifest schema version the app reads. */
const RUNTIME_VERSION = 1;
const UV_RELEASE_BASE = `https://github.com/astral-sh/uv/releases/download/${UV_VERSION}`;

const TIMEOUTS = {
  download: 15 * 60_000,
  uvVersion: 60_000,
  pythonInstall: 45 * 60_000,
  pipInstall: 60 * 60_000,
  pythonVersion: 60_000,
  extract: 10 * 60_000,
};

/**
 * The platforms a release can carry a runtime for.
 *
 * `extract` is the platform's own unpacker: tar is on Windows 10+ (the
 * Windows build already requires it) and every macOS/Linux machine; it
 * reads the .zip as well as the .tar.gz, so one tool covers both.
 */
const PLATFORMS = {
  "win32-x64": {
    asset: "uv-x86_64-pc-windows-msvc.zip",
    archiveExtension: ".zip",
    sha256: "297b3881fe1adfb922becc2c1613202abb41dc83ea5ff43d472aa087ca1f8683",
    uvBinary: "uv.exe",
    pythonNames: ["python.exe"],
    extractArgs: ["-xf"],
    pythonInstallExtra: ["--no-registry"],
  },
  "darwin-arm64": {
    asset: "uv-aarch64-apple-darwin.tar.gz",
    archiveExtension: ".tar.gz",
    sha256: "e419bf07533bdbf48795fc793601c834dd79db57a8c49ce8e25cfe3a8639958d",
    uvBinary: "uv",
    pythonNames: ["python3", "python"],
    extractArgs: ["-xzf"],
    pythonInstallExtra: [],
  },
  "linux-x64": {
    asset: "uv-x86_64-unknown-linux-gnu.tar.gz",
    archiveExtension: ".tar.gz",
    sha256: "bf65ac1a0af10f92c522d91ac096c7c0a39657647b155577e7836c2cbbb4526c",
    uvBinary: "uv",
    pythonNames: ["python3", "python"],
    extractArgs: ["-xzf"],
    pythonInstallExtra: [],
  },
};

/**
 * The base packages, in the order they are written into requirements.txt.
 *
 * Windows/Linux use the HF PEFT route with the CPU torch wheel from PyPI and
 * bitsandbytes for 4-bit QLoRA
 * (no +cu suffix; GPU wheels are a later in-app download into site-gpu).
 * macOS uses MLX; it does not need torch at all.
 *
 * Three Windows/Linux pins were changed from the first proposal after the
 * resolver refused them: transformers 5.24.1 requires tokenizers>=0.23.1,
 * huggingface-hub>=1.31.0 and safetensors>=0.8.0, while the proposal pinned
 * 0.22.1 / 0.36.0 / 0.6.2. The pins below are the versions uv actually
 * resolved (uv 0.13.10, PyPI, Python 3.12, win32-x64): tokenizers 0.23.3,
 * huggingface-hub 2.5.0, safetensors 0.8.0. Every other proposed pin
 * resolved unchanged, and the set was re-checked with
 * `uv pip install --dry-run` (46 packages, exit 0). They are recorded in
 * runtime.json as built, not silently left out.
 *
 * Linux note: PyPI's torch wheel for linux-x64 pulls CUDA dependencies
 * (nvidia-*), unlike the Windows wheel. There is no Linux release build
 * script yet; when one is added it should use the PyTorch CPU index for
 * torch instead of the plain PyPI wheel.
 */
const PACKAGES = {
  "win32-x64": [
    ["torch", "2.9.1"],
    ["transformers", "5.24.1"],
    ["peft", "0.17.1"],
    ["accelerate", "1.11.0"],
    // 4-bit QLoRA training and inference: NF4 quantization on CUDA, and the
    // CPU backend in the same 0.50.x wheel when there is no GPU.
    ["bitsandbytes", "0.50.2"],
    ["safetensors", "0.8.0"],
    ["tokenizers", "0.23.3"],
    ["huggingface-hub", "2.5.0"],
    ["jinja2", "3.1.6"],
    ["pyyaml", "6.0.3"],
    ["requests", "2.32.5"],
    ["numpy", "2.3.4"],
  ],
  "linux-x64": [
    ["torch", "2.9.1"],
    ["transformers", "5.24.1"],
    ["peft", "0.17.1"],
    ["accelerate", "1.11.0"],
    ["bitsandbytes", "0.50.2"],
    ["safetensors", "0.8.0"],
    ["tokenizers", "0.23.3"],
    ["huggingface-hub", "2.5.0"],
    ["jinja2", "3.1.6"],
    ["pyyaml", "6.0.3"],
    ["requests", "2.32.5"],
    ["numpy", "2.3.4"],
  ],
  "darwin-arm64": [
    ["mlx-lm", "0.32.2"],
    ["mlx", "0.32.5"],
    ["transformers", "5.24.1"],
    ["datasets", "5.2.0"],
  ],
};

/**
 * The package index for a build.
 *
 * uv has no pip-compatible `--trusted-host` flag; the bundled mirrors are
 * HTTPS, so no insecure host has to be allowed. The mirror is recorded in
 * runtime.json.
 */
const MIRRORS = {
  global: { label: "pypi.org", indexUrl: null },
  cn: { label: "aliyun", indexUrl: "https://mirrors.aliyun.com/pypi/simple/" },
};

function log(message) {
  console.log(`[runtime] ${message}`);
}

function warn(message) {
  console.warn(`[runtime] WARNING: ${message}`);
}

function fail(message) {
  throw new Error(message);
}

function hostPlatform() {
  const key = `${process.platform}-${process.arch}`;
  return PLATFORMS[key] ? key : null;
}

function parseArgs(argv) {
  const options = {
    platform: null,
    out: null,
    python: DEFAULT_PYTHON,
    mirror: "global",
    dryRun: false,
    force: false,
    help: false,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    const equals = arg.indexOf("=");
    const name = equals > 0 ? arg.slice(0, equals) : arg;
    const inlineValue = equals > 0 ? arg.slice(equals + 1) : undefined;
    const takeValue = () => {
      if (inlineValue !== undefined) return inlineValue;
      index += 1;
      if (index >= argv.length) fail(`Missing value for ${name}.`);
      return argv[index];
    };
    switch (name) {
      case "--platform":
        options.platform = takeValue();
        break;
      case "--out":
        options.out = takeValue();
        break;
      case "--python":
      case "--python-version":
        options.python = takeValue();
        break;
      case "--mirror":
        options.mirror = takeValue();
        break;
      case "--dry-run":
        options.dryRun = true;
        break;
      case "--force":
        options.force = true;
        break;
      case "--help":
      case "-h":
        options.help = true;
        break;
      default:
        fail(`Unknown argument: ${arg}\n\n${usage()}`);
    }
  }
  if (options.help) return options;
  options.platform = options.platform ?? hostPlatform();
  if (!options.platform) {
    fail(
      `Cannot infer the platform from ${process.platform}-${process.arch}; pass --platform one of: ${Object.keys(PLATFORMS).join(", ")}.`,
    );
  }
  if (!PLATFORMS[options.platform]) {
    fail(`Unsupported platform: ${options.platform}. Expected one of: ${Object.keys(PLATFORMS).join(", ")}.`);
  }
  if (!options.out) fail("--out is required.");
  if (!/^\d+\.\d+\.\d+$/.test(options.python)) {
    fail(`--python must be an exact version such as 3.12.10 (got "${options.python}").`);
  }
  if (!MIRRORS[options.mirror]) {
    fail(`Unsupported --mirror: ${options.mirror}. Expected one of: ${Object.keys(MIRRORS).join(", ")}.`);
  }
  options.out = path.resolve(options.out);
  return options;
}

function usage() {
  return [
    "Usage:",
    "  node scripts/adapter/prepare-runtime.mjs --out <dir> [options]",
    "",
    "Options:",
    `  --platform <${Object.keys(PLATFORMS).join("|")}>  Target platform (default: this machine)`,
    "  --out <dir>                        Directory to build (required)",
    `  --python <version>                 Python version to install (default: ${DEFAULT_PYTHON})`,
    "  --mirror <global|cn>               Package index (default: global)",
    "  --dry-run                          Print the plan; download nothing",
    "  --force                            Rebuild even when runtime.json matches",
    "  --help                             Show this help",
  ].join("\n");
}

function toPosix(value) {
  return value.split(path.sep).join("/");
}

function relativePosix(from, to) {
  return toPosix(path.relative(from, to));
}

function ensureDir(dir, mode = 0o700) {
  mkdirSync(dir, { recursive: true, mode });
  try {
    chmodSync(dir, mode);
  } catch {
    // Windows does not have POSIX modes; that is fine.
  }
}

function writePrivate(file, content) {
  ensureDir(path.dirname(file));
  writeFileSync(file, content, { mode: 0o600 });
  try {
    chmodSync(file, 0o600);
  } catch {
    // Windows does not have POSIX modes; that is fine.
  }
}

function writePrivateJson(file, value) {
  writePrivate(file, `${JSON.stringify(value, null, 2)}\n`);
}

function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

function dirSize(dir) {
  if (!existsSync(dir)) return 0;
  let total = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    let stat;
    try {
      stat = lstatSync(full);
    } catch {
      continue;
    }
    if (stat.isSymbolicLink()) continue;
    if (stat.isDirectory()) total += dirSize(full);
    else total += stat.size;
  }
  return total;
}

function formatSize(bytes) {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} B`;
}

/** The requirement lines for a platform, in the order pinned above. */
function requirementLines(platform) {
  return PACKAGES[platform].map(([name, version]) => `${name}==${version}`);
}

function packageMap(platform) {
  return Object.fromEntries(PACKAGES[platform]);
}

/** The mirror command-line arguments for `uv pip install`. */
function mirrorArgs(mirror) {
  const config = MIRRORS[mirror];
  return config.indexUrl ? ["--index-url", config.indexUrl] : [];
}

/** The environment uv is given: no user config, no hardlinks across dirs. */
function uvEnvironment() {
  const env = {
    ...process.env,
    UV_NO_CONFIG: "1",
    UV_LINK_MODE: "copy",
  };
  // Keep uv's Python installs out of whatever the build machine configured.
  delete env.UV_PYTHON_INSTALL_DIR;
  return env;
}

/** The command uv runs to install the pinned Python. */
function pythonInstallArgs(platform, pythonRoot, pythonVersion) {
  const config = PLATFORMS[platform];
  return [
    "--no-config",
    "--no-progress",
    "python",
    "install",
    pythonVersion,
    "--install-dir",
    pythonRoot,
    // Do not put a python.exe/python3 in a global bin directory: the
    // interpreter must live only inside the runtime.
    "--no-bin",
    ...config.pythonInstallExtra,
  ];
}

/** The command uv runs to install the base packages. */
function pipInstallArgs(platform, uvPython, site, requirementsFile, mirror, force) {
  const args = [
    "--no-config",
    "--no-progress",
    "pip",
    "install",
    "--python",
    uvPython,
    "--target",
    site,
    ...mirrorArgs(mirror),
  ];
  if (force) args.push("--reinstall");
  args.push("-r", requirementsFile);
  return args;
}

/** The command that unpacks the uv release with the platform's own tar. */
function extractCommand(platform, archive, destination) {
  const config = PLATFORMS[platform];
  return { command: "tar", args: [...config.extractArgs, archive, "-C", destination] };
}

function buildPlan(options) {
  const config = PLATFORMS[options.platform];
  const requirementsFile = path.join(options.out, "requirements.txt");
  const uvPython = path.join(options.out, "python", "<installed Python>");
  return {
    platform: options.platform,
    out: options.out,
    pythonVersion: options.python,
    mirror: options.mirror,
    force: options.force,
    config,
    uvUrl: `${UV_RELEASE_BASE}/${config.asset}`,
    uvArchive: path.join(options.out, "bin", `.uv-download${config.archiveExtension}`),
    uvBin: path.join(options.out, "bin", config.uvBinary),
    pythonRoot: path.join(options.out, "python"),
    site: path.join(options.out, "site"),
    siteGpu: path.join(options.out, "site-gpu"),
    scriptsDir: path.join(options.out, "scripts"),
    requirementsFile,
    requirements: requirementLines(options.platform),
    packages: packageMap(options.platform),
    pythonInstall: pythonInstallArgs(options.platform, path.join(options.out, "python"), options.python),
    pipInstall: pipInstallArgs(
      options.platform,
      uvPython,
      path.join(options.out, "site"),
      requirementsFile,
      options.mirror,
      options.force,
    ),
    extract: extractCommand(options.platform, path.join(options.out, "bin", `.uv-download${config.archiveExtension}`), "<temp dir>"),
    pythonInstallDisplay: `uv ${pythonInstallArgs(options.platform, "<out>/python", options.python).join(" ")}`,
    pipInstallDisplay: `uv ${pipInstallArgs(
      options.platform,
      "<python>",
      "<out>/site",
      "<out>/requirements.txt",
      options.mirror,
      options.force,
    ).join(" ")}`,
  };
}

function printPlan(plan) {
  const mirror = MIRRORS[plan.mirror];
  const line = (text) => console.log(`[plan] ${text}`);
  line(`platform:  ${plan.platform}`);
  line(`output:    ${plan.out}`);
  line(`python:    ${plan.pythonVersion}`);
  line(
    `mirror:    ${plan.mirror}${mirror.indexUrl ? ` (${mirror.indexUrl})` : " (uv default, https://pypi.org/simple)"}`,
  );
  line(`uv:        ${plan.uvUrl}`);
  line(`uv sha256: ${plan.config.sha256}`);
  line(`download:  ${plan.uvUrl} -> ${plan.uvArchive}`);
  line("verify:    the sha256 of the download must equal the pin above, or the build stops");
  line(`extract:   tar ${plan.config.extractArgs.join(" ")} ${plan.uvArchive} -C <temp dir>`);
  line(`uv binary: ${plan.uvBin}`);
  line(`install:   ${plan.pythonInstallDisplay}`);
  line(`pip:       ${plan.pipInstallDisplay}`);
  line("requirements:");
  for (const requirement of plan.requirements) line(`  ${requirement}`);
  line(`scripts:   scripts/adapter/train_peft.py and serve_peft.py -> ${plan.scriptsDir}/ (if present)`);
  line(`manifest:  ${path.join(plan.out, "runtime.json")} (mode 0600)`);
  line(`gpu dir:   ${plan.siteGpu}/ (created empty; the app fills it later)`);
  if (plan.mirror === "cn") {
    line(
      "note:      uv has no pip-compatible --trusted-host flag; the aliyun mirror is HTTPS, so none is needed",
    );
  }
  line("dry run:   nothing was downloaded, installed or created.");
}

/** Downloads a URL to a file, following redirects, with a timeout. */
function download(url, destination) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let currentUrl = url;
    let redirects = 0;
    const finish = (error) => {
      if (settled) return;
      settled = true;
      if (error) reject(error);
      else resolve();
    };
    const request = (target) => {
      const req = https.get(
        target,
        { headers: { "user-agent": `mirrai-build/prepare-runtime uv/${UV_VERSION}` } },
        (response) => {
          const status = response.statusCode ?? 0;
          if ([301, 302, 303, 307, 308].includes(status)) {
            redirects += 1;
            response.resume();
            if (redirects > 8) {
              finish(new Error(`Too many redirects while downloading ${url}.`));
              return;
            }
            const location = response.headers.location;
            if (!location) {
              finish(new Error(`HTTP ${status} from ${target} without a Location header.`));
              return;
            }
            currentUrl = new URL(location, target).toString();
            request(currentUrl);
            return;
          }
          if (status !== 200) {
            response.resume();
            finish(new Error(`HTTP ${status} while downloading ${target}.`));
            return;
          }
          const out = createWriteStream(destination);
          response.pipe(out);
          response.on("aborted", () => finish(new Error(`The download of ${target} was interrupted.`)));
          const onError = (error) => {
            out.destroy();
            finish(error);
          };
          response.on("error", onError);
          out.on("error", onError);
          out.on("finish", () => finish());
        },
      );
      req.setTimeout(TIMEOUTS.download, () => {
        req.destroy(new Error(`The download of ${target} timed out after ${TIMEOUTS.download / 60_000} minutes.`));
      });
      req.on("error", (error) => finish(error));
    };
    request(currentUrl);
  });
}

function sha256File(file) {
  return new Promise((resolve, reject) => {
    const hash = createHash("sha256");
    const stream = createReadStream(file);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("error", reject);
    stream.on("end", () => resolve(hash.digest("hex")));
  });
}

/**
 * Runs a command with its output going straight to the build log.
 *
 * A timeout kills the direct child and fails the build; the build scripts
 * turn a non-zero exit into a clear message.
 */
function runInherit(command, args, options) {
  const label = options.label ?? command;
  const printable = [command, ...args].map((part) => (/\s/.test(part) ? `"${part}"` : part)).join(" ");
  log(`$ ${printable}`);
  return new Promise((resolve, reject) => {
    let settled = false;
    const child = spawn(command, args, {
      cwd: options.cwd ?? PROJECT_DIR,
      env: { ...uvEnvironment(), ...(options.env ?? {}) },
      stdio: "inherit",
      windowsHide: true,
    });
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try {
        child.kill("SIGKILL");
      } catch {
        // Already gone.
      }
      reject(new Error(`${label} timed out after ${Math.round((options.timeoutMs ?? TIMEOUTS.extract) / 60_000)} minutes.`));
    }, options.timeoutMs ?? TIMEOUTS.extract);
    child.on("error", (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new Error(`${label} could not start: ${error.message}`));
    });
    child.on("exit", (code, signal) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (code === 0) {
        resolve();
      } else {
        reject(new Error(`${label} failed (${code === null ? signal : `exit code ${code}`}).`));
      }
    });
  });
}

/** Runs a command and returns its combined output (for version checks). */
function runCapture(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let stdout = "";
    let stderr = "";
    const child = spawn(command, args, {
      cwd: options.cwd ?? PROJECT_DIR,
      env: { ...process.env, ...(options.env ?? {}) },
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try {
        child.kill("SIGKILL");
      } catch {
        // Already gone.
      }
      reject(new Error(`${command} timed out.`));
    }, options.timeoutMs ?? TIMEOUTS.uvVersion);
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("error", (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new Error(`${command} could not start: ${error.message}`));
    });
    child.on("exit", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (code === 0) resolve(`${stdout}${stderr}`);
      else reject(new Error(`${command} failed (exit code ${code}): ${`${stdout}${stderr}`.trim()}`));
    });
  });
}

/** Walks a directory and returns files whose basename is in `names`. */
function findFiles(root, names) {
  const wanted = new Set(names);
  const found = [];
  const walk = (dir) => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory() && !entry.isSymbolicLink()) {
        walk(full);
        continue;
      }
      if (wanted.has(entry.name)) found.push(full);
    }
  };
  walk(root);
  return found;
}

/** The interpreter uv installed, preferring `python3` over `python`. */
function findPython(root, platform) {
  const config = PLATFORMS[platform];
  const files = findFiles(root, config.pythonNames);
  if (files.length === 0) return null;
  files.sort((a, b) => {
    const aName = path.basename(a);
    const bName = path.basename(b);
    const aRank = config.pythonNames.indexOf(aName);
    const bRank = config.pythonNames.indexOf(bName);
    if (aRank !== bRank) return aRank - bRank;
    return relativePosix(root, a).length - relativePosix(root, b).length;
  });
  return files[0];
}

function findUv(root, platform) {
  const config = PLATFORMS[platform];
  const files = findFiles(root, [config.uvBinary]);
  return files.length > 0 ? files[0] : null;
}

/** Reads `<python> --version`, returning a normalized x.y.z. */
async function readPythonVersion(python) {
  const output = await runCapture(python, ["--version"], {
    timeoutMs: TIMEOUTS.pythonVersion,
  });
  const match = /Python\s+(\d+\.\d+\.\d+)/i.exec(output);
  return match ? match[1] : null;
}

/** Whether an existing manifest makes this run unnecessary. */
function manifestMatches(existing, plan) {
  if (!existing || typeof existing !== "object") return false;
  if (existing.version !== RUNTIME_VERSION) return false;
  if (existing.platform !== plan.platform) return false;
  if (existing.pythonVersion !== plan.pythonVersion) return false;
  if (!existing.packages || typeof existing.packages !== "object") return false;
  const wanted = plan.packages;
  const have = existing.packages;
  const keys = Object.keys(wanted);
  if (keys.length !== Object.keys(have).length) return false;
  for (const key of keys) {
    if (have[key] !== wanted[key]) return false;
  }
  if (typeof existing.pythonRelPath !== "string" || existing.pythonRelPath.trim() === "") return false;
  const python = path.join(plan.out, existing.pythonRelPath);
  return existsSync(python);
}

/** Downloads, verifies and extracts uv, then puts its binary in <out>/bin. */
async function ensureUv(plan, options) {
  if (!options.force && existsSync(plan.uvBin)) {
    try {
      const output = await runCapture(plan.uvBin, ["--version"], { timeoutMs: TIMEOUTS.uvVersion });
      if (output.includes(`uv ${UV_VERSION}`)) {
        log(`Using the uv already in the runtime (${output.trim().split("\n")[0]}).`);
        return;
      }
      warn(`The uv in the runtime is not ${UV_VERSION}; downloading it again.`);
    } catch {
      warn("The uv in the runtime could not run; downloading it again.");
    }
  }
  ensureDir(path.dirname(plan.uvArchive));
  log(`Downloading uv ${UV_VERSION}: ${plan.uvUrl}`);
  await download(plan.uvUrl, plan.uvArchive);
  const actual = await sha256File(plan.uvArchive);
  if (actual !== plan.config.sha256) {
    rmSync(plan.uvArchive, { force: true });
    fail(
      `The uv archive does not match the pinned checksum:\n  expected: ${plan.config.sha256}\n  actual:   ${actual}\nThe download was deleted; nothing was installed.`,
    );
  }
  log("uv archive verified.");
  const extractDir = path.join(plan.out, "bin", ".uv-extract");
  rmSync(extractDir, { recursive: true, force: true });
  ensureDir(extractDir);
  const extract = extractCommand(plan.platform, plan.uvArchive, extractDir);
  await runInherit(extract.command, extract.args, {
    timeoutMs: TIMEOUTS.extract,
    label: "unpacking uv",
  });
  const extracted = findUv(extractDir, plan.platform);
  if (!extracted) {
    fail(`The uv binary (${plan.config.uvBinary}) was not found in ${extractDir}.`);
  }
  ensureDir(path.dirname(plan.uvBin));
  copyFileSync(extracted, plan.uvBin);
  try {
    chmodSync(plan.uvBin, 0o700);
  } catch {
    // Windows does not have POSIX modes; that is fine.
  }
  rmSync(extractDir, { recursive: true, force: true });
  rmSync(plan.uvArchive, { force: true });
  const version = await runCapture(plan.uvBin, ["--version"], { timeoutMs: TIMEOUTS.uvVersion });
  if (!version.includes(`uv ${UV_VERSION}`)) {
    fail(`The unpacked uv is not the pinned ${UV_VERSION}: ${version.trim()}`);
  }
  log(`uv ${UV_VERSION} ready at ${plan.uvBin}.`);
}

/** Installs the standalone Python, unless it is already there. */
async function ensurePython(plan, options) {
  let python = findPython(plan.pythonRoot, plan.platform);
  if (!python || options.force) {
    const args = pythonInstallArgs(plan.platform, plan.pythonRoot, plan.pythonVersion);
    // uv reuses an existing installation unless told otherwise; --force on
    // this script means "rebuild", so ask uv for the same.
    if (options.force) args.push("--reinstall");
    log(`Installing Python ${plan.pythonVersion} into ${plan.pythonRoot}...`);
    await runInherit(plan.uvBin, args, {
      timeoutMs: TIMEOUTS.pythonInstall,
      label: `uv python install ${plan.pythonVersion}`,
    });
  }
  // uv also leaves an alias such as
  // `cpython-3.12-macos-aarch64-none -> /build/path/cpython-3.12.10-...`.
  // It is an absolute symlink, and a macOS app bundle cannot contain one:
  // `codesign --verify --deep` reports "invalid destination for symbolic
  // link in bundle", and the link would dangle after the app moves. The
  // real versioned directory stays.
  for (const entry of readdirSync(plan.pythonRoot)) {
    const entryPath = path.join(plan.pythonRoot, entry);
    if (entry.startsWith("cpython-") && lstatSync(entryPath).isSymbolicLink()) {
      rmSync(entryPath, { force: true });
    }
  }
  python = findPython(plan.pythonRoot, plan.platform);
  if (!python) {
    fail(`uv finished, but no Python executable was found under ${plan.pythonRoot}.`);
  }
  const version = await readPythonVersion(python);
  if (!version) {
    fail(`Could not read the version of ${python}.`);
  }
  if (version !== plan.pythonVersion) {
    warn(`uv installed Python ${version}, not the requested ${plan.pythonVersion}; recording the actual version.`);
  }
  return { python, pythonRelPath: relativePosix(plan.out, python), version };
}

/** Installs the pinned base packages into <out>/site. */
async function installPackages(plan, python, options) {
  // A run that got this far is rebuilding; a half-filled target directory
  // from an interrupted build would otherwise keep packages the new pins
  // no longer name.
  rmSync(plan.site, { recursive: true, force: true });
  const requirements = [
    `# Built by scripts/adapter/prepare-runtime.mjs for ${plan.platform} (uv ${UV_VERSION}).`,
    "# The GPU layer lives in site-gpu/ and is installed by the app later.",
    ...plan.requirements,
    "",
  ].join("\n");
  writePrivate(plan.requirementsFile, requirements);
  ensureDir(plan.site);
  log(`Installing ${plan.requirements.length} pinned packages into ${plan.site}...`);
  await runInherit(
    plan.uvBin,
    pipInstallArgs(plan.platform, python, plan.site, plan.requirementsFile, plan.mirror, options.force),
    { timeoutMs: TIMEOUTS.pipInstall, label: "uv pip install" },
  );
  log("Base packages installed.");
}

/** Copies the training/serving scripts when the other work has written them. */
function copyAdapterScripts(plan) {
  ensureDir(plan.scriptsDir);
  const names = ["train_peft.py", "serve_peft.py"];
  for (const name of names) {
    const source = path.join(PROJECT_DIR, "scripts", "adapter", name);
    if (!existsSync(source)) {
      warn(`${name} is not in scripts/adapter yet; the runtime will not include it.`);
      continue;
    }
    const destination = path.join(plan.scriptsDir, name);
    copyFileSync(source, destination);
    try {
      chmodSync(destination, 0o600);
    } catch {
      // Windows does not have POSIX modes; that is fine.
    }
    log(`Bundled ${name}.`);
  }
}

async function prepareRuntime(options) {
  const plan = buildPlan(options);
  if (options.dryRun) {
    printPlan(plan);
    return;
  }
  const host = hostPlatform();
  if (host !== plan.platform) {
    fail(
      `Cannot prepare the ${plan.platform} runtime on ${process.platform}-${process.arch}: the downloaded uv and Python are native binaries for the target platform. Build on a matching machine (or use --dry-run to inspect the plan).`,
    );
  }
  const manifestFile = path.join(plan.out, "runtime.json");
  if (!options.force) {
    const existing = readJson(manifestFile);
    if (manifestMatches(existing, plan)) {
      log(
        `[skip] The runtime at ${plan.out} is up to date (${plan.platform}, Python ${plan.pythonVersion}, ${plan.requirements.length} packages); use --force to rebuild.`,
      );
      return;
    }
  }
  ensureDir(plan.out);
  ensureDir(path.join(plan.out, "bin"));
  ensureDir(plan.pythonRoot);
  ensureDir(plan.site);
  ensureDir(plan.siteGpu);
  ensureDir(plan.scriptsDir);
  await ensureUv(plan, options);
  const { python, pythonRelPath, version } = await ensurePython(plan, options);
  await installPackages(plan, python, options);
  copyAdapterScripts(plan);
  ensureDir(plan.siteGpu);
  const manifest = {
    version: RUNTIME_VERSION,
    platform: plan.platform,
    uvVersion: UV_VERSION,
    pythonVersion: version,
    pythonRelPath,
    siteDir: "site",
    accelSiteDir: "site-gpu",
    packages: plan.packages,
    mirror: plan.mirror,
    builtAt: new Date().toISOString(),
    note: "site-gpu is reserved for the optional GPU wheels (NVIDIA CUDA / AMD ROCm) the app downloads later; it is created empty here.",
  };
  // Written last: a half-built runtime has no manifest, so the next run
  // rebuilds instead of trusting it.
  writePrivateJson(manifestFile, manifest);
  try {
    chmodSync(manifestFile, 0o600);
  } catch {
    // Windows does not have POSIX modes; that is fine.
  }
  log(`Runtime ready: ${plan.out}`);
  log(`  python:     ${pythonRelPath} (${version})`);
  log(`  site:       ${formatSize(dirSize(plan.site))}`);
  log(`  python dir: ${formatSize(dirSize(plan.pythonRoot))}`);
  log(`  total:      ${formatSize(dirSize(plan.out))}`);
}

try {
  await prepareRuntime(parseArgs(process.argv.slice(2)));
} catch (error) {
  console.error(`[runtime] ERROR: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
