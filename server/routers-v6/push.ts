/**
 * Browser push subscriptions.
 *
 * The user turns this on. Nothing here asks the browser for permission;
 * that happens in the settings page, and only after a click.
 */
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { copy } from "@shared/copy";
import { protectedProcedure, router } from "../_core/trpc";
import {
  deleteNativePushDevice,
  deletePushSubscription,
  getPersonasByUserId,
  listNativePushDevices,
  listPushSubscriptions,
  setNativePushDevicePreview,
  setPushSubscriptionPreview,
  upsertNativePushDevice,
  upsertPushSubscription,
} from "../db";
import { getVapidKeys, pushToUser } from "../_core/push";
import { maskNativeToken, nativePushStatus } from "../_core/native-push";

const endpointSchema = z.string().url().max(2000);
const keySchema = z.string().min(1).max(200);

function userAgentOf(header: unknown): string | null {
  if (typeof header !== "string") return null;
  const trimmed = header.trim();
  if (!trimmed) return null;
  return trimmed.slice(0, 255);
}

export const pushRouter = router({
  publicKey: protectedProcedure.query(() => {
    return { publicKey: getVapidKeys().publicKey };
  }),

  list: protectedProcedure.query(async ({ ctx }) => {
    const rows = await listPushSubscriptions(ctx.user.id);
    return rows.map((row) => ({
      endpoint: row.endpoint,
      showPreview: row.showPreview,
      createdAt: row.createdAt,
    }));
  }),

  subscribe: protectedProcedure
    .input(z.object({
      endpoint: endpointSchema,
      keys: z.object({ p256dh: keySchema, auth: keySchema }),
    }))
    .mutation(async ({ ctx, input }) => {
      const row = await upsertPushSubscription(ctx.user.id, {
        endpoint: input.endpoint,
        p256dh: input.keys.p256dh,
        auth: input.keys.auth,
        userAgent: userAgentOf(ctx.req.headers["user-agent"]),
      });
      return { id: row?.id ?? null, endpoint: input.endpoint };
    }),

  unsubscribe: protectedProcedure
    .input(z.object({ endpoint: endpointSchema }))
    .mutation(async ({ ctx, input }) => {
      const deleted = await deletePushSubscription(ctx.user.id, input.endpoint);
      return { deleted };
    }),

  setPreview: protectedProcedure
    .input(z.object({ endpoint: endpointSchema, showPreview: z.boolean() }))
    .mutation(async ({ ctx, input }) => {
      const updated = await setPushSubscriptionPreview(
        ctx.user.id,
        input.endpoint,
        input.showPreview,
      );
      return { updated };
    }),

  test: protectedProcedure.mutation(async ({ ctx }) => {
    const personas = await getPersonasByUserId(ctx.user.id);
    const persona = personas[0];
    if (!persona) {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: copy(ctx.locale, "errors.pushNoPersona"),
      });
    }
    await pushToUser(ctx.user.id, {
      kind: "reminder",
      personaId: persona.id,
      personaName: persona.name,
      text: copy(ctx.locale, "push.testBody"),
    });
    return { ok: true };
  }),

  /**
   * The native phone shells (C8.8).
   *
   * A shell registers its APNs/FCM token here once it has it. The token
   * is a credential for that device, so the list returns only a masked
   * hint; the full value never goes back to any browser.
   */
  nativeStatus: protectedProcedure.query(() => nativePushStatus()),

  listNativeDevices: protectedProcedure.query(async ({ ctx }) => {
    const rows = await listNativePushDevices(ctx.user.id);
    return rows.map((row) => ({
      id: row.id,
      platform: row.platform,
      tokenHint: maskNativeToken(row.token),
      locale: row.locale,
      showPreview: row.showPreview,
      createdAt: row.createdAt,
      lastSuccessAt: row.lastSuccessAt,
      failCount: row.failCount,
    }));
  }),

  registerNativeDevice: protectedProcedure
    .input(z.object({
      platform: z.enum(["ios", "android"]),
      /**
       * An APNs device token (64 hex characters) or an FCM registration
       * token (longer, with a few punctuation characters). No whitespace.
       */
      token: z.string().min(16).max(4096).regex(/^[A-Za-z0-9_:.\-]+$/),
      locale: z.enum(["zh", "en", "zh-Hant"]).optional(),
      showPreview: z.boolean().optional(),
    }))
    .mutation(async ({ ctx, input }) => {
      const row = await upsertNativePushDevice(ctx.user.id, {
        token: input.token,
        platform: input.platform,
        locale: input.locale,
        userAgent: userAgentOf(ctx.req.headers["user-agent"]),
        showPreview: input.showPreview,
      });
      return { id: row?.id ?? null, platform: input.platform };
    }),

  unregisterNativeDevice: protectedProcedure
    .input(z.object({ id: z.number().int().positive() }))
    .mutation(async ({ ctx, input }) => {
      const deleted = await deleteNativePushDevice(ctx.user.id, input.id);
      return { deleted };
    }),

  setNativeDevicePreview: protectedProcedure
    .input(z.object({ id: z.number().int().positive(), showPreview: z.boolean() }))
    .mutation(async ({ ctx, input }) => {
      const updated = await setNativePushDevicePreview(
        ctx.user.id,
        input.id,
        input.showPreview,
      );
      return { updated };
    }),
});
