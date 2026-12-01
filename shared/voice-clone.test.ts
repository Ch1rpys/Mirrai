import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  IDEAL_CLIP_MAX_SECONDS,
  IDEAL_CLIP_MIN_SECONDS,
  MAX_CLIP_SECONDS,
  MAX_CLIP_SILENCE_RATIO,
  MAX_REFERENCE_CLIPS,
  MAX_REFERENCE_SECONDS,
  MAX_UPLOAD_BYTES,
  MIN_CLIP_SECONDS,
  MIN_REFERENCE_SECONDS,
  VOICE_CLONE_CLOUD_SOURCES,
  VOICE_CLONE_CLOUD_STATUSES,
  VOICE_CLONE_CONSENT_VERSION,
  VOICE_CLONE_ENGINES,
  VOICE_CLONE_ERROR_CODES,
  VOICE_CLONE_ERROR_MAX_CHARS,
  VOICE_CLONE_ERROR_MESSAGE_KEYS,
  VOICE_CLONE_LOCAL_STATUSES,
  VOICE_CLONE_MODES,
  VOICE_CLONE_SOURCE_LABEL_KEYS,
  VOICE_CLONE_UPLOAD_EXTENSIONS,
  VOICE_CLONE_UPLOAD_MIMES,
  buildVoiceManifest,
  normalizeVoiceCloneSettings,
  referenceQuality,
  totalReferenceSeconds,
  validateVoiceId,
  validateVoiceManifest,
  voiceCloneEffective,
  voiceSourceLabelKey,
  type VoiceCloneManifest,
} from "./voice-clone";

/**
 * Voice cloning (B7.7).
 *
 * The normaliser is the only thing between a hand-edited jsonb column
 * and the engine, so every rule it applies is pinned here: a wrong enum
 * falls back, a bad number is clamped, an unknown key is dropped. The
 * rest of the module is the shared vocabulary the upload route, the
 * trainer and the bubble label will read.
 */

describe("the voice clone constants", () => {
  it("are the closed sets the stored value may use", () => {
    expect([...VOICE_CLONE_MODES]).toEqual(["off", "local", "cloud"]);
    expect([...VOICE_CLONE_LOCAL_STATUSES]).toEqual([
      "none",
      "downloading",
      "queued",
      "training",
      "ready",
      "failed",
    ]);
    expect([...VOICE_CLONE_CLOUD_STATUSES]).toEqual(["none", "pending", "ready", "failed"]);
    expect([...VOICE_CLONE_ENGINES]).toEqual([
      "qwen3-tts-0.6b",
      "gpt-sovits-v5",
      "gpt-sovits-v2proplus",
    ]);
    expect([...VOICE_CLONE_CLOUD_SOURCES]).toEqual(["external", "in_app"]);
  });

  it("sets the reference limits from the plan", () => {
    expect(VOICE_CLONE_CONSENT_VERSION).toBe(1);
    expect(MIN_REFERENCE_SECONDS).toBe(10);
    expect(MAX_REFERENCE_SECONDS).toBe(300);
    expect(MIN_CLIP_SECONDS).toBe(3);
    expect(MAX_CLIP_SECONDS).toBe(30);
    expect(MAX_REFERENCE_CLIPS).toBe(3);
    expect(MAX_UPLOAD_BYTES).toBe(20 * 1024 * 1024);
    expect(MAX_CLIP_SILENCE_RATIO).toBe(0.6);
    expect(IDEAL_CLIP_MIN_SECONDS).toBe(8);
    expect(IDEAL_CLIP_MAX_SECONDS).toBe(20);
  });

  it("accepts mp3, m4a and wav uploads and nothing else", () => {
    expect([...VOICE_CLONE_UPLOAD_EXTENSIONS]).toEqual([".mp3", ".m4a", ".wav"]);
    for (const mime of ["audio/mpeg", "audio/mp4", "audio/x-m4a", "audio/wav", "audio/x-wav"]) {
      expect(VOICE_CLONE_UPLOAD_MIMES).toContain(mime);
    }
    for (const mime of ["audio/ogg", "audio/flac", "video/mp4", "text/plain"]) {
      expect(VOICE_CLONE_UPLOAD_MIMES).not.toContain(mime);
    }
  });
});

