/**
 * Voice cloning (B7.7): the rules both engines share.
 *
 * Two ways to give a persona a voice of its own. The local way downloads
 * an open model and trains it on reference clips on this machine; the
 * cloud way sends the clips to MiniMax once, when the user clicks the
 * button, and later synthesises with the returned voice id. Neither is
 * on by default: B7.3 (the persona's own recordings) and B7.5 (prosody)
 * are the defaults, and cloning is the further step that needs its own
 * consent.
 *
 * This module is pure — no database, no files, no network, and no
 * imports at all — so the server, the client and the tests read the
 * same constants, the same normaliser and the same rules. The stored
 * value is `personas.settings.voiceClone` (jsonb); a row written before
 * this item has no such key, which is "off".
 */

/** The three modes. Missing means "off". */
export const VOICE_CLONE_MODES = ["off", "local", "cloud"] as const;
export type VoiceCloneMode = (typeof VOICE_CLONE_MODES)[number];

/** Where a local training run has got to. `none` is before it started. */
export const VOICE_CLONE_LOCAL_STATUSES = [
  "none",
  "downloading",
  "queued",
  "training",
  "ready",
  "failed",
] as const;
export type VoiceCloneLocalStatus = (typeof VOICE_CLONE_LOCAL_STATUSES)[number];

/** Where a cloud clone has got to. `none` is before it was submitted. */
export const VOICE_CLONE_CLOUD_STATUSES = ["none", "pending", "ready", "failed"] as const;
export type VoiceCloneCloudStatus = (typeof VOICE_CLONE_CLOUD_STATUSES)[number];

/**
 * The local engines this build knows how to download and run.
 *
 * The id is what `buildVoiceManifest` records and what picks the
 * download; `qwen3-tts-0.6b` is the small one that runs on a laptop
 * without a discrete GPU, the two GPT-SoVITS builds are the ones that
 * trained better on the voices tried.
 */
export const VOICE_CLONE_ENGINES = [
  "qwen3-tts-0.6b",
  "gpt-sovits-v5",
  "gpt-sovits-v2proplus",
] as const;
export type VoiceCloneEngine = (typeof VOICE_CLONE_ENGINES)[number];

/**
 * How a cloud voice got its id.
 *
 * `external`: the user cloned it in the MiniMax console themselves and
 * only pasted the id, so no recording ever leaves this app. `in_app`:
 * the user pressed "let Mirrai clone it for me" and the reference clips
 * were uploaded through our server.
 */
export const VOICE_CLONE_CLOUD_SOURCES = ["external", "in_app"] as const;
export type VoiceCloneCloudSource = (typeof VOICE_CLONE_CLOUD_SOURCES)[number];

/**
 * The version of the consent text this build asks for.
 *
 * It is stored with the settings; when the text changes the version
 * goes up, a stored older value no longer counts, and the app has to
 * ask again. A clone made under an older promise must not be used
 * silently under a newer one.
 */
export const VOICE_CLONE_CONSENT_VERSION = 1;

/** The total length of reference audio a clone needs, in seconds. */
export const MIN_REFERENCE_SECONDS = 10;
export const MAX_REFERENCE_SECONDS = 300;

/** The length of one reference clip, in seconds. */
export const MIN_CLIP_SECONDS = 3;
export const MAX_CLIP_SECONDS = 30;

/** The range a clip should be in to score best. */
export const IDEAL_CLIP_MIN_SECONDS = 8;
export const IDEAL_CLIP_MAX_SECONDS = 20;

/** At or above this share of silence a clip is not accepted. */
export const MAX_CLIP_SILENCE_RATIO = 0.6;

/** How many reference clips one clone may have. */
export const MAX_REFERENCE_CLIPS = 3;

/** One reference upload may not be larger than this. */
export const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;

/** The containers the upload route accepts. */
export const VOICE_CLONE_UPLOAD_MIMES = [
  "audio/mpeg",
  "audio/mp3",
  "audio/mp4",
  "audio/m4a",
  "audio/x-m4a",
  "audio/wav",
  "audio/wave",
  "audio/x-wav",
  "audio/vnd.wave",
] as const;

