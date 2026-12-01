import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The synthesis entry point.
 *
 * The engines are replaced by stubs: what these tests pin is the gating
 * (voice-notes layer, mode, consent, status) and the fallback contract —
 * a configured clone either produces the cloned audio or throws, never a
 * silent neutral voice. The cache is checked too: a repeated sentence
 * must not pay for a second synthesis.
 */

const state = vi.hoisted(() => ({ uploadRoot: "" }));

vi.mock("../_core/env", () => ({
  get ENV() {
    return { uploadDir: state.uploadRoot, dataRoot: "" };
  },
}));

const listMedia = vi.fn();
const prepareReferenceAudio = vi.fn();
const resolveVoiceApiKey = vi.fn();
const synthesizeCloud = vi.fn();
const synthesizeLocal = vi.fn();
const resolveVoiceRuntime = vi.fn();
const voiceModelDir = vi.fn();
const readVoiceModel = vi.fn();
const hasFfmpeg = vi.fn(async () => false);

vi.mock("../db", () => ({
  listMedia: (...args: unknown[]) => listMedia(...args),
}));

vi.mock("./references", () => ({
  prepareReferenceAudio: (...args: unknown[]) => prepareReferenceAudio(...args),
}));

vi.mock("./cloud/credentials", () => ({
  resolveVoiceApiKey: (...args: unknown[]) => resolveVoiceApiKey(...args),
}));

vi.mock("./cloud/minimax", async (importOriginal) => {
  const original = await importOriginal<typeof import("./cloud/minimax")>();
  return {
    ...original,
    synthesize: (...args: unknown[]) => synthesizeCloud(...args),
  };
});

vi.mock("./local/server-manager", () => ({
  synthesizeLocalVoice: (...args: unknown[]) => synthesizeLocal(...args),
}));

vi.mock("./local/runtime", () => ({
  resolveVoiceRuntime: (...args: unknown[]) => resolveVoiceRuntime(...args),
  voiceModelDir: (...args: unknown[]) => voiceModelDir(...args),
  readVoiceModel: (...args: unknown[]) => readVoiceModel(...args),
}));

vi.mock("../_core/ffmpeg", () => ({
  hasFfmpeg: () => hasFfmpeg(),
}));

const cloudSettings = {
  mode: "cloud" as const,
  consentVersion: 1,
  consentAt: "2026-12-01T00:00:00.000Z",
  cloud: { voiceId: "voice_12345678", source: "external" as const, status: "ready" as const },
};

const localSettings = {
  mode: "local" as const,
  consentVersion: 1,
  consentAt: "2026-12-01T00:00:00.000Z",
  reference: { mediaIds: [11], seconds: 12 },
  local: { engine: "qwen3-tts-0.6b" as const, status: "ready" as const },
};

function baseInput(overrides: Record<string, unknown> = {}) {
  return {
    userId: 1,
    personaId: 5,
    settings: { layers: { voiceNotes: true }, voiceClone: cloudSettings } as never,
    voiceNotesOn: true,
    text: "今天天气不错。",
    ...overrides,
  };
}

let synth: typeof import("./synth");
let uploadRoot = "";

beforeEach(async () => {
  vi.clearAllMocks();
  uploadRoot = await mkdtemp(path.join(tmpdir(), "mirrai-voice-synth-"));
  state.uploadRoot = uploadRoot;
  synth = await import("./synth");

  resolveVoiceApiKey.mockResolvedValue({
    apiKey: "sk-test",
    baseUrl: "https://api.minimaxi.com/v1",
  });
  synthesizeCloud.mockResolvedValue({ audio: Buffer.from("mp3-bytes") });
  listMedia.mockResolvedValue([
    {
      id: 11,
      transcript: "今天天气不错。",
      kind: "voice",
      fromThem: true,
      durationSec: 12,
      fileKey: "personas/1/5/imports/1/a.mp3",
    },
  ]);
  prepareReferenceAudio.mockResolvedValue({
    files: [{ path: "/tmp/ref-0.wav", mediaId: 11, seconds: 12, sha256: "a".repeat(64) }],
    totalSeconds: 12,
    refsSha256: "b".repeat(64),
  });
  synthesizeLocal.mockResolvedValue({ wav: Buffer.from("wav-bytes"), sampleRate: 24000 });
  resolveVoiceRuntime.mockReturnValue({ root: "/runtime", python: "/runtime/python", bridge: "/runtime/qwen_tts_bridge.py", development: false, manifest: null });
  voiceModelDir.mockReturnValue("/models/qwen");
  readVoiceModel.mockReturnValue({ downloaded: true, bytes: 100, missing: [], dir: "/models/qwen" });
});

