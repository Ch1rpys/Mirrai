/**
 * The one generation path.
 *
 * Chat and evaluation used to each sample an action, build a prompt and
 * call the model. A new layer would have to be written twice, and the
 * ruler would then measure something the conversation did not do.
 *
 * Both now call `planTurn` and `executePlan`. This file is the move:
 * the behaviour is the behaviour `runConversationTurn` and `runEval`
 * already had.
 */
import type { Persona } from "../../drizzle/schema";
import type { LLMMessage, LLMOptions, LLMProvider } from "../llm/types";
import { llmService } from "../llm";
import { invokeWithTools } from "../llm/tools";
import {
  bannedWordsForPersona,
  buildLogitBias,
  providerSupportsGrammar,
  providerSupportsLogitBias,
} from "../llm/logit-bias";
import { GRAMMAR_MAX_LINES, shapeGrammar } from "../llm/grammar";
import { buildPersonaTools, type ToolPhoto } from "./persona-tools";
import { copy } from "@shared/copy";
import { dayPartFromHour, normalizeActProfile, sampleAct, type ActDayPart, type ActVia } from "@shared/act-profile";
import {
  hasAdviceRequestEvidence,
  hasUserActCueEvidence,
  isUserAsking,
  labelUserActForReply,
  USER_ACT_COPY_KEYS,
  type SpeechAct,
  type UserAct,
} from "@shared/speech-acts";
import { loadBehaviorProfile, seededRandom } from "../_core/behavior-profile";
import { preferredClockZone, zonedHour } from "@shared/timezone";
import {
  pickRerankWinnerWithContent,
  RERANK_CANDIDATE_COUNT,
  type RerankResult,
} from "./rerank";
import { buildRerankModel, getRerankModel } from "./rerank-model";
import { sparseModelFromUnknown } from "../eval/ab-pairs";
import { embedTexts, retrieveExemplarsWithEmbed } from "./embeddings";
import { retrieveExemplarsFromTable } from "./exemplar-query";
import { renderExemplars, type Exemplar } from "./exemplars";
import { contrastPairsForTurn } from "./contrast-pairs";
import { styleOnlyEdit } from "@shared/constrained-edit";
import { buildPromptBundleForPersona, renderContrastPairs } from "./prompt";
import { periodToInstant, personaAsOfPeriod } from "@shared/period-boundary";
import { clipPromptFact, isSafeSeedLine } from "@shared/seed-safety";
import {
  renderSeedTargets,
  seedTargetsFor,
  selectSeedExchanges,
  type SeedExchange,
  type SeedTarget,
} from "./seed-turns";
import * as db from "../db";
import {
  applyLayerOverrides,
  LAYERS,
  layersFromSettings,
  layersInEffect,
  type LayerId,
} from "@shared/layers";
import { capReply, replyBudget } from "@shared/length-cap";
import { normalizePersonaSettings } from "@shared/persona-settings";
import { resolveRecordScope } from "@shared/persona-sharing";
import { effectiveStyleProfile } from "@shared/style-profile";
import { defaultAddressForms, FINGERPRINT_STATES, type EmotionalState, type StyleFingerprintCore } from "@shared/style-fingerprint";
import { projectStyle, type ProjectionChange } from "@shared/style-projection";
import { hasPromptLexicon } from "@shared/lexicon";
import { pickActClusterLines } from "@shared/act-clusters";
import {
  normalizeConflictProfile,
  normalizeTriggers,
  shouldForceRepair,
} from "@shared/conflicts";
import { inertiaLineForTurn, normalizeEmotionDynamics } from "@shared/emotion-dynamics";
import {
  COLD_HISTORY_LIMIT,
  COLD_MAX_TURNS,
  coldLineFor,
  coldOpeningLineFor,
  detectColdRun,
  isColdOpeningTrigger,
  normalizeColdText,
  repairLineFor,
  type ColdMessage,
} from "./cold-state";
import {
  CLOSE_BY_THEM_MIN,
  CLOSER_PROMPT_MAX,
  normalizeSessionProfile,
  type SessionProfile,
} from "@shared/session-profile";
import { minuteOfDay } from "@shared/proactive-decision";
import { isQuestionTurn } from "@shared/reply-delay";
import { normalizeInSession, pickInSessionFact } from "@shared/in-session";
import { currentRoutines, normalizeLifeEvents } from "@shared/life-events";
import { filterHarm } from "@shared/harm";
import {
  hasUnsupportedClaim,
  type VerifyClaimsContext,
} from "./fact-check";
import {
  detectMemorialQuestion,
  guardMemorialReply,
} from "../safety/memorial-guard";
import { relationshipIsOver } from "@shared/relationship-ended";
import {
  matchRitual,
  normalizeRituals,
  sampleRitualReply,
  RITUAL_COOLDOWN_MS,
} from "@shared/ritual-table";
import {
  detectReanchor,
  pickStyleReminderLines,
  styleReminderSeed,
  type ReanchorIssue,
  type ReanchorTrigger,
} from "@shared/style-reminder";
import { normalizeAddressHistory } from "@shared/address-history";
import { renderRecordContent } from "@shared/records";
import type { ScoredMemory } from "./retrieval";
import type { Locale } from "@shared/copy";

export interface TurnInput {
  persona: Persona;
  userId: number;
  userMessage: string;
  history: Array<{
    role: "user" | "assistant";
    content: string;
    messageType?: string;
    mediaUrl?: string | null;
    timestamp?: Date | string | null;
    metadata?: unknown;
    /**
     * The stored origin, when the caller has the database rows. A silence
     * turn is stored as a system notice; the session-level cold mode reads
     * it back as a cold reply rather than as the persona's words.
     */
    origin?: string | null;
  }>;
  now: Date;
  locale: Locale;
  periodId?: string | null;
  quotedSection?: string;
  /**
   * An appended instruction from the app for this one generation (C3.2).
   *
   * The rehearsal room asks again with a firm line when the first try
   * promised something on the real person's behalf. It is application
   * copy — not the record and not the active scene's wording — so it
   * goes into the system prompt as an instruction, outside every fence.
   * The manual calls the generation it triggers "带一句追加的指令重生成".
   */
  sceneOverlay?: string | null;
  /**
   * The group-chat instruction (C9.8).
   *
   * The room says who is in it and that only the user is a real person.
   * Built by `server/group/turns.ts`; a turn outside a group leaves it
   * unset and the prompt is unchanged.
   */
  groupOverlay?: string | null;
  /**
   * Use exactly the provided history.
   *
   * A group turn's context is the room's own recent lines, not the
   * pair's conversation. This makes the planner use `history` as given
   * instead of reading `messages` from the database.
   */
  providedHistoryOnly?: boolean;
  /**
   * The group surface's style sources (C9.8).
   *
   * Projection uses `fingerprint` (the public/public-surface one when a
   * measurement exists); the length cap uses `maxChars`, derived from the
   * group's own median line length.
   */
  groupStyle?: {
    fingerprint?: StyleFingerprintCore | null;
    maxChars?: number | null;
  };
  sceneEmotion?: string | null;
  summarySection?: string;
  memories?: ScoredMemory[];
  layerOverrides?: Partial<Record<LayerId, boolean>>;
  /**
   * The act this turn must use, instead of sampling one (C3.2).
   *
   * The rehearsal room asks "how might this land" three times; each
   * variant is one of the record's own acts, so the act is chosen by the
   * caller and the sampling is skipped.
   */
  forcedAct?: SpeechAct;
  exclude?: { recordIds?: number[]; texts?: string[] };
  seed: string;
  /**
   * When set, the act is sampled as if the persona were in this mood at
   * this hour. Evaluation uses the held-out line's own state and day
   * part; chat leaves it unset and uses the live persona and the clock.
   */
  actCondition?: { emotion?: string | null; dayPart?: ActDayPart | null };
  /** Chat-only extras so `composeMessages` keeps the same callers. */
  contextLimit?: number;
  providerName?: string;
  extraConfig?: Record<string, any>;
  replyToId?: number | null;
  /** The current turn's attachment, when the user sent a picture or a voice note. */
  mediaType?: string | null;
  /** Memory retrieval query. Defaults to `userMessage`. */
  retrievalQuery?: string;
  /** A stretch of the record the user brought into this turn (C8.10). */
  quotedRecordIds?: number[];
  /**
   * The month's spending ceiling is used up (C8.9).
   *
   * Only the optional expensive layers are taken out of this turn —
   * the rerank, two-stage generation and the fact rewrite.
   * An ordinary reply is still an ordinary reply.
   */
  budgetOver?: boolean;
  /**
   * The middle of the user's night and a session past forty-five
   * minutes (C10.5). When it is true and there is a measured closing
   * habit, this turn closes instead of waiting for the measured hour.
   */
  lateNight?: boolean;
}

/**
 * Why the act layer did or did not attach an action this turn (B4.1).
 *
 * Measurement reads this instead of guessing from the prompt: an action
 * can be absent because the sampler drew from no adjacency bucket, because
 * the other person's line read as `other`, because the second evidence gate
 * refused it, or because the turn was a silence. Those are different
 * failures, and only the ones where an adjacency draw was refused are the
 * evidence gate's doing.
 */
export interface ActGate {
  /** What the widened read said the other person was doing. */
  userAct: UserAct;
  /** The action the sampler drew, before the gate; null when it drew none. */
  drew: SpeechAct | null;
  /** How the sampler chose its bucket; null when no act was sampled. */
  via: ActVia | null;
  /** The line carried evidence for `userAct` (the second gate's own read). */
  evidence: boolean;
  /**
   * The line carries the sampled action's own premise: a question before
   * `answer`, a stated problem or request before `advise`. True for every
   * other action, and for caller-forced acts.
   */
  actPrecondition: boolean;
  /** Whether the action reached the prompt as this turn's instruction. */
  imposed: boolean;
  reason:
    | "forced-act"
    | "conflict-repair"
    | "imposed"
    | "no-evidence"
    | "no-act-precondition"
    | "user-act-other"
    | "no-adjacency"
    | "silence";
}

export interface TurnPlan {
  kind: "silence" | "ritual" | "model";
  sampledAct: SpeechAct | null;
  /** How the act bucket was chosen. Missing when no act was sampled. */
  actVia?: ActVia;
  /** What the other person just did, from the words alone. */
  userAct?: UserAct;
  /**
   * The act layer's decision for this turn (B4.1), including the second
   * evidence gate's refusal. Missing only on plans built before it existed.
   */
  actGate?: ActGate;
  ritual?: { trigger: string; reply: string; recordId?: number };
  messages: LLMMessage[];
  maxTokens?: number;
  stop?: string[];
  /** Character budget from the length cap. Missing means do not cut. */
  maxChars?: number;
  layersUsed: LayerId[];
  exemplarIds: number[];
  /**
   * The exemplars the prompt used, so the reranker reuses them.
   *
   * It used to read the records again to score the candidates against
   * example lines. That was a second full read of the history in one
   * turn (C8.7).
   */
  exemplars?: Exemplar[];
  seedRecordIds: number[];
  /**
   * The memories this turn was composed with.
   *
   * `date` rides along because the fact check names the day a supported
   * claim came from — the bubble writes 「记录里有（{{date}}）」.
   */
  recalled: Array<{
    id: number;
    title: string;
    subject: string;
    source?: string | null;
    description?: string | null;
    date?: string | null;
  }>;
  rng: () => number;
  reanchor?: ReanchorIssue[];
  /**
   * What fired the drift reminder this turn (B2.6).
   *
   * Measurement used to see only "the reminder was added"; the distance
   * against the measured fingerprint and the threshold are here so a
   * stored case can say *why* a reminder appeared.
   */
  reanchorTrigger?: ReanchorTrigger;
  /** This turn is closing the chat the way they used to. */
  closing?: boolean;
  /** Why the closing layer let this turn close; absent when it did not. */
  closingConditions?: ClosingConditions;
  /** Confirmed routine window this clock is inside. */
  routine?: string;
  /**
   * The session is inside a cold stretch this turn, and this plan was
   * decided by it rather than by the model (B4.5).
   *
   * The defect it fixes is a cold stretch that lasted exactly one turn:
   * the trigger line made the model answer 「哦」 once, and the very next
   * turn was warm again, while the records stay cold until a repair. The
   * flag is how measurement tells a forced cold turn from an ordinary
   * short reply.
   */
  cold?: {
    /** Consecutive cold replies including this turn's, from the trigger line. */
    turns: number;
    /** The user line that opened the stretch (missing on the capped turn). */
    trigger?: string;
    /** This turn closes the stretch with the persona's own repair line. */
    repair?: boolean;
  };
}