export const VOICE_CLONE_UPLOAD_EXTENSIONS = [".mp3", ".m4a", ".wav"] as const;

/** The bounds a MiniMax voice id has to satisfy. */
export const VOICE_CLONE_VOICE_ID_MIN_LENGTH = 8;
export const VOICE_CLONE_VOICE_ID_MAX_LENGTH = 256;

/** An upload slot key is an opaque path; this is its longest legal form. */
export const VOICE_CLONE_UPLOAD_KEY_MAX_LENGTH = 500;

/** A stored error is shown in a toast, so it is truncated to this. */
export const VOICE_CLONE_ERROR_MAX_CHARS = 300;

/** The text fields of a manifest; longer than this and it is refused. */
export const VOICE_CLONE_MANIFEST_TEXT_MAX_CHARS = 200;

/**
 * The reasons a clone is not in effect.
 *
 * The first five are the "off" answers of `voiceCloneEffective`; the
 * rest are the failures a runtime or the upload route can report. They
 * are codes rather than sentences so both languages can be read from
 * `VOICE_CLONE_ERROR_MESSAGE_KEYS`.
 */
export const VOICE_CLONE_ERROR_CODES = [
  "voice-notes-off",
  "mode-off",
  "not-ready",
  "no-consent",
  "consent-stale",
  "no-reference",
  "too-many-references",
  "reference-too-short",
  "reference-too-long",
  "reference-too-silent",
  "reference-no-transcript",
  "upload-too-large",
  "upload-unsupported",
  "voice-id-invalid",
  "local-failed",
  "cloud-failed",
  "manifest-invalid",
] as const;
export type VoiceCloneErrorCode = (typeof VOICE_CLONE_ERROR_CODES)[number];

/** The copy key that says each code in the reader's language. */
export const VOICE_CLONE_ERROR_MESSAGE_KEYS = {
  "voice-notes-off": "voiceClone.error.voiceNotesOff",
  "mode-off": "voiceClone.error.modeOff",
  "not-ready": "voiceClone.error.notReady",
  "no-consent": "voiceClone.error.noConsent",
  "consent-stale": "voiceClone.error.consentStale",
  "no-reference": "voiceClone.error.noReference",
  "too-many-references": "voiceClone.error.tooManyReferences",
  "reference-too-short": "voiceClone.error.referenceTooShort",
  "reference-too-long": "voiceClone.error.referenceTooLong",
  "reference-too-silent": "voiceClone.error.referenceTooSilent",
  "reference-no-transcript": "voiceClone.error.referenceNoTranscript",
  "upload-too-large": "voiceClone.error.uploadTooLarge",
  "upload-unsupported": "voiceClone.error.uploadUnsupported",
  "voice-id-invalid": "voiceClone.error.voiceIdInvalid",
  "local-failed": "voiceClone.error.localFailed",
  "cloud-failed": "voiceClone.error.cloudFailed",
  "manifest-invalid": "voiceClone.error.manifestInvalid",
} as const satisfies Record<VoiceCloneErrorCode, string>;
export type VoiceCloneErrorMessageKey =
  (typeof VOICE_CLONE_ERROR_MESSAGE_KEYS)[VoiceCloneErrorCode];

/** The reference clips the user picked, and the upload slot in use. */
export interface VoiceCloneReference {
  /** Media rows used as reference audio, in the user's order. */
  mediaIds: number[];
  /** The upload slot of a clip that is not a media row yet. */
  uploadKey?: string;
  /** Total length of the references the user selected, in seconds. */
  seconds?: number;
}

/** What the local engine is doing. */
export interface VoiceCloneLocalState {
  engine?: VoiceCloneEngine;
  status: VoiceCloneLocalStatus;
  /** The last failure, already suitable for a toast. */
  error?: string;
  /** The model build this clone was made with, as the manifest says. */
  modelVersion?: string;
  /** When training finished, ISO. */
  trainedAt?: string;
}

