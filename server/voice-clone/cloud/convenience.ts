/**
 * The optional "let Mirrai clone it for me" path (B7.7).
 *
 * The default cloud route never sends a recording anywhere: the user
 * clones the voice in the MiniMax console and pastes the id. This module
 * is the convenience route — it takes the reference clips the user
 * already picked, uploads one combined WAV to MiniMax, asks for the
 * clone, and activates the returned voice with one short synthesis (the
 * 7-day activation rule). It costs the user one clone fee, which is why
 * the route asks for confirmation before calling it.
 *
 * The combined file has to be 10 s–5 min: MiniMax's own bounds. Clips the
 * user picked for a local clone are usually shorter than that, so they
 * are joined here with ffmpeg rather than asking the user to record
 * longer.
 */
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { MAX_REFERENCE_SECONDS, MIN_REFERENCE_SECONDS } from "@shared/voice-clone";
import { runBinary } from "../../_core/run-binary";
import { subprocessEnvironment } from "../../_core/subprocess-env";
import { probe } from "../../_core/ffmpeg";
import { prepareReferenceAudio } from "../references";
import { cloneVoice, synthesize, uploadVoiceReference } from "./minimax";

/** The shortest line used to activate a fresh voice (one synthesis). */
// i18n:allow-input — a fixed activation line, not user-facing copy.
const ACTIVATION_TEXT = "你好。";

export interface ConvenienceCloneInput {
  userId: number;
  personaId: number;
  mediaIds?: number[];
  uploadKey?: string;
  uploadTranscript?: string;
  apiKey: string;
  baseUrl: string;
}

export interface ConvenienceCloneResult {
  voiceId: string;
  seconds: number;
  activationMs: number;
}

/** The name of the voice on the user's account. */
export function convenienceVoiceId(userId: number, personaId: number, now = new Date()): string {
  const stamp = now.toISOString().replace(/[-:.TZ]/g, "").slice(0, 14);
  return `mirrai_u${userId}_p${personaId}_${stamp}`;
}

/**
 * Joins prepared WAVs into one file when the selection is not long
 * enough on its own, and returns its duration.
 */
async function combineForUpload(files: string[], workDir: string): Promise<{ path: string; seconds: number }> {
  if (files.length === 1) {
    const info = await probe(files[0]!);
    const seconds = info?.durationSec ?? 0;
    if (seconds >= MIN_REFERENCE_SECONDS) return { path: files[0]!, seconds };
  }
  const target = path.join(workDir, "combined.wav");
  const args: string[] = ["-y", "-hide_banner", "-loglevel", "error"];
  for (const file of files) args.push("-i", file);
  const inputs = files.map((_, index) => `[${index}:a]`).join("");
  args.push(
    "-filter_complex",
    `${inputs}concat=n=${files.length}:v=0:a=1[out]`,
    "-map",
    "[out]",
    "-ar",
    "24000",
    "-ac",
    "1",
    target,
  );
  await runBinary("ffmpeg", args, { env: subprocessEnvironment() });
  const info = await probe(target);
  const seconds = info?.durationSec ?? 0;
  return { path: target, seconds };
}

/**
 * Uploads, clones and activates a voice, or throws before storing
 * anything. The caller removes the cloud voice later on delete.
 */
export async function cloneConvenienceVoice(
  input: ConvenienceCloneInput,
): Promise<ConvenienceCloneResult> {
  const prepared = await prepareReferenceAudio({
    personaId: input.personaId,
    userId: input.userId,
    ...(input.mediaIds ? { mediaIds: input.mediaIds } : { uploadKey: input.uploadKey! }),
    ...(input.uploadTranscript ? { uploadTranscript: input.uploadTranscript } : {}),
    requireTranscript: false,
  });
  if (prepared.totalSeconds < MIN_REFERENCE_SECONDS) {
    throw new Error(
      `The reference clips must add up to at least ${MIN_REFERENCE_SECONDS} seconds.`,
    );
  }
  if (prepared.totalSeconds > MAX_REFERENCE_SECONDS) {
    throw new Error(`The reference clips may add up to at most ${MAX_REFERENCE_SECONDS} seconds.`);
  }

  const workDir = await mkdtemp(path.join(tmpdir(), "mirrai-convenience-clone-"));
  try {
    const combined = await combineForUpload(
      prepared.files.map((file) => file.path),
      workDir,
    );
    if (combined.seconds < MIN_REFERENCE_SECONDS) {
      throw new Error("The combined reference clip is shorter than MiniMax accepts.");
    }
    const audio = await readFile(combined.path);
    const upload = await uploadVoiceReference({
      apiKey: input.apiKey,
      baseUrl: input.baseUrl,
      audio,
      mime: "audio/wav",
      fileName: `mirrai-reference-${input.personaId}.wav`,
    });
    const voiceId = convenienceVoiceId(input.userId, input.personaId);
    await cloneVoice({
      apiKey: input.apiKey,
      baseUrl: input.baseUrl,
      voiceId,
      fileId: upload.fileId,
    });
    const activationStarted = Date.now();
    await synthesize({
      apiKey: input.apiKey,
      baseUrl: input.baseUrl,
      voiceId,
      text: ACTIVATION_TEXT,
    });
    return {
      voiceId,
      seconds: combined.seconds,
      activationMs: Date.now() - activationStarted,
    };
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
}
