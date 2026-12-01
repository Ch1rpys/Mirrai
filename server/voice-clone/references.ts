/**
 * The reference clips a voice clone is built from (B7.7).
 *
 * A clone needs audio of the persona's own voice, and this module is the
 * one place that touches it: which stored voice notes could train a
 * clone, turning the picked ones into the 16 kHz mono WAV a local engine
 * takes, storing a clip the user uploads instead, and deleting those
 * uploads when the persona goes.
 *
 * Three rules shape everything here.
 *
 * The clips are private. A reference upload is written under the uploads
 * root so the existing owner-scoped `/uploads` guard already covers it —
 * `personas/<userId>/<personaId>/voice-samples/<sha256>.<ext>` is the
 * same `personas/<owner>/<persona>/...` shape the guard checks, so no
 * second access rule has to be written. No path that comes from outside
 * is ever used as an absolute path; a key is turned into a path only
 * after it matches the exact shape this module writes, and the resolved
 * directory is compared against its realpath so a symlink cannot walk
 * the read or the delete out of the persona's own directory.
 *
 * The files are temporary where they can be. The converted WAVs live in
 * a work directory the caller owns and must delete (the trainer needs
 * them after this returns). The uploads persist because the cloud clone
 * submits the same file later; they are deleted with the persona.
 *
 * And nothing here downloads or calls out. The only external command is
 * ffmpeg, which is local and optional: a clip whose silence cannot be
 * measured is still listed, it just cannot score as ready.
 */
import { createHash } from "node:crypto";
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  MAX_CLIP_SECONDS,
  MAX_REFERENCE_CLIPS,
  MAX_REFERENCE_SECONDS,
  MAX_UPLOAD_BYTES,
  MIN_CLIP_SECONDS,
  MIN_REFERENCE_SECONDS,
  VOICE_CLONE_UPLOAD_EXTENSIONS,
  VOICE_CLONE_UPLOAD_MIMES,
  referenceQuality,
  type VoiceCloneErrorCode,
  type VoiceCloneQualityReason,
} from "@shared/voice-clone";
import type { Media } from "../../drizzle/schema";
import { listMedia } from "../db";
import {
  probe as probeMedia,
  silenceRatio,
  toWav16k as convertToWav16k,
  type MediaProbe,
} from "../_core/ffmpeg";
import { ENV } from "../_core/env";
import { fileExtension, resolveUploadPath } from "../_core/filename";

/** The directory one persona's reference uploads live in, under `personas/<u>/<p>/`. */
const REFERENCE_UPLOAD_FOLDER = "voice-samples";

/**
 * The key shape this module writes.
 *
 * A key is not a path the client chose: it is the name of a file this
 * module made, in a directory named by two numeric ids. Anything that
 * does not match — a `..`, an absolute path, another persona's id, a
 * subdirectory — is refused before it reaches the filesystem.
 */
const REFERENCE_UPLOAD_KEY =
  /^personas\/(\d{1,10})\/(\d{1,10})\/voice-samples\/([A-Za-z0-9][A-Za-z0-9._-]{0,199})$/;

/** One transcript is copied into an upload sidecar; this is its ceiling. */
const MAX_SIDECAR_TRANSCRIPT_CHARS = 20_000;

const SHA256_HEX = /^[0-9a-f]{64}$/;

const ALLOWED_UPLOAD_EXTENSIONS = new Set<string>(VOICE_CLONE_UPLOAD_EXTENSIONS);
const ALLOWED_UPLOAD_MIMES = new Set<string>(VOICE_CLONE_UPLOAD_MIMES);

/**
 * Why a reference clip is not ready to train on.
 *
 * The shared reasons come from `referenceQuality`; the two extra ones
 * exist because this module can know less than the quality function
 * assumes — a row without a duration, or a file whose silence ffmpeg
 * could not measure. Treating "unknown" as "bad" would be wrong about
 * the clip; treating it as "good" would train on something never
 * checked, so it is a reason instead.
 */
export type VoiceReferenceQualityReason =
  | VoiceCloneQualityReason
  | "duration-missing"
  | "silence-unknown";

/** One stored voice note, judged as a possible reference clip. */
export interface VoiceReferenceCandidate {
  mediaId: number;
  fileKey: string;
  /** The protected URL the clip is served from. */
  url: string;
  mime: string | null;
  /** The stored duration; 0 when the row has none. */
  durationSec: number;
  transcript: string | null;
  hasTranscript: boolean;
  /** The share of the clip that is silence, 0–1; null when it could not be measured. */
  silenceRatio: number | null;
  quality: {
    ok: boolean;
    score: number;
    reasons: VoiceReferenceQualityReason[];
  };
}

export interface ListVoiceReferencesInput {
  personaId: number;
  userId: number;
  /**
   * Measures the silence share of one stored clip, by its relative key.
   *
   * Tests inject this; production leaves it out and the local ffmpeg is
   * used (through `silenceRatio`, which resolves the key against the
   * uploads directory). A failure is "unknown", never a listing error.
   */
  silenceRatioFor?: (fileKey: string) => Promise<number | null>;
}