afterEach(async () => {
  await rm(uploadRoot, { recursive: true, force: true });
});

describe("gating", () => {
  it("does nothing when the voice-notes layer is off", async () => {
    await expect(
      synth.synthesizeVoiceClone(baseInput({ voiceNotesOn: false })),
    ).rejects.toMatchObject({ reason: "not-effective" });
    expect(synthesizeCloud).not.toHaveBeenCalled();
  });

  it("does nothing when the mode is off", async () => {
    await expect(
      synth.synthesizeVoiceClone(
        baseInput({ settings: { layers: { voiceNotes: true }, voiceClone: { mode: "off" } } }),
      ),
    ).rejects.toMatchObject({ reason: "not-effective" });
  });

  it("does nothing when the consent version is stale", async () => {
    await expect(
      synth.synthesizeVoiceClone(
        baseInput({
          settings: {
            layers: { voiceNotes: true },
            voiceClone: { ...cloudSettings, consentVersion: 0 },
          },
        }),
      ),
    ).rejects.toMatchObject({ reason: "not-effective" });
  });
});

describe("cloud", () => {
  it("synthesises and caches the sentence under the user's tts directory", async () => {
    const first = await synth.synthesizeVoiceClone(baseInput());
    const second = await synth.synthesizeVoiceClone(baseInput());

    expect(first.mode).toBe("cloud");
    expect(first.url).toMatch(new RegExp(`^/uploads/tts/1/[0-9a-f]{32}\\.mp3$`));
    expect(second.url).toBe(first.url);
    expect(synthesizeCloud).toHaveBeenCalledTimes(1);
    const stored = await readFile(path.join(uploadRoot, "tts", "1", path.basename(first.url)));
    expect(stored.toString()).toBe("mp3-bytes");
    expect(synthesizeCloud.mock.calls[0][0]).toMatchObject({
      apiKey: "sk-test",
      voiceId: "voice_12345678",
      text: "今天天气不错。",
    });
  });

  it("refuses when no key is saved", async () => {
    resolveVoiceApiKey.mockResolvedValue(null);
    await expect(synth.synthesizeVoiceClone(baseInput())).rejects.toMatchObject({
      reason: "cloud-unavailable",
    });
  });

  it("reports a provider failure without falling back silently", async () => {
    synthesizeCloud.mockRejectedValue(new Error("quota"));
    await expect(synth.synthesizeVoiceClone(baseInput())).rejects.toMatchObject({
      reason: "cloud-error",
    });
  });
});

describe("local", () => {
  it("prepares the references, synthesises and stores a wav without ffmpeg", async () => {
    const result = await synth.synthesizeVoiceClone(
      baseInput({ settings: { layers: { voiceNotes: true }, voiceClone: localSettings } }),
    );

    expect(result.mode).toBe("local");
    expect(result.url).toMatch(/\.wav$/);
    expect(synthesizeLocal).toHaveBeenCalledWith(
      expect.objectContaining({
        text: "今天天气不错。",
        refText: "今天天气不错。",
        refs: ["/tmp/ref-0.wav"],
      }),
    );
    const stored = await readFile(path.join(uploadRoot, "tts", "1", path.basename(result.url)));
    expect(stored.toString()).toBe("wav-bytes");
  });

  it("refuses when the runtime is absent", async () => {
    resolveVoiceRuntime.mockReturnValue(null);
    await expect(
      synth.synthesizeVoiceClone(
        baseInput({ settings: { layers: { voiceNotes: true }, voiceClone: localSettings } }),
      ),
    ).rejects.toMatchObject({ reason: "local-unavailable" });
  });

  it("refuses when the model is not downloaded", async () => {
    readVoiceModel.mockReturnValue({ downloaded: false, bytes: null, missing: ["model.safetensors"], dir: "/models/qwen" });
    await expect(
      synth.synthesizeVoiceClone(
        baseInput({ settings: { layers: { voiceNotes: true }, voiceClone: localSettings } }),
      ),
    ).rejects.toMatchObject({ reason: "local-unavailable" });
  });

  it("reports a worker failure as local-error", async () => {
    synthesizeLocal.mockRejectedValue(new Error("worker stopped"));
    await expect(
      synth.synthesizeVoiceClone(
        baseInput({ settings: { layers: { voiceNotes: true }, voiceClone: localSettings } }),
      ),
    ).rejects.toMatchObject({ reason: "local-error" });
  });
});