/** What the cloud clone is doing. */
export interface VoiceCloneCloudState {
  /** The MiniMax voice id; validated before synthesis, not here. */
  voiceId?: string;
  source?: VoiceCloneCloudSource;
  status: VoiceCloneCloudStatus;
  /** The last failure, already suitable for a toast. */
  error?: string;
  /** When the clone was submitted to MiniMax, ISO. */
  clonedAt?: string;
  /** When MiniMax confirmed the voice, ISO. */
  verifiedAt?: string;
}

/**
 * The stored per-persona settings.
 *
 * Only `mode` is always there. A missing nested object means that side
 * has never been started; a missing consent is "not consented".
 */
export interface VoiceCloneSettings {
  mode: VoiceCloneMode;
  /** The version of the consent text the user agreed to. */
  consentVersion?: number;
  /** When they agreed, ISO. */
  consentAt?: string;
  reference?: VoiceCloneReference;
  local?: VoiceCloneLocalState;
  cloud?: VoiceCloneCloudState;
}

/** A reference clip's measurements, for the quality check. */
export interface VoiceCloneReferenceQualityInput {
  durationSec: number;
  /** The share of the clip that is silence, 0–1. */
  silenceRatio: number;
  hasTranscript: boolean;
}

export interface VoiceCloneReferenceQuality {
  ok: boolean;
  /** 0–100; higher is better, and 8–20 seconds scores best. */
  score: number;
  reasons: VoiceCloneQualityReason[];
}

export type VoiceCloneQualityReason =
  | "reference-too-short"
  | "reference-too-long"
  | "reference-too-silent"
  | "reference-no-transcript";

/** Whether cloning is actually in effect for a reply, and why not. */
export type VoiceCloneEffect =
  | { mode: "off"; reason: VoiceCloneErrorCode }
  | { mode: "local" | "cloud" };

/** Which side made the voice, for the label under a voice message. */
export type VoiceCloneSourceTag = "local" | VoiceCloneCloudSource;

/** The copy keys under a voice message that say where the voice came from. */
export const VOICE_CLONE_SOURCE_LABEL_KEYS = {
  local: "voiceClone.source.local",
  external: "voiceClone.source.external",
  in_app: "voiceClone.source.inApp",
} as const;

/** A local model bundle's provenance, so a download can be checked later. */
export interface VoiceCloneManifest {
  engine: VoiceCloneEngine;
  baseModel: string;
  revision: string;
  weightsSha256: string;
  refsSha256: string;
  version: number;
  createdAt: string;
  license: string;
  device: string;
}

const MANIFEST_KEYS = [
  "engine",
  "baseModel",
  "revision",
  "weightsSha256",
  "refsSha256",
  "version",
  "createdAt",
  "license",
  "device",
] as const;

const SHA256_HEX = /^[0-9a-fA-F]{64}$/;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function pickUnion<T extends string>(value: unknown, allowed: readonly T[]): T | undefined {
  if (typeof value !== "string") return undefined;
  return (allowed as readonly string[]).includes(value) ? (value as T) : undefined;
}

function asTrimmedString(value: unknown, maxLength: number): string | undefined {
  if (typeof value !== "string") return undefined;
  const text = value.trim();
  if (!text || text.length > maxLength) return undefined;
  return text;
}

function asIsoString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  return Number.isFinite(Date.parse(value)) ? value : undefined;
}

function asPositiveInteger(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isInteger(value) || value <= 0) return undefined;
  return value;
}

function asBoundedSeconds(value: unknown, max: number): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
  return Math.min(max, Math.max(0, Math.round(value)));
}

function asErrorText(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const text = value.trim();
  if (!text) return undefined;
  return text.slice(0, VOICE_CLONE_ERROR_MAX_CHARS);
}

function normalizeMediaIds(value: unknown): number[] {
  if (!Array.isArray(value)) return [];
  const ids: number[] = [];
  for (const entry of value) {
    const id = asPositiveInteger(entry);
    if (id === undefined || ids.includes(id)) continue;
    ids.push(id);
    if (ids.length >= MAX_REFERENCE_CLIPS) break;
  }
  return ids;
}

