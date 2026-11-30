/**
 * The prompt a persona is given.
 *
 * There has to be exactly one way to build it. The conversation builds
 * it in one place and the "what does the system think" query built it
 * in another — so the prompt a user inspected was not the prompt the
 * model was working from.
 */
import type { Persona } from "../../drizzle/schema";
import * as db from "../db";
import { buildSystemPromptParts } from "../_core/persona-utils";
import { retrieveMemories, formatMemoriesForPrompt, formatAnchorsForPrompt, splitMemorySections } from "./retrieval";
import { buildUserContextBlock, buildRelationshipSection, resolveRelationshipPhase, isUserMood } from "@shared/user-side";
import { copy } from "@shared/copy";
import { normalizePersonaSettings } from "@shared/persona-settings";
import { resolveRecordScope } from "@shared/persona-sharing";
import type { MicroRule } from "@shared/micro-rules";
import type { ImperfectionEntry } from "@shared/imperfection";
import type { Suppression } from "@shared/suppressions";
import type { LexiconEntry } from "@shared/lexicon";
import { mentionedPeople, normalizePeople, renderPeopleSection } from "@shared/people";
import { mentionedStances, normalizeStances, renderStancesSection } from "@shared/stances";
import {
  eventKnownBy,
  memoryKnownBy,
  personaAsOfPeriod,
  periodToInstant,
} from "@shared/period-boundary";
import type { SpeechAct } from "@shared/speech-acts";
import { renderExemplars } from "./exemplars";
import { retrieveExemplarsWithEmbed } from "./embeddings";
import { retrieveExemplarsFromTable } from "./exemplar-query";
import { MIN_CONTRAST_PAIRS } from "./contrast-pairs";
import type { ReanchorIssue } from "@shared/style-reminder";
import { preferredClockZone, zonedDateKey } from "@shared/timezone";
import { meetCountdown } from "@shared/persona-state";
import type { Locale } from "@shared/copy";

/**
 * The user's own time zone, for the parts of the prompt that are about
 * the user's days.
 *
 * It is the *user's* zone, and only the user's.
 *
 * It used to prefer the persona's — and the persona's zone is "where
 * this persona lives", which is a different thing entirely. So the
 * prompt said "they are in the Asia/Shanghai time zone" and filled it
 * with the persona's zone; and the relative dates, and the rule that a
 * trigger stops being a trigger after three days, were measured on the
 * *persona's* calendar whenever the persona had a zone.
 *
 * A failure to read it is not worth failing a whole prompt over — the
 * dates fall back to the server's own clock, which is what they did
 * before.
 */
/**
 * A database read that must not take the prompt down with it.
 *
 * Tests mock a slice of `../db`. A missing export is not a missing
 * person — the prompt still has to be built.
 */
async function optionalCall<T>(load: () => Promise<T>, fallback: T): Promise<T> {
  try {
    return await load();
  } catch {
    return fallback;
  }
}

async function recordTimesFor(
  memories: Array<{ recordId?: number | null }>,
  userId: number,
): Promise<Map<number, Date>> {
  const ids = [...new Set(
    memories
      .map((row) => row.recordId)
      .filter((id): id is number => typeof id === "number" && id > 0),
  )];
  if (!ids.length) return new Map();
  const rows = await optionalCall(
    () => db.getRecordsByIds(ids, userId),
    [] as Array<{ id: number; timestamp?: Date | string | null }>,
  );
  const out = new Map<number, Date>();
  for (const row of rows) {
    const at = row.timestamp instanceof Date
      ? row.timestamp
      : row.timestamp
        ? new Date(row.timestamp)
        : null;
    if (at && !Number.isNaN(at.getTime())) out.set(row.id, at);
  }
  return out;
}

export async function userTimeZone(_persona: unknown, userId: number): Promise<string | null> {
  try {
    return (await db.getUserTimezone(userId)) ?? null;
  } catch {
    return null;
  }
}