function periodForTurn(
  persona: Persona,
  periodId: string | null | undefined,
) {
  if (!periodId) return undefined;
  const periods = ((persona.personaData as { periods?: Array<{ id?: string; from?: string; to?: string; actProfileDelta?: unknown }> } | null)?.periods) ?? [];
  return periods.find((item) => item.id === periodId);
}

function actProfileForTurn(
  persona: Persona,
  periodId: string | null | undefined,
) {
  const period = periodForTurn(persona, periodId);
  if (period?.actProfileDelta) return period.actProfileDelta;
  return (persona.personaData as { actProfile?: unknown } | null)?.actProfile ?? null;
}

async function clockZoneFor(input: TurnInput): Promise<string | null> {
  const personaZone = (input.persona as { timezone?: string | null }).timezone ?? null;
  if (typeof personaZone === "string" && personaZone.trim()) {
    return preferredClockZone(personaZone, null);
  }
  let userZone: string | null = null;
  try {
    userZone = await db.getUserTimezone(input.userId);
  } catch {
    userZone = null;
  }
  return preferredClockZone(null, userZone);
}

/**
 * The exemplars for one turn, once (C8.7).
 *
 * The table path answers when every row has search tokens. The old
 * full read stays as the fallback for an unindexed persona and for a
 * caller whose database is a test double.
 */
async function exemplarsForTurn(
  input: TurnInput,
  sampledAct: SpeechAct | null,
  restrictToSampledAct = false,
): Promise<Exemplar[]> {
  const period = periodForTurn(input.persona, input.periodId ?? null);
  const scope = resolveRecordScope(input.persona);
  const common = {
    personaId: scope.personaId,
    userId: scope.userId,
    userMessage: input.userMessage,
    excludeIds: input.exclude?.recordIds,
    excludeTexts: input.exclude?.texts,
    personaData: input.persona.personaData as { harmReport?: never } | null,
    sampledAct,
    /**
     * The act-cluster layer narrows the retrieval (B4.2 做法 3).
     *
     * It is computed by the caller, before this read: whether there is
     * a cluster block for the sampled act decides whether the exemplars
     * are restricted to turns carrying that act.
     */
    restrictToSampledAct,
    emotion: input.actCondition?.emotion ?? input.persona.emotionalState ?? null,
    now: input.now,
    timeZone: (input.persona as { timezone?: string | null }).timezone ?? null,
    period: period?.from && period?.to ? { from: period.from, to: period.to } : null,
    history: input.history,
  };
  const fromTable = await retrieveExemplarsFromTable(common);
  if (fromTable !== null) return fromTable;
  let records: Array<Record<string, unknown>> = [];
  try {
    records = await db.getCollectedMessagesForPersona(scope.personaId, scope.userId, {
      newest: true,
    });
  } catch {
    records = [];
  }
  return retrieveExemplarsWithEmbed({ ...common, records: records as never });
}

