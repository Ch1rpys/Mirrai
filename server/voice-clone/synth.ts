/**
 * Turning a persona's reply into audio in the cloned voice (B7.7).
 *
 * One entry point for both engines. Cloud synthesis sends the text and
 * the saved `voice_id` to MiniMax with the user's own key; local synthesis
 * sends the prepared reference clips and the text to the warm Qwen3-TTS
 * worker on this machine. The result is written under the owner-scoped
 * TTS cache and returned as a URL, so the chat message stores exactly what
 * every other voice note stores.
 *
 * A clone is only ever *considered* when the voice-notes layer is on, the
 * mode is local/cloud, the profile is ready and the consent version is
 * current — `voiceCloneEffective` owns that decision. If synthesis fails
 * the caller falls back to the neutral voice; nothing here pretends the
 * clone succeeded.
 */
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  MAX_REFERENCE_CLIPS,
  MIN_REFERENCE_SECONDS,
  totalReferenceSeconds,
  voiceCloneEffective,
  type VoiceCloneMode,
} from "@shared/voice-clone";
import type { PersonaSettings } from "@shared/persona-settings";
import { ENV } from "../_core/env";
import { hasFfmpeg } from "../_core/ffmpeg";
import { runBinary } from "../_core/run-binary";
import { subprocessEnvironment } from "../_core/subprocess-env";
import { listMedia } from "../db";
import { resolveVoiceApiKey } from "./cloud/credentials";
import { MinimaxVoiceError, synthesize as synthesizeCloudVoice } from "./cloud/minimax";
import { prepareReferenceAudio, type PreparedReferenceAudio } from "./references";
import { synthesizeLocalVoice } from "./local/server-manager";
import { readVoiceModel, resolveVoiceRuntime, voiceModelDir } from "./local/runtime";

export interface VoiceCloneSynthInput {
  userId: number;
  personaId: number;
  settings: PersonaSettings;
  /** Whether the voice-notes layer is on for this persona. */
  voiceNotesOn: boolean;
  text: string;
  /** Local engine only; a measured speaking-rate change. */
  speed?: number;
}

export interface VoiceCloneSynthResult {
  url: string;
  mode: "local" | "cloud";
  /** The digest of the reference set / voice id, for the manifest/log. */
  voiceFingerprint: string;
}

/** Why the configured clone could not speak this turn. */
export class VoiceCloneSynthError extends Error {
  constructor(
    message: string,
    readonly reason:
      | "not-effective"
      | "no-reference"
      | "local-unavailable"
      | "cloud-unavailable"
      | "cloud-error"
      | "local-error",
  ) {
    super(message);
    this.name = "VoiceCloneSynthError";
  }
}

function ttsRoot(): string {
  return path.join(ENV.uploadDir || "./uploads", "tts");
}

function cachePath(userId: number, digest: string, extension: string): string {
  return path.join(ttsRoot(), String(userId), `${digest}.${extension}`);
}

function cacheUrl(userId: number, digest: string, extension: string): string {
  return `/uploads/tts/${userId}/${digest}.${extension}`;
}

function digestOf(parts: Array<string | number>): string {
  return createHash("sha256").update(parts.join("\u0000")).digest("hex").slice(0, 32);
}

/** The transcripts of the selected media clips, joined for a clone prompt. */
async function referenceTranscripts(
  personaId: number,
  userId: number,
  mediaIds: number[],
): Promise<string[]> {
  const rows = await listMedia(personaId, userId, { kind: "voice", fromThem: true });
  const byId = new Map(rows.map((row) => [row.id, row]));
  const transcripts: string[] = [];
  for (const id of mediaIds) {
    const row = byId.get(id);
    const transcript = typeof row?.transcript === "string" ? row.transcript.trim() : "";
    if (!transcript) {
      throw new VoiceCloneSynthError(
        "The selected reference clip has no transcript.",
        "no-reference",
      );
    }
    transcripts.push(transcript);
  }
  return transcripts;
}