export interface PromptContext {
  persona: Persona;
  userId: number;
  userMessage?: string;
  locale?: Locale;
  now?: Date;
  /** The scene overlay, when a scene is active. */
  sceneOverlay?: string | null;
  /**
   * One call's own appended instruction, outside every fence (C3.2).
   *
   * The rehearsal room's retry says, in the app's own words, not to
   * promise anything on the real person's behalf. It is application
   * copy, not record material, so it belongs with the hard rules.
   */
  guardInstruction?: string | null;
  /** The group-chat instruction, when this turn is inside a group (C9.8). */
  groupOverlay?: string | null;
  /**
   * The lines the scene's stretch of the record carries (C8.13).
   *
   * Already rendered, one line per record; the prompt fences the whole
   * block under its heading.
   */
  sceneRangeSection?: string | null;
  /** The instruction that says how far the scene's knowledge goes. */
  sceneRangeBoundary?: string | null;
  /**
   * The end of the stretch a record-range scene covers.
   *
   * It is a knowledge boundary in the same way the selected period and
   * the deathday are: a memory or an event dated after it is not
   * injected.
   */
  recordRangeEnd?: Date | null;
  /**
   * The state the prompt is describing.
   *
   * It is not always the persona's stored state: a scene can set the
   * mood the persona speaks in. The imperfection follows whatever mood
   * the prompt *states* — a prompt that says "you are distant" and then
   * applies the deviations of "happy" is telling the model two different
   * things at once.
   */
  emotionalState?: string | null;
  emotionalDesc?: string;
  /** A summary the caller already computed. */
  summarySection?: string;
  /** Memories the caller already retrieved. */
  memories?: Parameters<typeof formatAnchorsForPrompt>[0];
  /**
   * Whether the retrieved memories are marked as recalled.
   *
   * A read — looking at the prompt — is not a conversation. Marking the
   * memories as recalled halves their weight for a day, so a preview
   * used to take the user's own pinned memories and anchors down to
   * half their weight every time they opened it.
   */
  markRecalled?: boolean;
  /** The message the user is replying to. */
  quotedSection?: string | null;
  /**
   * The rules the persona discriminates by.
   *
   * `null` turns them off for this prompt without touching the persona.
   * The evaluation harness needs that: the same persona, measured with
   * and without its rules, against the same held-out lines.
   */
  microRules?: MicroRule[] | null;
  /**
   * The per-state imperfection.
   *
   * `null` turns it off, the same way the rules do.
   */
  imperfectionProfile?: ImperfectionEntry[] | null;
  suppressions?: Suppression[] | null;
  lexicon?: LexiconEntry[] | null;
  /**
   * People mentioned this turn.
   *
   * `null` turns the layer off. Omit to compute from the persona
   * and the current words.
   */
  peopleSection?: string | null;
  /**
   * Stances mentioned this turn.
   *
   * `null` turns the layer off. Omit to compute from the persona
   * and the current words.
   */
  stancesSection?: string | null;
  sampledAct?: SpeechAct | null;
  actClusterLines?: string[] | null;
  coldLines?: string[] | null;
  /**
   * How long the current negative mood has lasted (B4.3). Material:
   * fenced by the prompt builder; omitted in planner mode like the other
   * measured material.
   */
  inertiaLine?: string | null;
  repairLines?: string[] | null;
  triggerLines?: string[] | null;
  closing?: boolean;
  closerLines?: string[] | null;
  inSessionShare?: string | null;
  /** When the act-cluster layer is on, keep only matching-act exemplars. */
  restrictExemplarsToAct?: boolean;
  /**
   * Held-out reply ids/texts that must not appear as exemplars.
   */
  excludeExemplarIds?: number[];
  excludeExemplarTexts?: string[];
  periodId?: string | null;
  skipExemplars?: boolean;
  /** Recent in-app turns, used to score the second exemplar term. */
  history?: Array<{ role: "user" | "assistant"; content: string }>;
  /** Instruction that the opening exchanges are old record lines. */
  seedTurnsNote?: string | null;
  /**
   * A fenced sample the local adapter wrote for this turn (B9.1).
   *
   * It is a reference for tone only; the configured model still writes the
   * whole reply.
   */
  adapterVoiceSection?: string | null;
  /** The fenced summary of how they talk, generated from their records. */
  adapterVoiceProfileSection?: string | null;
  styleReminderLines?: string[] | null;
  reanchorIssues?: ReanchorIssue[] | null;
  /**
   * A section the caller already built.
   *
   * C8.7 computes the exemplars once per turn and gives the same ones
   * to the seed turns and to the prompt; without the override the
   * prompt would read them a second time.
   */
  exemplarSection?: string | null;
  /** Unlike/like pairs. Empty when the exemplars layer is off. */
  contrastSection?: string | null;
  /** Planner-only subset: no speaking style, exemplars, seeds, or samples. */
  promptMode?: "planner";
}

