import { chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Reference clips for a voice clone.
 *
 * The privacy rules are the point of these tests: a key is only ever a
 * name this module wrote under the persona's own directory, the files it
 * writes are owner-only, and a path from outside can never address
 * another user's audio or step out of the uploads root.
 */

const listMedia = vi.fn();
const probe = vi.fn();
const silenceRatio = vi.fn();
const toWav16k = vi.fn();

let uploadRoot = "";

vi.mock("../db", () => ({
  listMedia: (...args: unknown[]) => listMedia(...args),
}));

vi.mock("../_core/ffmpeg", () => ({
  probe: (...args: unknown[]) => probe(...args),
  silenceRatio: (...args: unknown[]) => silenceRatio(...args),
  toWav16k: (...args: unknown[]) => toWav16k(...args),
}));

vi.mock("../_core/env", () => ({
  get ENV() {
    return { uploadDir: uploadRoot };
  },
}));

import {
  VoiceReferenceError,
  deleteVoiceReferenceUploads,
  listVoiceReferences,
  prepareReferenceAudio,
  readReferenceUpload,
  resolveReferenceUploadPath,
  saveReferenceUpload,
} from "./references";

function mediaRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 11,
    userId: 1,
    personaId: 5,
    kind: "voice",
    fileKey: "personas/1/5/imports/3/voice-11.mp3",
    mime: "audio/mpeg",
    bytes: 1000,
    hash: "a".repeat(64),
    durationSec: 12,
    transcript: "今天下班路上买了杯热豆浆。",
    fromThem: true,
    ...overrides,
  };
}

async function putFile(relative: string, bytes = "audio-bytes"): Promise<string> {
  const absolute = path.join(uploadRoot, relative);
  await mkdir(path.dirname(absolute), { recursive: true });
  await writeFile(absolute, bytes);
  return absolute;
}

beforeEach(async () => {
  vi.clearAllMocks();
  uploadRoot = await mkdtemp(path.join(tmpdir(), "mirrai-refs-test-"));
  probe.mockResolvedValue({ durationSec: 12, hasAudio: true, width: null, height: null, hasVideo: false });
  silenceRatio.mockResolvedValue({ ratio: 0.1, tailSec: 0.2, totalSec: 12 });
  // Real fs conversion stands in: the tests only care that a WAV exists
  // at the target path and that its bytes are what the digest covers.
  toWav16k.mockImplementation(async (_input: string, target: string) => {
    await writeFile(target, "wav-bytes");
    return target;
  });
});

afterEach(async () => {
  await rm(uploadRoot, { recursive: true, force: true });
});

describe("listVoiceReferences", () => {
  it("judges and sorts the other person's voice notes", async () => {
    listMedia.mockResolvedValue([
      mediaRow({ id: 12, fileKey: "personas/1/5/imports/3/b.wav", durationSec: 18, transcript: "好" }),
      mediaRow({ id: 11, durationSec: 2, transcript: "" }),
    ]);

    const rows = await listVoiceReferences({ personaId: 5, userId: 1 });

    expect(listMedia).toHaveBeenCalledWith(5, 1, { kind: "voice", fromThem: true });
    expect(rows.map((row) => row.mediaId)).toEqual([12, 11]);
    expect(rows[0]!.url).toBe("/uploads/personas/1/5/imports/3/b.wav");
    expect(rows[0]!.quality.ok).toBe(true);
    expect(rows[1]!.hasTranscript).toBe(false);
    expect(rows[1]!.quality.ok).toBe(false);
    expect(rows[1]!.quality.reasons).toContain("reference-no-transcript");
    expect(rows[1]!.quality.reasons).toContain("reference-too-short");
  });

  it("keeps a clip whose silence could not be measured", async () => {
    silenceRatio.mockRejectedValue(new Error("ffmpeg missing"));
    listMedia.mockResolvedValue([mediaRow()]);

    const [row] = await listVoiceReferences({ personaId: 5, userId: 1 });

    expect(row!.silenceRatio).toBeNull();
    expect(row!.quality.ok).toBe(false);
    expect(row!.quality.reasons).toContain("silence-unknown");
  });

  it("marks a row without a duration instead of hiding it", async () => {
    listMedia.mockResolvedValue([mediaRow({ durationSec: null })]);

    const [row] = await listVoiceReferences({ personaId: 5, userId: 1 });

    expect(row!.quality.ok).toBe(false);
    expect(row!.quality.reasons).toContain("duration-missing");
  });

  it("measures each distinct file once", async () => {
    listMedia.mockResolvedValue([
      mediaRow({ id: 1, fileKey: "personas/1/5/a.mp3" }),
      mediaRow({ id: 2, fileKey: "personas/1/5/a.mp3" }),
    ]);

    await listVoiceReferences({ personaId: 5, userId: 1 });

    expect(silenceRatio).toHaveBeenCalledTimes(1);
  });

  it("refuses invalid owner ids", async () => {
    await expect(listVoiceReferences({ personaId: 0, userId: 1 })).rejects.toBeInstanceOf(
      VoiceReferenceError,
    );
    expect(listMedia).not.toHaveBeenCalled();
  });
});