function normalizeReference(value: unknown): VoiceCloneReference | undefined {
  if (!isPlainObject(value)) return undefined;
  const reference: VoiceCloneReference = { mediaIds: normalizeMediaIds(value.mediaIds) };
  /**
   * An upload key is an opaque slot name, not prose: a 501-character one
   * is not a key that was cut short, it is a value that was never one,
   * so it is dropped rather than truncated into a slot that does not
   * exist.
   */
  const uploadKey = asTrimmedString(value.uploadKey, VOICE_CLONE_UPLOAD_KEY_MAX_LENGTH);
  if (uploadKey !== undefined) reference.uploadKey = uploadKey;
  const seconds = asBoundedSeconds(value.seconds, MAX_REFERENCE_SECONDS);
  if (seconds !== undefined) reference.seconds = seconds;
  return reference;
}

function normalizeLocal(value: unknown): VoiceCloneLocalState | undefined {
  if (!isPlainObject(value)) return undefined;
  const local: VoiceCloneLocalState = {
    status: pickUnion(value.status, VOICE_CLONE_LOCAL_STATUSES) ?? "none",
  };
  const engine = pickUnion(value.engine, VOICE_CLONE_ENGINES);
  if (engine !== undefined) local.engine = engine;
  const error = asErrorText(value.error);
  if (error !== undefined) local.error = error;
  const modelVersion = asTrimmedString(value.modelVersion, VOICE_CLONE_MANIFEST_TEXT_MAX_CHARS);
  if (modelVersion !== undefined) local.modelVersion = modelVersion;
  const trainedAt = asIsoString(value.trainedAt);
  if (trainedAt !== undefined) local.trainedAt = trainedAt;
  return local;
}

function normalizeCloud(value: unknown): VoiceCloneCloudState | undefined {
  if (!isPlainObject(value)) return undefined;
  const cloud: VoiceCloneCloudState = {
    status: pickUnion(value.status, VOICE_CLONE_CLOUD_STATUSES) ?? "none",
  };
  /** Bounded, but not held to the MiniMax pattern: a bad id is a runtime error to show, not a value to forget. */
  const voiceId = asTrimmedString(value.voiceId, VOICE_CLONE_VOICE_ID_MAX_LENGTH);
  if (voiceId !== undefined) cloud.voiceId = voiceId;
  const source = pickUnion(value.source, VOICE_CLONE_CLOUD_SOURCES);
  if (source !== undefined) cloud.source = source;
  const error = asErrorText(value.error);
  if (error !== undefined) cloud.error = error;
  const clonedAt = asIsoString(value.clonedAt);
  if (clonedAt !== undefined) cloud.clonedAt = clonedAt;
  const verifiedAt = asIsoString(value.verifiedAt);
  if (verifiedAt !== undefined) cloud.verifiedAt = verifiedAt;
  return cloud;
}

/**
 * Reads a stored value into complete, typed settings.
 *
 * An absent or non-object value is `undefined` — "this persona has no
 * voice clone settings", which every caller reads as off. A plain object
 * is always kept, at least as `{ mode: "off" }`: the user may have
 * stored nothing but an empty shape. Unknown keys are dropped, an
 * unrecognised enum value falls back to its default, and a number is
 * clamped rather than refused — a settings read must never fail, and the
 * only way to get an out-of-range value in is through an old row or a
 * hand edit.
 */
export function normalizeVoiceCloneSettings(value: unknown): VoiceCloneSettings | undefined {
  if (!isPlainObject(value)) return undefined;
  const settings: VoiceCloneSettings = {
    mode: pickUnion(value.mode, VOICE_CLONE_MODES) ?? "off",
  };
  const consentVersion = asPositiveInteger(value.consentVersion);
  if (consentVersion !== undefined) settings.consentVersion = consentVersion;
  const consentAt = asIsoString(value.consentAt);
  if (consentAt !== undefined) settings.consentAt = consentAt;
  const reference = normalizeReference(value.reference);
  if (reference !== undefined) settings.reference = reference;
  const local = normalizeLocal(value.local);
  if (local !== undefined) settings.local = local;
  const cloud = normalizeCloud(value.cloud);
  if (cloud !== undefined) settings.cloud = cloud;
  return settings;
}