describe("normalizeVoiceCloneSettings", () => {
  it("reads an absent value as no settings at all", () => {
    expect(normalizeVoiceCloneSettings(undefined)).toBeUndefined();
    expect(normalizeVoiceCloneSettings(null)).toBeUndefined();
    expect(normalizeVoiceCloneSettings("local")).toBeUndefined();
    expect(normalizeVoiceCloneSettings([{ mode: "local" }])).toBeUndefined();
  });

  it("reads an empty object as off", () => {
    expect(normalizeVoiceCloneSettings({})).toEqual({ mode: "off" });
    expect(normalizeVoiceCloneSettings({ mode: "local" })).toEqual({ mode: "local" });
  });

  it("falls an unrecognised mode or status back to the default", () => {
    expect(normalizeVoiceCloneSettings({ mode: "cloudy" })).toEqual({ mode: "off" });
    expect(normalizeVoiceCloneSettings({ mode: 3 })).toEqual({ mode: "off" });
    expect(normalizeVoiceCloneSettings({ local: { status: "starting" } })).toEqual({
      mode: "off",
      local: { status: "none" },
    });
    expect(normalizeVoiceCloneSettings({ cloud: { status: "done" } })).toEqual({
      mode: "off",
      cloud: { status: "none" },
    });
  });

  it("keeps a complete, valid value", () => {
    const settings = normalizeVoiceCloneSettings({
      mode: "cloud",
      consentVersion: 1,
      consentAt: "2026-12-01T08:00:00.000Z",
      reference: { mediaIds: [11, 12], uploadKey: "voice-clone/7/abc.m4a", seconds: 42 },
      local: {
        engine: "qwen3-tts-0.6b",
        status: "ready",
        modelVersion: "qwen3-tts-0.6b@2026-11",
        trainedAt: "2026-11-30T00:00:00.000Z",
      },
      cloud: {
        voiceId: "voice-0123456789",
        source: "external",
        status: "ready",
        clonedAt: "2026-11-29T00:00:00.000Z",
        verifiedAt: "2026-11-30T00:00:00.000Z",
      },
    });
    expect(settings).toEqual({
      mode: "cloud",
      consentVersion: 1,
      consentAt: "2026-12-01T08:00:00.000Z",
      reference: { mediaIds: [11, 12], uploadKey: "voice-clone/7/abc.m4a", seconds: 42 },
      local: {
        engine: "qwen3-tts-0.6b",
        status: "ready",
        modelVersion: "qwen3-tts-0.6b@2026-11",
        trainedAt: "2026-11-30T00:00:00.000Z",
      },
      cloud: {
        voiceId: "voice-0123456789",
        source: "external",
        status: "ready",
        clonedAt: "2026-11-29T00:00:00.000Z",
        verifiedAt: "2026-11-30T00:00:00.000Z",
      },
    });
    // A round trip through jsonb and back is a fixed point.
    const roundTripped = normalizeVoiceCloneSettings(JSON.parse(JSON.stringify(settings)));
    expect(roundTripped).toEqual(settings);
    expect(normalizeVoiceCloneSettings(settings)).toEqual(settings);
  });

  it("drops an unknown engine", () => {
    const settings = normalizeVoiceCloneSettings({ mode: "local", local: { engine: "other" } });
    expect(settings?.local).toEqual({ status: "none" });
  });

  it("keeps at most three distinct positive media ids", () => {
    const settings = normalizeVoiceCloneSettings({
      reference: { mediaIds: [1, 1, 2, -3, 4.5, 5, 6, 7] },
    });
    expect(settings?.reference?.mediaIds).toEqual([1, 2, 5]);
  });

  it("treats a missing or non-array mediaIds as an empty list", () => {
    expect(normalizeVoiceCloneSettings({ reference: {} })?.reference?.mediaIds).toEqual([]);
    expect(normalizeVoiceCloneSettings({ reference: { mediaIds: "1,2" } })?.reference?.mediaIds).toEqual(
      [],
    );
  });

  it("clamps the reference seconds to zero through three hundred", () => {
    expect(normalizeVoiceCloneSettings({ reference: { seconds: -5 } })?.reference?.seconds).toBe(0);
    expect(normalizeVoiceCloneSettings({ reference: { seconds: 999 } })?.reference?.seconds).toBe(300);
    expect(normalizeVoiceCloneSettings({ reference: { seconds: 12.4 } })?.reference?.seconds).toBe(12);
    expect(normalizeVoiceCloneSettings({ reference: { seconds: "12" } })?.reference?.seconds).toBeUndefined();
  });

  it("bounds the upload key at five hundred characters, dropping a longer one", () => {
    const kept = "k".repeat(500);
    const dropped = "k".repeat(501);
    expect(normalizeVoiceCloneSettings({ reference: { uploadKey: kept } })?.reference?.uploadKey).toBe(
      kept,
    );
    expect(
      normalizeVoiceCloneSettings({ reference: { uploadKey: dropped } })?.reference?.uploadKey,
    ).toBeUndefined();
    expect(normalizeVoiceCloneSettings({ reference: { uploadKey: "  " } })?.reference?.uploadKey).toBe(
      undefined,
    );
  });

  it("keeps a positive consent version and an ISO consent time, and drops the rest", () => {
    expect(normalizeVoiceCloneSettings({ consentVersion: 2 })?.consentVersion).toBe(2);
    expect(normalizeVoiceCloneSettings({ consentVersion: 0 })?.consentVersion).toBeUndefined();
    expect(normalizeVoiceCloneSettings({ consentVersion: 1.5 })?.consentVersion).toBeUndefined();
    expect(normalizeVoiceCloneSettings({ consentVersion: "1" })?.consentVersion).toBeUndefined();
    expect(normalizeVoiceCloneSettings({ consentAt: "2026-12-01T00:00:00Z" })?.consentAt).toBe(
      "2026-12-01T00:00:00Z",
    );
    expect(normalizeVoiceCloneSettings({ consentAt: "yesterday" })?.consentAt).toBeUndefined();
  });

  it("truncates a stored error to three hundred characters", () => {
    const long = "x".repeat(500);
    const local = normalizeVoiceCloneSettings({ local: { status: "failed", error: ` ${long} ` } });
    expect(local?.local?.error).toHaveLength(VOICE_CLONE_ERROR_MAX_CHARS);
    const cloud = normalizeVoiceCloneSettings({ cloud: { status: "failed", error: long } });
    expect(cloud?.cloud?.error).toHaveLength(VOICE_CLONE_ERROR_MAX_CHARS);
    expect(normalizeVoiceCloneSettings({ local: { status: "failed", error: "  " } })?.local?.error).toBe(
      undefined,
    );
  });

  it("bounds the cloud voice id and only keeps a known source", () => {
    expect(
      normalizeVoiceCloneSettings({ cloud: { voiceId: "v".repeat(256), source: "in_app" } })?.cloud,
    ).toEqual({ status: "none", voiceId: "v".repeat(256), source: "in_app" });
    expect(
      normalizeVoiceCloneSettings({ cloud: { voiceId: "v".repeat(257) } })?.cloud?.voiceId,
    ).toBeUndefined();
    expect(
      normalizeVoiceCloneSettings({ cloud: { source: "mirrai" } })?.cloud?.source,
    ).toBeUndefined();
  });

  it("keeps ISO timestamps in the local and cloud states, and drops non-dates", () => {
    const settings = normalizeVoiceCloneSettings({
      local: { status: "ready", trainedAt: "2026-11-30T00:00:00Z" },
      cloud: {
        status: "ready",
        clonedAt: "2026-11-29T00:00:00Z",
        verifiedAt: "2026-11-29T01:00:00Z",
      },
    });
    expect(settings?.local?.trainedAt).toBe("2026-11-30T00:00:00Z");
    expect(settings?.cloud?.clonedAt).toBe("2026-11-29T00:00:00Z");
    expect(settings?.cloud?.verifiedAt).toBe("2026-11-29T01:00:00Z");
    const bad = normalizeVoiceCloneSettings({
      local: { status: "ready", trainedAt: "tomorrow" },
      cloud: { status: "ready", clonedAt: "tomorrow", verifiedAt: 3 },
    });
    expect(bad?.local?.trainedAt).toBeUndefined();
    expect(bad?.cloud?.clonedAt).toBeUndefined();
    expect(bad?.cloud?.verifiedAt).toBeUndefined();
  });

  it("drops unknown keys at every level", () => {
    const settings = normalizeVoiceCloneSettings({
      mode: "local",
      extra: true,
      reference: { mediaIds: [1], mystery: true },
      local: { status: "ready", engine: "gpt-sovits-v5", costume: "red" },
      cloud: { status: "ready", note: "hi" },
    });
    expect(settings).not.toHaveProperty("extra");
    expect(settings?.reference).not.toHaveProperty("mystery");
    expect(settings?.local).not.toHaveProperty("costume");
    expect(settings?.cloud).not.toHaveProperty("note");
  });
});

