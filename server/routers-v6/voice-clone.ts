/**
 * Voice cloning routes (B7.7).
 *
 * The panel is a three-step story and the routes mirror it: the account's
 * own MiniMax key (cloud only), the reference clips of the persona's
 * voice, and the mode that decides whether a cloned voice speaks. Nothing
 * here synthesises on its own in production — the chat path does — except
 * the explicit preview, which is what lets the user hear the clone before
 * enabling it.
 *
 * Every route reads the persona through `getPersonaById`, so one account
 * cannot touch another's voice. The cloud client is called with the
 * user's own decrypted key; the server never holds an operator key.
 */
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import {
  MAX_REFERENCE_CLIPS,
  MIN_REFERENCE_SECONDS,
  VOICE_CLONE_CONSENT_VERSION,
  VOICE_CLONE_MODES,
  validateVoiceId,
  voiceCloneEffective,
  type VoiceCloneMode,
} from "@shared/voice-clone";
import { normalizePersonaSettings, type PersonaSettings } from "@shared/persona-settings";
import { RATE_LIMITS } from "../_core/rate-limit";
import { protectedProcedure, rateLimit, router } from "../_core/trpc";
import { getPersonaById, getPersonaSettings, setPersonaSettings } from "../db";
import {
  getVoiceProvider,
  saveVoiceProvider,
  clearVoiceProvider,
  resolveVoiceApiKey,
} from "../voice-clone/cloud/credentials";
import { MinimaxVoiceError, getVoiceList, deleteVoice } from "../voice-clone/cloud/minimax";
import { cloneConvenienceVoice } from "../voice-clone/cloud/convenience";
import {
  deleteVoiceReferenceUploads,
  listVoiceReferences,
  prepareReferenceAudio,
  readReferenceUpload,
  saveReferenceUpload,
  VoiceReferenceError,
} from "../voice-clone/references";
import { localEngineStatus } from "../voice-clone/synth";
import { synthesizeVoiceClone, VoiceCloneSynthError } from "../voice-clone/synth";
import {
  resetVoiceWorker,
  voiceWorkerStatus,
} from "../voice-clone/local/server-manager";
import {
  startVoiceModelDownload,
  voiceModelDownloadStatus,
} from "../voice-clone/local/download";
import { readVoiceModel, resolveVoiceRuntime, voiceModelDir } from "../voice-clone/local/runtime";

async function ownedSettings(ctx: { user: { id: number } }, personaId: number): Promise<PersonaSettings> {
  const persona = await getPersonaById(personaId, ctx.user.id);
  if (!persona) throw new TRPCError({ code: "NOT_FOUND" });
  const settings = await getPersonaSettings(personaId, ctx.user.id);
  return settings ?? normalizePersonaSettings(null);
}

function mapError(error: unknown): never {
  if (error instanceof TRPCError) throw error;
  if (error instanceof VoiceReferenceError || error instanceof VoiceCloneSynthError) {
    throw new TRPCError({ code: "BAD_REQUEST", message: error.message });
  }
  if (error instanceof MinimaxVoiceError) {
    const code =
      error.code === "key-missing" || error.code === "key-invalid"
        ? "PRECONDITION_FAILED"
        : "BAD_REQUEST";
    throw new TRPCError({ code, message: error.message });
  }
  throw new TRPCError({
    code: "INTERNAL_SERVER_ERROR",
    message: error instanceof Error ? error.message : "The voice clone request failed.",
  });
}

function settingsWithVoiceClone(
  settings: PersonaSettings,
  voiceClone: NonNullable<PersonaSettings["voiceClone"]>,
): PersonaSettings {
  return normalizePersonaSettings({ ...settings, voiceClone });
}

function consentOf(mode: VoiceCloneMode, consentVersion: number | undefined): void {
  if (mode === "off") return;
  if ((consentVersion ?? 0) !== VOICE_CLONE_CONSENT_VERSION) {
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: "Confirm that you have the right to use this recording before enabling the clone.",
    });
  }
}

async function referenceSummary(settings: PersonaSettings): Promise<{
  mediaIds: number[];
  uploadKey: string | null;
  seconds: number;
  ready: boolean;
}> {
  const reference = settings.voiceClone?.reference;
  const mediaIds = Array.isArray(reference?.mediaIds) ? reference.mediaIds : [];
  const uploadKey = typeof reference?.uploadKey === "string" ? reference.uploadKey : null;
  const seconds = typeof reference?.seconds === "number" ? reference.seconds : 0;
  return { mediaIds, uploadKey, seconds, ready: seconds >= MIN_REFERENCE_SECONDS };
}

