/**
 * The rehearsal room (C3.2).
 *
 * The user says the thing they are afraid to say, and the room shows a
 * few of the ways the record suggests it might land. It is practice:
 * nothing here becomes a chat message, a memory, a mood, a chat count or
 * a reason for the persona to speak first. The only row written is the
 * rehearsal itself, and the only way a sentence leaves the room is the
 * user choosing to keep it for the way-out list.
 */
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { protectedProcedure, router, rateLimit } from "../_core/trpc";
import { assertPersonaWritable } from "../_core/persona-access";
import { RATE_LIMITS } from "../_core/rate-limit";
import { copy } from "@shared/copy";
import { mayChatNow } from "@shared/persona-state";
import { budgetExceeded } from "../llm/budget";
import { normalizeActProfile, countsForCondition } from "@shared/act-profile";
import { labelUserActByRule } from "@shared/speech-acts";
import { zonedDayStart } from "@shared/timezone";
import { normalizePersonaSettings } from "@shared/persona-settings";
import { normalizeLexicon } from "@shared/lexicon";
import {
  containsCommitment,
  dedupeRehearsalCards,
  isCommitmentQuestion,
  rehearsalActGuard,
  rehearsalActIssues,
  rehearsalRetryInstruction,
  topRehearsalActs,
} from "@shared/rehearsal";
import {
  countRehearsalsSince,
  createOutboundLetter,
  createRehearsal,
  deleteRehearsal,
  getPersonaById,
  getRehearsalById,
  listRehearsals,
  setRehearsalOutboundLetter,
} from "../db";
import { planTurn, executePlan, type TurnInput } from "../chat/generate";
import { retrieveMemories } from "../chat/retrieval";
import { resolveProviderForUser } from "../llm/user-provider";
import { detectCrisis } from "../safety/crisis";
import type { Locale } from "@shared/copy";

/** The daily cap, in the user's own calendar. */
export const REHEARSAL_DAILY_LIMIT = 20;

/**
 * The rehearsal's completion budget, in tokens.
 *
 * The planner computes its own `maxTokens`, but that number is a
 * reply-length cap for models whose completion budget pays only for the
 * visible answer. A reasoning model spends the budget on its hidden
 * stream first. At the old 300 (and at the few dozen tokens a measured
 * short line implies) the visible answer could come back empty, and the
 * room showed the product's literal "（沉默）" fallback (C3.2, round 10).
 * The room asks for enough completion room that the reasoning plus the
 * line both fit; the displayed length is still the plan's own `maxChars`.
 */
export const REHEARSAL_MAX_TOKENS = 1024;

export interface RehearsalVariant {
  act: string;
  share: number;
  text: string | null;
  silent: boolean;
}

