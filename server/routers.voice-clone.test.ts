import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TrpcContext } from "./_core/context";
import { normalizePersonaSettings } from "@shared/persona-settings";

/**
 * The voice-clone routes.
 *
 * The engines are mocked; these tests pin what the router itself must
 * never let through: another account's persona, a mode without consent,
 * a cloud id that was never verified, and a reference selection that is
 * not usable.
 */

const getPersonaById = vi.fn();
const getPersonaSettings = vi.fn();
const setPersonaSettings = vi.fn();

const getVoiceProvider = vi.fn();
const saveVoiceProvider = vi.fn();
const clearVoiceProvider = vi.fn();
const resolveVoiceApiKey = vi.fn();

const getVoiceList = vi.fn();
const deleteVoice = vi.fn();
const synthesize = vi.fn();

const listVoiceReferences = vi.fn();
const prepareReferenceAudio = vi.fn();
const readReferenceUpload = vi.fn();
const saveReferenceUpload = vi.fn();
const deleteVoiceReferenceUploads = vi.fn();

const synthClone = vi.fn();
const localEngineStatus = vi.fn();

const workerStatus = vi.fn();
const resetVoiceWorker = vi.fn();
const startDownload = vi.fn();
const downloadStatus = vi.fn();
const resolveVoiceRuntime = vi.fn();
const voiceModelDir = vi.fn();
const readVoiceModel = vi.fn();

vi.mock("./db", () => ({
  getPersonaById: (...a: unknown[]) => getPersonaById(...a),
  getPersonaSettings: (...a: unknown[]) => getPersonaSettings(...a),
  setPersonaSettings: (...a: unknown[]) => setPersonaSettings(...a),
}));

vi.mock("./voice-clone/cloud/credentials", () => ({
  getVoiceProvider: (...a: unknown[]) => getVoiceProvider(...a),
  saveVoiceProvider: (...a: unknown[]) => saveVoiceProvider(...a),
  clearVoiceProvider: (...a: unknown[]) => clearVoiceProvider(...a),
  resolveVoiceApiKey: (...a: unknown[]) => resolveVoiceApiKey(...a),
}));

vi.mock("./voice-clone/cloud/minimax", async (importOriginal) => {
  const original = await importOriginal<typeof import("./voice-clone/cloud/minimax")>();
  return {
    ...original,
    getVoiceList: (...a: unknown[]) => getVoiceList(...a),
    deleteVoice: (...a: unknown[]) => deleteVoice(...a),
    synthesize: (...a: unknown[]) => synthesize(...a),
  };
});

vi.mock("./voice-clone/references", async (importOriginal) => {
  const original = await importOriginal<typeof import("./voice-clone/references")>();
  return {
    ...original,
    listVoiceReferences: (...a: unknown[]) => listVoiceReferences(...a),
    prepareReferenceAudio: (...a: unknown[]) => prepareReferenceAudio(...a),
    readReferenceUpload: (...a: unknown[]) => readReferenceUpload(...a),
    saveReferenceUpload: (...a: unknown[]) => saveReferenceUpload(...a),
    deleteVoiceReferenceUploads: (...a: unknown[]) => deleteVoiceReferenceUploads(...a),
  };
});

vi.mock("./voice-clone/synth", async (importOriginal) => {
  const original = await importOriginal<typeof import("./voice-clone/synth")>();
  return {
    ...original,
    synthesizeVoiceClone: (...a: unknown[]) => synthClone(...a),
    localEngineStatus: (...a: unknown[]) => localEngineStatus(...a),
  };
});

vi.mock("./voice-clone/local/server-manager", () => ({
  voiceWorkerStatus: (...a: unknown[]) => workerStatus(...a),
  resetVoiceWorker: (...a: unknown[]) => resetVoiceWorker(...a),
}));

vi.mock("./voice-clone/local/download", () => ({
  startVoiceModelDownload: (...a: unknown[]) => startDownload(...a),
  voiceModelDownloadStatus: (...a: unknown[]) => downloadStatus(...a),
}));

vi.mock("./voice-clone/local/runtime", () => ({
  resolveVoiceRuntime: (...a: unknown[]) => resolveVoiceRuntime(...a),
  voiceModelDir: (...a: unknown[]) => voiceModelDir(...a),
  readVoiceModel: (...a: unknown[]) => readVoiceModel(...a),
}));

import { appRouter } from "./routers";
import { VoiceReferenceError } from "./voice-clone/references";

function ctxFor(userId: number): TrpcContext {
  return {
    user: {
      id: userId,
      username: `user-${userId}`,
      passwordHash: null,
      openId: null,
      email: null,
      loginMethod: "local",
      role: "user",
      tokenVersion: 0,
      createdAt: new Date(),
      updatedAt: new Date(),
      lastSignedIn: new Date(),
      name: `User ${userId}`,
      timezone: null,
      locale: "zh",
    },
    req: {} as any,
    res: {} as any,
  } as unknown as TrpcContext;
}