/** One prepared reference clip: a WAV the training engine can read. */
export interface PreparedReferenceFile {
  /** Absolute path to the converted WAV. */
  path: string;
  /** The stored media row this came from; absent for an uploaded clip. */
  mediaId?: number;
  /** The converted clip's length, from ffmpeg. */
  seconds: number;
  /** SHA-256 of the converted WAV's bytes. */
  sha256: string;
}

export interface PreparedReferenceAudio {
  files: PreparedReferenceFile[];
  totalSeconds: number;
  /**
   * The digest the local manifest stores as `refsSha256`.
   *
   * It covers the converted clips and nothing else: the per-file hashes
   * are sorted before they are combined, so picking the same set of
   * clips in a different order produces the same value and a model
   * bundle can be checked against the audio it was trained on.
   */
  refsSha256: string;
  /** Set when the reference was one uploaded clip rather than media rows. */
  uploadKey?: string;
}

export interface PrepareReferenceAudioInput {
  personaId: number;
  userId: number;
  /** Stored voice notes to use; at most {@link MAX_REFERENCE_CLIPS}. */
  mediaIds?: number[];
  /** An uploaded clip saved by {@link saveReferenceUpload}. */
  uploadKey?: string;
  /**
   * The transcript of the uploaded clip, when the caller already has it.
   *
   * The sidecar written by {@link saveReferenceUpload} is preferred; this
   * is the case where the caller got the words after the upload (the
   * transcript task types the stored note, not the raw upload).
   */
  uploadTranscript?: string;
  /** Whether every clip must have a transcript; defaults to true for local training. */
  requireTranscript?: boolean;
  /**
   * The directory the converted WAVs are written into.
   *
   * Omitted means a fresh directory under the OS temp dir is created and
   * the caller owns it: it must delete `path.dirname(files[0].path)`
   * once the trainer is done, because the clips are not cleaned up here.
   */
  workDir?: string;
  /** Test seam; production uses the local ffmpeg probe. */
  probe?: (input: string) => Promise<MediaProbe | null>;
  /** Test seam; production uses the local ffmpeg converter. */
  toWav16k?: (input: string, output: string) => Promise<string>;
}

export interface SaveReferenceUploadInput {
  personaId: number;
  userId: number;
  buffer: Buffer;
  mime: string;
  fileName: string;
  transcript?: string;
}

export interface SavedReferenceUpload {
  uploadKey: string;
  /** The clip's length in whole seconds, as ffmpeg measured it. */
  seconds: number;
}

export interface ReadReferenceUploadInput {
  personaId: number;
  userId: number;
  uploadKey: string;
}

/** What {@link readReferenceUpload} knows about a stored upload. */
export interface ReferenceUploadInfo {
  transcript?: string;
  seconds: number;
}

export interface DeleteVoiceReferenceUploadsInput {
  userId: number;
  personaId: number;
}

/**
 * An error a caller can turn back into a voice-clone message.
 *
 * The `code` is one of the shared codes so the client can render the
 * copy key it already has. A few failures here are internal invariants
 * rather than user decisions (a tampered key, a directory that is not
 * the persona's); those use `no-reference` because the outcome is the
 * same — there is no usable reference left — and the message says what
 * happened without naming any file or content.
 */
export class VoiceReferenceError extends Error {
  readonly code: VoiceCloneErrorCode;

  constructor(code: VoiceCloneErrorCode, message: string) {
    super(message);
    this.name = "VoiceReferenceError";
    this.code = code;
  }
}

/** The sidecar JSON stored next to an uploaded clip. */
interface ReferenceUploadSidecar {
  sha256: string;
  durationSec: number;
  mime?: string;
  transcript?: string;
}

/** A directory that has been checked to belong to the persona it is named for. */
interface OwnedReferenceDirectory {
  /** Lexical absolute path under the uploads root. */
  dir: string;
  /** The same directory with symlinks resolved. */
  realDir: string;
}

function sha256Hex(data: Buffer | string): string {
  return createHash("sha256").update(data).digest("hex");
}

function isInsideRoot(root: string, candidate: string): boolean {
  return candidate === root || candidate.startsWith(root + path.sep);
}

function normalizeTranscript(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const text = value.trim();
  return text ? text : null;
}

/** The `personas/<userId>/<personaId>/voice-samples` key prefix. */
function referenceDirectoryKey(userId: number, personaId: number): string {
  return `personas/${userId}/${personaId}/${REFERENCE_UPLOAD_FOLDER}`;
}

function referenceDirectoryPath(userId: number, personaId: number): string {
  return path.join(
    path.resolve(ENV.uploadDir),
    "personas",
    String(userId),
    String(personaId),
    REFERENCE_UPLOAD_FOLDER,
  );
}

function assertOwnerId(value: number, label: string): void {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new VoiceReferenceError("no-reference", `A valid ${label} is required.`);
  }
}