/** Converts the worker's WAV to MP3 when ffmpeg exists, otherwise keeps WAV. */
async function storeLocalAudio(
  userId: number,
  digest: string,
  wav: Buffer,
): Promise<{ path: string; extension: string }> {
  await mkdir(path.join(ttsRoot(), String(userId)), { recursive: true, mode: 0o700 });
  const wavPath = cachePath(userId, digest, "wav");
  await writeFile(wavPath, wav, { mode: 0o600 });
  if (!(await hasFfmpeg())) return { path: wavPath, extension: "wav" };
  const mp3Path = cachePath(userId, digest, "mp3");
  try {
    await runBinary(
      "ffmpeg",
      ["-y", "-hide_banner", "-loglevel", "error", "-i", wavPath, "-codec:a", "libmp3lame", "-q:a", "4", mp3Path],
      { env: subprocessEnvironment() },
    );
    await rm(wavPath, { force: true });
    return { path: mp3Path, extension: "mp3" };
  } catch {
    return { path: wavPath, extension: "wav" };
  }
}

async function storeCloudAudio(userId: number, digest: string, mp3: Buffer): Promise<{ path: string; extension: string }> {
  await mkdir(path.join(ttsRoot(), String(userId)), { recursive: true, mode: 0o700 });
  const target = cachePath(userId, digest, "mp3");
  await writeFile(target, mp3, { mode: 0o600 });
  return { path: target, extension: "mp3" };
}

/** Whether the local engine can run at all right now. */
export function localEngineStatus(): {
  runtime: boolean;
  model: boolean;
  modelDir: string;
  runtimeRoot: string | null;
} {
  const runtime = resolveVoiceRuntime();
  const modelDir = voiceModelDir({ runtimeRoot: runtime?.root ?? null });
  const model = readVoiceModel(modelDir).downloaded;
  return { runtime: runtime !== null, model, modelDir, runtimeRoot: runtime?.root ?? null };
}

/**
 * Synthesises one sentence in the configured cloned voice.
 *
 * The caller decides whether to fall back to the neutral voice; this
 * function throws rather than returning something that is not the voice
 * the user asked for.
 */