/**
 * Assembles the full system prompt.
 */
export async function buildPromptBundleForPersona(
  context: PromptContext,
): Promise<{
  prompt: string;
  cacheBreak?: number;
  /**
   * The memories the boundary filter kept, i.e. the ones the prompt
   * actually shows. Callers that report a recalled set read this.
   */
  knownMemories: NonNullable<PromptContext["memories"]>;
}> {
  const locale = context.locale ?? "zh";
  const now = context.now ?? new Date();
  /**
   * The meeting countdown (C5.1).
   *
   * The date is on the user's calendar, so the line is worked out in
   * their zone. A meeting that has passed, or no date at all, adds
   * nothing — the golden prompt for a persona with no sixth-stage data
   * stays byte for byte the same.
   */
  const meetZone = await userTimeZone(context.persona, context.userId);
  const meet = meetCountdown(context.persona, now, meetZone);
  const nextMeetLine =
    meet.state === "upcoming"
      ? copy(locale, "prompt.nextMeet", { date: meet.date, days: meet.days })
      : meet.state === "today"
        ? copy(locale, "prompt.nextMeetToday")
        : "";
  const period = periodOf(context.persona, context.periodId);
  const { userId } = context;
  const theirZone = (context.persona as { timezone?: string | null }).timezone ?? null;
  const userZone = typeof theirZone === "string" && theirZone.trim()
    ? null
    : await userTimeZone(context.persona, userId);
  const clockZone = preferredClockZone(theirZone, userZone);
  const periodEnd = periodToInstant(period?.to, clockZone);
  const persona = personaAsOfPeriod(context.persona, period, clockZone);
  /**
   * A deathday is a knowledge boundary (C7.1).
   *
   * The persona knows what the record holds up to the day they died.
   * Memories and events after it are not injected — the same rule the
   * period boundary uses, so a memorial persona does not suddenly know
   * about a birthday that came after.
   */
  const personaSettings = normalizePersonaSettings(context.persona.settings);
  const deathdayEnd =
    personaSettings.mode === "memorial" && personaSettings.memorial?.deathday
      ? periodToInstant(personaSettings.memorial.deathday, clockZone)
      : null;
  /**
   * The earliest of the boundaries: the selected period (B6.5), the
   * deathday (C7.1), and the end of a stretch a scene was drawn from
   * (C8.13). What is known cannot reach past any of them.
   */
  const knowledgeEnd =
    [periodEnd, deathdayEnd, context.recordRangeEnd ?? null]
      .filter((value): value is Date => Boolean(value))
      .sort((a, b) => a.getTime() - b.getTime())[0] ?? null;
  /**
   * The same boundary as the persona's local calendar day.
   *
   * A `YYYY-MM-DD` memory date has no zone; comparing it to the instant
   * makes it UTC midnight, which is the next local day for a persona
   * behind UTC. The day form is what "after this stretch" means.
   */
  /**
   * The same fallback as `periodToInstant` when no zone is known.
   *
   * `periodToInstant` reads a date-only boundary as UTC when the clock
   * zone is unknown; `zonedDateKey` without a zone reads the server's
   * own day. On a server east of UTC the two are different days, and a
   * memory dated the day after the stretch slipped in. Use UTC here so
   * the instant and the day key come from the same clock.
   */
  const knowledgeDateKey = knowledgeEnd
    ? zonedDateKey(knowledgeEnd, clockZone ?? "UTC")
    : null;

  const memories = context.memories ?? await retrieveMemories({
    personaId: persona.id,
    userId,
    userMessage: context.userMessage ?? "",
    /**
     * Whether the memories are marked as recalled.
     *
     * Looking at the prompt is a read, not a conversation. It used to
     * mark the memories as recalled — and a memory that has just been
     * recalled has its weight halved for a day — so the user's own
     * pinned memories and anchors lost half their weight every time
     * they opened the prompt.
     */
    markRecalled: context.markRecalled,
  }).catch(() => []);
  const recordTimes = await recordTimesFor(memories, userId);
  const knownMemories = memories.filter((row) => memoryKnownBy(row, knowledgeEnd, recordTimes, knowledgeDateKey));
  const { anchors, ordinary } = splitMemorySections(knownMemories);

  const summary = knowledgeEnd
    ? null
    : context.summarySection !== undefined
    ? null
    : await db.getLatestChatSummary(persona.id, userId).catch(() => null);
  const user = await db.getUserById(userId).catch(() => null);
  const recentMood = await db.getRecentUserMood(userId).catch(() => null);
  const events = ((await db.getRelationshipEvents(persona.id, userId, 20).catch(() => [])) as Array<{
    kind: string;
    title: string;
    detail?: string | null;
    happenedAt?: Date | string | null;
  }>).filter((event) => eventKnownBy(event.happenedAt, knowledgeEnd));
  const phase = resolveRelationshipPhase(events as any);

  const userContext = buildUserContextBlock(
    {
      name: user?.name,
      addressStyle: user?.addressStyle,
      boundaries: user?.boundaries,
      timezone: user?.timezone,
    },
    {
      locale,
      mood: isUserMood(recentMood?.mood) ? recentMood.mood : null,
    },
  );

  const parts = buildSystemPromptParts(persona, {
    sceneOverlay: context.sceneOverlay ?? null,
    guardInstruction: context.guardInstruction ?? null,
    groupOverlay: context.groupOverlay ?? null,
    emotionalDesc: context.emotionalDesc,
    emotionalState: context.emotionalState ?? null,
    anchorSection: formatAnchorsForPrompt(anchors, locale),
    memorySection: formatMemoriesForPrompt(ordinary, locale),
    peopleSection: peopleSectionFor({ ...context, persona }, locale),
    stancesSection: stancesSectionFor({ ...context, persona }, locale),
    summarySection: periodEnd
      ? ""
      : context.summarySection ??
        (summary?.summary ? `${copy(locale, "prompt.summarySectionHeading")}\n${summary.summary}` : ""),
    realismLevel: (persona.personaData as any)?.realismLevel,
    timeZone: clockZone,
    userContext,
    quotedSection: context.quotedSection ?? null,
    /**
     * The turn's own time.
     *
     * The section is given the time the turn happened at — so the
     * relative dates it writes ("three days ago") and the rule that a
     * trigger stops being a trigger after three days are measured
     * against the same clock as everything else in the prompt.
     *
     * It was given the wall clock instead, so the two could disagree:
     * a prompt built for a turn that happened at 23:59 said a trigger
     * from four days ago was two days old.
     */
    relationshipEvents: buildRelationshipSection(
      events as any,
      phase,
      locale,
      now,
      // The user's own clock — so "today" is the user's today.
      await userTimeZone(persona, userId),
    ),
    relationshipPhase: phase,
    reachability: (persona as any).reachability ?? "reachable",
    microRules: applyPeriod(persona, context.periodId, "microRules", context.microRules),
    imperfectionProfile: context.imperfectionProfile,
    suppressions: applyPeriod(
      persona,
      context.periodId,
      "suppressions",
      context.suppressions,
    ),
    lexicon: context.lexicon,
    sampledAct: context.sampledAct ?? null,
    actClusterLines: context.promptMode === "planner" ? null : context.actClusterLines ?? null,
    coldLines: context.promptMode === "planner" ? null : context.coldLines ?? null,
    inertiaLine: context.promptMode === "planner" ? null : context.inertiaLine ?? null,
    repairLines: context.promptMode === "planner" ? null : context.repairLines ?? null,
    triggerLines: context.promptMode === "planner" ? null : context.triggerLines ?? null,
    closing: Boolean(context.closing),
    closerLines: context.promptMode === "planner" ? null : context.closerLines ?? null,
    inSessionShare: context.inSessionShare ?? null,
    periodBoundary:
      period?.from && period?.to
        ? copy(locale, "prompt.periodBoundary", { from: period.from, to: period.to })
        : "",
    sceneRangeBoundary: context.sceneRangeBoundary ?? null,
    sceneRangeSection: context.sceneRangeSection ?? null,
    promptMode: context.promptMode,
    exemplarSection:
      context.promptMode === "planner" || context.skipExemplars
        ? ""
        : context.exemplarSection !== undefined
          ? context.exemplarSection
          : await exemplarSectionFor(context, locale),
    contrastSection:
      context.promptMode === "planner" || context.skipExemplars
        ? ""
        : context.contrastSection !== undefined
          ? context.contrastSection
          : await contrastSectionFor(context, locale),
    memoryConflictSection: memoryConflictSectionFor(
      (await optionalCall(() => db.getMemoriesByPersonaId(persona.id, userId), [])).filter((row) =>
        memoryKnownBy(row, knowledgeEnd, recordTimes, knowledgeDateKey),
      ),
      locale,
    ),
    locale,
    now,
    nextMeetLine,
    periodId: context.periodId ?? null,
    seedTurnsNote: context.promptMode === "planner" ? null : context.seedTurnsNote ?? null,
    adapterVoiceSection: context.promptMode === "planner" ? null : context.adapterVoiceSection ?? null,
    adapterVoiceProfileSection:
      context.promptMode === "planner" ? null : context.adapterVoiceProfileSection ?? null,
    styleReminderLines: context.promptMode === "planner" ? null : context.styleReminderLines ?? null,
    reanchorIssues: context.promptMode === "planner" ? null : context.reanchorIssues ?? null,
  });
  /**
   * The memories that actually went into the prompt.
   *
   * The boundary filter above is the single place a memory is judged
   * against a selected stretch, a deathday, or a scene's range. A
   * caller that reports the recalled set must read this list rather
   * than its own retrieval — otherwise the metadata can name a memory
   * the prompt never showed, from after the cut (D6).
   */
  return { prompt: parts.prompt, cacheBreak: parts.cacheBreak, knownMemories };
}