describe("validateVoiceId", () => {
  it("takes eight to 256 characters, an ASCII letter first", () => {
    expect(validateVoiceId("voice-0123")).toBe("voice-0123");
    expect(validateVoiceId("  voice_0123  ")).toBe("voice_0123");
    expect(validateVoiceId("A1234567")).toBe("A1234567");
    expect(validateVoiceId("v".repeat(256))).toBe("v".repeat(256));
    expect(validateVoiceId("v".repeat(257))).toBeNull();
  });

  it("refuses a short id, a digit first, and a non-ASCII letter", () => {
    expect(validateVoiceId("voice-01")).toBe("voice-01");
    expect(validateVoiceId("voice-0")).toBeNull();
    expect(validateVoiceId("1voice-01")).toBeNull();
    expect(validateVoiceId("语音voice01")).toBeNull();
    expect(validateVoiceId("voice 0123")).toBeNull();
    expect(validateVoiceId("voice.0123")).toBeNull();
    expect(validateVoiceId("")).toBeNull();
  });
});

describe("referenceQuality", () => {
  const base = { durationSec: 12, silenceRatio: 0.1, hasTranscript: true };

  it("accepts an ideal clip and scores it highest", () => {
    const quality = referenceQuality(base);
    expect(quality).toEqual({ ok: true, score: 100, reasons: [] });
  });

  it("accepts the hard bounds and refuses just outside them", () => {
    expect(referenceQuality({ ...base, durationSec: MIN_CLIP_SECONDS }).ok).toBe(true);
    expect(referenceQuality({ ...base, durationSec: MAX_CLIP_SECONDS }).ok).toBe(true);
    expect(referenceQuality({ ...base, durationSec: MIN_CLIP_SECONDS - 0.1 }).reasons).toContain(
      "reference-too-short",
    );
    expect(referenceQuality({ ...base, durationSec: MAX_CLIP_SECONDS + 0.1 }).reasons).toContain(
      "reference-too-long",
    );
  });

  it("refuses a clip that is mostly silence, exactly at the line", () => {
    expect(referenceQuality({ ...base, silenceRatio: 0.59 }).ok).toBe(true);
    expect(referenceQuality({ ...base, silenceRatio: MAX_CLIP_SILENCE_RATIO }).ok).toBe(false);
    expect(referenceQuality({ ...base, silenceRatio: 0.9 }).reasons).toContain(
      "reference-too-silent",
    );
  });

  it("refuses a clip with no transcript", () => {
    const quality = referenceQuality({ ...base, hasTranscript: false });
    expect(quality.ok).toBe(false);
    expect(quality.reasons).toEqual(["reference-no-transcript"]);
  });

  it("scores eight to twenty seconds above a clip that merely fits", () => {
    const ideal = referenceQuality({ ...base, durationSec: 10 });
    const short = referenceQuality({ ...base, durationSec: 4 });
    const long = referenceQuality({ ...base, durationSec: 25 });
    expect(ideal.score).toBeGreaterThan(short.score);
    expect(ideal.score).toBeGreaterThan(long.score);
    expect(short.ok).toBe(true);
    expect(long.ok).toBe(true);
  });

  it("falls malformed measurements back to the worst answer", () => {
    const quality = referenceQuality({
      durationSec: Number.NaN,
      silenceRatio: Number.NaN,
      hasTranscript: false,
    });
    expect(quality.ok).toBe(false);
    expect(quality.score).toBe(0);
    expect(quality.reasons).toEqual([
      "reference-too-short",
      "reference-too-silent",
      "reference-no-transcript",
    ]);
  });
});