/**
 * The MiniMax voice id rule.
 *
 * Eight to 256 characters, an ASCII letter first, then letters, digits,
 * `_` and `-`. Returns the trimmed id, or null when it is not one.
 */
export function validateVoiceId(value: string): string | null {
  if (typeof value !== "string") return null;
  const id = value.trim();
  if (id.length < VOICE_CLONE_VOICE_ID_MIN_LENGTH) return null;
  if (id.length > VOICE_CLONE_VOICE_ID_MAX_LENGTH) return null;
  if (!/^[A-Za-z][A-Za-z0-9_-]*$/.test(id)) return null;
  return id;
}

/**
 * Whether one clip is good enough to train on, and how good.
 *
 * The hard conditions are the ones a bad clip cannot be repaired for:
 * too short, too long, mostly silence, no transcript to check the words
 * against. The score ranks the clips that pass, and it is highest for
 * eight to twenty seconds of mostly speech — long enough for the model
 * to hear the voice, short enough to stay one speaker.
 */
export function referenceQuality(
  input: VoiceCloneReferenceQualityInput,
): VoiceCloneReferenceQuality {
  const duration = Number.isFinite(input?.durationSec) ? input.durationSec : 0;
  const rawSilence = Number.isFinite(input?.silenceRatio) ? input.silenceRatio : 1;
  const silence = Math.min(1, Math.max(0, rawSilence));
  const hasTranscript = input?.hasTranscript === true;

  const reasons: VoiceCloneQualityReason[] = [];
  if (duration < MIN_CLIP_SECONDS) reasons.push("reference-too-short");
  if (duration > MAX_CLIP_SECONDS) reasons.push("reference-too-long");
  if (silence >= MAX_CLIP_SILENCE_RATIO) reasons.push("reference-too-silent");
  if (!hasTranscript) reasons.push("reference-no-transcript");

  let score = 0;
  if (hasTranscript) score += 40;
  if (duration >= IDEAL_CLIP_MIN_SECONDS && duration <= IDEAL_CLIP_MAX_SECONDS) {
    score += 40;
  } else if (duration >= MIN_CLIP_SECONDS && duration <= MAX_CLIP_SECONDS) {
    score += 20;
  }
  if (silence <= 0.2) score += 20;
  else if (silence < MAX_CLIP_SILENCE_RATIO) score += 10;

  return { ok: reasons.length === 0, score, reasons };
}

/** Sums the reference clips' lengths in whole seconds; bad entries count as zero. */
export function totalReferenceSeconds(
  clips: ReadonlyArray<{ durationSec?: number | null }> | null | undefined,
): number {
  if (!Array.isArray(clips)) return 0;
  let total = 0;
  for (const clip of clips) {
    const seconds = Number(clip?.durationSec);
    if (Number.isFinite(seconds) && seconds > 0) total += seconds;
  }
  return Math.round(total);
}

/**
 * Whether a reply should use the cloned voice, and if not, why.
 *
 * The layer switch comes first because a clone that the voice-note layer
 * never uses is not "ready", it is simply not in effect. Then the mode,
 * then the engine's own readiness, then consent: a running training is
 * something to say "still training" about, while a missing consent is
 * only interesting once there is a clone to use. A consent version that
 * is not the current one means the text changed after the user agreed,
 * so the app asks again instead of rendering the voice under a promise
 * the user never saw.
 */
export function voiceCloneEffective(
  settings: VoiceCloneSettings | null | undefined,
  voiceNotesLayerOn: boolean,
): VoiceCloneEffect {
  if (!voiceNotesLayerOn) return { mode: "off", reason: "voice-notes-off" };
  const mode = settings?.mode ?? "off";
  if (mode === "off") return { mode: "off", reason: "mode-off" };
  const status = mode === "local" ? settings?.local?.status : settings?.cloud?.status;
  if (status !== "ready") return { mode: "off", reason: "not-ready" };
  if (settings?.consentVersion === undefined) return { mode: "off", reason: "no-consent" };
  if (settings.consentVersion !== VOICE_CLONE_CONSENT_VERSION) {
    return { mode: "off", reason: "consent-stale" };
  }
  return { mode };
}