export async function planTurn(input: TurnInput): Promise<TurnPlan> {
  const clockZone = await clockZoneFor(input);
  const turnPeriod = periodForTurn(input.persona, input.periodId ?? null);
  /**
   * Whether this turn is inside a selected stretch of the record.
   *
   * The line pools measured from the whole record (sample pool, cold /
   * repair / trigger lines, measured closers, act clusters) are stored as
   * bare strings with no date: a line in them can be from after the cut.
   * The same boundary the prose fields follow leaves them out; there is
   * nothing to clip, so this is the honest deterministic read. The check
   * is the same `periodToInstant` the boundary helper uses, so a period
   * that does not select a cut cannot switch the pools off.
   */
  const periodSelected = periodToInstant(turnPeriod?.to, clockZone) !== null;
  input = {
    ...input,
    persona: personaAsOfPeriod(input.persona, turnPeriod, clockZone),
  };
  const configuredLayers = applyLayerOverrides(layersFromSettings(input.persona), input.layerOverrides);
  /**
   * A month over its ceiling turns off what costs extra (C8.9).
   *
   * The rewrite of the layers happens here rather than at each use, so
   * a layer added later cannot slip past the ceiling by being read
   * somewhere that forgot it. Ordinary replies are not a layer.
   */
  const layers = input.budgetOver
    ? { ...configuredLayers, twoStage: false, rerank: false, factRewrite: false }
    : configuredLayers;
  let layersUsed = layersInEffect(layers, input.persona);
  if (layersUsed.includes("rerank") && !input.exclude && !input.providedHistoryOnly) {
    const scope = resolveRecordScope(input.persona);
    const model = await getRerankModel(scope.personaId, scope.userId);
    if (!model) layersUsed = layersUsed.filter((id) => id !== "rerank");
  }
  const rng = seededRandom(input.seed);
  const timingEnabled =
    Boolean((input.persona as { timingEnabled?: boolean }).timingEnabled) &&
    Boolean(loadBehaviorProfile(input.persona));
  const dropSilence = Boolean(input.exclude) || Boolean(input.providedHistoryOnly) || !timingEnabled;
  /**
   * What the other person is doing, read from their words for this turn.
   *
   * The widened read is needed *here* and nowhere else: the action
   * sampler conditions on it, and the conservative stored-label read
   * covered only 5–7% of the other person's real turns, which left the
   * sampler drawing from the unconditional bag and the persona acting
   * out a turn nobody asked for (B4.1: the blind judge's "突然转到店里
   * 的事"). The widened label is never written to a record.
   */
  const userAct = labelUserActForReply(input.userMessage);
  const actProfile = layers.act
    ? normalizeActProfile(actProfileForTurn(input.persona, input.periodId ?? null))
    : null;
  const sampled = input.forcedAct
    ? null
    : actProfile
    ? sampleAct(
        actProfile,
        {
          asking: isUserAsking(input.userMessage),
          emotion: input.actCondition?.emotion ?? input.persona.emotionalState ?? "warm",
          dayPart:
            input.actCondition?.dayPart ??
            dayPartFromHour(zonedHour(input.now, (input.persona as { timezone?: string }).timezone)),
          relationshipPhase: (input.persona.personaData as { relationshipPhase?: string } | null)?.relationshipPhase ?? "initial",
          userAct,
        },
        { dropSilence, rng },
      )
    : null;
  /**
   * Whether the action is grounded in what the other person just did.
   *
   * The act layer is "act the way I acted *after this kind of turn*".
   * That evidence only exists when the sampler drew from an adjacency
   * pair — `byUserAct` / `byUserActEmotion` — and the other person's
   * turn reads as something specific. A draw from the unconditional
   * bag (or from the residual `other` bucket) is a personality prior,
   * not a response: playing it as an instruction is what made the act
   * layer answer a different question than the one asked (B4.1 blind
   * judge: act-on lost 10:1). Such a draw is still recorded in the
   * turn metadata (`actVia`), but it is not imposed on the reply.
   *
   * The second evidence gate (B4.1) is the other half of that promise:
   * the adjacency bucket is keyed by a widened read of their line
   * (`labelUserActForReply`), and a widened read can be incidental — a
   * place mentioned in passing is not a plan, laughter is not teasing.
   * The round-6 probe found the injections harmless but neutral; the
   * backlog's next step is to attach the action only when the line
   * actually carries evidence for what it was read as. `ask` is read
   * with the wider question rule; the other acts use the precision cue
   * tables that sit next to the label logic.
   *
   * A refusal is not an error and not a fallback to another act: the
   * turn is generated like any turn with no adjacency draw — no act
   * instruction, no cluster block, the same prompt as `--without act`
   * would build. `actGate` records the decision for measurement.
   */
  const actEvidence = userAct !== "other" && userActEvidenceForTurn(input.userMessage, userAct);
  /**
   * The sampled action's own premise, separate from the bucket's key (B4.1
   * follow-up). The independent round-6 review found kept injections whose
   * user line never triggered the attached action: two `advise` attachments
   * with no problem to advise on, and one `answer` on an assertion. The
   * adjacency bucket says "after turns like this, they did X"; the action
   * still has to answer *this* turn.
   */
  const actPrecondition = sampled
    ? actPreconditionEvidenceForTurn(sampled.act, input.userMessage)
    : true;
  const adjacencyAct = Boolean(
    sampled
      && (sampled.via === "userAct" || sampled.via === "userAct+emotion")
      && userAct !== "other"
      && sampled.act !== "silence",
  );
  let sampledAct =
    input.forcedAct ??
    (adjacencyAct && actEvidence && actPrecondition && sampled ? sampled.act : null);
  /**
   * A caller-forced act is the final decision (C3.2).
   *
   * The rehearsal room picks the act itself — one of the record's own
   * acts — and the acceptance is that every model call's plan carries
   * `sampledAct === forcedAct`. The record's long-freeze repair used to
   * overwrite it one line later: the card said "tease" and the model
   * played "repair". A forced act also means the turn is a model turn
   * for that act, so the repair material from a choice this caller did
   * not make is dropped as well.
   */
  const detectedConflictTurn = conflictMaterialForTurn(input, layers.emotionInertia, periodSelected);
  const conflictTurn = input.forcedAct && detectedConflictTurn.forceRepair
    ? { ...detectedConflictTurn, forceRepair: false, repairLines: [] }
    : detectedConflictTurn;
  if (conflictTurn.forceRepair) sampledAct = "repair";
  /**
   * The explicit inertia line (B4.3).
   *
   * The prompt used to say the mood but not how long it had lasted, so a
   * long cold stretch and a two-minute sulk read the same. The measured
   * adjacent dwell says how long this state usually stays readable, and
   * the since stamp says how long it has actually lasted; the line ties
   * the two together as fenced material. No since stamp, no line.
   */
  const inertiaLine = (() => {
    if (!layers.emotionInertia) return null;
    const since = sinceStamp(input.persona);
    if (!since) return null;
    const state = String(input.actCondition?.emotion ?? input.persona.emotionalState ?? "");
    return inertiaLineForTurn({
      state,
      sinceMin: (input.now.getTime() - since.at) / 60_000,
      dynamics: normalizeEmotionDynamics(effectiveStyleProfile(input.persona).emotionDynamics),
      locale: input.locale,
    });
  })();
  /**
   * The act layer's decision, kept on the plan (B4.1).
   *
   * Measurement needs to tell "there was no adjacency bucket to draw
   * from" apart from "the evidence gate refused the draw": both leave the
   * prompt without an act instruction, but only the second is the new
   * layer's doing. The plan carries the reason so a 0-model-call
   * diagnostic can read it without parsing the prompt.
   */
  const actGate: ActGate = (() => {
    const drew = sampled?.act ?? null;
    const via = sampled?.via ?? null;
    if (input.forcedAct) {
      return {
        userAct,
        drew: input.forcedAct,
        via: null,
        evidence: actEvidence,
        actPrecondition: true,
        imposed: true,
        reason: "forced-act",
      };
    }
    if (conflictTurn.forceRepair) {
      return {
        userAct,
        drew: "repair",
        via,
        evidence: actEvidence,
        actPrecondition: true,
        imposed: true,
        reason: "conflict-repair",
      };
    }
    if (drew === "silence") {
      return {
        userAct,
        drew,
        via,
        evidence: actEvidence,
        actPrecondition,
        imposed: false,
        reason: "silence",
      };
    }
    if (sampled === null) {
      return {
        userAct,
        drew: null,
        via: null,
        evidence: actEvidence,
        actPrecondition,
        imposed: false,
        reason: "no-adjacency",
      };
    }
    if (userAct === "other") {
      return {
        userAct,
        drew,
        via,
        evidence: false,
        actPrecondition,
        imposed: false,
        reason: "user-act-other",
      };
    }
    if (!adjacencyAct) {
      return {
        userAct,
        drew,
        via,
        evidence: actEvidence,
        actPrecondition,
        imposed: false,
        reason: "no-adjacency",
      };
    }
    if (!actEvidence) {
      return {
        userAct,
        drew,
        via,
        evidence: false,
        actPrecondition,
        imposed: false,
        reason: "no-evidence",
      };
    }
    if (!actPrecondition) {
      return {
        userAct,
        drew,
        via,
        evidence: true,
        actPrecondition: false,
        imposed: false,
        reason: "no-act-precondition",
      };
    }
    return {
      userAct,
      drew,
      via,
      evidence: true,
      actPrecondition: true,
      imposed: true,
      reason: "imposed",
    };
  })();
  const closingTurn = await closingForTurn(input, layers.closing, periodSelected);
  /**
   * The share line has its own layer as well as the act gate (B4.8,
   * round 8). `act` off still means no share — that keeps the default
   * path identical to the old behaviour — and `inSession` off turns off
   * only this line while the act instruction and clusters stay on.
   */
  const inSessionShare = inSessionShareForTurn(input, layers.act && layers.inSession, clockZone);
  const routineId = routineForTurn(input, clockZone);
  const actMeta = {
    userAct,
    ...(sampled?.via ? { actVia: sampled.via } : {}),
    actGate,
  };
  const length = lengthCapForTurn(layers.lengthCap, input);
  const projectionOn = Boolean(layers.projection && fingerprintCoreForTurn(input));
  const fingerprintRerankOn = Boolean(
    layers.fingerprintRerank &&
      layersUsed.includes("rerank") &&
      fingerprintCoreForTurn(input),
  );
  const lexiconOn = Boolean(
    layers.lexicon && hasPromptLexicon((input.persona.personaData as { lexicon?: unknown } | null)?.lexicon),
  );
  /**
   * The token-bias layer has anything to say for this persona (B9.3).
   *
   * It is a layer only when there is a measurement behind it: a `never`
   * list from a thousand lines, a confirmed "never says this", or a
   * measured shape for the grammar. Whether the endpoint can take the
   * field is decided at execution time — that is the provider's
   * property, not the turn's.
   */
  const logitBiasOn = Boolean(layers.logitBias && structuredOutputDataFor(input.persona));

  /**
   * A cold stretch is session state, not a mood (B4.5).
   *
   * It runs before the act the sampler drew and before the ritual table:
   * while it lasts the persona answers one to three characters or not at
   * all, does not explain itself and does not start caring. Six turns is
   * the cap, and the measured repair line closes it when there is one;
   * an apology from the user, or a repair line already said, ends the
   * stretch in `detectColdRun` before this block.
   */
  const coldTurn = await coldModeTurnFor(input, layers.emotionInertia);
  if (coldTurn) {
    const coldLayers = withMeasuredLayers(
      layersUsed,
      {},
      false,
      false,
      false,
      false,
      false,
      false,
      false,
      false,
      true,
    );
    const coldMeta = coldTurn.cold;
    if (coldTurn.line == null) {
      return {
        kind: "silence",
        sampledAct: "silence",
        ...actMeta,
        messages: [],
        layersUsed: coldLayers,
        exemplarIds: [],
        seedRecordIds: [],
        recalled: [],
        rng,
        cold: coldMeta,
      };
    }
    return {
      kind: "ritual",
      sampledAct,
      ...actMeta,
      ritual: { trigger: coldMeta.repair ? "cold-repair" : "cold", reply: coldTurn.line },
      messages: [],
      layersUsed: coldLayers,
      exemplarIds: [],
      seedRecordIds: [],
      recalled: [],
      rng,
      cold: coldMeta,
    };
  }

  if (sampled?.act === "silence" && timingEnabled && !input.exclude && !conflictTurn.forceRepair) {
    return {
      kind: "silence",
      sampledAct: "silence",
      ...actMeta,
      messages: [],
      layersUsed,
      exemplarIds: [],
      seedRecordIds: [],
      recalled: [],
      rng,
    };
  }

  /**
   * The table's ritual reply is a fixed line for a situation, not a
   * reply in the forced act. A caller that chose the act needs the
   * model to play that act, so the table is skipped (C3.2).
   */
  const ritual = conflictTurn.forceRepair || input.forcedAct
    ? null
    : await ritualPlanForTurn(input, layers.ritual, rng);
  if (ritual) {
    return {
      kind: "ritual",
      sampledAct,
      ...actMeta,
      ritual,
      messages: [],
      layersUsed: withMeasuredLayers(
        layersUsed,
        {},
        false,
        false,
        false,
        false,
        true,
        false,
        false,
        false,
        false,
        closingTurn.closing,
      ),
      exemplarIds: [],
      seedRecordIds: [],
      recalled: [],
      rng,
      ...(closingTurn.closing
        ? {
            closing: true,
            ...(closingTurn.conditions ? { closingConditions: closingTurn.conditions } : {}),
          }
        : {}),
    };
  }

  /**
   * The act clusters are worked out before the exemplars now (B4.2).
   *
   * Whether this turn has a cluster block decides its exemplar
   * retrieval: when at least two candidates carry the sampled act, only
   * those are used. The clusters used to be computed after the
   * exemplars were fetched, and the conversation path's retrieval never
   * received the restriction at all — the narrowing the manual asks for
   * was dead code on the path the user actually talks on.
   *
   * The random draws are unchanged: nothing between here and the old
   * position consumed the turn's `rng`.
   */
  const clusterLines = actClusterLinesForTurn(layers.actClusters, sampledAct, input, rng, periodSelected);
  const clustersOn = clusterLines.length > 0;
  const turnExemplars = layers.exemplars || layers.seededTurns
    ? await exemplarsForTurn(input, sampledAct, clustersOn)
    : [];
  const seeds = await seedPlanForTurn(
    input,
    layers.seededTurns,
    sampledAct,
    Boolean(layers.styleReminder && layers.exemplars),
    turnExemplars,
  );
  /**
   * The prompt shows the exemplars that were not used as seed turns.
   *
   * The old path passed the seed plan's exclusions to the prompt
   * retrieval. Now that both read one list, the same exclusions are
   * applied here — otherwise a line the seed filter refused (a
   * hostile record line) would still appear in the fenced material.
   */
  const seedExcluded = new Set(seeds.excludeTexts);
  const promptExemplars = seedExcluded.size
    ? turnExemplars.filter((item) => {
        const lines = [
          item.content,
          ...item.turn,
          ...(item.rawTurn ?? []),
          ...item.previousUserTurn,
        ];
        return !lines.some((line) => seedExcluded.has(line));
      })
    : turnExemplars;
  const exemplarSection = layers.exemplars
    ? renderExemplars(promptExemplars, input.locale)
    : "";
  /**
   * The unlike/rewrite rows for this turn (B2.5).
   *
   * They belong to the exemplars layer, so the same switch and the same
   * `--without exemplars` ablation turn both off. Retrieval is per turn
   * now: the block shows the pairs whose situation matches this one,
   * not the three most recent marks.
   */
  const contrastSection = layers.exemplars ? await contrastSectionForTurn(input) : "";
  const seededOn = seeds.targets.length > 0;
  const reminder = await styleReminderForTurn(
    input,
    layers.styleReminder,
    [...seeds.foundTexts, ...seeds.excludeTexts],
    periodSelected,
  );
  const reminderOn = reminder.lines.length > 0 || reminder.issues.length > 0;
  const twoStageOn = Boolean(layers.twoStage);
  const factRewriteOn = Boolean(layers.factRewrite);
  const emotionInertiaOn = Boolean(
    layers.emotionInertia &&
      (normalizeEmotionDynamics(effectiveStyleProfile(input.persona).emotionDynamics) ||
        conflictTurn.coldLines.length > 0 ||
        conflictTurn.triggerLines.length > 0 ||
        conflictTurn.forceRepair ||
        Boolean(inertiaLine)),
  );

  if (input.exclude || input.providedHistoryOnly) {
    const built = await buildPromptBundleForPersona({
      persona: input.persona,
      userId: input.userId,
      locale: input.locale,
      now: input.now,
      userMessage: input.userMessage,
      sampledAct,
      periodId: input.periodId ?? null,
      quotedSection: input.quotedSection,
      /**
       * The rehearsal's appended instruction (C3.2) is application copy
       * and goes in as an instruction, not as scene material.
       */
      guardInstruction: input.sceneOverlay ?? null,
      groupOverlay: input.groupOverlay ?? null,
      summarySection: input.summarySection,
      memories: input.memories as never,
      microRules: layers.rules ? undefined : null,
      imperfectionProfile: layers.imperfection ? undefined : null,
      suppressions: layers.suppressions ? undefined : null,
      lexicon: layers.lexicon ? undefined : null,
      peopleSection: layers.people ? undefined : null,
      stancesSection: layers.stances ? undefined : null,
      skipExemplars: !layers.exemplars,
      restrictExemplarsToAct: clustersOn,
      actClusterLines: clusterLines,
      coldLines: conflictTurn.coldLines,
      repairLines: conflictTurn.repairLines,
      triggerLines: conflictTurn.triggerLines,
      inertiaLine,
      closing: closingTurn.closing,
      closerLines: closingTurn.closerLines,
      inSessionShare,
      excludeExemplarIds: [...(input.exclude?.recordIds ?? []), ...seeds.excludeIds],
      excludeExemplarTexts: [...(input.exclude?.texts ?? []), ...seeds.excludeTexts],
      seedTurnsNote: seeds.note,
      styleReminderLines: reminder.lines,
      reanchorIssues: reminder.issues,
      exemplarSection,
      contrastSection,
      markRecalled: false,
      history: input.history,
    });
    const historyMessages: LLMMessage[] = input.history.map((row) => {
      const kind =
        row.metadata && typeof row.metadata === "object"
          ? (row.metadata as { kind?: unknown }).kind
          : null;
      return {
        role: row.role === "user" ? "user" : "assistant",
        content: kind === "sticker"
          ? renderRecordContent({ kind: "sticker", content: row.content }, input.locale)
          : row.content,
      };
    });
    const messages = [asSystemMessage(built.prompt, built.cacheBreak), ...historyMessages];
    return {
      kind: "model",
      sampledAct,
      ...actMeta,
      messages,
      ...length,
      layersUsed: withLogitBiasLayer(
        withMeasuredLayers(
          layersUsed,
          length,
          projectionOn,
          fingerprintRerankOn,
          lexiconOn,
          seededOn,
          false,
          reminderOn,
          twoStageOn,
          clustersOn,
          emotionInertiaOn,
          closingTurn.closing,
          peopleLayerOn(layers.people, messages, input.locale),
          stancesLayerOn(layers.stances, messages, input.locale),
          factRewriteOn,
          Boolean(inSessionShare),
        ),
        logitBiasOn,
      ),
      exemplarIds: turnExemplars.map((item) => item.id),
      exemplars: turnExemplars,
      seedRecordIds: seeds.excludeIds,
      recalled: [],
      rng,
      ...(reminder.issues.length > 0 ? { reanchor: reminder.issues } : {}),
      ...(reminder.trigger ? { reanchorTrigger: reminder.trigger } : {}),
      ...(closingTurn.closing
        ? {
            closing: true,
            ...(closingTurn.conditions ? { closingConditions: closingTurn.conditions } : {}),
          }
        : {}),
      ...(routineId ? { routine: routineId } : {}),
    };
  }

  const { composeMessages } = await import("./service");
  const composed = await composeMessages({
    persona: input.persona,
    userId: input.userId,
    userMessage: input.userMessage,
    retrievalQuery: input.retrievalQuery,
    contextLimit: input.contextLimit ?? 20,
    providerName: input.providerName,
    locale: input.locale,
    now: input.now,
    extraConfig: input.extraConfig,
    replyToId: input.replyToId,
    quotedRecordIds: input.quotedRecordIds,
    /**
     * The rehearsal's appended instruction (C3.2).
     *
     * Without this the "retry" generated the very same prompt again —
     * same materials, same angle — so it could not obey an instruction
     * it never saw.
     */
    sceneOverlay: input.sceneOverlay ?? null,
    sampledAct,
    periodId: input.periodId ?? null,
    excludeExemplarIds: seeds.excludeIds,
    excludeExemplarTexts: seeds.excludeTexts,
    skipExemplars: !layers.exemplars,
    restrictExemplarsToAct: clustersOn,
    actClusterLines: clusterLines,
    coldLines: conflictTurn.coldLines,
    inertiaLine,
    repairLines: conflictTurn.repairLines,
    triggerLines: conflictTurn.triggerLines,
    closing: closingTurn.closing,
    closerLines: closingTurn.closerLines,
    inSessionShare,
    seedTurnsNote: seeds.note,
    styleReminderLines: reminder.lines,
    reanchorIssues: reminder.issues,
    exemplarSection,
    contrastSection,
    peopleSection: layers.people ? undefined : null,
    stancesSection: layers.stances ? undefined : null,
  });
  return {
    kind: "model",
    sampledAct,
    ...actMeta,
    messages: composed.messages,
    ...length,
    layersUsed: withLogitBiasLayer(
      withMeasuredLayers(
        layersUsed,
        length,
        projectionOn,
        fingerprintRerankOn,
        lexiconOn,
        seededOn,
        false,
        reminderOn,
        twoStageOn,
        clustersOn,
        emotionInertiaOn,
        closingTurn.closing,
        peopleLayerOn(layers.people, composed.messages, input.locale),
        stancesLayerOn(layers.stances, composed.messages, input.locale),
        factRewriteOn,
        Boolean(inSessionShare),
      ),
      logitBiasOn,
    ),
    exemplarIds: [],
    seedRecordIds: seeds.excludeIds,
    recalled: composed.recalled,
    rng,
    ...(reminder.issues.length > 0 ? { reanchor: reminder.issues } : {}),
    ...(reminder.trigger ? { reanchorTrigger: reminder.trigger } : {}),
    ...(closingTurn.closing
        ? {
            closing: true,
            ...(closingTurn.conditions ? { closingConditions: closingTurn.conditions } : {}),
          }
        : {}),
    ...(routineId ? { routine: routineId } : {}),
  };
}

