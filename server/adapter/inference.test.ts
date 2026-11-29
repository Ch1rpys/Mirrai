import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  ADAPTER_INFERENCE_ENV,
  ADAPTER_SERVER_URL_ENV,
  DEFAULT_ADAPTER_SERVER_URL,
  adapterInferenceSwitch,
  adapterServerCommand,
  adapterServerPort,
  describeAdapterInference,
  resolveAdapterAvailability,
  resolveAdapterInference,
  type AdapterInference,
} from "./inference";
import { adapterDirectory, fileSha256, writeAdapterManifest } from "./manifest";
import type { AdapterManifest } from "./types";

/**
 * Loading a trained adapter for inference (B9.1).
 *
 * The interesting cases are the ones the switch has to get right before it
 * can be trusted: off by default, never pointing off this machine, and a
 * manifest whose weights no longer match treated as "no adapter" rather than
 * asked to serve.
 */

const roots: string[] = [];

function tempRoot(): string {
  const root = mkdtempSync(path.join(os.tmpdir(), "mirrai-adapter-inference-"));
  roots.push(root);
  return root;
}

function writeAdapter(
  dataRoot: string,
  personaId = 7,
  options: { engine?: "mlx" | "peft" | "llama.cpp"; baseModel?: string; artifact?: string } = {},
): AdapterManifest {
  const engine = options.engine ?? "mlx";
  const artifact = options.artifact
    ?? (engine === "mlx" ? "adapters.safetensors" : engine === "peft" ? "adapter_model.safetensors" : "adapter.gguf");
  const directory = adapterDirectory(personaId, dataRoot);
  mkdirSync(directory, { recursive: true });
  writeFileSync(path.join(directory, artifact), "fake weights");
  const hash = fileSha256(path.join(directory, artifact));
  if (!hash) throw new Error("the test weight file was not written");
  const manifest: AdapterManifest = {
    version: 1,
    personaId,
    engine,
    baseModel: options.baseModel ?? "/models/instruct-7b",
    datasetSha256: "a".repeat(64),
    examples: 120,
    preferences: 3,
    artifacts: [{ name: artifact, sha256: hash, bytes: 12 }],
    trainedAt: "2026-11-28T00:00:00.000Z",
  };
  writeAdapterManifest(manifest, dataRoot);
  return manifest;
}

afterEach(() => {
  while (roots.length) {
    const root = roots.pop()!;
    rmSync(root, { recursive: true, force: true });
  }
});

describe("adapterInferenceSwitch", () => {
  it("is off by default and for anything that is not the literal on", () => {
    expect(adapterInferenceSwitch({})).toEqual({ enabled: false, serverUrl: null, reason: "off" });
    for (const value of ["", "off", "true", "1", "ON", "on ", "yes"]) {
      const settings = adapterInferenceSwitch({ [ADAPTER_INFERENCE_ENV]: value });
      if (value === "on ") {
        // Surrounding whitespace is tolerated; the word is still `on`.
        expect(settings.enabled).toBe(true);
        continue;
      }
      expect(settings.enabled, `value ${JSON.stringify(value)}`).toBe(false);
    }
  });

  it("defaults to the loopback service and strips the trailing slash", () => {
    expect(adapterInferenceSwitch({ [ADAPTER_INFERENCE_ENV]: "on" })).toEqual({
      enabled: true,
      serverUrl: DEFAULT_ADAPTER_SERVER_URL,
      reason: "on",
    });
    expect(adapterInferenceSwitch({
      [ADAPTER_INFERENCE_ENV]: "on",
      [ADAPTER_SERVER_URL_ENV]: "http://127.0.0.1:9000/v1/",
    })).toEqual({ enabled: true, serverUrl: "http://127.0.0.1:9000/v1", reason: "on" });
    expect(adapterInferenceSwitch({
      [ADAPTER_INFERENCE_ENV]: "on",
      [ADAPTER_SERVER_URL_ENV]: "http://localhost:8080/v1",
    })).toMatchObject({ enabled: true, reason: "on" });
    expect(adapterInferenceSwitch({
      [ADAPTER_INFERENCE_ENV]: "on",
      [ADAPTER_SERVER_URL_ENV]: "https://[::1]:8443/v1",
    })).toMatchObject({ enabled: true, reason: "on" });
  });

  it("refuses a bad or remote address instead of quietly sending the turn out", () => {
    expect(adapterInferenceSwitch({
      [ADAPTER_INFERENCE_ENV]: "on",
      [ADAPTER_SERVER_URL_ENV]: "not a url",
    })).toEqual({ enabled: true, serverUrl: null, reason: "invalid-server-url" });
    expect(adapterInferenceSwitch({
      [ADAPTER_INFERENCE_ENV]: "on",
      [ADAPTER_SERVER_URL_ENV]: "ftp://127.0.0.1:8080/v1",
    })).toEqual({ enabled: true, serverUrl: null, reason: "invalid-server-url" });
    expect(adapterInferenceSwitch({
      [ADAPTER_INFERENCE_ENV]: "on",
      [ADAPTER_SERVER_URL_ENV]: "http://192.168.1.5:8080/v1",
    })).toEqual({ enabled: true, serverUrl: null, reason: "remote-server-not-allowed" });
    expect(adapterInferenceSwitch({
      [ADAPTER_INFERENCE_ENV]: "on",
      [ADAPTER_SERVER_URL_ENV]: "https://example.com/v1",
    })).toEqual({ enabled: true, serverUrl: null, reason: "remote-server-not-allowed" });
  });
});