/** The message key prefix shape, normalized to forward slashes on every OS. */
function relativeKeyShape(root: string, candidate: string): string {
  return path.relative(root, candidate).split(path.sep).join("/");
}

function assertOwnedDirectory(
  realRoot: string,
  realDir: string,
  userId: number,
  personaId: number,
  code: VoiceCloneErrorCode,
  message: string,
): void {
  const expected = referenceDirectoryKey(userId, personaId);
  if (!isInsideRoot(realRoot, realDir)) throw new VoiceReferenceError(code, message);
  if (relativeKeyShape(realRoot, realDir) !== expected) {
    throw new VoiceReferenceError(code, message);
  }
}

/**
 * Resolves a directory that must already exist, and refuses one that is
 * a symlink escape from the uploads root or from the persona's slot.
 */
async function resolveOwnedReferenceDirectory(
  userId: number,
  personaId: number,
): Promise<OwnedReferenceDirectory> {
  assertOwnerId(userId, "user id");
  assertOwnerId(personaId, "persona id");
  const root = path.resolve(ENV.uploadDir);
  const realRoot = await realpath(root).catch(() => null);
  if (!realRoot) {
    throw new VoiceReferenceError("no-reference", "The uploads directory is not available.");
  }
  const dir = referenceDirectoryPath(userId, personaId);
  const realDir = await realpath(dir).catch(() => null);
  if (!realDir) {
    throw new VoiceReferenceError("no-reference", "The reference clip directory is not available.");
  }
  assertOwnedDirectory(
    realRoot,
    realDir,
    userId,
    personaId,
    "no-reference",
    "The reference clip directory does not belong to this persona.",
  );
  return { dir, realDir };
}

/**
 * Creates the persona's reference directory if needed and checks its
 * real path, then returns it. Used before writing an upload.
 */
async function ensureOwnedReferenceDirectory(
  userId: number,
  personaId: number,
): Promise<OwnedReferenceDirectory> {
  assertOwnerId(userId, "user id");
  assertOwnerId(personaId, "persona id");
  const dir = referenceDirectoryPath(userId, personaId);
  try {
    await mkdir(dir, { recursive: true, mode: 0o700 });
    // `mkdir` only applies the mode to directories it creates; a directory
    // left from an older version is corrected here.
    await chmod(dir, 0o700);
  } catch {
    throw new VoiceReferenceError("upload-unsupported", "The reference clip could not be stored.");
  }
  const root = path.resolve(ENV.uploadDir);
  const realRoot = await realpath(root).catch(() => null);
  const realDir = await realpath(dir).catch(() => null);
  if (!realRoot || !realDir) {
    throw new VoiceReferenceError("upload-unsupported", "The reference clip could not be stored.");
  }
  assertOwnedDirectory(
    realRoot,
    realDir,
    userId,
    personaId,
    "upload-unsupported",
    "The reference clip could not be stored.",
  );
  return { dir, realDir };
}

/** The default silence measurement: the local ffmpeg, by relative key. */
async function measureSilence(fileKey: string): Promise<number | null> {
  try {
    const report = await silenceRatio(fileKey);
    if (!report || !Number.isFinite(report.ratio)) return null;
    return Math.min(1, Math.max(0, report.ratio));
  } catch {
    return null;
  }
}

/**
 * Scores one candidate, keeping "the number is missing" separate from
 * "the clip is bad".
 *
 * The shared quality function treats a missing duration as zero and a
 * missing silence ratio as fully silent, which is the right ranking
 * (unknown clips sort last) but the wrong explanation. The reasons this
 * returns say what could not be measured instead.
 */
function scoreCandidate(input: {
  durationSec: number;
  silenceRatio: number | null;
  hasTranscript: boolean;
}): VoiceReferenceCandidate["quality"] {
  const durationMissing = !(input.durationSec > 0);
  const silenceUnknown = input.silenceRatio === null;
  const measured = referenceQuality({
    durationSec: input.durationSec,
    silenceRatio: input.silenceRatio ?? 1,
    hasTranscript: input.hasTranscript,
  });
  const reasons: VoiceReferenceQualityReason[] = [];
  if (durationMissing) reasons.push("duration-missing");
  if (silenceUnknown) reasons.push("silence-unknown");
  for (const reason of measured.reasons) {
    if (durationMissing && reason === "reference-too-short") continue;
    if (silenceUnknown && reason === "reference-too-silent") continue;
    reasons.push(reason);
  }
  return {
    ok: !durationMissing && !silenceUnknown && measured.ok,
    score: measured.score,
    reasons,
  };
}

/** The media row's key, cleaned; null when it cannot name an upload. */
function normalizeMediaFileKey(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const key = value.trim().replace(/^\/+/, "");
  return key ? key : null;
}

/**
 * Lists the stored voice notes that could be reference clips, best first.
 *
 * Only the other person's own voice notes are candidates: a clone of the
 * user's voice made from the user's own messages would be a different
 * feature with a different consent.
 *
 * Nothing here throws for a bad clip. A row whose file ffmpeg cannot read
 * is still listed — with a `silence-unknown` reason — because the user is
 * asked to pick three clips and hiding a broken one only makes the
 * remaining list look complete.
 */