/**
 * Whether the other person's line carries evidence for the act its
 * adjacency bucket is keyed on (B4.1, the second gate).
 *
 * `ask` is read with the wider question rule: a Chinese question mostly
 * does not start with a question word, and `isQuestionTurn` was written for
 * exactly this read (it lives in `reply-delay`, next to the delay buckets).
 * The other acts use the precision cue tables that sit with the label
 * logic in `speech-acts`.
 */
function userActEvidenceForTurn(text: string, act: UserAct): boolean {
  if (act === "ask") return isQuestionTurn(text);
  return hasUserActCueEvidence(text, act);
}

/**
 * Whether the user's line carries the premise of the sampled action itself
 * (B4.1 follow-up).
 *
 * The adjacency bucket is measured "after a turn like this, they did X";
 * attaching X to a turn that has no premise for it answers a question the
 * other person did not ask. Only the two actions the independent round-6
 * review found mis-attached are gated here: `advise` needs a stated problem
 * or request (or a question), and `answer` needs an actual question. Every
 * other action keeps its round-7 behaviour.
 */
function actPreconditionEvidenceForTurn(act: SpeechAct, text: string): boolean {
  if (act === "answer") return isQuestionTurn(text);
  if (act === "advise") return isQuestionTurn(text) || hasAdviceRequestEvidence(text);
  return true;
}

async function seedPlanForTurn(
  input: TurnInput,
  enabled: boolean,
  sampledAct: SpeechAct | null,
  retrieveForSkip = false,
  precomputed?: Exemplar[],
): Promise<{
  exchanges: SeedExchange[];
  /** The "they said → you replied" targets rendered for the instruction area. */
  targets: SeedTarget[];
  excludeIds: number[];
  excludeTexts: string[];
  note: string | null;
  foundTexts: string[];
}> {
  const empty = {
    exchanges: [] as SeedExchange[],
    targets: [] as SeedTarget[],
    excludeIds: [] as number[],
    excludeTexts: [] as string[],
    note: null as string | null,
    foundTexts: [] as string[],
  };
  if (!enabled && !retrieveForSkip) return empty;
  /**
   * The same candidates the prompt will use (C8.7).
   *
   * They are computed once per turn by `planTurn`. The fallback exists
   * only for a caller that built a seed plan by itself.
   */
  let found: Exemplar[];
  if (precomputed) {
    found = precomputed;
  } else {
    const period = ((input.persona.personaData as { periods?: Array<{ id?: string; from?: string; to?: string }> } | null)?.periods ?? [])
      .find((item) => item.id === input.periodId);
    let records: Array<{ role: string; content: string; id?: number; kind?: string | null }> = [];
    const scope = resolveRecordScope(input.persona);
    try {
      records = await db.getCollectedMessagesForPersona(scope.personaId, scope.userId, { newest: true });
    } catch {
      records = [];
    }
    if (!records.length) return empty;
    found = await retrieveExemplarsWithEmbed({
      userMessage: input.userMessage,
      records: records as never,
      excludeIds: input.exclude?.recordIds,
      excludeTexts: input.exclude?.texts,
      personaData: input.persona.personaData as never,
      sampledAct,
      emotion: input.actCondition?.emotion ?? input.persona.emotionalState ?? null,
      now: input.now,
      timeZone: (input.persona as { timezone?: string | null }).timezone ?? null,
      period: period?.from && period?.to ? { from: period.from, to: period.to } : null,
      history: input.history,
      personaId: input.persona.id,
      userId: input.userId,
    });
  }
  if (!found.length) return empty;
  const foundTexts = found.flatMap((item) => [...(item.rawTurn ?? item.turn), ...item.previousUserTurn]);
  if (!enabled) return { ...empty, foundTexts };
  const exchanges = selectSeedExchanges({
    exemplars: found,
    personaData: input.persona.personaData as { harmReport?: never } | null,
  });
  const targets = seedTargetsFor(exchanges);
  return {
    exchanges,
    targets,
    excludeIds: exchanges.flatMap((item) => item.recordIds),
    excludeTexts: [
      ...exchanges.flatMap((item) => [...item.user, ...item.them]),
      ...found.flatMap((item) =>
        [...(item.rawTurn ?? item.turn), ...item.previousUserTurn].filter((line) => !isSafeSeedLine(line)),
      ),
    ],
    foundTexts,
    note: renderSeedTargets(targets, input.locale) || null,
  };
}

function lengthCapForTurn(
  enabled: boolean,
  input: TurnInput,
): { maxTokens?: number; stop?: string[]; maxChars?: number } {
  if (!enabled) return {};
  /**
   * A group's lines are their own length (C9.8).
   *
   * The pair's fingerprint describes one-to-one replies; what someone
   * writes in a room with several people is shorter and flatter. The
   * measured median is the only length source the group profile has, so
   * the cap is a little above it.
   */
  const groupMax = input.groupStyle?.maxChars;
  if (typeof groupMax === "number" && Number.isFinite(groupMax) && groupMax > 0) {
    const maxChars = Math.max(12, Math.min(400, Math.round(groupMax)));
    return { maxTokens: Math.ceil(maxChars * 2), maxChars };
  }
  const fingerprint = effectiveStyleProfile(input.persona).fingerprint ?? null;
  const behavior = loadBehaviorProfile(input.persona);
  const burstMax = behavior ? Math.max(0, ...behavior.burstSizes) : 0;
  const userMaxTokens =
    typeof input.extraConfig?.maxTokens === "number" ? input.extraConfig.maxTokens : undefined;
  const budget = replyBudget(fingerprint, burstMax, {
    userMaxTokens,
    newlineRate: behavior?.newlineRate ?? null,
  });
  if (!budget) return {};
  return {
    maxTokens: budget.maxTokens,
    stop: budget.stop,
    maxChars: budget.maxChars,
  };
}

function routineForTurn(input: TurnInput, timeZone: string | null): string | null {
  const events = normalizeLifeEvents(
    (input.persona.personaData as { lifeEvents?: unknown } | null)?.lifeEvents,
  );
  return currentRoutines(events, input.now, timeZone)[0]?.id ?? null;
}

function peopleLayerOn(
  enabled: boolean,
  messages: LLMMessage[],
  locale: Locale,
): boolean {
  if (!enabled) return false;
  const prompt = String(messages[0]?.content ?? "");
  return prompt.includes(copy(locale, "prompt.peopleHeading"));
}

function stancesLayerOn(
  enabled: boolean,
  messages: LLMMessage[],
  locale: Locale,
): boolean {
  if (!enabled) return false;
  return String(messages[0]?.content ?? "").includes(copy(locale, "prompt.stancesHeading"));
}

function withMeasuredLayers(
  layersUsed: LayerId[],
  length: { maxChars?: number },
  projectionOn: boolean,
  fingerprintRerankOn: boolean,
  lexiconOn: boolean,
  seededOn = false,
  ritualOn = false,
  styleReminderOn = false,
  twoStageOn = false,
  actClustersOn = false,
  emotionInertiaOn = false,
  closingOn = false,
  peopleOn = false,
  stancesOn = false,
  factRewriteOn = false,
  inSessionOn = false,
): LayerId[] {
  const extra: LayerId[] = [];
  if (length.maxChars != null) extra.push("lengthCap");
  if (projectionOn) extra.push("projection");
  if (fingerprintRerankOn) extra.push("fingerprintRerank");
  if (lexiconOn) extra.push("lexicon");
  if (seededOn) extra.push("seededTurns");
  if (ritualOn) extra.push("ritual");
  if (styleReminderOn) extra.push("styleReminder");
  if (twoStageOn) extra.push("twoStage");
  if (actClustersOn) extra.push("actClusters");
  if (emotionInertiaOn) extra.push("emotionInertia");
  if (closingOn) extra.push("closing");
  if (peopleOn) extra.push("people");
  if (stancesOn) extra.push("stances");
  if (factRewriteOn) extra.push("factRewrite");
  if (inSessionOn) extra.push("inSession");
  if (extra.length === 0) return layersUsed;
  const used = new Set<LayerId>([...layersUsed, ...extra]);
  return LAYERS.filter((id) => used.has(id));
}