describe("saveReferenceUpload / readReferenceUpload", () => {
  it("stores an owner-only clip and its sidecar, then reads them back", async () => {
    const saved = await saveReferenceUpload({
      personaId: 5,
      userId: 1,
      buffer: Buffer.from("fake-mp3"),
      mime: "audio/mpeg",
      fileName: "clip.mp3",
      transcript: "今天风很大。",
    });

    expect(saved.seconds).toBe(12);
    const absolute = await resolveReferenceUploadPath(1, 5, saved.uploadKey);
    expect(absolute.startsWith(uploadRoot)).toBe(true);
    const mode = (await stat(absolute)).mode & 0o777;
    expect(mode).toBe(0o600);

    await expect(readReferenceUpload({ personaId: 5, userId: 1, uploadKey: saved.uploadKey })).resolves.toEqual({
      transcript: "今天风很大。",
      seconds: 12,
    });
  });

  it("refuses the wrong container, type and size", async () => {
    await expect(
      saveReferenceUpload({
        personaId: 5,
        userId: 1,
        buffer: Buffer.from("x"),
        mime: "audio/ogg",
        fileName: "clip.ogg",
      }),
    ).rejects.toMatchObject({ code: "upload-unsupported" });

    await expect(
      saveReferenceUpload({
        personaId: 5,
        userId: 1,
        buffer: Buffer.alloc(20 * 1024 * 1024 + 1),
        mime: "audio/wav",
        fileName: "clip.wav",
      }),
    ).rejects.toMatchObject({ code: "upload-too-large" });
  });

  it("removes a clip that ffmpeg cannot measure or that is too short", async () => {
    probe.mockResolvedValueOnce({ durationSec: null, hasAudio: false });
    await expect(
      saveReferenceUpload({
        personaId: 5,
        userId: 1,
        buffer: Buffer.from("bad"),
        mime: "audio/wav",
        fileName: "bad.wav",
      }),
    ).rejects.toMatchObject({ code: "upload-unsupported" });

    probe.mockResolvedValueOnce({ durationSec: 4, hasAudio: true });
    await expect(
      saveReferenceUpload({
        personaId: 5,
        userId: 1,
        buffer: Buffer.from("short"),
        mime: "audio/wav",
        fileName: "short.wav",
      }),
    ).rejects.toMatchObject({ code: "reference-too-short" });
  });

  it("refuses a key for another persona or with a traversal", async () => {
    const key = "personas/1/5/voice-samples/abc.wav";
    await expect(resolveReferenceUploadPath(2, 5, key)).rejects.toMatchObject({
      code: "no-reference",
    });
    await expect(
      resolveReferenceUploadPath(1, 5, "personas/1/5/voice-samples/../../2/asset.wav"),
    ).rejects.toMatchObject({ code: "no-reference" });
  });
});