describe("totalReferenceSeconds", () => {
  it("sums the clips in whole seconds", () => {
    expect(totalReferenceSeconds([{ durationSec: 3 }, { durationSec: 4 }])).toBe(7);
    expect(totalReferenceSeconds([{ durationSec: 12 }, { durationSec: 5.6 }])).toBe(18);
  });

  it("ignores missing, negative and non-numeric lengths", () => {
    expect(totalReferenceSeconds(null)).toBe(0);
    expect(totalReferenceSeconds(undefined)).toBe(0);
    expect(
      totalReferenceSeconds([{ durationSec: null }, { durationSec: -3 }, {}, { durationSec: 9 }]),
    ).toBe(9);
    expect(totalReferenceSeconds([{ durationSec: Number.NaN }])).toBe(0);
  });
});

describe("voiceCloneEffective", () => {
  const readyLocal = {
    mode: "local" as const,
    consentVersion: VOICE_CLONE_CONSENT_VERSION,
    local: { status: "ready" as const },
  };

  it("turns off with the voice-note layer first", () => {
    expect(voiceCloneEffective(readyLocal, false)).toEqual({
      mode: "off",
      reason: "voice-notes-off",
    });
  });

  it("turns off when the mode is off or missing", () => {
    expect(voiceCloneEffective(undefined, true)).toEqual({ mode: "off", reason: "mode-off" });
    expect(voiceCloneEffective({ mode: "off" }, true)).toEqual({ mode: "off", reason: "mode-off" });
  });

  it("turns off while the engine is not ready", () => {
    expect(
      voiceCloneEffective({ ...readyLocal, local: { status: "training" } }, true),
    ).toEqual({ mode: "off", reason: "not-ready" });
    expect(voiceCloneEffective({ mode: "cloud", cloud: { status: "pending" } }, true)).toEqual({
      mode: "off",
      reason: "not-ready",
    });
  });

  it("turns off without consent, and asks again when the version moved on", () => {
    expect(
      voiceCloneEffective({ mode: "local", local: { status: "ready" } }, true),
    ).toEqual({ mode: "off", reason: "no-consent" });
    expect(
      voiceCloneEffective(
        { ...readyLocal, consentVersion: VOICE_CLONE_CONSENT_VERSION + 1 },
        true,
      ),
    ).toEqual({ mode: "off", reason: "consent-stale" });
  });

  it("reads a ready local or cloud clone under current consent as on", () => {
    expect(voiceCloneEffective(readyLocal, true)).toEqual({ mode: "local" });
    expect(
      voiceCloneEffective(
        {
          mode: "cloud",
          consentVersion: VOICE_CLONE_CONSENT_VERSION,
          cloud: { status: "ready", voiceId: "voice-0123456" },
        },
        true,
      ),
    ).toEqual({ mode: "cloud" });
  });

  it("reports not-ready before the consent problem", () => {
    expect(
      voiceCloneEffective({ mode: "local", local: { status: "queued" } }, true),
    ).toEqual({ mode: "off", reason: "not-ready" });
  });
});