/**
 * Whether this persona has anything the token-bias layer could act on
 * (B9.3): a measured `never` list, a confirmed "never says this", or a
 * measured burst shape for the grammar.
 *
 * Nothing is filled in when the data is missing — the layer is simply not
 * one of the layers this turn used.
 */
function structuredOutputDataFor(persona: Persona): boolean {
  if (bannedWordsForPersona(persona).length > 0) return true;
  const behavior = loadBehaviorProfile(persona);
  return Boolean(behavior && behavior.burstSizes.length > 0);
}

/** Adds `logitBias` in the order `LAYERS` declares it, when it is on. */
function withLogitBiasLayer(layers: LayerId[], on: boolean): LayerId[] {
  if (!on || layers.includes("logitBias")) return layers;
  const used = new Set<LayerId>([...layers, "logitBias"]);
  return LAYERS.filter((id) => used.has(id));
}

/**
 * The sampler fields this turn may send (B9.3), or nothing.
 *
 * `plan.layersUsed` says the layer ran for this turn; the endpoint has the
 * last word on whether a field can travel at all. The token ids are built
 * from the model name the provider reports — an unknown tokenizer
 * produces no bias rather than a wrong one. The shape comes from the
 * measured burst: how many lines they write in one go.
 */
function structuredOutputForTurn(
  input: TurnInput,
  plan: TurnPlan,
  provider: LLMProvider,
): { logitBias?: Record<string, number>; grammar?: string } {
  if (!plan.layersUsed.includes("logitBias")) return {};
  const descriptor = {
    providerName: provider.name,
    baseUrl: provider.baseUrl,
    /**
     * The switches live on the provider's configuration row. Chat has
     * them on the turn; the evaluation, group rooms, rehearsal and drift
     * only have the provider instance, which carries the row's settings
     * (B9.3 acceptance fix). A provider without attached settings falls
     * back to the official-address rule alone.
     */
    extraConfig: input.extraConfig ?? provider.extraConfig,
  };
  const out: { logitBias?: Record<string, number>; grammar?: string } = {};
  if (providerSupportsLogitBias(descriptor)) {
    const bias = buildLogitBias({
      model: provider.modelName,
      banned: bannedWordsForPersona(input.persona),
    });
    if (Object.keys(bias).length > 0) out.logitBias = bias;
  }
  if (providerSupportsGrammar(descriptor)) {
    const behavior = loadBehaviorProfile(input.persona);
    const burstMax = behavior ? Math.max(1, ...behavior.burstSizes) : 0;
    if (burstMax > 0) {
      out.grammar = shapeGrammar({
        maxLines: Math.min(burstMax, GRAMMAR_MAX_LINES),
      });
    }
  }
  return out;
}

function asSystemMessage(prompt: string, cacheBreak?: number): LLMMessage {
  return cacheBreak != null
    ? { role: "system", content: prompt, cacheBreak }
    : { role: "system", content: prompt };
}

/**
 * The second pass of the two-stage layer: a constrained style edit of
 * the first pass's own reply (B2.4).
 *
 * The old second pass regenerated the reply from a gist and the content
 * drifted with it — blind likelihood and length were worse on than off
 * (bgen §2.4). The edit is now quoted into the full prompt and the
 * caller rejects any answer that changes the content tokens, reorders
 * them, or rewrites more than half the characters; on a rejection the
 * first-pass text is the reply.
 */
function constrainedEditMessages(
  messages: LLMMessage[],
  draft: string,
  locale: Locale,
): LLMMessage[] {
  const line = copy(locale, "prompts.twoStage.edit", { draft });
  const first = messages[0];
  if (!first || first.role !== "system" || typeof first.content !== "string") {
    return [{ role: "system", content: line }, ...messages];
  }
  return [{ ...first, content: `${first.content}\n\n${line}` }, ...messages.slice(1)];
}

/**
 * The unlike/rewrite rows for this turn, ranked by the hybrid index.
 *
 * The query is the current message plus the last two context lines: the
 * pair's situation has to be close to *this* moment, not to a later
 * moment in the same conversation.
 */
async function contrastSectionForTurn(input: TurnInput): Promise<string> {
  const query = [input.userMessage, ...input.history.slice(-2).map((row) => row.content)]
    .filter(Boolean)
    .join(" ")
    .trim();
  if (!query) return "";
  try {
    const pairs = await contrastPairsForTurn({
      personaId: input.persona.id,
      userId: input.userId,
      query,
    });
    if (!pairs.length) return "";
    return renderContrastPairs(
      pairs.map((pair) => ({ unlike: pair.unlike, rewrite: pair.rewrite })),
      input.locale,
    );
  } catch {
    return "";
  }
}

async function historyForReanchor(input: TurnInput): Promise<TurnInput["history"]> {
  if (input.history.length > 0) return input.history;
  try {
    const rows = await db.getMessagesByPersonaId(input.persona.id, input.userId, 200);
    return rows
      .filter((row) => (row as { origin?: string }).origin !== "system-notice")
      .map((row) => ({
        role: row.role === "user" ? "user" : "assistant",
        content: row.content,
      }));
  } catch {
    return [];
  }
}

async function styleReminderForTurn(
  input: TurnInput,
  enabled: boolean,
  foundTexts: string[],
  periodSelected: boolean,
): Promise<{ lines: string[]; issues: ReanchorIssue[]; trigger?: ReanchorTrigger }> {
  if (!enabled) return { lines: [], issues: [] };
  const profile = effectiveStyleProfile(input.persona);
  const skip = new Set<string>([...foundTexts, ...(input.exclude?.texts ?? [])]);
  /**
   * The sample pool is measured from the whole record and stored as bare
   * lines with no dates. A selected stretch cannot tell which of them are
   * from after its cut, so it does not show them at all — the same rule
   * `personaAsOfPeriod` applies to the undated prose. The drift reminder
   * below is read from this conversation, not from the record, so it
   * still runs.
   */
  const lines = !periodSelected && profile.samplePool
    ? pickStyleReminderLines({
        pool: profile.samplePool,
        state: input.actCondition?.emotion ?? input.persona.emotionalState,
        rng: seededRandom(styleReminderSeed(input.persona.id, Number(input.persona.chatCount) || 0)),
        skip,
      })
    : [];
  const history = await historyForReanchor(input);
  const detected = detectReanchor({
    history,
    fingerprint: profile.fingerprint ?? null,
    core: fingerprintCoreForTurn(input) ?? profile.fingerprint ?? null,
  });
  return {
    lines,
    issues: detected?.issues ?? [],
    ...(detected?.trigger ? { trigger: detected.trigger } : {}),
  };
}

function ritualTriggerOf(metadata: unknown): string | null {
  if (!metadata || typeof metadata !== "object") return null;
  const ritual = (metadata as { ritual?: unknown }).ritual;
  return typeof ritual === "string" && ritual.trim() ? ritual : null;
}

function spokenMillis(value: Date | string | null | undefined): number | null {
  if (!value) return null;
  const time = value instanceof Date ? value.getTime() : new Date(value).getTime();
  return Number.isNaN(time) ? null : time;
}

function addressFormsForRitual(input: TurnInput): string[] {
  const history = normalizeAddressHistory(effectiveStyleProfile(input.persona).addressHistory);
  const them = history.filter((entry) => entry.direction === "them_to_me").map((entry) => entry.form);
  return [...new Set([...them, ...defaultAddressForms()].filter(Boolean))];
}

function ritualTurnBlocked(input: TurnInput): boolean {
  if (input.replyToId) return true;
  if (input.quotedSection) return true;
  if (input.sceneOverlay) return true;
  if ((input.persona as { activeSceneId?: number | null }).activeSceneId) return true;
  if (input.mediaType && input.mediaType !== "text") return true;
  return false;
}

function ritualReplyAllowed(
  reply: { text: string; recordId: number },
  input: TurnInput,
  isOver: boolean,
  forms: string[],
): boolean {
  if (input.exclude?.recordIds?.includes(reply.recordId)) return false;
  if (input.exclude?.texts?.includes(reply.text)) return false;
  const kept = filterHarm(
    [{ content: reply.text, role: "assistant" }],
    input.persona.personaData as { harmReport?: never } | null,
  );
  if (kept.length === 0) return false;
  if (isOver && forms.some((form) => form && reply.text.includes(form))) return false;
  return true;
}

async function ritualUsedRecently(input: TurnInput, trigger: string): Promise<boolean> {
  const since = input.now.getTime() - RITUAL_COOLDOWN_MS;
  for (const row of input.history) {
    if (row.role !== "assistant") continue;
    if (ritualTriggerOf(row.metadata) !== trigger) continue;
    const at = spokenMillis(row.timestamp);
    if (at == null || at >= since) return true;
  }
  try {
    const rows = await db.getMessagesSince(
      input.persona.id,
      input.userId,
      new Date(since),
      50,
      "assistant",
    );
    return rows.some((row) => ritualTriggerOf((row as { metadata?: unknown }).metadata) === trigger);
  } catch {
    return false;
  }
}

async function ritualPlanForTurn(
  input: TurnInput,
  enabled: boolean,
  rng: () => number,
): Promise<{ trigger: string; reply: string; recordId?: number } | null> {
  if (!enabled) return null;
  if (ritualTurnBlocked(input)) return null;
  const rituals = normalizeRituals(effectiveStyleProfile(input.persona).rituals);
  if (rituals.length === 0) return null;
  const entry = matchRitual(input.userMessage, rituals);
  if (!entry) return null;
  if (await ritualUsedRecently(input, entry.trigger)) return null;
  const phase = (input.persona.personaData as { relationshipPhase?: string } | null)?.relationshipPhase ?? null;
  const isOver = relationshipIsOver(input.persona.togetherTo, phase);
  const forms = addressFormsForRitual(input);
  const picked = sampleRitualReply(entry, rng, (text) => {
    const row = entry.replies.find((item) => item.text === text);
    if (!row) return false;
    return ritualReplyAllowed(row, input, isOver, forms);
  });
  if (!picked) return null;
  return { trigger: entry.trigger, reply: picked.text, recordId: picked.recordId };
}

function inSessionShareForTurn(
  input: TurnInput,
  enabled: boolean,
  timeZone: string | null,
): string | null {
  if (!enabled) return null;
  const profile = normalizeInSession(effectiveStyleProfile(input.persona).inSession);
  if (!profile) return null;
  /**
   * The share used to be the old self-start rate. Round 7 added the
   * measurable one — an opener after the other side went quiet for more
   * than five minutes, counted only when it stays on the topic — and it
   * is the number this line should follow when present. Profiles written
   * before the measurement keep the old rate.
   */
  const shareRate = profile.relatedRate ?? profile.selfStartRate;
  const draw = seededRandom(`${input.seed}:in-session`)();
  if (draw >= shareRate) return null;
  const raw = pickInSessionFact(
    normalizeLifeEvents((input.persona.personaData as { lifeEvents?: unknown } | null)?.lifeEvents),
    input.now,
    timeZone,
  );
  const fact = raw ? clipPromptFact(raw) : null;
  if (!fact) return null;
  return copy(input.locale, "prompt.inSessionShare", { fact });
}