describe("resolveAdapterInference", () => {
  it("is off without reading a manifest", () => {
    let asked = 0;
    const resolved = resolveAdapterInference(7, {
      env: {},
      dataRoot: "/nonexistent",
      status: () => {
        asked += 1;
        return { state: "not-trained" };
      },
    });
    expect(resolved).toEqual({ available: false, reason: "off" });
    expect(asked).toBe(0);
  });

  it("says no adapter before any training", () => {
    const dataRoot = tempRoot();
    const resolved = resolveAdapterInference(7, {
      env: { [ADAPTER_INFERENCE_ENV]: "on" },
      dataRoot,
    });
    expect(resolved).toEqual({ available: false, reason: "no-adapter" });
  });

  it("loads a verified manifest and names the adapter directory", () => {
    const dataRoot = tempRoot();
    const manifest = writeAdapter(dataRoot);
    const resolved = resolveAdapterInference(7, {
      env: { [ADAPTER_INFERENCE_ENV]: "on" },
      dataRoot,
    });
    expect(resolved.available).toBe(true);
    if (!resolved.available) return;
    expect(resolved.engine).toBe("mlx");
    expect(resolved.baseModel).toBe("/models/instruct-7b");
    expect(resolved.adapterPath).toBe(adapterDirectory(7, dataRoot));
    expect(resolved.serverUrl).toBe(DEFAULT_ADAPTER_SERVER_URL);
    expect(resolved.modelName).toBe("default_model");
    expect(resolved.manifest).toEqual(manifest);
  });

  it("treats changed weights as no adapter, not as an error to serve", () => {
    const dataRoot = tempRoot();
    writeAdapter(dataRoot);
    writeFileSync(path.join(adapterDirectory(7, dataRoot), "adapters.safetensors"), "tampered");
    expect(resolveAdapterInference(7, {
      env: { [ADAPTER_INFERENCE_ENV]: "on" },
      dataRoot,
    })).toEqual({ available: false, reason: "invalid-adapter" });
  });

  it("carries the address problem through when the switch is on", () => {
    const dataRoot = tempRoot();
    writeAdapter(dataRoot);
    expect(resolveAdapterInference(7, {
      env: { [ADAPTER_INFERENCE_ENV]: "on", [ADAPTER_SERVER_URL_ENV]: "http://example.com/v1" },
      dataRoot,
    })).toEqual({ available: false, reason: "remote-server-not-allowed" });
  });

  it("prints the command that loads the adapter into the local service", () => {
    const dataRoot = tempRoot();
    writeAdapter(dataRoot);
    const resolved = resolveAdapterInference(7, {
      env: { [ADAPTER_INFERENCE_ENV]: "on" },
      dataRoot,
    }) as Extract<AdapterInference, { available: true }>;
    expect(adapterServerPort(resolved)).toBe(8080);
    expect(adapterServerCommand(resolved, { python: "/venv/bin/python" })).toEqual([
      "/venv/bin/python",
      "-m",
      "mlx_lm.server",
      "--model",
      "/models/instruct-7b",
      "--adapter-path",
      adapterDirectory(7, dataRoot),
      "--host",
      "127.0.0.1",
      "--port",
      "8080",
    ]);
  });

  it("starts the bundled PEFT server for that engine", () => {
    const dataRoot = tempRoot();
    writeAdapter(dataRoot, 7, { engine: "peft" });
    const resolved = resolveAdapterInference(7, {
      env: { [ADAPTER_INFERENCE_ENV]: "on", [ADAPTER_SERVER_URL_ENV]: "http://127.0.0.1:8091/v1" },
      dataRoot,
    }) as Extract<AdapterInference, { available: true }>;
    expect(resolved.engine).toBe("peft");
    const command = adapterServerCommand(resolved, {
      python: "/runtime/python/python.exe",
      scriptsDir: "/runtime/scripts",
    });
    expect(command[0]).toBe("/runtime/python/python.exe");
    expect(command[1]).toBe("/runtime/scripts/serve_peft.py");
    expect(command).toContain("--model");
    expect(command).toContain("--adapter");
    expect(command).toContain(adapterDirectory(7, dataRoot));
    expect(adapterServerPort(resolved)).toBe(8091);
  });

  it("uses the llama.cpp server command for that engine", () => {
    const dataRoot = tempRoot();
    writeAdapter(dataRoot, 7, { engine: "llama.cpp" });
    const resolved = resolveAdapterInference(7, {
      env: { [ADAPTER_INFERENCE_ENV]: "on", [ADAPTER_SERVER_URL_ENV]: "http://127.0.0.1:8090/v1" },
      dataRoot,
    }) as Extract<AdapterInference, { available: true }>;
    const command = adapterServerCommand(resolved);
    expect(command[0]).toBe("llama-server");
    expect(command).toContain("--lora");
    expect(command).toContain(path.join(adapterDirectory(7, dataRoot), "adapter.gguf"));
    expect(adapterServerPort(resolved)).toBe(8090);
  });
});