export const rehearsalRouter = router({
  /**
   * Rehearses one sentence.
   *
   * A question only the person can answer is refused before any model is
   * called: the app does not put words in the person's mouth. A crisis is
   * caught even earlier and goes to the crisis card. Everything else is
   * generated from the record's own act distribution, at most three
   * variants, each with the act it came from.
   */
  run: protectedProcedure
    .use(rateLimit(RATE_LIMITS.llmHeavy))
    .input(z.object({ personaId: z.number(), line: z.string().trim().min(1).max(2000) }))
    .mutation(async ({ ctx, input }) => {
      const persona = await getPersonaById(input.personaId, ctx.user.id);
      if (!persona) throw new TRPCError({ code: "NOT_FOUND" });
      assertPersonaWritable(persona, ctx.locale);
      /**
       * A crisis is answered before anything that could turn the room
       * off (C8.9): it needs no model, so neither the budget, the
       * user's step-down, nor the daily limit may swallow it.
       */
      if (detectCrisis(input.line).crisis) {
        return { mode: "crisis" as const };
      }
      /**
       * The user's own step-down closes the rehearsal room too (C6.1).
       *
       * The room calls the generation path directly, so it never meets
       * `runConversation` and its `ChatClosedError`; it has to ask the
       * same question itself, or "I only write letters now" would still
       * let the user put words in the persona's mouth here.
       */
      const chat = mayChatNow(persona, new Date(), ctx.user.timezone ?? null);
      if (!chat.ok) {
        const key = chat.reason === "weekend_only"
          ? "chat.closedWeekend"
          : chat.reason === "letters_only"
            ? "chat.closedLettersOnly"
            : chat.reason === "consent"
              ? "chat.closedConsent"
              : "chat.closedSealed";
        throw new TRPCError({
          code: "FORBIDDEN",
          message: copy(ctx.locale, key, { name: persona.name }),
        });
      }
      const settings = normalizePersonaSettings(persona.settings);
      if (
        persona.graduationStatus === "graduated" ||
        persona.presence === "asleep" ||
        settings.locked
      ) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: copy(ctx.locale, "rehearsal.unavailable"),
        });
      }

      const now = new Date();
      const since = zonedDayStart(now, ctx.user.timezone);
      if (await countRehearsalsSince(ctx.user.id, since) >= REHEARSAL_DAILY_LIMIT) {
        throw new TRPCError({
          code: "TOO_MANY_REQUESTS",
          message: copy(ctx.locale, "rehearsal.dailyLimit"),
        });
      }

      if (await budgetExceeded(ctx.user.id, ctx.user.timezone ?? null)) {
        throw new TRPCError({ code: "BAD_REQUEST", message: copy(ctx.locale, "errors.budgetOver") });
      }

      if (isCommitmentQuestion(input.line)) {
        const id = await createRehearsal({
          userId: ctx.user.id,
          personaId: input.personaId,
          line: input.line,
          result: { mode: "my_side_only" },
        });
        return { mode: "my_side_only" as const, id };
      }

      const actProfile = normalizeActProfile(
        (persona.personaData as { actProfile?: unknown } | null)?.actProfile,
      );
      const condition = {
        userAct: labelUserActByRule(input.line) ?? "other",
        emotion: persona.emotionalState ?? "warm",
        asking: labelUserActByRule(input.line) === "ask",
        media: false,
        relationshipPhase: (persona.personaData as { relationshipPhase?: string } | null)
          ?.relationshipPhase ?? "initial",
      };
      const counts = actProfile
        ? countsForCondition(actProfile, condition as never).counts
        : null;
      const chosen = topRehearsalActs(counts as Record<string, number> | null);

      const provider = await resolveProviderForUser({ userId: ctx.user.id });
      if (!provider && chosen.some((entry) => entry.act !== "silence")) {
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: copy(ctx.locale, "rehearsal.noProvider"),
        });
      }

      const memories = await retrieveMemories({
        personaId: input.personaId,
        userId: ctx.user.id,
        userMessage: input.line,
        locale: ctx.locale,
        now: now.getTime(),
      });

      /**
       * The words this persona's own record uses (C3.2 round 12).
       *
       * The card checks are about this voice: a stock acknowledgement is
       * boilerplate unless the person's own mined words contain it, so the
       * guard has to know which words are theirs. The mined lexicon and the
       * catchphrases are the record's own evidence; nothing is invented to
       * fill the list.
       */
      const ownTerms = rehearsalOwnTerms(persona);

      const variants: RehearsalVariant[] = [];
      for (const entry of chosen) {
        if (entry.act === "silence") {
          variants.push({ act: entry.act, share: entry.share, text: null, silent: true });
          continue;
        }
        const outcome = provider
          ? await generateVariant({
              persona,
              userId: ctx.user.id,
              line: input.line,
              locale: ctx.locale,
              now,
              memories: memories as never,
              forcedAct: entry.act,
              provider,
              seed: `rehearsal:${ctx.user.id}:${input.personaId}:${entry.act}`,
              regenerateInstruction: copy(ctx.locale, "rehearsal.regenerateInstruction"),
              ownTerms,
            })
          : { text: null, drop: false };
        /**
         * A card that does not say what its act would say is not shown
         * (C3.2 round 12): "说安排" with no arrangement, or an "应一声"
         * that is really the comfort card. The room reports fewer cards.
         */
        if (outcome.drop) continue;
        variants.push({
          act: entry.act,
          share: entry.share,
          text: outcome.text,
          silent: false,
        });
      }

      /**
       * One room, one line per sentence (C3.2 round 12).
       *
       * The review's answer card and "说安排" card were the same sentence
       * with one word swapped. The later card is dropped rather than shown
       * twice; the shares are the act's own distribution and are not
       * renormalized, so a room can honestly come back with fewer cards.
       */
      const shown = dedupeRehearsalCards(variants);

      const id = await createRehearsal({
        userId: ctx.user.id,
        personaId: input.personaId,
        line: input.line,
        result: { mode: "variants", variants: shown },
      });
      return { mode: "variants" as const, variants: shown, id };
    }),

  /** Keeps the practised line on the way-out list. */
  keep: protectedProcedure
    .input(z.object({ id: z.number() }))
    .mutation(async ({ ctx, input }) => {
      const rehearsal = await getRehearsalById(input.id, ctx.user.id);
      if (!rehearsal) throw new TRPCError({ code: "NOT_FOUND" });
      if (rehearsal.outboundLetterId) {
        return { outboundLetterId: rehearsal.outboundLetterId };
      }
      const letterId = await createOutboundLetter({
        userId: ctx.user.id,
        personaId: rehearsal.personaId,
        text: rehearsal.line,
        status: "ready",
      });
      if (!letterId) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      await setRehearsalOutboundLetter(rehearsal.id, ctx.user.id, letterId);
      return { outboundLetterId: letterId };
    }),

  list: protectedProcedure
    .input(z.object({ personaId: z.number(), limit: z.number().min(1).max(100).default(50) }))
    .query(async ({ ctx, input }) => {
      const persona = await getPersonaById(input.personaId, ctx.user.id);
      if (!persona) throw new TRPCError({ code: "NOT_FOUND" });
      assertPersonaWritable(persona, ctx.locale);
      return { rehearsals: await listRehearsals(input.personaId, ctx.user.id, input.limit) };
    }),

  delete: protectedProcedure
    .input(z.object({ id: z.number() }))
    .mutation(async ({ ctx, input }) => {
      const removed = await deleteRehearsal(input.id, ctx.user.id);
      if (!removed) throw new TRPCError({ code: "NOT_FOUND" });
      return { success: true };
    }),
});