export async function listVoiceReferences(
  input: ListVoiceReferencesInput,
): Promise<VoiceReferenceCandidate[]> {
  const { personaId, userId, silenceRatioFor } = input;
  assertOwnerId(personaId, "persona id");
  assertOwnerId(userId, "user id");

  const rows: Media[] = await listMedia(personaId, userId, {
    kind: "voice",
    fromThem: true,
  });
  const measure = silenceRatioFor ?? measureSilence;
  // One measurement per file: a re-import can leave two rows pointing at
  // the same bytes, and ffmpeg is the expensive part of this function.
  const silenceCache = new Map<string, number | null>();
  const candidates: VoiceReferenceCandidate[] = [];

  for (const row of rows) {
    const fileKey = normalizeMediaFileKey(row.fileKey);
    if (!fileKey) continue;

    const durationSec = Number(row.durationSec);
    const transcript = normalizeTranscript(row.transcript);

    let silence: number | null;
    if (silenceCache.has(fileKey)) {
      silence = silenceCache.get(fileKey) ?? null;
    } else {
      try {
        const measured = await measure(fileKey);
        silence =
          measured !== null && Number.isFinite(measured)
            ? Math.min(1, Math.max(0, measured))
            : null;
      } catch {
        silence = null;
      }
      silenceCache.set(fileKey, silence);
    }

    candidates.push({
      mediaId: row.id,
      fileKey,
      url: `/uploads/${fileKey}`,
      mime: typeof row.mime === "string" ? row.mime : null,
      // A zero or missing duration is kept as 0; the score says it is unknown.
      durationSec: Number.isFinite(durationSec) && durationSec > 0 ? durationSec : 0,
      transcript,
      hasTranscript: transcript !== null,
      silenceRatio: silence,
      quality: scoreCandidate({
        durationSec: Number.isFinite(durationSec) && durationSec > 0 ? durationSec : 0,
        silenceRatio: silence,
        hasTranscript: transcript !== null,
      }),
    });
  }

  candidates.sort(
    (left, right) =>
      right.quality.score - left.quality.score ||
      right.durationSec - left.durationSec ||
      left.mediaId - right.mediaId,
  );
  return candidates;
}

/**
 * Turns a stored media row's key into an absolute path under the uploads
 * root, refusing anything that resolves outside it.
 *
 * The key is written by the importer, not the client, but it is still
 * data; `resolveUploadPath` is the lexical guard and the realpath check
 * is the one a symlink cannot pass.
 */
async function resolveMediaSourcePath(fileKey: string): Promise<string> {
  const key = typeof fileKey === "string" ? fileKey.trim() : "";
  if (
    !key ||
    path.isAbsolute(key) ||
    key.startsWith("/") ||
    key.startsWith("\\") ||
    key.includes("\\") ||
    key.includes("\u0000")
  ) {
    throw new VoiceReferenceError("no-reference", "A reference clip could not be read.");
  }
  let absolute: string;
  try {
    absolute = resolveUploadPath(ENV.uploadDir, key);
  } catch {
    throw new VoiceReferenceError("no-reference", "A reference clip could not be read.");
  }
  const root = path.resolve(ENV.uploadDir);
  const realRoot = await realpath(root).catch(() => null);
  const realFile = await realpath(absolute).catch(() => null);
  if (!realRoot || !realFile || !isInsideRoot(realRoot, realFile)) {
    throw new VoiceReferenceError("no-reference", "A reference clip could not be read.");
  }
  const info = await stat(realFile).catch(() => null);
  if (!info?.isFile()) {
    throw new VoiceReferenceError("no-reference", "A reference clip could not be read.");
  }
  return absolute;
}

/**
 * Resolves an upload key to its absolute path.
 *
 * The key is matched against the exact shape this module writes before
 * it becomes a path: two numeric ids that must equal the caller's, the
 * `voice-samples` segment, and one plain file name. The file is then
 * checked through its realpath, so a symlink sitting under the right
 * name cannot point the read somewhere else.
 */
export async function resolveReferenceUploadPath(
  userId: number,
  personaId: number,
  uploadKey: string,
): Promise<string> {
  assertOwnerId(userId, "user id");
  assertOwnerId(personaId, "persona id");
  const key = typeof uploadKey === "string" ? uploadKey.trim() : "";
  const match = key ? REFERENCE_UPLOAD_KEY.exec(key) : null;
  if (!match) {
    throw new VoiceReferenceError(
      "no-reference",
      "That reference upload key does not belong to this persona.",
    );
  }
  if (Number(match[1]) !== userId || Number(match[2]) !== personaId) {
    throw new VoiceReferenceError(
      "no-reference",
      "That reference upload key does not belong to this persona.",
    );
  }
  const extension = fileExtension(match[3]);
  if (!ALLOWED_UPLOAD_EXTENSIONS.has(extension)) {
    throw new VoiceReferenceError(
      "no-reference",
      "That reference upload key does not belong to this persona.",
    );
  }

  const directory = await resolveOwnedReferenceDirectory(userId, personaId);
  const absolute = path.join(directory.dir, match[3]);
  const realFile = await realpath(absolute).catch(() => null);
  if (!realFile || !isInsideRoot(directory.realDir, realFile)) {
    throw new VoiceReferenceError("no-reference", "The uploaded reference clip is not available.");
  }
  const info = await stat(realFile).catch(() => null);
  if (!info?.isFile()) {
    throw new VoiceReferenceError("no-reference", "The uploaded reference clip is not available.");
  }
  return absolute;
}