describe("describeAdapterInference", () => {
  it("says why it is off, in both languages, for the CLI", () => {
    expect(describeAdapterInference({ available: false, reason: "off" })).toEqual(
      expect.objectContaining({ zh: expect.stringContaining("默认"), en: expect.stringContaining("default") }),
    );
    expect(describeAdapterInference({ available: false, reason: "no-adapter" }).zh).toContain("没有训练过");
    expect(describeAdapterInference({ available: false, reason: "invalid-adapter" }).zh).toContain("校验失败");
    expect(describeAdapterInference({ available: false, reason: "remote-server-not-allowed" }).en).toContain("loopback");
  });

  it("names the model and the service when it is on, in both languages", () => {
    const dataRoot = tempRoot();
    writeAdapter(dataRoot);
    const resolved = resolveAdapterInference(7, {
      env: { [ADAPTER_INFERENCE_ENV]: "on" },
      dataRoot,
    });
    const line = describeAdapterInference(resolved);
    expect(line.zh).toContain("/models/instruct-7b");
    expect(line.en).toContain("/models/instruct-7b");
    expect(line.en).toContain("127.0.0.1");
  });
});

describe("resolveAdapterAvailability", () => {
  it("finds a verified adapter even while the replace-mode switch is off", () => {
    // The voice-reference mode has its own switch; availability must not
    // depend on the replace switch.
    const dataRoot = tempRoot();
    writeAdapter(dataRoot);
    const resolved = resolveAdapterAvailability(7, {
      env: {},
      dataRoot,
    });
    expect(resolved.available).toBe(true);
    if (!resolved.available) return;
    expect(resolved.serverUrl).toBe(DEFAULT_ADAPTER_SERVER_URL);
    expect(resolved.baseModel).toBe("/models/instruct-7b");
  });

  it("still refuses a remote or bad address", () => {
    const dataRoot = tempRoot();
    writeAdapter(dataRoot);
    expect(resolveAdapterAvailability(7, {
      env: { [ADAPTER_SERVER_URL_ENV]: "http://192.168.1.5:8080/v1" },
      dataRoot,
    })).toEqual({ available: false, reason: "remote-server-not-allowed" });
    expect(resolveAdapterAvailability(7, {
      env: { [ADAPTER_SERVER_URL_ENV]: "nope" },
      dataRoot,
    })).toEqual({ available: false, reason: "invalid-server-url" });
  });

  it("reports a missing or broken adapter as unavailable", () => {
    const dataRoot = tempRoot();
    expect(resolveAdapterAvailability(7, { env: {}, dataRoot })).toEqual({
      available: false,
      reason: "no-adapter",
    });
    writeAdapter(dataRoot);
    writeFileSync(path.join(adapterDirectory(7, dataRoot), "adapters.safetensors"), "tampered");
    expect(resolveAdapterAvailability(7, { env: {}, dataRoot })).toEqual({
      available: false,
      reason: "invalid-adapter",
    });
  });
});