export const voiceCloneRouter = router({
  /** The account-level MiniMax credential. Never returns the key itself. */
  provider: router({
    get: protectedProcedure.query(async ({ ctx }) => getVoiceProvider(ctx.user.id)),

    save: protectedProcedure
      .use(rateLimit(RATE_LIMITS.upload))
      .input(
        z.object({
          apiKey: z.string().min(1).max(512),
          baseUrl: z.string().max(500).nullable().optional(),
        }),
      )
      .mutation(async ({ ctx, input }) => {
        try {
          return await saveVoiceProvider(ctx.user.id, input);
        } catch (error) {
          mapError(error);
        }
      }),

    /** Asks MiniMax to list the account's voices; proves the key works. */
    test: protectedProcedure
      .use(rateLimit(RATE_LIMITS.tts))
      .mutation(async ({ ctx }) => {
        const credentials = await resolveVoiceApiKey(ctx.user.id);
        if (!credentials) {
          throw new TRPCError({
            code: "PRECONDITION_FAILED",
            message: "Save a MiniMax API key first.",
          });
        }
        try {
          const result = await getVoiceList({
            apiKey: credentials.apiKey,
            baseUrl: credentials.baseUrl,
          });
          return { ok: true, voiceCount: result.voiceIds.length };
        } catch (error) {
          mapError(error);
        }
      }),

    delete: protectedProcedure.mutation(async ({ ctx }) => {
      await clearVoiceProvider(ctx.user.id);
      return { cleared: true };
    }),
  }),

  /**
   * Everything the panel needs to draw its three steps.
   *
   * Absolute paths are not returned: the panel only needs to know whether
   * a runtime/model is present, and a path on the server's disk is not
   * useful to a browser.
   */
  status: protectedProcedure
    .input(z.object({ personaId: z.number() }))
    .query(async ({ ctx, input }) => {
      const settings = await ownedSettings(ctx, input.personaId);
      const mode = settings.voiceClone?.mode ?? "off";
      const effect = voiceCloneEffective(settings.voiceClone, settings.layers.voiceNotes === true);
      const effectiveReason = effect.mode === "off" ? effect.reason : null;
      const reference = await referenceSummary(settings);
      const local = localEngineStatus();
      const provider = await getVoiceProvider(ctx.user.id);
      const worker = voiceWorkerStatus();
      const modelInfo = readVoiceModel(voiceModelDir({ runtimeRoot: local.runtimeRoot }));
      const cloud = settings.voiceClone?.cloud;
      return {
        mode,
        effective: effect.mode,
        effectiveReason,
        consentVersion: VOICE_CLONE_CONSENT_VERSION,
        consentGiven:
          (settings.voiceClone?.consentVersion ?? 0) === VOICE_CLONE_CONSENT_VERSION,
        voiceNotesOn: settings.layers.voiceNotes === true,
        reference: {
          mediaIds: reference.mediaIds,
          uploadKeySet: reference.uploadKey !== null,
          seconds: reference.seconds,
          ready: reference.ready,
        },
        local: {
          runtime: local.runtime,
          modelDownloaded: local.model,
          modelBytes: modelInfo.bytes,
          worker: worker.state,
          error: worker.error,
          engine: settings.voiceClone?.local?.engine ?? "qwen3-tts-0.6b",
        },
        cloud: {
          configured: provider.configured,
          baseUrl: provider.baseUrl,
          voiceIdSet: Boolean(cloud?.voiceId),
          source: cloud?.source ?? null,
          status: cloud?.status ?? "none",
        },
      };
    }),

  /** The stored voice notes that could be reference clips, best first. */
  candidates: protectedProcedure
    .input(z.object({ personaId: z.number() }))
    .query(async ({ ctx, input }) => {
      await ownedSettings(ctx, input.personaId);
      try {
        return await listVoiceReferences({
          personaId: input.personaId,
          userId: ctx.user.id,
        });
      } catch (error) {
        mapError(error);
      }
    }),

  /** Stores an uploaded clip the panel sent as base64. */
  uploadReference: protectedProcedure
    .use(rateLimit(RATE_LIMITS.upload))
    .input(
      z.object({
        personaId: z.number(),
        base64: z.string().min(4).max(28 * 1024 * 1024),
        mime: z.string().max(100),
        fileName: z.string().max(200),
        transcript: z.string().max(20_000).optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      await ownedSettings(ctx, input.personaId);
      const buffer = Buffer.from(input.base64, "base64");
      try {
        return await saveReferenceUpload({
          personaId: input.personaId,
          userId: ctx.user.id,
          buffer,
          mime: input.mime,
          fileName: input.fileName,
          ...(input.transcript ? { transcript: input.transcript } : {}),
        });
      } catch (error) {
        mapError(error);
      }
    }),

  /**
   * Saves which clips a clone was built from.
   *
   * The clips are validated now rather than at synthesis time: the user
   * is present, and the lengths/transcripts are something they can fix.
   */
  saveReference: protectedProcedure
    .input(
      z.object({
        personaId: z.number(),
        mediaIds: z.array(z.number().int().positive()).max(MAX_REFERENCE_CLIPS).optional(),
        uploadKey: z.string().max(500).optional(),
        uploadTranscript: z.string().max(20_000).optional(),
        consentVersion: z.number().int(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      consentOf("local", input.consentVersion);
      const settings = await ownedSettings(ctx, input.personaId);
      if (!input.mediaIds?.length && !input.uploadKey) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Pick at least one reference clip." });
      }
      let totalSeconds = 0;
      try {
        const prepared = await prepareReferenceAudio({
          personaId: input.personaId,
          userId: ctx.user.id,
          ...(input.mediaIds ? { mediaIds: input.mediaIds } : { uploadKey: input.uploadKey! }),
          ...(input.uploadTranscript ? { uploadTranscript: input.uploadTranscript } : {}),
          requireTranscript: true,
        });
        totalSeconds = prepared.totalSeconds;
      } catch (error) {
        mapError(error);
      }
      const base = settings.voiceClone ?? { mode: "off" as const };
      const next = settingsWithVoiceClone(settings, {
        ...base,
        consentVersion: input.consentVersion,
        consentAt: new Date().toISOString(),
        reference: {
          mediaIds: input.mediaIds ?? [],
          ...(input.uploadKey ? { uploadKey: input.uploadKey } : {}),
          seconds: totalSeconds,
        },
        local: {
          ...(base.local ?? {}),
          engine: base.local?.engine ?? "qwen3-tts-0.6b",
          status: "ready",
        },
      });
      await setPersonaSettings(input.personaId, ctx.user.id, next);
      return { seconds: totalSeconds };
    }),

  /** Chooses whether the clone speaks, and stores the consent if so. */
  setMode: protectedProcedure
    .input(
      z.object({
        personaId: z.number(),
        mode: z.enum(VOICE_CLONE_MODES),
        consentVersion: z.number().int().optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const settings = await ownedSettings(ctx, input.personaId);
      consentOf(input.mode, input.consentVersion);
      const reference = await referenceSummary(settings);
      if (input.mode === "local" && !reference.ready) {
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: "Select and prepare reference clips before turning the local clone on.",
        });
      }
      if (input.mode === "cloud" && !settings.voiceClone?.cloud?.voiceId) {
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: "Save a cloud voice id before turning the cloud clone on.",
        });
      }
      const base = settings.voiceClone ?? { mode: "off" as const };
      const next = settingsWithVoiceClone(settings, {
        ...base,
        mode: input.mode,
        ...(input.mode !== "off" ? { consentVersion: input.consentVersion } : {}),
        ...(input.mode !== "off" ? { consentAt: new Date().toISOString() } : {}),
      });
      await setPersonaSettings(input.personaId, ctx.user.id, next);
      return { mode: input.mode };
    }),

  /**
   * Saves a voice the user cloned themselves in the MiniMax console.
   *
   * Nothing is uploaded and no clone fee is charged here: this path only
   * checks that the id exists on the account's own voice list, then stores
   * it. The synthesis call later sends the text and this id.
   */
  setExternalVoice: protectedProcedure
    .use(rateLimit(RATE_LIMITS.tts))
    .input(
      z.object({
        personaId: z.number(),
        voiceId: z.string().min(1).max(256),
        consentVersion: z.number().int().optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const settings = await ownedSettings(ctx, input.personaId);
      const voiceId = validateVoiceId(input.voiceId);
      if (!voiceId) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "That does not look like a MiniMax voice id.",
        });
      }
      const credentials = await resolveVoiceApiKey(ctx.user.id);
      if (!credentials) {
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: "Save your MiniMax API key before verifying a voice id.",
        });
      }
      try {
        const list = await getVoiceList({
          apiKey: credentials.apiKey,
          baseUrl: credentials.baseUrl,
        });
        if (!list.voiceIds.includes(voiceId)) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "That voice id was not found in your MiniMax account's cloned voices.",
          });
        }
      } catch (error) {
        mapError(error);
      }
      const base = settings.voiceClone ?? { mode: "off" as const };
      const next = settingsWithVoiceClone(settings, {
        ...base,
        ...(input.consentVersion === VOICE_CLONE_CONSENT_VERSION
          ? { consentVersion: input.consentVersion, consentAt: new Date().toISOString() }
          : {}),
        cloud: {
          voiceId,
          source: "external",
          status: "ready",
          verifiedAt: new Date().toISOString(),
        },
      });
      await setPersonaSettings(input.personaId, ctx.user.id, next);
      return { voiceId };
    }),

  /**
   * The optional convenience path: upload the picked clips and clone the
   * voice here. The caller has already confirmed the one-off fee in the
   * UI; the server stores the returned id and never repeats the upload.
   */
  cloneCloud: protectedProcedure
    .use(rateLimit(RATE_LIMITS.llmHeavy))
    .input(
      z.object({
        personaId: z.number(),
        mediaIds: z.array(z.number().int().positive()).max(MAX_REFERENCE_CLIPS).optional(),
        uploadKey: z.string().max(500).optional(),
        uploadTranscript: z.string().max(20_000).optional(),
        consentVersion: z.number().int(),
        confirmCost: z.literal(true),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      consentOf("cloud", input.consentVersion);
      const settings = await ownedSettings(ctx, input.personaId);
      if (!input.mediaIds?.length && !input.uploadKey) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Pick at least one reference clip." });
      }
      const credentials = await resolveVoiceApiKey(ctx.user.id);
      if (!credentials) {
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: "Save your MiniMax API key before cloning a voice on the cloud.",
        });
      }
      const previousVoice = settings.voiceClone?.cloud?.voiceId;
      if (previousVoice) {
        await deleteVoice({
          apiKey: credentials.apiKey,
          baseUrl: credentials.baseUrl,
          voiceId: previousVoice,
        }).catch(() => undefined);
      }
      let cloned: { voiceId: string; activationMs: number };
      try {
        cloned = await cloneConvenienceVoice({
          userId: ctx.user.id,
          personaId: input.personaId,
          ...(input.mediaIds ? { mediaIds: input.mediaIds } : {}),
          ...(input.uploadKey ? { uploadKey: input.uploadKey } : {}),
          ...(input.uploadTranscript ? { uploadTranscript: input.uploadTranscript } : {}),
          apiKey: credentials.apiKey,
          baseUrl: credentials.baseUrl,
        });
      } catch (error) {
        mapError(error);
      }
      const base = settings.voiceClone ?? { mode: "off" as const };
      const next = settingsWithVoiceClone(settings, {
        ...base,
        consentVersion: input.consentVersion,
        consentAt: new Date().toISOString(),
        cloud: {
          voiceId: cloned.voiceId,
          source: "in_app",
          status: "ready",
          clonedAt: new Date().toISOString(),
          verifiedAt: new Date().toISOString(),
        },
      });
      await setPersonaSettings(input.personaId, ctx.user.id, next);
      return { voiceId: cloned.voiceId, activationMs: cloned.activationMs };
    }),

  /** Starts the model download if the local engine has none yet. */
  downloadModel: protectedProcedure
    .use(rateLimit(RATE_LIMITS.tts))
    .mutation(async ({ ctx }) => {
      void ctx;
      const runtime = resolveVoiceRuntime();
      if (!runtime) {
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: "The local voice runtime is not installed in this build.",
        });
      }
      try {
        return await startVoiceModelDownload();
      } catch (error) {
        mapError(error);
      }
    }),

  modelDownloadStatus: protectedProcedure.query(async () => voiceModelDownloadStatus()),

  /** Speaks one sentence so the user can hear it before enabling. */
  preview: protectedProcedure
    .use(rateLimit(RATE_LIMITS.tts))
    .input(
      z.object({
        personaId: z.number(),
        text: z.string().min(1).max(300),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const settings = await ownedSettings(ctx, input.personaId);
      const mode = settings.voiceClone?.mode ?? "off";
      if (mode === "off") {
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: "Choose a cloned voice before previewing.",
        });
      }
      const effective = voiceCloneEffective(settings.voiceClone, true);
      if (effective.mode === "off") {
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: effective.reason ?? "The cloned voice is not available.",
        });
      }
      try {
        const result = await synthesizeVoiceClone({
          userId: ctx.user.id,
          personaId: input.personaId,
          settings,
          voiceNotesOn: true,
          text: input.text,
        });
        return { audioUrl: result.url, mode: result.mode };
      } catch (error) {
        mapError(error);
      }
    }),

  /** Forgets the clone and deletes what belongs to it. */
  delete: protectedProcedure
    .input(z.object({ personaId: z.number() }))
    .mutation(async ({ ctx, input }) => {
      const settings = await ownedSettings(ctx, input.personaId);
      const voiceId = settings.voiceClone?.cloud?.voiceId;
      if (voiceId) {
        const credentials = await resolveVoiceApiKey(ctx.user.id);
        if (credentials) {
          // Deleting the cloud voice is a courtesy; the local copy of the
          // setting is gone either way, and the console can delete it too.
          await deleteVoice({
            apiKey: credentials.apiKey,
            baseUrl: credentials.baseUrl,
            voiceId,
          }).catch(() => undefined);
        }
      }
      await deleteVoiceReferenceUploads({
        userId: ctx.user.id,
        personaId: input.personaId,
      }).catch(() => 0);
      const next = normalizePersonaSettings({ ...settings, voiceClone: undefined });
      await setPersonaSettings(input.personaId, ctx.user.id, next);
      await resetVoiceWorker();
      return { deleted: true };
    }),
});