export async function synthesizeVoiceClone(
  input: VoiceCloneSynthInput,
): Promise<VoiceCloneSynthResult> {
  const settings = input.settings;
  const effective = voiceCloneEffective(settings.voiceClone, input.voiceNotesOn);
  if (!effective.mode || effective.mode === "off") {
    throw new VoiceCloneSynthError(
      effective.reason ?? "The voice clone is not in effect.",
      "not-effective",
    );
  }
  const mode: VoiceCloneMode = effective.mode;
  const text = input.text.trim();
  if (!text) throw new VoiceCloneSynthError("Nothing to synthesise.", "not-effective");

  if (mode === "cloud") {
    const cloud = settings.voiceClone?.cloud;
    const voiceId = typeof cloud?.voiceId === "string" ? cloud.voiceId.trim() : "";
    if (!voiceId) {
      throw new VoiceCloneSynthError("No cloud voice id is saved.", "cloud-unavailable");
    }
    const credentials = await resolveVoiceApiKey(input.userId);
    if (!credentials) {
      throw new VoiceCloneSynthError("No MiniMax API key is saved.", "cloud-unavailable");
    }
    const digest = digestOf(["cloud", voiceId, text, input.speed ?? 1]);
    const cached = cachePath(input.userId, digest, "mp3");
    if (existsSync(cached)) {
      return { url: cacheUrl(input.userId, digest, "mp3"), mode: "cloud", voiceFingerprint: digest };
    }
    try {
      const result = await synthesizeCloudVoice({
        apiKey: credentials.apiKey,
        baseUrl: credentials.baseUrl,
        voiceId,
        text,
        speed: input.speed ?? 1,
      });
      const stored = await storeCloudAudio(input.userId, digest, result.audio);
      return { url: cacheUrl(input.userId, digest, stored.extension), mode: "cloud", voiceFingerprint: digest };
    } catch (error) {
      const message =
        error instanceof MinimaxVoiceError ? error.message : "The cloud voice could not synthesise this turn.";
      throw new VoiceCloneSynthError(message, "cloud-error");
    }
  }

  // Local: prepare the reference clips (and their transcript), then ask
  // the warm worker. The work directory is removed after the call.
  const status = localEngineStatus();
  if (!status.runtime) {
    throw new VoiceCloneSynthError("The local voice runtime is not installed.", "local-unavailable");
  }
  if (!status.model) {
    throw new VoiceCloneSynthError("The local voice model has not been downloaded.", "local-unavailable");
  }

  const reference = settings.voiceClone?.reference;
  if (!reference) {
    throw new VoiceCloneSynthError("No reference clips are selected.", "no-reference");
  }
  const mediaIds = Array.isArray(reference.mediaIds) ? reference.mediaIds : undefined;
  const uploadKey = typeof reference.uploadKey === "string" ? reference.uploadKey : undefined;
  if (!mediaIds?.length && !uploadKey) {
    throw new VoiceCloneSynthError("No reference clips are selected.", "no-reference");
  }
  if (mediaIds && mediaIds.length > MAX_REFERENCE_CLIPS) {
    throw new VoiceCloneSynthError("Too many reference clips are selected.", "no-reference");
  }

  // A work directory this call owns: the prepared WAVs are temporary and
  // are removed below. Passing it in (rather than letting the reference
  // module create one) keeps the cleanup to a directory we created — a
  // path like /tmp must never be removed.
  const workDir = await mkdtemp(path.join(tmpdir(), "mirrai-voice-synth-"));
  let prepared: PreparedReferenceAudio | null = null;
  let transcripts: string[];
  try {
    prepared = await prepareReferenceAudio({
      personaId: input.personaId,
      userId: input.userId,
      ...(mediaIds ? { mediaIds } : { uploadKey: uploadKey! }),
      requireTranscript: true,
      workDir,
    });
    transcripts = mediaIds ? await referenceTranscripts(input.personaId, input.userId, mediaIds) : [];
    if (prepared.totalSeconds < MIN_REFERENCE_SECONDS) {
      throw new VoiceCloneSynthError("The reference clips are too short.", "no-reference");
    }
  } catch (error) {
    if (error instanceof VoiceCloneSynthError) throw error;
    throw new VoiceCloneSynthError(
      error instanceof Error ? error.message : "The reference clips could not be prepared.",
      "no-reference",
    );
  }

  const refText = transcripts.join(" ");
  const digest = digestOf(["local", prepared.refsSha256, text, input.speed ?? 1]);
  const cachedMp3 = cachePath(input.userId, digest, "mp3");
  const cachedWav = cachePath(input.userId, digest, "wav");
  if (existsSync(cachedMp3)) {
    return { url: cacheUrl(input.userId, digest, "mp3"), mode: "local", voiceFingerprint: digest };
  }
  if (existsSync(cachedWav)) {
    return { url: cacheUrl(input.userId, digest, "wav"), mode: "local", voiceFingerprint: digest };
  }

  try {
    const result = await synthesizeLocalVoice({
      text,
      refs: prepared.files.map((file) => file.path),
      refText,
      speed: input.speed ?? 1,
    });
    const stored = await storeLocalAudio(input.userId, digest, result.wav);
    return { url: cacheUrl(input.userId, digest, stored.extension), mode: "local", voiceFingerprint: digest };
  } catch (error) {
    throw new VoiceCloneSynthError(
      error instanceof Error ? error.message : "The local voice could not synthesise this turn.",
      "local-error",
    );
  } finally {
    // Only the directory this call created is removed; never its parent.
    await rm(workDir, { recursive: true, force: true });
  }
}