/**
 * The words a persona's own record shows them using (C3.2 round 12).
 *
 * The card checks ask "is this boilerplate for this person?", so the guard
 * needs the persona's own evidence. The mined lexicon's `them`/`both`
 * entries are the person's own phrases, and the catchphrases are the
 * persona's stated turns of phrase; `me` entries are the other person's
 * words and do not count.
 */
function rehearsalOwnTerms(
  persona: NonNullable<Awaited<ReturnType<typeof getPersonaById>>>,
): string[] {
  const data = (persona.personaData ?? {}) as { lexicon?: unknown; catchphrases?: unknown };
  const terms = normalizeLexicon(data.lexicon)
    .filter((entry) => entry.who === "them" || entry.who === "both")
    .map((entry) => entry.term);
  const catchphrases = Array.isArray(data.catchphrases)
    ? data.catchphrases.filter((value): value is string => typeof value === "string")
    : [];
  return [...new Set([...terms, ...catchphrases].map((term) => term.trim()).filter(Boolean))];
}

/**
 * One variant, with the commitment guard and the card's own shape (C3.2).
 *
 * If the model promises or decides on the person's behalf, or writes a line
 * that does not do the act it is labelled with, it is asked once more with a
 * firm instruction. A second failure is reported as "could not generate
 * this one" rather than shown — a polite invention is still the app speaking
 * for somebody who is not there. The act guard is sent with every attempt,
 * so the first line is written against the rule it will be judged by.
 */
