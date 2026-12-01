import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  VOICE_MODEL_DIR_ENV,
  VOICE_PYTHON_ENV,
  VOICE_RUNTIME_ENV,
  readVoiceModel,
  readVoiceRuntime,
  resolveVoiceRuntime,
  voiceModelDir,
  voiceRuntimeSearchPaths,
} from "./runtime";

const tempDirs: string[] = [];

async function tempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

async function runtimeFixture(): Promise<{
  root: string;
  python: string;
  bridge: string;
  base: string;
}> {
  const base = await tempDir("mirrai-voice-runtime-");
  const root = path.join(base, "voice-runtime");
  await mkdir(root, { recursive: true });
  const python = path.join(root, "python", "bin", "python3");
  const bridge = path.join(root, "qwen_tts_bridge.py");
  await mkdir(path.dirname(python), { recursive: true });
  await writeFile(python, "");
  await writeFile(bridge, "");
  await writeFile(
    path.join(root, "runtime.json"),
    JSON.stringify({
      version: 1,
      platform: process.platform,
      pythonRelPath: "python/bin/python3",
      packages: { "qwen-tts": "1.0.0" },
      builtAt: "2026-12-01T00:00:00.000Z",
    }),
  );
  return { root, python, bridge, base };
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("readVoiceRuntime", () => {
  it("reads a complete runtime", async () => {
    const { root, python, bridge } = await runtimeFixture();
    const runtime = readVoiceRuntime(root);
    expect(runtime).toMatchObject({ root, python, bridge, development: false });
    expect(runtime?.manifest?.pythonRelPath).toBe("python/bin/python3");
  });

  it("refuses a missing or corrupt manifest", async () => {
    const root = await tempDir("mirrai-voice-bad-");
    expect(readVoiceRuntime(root)).toBeNull();
    await writeFile(path.join(root, "runtime.json"), "{not json");
    expect(readVoiceRuntime(root)).toBeNull();
  });

  it("refuses a manifest that points outside its own directory", async () => {
    const root = await tempDir("mirrai-voice-escape-");
    await writeFile(
      path.join(root, "runtime.json"),
      JSON.stringify({ version: 1, platform: "darwin", pythonRelPath: "../../bin/python" }),
    );
    expect(readVoiceRuntime(root)).toBeNull();
  });

  it("refuses a runtime whose bridge is missing", async () => {
    const { root } = await runtimeFixture();
    await rm(path.join(root, "qwen_tts_bridge.py"));
    expect(readVoiceRuntime(root)).toBeNull();
  });
});

describe("resolveVoiceRuntime", () => {
  it("prefers the first usable runtime in the search order", async () => {
    const first = await runtimeFixture();
    const second = await runtimeFixture();
    const env = { [VOICE_RUNTIME_ENV]: first.root } as NodeJS.ProcessEnv;
    const runtime = resolveVoiceRuntime({
      env,
      appRoot: second.base,
      cwd: second.base,
    });
    expect(runtime?.root).toBe(first.root);
  });

  it("skips a broken candidate and uses the next", async () => {
    const broken = await tempDir("mirrai-voice-broken-");
    const good = await runtimeFixture();
    const runtime = resolveVoiceRuntime({
      env: { [VOICE_RUNTIME_ENV]: broken } as NodeJS.ProcessEnv,
      appRoot: good.base,
      cwd: good.base,
    });
    expect(runtime?.root).toBe(good.root);
  });

  it("falls back to a development interpreter when no packaged runtime exists", async () => {
    const root = await tempDir("mirrai-voice-dev-");
    const python = path.join(root, "python");
    await writeFile(python, "");
    const runtime = resolveVoiceRuntime({
      env: { [VOICE_PYTHON_ENV]: python } as NodeJS.ProcessEnv,
      cwd: root,
    });
    expect(runtime?.development).toBe(true);
    expect(runtime?.python).toBe(python);
  });

  it("returns null when neither exists", async () => {
    const root = await tempDir("mirrai-voice-none-");
    expect(resolveVoiceRuntime({ env: {} as NodeJS.ProcessEnv, cwd: root })).toBeNull();
  });

  it("lists the same roots it searches, de-duplicated", async () => {
    const paths = voiceRuntimeSearchPaths({
      env: { [VOICE_RUNTIME_ENV]: "/tmp/x" } as NodeJS.ProcessEnv,
      cwd: "/tmp/x",
      appRoot: "/app",
      execPath: "/app/bin/node",
      dataRoot: "/data",
    });
    expect(paths[0]).toBe(path.resolve("/tmp/x"));
    expect(paths).toContain(path.resolve("/app/voice-runtime"));
    expect(new Set(paths).size).toBe(paths.length);
  });
});

describe("voiceModelDir / readVoiceModel", () => {
  it("honours the explicit model directory", () => {
    const dir = "/tmp/voice-model";
    expect(
      voiceModelDir({ env: { [VOICE_MODEL_DIR_ENV]: dir } as NodeJS.ProcessEnv }),
    ).toBe(path.resolve(dir));
  });

  it("defaults under the data root", () => {
    expect(voiceModelDir({ env: {} as NodeJS.ProcessEnv, dataRoot: "/data" })).toBe(
      path.join(path.resolve("/data"), "voice-models", "qwen3-tts-0.6b", "base"),
    );
  });

  it("reports missing weights and their names", async () => {
    const dir = await tempDir("mirrai-voice-model-");
    const info = readVoiceModel(dir);
    expect(info.downloaded).toBe(false);
    expect(info.missing).toEqual(["config.json", "model.safetensors"]);
  });

  it("reads a complete model directory", async () => {
    const dir = await tempDir("mirrai-voice-model-");
    await writeFile(path.join(dir, "config.json"), "{}");
    await writeFile(path.join(dir, "model.safetensors"), Buffer.alloc(16));
    const info = readVoiceModel(dir);
    expect(info.downloaded).toBe(true);
    expect(info.bytes).toBe(16);
  });
});
