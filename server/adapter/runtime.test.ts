import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  ADAPTER_RUNTIME_ENV,
  adapterRuntimeEnvironment,
  adapterScriptsDirectory,
  readAdapterRuntime,
  resolveAdapterRuntime,
} from "./runtime";

/**
 * The bundled adapter runtime (B9.1).
 *
 * A release carries a standalone Python plus the CPU training packages in
 * `adapter-runtime/`. These cases pin the read side: a missing manifest or a
 * manifest that points outside the runtime is "no runtime", the GPU layer
 * wins over the base layer on `PYTHONPATH`, and a development checkout without
 * a runtime still finds the scripts.
 */

const roots: string[] = [];
function tempDir(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), "mirrai-runtime-"));
  roots.push(dir);
  return dir;
}
afterEach(() => {
  while (roots.length) rmSync(roots.pop()!, { recursive: true, force: true });
});

function makeRuntime(overrides: Record<string, unknown> = {}): string {
  const root = tempDir();
  mkdirSync(path.join(root, "python", "bin"), { recursive: true });
  mkdirSync(path.join(root, "site"), { recursive: true });
  writeFileSync(path.join(root, "python", "bin", "python3"), "");
  writeFileSync(
    path.join(root, "runtime.json"),
    JSON.stringify({
      version: 1,
      platform: "win32-x64",
      pythonRelPath: "python/bin/python3",
      siteDir: "site",
      accelSiteDir: "site-gpu",
      packages: { torch: "2.9.1", transformers: "5.24.1" },
      builtAt: "2026-11-29T00:00:00.000Z",
      ...overrides,
    }),
  );
  return root;
}

describe("readAdapterRuntime", () => {
  it("reads a valid runtime and resolves its absolute paths", () => {
    const root = makeRuntime();
    const runtime = readAdapterRuntime(root);
    expect(runtime).not.toBeNull();
    expect(runtime!.root).toBe(path.resolve(root));
    expect(runtime!.python).toBe(path.join(path.resolve(root), "python", "bin", "python3"));
    expect(runtime!.siteDirs).toEqual([path.join(path.resolve(root), "site")]);
    expect(runtime!.manifest.packages?.torch).toBe("2.9.1");
  });

  it("reads a missing or corrupt manifest as no runtime", () => {
    const empty = tempDir();
    expect(readAdapterRuntime(empty)).toBeNull();
    const root = makeRuntime();
    writeFileSync(path.join(root, "runtime.json"), "{not json");
    expect(readAdapterRuntime(root)).toBeNull();
    writeFileSync(path.join(root, "runtime.json"), JSON.stringify({ version: 2 }));
    expect(readAdapterRuntime(root)).toBeNull();
  });

  it("refuses a manifest that points outside its own directory", () => {
    const root = makeRuntime({ pythonRelPath: "../../outside/python" });
    expect(readAdapterRuntime(root)).toBeNull();
    const absolute = makeRuntime({ siteDir: "/etc" });
    expect(readAdapterRuntime(absolute)).toBeNull();
  });

  it("does not use a manifest whose interpreter is missing", () => {
    const root = makeRuntime({ pythonRelPath: "python/bin/missing" });
    expect(readAdapterRuntime(root)).toBeNull();
  });

  it("puts the GPU layer before the base layer when it exists", () => {
    const root = makeRuntime();
    mkdirSync(path.join(root, "site-gpu"), { recursive: true });
    const runtime = readAdapterRuntime(root)!;
    expect(runtime.siteDirs).toEqual([
      path.join(path.resolve(root), "site-gpu"),
      path.join(path.resolve(root), "site"),
    ]);
  });
});

describe("resolveAdapterRuntime", () => {
  it("uses the launcher's variable first", () => {
    const root = makeRuntime();
    const runtime = resolveAdapterRuntime({
      env: { [ADAPTER_RUNTIME_ENV]: root },
      cwd: "/nope",
    });
    expect(runtime?.root).toBe(path.resolve(root));
  });

  it("looks for adapter-runtime next to the working directory too", () => {
    const parent = tempDir();
    const root = path.join(parent, "adapter-runtime");
    mkdirSync(root, { recursive: true });
    mkdirSync(path.join(root, "python", "bin"), { recursive: true });
    writeFileSync(path.join(root, "python", "bin", "python3"), "");
    writeFileSync(
      path.join(root, "runtime.json"),
      JSON.stringify({
        version: 1,
        platform: "darwin-arm64",
        pythonRelPath: "python/bin/python3",
        siteDir: "site",
      }),
    );
    expect(resolveAdapterRuntime({ env: {}, cwd: parent })?.root).toBe(path.resolve(root));
  });

  it("returns null when there is no runtime", () => {
    expect(resolveAdapterRuntime({ env: {}, cwd: tempDir() })).toBeNull();
  });
});

describe("the runtime environment", () => {
  it("sets PYTHONPATH with the accelerator layer first and keeps telemetry off", () => {
    const root = makeRuntime();
    mkdirSync(path.join(root, "site-gpu"), { recursive: true });
    const runtime = readAdapterRuntime(root)!;
    const env = adapterRuntimeEnvironment(runtime);
    expect(env.PYTHONPATH!.split(path.delimiter)).toEqual([
      path.join(path.resolve(root), "site-gpu"),
      path.join(path.resolve(root), "site"),
    ]);
    expect(env[ADAPTER_RUNTIME_ENV]).toBe(path.resolve(root));
    expect(env.PYTHONDONTWRITEBYTECODE).toBe("1");
    expect(env.HF_HUB_DISABLE_TELEMETRY).toBe("1");
  });
});

describe("adapterScriptsDirectory", () => {
  it("prefers the bundled scripts and falls back to the checkout", () => {
    const root = makeRuntime();
    mkdirSync(path.join(root, "scripts"), { recursive: true });
    expect(adapterScriptsDirectory({ env: { [ADAPTER_RUNTIME_ENV]: root }, cwd: "/nope" }))
      .toBe(path.join(path.resolve(root), "scripts"));
    expect(adapterScriptsDirectory({ env: {}, cwd: "/repo" }))
      .toBe(path.resolve("/repo", "scripts", "adapter"));
  });
});