describe("prepareReferenceAudio", () => {
  beforeEach(async () => {
    await putFile("personas/1/5/imports/3/voice-a.mp3");
    await putFile("personas/1/5/imports/3/voice-b.mp3");
    listMedia.mockResolvedValue([
      mediaRow({ id: 11, fileKey: "personas/1/5/imports/3/voice-a.mp3", durationSec: 12, transcript: "第一句。" }),
      mediaRow({ id: 12, fileKey: "personas/1/5/imports/3/voice-b.mp3", durationSec: 12, transcript: "第二句。" }),
    ]);
  });

  it("converts, hashes and sums the selected stored clips deterministically", async () => {
    const workDir = await mkdtemp(path.join(tmpdir(), "mirrai-refs-work-"));
    try {
      const first = await prepareReferenceAudio({
        personaId: 5,
        userId: 1,
        mediaIds: [11, 12],
        workDir,
      });
      const second = await prepareReferenceAudio({
        personaId: 5,
        userId: 1,
        mediaIds: [12, 11],
        workDir,
      });

      expect(first.totalSeconds).toBe(24);
      expect(first.files).toHaveLength(2);
      expect(first.files.every((file) => /^[0-9a-f]{64}$/.test(file.sha256))).toBe(true);
      // The combined digest is order-independent.
      expect(second.refsSha256).toBe(first.refsSha256);
    } finally {
      await rm(workDir, { recursive: true, force: true });
    }
  });

  it("refuses a clip without a transcript when a local model needs one", async () => {
    listMedia.mockResolvedValue([mediaRow({ id: 11, transcript: null })]);

    await expect(
      prepareReferenceAudio({ personaId: 5, userId: 1, mediaIds: [11], workDir: uploadRoot }),
    ).rejects.toMatchObject({ code: "reference-no-transcript" });
  });

  it("refuses too many clips and clips whose ids are not in the persona", async () => {
    await expect(
      prepareReferenceAudio({ personaId: 5, userId: 1, mediaIds: [1, 2, 3, 4] }),
    ).rejects.toMatchObject({ code: "too-many-references" });

    await expect(
      prepareReferenceAudio({ personaId: 5, userId: 1, mediaIds: [999] }),
    ).rejects.toMatchObject({ code: "no-reference" });
  });

  it("enforces the per-clip and total length bounds", async () => {
    probe.mockResolvedValueOnce({ durationSec: 2, hasAudio: true });
    await expect(
      prepareReferenceAudio({ personaId: 5, userId: 1, mediaIds: [11], workDir: uploadRoot }),
    ).rejects.toMatchObject({ code: "reference-too-short" });

    probe.mockResolvedValueOnce({ durationSec: 12, hasAudio: true });
    probe.mockResolvedValueOnce({ durationSec: 12, hasAudio: true });
    await expect(
      prepareReferenceAudio({ personaId: 5, userId: 1, mediaIds: [11, 12], workDir: uploadRoot }),
    ).resolves.toMatchObject({ totalSeconds: 24 });
  });

  it("prepares an uploaded clip with its sidecar transcript", async () => {
    const saved = await saveReferenceUpload({
      personaId: 5,
      userId: 1,
      buffer: Buffer.from("uploaded"),
      mime: "audio/wav",
      fileName: "clip.wav",
      transcript: "上传的一句。",
    });
    const workDir = await mkdtemp(path.join(tmpdir(), "mirrai-refs-work-"));
    try {
      const prepared = await prepareReferenceAudio({
        personaId: 5,
        userId: 1,
        uploadKey: saved.uploadKey,
        workDir,
      });
      expect(prepared.uploadKey).toBe(saved.uploadKey);
      expect(prepared.files).toHaveLength(1);
      expect(prepared.totalSeconds).toBe(12);
    } finally {
      await rm(workDir, { recursive: true, force: true });
    }
  });
});

describe("deleteVoiceReferenceUploads", () => {
  it("removes only that persona's samples", async () => {
    const saved = await saveReferenceUpload({
      personaId: 5,
      userId: 1,
      buffer: Buffer.from("mine"),
      mime: "audio/wav",
      fileName: "clip.wav",
    });
    const other = await saveReferenceUpload({
      personaId: 6,
      userId: 1,
      buffer: Buffer.from("other"),
      mime: "audio/wav",
      fileName: "clip.wav",
    });

    const removed = await deleteVoiceReferenceUploads({ userId: 1, personaId: 5 });

    expect(removed).toBeGreaterThanOrEqual(2);
    await expect(
      resolveReferenceUploadPath(1, 5, saved.uploadKey),
    ).rejects.toBeInstanceOf(VoiceReferenceError);
    await expect(readReferenceUpload({ personaId: 6, userId: 1, uploadKey: other.uploadKey })).resolves.toBeTruthy();
  });

  it("is a no-op for a persona that never uploaded", async () => {
    await expect(deleteVoiceReferenceUploads({ userId: 1, personaId: 42 })).resolves.toBe(0);
  });
});
