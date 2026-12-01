/**
 * The patch `persona.updateSettings` accepts.
 *
 * Each field is optional; unknown keys are refused. The normaliser
 * still fills defaults and clamps after the merge.
 */
import { z } from "zod";
import {
  MAX_REFERENCE_CLIPS,
  MAX_REFERENCE_SECONDS,
  VOICE_CLONE_CLOUD_SOURCES,
  VOICE_CLONE_CLOUD_STATUSES,
  VOICE_CLONE_ENGINES,
  VOICE_CLONE_ERROR_MAX_CHARS,
  VOICE_CLONE_LOCAL_STATUSES,
  VOICE_CLONE_MODES,
  VOICE_CLONE_UPLOAD_KEY_MAX_LENGTH,
  VOICE_CLONE_VOICE_ID_MAX_LENGTH,
} from "@shared/voice-clone";

const layerPatch = z
  .object({
    seededTurns: z.boolean().optional(),
    ritualTable: z.boolean().optional(),
    styleReminder: z.boolean().optional(),
    styleProjection: z.boolean().optional(),
    lengthCap: z.boolean().optional(),
    actClusters: z.boolean().optional(),
    // The mined stances are opt-in and off by default (D3).
    stances: z.boolean().optional(),
    inSession: z.boolean().optional(),
    emotionInertia: z.boolean().optional(),
    closing: z.boolean().optional(),
    stickers: z.boolean().optional(),
    factAnnotate: z.boolean().optional(),
    twoStage: z.boolean().optional(),
    factRewrite: z.boolean().optional(),
    abPairs: z.boolean().optional(),
    tools: z.boolean().optional(),
    voiceNotes: z.boolean().optional(),
    photos: z.boolean().optional(),
    callMode: z.boolean().optional(),
  })
  .strict();

export const personaSettingsPatchSchema = z
  .object({
    layers: layerPatch.optional(),
    timing: z
      .object({
        typing: z.boolean().optional(),
        asyncDelivery: z.boolean().optional(),
        maxDelayMinutes: z.number().optional(),
        sleep: z.boolean().optional(),
        followUp: z.boolean().optional(),
        recall: z.boolean().optional(),
      })
      .strict()
      .optional(),
    sampling: z
      .object({
        temperature: z.number().optional(),
        topP: z.number().optional(),
        presencePenalty: z.number().optional(),
        frequencyPenalty: z.number().optional(),
      })
      .strict()
      .optional()
      .nullable(),
    providers: z
      .object({
        planner: z.string().optional(),
        voice: z.string().optional(),
      })
      .strict()
      .optional(),
    skin: z
      .object({
        theme: z.enum(["classic", "im-green", "im-blue"]),
        alias: z.string().optional(),
        background: z.string().optional(),
      })
      .strict()
      .optional(),
    ldr: z
      .object({
        // `null` clears the date; a partial patch does not have to
        // repeat the other fields.
        nextMeetAt: z.string().nullable().optional(),
        city: z
          .object({
            name: z.string(),
            lat: z.number(),
            lng: z.number(),
            // The place's IANA zone, for the local sunrise and sunset.
            timezone: z.string().optional(),
          })
          .strict()
          .nullable()
          .optional(),
        weather: z.boolean().optional(),
      })
      .strict()
      .optional(),
    taper: z
      .object({
        // Partial patches: setting `overrideDay` alone keeps the stage.
        stage: z.union([z.literal(0), z.literal(1), z.literal(2), z.literal(3)]).optional(),
        overrideDay: z.string().optional(),
      })
      .strict()
      .optional(),
    seal: z
      .object({
        until: z.string().optional(),
        earlyOpen: z.enum(["never", "cooling"]),
        requestedAt: z.string().optional(),
      })
      .strict()
      .optional(),
    mode: z.enum(["default", "memorial"]).optional(),
    memorial: z
      .object({
        birthday: z.string().nullable().optional(),
        deathday: z.string().nullable().optional(),
      })
      .strict()
      .optional(),
    graduationKind: z.enum(["farewell", "said_it", "reconciled", "not_afraid"]).optional(),
    keptQuotes: z
      .array(
        z
          .object({
            recordId: z.number(),
            text: z.string(),
            at: z.string().optional(),
          })
          .strict(),
      )
      .optional(),
    consent: z.enum(["asked_yes", "asked_no", "not_asked", "cannot_ask"]).optional(),
    locked: z.boolean().optional(),
    unreachableSince: z.string().optional(),
    lastReunion: z
      .object({
        from: z.string(),
        to: z.string(),
        dismissed: z.boolean().optional(),
      })
      .strict()
      .optional(),
    onThisDay: z.boolean().optional(),
    letterEmail: z.boolean().optional(),
    revisit: z.boolean().optional(),
    adapterVoice: z.boolean().optional(),
    /**
     * Voice cloning (B7.7).
     *
     * Every field is optional, and the object is strict: an unknown key
     * is a client that expects a rule this server does not have. The
     * server still normalises and clamps after the merge — the limits
     * here stop an oversized request at the edge.
     */
    voiceClone: z
      .object({
        mode: z.enum(VOICE_CLONE_MODES).optional(),
        consentVersion: z.number().int().positive().optional(),
        consentAt: z.string().optional(),
        reference: z
          .object({
            mediaIds: z
              .array(z.number().int().positive())
              .max(MAX_REFERENCE_CLIPS)
              .optional(),
            uploadKey: z.string().max(VOICE_CLONE_UPLOAD_KEY_MAX_LENGTH).optional(),
            seconds: z.number().min(0).max(MAX_REFERENCE_SECONDS).optional(),
          })
          .strict()
          .optional(),
        local: z
          .object({
            engine: z.enum(VOICE_CLONE_ENGINES).optional(),
            status: z.enum(VOICE_CLONE_LOCAL_STATUSES).optional(),
            error: z.string().max(VOICE_CLONE_ERROR_MAX_CHARS).optional(),
            modelVersion: z.string().optional(),
            trainedAt: z.string().optional(),
          })
          .strict()
          .optional(),
        cloud: z
          .object({
            voiceId: z.string().max(VOICE_CLONE_VOICE_ID_MAX_LENGTH).optional(),
            source: z.enum(VOICE_CLONE_CLOUD_SOURCES).optional(),
            status: z.enum(VOICE_CLONE_CLOUD_STATUSES).optional(),
            error: z.string().max(VOICE_CLONE_ERROR_MAX_CHARS).optional(),
            clonedAt: z.string().optional(),
            verifiedAt: z.string().optional(),
          })
          .strict()
          .optional(),
      })
      .strict()
      .optional(),
    saidItHintShown: z.boolean().optional(),
    consentLink: z
      .object({
        tokenHash: z.string(),
        expiresAt: z.string(),
        answeredAt: z.string().optional(),
      })
      .strict()
      .optional(),
    disabledProfiles: z.array(z.string()).optional(),
    pendingRedistillAdded: z.number().optional(),
    pendingRedistillRemoved: z.boolean().optional(),
  })
  .strict();
