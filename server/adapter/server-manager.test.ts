import { EventEmitter } from "node:events";
import { createServer, type Server } from "node:http";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChildProcess } from "node:child_process";
import {
  adapterServerStatus,
  defaultAdapterServerHealthCheck,
  adapterServerUrlForPersona,
  resetAdapterServerManager,
  startAdapterServer,
  stopAdapterServer,
} from "./server-manager";

/**
 * The local inference service manager (B9.1).
 *
 * The reply path must never wait for a model to load, so starting a server
 * returns immediately; these cases check that the background start ends in
 * "running", that one persona replaces the previous server, that a failed
 * child is reported as failed, and that no adapter means no server.
 */

function fakeChild(): ChildProcess & { kill: ReturnType<typeof vi.fn> } {
  const child = new EventEmitter() as unknown as ChildProcess & { kill: ReturnType<typeof vi.fn> };
  Object.assign(child, {
    stdout: new EventEmitter(),
    stderr: new EventEmitter(),
    kill: vi.fn(() => true),
  });
  return child;
}

async function waitFor(predicate: () => boolean, timeoutMs = 2_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("condition was not met in time");
}

describe("the adapter server manager", () => {
  it("starts the server in the background and reports the running URL", async () => {
    resetAdapterServerManager();
    const child = fakeChild();
    const spawnServer = vi.fn(() => child);
    const status = startAdapterServer(7, {
      findPort: async () => 19_001,
      spawnServer,
      healthCheck: async () => true,
      buildCommand: (_personaId, port) => ({
        command: "/runtime/python",
        args: ["serve_peft.py"],
        env: {},
        url: `http://127.0.0.1:${port}/v1`,
      }),
      now: () => new Date("2026-11-29T00:00:00.000Z"),
    });
    expect(status.state).toBe("starting");
    await waitFor(() => adapterServerStatus(7).state === "running");
    expect(adapterServerUrlForPersona(7)).toBe("http://127.0.0.1:19001/v1");
    expect(adapterServerStatus(7)).toMatchObject({
      state: "running",
      personaId: 7,
      url: "http://127.0.0.1:19001/v1",
      startedAt: "2026-11-29T00:00:00.000Z",
    });
    expect(spawnServer).toHaveBeenCalledTimes(1);
    stopAdapterServer();
    expect(adapterServerStatus().state).toBe("stopped");
  });

  it("joins an in-flight start instead of spawning twice", async () => {
    resetAdapterServerManager();
    const spawnServer = vi.fn(() => fakeChild());
    const deps = {
      findPort: async () => 19_002,
      spawnServer,
      healthCheck: async () => true,
      buildCommand: (_personaId: number, port: number) => ({
        command: "/runtime/python",
        args: ["serve_peft.py"],
        env: {},
        url: `http://127.0.0.1:${port}/v1`,
      }),
    };
    startAdapterServer(7, deps);
    startAdapterServer(7, deps);
    await waitFor(() => adapterServerStatus(7).state === "running");
    expect(spawnServer).toHaveBeenCalledTimes(1);
    stopAdapterServer();
  });

  it("replaces the previous persona's server", async () => {
    resetAdapterServerManager();
    const first = fakeChild();
    const second = fakeChild();
    const children = [first, second];
    let spawned = 0;
    const deps = {
      findPort: async () => 19_003 + spawned,
      spawnServer: () => children[spawned++]!,
      healthCheck: async () => true,
      buildCommand: (_personaId: number, port: number) => ({
        command: "/runtime/python",
        args: ["serve_peft.py"],
        env: {},
        url: `http://127.0.0.1:${port}/v1`,
      }),
    };
    startAdapterServer(7, deps);
    await waitFor(() => adapterServerStatus(7).state === "running");
    startAdapterServer(8, deps);
    await waitFor(() => adapterServerStatus(8).state === "running");
    expect(first.kill).toHaveBeenCalled();
    expect(adapterServerStatus(7).state).toBe("stopped");
    stopAdapterServer();
  });

  it("reports a failed start when there is no trained adapter", async () => {
    resetAdapterServerManager();
    startAdapterServer(9, {
      findPort: async () => 19_004,
      healthCheck: async () => true,
      buildCommand: () => null,
    });
    await waitFor(() => adapterServerStatus(9).state === "failed");
    expect(adapterServerStatus(9).error).toContain("No trained adapter");
  });

  it("reports a failure when the child exits before becoming healthy", async () => {
    resetAdapterServerManager();
    const child = fakeChild();
    startAdapterServer(7, {
      findPort: async () => 19_005,
      spawnServer: () => child,
      healthCheck: async () => false,
      buildCommand: (_personaId, port) => ({
        command: "/runtime/python",
        args: ["serve_peft.py"],
        env: {},
        url: `http://127.0.0.1:${port}/v1`,
      }),
    });
    await waitFor(() => adapterServerStatus(7).state === "starting");
    child.emit("exit", 2);
    await waitFor(() => adapterServerStatus(7).state === "failed");
    expect(adapterServerStatus(7).error).toContain("exited with code 2");
  });
});

describe("the health check", () => {
  const servers: Server[] = [];
  afterEach(async () => {
    while (servers.length) {
      const server = servers.pop()!;
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  function start(routes: Record<string, number>): Promise<string> {
    return new Promise((resolve) => {
      const server = createServer((request, response) => {
        const status = routes[request.url ?? "/"] ?? 404;
        response.writeHead(status, { "content-type": "application/json" }).end("{}");
      });
      servers.push(server);
      server.listen(0, "127.0.0.1", () => {
        const address = server.address();
        if (!address || typeof address === "string") throw new Error("no address");
        resolve(`http://127.0.0.1:${address.port}/v1`);
      });
    });
  }

  it("accepts our PEFT server's root /health", async () => {
    const url = await start({ "/health": 200 });
    expect(await defaultAdapterServerHealthCheck(url)).toBe(true);
  });

  it("also accepts the MLX server's OpenAI model list", async () => {
    // mlx_lm.server has no /health but answers /v1/models.
    const url = await start({ "/v1/models": 200 });
    expect(await defaultAdapterServerHealthCheck(url)).toBe(true);
  });

  it("reports a server that is not answering as not ready", async () => {
    const url = await start({});
    expect(await defaultAdapterServerHealthCheck(url)).toBe(false);
  });
});