function readySettings(overrides: Record<string, unknown> = {}) {
  return normalizePersonaSettings({
    layers: { voiceNotes: true },
    voiceClone: {
      mode: "local",
      consentVersion: 1,
      consentAt: "2026-12-01T00:00:00.000Z",
      reference: { mediaIds: [11], seconds: 12 },
      local: { engine: "qwen3-tts-0.6b", status: "ready" },
      ...overrides,
    },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  getPersonaById.mockResolvedValue({ id: 5, userId: 1, name: "小A" });
  getPersonaSettings.mockResolvedValue(normalizePersonaSettings(null));
  setPersonaSettings.mockResolvedValue(true);
  getVoiceProvider.mockResolvedValue({ configured: false, baseUrl: "https://api.minimaxi.com/v1" });
  resolveVoiceApiKey.mockResolvedValue({ apiKey: "sk", baseUrl: "https://api.minimaxi.com/v1" });
  getVoiceList.mockResolvedValue({ voiceIds: ["voice_12345678"] });
  listVoiceReferences.mockResolvedValue([]);
  prepareReferenceAudio.mockResolvedValue({
    files: [{ path: "/tmp/a.wav", mediaId: 11, seconds: 12, sha256: "a".repeat(64) }],
    totalSeconds: 12,
    refsSha256: "b".repeat(64),
  });
  localEngineStatus.mockReturnValue({ runtime: true, model: true, modelDir: "/m", runtimeRoot: "/r" });
  workerStatus.mockReturnValue({ state: "stopped", error: null, modelDir: null, startedAt: null, lastUsedAt: null });
  resolveVoiceRuntime.mockReturnValue({ root: "/r", python: "/r/python", bridge: "/r/bridge.py", development: false, manifest: null });
  voiceModelDir.mockReturnValue("/m");
  readVoiceModel.mockReturnValue({ downloaded: true, bytes: 100, missing: [], dir: "/m" });
  downloadStatus.mockReturnValue({ state: "idle", modelDir: "/m", error: null, startedAt: null, finishedAt: null });
});

describe("voiceClone.status", () => {
  it("does not read another account's persona", async () => {
    getPersonaById.mockResolvedValue(undefined);
    await expect(
      appRouter.createCaller(ctxFor(1)).voiceClone.status({ personaId: 99 }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("describes the local and cloud state", async () => {
    const status = await appRouter.createCaller(ctxFor(1)).voiceClone.status({ personaId: 5 });
    expect(status.mode).toBe("off");
    expect(status.local.runtime).toBe(true);
    expect(status.local.modelDownloaded).toBe(true);
    expect(status.cloud.configured).toBe(false);
  });
});

describe("voiceClone.setMode", () => {
  it("requires consent for local and cloud", async () => {
    getPersonaSettings.mockResolvedValue(
      normalizePersonaSettings({
        layers: { voiceNotes: true },
        voiceClone: { reference: { mediaIds: [11], seconds: 12 } },
      }),
    );
    await expect(
      appRouter.createCaller(ctxFor(1)).voiceClone.setMode({ personaId: 5, mode: "local" }),
    ).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    expect(setPersonaSettings).not.toHaveBeenCalled();
  });

  it("refuses local without a ready reference", async () => {
    await expect(
      appRouter
        .createCaller(ctxFor(1))
        .voiceClone.setMode({ personaId: 5, mode: "local", consentVersion: 1 }),
    ).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
  });

  it("turns the clone off without consent", async () => {
    getPersonaSettings.mockResolvedValue(readySettings());
    const caller = appRouter.createCaller(ctxFor(1));
    await expect(caller.voiceClone.setMode({ personaId: 5, mode: "off" })).resolves.toEqual({
      mode: "off",
    });
    expect(setPersonaSettings).toHaveBeenCalledTimes(1);
  });
});

describe("voiceClone.setExternalVoice", () => {
  it("rejects an id that MiniMax does not list", async () => {
    getVoiceList.mockResolvedValue({ voiceIds: ["other_voice_id"] });
    await expect(
      appRouter
        .createCaller(ctxFor(1))
        .voiceClone.setExternalVoice({ personaId: 5, voiceId: "voice_12345678", consentVersion: 1 }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(setPersonaSettings).not.toHaveBeenCalled();
  });

  it("refuses a malformed id before calling the provider", async () => {
    await expect(
      appRouter
        .createCaller(ctxFor(1))
        .voiceClone.setExternalVoice({ personaId: 5, voiceId: "123", consentVersion: 1 }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(getVoiceList).not.toHaveBeenCalled();
  });
});

describe("voiceClone.saveReference", () => {
  it("maps a missing transcript to a bad request", async () => {
    prepareReferenceAudio.mockRejectedValue(
      new VoiceReferenceError("reference-no-transcript", "needs a transcript"),
    );
    await expect(
      appRouter
        .createCaller(ctxFor(1))
        .voiceClone.saveReference({ personaId: 5, mediaIds: [11], consentVersion: 1 }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(setPersonaSettings).not.toHaveBeenCalled();
  });

  it("stores the reference when it is usable", async () => {
    await expect(
      appRouter
        .createCaller(ctxFor(1))
        .voiceClone.saveReference({ personaId: 5, mediaIds: [11], consentVersion: 1 }),
    ).resolves.toEqual({ seconds: 12 });
    const [, , next] = setPersonaSettings.mock.calls[0];
    expect(next.voiceClone.reference.mediaIds).toEqual([11]);
    expect(next.voiceClone.local.status).toBe("ready");
  });
});

describe("voiceClone.preview", () => {
  it("refuses when the clone is off", async () => {
    await expect(
      appRouter
        .createCaller(ctxFor(1))
        .voiceClone.preview({ personaId: 5, text: "你好" }),
    ).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
  });
});