async function generateVariant(params: {
  persona: NonNullable<Awaited<ReturnType<typeof getPersonaById>>>;
  userId: number;
  line: string;
  locale: Locale;
  now: Date;
  memories: never;
  forcedAct: string;
  provider: NonNullable<Awaited<ReturnType<typeof resolveProviderForUser>>>;
  seed: string;
  regenerateInstruction: string;
  ownTerms: string[];
}): Promise<{ text: string | null; drop: boolean }> {
  /** The card's own note: this person's voice, and this act's shape. */
  const actGuard = rehearsalActGuard(
    params.forcedAct,
    params.persona.name,
    params.locale,
  );
  const generate = async (retryInstruction?: string): Promise<string> => {
    const sceneOverlay = [actGuard, retryInstruction ?? ""].filter(Boolean).join("\n");
    const turnInput: TurnInput = {
      persona: params.persona,
      userId: params.userId,
      userMessage: params.line,
      history: [{ role: "user", content: params.line }],
      /**
       * The room's context is exactly the line being rehearsed.
       *
       * A rehearsal is not persisted, so the planner's chat branch — which
       * reads the conversation from the database — would find nothing and
       * build a request with no user message at all; the real endpoint
       * rejects that with HTTP 400 `chat content is empty (2013)` and the
       * room never worked against a real model (C3.2, round 10). This is
       * the same production flag the group room uses: use the provided
       * history instead of reading the stored conversation.
       */
      providedHistoryOnly: true,
      now: params.now,
      locale: params.locale,
      memories: params.memories,
      seed: params.seed,
      forcedAct: params.forcedAct as never,
      sceneOverlay,
    };
    const plan = await planTurn(turnInput);
    /**
     * The plan's own token count is the length cap, not a completion budget
     * a reasoning model can work in — `REHEARSAL_MAX_TOKENS` explains why.
     * Its `maxChars` still caps what the card shows.
     */
    const generationPlan = { ...plan, maxTokens: REHEARSAL_MAX_TOKENS };
    let text = "";
    for await (const event of executePlan(generationPlan, turnInput, {
      provider: params.provider,
      mode: "once",
      rerank: false,
      options: { temperature: 0.8, maxTokens: REHEARSAL_MAX_TOKENS },
    })) {
      if (event.type === "final") text = event.text || text;
    }
    return text.trim();
  };

  const first = await generate();
  if (!first) return { text: null, drop: false };
  const firstCommitment = containsCommitment(first);
  const firstIssues = rehearsalActIssues(params.forcedAct, first, {
    ownTerms: params.ownTerms,
  });
  if (!firstCommitment && firstIssues.length === 0) return { text: first, drop: false };

  /**
   * One retry, not two: the second call carries the commitment instruction
   * when the line decided something, and the act's own firmer line when it
   * did not do its act. A card that has already failed its act is dropped
   * rather than shown as "not generated" — the act, not the model's
   * availability, is the reason there is no card.
   */
  const retryInstruction = [
    firstCommitment ? params.regenerateInstruction : "",
    rehearsalRetryInstruction(params.forcedAct, params.locale),
  ]
    .filter(Boolean)
    .join("\n");
  const second = await generate(retryInstruction);
  if (!second) return { text: null, drop: false };
  const secondCommitment = containsCommitment(second);
  const secondIssues = rehearsalActIssues(params.forcedAct, second, {
    ownTerms: params.ownTerms,
  });
  if (!secondCommitment && secondIssues.length === 0) return { text: second, drop: false };
  return {
    text: null,
    drop: firstIssues.length > 0 || secondIssues.length > 0,
  };
}

export default rehearsalRouter;