export async function buildPromptForPersona(
  context: PromptContext,
): Promise<string> {
  return (await buildPromptBundleForPersona(context)).prompt;
}

function mentionTexts(context: PromptContext): string[] {
  return [
    context.userMessage ?? "",
    ...(context.history ?? []).slice(-6).map((row) => row.content),
  ];
}

function peopleSectionFor(context: PromptContext, locale: Locale): string {
  if (context.peopleSection === null) return "";
  if (typeof context.peopleSection === "string") return context.peopleSection;
  const people = normalizePeople(
    (context.persona.personaData as { people?: unknown } | null)?.people,
  );
  return renderPeopleSection(mentionedPeople(people, mentionTexts(context)), locale);
}

function stancesSectionFor(context: PromptContext, locale: Locale): string {
  if (context.stancesSection === null) return "";
  if (typeof context.stancesSection === "string") return context.stancesSection;
  const stances = normalizeStances(
    (context.persona.personaData as { stances?: unknown } | null)?.stances,
  );
  return renderStancesSection(mentionedStances(stances, mentionTexts(context)), locale);
}

function applyPeriod<T>(
  persona: Persona,
  periodId: string | null | undefined,
  field: "microRules" | "suppressions",
  override: T | null | undefined,
): T | null | undefined {
  if (override === null) return null;
  if (override !== undefined) return override;
  if (!periodId) return undefined;
  const period = periodOf(persona, periodId);
  if (field === "suppressions" && period?.suppressionsDelta) {
    return period.suppressionsDelta as T;
  }
  return undefined;
}