/** The copy key under a voice message that says which engine made it. */
export function voiceSourceLabelKey(source: VoiceCloneSourceTag): string {
  if (source === "local") return VOICE_CLONE_SOURCE_LABEL_KEYS.local;
  if (source === "in_app") return VOICE_CLONE_SOURCE_LABEL_KEYS.in_app;
  /**
   * An unknown or externally made voice claims only the neutral label:
   * the app must never say it made a voice it did not make.
   */
  return VOICE_CLONE_SOURCE_LABEL_KEYS.external;
}

function manifestText(value: unknown): string | null {
  const text = asTrimmedString(value, VOICE_CLONE_MANIFEST_TEXT_MAX_CHARS);
  return text ?? null;
}

function sha256Hex(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const hash = value.trim();
  if (!SHA256_HEX.test(hash)) return null;
  return hash.toLowerCase();
}

/**
 * Reads a stored manifest, or null when it is not one this build trusts.
 *
 * Unlike the settings normaliser this is strict: a manifest is what the
 * downloader checks a model bundle against, so an unknown key means a
 * different format, and an oversized field means something other than a
 * hash or a build name is in there. A value that fails is refused whole,
 * not repaired field by field.
 */
export function validateVoiceManifest(value: unknown): VoiceCloneManifest | null {
  if (!isPlainObject(value)) return null;
  const keys = Object.keys(value);
  if (keys.length !== MANIFEST_KEYS.length) return null;
  for (const key of keys) {
    if (!(MANIFEST_KEYS as readonly string[]).includes(key)) return null;
  }

  const engine = pickUnion(value.engine, VOICE_CLONE_ENGINES);
  const baseModel = manifestText(value.baseModel);
  const revision = manifestText(value.revision);
  const weightsSha256 = sha256Hex(value.weightsSha256);
  const refsSha256 = sha256Hex(value.refsSha256);
  const createdAt = asIsoString(value.createdAt);
  const license = manifestText(value.license);
  const device = manifestText(value.device);
  const version = value.version;
  if (!engine) return null;
  if (!baseModel || !revision || !weightsSha256 || !refsSha256) return null;
  if (!createdAt || !license || !device) return null;
  if (typeof version !== "number" || !Number.isSafeInteger(version) || version <= 0) return null;

  return {
    engine,
    baseModel,
    revision,
    weightsSha256,
    refsSha256,
    version,
    createdAt,
    license,
    device,
  };
}

/**
 * Builds the manifest a local download writes.
 *
 * It trims the build names and lowercases the hashes, then validates the
 * result through the same reader — a bundle that would not pass
 * `validateVoiceManifest` must not be written in the first place, so the
 * error is thrown here rather than discovered at load time.
 */
export function buildVoiceManifest(input: VoiceCloneManifest): VoiceCloneManifest {
  const candidate = {
    engine: input?.engine,
    baseModel: typeof input?.baseModel === "string" ? input.baseModel.trim() : input?.baseModel,
    revision: typeof input?.revision === "string" ? input.revision.trim() : input?.revision,
    weightsSha256:
      typeof input?.weightsSha256 === "string" ? input.weightsSha256.trim() : input?.weightsSha256,
    refsSha256: typeof input?.refsSha256 === "string" ? input.refsSha256.trim() : input?.refsSha256,
    version: input?.version,
    createdAt: input?.createdAt,
    license: typeof input?.license === "string" ? input.license.trim() : input?.license,
    device: typeof input?.device === "string" ? input.device.trim() : input?.device,
  };
  const manifest = validateVoiceManifest(candidate);
  if (!manifest) throw new Error("invalid voice manifest");
  return manifest;
}
