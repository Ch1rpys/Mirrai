/**
 * The local inference service the voice-reference mode talks to (B9.1).
 *
 * A trained adapter is not useful until something loads it. For the PEFT
 * route that is our `serve_peft.py`; on an Apple Silicon Mac it is
 * `mlx_lm.server`. This manager starts one server on demand for a persona's
 * adapter (one at a time — a second persona stops the first, because two
 * models would compete for memory), waits until `/health` answers, and hands
 * the URL to the turn that needs it.
 *
 * Deliberately not on the reply path: a turn never waits for a model to load.
 * The first turn after training sees "not running yet" (so only the cloud
 * prompt is used) and the server starts in the background; the next turn
 * finds it running. The per-turn sample has a 2.5 second budget anyway, so
 * blocking it on a multi-second model load would just lose the sample.
 */
import { spawn, type ChildProcess } from "node:child_process";
import net from "node:net";
import { existsSync } from "node:fs";
import { adapterStatus } from "./manifest";
import { adapterServerCommand, resolveAdapterAvailability, type AdapterInference } from "./inference";
import { resolvePythonInterpreter } from "./dependencies";
import { adapterRuntimeEnvironment, adapterScriptsDirectory, resolveAdapterRuntime } from "./runtime";

export interface AdapterServerStatus {
  state: "stopped" | "starting" | "running" | "failed";
  personaId: number | null;
  url: string | null;
  error: string | null;
  startedAt: string | null;
}

export interface AdapterServerDeps {
  /** A free TCP port; injectable so tests do not race with the OS. */
  findPort?: () => Promise<number>;
  /** Spawns the server process; tests replace it with a stub. */
  spawnServer?: (command: string, args: string[], env: NodeJS.ProcessEnv) => ChildProcess;
  /** One health probe; production does an HTTP GET to `/health`. */
  healthCheck?: (url: string) => Promise<boolean>;
  /** How long a starting server may take before it is marked failed. */
  startupTimeoutMs?: number;
  /** The health poll interval. */
  pollIntervalMs?: number;
  now?: () => Date;
  /** Resolves the command; production reads the runtime and the manifest. */
  buildCommand?: (personaId: number, port: number) => { command: string; args: string[]; env: NodeJS.ProcessEnv; url: string } | null;
}

interface Running {
  personaId: number;
  child: ChildProcess;
  url: string;
  startedAt: Date;
  logs: string[];
  stderr: string;
}

let running: Running | null = null;
let starting: { personaId: number; promise: Promise<void> } | null = null;
let failed: { personaId: number; error: string } | null = null;

/** Resets the module state; used by tests. */
export function resetAdapterServerManager(): void {
  stopAdapterServer();
  starting = null;
  failed = null;
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = address && typeof address !== "string" ? address.port : 0;
      server.close(() => (port ? resolve(port) : reject(new Error("No free port."))));
    });
  });
}

export async function defaultAdapterServerHealthCheck(url: string): Promise<boolean> {
  const trimmed = url.replace(/\/+$/, "");
  // Our PEFT server exposes /health at the root; mlx_lm.server has no /health
  // but answers the OpenAI /v1/models list. The URL handed in is the /v1 base
  // the provider uses, so try the root first and the OpenAI list second.
  const root = trimmed.replace(/\/v1$/, "");
  for (const candidate of [`${root}/health`, `${root}/v1/models`]) {
    try {
      const response = await fetch(candidate, { signal: AbortSignal.timeout(1_500) });
      if (response.ok) return true;
    } catch {
      // Try the next endpoint.
    }
  }
  return false;
}

function buildFromRuntime(personaId: number, port: number): { command: string; args: string[]; env: NodeJS.ProcessEnv; url: string } | null {
  const status = adapterStatus(personaId);
  if (status.state !== "trained") return null;
  const url = `http://127.0.0.1:${port}/v1`;
  const inference = resolveAdapterAvailability(personaId, { serverUrl: url });
  if (!inference.available) return null;
  const python = resolvePythonInterpreter();
  const command = adapterServerCommand(inference as Extract<AdapterInference, { available: true }>, {
    python,
    host: "127.0.0.1",
    scriptsDir: adapterScriptsDirectory(),
  });
  const runtime = resolveAdapterRuntime();
  const env: NodeJS.ProcessEnv = runtime
    ? { ...process.env, ...adapterRuntimeEnvironment(runtime) }
    : { ...process.env };
  // The Python scripts insert the runtime layers themselves; the environment
  // also carries them for the MLX path's `-m mlx_lm.server`.
  if (!command[0] || typeof command[0] !== "string") return null;
  if (!existsSync(command[0]) && !command[0].includes("python") && command[0] !== "python3") {
    // A command that is neither an existing file nor a Python launcher cannot
    // be started here.
    return null;
  }
  return { command: command[0]!, args: command.slice(1), env, url };
}