export function periodOf(
  persona: Persona,
  periodId: string | null | undefined,
): { id?: string; from?: string; to?: string; suppressionsDelta?: unknown; actProfileDelta?: unknown } | undefined {
  if (!periodId) return undefined;
  const periods = ((persona.personaData as any)?.periods ?? []) as Array<{
    id?: string;
    from?: string;
    to?: string;
    suppressionsDelta?: unknown;
    actProfileDelta?: unknown;
  }>;
  return periods.find((item) => item.id === periodId);
}

export function actProfileForTurn(
  persona: Persona,
  periodId: string | null | undefined,
) {
  const period = periodOf(persona, periodId);
  if (period?.actProfileDelta) return period.actProfileDelta;
  return (persona.personaData as any)?.actProfile ?? null;
}

/**
 * Unlike marks that already have a rewrite, as a fenced block.
 *
 * Belongs with the exemplars: the same switch turns both off.
 */
export function renderContrastPairs(
  pairs: Array<{ unlike: string; rewrite: string }>,
  locale: Locale,
): string {
  const lines: string[] = [];
  for (const pair of pairs) {
    const unlike = pair.unlike.replace(/\s+/g, " ").trim().slice(0, 80);
    const rewrite = pair.rewrite.replace(/\s+/g, " ").trim().slice(0, 80);
    if (!unlike || !rewrite) continue;
    lines.push(copy(locale, "prompt.contrastLine", { unlike, rewrite }));
  }
  if (!lines.length) return "";
  return [copy(locale, "prompt.contrastHeading"), ...lines].join("\n");
}