describe("the voice clone error vocabulary", () => {
  it("has a message key for every code", () => {
    expect([...VOICE_CLONE_ERROR_CODES].sort()).toEqual(
      Object.keys(VOICE_CLONE_ERROR_MESSAGE_KEYS).sort(),
    );
    for (const key of Object.values(VOICE_CLONE_ERROR_MESSAGE_KEYS)) {
      expect(key).toMatch(/^voiceClone\.error\.[a-zA-Z]+$/);
    }
    expect(new Set(Object.values(VOICE_CLONE_ERROR_MESSAGE_KEYS)).size).toBe(
      VOICE_CLONE_ERROR_CODES.length,
    );
  });
});

describe("voiceSourceLabelKey", () => {
  it("gives the three sources three different labels", () => {
    const keys = [
      voiceSourceLabelKey("local"),
      voiceSourceLabelKey("external"),
      voiceSourceLabelKey("in_app"),
    ];
    expect(keys).toEqual([
      VOICE_CLONE_SOURCE_LABEL_KEYS.local,
      VOICE_CLONE_SOURCE_LABEL_KEYS.external,
      VOICE_CLONE_SOURCE_LABEL_KEYS.in_app,
    ]);
    expect(new Set(keys).size).toBe(3);
  });

  it("gives an unknown source only the neutral external label", () => {
    expect(voiceSourceLabelKey("elsewhere" as never)).toBe(VOICE_CLONE_SOURCE_LABEL_KEYS.external);
  });
});