/**
 * Starts a server for this persona unless one is already running for it.
 *
 * Returns immediately; the loading happens in the background. A second call
 * while starting joins the same start instead of spawning twice.
 */
export function startAdapterServer(personaId: number, deps: AdapterServerDeps = {}): AdapterServerStatus {
  if (running?.personaId === personaId) return statusFor(personaId);
  if (starting?.personaId === personaId) return statusFor(personaId);
  if (starting) {
    // Only one model at a time: a different persona replaces the current one.
    stopAdapterServer();
  } else if (running && running.personaId !== personaId) {
    stopAdapterServer();
  }
  failed = null;
  const logs: string[] = [];
  const promise = (async () => {
    const port = await (deps.findPort ?? freePort)();
    const built = (deps.buildCommand ?? buildFromRuntime)(personaId, port);
    if (!built) {
      failed = { personaId, error: "No trained adapter for this persona." };
      starting = null;
      return;
    }
    const spawnServer = deps.spawnServer ?? ((command, args, env) => spawn(command, args, {
      env,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    }));
    const child = spawnServer(built.command, built.args, built.env);
    const entry: Running = { personaId, child, url: built.url, startedAt: deps.now?.() ?? new Date(), logs, stderr: "" };
    running = entry;
    child.stdout?.on("data", (chunk: Buffer) => {
      for (const line of chunk.toString("utf8").split(/\r?\n/)) {
        if (line.trim()) logs.push(line.slice(0, 1_000));
      }
      if (logs.length > 200) logs.splice(0, logs.length - 200);
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      entry.stderr = `${entry.stderr}${chunk.toString("utf8")}`.slice(-2_000);
    });
    child.on("exit", (code) => {
      if (running?.child === child) {
        running = null;
        if (starting?.personaId === personaId) starting = null;
        if (code !== 0 && code !== null) {
          failed = { personaId, error: `The local adapter server exited with code ${code}. ${entry.stderr}`.trim() };
        } else {
          failed = { personaId, error: "The local adapter server exited before it was ready." };
        }
      }
    });

    // Wait for /health without blocking the caller.
    const timeoutMs = deps.startupTimeoutMs ?? 180_000;
    const intervalMs = deps.pollIntervalMs ?? 500;
    const health = deps.healthCheck ?? defaultAdapterServerHealthCheck;
    const deadline = Date.now() + timeoutMs;
    void (async () => {
      while (Date.now() < deadline) {
        if (!running || running.child !== child) return;
        if (await health(built.url)) {
          starting = null;
          return;
        }
        await new Promise((resolve) => setTimeout(resolve, intervalMs));
      }
      if (running?.child === child) {
        failed = { personaId, error: "The local adapter server did not become ready in time." };
        child.kill();
        running = null;
        starting = null;
      }
    })();
  })();
  starting = { personaId, promise };
  return statusFor(personaId);
}

/** The URL of a running server for this persona, or null. */
export function adapterServerUrlForPersona(personaId: number): string | null {
  return running?.personaId === personaId ? running.url : null;
}

/** The current status; `personaId` narrows it to one persona. */
export function adapterServerStatus(personaId?: number): AdapterServerStatus {
  if (starting && (personaId === undefined || starting.personaId === personaId)) {
    return {
      state: "starting",
      personaId: starting.personaId,
      url: null,
      error: null,
      startedAt: null,
    };
  }
  if (running && (personaId === undefined || running.personaId === personaId)) {
    return {
      state: "running",
      personaId: running.personaId,
      url: running.url,
      error: null,
      startedAt: running.startedAt.toISOString(),
    };
  }
  if (failed && (personaId === undefined || failed.personaId === personaId)) {
    return { state: "failed", personaId: failed.personaId, url: null, error: failed.error, startedAt: null };
  }
  return { state: "stopped", personaId: personaId ?? null, url: null, error: null, startedAt: null };
}

function statusFor(personaId: number): AdapterServerStatus {
  return adapterServerStatus(personaId);
}

/** Stops the running server, if any. Safe when nothing is running. */
export function stopAdapterServer(): void {
  if (running) {
    running.child.kill();
    running = null;
  }
  starting = null;
}

// The child must not outlive the app process.
process.once("exit", () => {
  if (running) running.child.kill();
});