function sidecarPathFor(audioPath: string): string {
  const extension = path.extname(audioPath);
  const stem = path.basename(audioPath, extension);
  return path.join(path.dirname(audioPath), `${stem}.json`);
}

/**
 * Reads and validates the sidecar written by {@link saveReferenceUpload}.
 *
 * A missing, malformed or symlinked sidecar is simply "no sidecar": the
 * audio is still usable, it only loses the transcript and the stored
 * duration, and the reader falls back to ffmpeg.
 */
async function readReferenceSidecar(
  realDir: string,
  audioPath: string,
): Promise<ReferenceUploadSidecar | null> {
  const candidate = sidecarPathFor(audioPath);
  try {
    const realSidecar = await realpath(candidate);
    if (!isInsideRoot(realDir, realSidecar)) return null;
    const parsed: unknown = JSON.parse(await readFile(realSidecar, "utf8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const record = parsed as Record<string, unknown>;
    const sha256 =
      typeof record.sha256 === "string" && SHA256_HEX.test(record.sha256.trim())
        ? record.sha256.trim().toLowerCase()
        : null;
    const durationSec =
      typeof record.durationSec === "number" &&
      Number.isFinite(record.durationSec) &&
      record.durationSec > 0
        ? record.durationSec
        : null;
    if (!sha256 || durationSec === null) return null;
    const transcript =
      normalizeTranscript(record.transcript)?.slice(0, MAX_SIDECAR_TRANSCRIPT_CHARS) ?? undefined;
    const mime = typeof record.mime === "string" && record.mime.trim() ? record.mime.trim() : undefined;
    return {
      sha256,
      durationSec: Math.round(durationSec),
      ...(mime !== undefined ? { mime } : {}),
      ...(transcript !== undefined ? { transcript } : {}),
    };
  } catch {
    return null;
  }
}

interface LoadedReferenceUpload {
  /** Lexical absolute path inside the uploads root. */
  audioPath: string;
  transcript: string | null;
  /** The sidecar's measured length, when one was found and was valid. */
  seconds: number | null;
  /** The sidecar's digest of the bytes, when one was found and was valid. */
  sha256: string | null;
}

/** Resolves an upload and its sidecar with the ownership checks applied. */
async function loadReferenceUpload(
  input: ReadReferenceUploadInput,
): Promise<LoadedReferenceUpload> {
  const { userId, personaId, uploadKey } = input;
  const audioPath = await resolveReferenceUploadPath(userId, personaId, uploadKey);
  const realDir = await realpath(path.dirname(audioPath)).catch(() => null);
  const sidecar = realDir ? await readReferenceSidecar(realDir, audioPath) : null;
  return {
    audioPath,
    transcript: sidecar?.transcript ?? null,
    seconds: sidecar?.durationSec ?? null,
    sha256: sidecar?.sha256 ?? null,
  };
}

/**
 * What the UI needs to show a stored upload: its transcript, if it had
 * one, and its length.
 *
 * A sidecar is written by {@link saveReferenceUpload}; without one the
 * length is probed from the file itself. The owner check is the same as
 * every other read in this module, which is why the caller passes the
 * persona rather than just the opaque key.
 */
export async function readReferenceUpload(
  input: ReadReferenceUploadInput,
): Promise<ReferenceUploadInfo> {
  const loaded = await loadReferenceUpload(input);
  let seconds = loaded.seconds;
  if (seconds === null) {
    const info = await probeMedia(loaded.audioPath).catch(() => null);
    if (!info?.durationSec || !Number.isFinite(info.durationSec) || info.durationSec <= 0) {
      throw new VoiceReferenceError(
        "upload-unsupported",
        "The uploaded clip could not be read as audio.",
      );
    }
    seconds = Math.round(info.durationSec);
  }
  return {
    ...(loaded.transcript !== null ? { transcript: loaded.transcript } : {}),
    seconds,
  };
}

/** Removes a file or directory tree, for the paths that clean up after themselves. */
async function removeQuietly(target: string): Promise<void> {
  await rm(target, { recursive: true, force: true }).catch(() => undefined);
}

/**
 * Stores a clip the user uploaded instead of picking stored notes.
 *
 * The buffer is validated before anything is written: size, container
 * and MIME. The file then goes to a content-addressed name under the
 * persona's `voice-samples` directory with owner-only permissions, and
 * ffmpeg measures it — an upload that cannot be decoded, or that is
 * outside the total-length range a clone accepts, is removed again
 * rather than left as a file the next train would trip over.
 *
 * A sidecar JSON beside the audio keeps the digest, the measured length
 * and the transcript optional; it is what {@link readReferenceUpload}
 * and {@link prepareReferenceAudio} prefer over measuring again.
 */
export async function saveReferenceUpload(
  input: SaveReferenceUploadInput,
): Promise<SavedReferenceUpload> {
  const { personaId, userId, buffer } = input;
  assertOwnerId(userId, "user id");
  assertOwnerId(personaId, "persona id");

  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    throw new VoiceReferenceError("upload-unsupported", "The reference clip is empty.");
  }
  if (buffer.length > MAX_UPLOAD_BYTES) {
    throw new VoiceReferenceError(
      "upload-too-large",
      `A reference clip may not be larger than ${Math.floor(MAX_UPLOAD_BYTES / (1024 * 1024))} MB.`,
    );
  }
  const mime = typeof input.mime === "string" ? input.mime.split(";")[0]!.trim().toLowerCase() : "";
  if (!ALLOWED_UPLOAD_MIMES.has(mime)) {
    throw new VoiceReferenceError(
      "upload-unsupported",
      "Only MP3, M4A and WAV reference clips are accepted.",
    );
  }
  const extension = fileExtension(typeof input.fileName === "string" ? input.fileName : "");
  if (!ALLOWED_UPLOAD_EXTENSIONS.has(extension)) {
    throw new VoiceReferenceError(
      "upload-unsupported",
      "Only MP3, M4A and WAV reference clips are accepted.",
    );
  }
  const transcript = normalizeTranscript(input.transcript)?.slice(
    0,
    MAX_SIDECAR_TRANSCRIPT_CHARS,
  );

  const directory = await ensureOwnedReferenceDirectory(userId, personaId);
  const digest = sha256Hex(buffer);
  const audioPath = path.join(directory.dir, `${digest}${extension}`);
  const sidecarPath = path.join(directory.dir, `${digest}.json`);
  const overwrote = await stat(audioPath).then(
    (info) => info.isFile(),
    () => false,
  );

  try {
    await writeFile(audioPath, buffer, { mode: 0o600 });
    await chmod(audioPath, 0o600);
  } catch {
    throw new VoiceReferenceError("upload-unsupported", "The reference clip could not be stored.");
  }

  /** Keeps the failure paths from leaving an unvalidated file behind. */
  const discardNewFile = async (): Promise<void> => {
    if (!overwrote) await removeQuietly(audioPath);
  };

  const info = await probeMedia(audioPath).catch(() => null);
  const duration = info?.durationSec;
  if (!info || !info.hasAudio || !duration || !Number.isFinite(duration) || duration <= 0) {
    await discardNewFile();
    throw new VoiceReferenceError(
      "upload-unsupported",
      "The uploaded clip could not be read as audio.",
    );
  }
  if (duration < MIN_REFERENCE_SECONDS) {
    await discardNewFile();
    throw new VoiceReferenceError(
      "reference-too-short",
      `A reference clip must be at least ${MIN_REFERENCE_SECONDS} seconds long.`,
    );
  }
  if (duration > MAX_REFERENCE_SECONDS) {
    await discardNewFile();
    throw new VoiceReferenceError(
      "reference-too-long",
      `A reference clip may be at most ${MAX_REFERENCE_SECONDS} seconds long.`,
    );
  }

  const seconds = Math.round(duration);
  const sidecar: ReferenceUploadSidecar = {
    sha256: digest,
    durationSec: seconds,
    mime,
    ...(transcript !== undefined ? { transcript } : {}),
  };
  try {
    await writeFile(sidecarPath, `${JSON.stringify(sidecar, null, 2)}\n`, { mode: 0o600 });
    await chmod(sidecarPath, 0o600);
  } catch {
    await discardNewFile();
    throw new VoiceReferenceError("upload-unsupported", "The reference clip could not be stored.");
  }

  return {
    uploadKey: `personas/${userId}/${personaId}/${REFERENCE_UPLOAD_FOLDER}/${digest}${extension}`,
    seconds,
  };
}

/** The digest the local manifest records for a set of prepared clips. */
function combineReferenceHashes(hashes: readonly string[]): string {
  const sorted = [...hashes].sort();
  const combined = createHash("sha256");
  sorted.forEach((hash, index) => {
    combined.update(`${index}:${hash}\n`);
  });
  return combined.digest("hex");
}

interface ReferenceSource {
  sourcePath: string;
  mediaId?: number;
  transcript: string | null;
}

/** The media rows selected as references, in the caller's order. */
async function resolveMediaReferenceSources(input: {
  personaId: number;
  userId: number;
  mediaIds: number[];
  requireTranscript: boolean;
}): Promise<ReferenceSource[]> {
  const { personaId, userId, requireTranscript } = input;
  const rows = await listMedia(personaId, userId, { kind: "voice", fromThem: true });
  const byId = new Map<number, Media>();
  for (const row of rows) byId.set(row.id, row);

  const sources: ReferenceSource[] = [];
  for (const mediaId of input.mediaIds) {
    const row = byId.get(mediaId);
    if (!row) {
      throw new VoiceReferenceError(
        "no-reference",
        "One of the selected reference clips no longer exists.",
      );
    }
    const fileKey = normalizeMediaFileKey(row.fileKey);
    if (!fileKey) {
      throw new VoiceReferenceError(
        "no-reference",
        "One of the selected reference clips no longer exists.",
      );
    }
    const transcript = normalizeTranscript(row.transcript);
    if (requireTranscript && !transcript) {
      throw new VoiceReferenceError(
        "reference-no-transcript",
        "Every reference clip needs a transcript before a local voice can be trained.",
      );
    }
    sources.push({
      sourcePath: await resolveMediaSourcePath(fileKey),
      mediaId,
      transcript,
    });
  }
  return sources;
}

/**
 * Prepares the WAV files a local training run needs.
 *
 * Exactly one of `mediaIds` and `uploadKey` says where the audio comes
 * from; a clip rule is enforced here rather than only in the UI, because
 * the engine is a real caller too. Each clip is converted to the one
 * format the engine takes, checked against the per-clip and total
 * length bounds, and hashed; the combined digest is what the manifest
 * stores. The transcripts are required for local training (they are how
 * the engine checks what it heard), which is why a selected clip without
 * words is an error here and a warning in the listing.
 *
 * A work directory is created under the OS temp dir when none is given.
 * The converted files are intentionally not deleted: the trainer reads
 * them after this returns, so the caller must delete the directory.
 */
export async function prepareReferenceAudio(
  input: PrepareReferenceAudioInput,
): Promise<PreparedReferenceAudio> {
  const { personaId, userId } = input;
  assertOwnerId(personaId, "persona id");
  assertOwnerId(userId, "user id");

  const hasMediaIds = input.mediaIds !== undefined;
  const hasUploadKey = input.uploadKey !== undefined;
  if (!hasMediaIds && !hasUploadKey) {
    throw new VoiceReferenceError("no-reference", "Provide at least one reference clip.");
  }
  if (hasMediaIds && hasUploadKey) {
    throw new VoiceReferenceError(
      "too-many-references",
      "Use either stored clips or one uploaded clip, not both.",
    );
  }

  const requireTranscript = input.requireTranscript !== false;
  let sources: ReferenceSource[];
  let uploadKey: string | undefined;

  if (hasMediaIds) {
    const ids = input.mediaIds;
    if (!Array.isArray(ids) || ids.length === 0) {
      throw new VoiceReferenceError("no-reference", "Provide at least one reference clip.");
    }
    if (ids.length > MAX_REFERENCE_CLIPS) {
      throw new VoiceReferenceError(
        "too-many-references",
        `A clone takes at most ${MAX_REFERENCE_CLIPS} reference clips.`,
      );
    }
    const uniqueIds: number[] = [];
    for (const id of ids) {
      if (!Number.isSafeInteger(id) || id <= 0) {
        throw new VoiceReferenceError(
          "no-reference",
          "One of the selected reference clips no longer exists.",
        );
      }
      if (!uniqueIds.includes(id)) uniqueIds.push(id);
    }
    sources = await resolveMediaReferenceSources({
      personaId,
      userId,
      mediaIds: uniqueIds,
      requireTranscript,
    });
  } else {
    const key = typeof input.uploadKey === "string" ? input.uploadKey.trim() : "";
    if (!key) {
      throw new VoiceReferenceError("no-reference", "Provide at least one reference clip.");
    }
    const loaded = await loadReferenceUpload({ personaId, userId, uploadKey: key });
    const transcript =
      normalizeTranscript(input.uploadTranscript)?.slice(0, MAX_SIDECAR_TRANSCRIPT_CHARS) ??
      loaded.transcript;
    if (requireTranscript && !transcript) {
      throw new VoiceReferenceError(
        "reference-no-transcript",
        "The uploaded reference clip needs a transcript before a local voice can be trained.",
      );
    }
    /**
     * The sidecar's digest is checked against the bytes on disk.
     *
     * It is the only thing tying the key back to what the user uploaded:
     * a file swapped in after the upload would be trained on with the
     * words of the original, and the manifest would record a digest of
     * audio the user never chose.
     */
    if (loaded.sha256 !== null) {
      const onDisk = await readFile(loaded.audioPath).catch(() => null);
      if (!onDisk || sha256Hex(onDisk) !== loaded.sha256) {
        throw new VoiceReferenceError(
          "no-reference",
          "The uploaded reference clip has changed since it was saved.",
        );
      }
    }
    sources = [{ sourcePath: loaded.audioPath, transcript }];
    uploadKey = key;
  }

  const probe = input.probe ?? probeMedia;
  const toWav16k = input.toWav16k ?? convertToWav16k;

  let workDirectory: string;
  let ownsWorkDirectory = false;
  try {
    if (input.workDir !== undefined) {
      workDirectory = path.resolve(input.workDir);
      await mkdir(workDirectory, { recursive: true });
    } else {
      workDirectory = await mkdtemp(path.join(tmpdir(), "mirrai-voice-refs-"));
      ownsWorkDirectory = true;
    }
  } catch {
    throw new VoiceReferenceError(
      "upload-unsupported",
      "The reference clips could not be prepared.",
    );
  }

  try {
    const files: PreparedReferenceFile[] = [];
    for (const [index, source] of sources.entries()) {
      const target = path.join(workDirectory, `ref-${index}.wav`);
      let converted: string;
      try {
        converted = await toWav16k(source.sourcePath, target);
      } catch {
        throw new VoiceReferenceError(
          "upload-unsupported",
          "A reference clip could not be converted to audio.",
        );
      }
      const info = await probe(converted).catch(() => null);
      const seconds = info?.durationSec;
      if (!seconds || !Number.isFinite(seconds) || seconds <= 0) {
        throw new VoiceReferenceError(
          "upload-unsupported",
          "A reference clip could not be read after conversion.",
        );
      }
      if (seconds < MIN_CLIP_SECONDS) {
        throw new VoiceReferenceError(
          "reference-too-short",
          `A reference clip must be at least ${MIN_CLIP_SECONDS} seconds long.`,
        );
      }
      if (seconds > MAX_CLIP_SECONDS) {
        throw new VoiceReferenceError(
          "reference-too-long",
          `A reference clip may be at most ${MAX_CLIP_SECONDS} seconds long.`,
        );
      }
      let bytes: Buffer;
      try {
        bytes = await readFile(converted);
      } catch {
        throw new VoiceReferenceError(
          "upload-unsupported",
          "A reference clip could not be read after conversion.",
        );
      }
      files.push({
        path: converted,
        ...(source.mediaId !== undefined ? { mediaId: source.mediaId } : {}),
        seconds,
        sha256: sha256Hex(bytes),
      });
    }

    const totalSeconds = Math.round(files.reduce((sum, file) => sum + file.seconds, 0) * 1000) / 1000;
    if (totalSeconds < MIN_REFERENCE_SECONDS) {
      throw new VoiceReferenceError(
        "reference-too-short",
        `The reference clips must add up to at least ${MIN_REFERENCE_SECONDS} seconds.`,
      );
    }
    if (totalSeconds > MAX_REFERENCE_SECONDS) {
      throw new VoiceReferenceError(
        "reference-too-long",
        `The reference clips may add up to at most ${MAX_REFERENCE_SECONDS} seconds.`,
      );
    }

    return {
      files,
      totalSeconds,
      refsSha256: combineReferenceHashes(files.map((file) => file.sha256)),
      ...(uploadKey !== undefined ? { uploadKey } : {}),
    };
  } catch (error) {
    // A working directory this call created is ours to clean when the
    // preparation fails; one the caller passed is the caller's.
    if (ownsWorkDirectory) await removeQuietly(workDirectory);
    throw error;
  }
}

/** Walks a directory counting the regular files in it, without following links. */
async function countFiles(directory: string): Promise<number> {
  let count = 0;
  const entries = await readdir(directory, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (entry.isFile()) count += 1;
    else if (entry.isDirectory()) count += await countFiles(path.join(directory, entry.name));
  }
  return count;
}

/**
 * Removes one persona's uploaded reference clips, returning how many
 * files went away.
 *
 * Called when the persona is deleted. The directory is derived from the
 * two ids and checked through its realpath first, so a symlink placed
 * where the directory belongs cannot make this delete somebody else's
 * files.
 */
export async function deleteVoiceReferenceUploads(
  input: DeleteVoiceReferenceUploadsInput,
): Promise<number> {
  const { userId, personaId } = input;
  assertOwnerId(userId, "user id");
  assertOwnerId(personaId, "persona id");

  const root = path.resolve(ENV.uploadDir);
  const directory = referenceDirectoryPath(userId, personaId);
  // Nothing under that directory is the normal case for a persona that
  // never uploaded a clip.
  const info = await lstat(directory).catch(() => null);
  if (!info) return 0;
  if (!info.isDirectory()) {
    // A symlink is not a directory here: deleting through it would follow
    // the link, which is exactly the escape this refuses.
    throw new VoiceReferenceError(
      "no-reference",
      "Refusing to delete files outside the persona's reference clips.",
    );
  }
  const realRoot = await realpath(root).catch(() => null);
  const realDir = await realpath(directory).catch(() => null);
  if (!realRoot || !realDir) {
    throw new VoiceReferenceError(
      "no-reference",
      "Refusing to delete files outside the persona's reference clips.",
    );
  }
  assertOwnedDirectory(
    realRoot,
    realDir,
    userId,
    personaId,
    "no-reference",
    "Refusing to delete files outside the persona's reference clips.",
  );
  const removed = await countFiles(realDir);
  await rm(realDir, { recursive: true, force: true });
  return removed;
}