function validManifest(): VoiceCloneManifest {
  return {
    engine: "qwen3-tts-0.6b",
    baseModel: "Qwen/Qwen3-TTS-0.6B",
    revision: "main",
    weightsSha256: "a".repeat(64),
    refsSha256: "b".repeat(64),
    version: 1,
    createdAt: "2026-11-30T00:00:00.000Z",
    license: "Apache-2.0",
    device: "cpu",
  };
}

describe("the voice manifest", () => {
  it("reads a valid manifest", () => {
    expect(validateVoiceManifest(validManifest())).toEqual(validManifest());
  });

  it("refuses an unknown key, and a missing one", () => {
    const withExtra = { ...validManifest(), url: "https://example.com/model.gguf" };
    expect(validateVoiceManifest(withExtra)).toBeNull();
    const { license: _license, ...missing } = validManifest();
    expect(validateVoiceManifest(missing)).toBeNull();
  });

  it("refuses an unknown engine and a non-manifest value", () => {
    expect(validateVoiceManifest({ ...validManifest(), engine: "whisper-large" })).toBeNull();
    expect(validateVoiceManifest(null)).toBeNull();
    expect(validateVoiceManifest("manifest")).toBeNull();
  });

  it("requires two 64-character hex hashes", () => {
    expect(validateVoiceManifest({ ...validManifest(), weightsSha256: "a".repeat(63) })).toBeNull();
    expect(validateVoiceManifest({ ...validManifest(), refsSha256: "z".repeat(64) })).toBeNull();
    expect(validateVoiceManifest({ ...validManifest(), refsSha256: "b".repeat(65) })).toBeNull();
  });

  it("lowers the hashes it accepts", () => {
    const manifest = validateVoiceManifest({
      ...validManifest(),
      weightsSha256: "A".repeat(64),
      refsSha256: "B".repeat(64),
    });
    expect(manifest?.weightsSha256).toBe("a".repeat(64));
    expect(manifest?.refsSha256).toBe("b".repeat(64));
  });

  it("requires a positive integer version and an ISO time", () => {
    expect(validateVoiceManifest({ ...validManifest(), version: 0 })).toBeNull();
    expect(validateVoiceManifest({ ...validManifest(), version: -1 })).toBeNull();
    expect(validateVoiceManifest({ ...validManifest(), version: 1.5 })).toBeNull();
    expect(validateVoiceManifest({ ...validManifest(), createdAt: "soon" })).toBeNull();
  });

  it("refuses an oversized or empty text field", () => {
    expect(validateVoiceManifest({ ...validManifest(), baseModel: "m".repeat(201) })).toBeNull();
    expect(validateVoiceManifest({ ...validManifest(), license: "   " })).toBeNull();
    expect(validateVoiceManifest({ ...validManifest(), device: 3 })).toBeNull();
  });

  it("builds the manifest a download writes, trimming the text", () => {
    expect(
      buildVoiceManifest({
        ...validManifest(),
        baseModel: "  Qwen/Qwen3-TTS-0.6B  ",
        license: " Apache-2.0 ",
        weightsSha256: " A".repeat(1) + "a".repeat(63),
      }),
    ).toEqual(validManifest());
  });

  it("refuses to build a manifest the validator would refuse", () => {
    expect(() => buildVoiceManifest({ ...validManifest(), refsSha256: "short" })).toThrow(
      /invalid voice manifest/,
    );
  });
});

describe("the module itself", () => {
  it("stays pure: no imports at all", () => {
    // A shared module that reached into the server or the client would
    // stop being testable on either side; the plan asked for the
    // engine-agnostic half first, so there is nothing to import.
    const source = readFileSync(path.join(__dirname, "voice-clone.ts"), "utf8");
    expect(source).not.toMatch(/^\s*import\s/m);
  });
});