/**
 * The conditions the closing instruction waits for (B4.6, round 6).
 *
 * The measured profile says *when* this person usually closes, but the
 * old decision leaned on one number that could not carry it: `lengthMin`
 * is measured over six-hour scenes, while the session it was compared
 * with is cut at thirty-minute gaps. In production the comparison almost
 * never fired (an eight-hour continuous chat is not a thing), and on the
 * evaluation path the session fixture made it fire on every single case.
 *
 * The layer now also reads whether the other side still wants an answer —
 * a question, or several lines sent without a reply — and only offers a
 * close when one of the real closing situations holds: late at night,
 * near their measured bedtime after a conversation long enough to be
 * tired, a genuinely long session on the chat's own ruler, or the user's
 * own goodnight. Even then it only says closing is allowed.
 *
 * A user question always wins. Closing over a question is the one
 * behaviour this layer must not have: it answers nothing.
 */
export const CLOSING_LONG_SESSION_MIN_FLOOR = 45;
export const CLOSING_FATIGUE_SESSION_MIN = 20;
/** A session this deep is tiring even outside their measured bedtime. */
export const CLOSING_DEEP_SESSION_MIN = 90;
/** No close in the opening minutes of a conversation. */
export const CLOSING_WARMUP_MIN = 10;
/** C10.5: 00:00–05:00 only counts as late night after a session this long. */
export const CLOSING_LATE_SESSION_MIN = 45;
// i18n:allow-input — the user's own farewell words, in the records' language.
const CLOSING_USER_FAREWELL =
  /(?:晚安|睡了|睡啦|去睡|先睡|睡觉了|拜拜|再见|明天见|明天聊|先这样|不聊了|困了)/;

export interface ClosingConditions {
  /** Late night: the service's usage signal, or the clock at 00:00–05:00 in a long session. */
  lateNight: boolean;
  /** A session past the length one of theirs usually runs, on the chat's own ruler. */
  longSession: boolean;
  /** Near their measured bedtime after a conversation of real length, or a very deep session. */
  highFatigue: boolean;
  /** The clock sits inside their measured bedtime window. */
  bedtime: boolean;
  /** The user's last line is a question: answer it, do not close over it. */
  asks: boolean;
  /** The user sent several lines and none has been answered yet (B5.1). */
  doubleText: boolean;
  /** The user's last line is an explicit goodnight or farewell. */
  userFarewell: boolean;
  sessionMin: number;
}

export function closingConditionsForTurn(params: {
  now: Date;
  lateNight?: boolean;
  profile: SessionProfile;
  sessionMin: number;
  timeZone: string | null;
  userMessage?: string | null;
  doubleText?: boolean;
}): ClosingConditions {
  const personaMinute = minuteOfDay(params.now, params.timeZone);
  const bedtime = params.profile.bedtime;
  const bedtimeWindow = Boolean(
    bedtime && personaMinute >= bedtime.p25 && personaMinute <= bedtime.p75 + 30,
  );
  const lateByClock =
    personaMinute < 5 * 60 && params.sessionMin > CLOSING_LATE_SESSION_MIN;
  return {
    lateNight: params.lateNight === true || lateByClock,
    longSession: params.sessionMin >= CLOSING_LONG_SESSION_MIN_FLOOR,
    highFatigue:
      (bedtimeWindow && params.sessionMin >= CLOSING_FATIGUE_SESSION_MIN) ||
      params.sessionMin >= CLOSING_DEEP_SESSION_MIN,
    bedtime: bedtimeWindow,
    asks: isQuestionTurn(params.userMessage),
    doubleText: params.doubleText === true,
    userFarewell: CLOSING_USER_FAREWELL.test(String(params.userMessage ?? "")),
    sessionMin: params.sessionMin,
  };
}

/**
 * How many lines at the end of the conversation the other person sent
 * without an answer in between.
 *
 * B5.1 answers a burst as one turn, so a run of two or more here means
 * the other side is still waiting for a reply — closing now would talk
 * over them. The evaluation path passes the held-out context as
 * `history`; the conversation path passes no history, so the recent rows
 * already read for the closing bookkeeping are the fallback.
 */
function trailingUserLines(rows: Array<{ role?: string | null }>): number {
  let run = 0;
  for (let i = rows.length - 1; i >= 0; i -= 1) {
    if (rows[i]?.role !== "user") break;
    run += 1;
  }
  return run;
}

async function closingForTurn(
  input: TurnInput,
  enabled: boolean,
  periodSelected: boolean,
): Promise<{
  closing: boolean;
  closerLines: string[];
  conditions: ClosingConditions | null;
}> {
  const empty = { closing: false, closerLines: [] as string[], conditions: null };
  if (!enabled) return empty;
  const profile = normalizeSessionProfile(effectiveStyleProfile(input.persona).sessions);
  if (!profile) return empty;
  let sessionStart: Date | null = null;
  try {
    sessionStart = await db.getSessionStartAt(input.persona.id, input.userId);
  } catch {
    sessionStart = null;
  }
  if (!sessionStart) return empty;
  const sessionMin = (input.now.getTime() - sessionStart.getTime()) / 60_000;
  let recent: Array<{ role?: string | null; metadata?: unknown }> = [];
  let closedThisSession = false;
  try {
    recent = (await db.getMessagesSince(
      input.persona.id,
      input.userId,
      sessionStart,
    )) as Array<{ role?: string | null; metadata?: unknown }>;
    closedThisSession = recent.some((row) => {
      const meta = row.metadata as { closing?: unknown } | null | undefined;
      return Boolean(meta && typeof meta === "object" && meta.closing === true);
    });
  } catch {
    recent = [];
    closedThisSession = false;
  }
  const personaZone = (input.persona as { timezone?: string | null }).timezone ?? null;
  let userZone: string | null = null;
  if (!personaZone?.trim()) {
    try {
      userZone = await db.getUserTimezone(input.userId);
    } catch {
      userZone = null;
    }
  }
  const timeZone = preferredClockZone(personaZone, userZone);
  /**
   * The measured closing lines, ready for the prompt.
   *
   * The closers are material, like the other lines measured from the
   * records. A line the user asked to remove for harm must not come
   * back through the closing block after the exemplar and conflict
   * blocks have already filtered it.
   */
  const measuredClosers = () =>
    filterHarm(
      profile.closers.map((row) => ({ content: row.text, role: "assistant" as const })),
      input.persona.personaData as { harmReport?: never } | null,
    )
      .slice(0, CLOSER_PROMPT_MAX)
      .map((row) => row.content);

  const doubleText =
    trailingUserLines(input.history.length > 0 ? input.history : recent) >= 2;
  const conditions = closingConditionsForTurn({
    now: input.now,
    lateNight: input.lateNight,
    profile,
    sessionMin,
    timeZone,
    userMessage: input.userMessage,
    doubleText,
  });

  /** No measured closing habit: nothing to fall back on (the old floor). */
  if (profile.closeByThemRate < CLOSE_BY_THEM_MIN) return empty;
  /** A closing is said once a session; the user may keep talking after it. */
  if (closedThisSession) return empty;
  /**
   * The opening minutes of a conversation are not a place to end it. The one
   * exception is the other side's own goodnight: answering a farewell is not
   * the app ending a conversation early.
   */
  if (sessionMin < CLOSING_WARMUP_MIN && !conditions.userFarewell) return empty;
  /** The other side is still asking for an answer. */
  if (conditions.asks || conditions.doubleText) return empty;
  /** One of the closing situations has to hold; otherwise ordinary behaviour. */
  if (
    !(
      conditions.lateNight ||
      conditions.longSession ||
      conditions.highFatigue ||
      conditions.userFarewell
    )
  ) {
    return empty;
  }
  /**
   * The closers are measured from the whole record as bare lines. A
   * selected stretch leaves them out; the decision to close this session
   * is about this conversation and stays.
   */
  return { closing: true, closerLines: periodSelected ? [] : measuredClosers(), conditions };
}

function conflictMaterialForTurn(
  input: TurnInput,
  enabled: boolean,
  periodSelected: boolean,
): { coldLines: string[]; repairLines: string[]; triggerLines: string[]; forceRepair: boolean } {
  const empty = {
    coldLines: [] as string[],
    repairLines: [] as string[],
    triggerLines: [] as string[],
    forceRepair: false,
  };
  if (!enabled) return empty;
  const profile = effectiveStyleProfile(input.persona);
  const conflict = normalizeConflictProfile(profile.conflict);
  const triggers = normalizeTriggers(profile.triggers) ?? [];
  const state = String(input.actCondition?.emotion ?? input.persona.emotionalState ?? "");
  /**
   * The cold material is the measured sentences, or the measured freeze
   * words when the records kept no sentence (the corpus's cold answers
   * are one or two characters and have no period, so `coldLines` is
   * empty there — round 7 added `coldShortLines` for exactly that read).
   * A fallback rather than a union: both fields are reads of the same
   * stretches, and the sentences already cover the case they exist for.
   */
  const coldState = state === "distant" || state === "melancholy";
  const coldLines =
    conflict && coldState
      ? conflict.coldLines.length > 0
        ? conflict.coldLines.slice(0, 5)
        : (conflict.coldShortLines ?? []).slice(0, 5)
      : [];
  const since = sinceStamp(input.persona);
  const forceRepair =
    Boolean(conflict) &&
    Boolean(since) &&
    shouldForceRepair({
      state,
      sinceMin: (input.now.getTime() - since!.at) / 60_000,
      profile: conflict!,
      random: seededRandom(`${input.persona.id}:${since!.iso}`),
    });
  const triggerLines = triggers.slice(0, 5).map((entry) => {
    const label = copy(input.locale, USER_ACT_COPY_KEYS[entry.userAct]);
    const example = entry.examples[0]?.text ?? "";
    return example ? `${label} ${example}` : label;
  });
  /**
   * The cold, repair and trigger material is measured from the whole
   * record and stored without dates. A selected stretch cannot show a
   * line that may be from after its cut, so the words are left out — the
   * measured decision (whether this is a repair turn) stays.
   */
  if (periodSelected) {
    return { coldLines: [], repairLines: [], triggerLines: [], forceRepair };
  }
  return {
    coldLines,
    repairLines: forceRepair && conflict ? conflict.repairLines.slice() : [],
    triggerLines,
    forceRepair,
  };
}

export interface ColdTurnDecision {
  cold: NonNullable<TurnPlan["cold"]>;
  /** The line this turn says. `null` is a silence turn. */
  line: string | null;
}

/**
 * The session-level cold stretch for this turn, if there is one (B4.5).
 *
 * An existing stretch is continued or closed from the transcript read;
 * a landmine line that lands now opens the stretch on this very turn.
 *
 * The read only runs for a persona whose records measured the behaviour:
 * a conflict profile or a trigger table. Without that evidence an
 * ordinary short reply —「嗯」 to「吃饭了吗」— is not a fight, and no
 * session state is imposed on a persona that never had one.
 *
 * The transcript is the caller's `history` when it has one, and the
 * stored conversation otherwise. Chat leaves `history` empty because the
 * prompt builder reads the conversation itself, so the database read is
 * the production path; the evaluation and group turns are excluded before
 * it happens.
 */