async function contrastSectionFor(
  context: PromptContext,
  locale: Locale,
): Promise<string> {
  /**
   * The corpus gate applies to every caller (B2.5).
   *
   * The main generation path ranks its rows itself and passes the
   * section in; this fallback stays for the preview and debug callers,
   * and it must not show a block from one or two marks either.
   */
  const pairs = await optionalCall(
    () => db.listFidelityRewritePairs(context.persona.id, context.userId, MIN_CONTRAST_PAIRS),
    [],
  );
  if (pairs.length < MIN_CONTRAST_PAIRS) return "";
  return renderContrastPairs(pairs, locale);
}

async function exemplarSectionFor(
  context: PromptContext,
  locale: Locale,
): Promise<string> {
  if (!context.userMessage) return "";
  const period = periodOf(context.persona, context.periodId);
  /**
   * The exemplars are records, so a shared persona reads the owner's
   * (C7.2). This fallback runs when no caller passed a precomputed
   * section; the preview route is one such caller.
   */
  const scope = resolveRecordScope(context.persona);
  const common = {
    personaId: scope.personaId,
    userId: scope.userId,
    userMessage: context.userMessage,
    excludeIds: context.excludeExemplarIds,
    excludeTexts: context.excludeExemplarTexts,
    personaData: context.persona.personaData as never,
    sampledAct: context.sampledAct ?? null,
    restrictToSampledAct: Boolean(context.restrictExemplarsToAct && context.sampledAct),
    emotion: context.emotionalState ?? context.persona.emotionalState ?? null,
    now: context.now ?? null,
    timeZone: (context.persona as { timezone?: string | null }).timezone ?? null,
    period: period?.from && period?.to ? { from: period.from, to: period.to } : null,
    history: context.history,
  };
  /**
   * C8.7: the candidates come from the index. The old full read is
   * only for a persona whose rows have not been indexed yet — or for a
   * caller whose database layer is a test double.
   */
  const fromTable = await optionalCall(
    () => retrieveExemplarsFromTable(common),
    null as Awaited<ReturnType<typeof retrieveExemplarsFromTable>>,
  );
  if (fromTable !== null) return renderExemplars(fromTable, locale);
  const records = await optionalCall(
    () => {
      const scope = resolveRecordScope(context.persona);
      return db.getCollectedMessagesForPersona(scope.personaId, scope.userId, { newest: true });
    },
    [],
  );
  const found = await retrieveExemplarsWithEmbed({
    ...common,
    records: records as never,
  });
  return renderExemplars(found, locale);
}

function memoryConflictSectionFor(
  memories: Array<{ factKey?: string | null; status?: string | null; title: string; description?: string | null }>,
  locale: Locale,
): string {
  const groups = new Map<string, typeof memories>();
  for (const memory of memories) {
    if (!memory.factKey || memory.status === "superseded") continue;
    const list = groups.get(memory.factKey) ?? [];
    list.push(memory);
    groups.set(memory.factKey, list);
  }
  const conflicts = [...groups.values()].filter((list) => list.length > 1);
  if (!conflicts.length) return "";
  const lines = conflicts.flatMap((list) =>
    list.map((memory) => `- ${memory.title}${memory.description ? `：${memory.description}` : ""}`),
  );
  return [copy(locale, "prompt.memoryConflict"), ...lines].join("\n");
}