async function coldModeTurnFor(
  input: TurnInput,
  enabled: boolean,
): Promise<ColdTurnDecision | null> {
  if (!enabled) return null;
  if (input.exclude || input.providedHistoryOnly) return null;
  if (input.forcedAct || input.sceneOverlay) return null;
  const profile = effectiveStyleProfile(input.persona);
  const conflict = normalizeConflictProfile(profile.conflict);
  const triggers = normalizeTriggers(profile.triggers) ?? [];
  if (!conflict && triggers.length === 0) return null;
  let messages: ColdMessage[] = input.history;
  if (messages.length === 0) {
    try {
      const rows = await db.getMessagesByPersonaId(
        input.persona.id,
        input.userId,
        COLD_HISTORY_LIMIT,
      );
      messages = Array.isArray(rows) ? (rows as ColdMessage[]) : [];
    } catch {
      messages = [];
    }
  }
  const run = detectColdRun({
    messages,
    userMessage: input.userMessage,
    repairLines: conflict?.repairLines ?? [],
    maxTurns: COLD_MAX_TURNS,
  });
  if (run.active) {
    return {
      cold: { turns: run.turns + 1, trigger: run.trigger },
      line: coldLineFor(run, conflict?.coldLines ?? []),
    };
  }
  /**
   * The cap closes the stretch the way the records usually did: the
   * persona says the measured repair line. A persona with no measured
   * repair line has no words to end it with, so the cap simply lets the
   * ordinary warm generation take over.
   */
  if (run.reason === "cap") {
    const repair = repairLineFor(conflict?.repairLines ?? []);
    if (repair) return { cold: { turns: run.turns + 1, repair: true }, line: repair };
  }
  /**
   * The freeze starts on the landmine line itself (B4.5).
   *
   * The records show the first cold reply answering the trigger, before
   * any repair or follow-up: model-side generation alone only produced a
   * cold first reply 0/8 times on natural landmines, so the measured rule
   * — a trigger gets one to three characters or silence — decides this
   * turn. The state machine above then keeps the stretch going.
   *
   * The vocabulary alone was too eager: six ordinary lines that merely
   * mentioned the game / coming home late / staying up were frozen in the
   * round-six specificity probe. The opening now also has to read as a
   * complaint or accusation (or sit close to a line this persona's own
   * records measured as a trigger). The persistence read above is
   * untouched — it still uses the vocabulary alone, because a stretch
   * already under way must keep going on its own terms.
   */
  if (isColdOpeningTrigger({ message: input.userMessage, conflict, triggers })) {
    return {
      cold: { turns: 1, trigger: normalizeColdText(input.userMessage) },
      line: coldOpeningLineFor(conflict, input.userMessage),
    };
  }
  return null;
}

function sinceStamp(persona: { emotionalStateSince?: Date | string | null }): { at: number; iso: string } | null {
  const raw = persona.emotionalStateSince;
  if (!raw) return null;
  const date = raw instanceof Date ? raw : new Date(raw);
  const at = date.getTime();
  if (!Number.isFinite(at)) return null;
  return { at, iso: date.toISOString() };
}

function actClusterLinesForTurn(
  enabled: boolean,
  sampledAct: SpeechAct | null,
  input: TurnInput,
  rng: () => number,
  periodSelected: boolean,
): string[] {
  /**
   * The act clusters are record lines measured from the whole record,
   * stored without dates. A selected stretch leaves them out; the act
   * instruction itself is not record material and stays.
   */
  if (!enabled || !sampledAct || periodSelected) return [];
  const clusters = effectiveStyleProfile(input.persona).actClusters?.[sampledAct];
  if (!clusters || clusters.length === 0) return [];
  return pickActClusterLines(clusters, rng);
}

export function fingerprintCoreForTurn(input: TurnInput): StyleFingerprintCore | null {
  /**
   * A group turn projects from the public surface when there is one
   * (C9.8): how the person writes in a room is not how they write to one
   * person. Missing means the stored fingerprint stands.
   */
  const groupFp = input.groupStyle?.fingerprint ?? null;
  if (groupFp) {
    if (groupFp.samples < 1 || !groupFp.endings) return null;
    return groupFp;
  }
  const fp = effectiveStyleProfile(input.persona).fingerprint ?? null;
  if (!fp || fp.samples < 1 || !fp.endings) return null;
  const emotion = input.actCondition?.emotion ?? input.persona.emotionalState;
  if (typeof emotion === "string" && (FINGERPRINT_STATES as readonly string[]).includes(emotion)) {
    const per = fp.perState?.[emotion as EmotionalState];
    if (per) return per;
  }
  return fp;
}

function finalizeGenerated(
  text: string,
  plan: TurnPlan,
  input: TurnInput,
): { text: string; projection: string[]; projectionDiff: ProjectionChange[] } {
  /**
   * The cap runs first and the projection last.
   *
   * The other order was not a fixed point: the projection strips the mark the
   * bubble really ends on, then the cap cuts the reply back to a sentence
   * boundary — and a cut can land right after a `？` or `。` the projection had
   * just taken off the *old* end. The final text then carried terminal
   * punctuation again, so the deterministic habit the layer exists for was
   * undone by a later step. Capping first means the projection sees the text
   * that actually goes out.
   */
  const capped = applyLengthCap(text, plan, []);
  let next = capped.text;
  let projection: string[] = [...capped.projection];
  /**
   * The bubble-by-bubble diff, so the stored message says what the
   * projection actually changed — the rule names alone cannot show a
   * blind judge why a line reads the way it does.
   */
  let projectionDiff: ProjectionChange[] = [];
  if (plan.layersUsed.includes("projection")) {
    const core = fingerprintCoreForTurn(input);
    if (core) {
      const styled = projectStyle(next, core, seededRandom(input.seed));
      next = styled.text;
      projection = [...projection, ...styled.applied];
      projectionDiff = styled.changes;
    }
  }
  /**
   * The memorial boundary, after the model has spoken (C7.1).
   *
   * The two question families never reach the model — `admitUserMessage`
   * answers them from the record. This is the second net for every other
   * turn: a memorial persona that asserts a present place, a present
   * activity, a present life, or a new promise gets the guarded fallback
   * instead. Quoted record lines are exempt (see memorial-guard.ts); the
   * persona may say what was said before.
   *
   * It runs last, on the text that would actually be sent, because the cap
   * and the projection can both cut the reply up — a claim must be judged
   * in the sentence the user would read.
   */
  const settings = normalizePersonaSettings(input.persona.settings);
  const guarded = guardMemorialReply({
    reply: next,
    locale: input.locale,
    memorial: settings.mode === "memorial",
    deathday: settings.memorial?.deathday ?? null,
    questionFamily: detectMemorialQuestion(input.userMessage),
  });
  if (guarded.replacement) next = guarded.text;
  return { text: next, projection, projectionDiff };
}

function tighterTokenBudget(plan: number | undefined, requested: number | undefined): number | undefined {
  if (plan == null) return requested;
  if (requested == null) return plan;
  return Math.min(plan, requested);
}

function withFactRewriteInstruction(messages: LLMMessage[], locale: Locale): LLMMessage[] {
  const line = copy(locale, "prompt.factRewrite");
  if (messages.length === 0) return [{ role: "system", content: line }];
  const first = messages[0]!;
  if (first.role !== "system") return [{ role: "system", content: line }, ...messages];
  return [{ ...first, content: `${first.content}\n\n${line}` }, ...messages.slice(1)];
}

function claimsContextFor(plan: TurnPlan, input: TurnInput): VerifyClaimsContext {
  return {
    personaId: input.persona.id,
    userId: input.userId,
    memories: plan.recalled.map((row) => ({
      id: row.id,
      title: row.title,
      description: row.description,
      // A memory taken from the user's line in this chat is a premise
      // they asserted, not something the persona said — the fact check
      // needs both fields to tell the difference (B6.6).
      subject: row.subject,
      source: row.source ?? null,
      // This path only reads `supported`, but a memory reached the
      // reply through the same `recalled` list as the annotator's — the
      // day belongs with it here as well.
      date: row.date ?? null,
    })),
  };
}

function applyLengthCap(text: string, plan: TurnPlan, projection: string[]): {
  text: string;
  projection: string[];
} {
  if (plan.maxChars == null) return { text, projection };
  const capped = capReply(text, plan.maxChars);
  if (!capped.capped) return { text, projection };
  return { text: capped.text, projection: [...projection, "length_cap"] };
}

async function invokeAbortable(
  provider: LLMProvider,
  params: Parameters<typeof llmService.invokeWithProvider>[1],
  signal?: AbortSignal,
): Promise<string> {
  if (signal?.aborted) {
    const error = new Error("aborted");
    error.name = "AbortError";
    throw error;
  }
  const work = llmService.invokeWithProvider(provider, {
    ...params,
    options: {
      ...params.options,
      purpose: params.options?.purpose ?? "reply",
      signal,
    },
  });
  if (!signal) return work;
  return await Promise.race([
    work,
    new Promise<string>((_, reject) => {
      const fail = () => {
        const error = new Error("aborted");
        error.name = "AbortError";
        reject(error);
      };
      if (signal.aborted) fail();
      else signal.addEventListener("abort", fail, { once: true });
    }),
  ]);
}

export async function* executePlan(
  plan: TurnPlan,
  input: TurnInput,
  io: {
    provider: LLMProvider;
    plannerProvider?: LLMProvider;
    voiceProvider?: LLMProvider;
    mode: "stream" | "once";
    rerank: boolean;
    signal?: AbortSignal;
    options: Pick<
      LLMOptions,
      | "temperature"
      | "maxTokens"
      | "provider"
      | "topP"
      | "presencePenalty"
      | "frequencyPenalty"
      | "extraBody"
    >;
    emitDeltas?: boolean;
    trainingTexts?: string[];
    /** Chat fills an empty answer with the silence copy. Evaluation leaves it empty so the case is skipped. */
    emptyAsSilence?: boolean;
    /**
     * The persona's tools (C9.4).
     *
     * The caller decides whether they are allowed this turn — the web
     * channel, not a memorial persona, not an evaluation — and what to
     * do with a photograph the model sends. Missing means no tools.
     */
    tools?: {
      enabled: boolean;
      onPhoto?: (photo: ToolPhoto) => void;
    };
  },
): AsyncGenerator<
  | { type: "thinking" }
  | { type: "delta"; text: string }
  | {
        type: "final";
        text: string;
        projection: string[];
        projectionDiff?: ProjectionChange[];
        rerank?: RerankResult;
        twoStage?: "ok" | "fallback";
      }
> {
  if (plan.kind === "silence" || plan.kind === "ritual") {
    const text = plan.ritual?.reply ?? "";
    if (text && io.emitDeltas) yield { type: "delta", text };
    yield { type: "final", text, projection: [] };
    return;
  }

  /**
   * The token bias for this turn (B9.3).
   *
   * It is computed once, before the reply paths fork: the rerank,
   * the two-stage voice, the stream and the one-shot all ask the model for
   * the same reply and must all carry the same sampler fields. The planner
   * does not — its answer is JSON, and the bias is for the reply.
   */
  const replyProvider = io.voiceProvider ?? io.provider;
  const sampler = structuredOutputForTurn(input, plan, replyProvider);
  const logitBias = sampler.logitBias;
  /**
   * The grammar travels through the private request fields (B2.8).
   *
   * No adapter has a typed field for it: llama.cpp's server accepts
   * `grammar` next to the OpenAI fields, and a provider without a grammar
   * implementation ignores the extra body. That is why it is only built
   * when the user has said their endpoint understands it.
   */
  const replyExtraBody = sampler.grammar
    ? { ...(io.options.extraBody ?? {}), grammar: sampler.grammar }
    : io.options.extraBody;

  /**
   * The tools turn (C9.4).
   *
   * It is non-streaming by definition: each tool round is a request that
   * has to finish before its result can go back. When the layer is on
   * the caller says so, and the reply arrives whole.
   */
  if (io.tools?.enabled && plan.kind === "model") {
    const tools = await buildPersonaTools({
      persona: input.persona,
      userId: input.userId,
      now: input.now,
      onPhoto: io.tools.onPhoto,
    });
    if (tools.defs.length > 0) {
      const usage = { userId: input.userId, personaId: input.persona.id };
      const voiceProvider = io.voiceProvider ?? io.provider;
      const result = await invokeWithTools(voiceProvider, {
        messages: plan.messages,
        options: {
          provider: io.options.provider,
          temperature: io.options.temperature,
          maxTokens: tighterTokenBudget(plan.maxTokens, io.options.maxTokens),
          topP: io.options.topP,
          presencePenalty: io.options.presencePenalty,
          frequencyPenalty: io.options.frequencyPenalty,
          extraBody: io.options.extraBody,
          ...(logitBias ? { logitBias } : {}),
          signal: io.signal,
          purpose: "reply",
        },
        usage,
        tools: tools.defs,
        handlers: tools.handlers,
        locale: input.locale,
        userId: input.userId,
      });
      const text = result.text?.trim() || copy(input.locale, "prompt.silence");
      const capped = finalizeGenerated(text, plan, input);
      if (io.emitDeltas) yield { type: "delta", text: capped.text };
      yield {
        type: "final",
        text: capped.text,
        projection: capped.projection,
        projectionDiff: capped.projectionDiff,
      };
      return;
    }
  }

  /**
   * Who every call in this turn is for (C8.9).
   *
   * The provider is chosen by the caller, so the service does not know
   * the user; it has to be told, or the usage has nobody to belong to.
   */
  const usage = { userId: input.userId, personaId: input.persona.id };

  const invokeOptions = {
    provider: io.options.provider,
    temperature: io.options.temperature,
    maxTokens: tighterTokenBudget(plan.maxTokens, io.options.maxTokens),
    topP: io.options.topP,
    presencePenalty: io.options.presencePenalty,
    frequencyPenalty: io.options.frequencyPenalty,
    extraBody: replyExtraBody,
    ...(logitBias ? { logitBias } : {}),
    stop: plan.stop,
    signal: io.signal,
  };
  const sampling = normalizePersonaSettings(input.persona.settings).sampling;
  const replyOptions = {
    ...invokeOptions,
    purpose: "reply" as const,
    ...(sampling?.temperature != null ? { temperature: sampling.temperature } : {}),
    ...(sampling?.topP != null ? { topP: sampling.topP } : {}),
    ...(sampling?.presencePenalty != null ? { presencePenalty: sampling.presencePenalty } : {}),
    ...(sampling?.frequencyPenalty != null ? { frequencyPenalty: sampling.frequencyPenalty } : {}),
  };
  const locale = input.locale;
  const plannerProvider = io.plannerProvider ?? io.provider;
  const voiceProvider = io.voiceProvider ?? io.provider;
  const replyMessages = plan.messages;
  const twoStageOn = plan.layersUsed.includes("twoStage") && plan.kind === "model";
  let twoStage: "ok" | "fallback" | undefined;
  /**
   * The second pass: a punctuation/particle edit of the first pass's
   * reply, guarded by `styleOnlyEdit`.
   *
   * A missing or rejected edit keeps the draft and records
   * `twoStage: "fallback"` — the user gets the first-pass reply, never a
   * re-written one that lost its content.
   */
  const runStyleEdit = async (
    draft: string,
  ): Promise<{ text: string; status: "ok" | "fallback" }> => {
    const trimmed = String(draft ?? "").trim();
    if (!twoStageOn || !trimmed) return { text: draft, status: "fallback" };
    try {
      const raw = await llmService.invokeWithProvider(voiceProvider, {
        messages: constrainedEditMessages(plan.messages, trimmed, locale),
        options: { ...replyOptions, purpose: "reply" },
        usage,
      });
      const edited = typeof raw === "string" ? raw.trim() : "";
      const guard = styleOnlyEdit(trimmed, edited);
      if (!guard.ok) return { text: draft, status: "fallback" };
      return { text: edited, status: "ok" };
    } catch {
      return { text: draft, status: "fallback" };
    }
  };
  const useRerank = io.rerank && plan.layersUsed.includes("rerank");
  const rerankModel = useRerank
    ? io.trainingTexts
      ? buildRerankModel(
          input.exclude?.texts
            ? io.trainingTexts.filter((text) => !input.exclude?.texts?.includes(text))
            : io.trainingTexts,
        )
      : await getRerankModel(
          resolveRecordScope(input.persona).personaId,
          resolveRecordScope(input.persona).userId,
        )
    : null;

  if (useRerank && rerankModel) {
    yield { type: "thinking" };
    let texts = await Promise.all(
      Array.from({ length: RERANK_CANDIDATE_COUNT }, async () => {
        try {
          /**
           * The candidates are the "rerank" spend (C8.9).
           *
           * They used to be labelled `reply` like the final answer, so
           * the panel's "how much more did four-way reranking cost"
           * row could never be anything but zero.
           */
          const answer = await llmService.invokeWithProvider(voiceProvider, {
            messages: replyMessages,
            options: { ...replyOptions, purpose: "rerank" },
            usage,
          });
          return typeof answer === "string" ? answer : "";
        } catch {
          return "";
        }
      }),
    );
    const rewriteOn = plan.layersUsed.includes("factRewrite");
    if (rewriteOn) {
      const ctx = claimsContextFor(plan, input);
      const judged = await Promise.all(
        texts.map(async (text) => ({
          text,
          unsupported: text ? await hasUnsupportedClaim(text, ctx, locale) : true,
        })),
      );
      const kept = judged.filter((row) => row.text && !row.unsupported).map((row) => row.text);
      if (kept.length > 0) {
        texts = kept;
      } else {
        try {
          const rewritten = await llmService.invokeWithProvider(voiceProvider, {
            messages: withFactRewriteInstruction(replyMessages, locale),
            options: { ...replyOptions, purpose: "reply" },
            usage,
          });
          texts = [typeof rewritten === "string" ? rewritten : ""];
        } catch {
          texts = judged.map((row) => row.text).filter(Boolean);
        }
      }
    }
    /**
     * The exemplars the prompt already used (C8.7).
     *
     * Reading the whole history again just to score the four rerank
     * candidates was the second full read of a single turn.
     */
    const exemplars = plan.exemplars ?? [];
    const profile = effectiveStyleProfile(input.persona);
    const picked = await pickRerankWinnerWithContent({
      candidates: texts.map((text) => ({ text })),
      model: rerankModel,
      exemplars: exemplars.map((item) => item.content),
      fingerprint: fingerprintCoreForTurn(input),
      fingerprintRerank: plan.layersUsed.includes("fingerprintRerank"),
      sampledAct: plan.sampledAct,
      discriminator: sparseModelFromUnknown(profile.discriminator),
      weights: profile.rerankWeights as Record<string, number> | undefined,
      /**
       * The content half. Embeddings come from the user's own local
       * bge-m3 through Ollama — the same model exemplar retrieval already
       * uses — so the rerank adds no chat-model call. A missing daemon or
       * model falls back to the numeric ranking inside the picker.
       */
      content: {
        userMessage: input.userMessage,
        exemplars: exemplars.map((item) => item.content),
        embed: embedTexts,
      },
    });
    const surviving = texts.filter(Boolean);
    if (!picked && !surviving.length) {
      throw new Error("rerank produced no candidates");
    }
    let replyText = picked?.text || surviving[0] || copy(locale, "prompt.silence");
    if (twoStageOn) {
      const edited = await runStyleEdit(replyText);
      twoStage = edited.status;
      replyText = edited.text;
    }
    console.info(
      "[Rerank]",
      JSON.stringify({
        sampledAct: plan.sampledAct,
        exemplarIds: exemplars.map((item) => item.id),
        scores: picked?.scores ?? [],
        picked: picked?.index ?? null,
      }),
    );
    const capped = finalizeGenerated(replyText, plan, input);
    if (io.emitDeltas) yield { type: "delta", text: capped.text };
    yield {
      type: "final",
      text: capped.text,
      projection: capped.projection,
      projectionDiff: capped.projectionDiff,
      rerank: picked ?? undefined,
      ...(twoStage ? { twoStage } : {}),
    };
    return;
  }

  // Two-stage plus a fact rewrite has to see the whole reply before it
  // goes out. The web route always streams; that path still rewrites.
  const rewriteTwoStage = plan.layersUsed.includes("factRewrite")
    && plan.layersUsed.includes("twoStage");
  if (
    io.mode === "stream"
    && voiceProvider.stream
    && voiceProvider.capabilities.streaming
    && !rewriteTwoStage
    && !twoStageOn
  ) {
    let replyText = "";
    const stream = llmService.streamWithProvider(voiceProvider, {
      messages: replyMessages,
      options: { ...replyOptions, purpose: "reply" },
      usage,
    });
    const aborted = io.signal
      ? new Promise<never>((_, reject) => {
          const fail = () => {
            const error = new Error("aborted");
            error.name = "AbortError";
            reject(error);
          };
          if (io.signal?.aborted) fail();
          else io.signal?.addEventListener("abort", fail, { once: true });
        })
      : null;
    const iterator = stream[Symbol.asyncIterator]();
    for (;;) {
      const next = aborted
        ? await Promise.race([iterator.next(), aborted])
        : await iterator.next();
      if (next.done) break;
      const chunk = next.value;
      replyText += chunk.text;
      // Always yield the chunk so a mid-stream failure still leaves the
      // half-answer in the caller's buffer. The caller decides whether
      // the user sees it live.
      yield { type: "delta", text: chunk.text };
    }
    const streamed = finalizeGenerated(replyText, plan, input);
    yield {
      type: "final",
      text: streamed.text,
      projection: streamed.projection,
      projectionDiff: streamed.projectionDiff,
      ...(twoStage ? { twoStage } : {}),
    };
    return;
  }

  let replyText = await invokeAbortable(
    twoStageOn ? plannerProvider : voiceProvider,
    twoStageOn
      ? {
          messages: replyMessages,
          options: {
            ...replyOptions,
            purpose: "plan" as const,
            maxTokens: tighterTokenBudget(plan.maxTokens, io.options.maxTokens),
          },
          usage,
        }
      : {
          messages: replyMessages,
          options: { ...replyOptions, purpose: "reply" },
          usage,
        },
    io.signal,
  );
  if (io.emptyAsSilence === false) {
    replyText = typeof replyText === "string" ? replyText : "";
  } else {
    replyText = replyText || copy(locale, "prompt.silence");
  }
  if (twoStageOn && replyText) {
    const edited = await runStyleEdit(replyText);
    twoStage = edited.status;
    replyText = edited.text;
  }
  if (plan.layersUsed.includes("factRewrite") && typeof replyText === "string" && replyText) {
    try {
      if (await hasUnsupportedClaim(replyText, claimsContextFor(plan, input), locale)) {
        const rewritten = await llmService.invokeWithProvider(voiceProvider, {
          messages: withFactRewriteInstruction(replyMessages, locale),
          options: { ...replyOptions, purpose: "reply" },
          usage,
        });
        if (typeof rewritten === "string" && rewritten) replyText = rewritten;
      }
    } catch {
      // The first reply still goes out.
    }
  }
  const once = finalizeGenerated(replyText, plan, input);
  if (io.emitDeltas) yield { type: "delta", text: once.text };
  yield {
    type: "final",
    text: once.text,
    projection: once.projection,
    projectionDiff: once.projectionDiff,
    ...(twoStage ? { twoStage } : {}),
  };
}
