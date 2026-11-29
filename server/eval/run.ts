/**
 * Running the ruler.
 *
 * This is the loop that makes "does it still sound like them" a question
 * with an answer: hold out a line the person actually said, ask the
 * rebuilt persona to say it again, and score the two against each other.
 *
 * The persona is prompted through exactly the same path the chat uses —
 * `planTurn` and `executePlan` — because a measurement taken against a
 * different prompt would be measuring a different product.
 */
import type { Persona } from "../../drizzle/schema";
import type { LLMProvider } from "../llm/types";
import { resolveProviderForUser } from "../llm/user-provider";
import { resolveStageProviders } from "../llm/stage-providers";
import { executePlan, planTurn } from "../chat/generate";
import * as db from "../db";
import { normalizePersonaSettings } from "@shared/persona-settings";
import {
  aggregateScores,
  buildCharNgramModel,
  scoreCase,
  type EvalCaseScore,
  type EvalMetrics,
} from "./metrics";
import type { EvalCaseData } from "./dataset";
import { isLayerId, LAYERS, type LayerId } from "@shared/layers";
import type { SpeechAct } from "@shared/speech-acts";
import { normalizeStyleProfile } from "@shared/style-profile";
import { dayPartFromHour, type ActDayPart } from "@shared/act-profile";
import { zonedHour } from "@shared/timezone";
import type { Locale } from "@shared/copy";

/**
 * Which version of the persona to measure.
 *
 * The A/B exists because a change can make the numbers better and the
 * persona worse. "withoutRules" turns the discriminative rules and the
 * per-state imperfection off, so the same persona can be measured both
 * ways — and if the rules do not move the numbers, they do not belong
 * in the prompt.
 */
export type EvalVariant =
  | "default"
  | "withoutRules"
  | "withRulesOnly"
  | "withoutAct"
  | "withoutRerank";

/**
 * What each variant turns on and off.
 *
 * "withRulesOnly" used to mean exactly the same thing as "default" —
 * the rules stayed on *and* the per-state imperfection stayed on — so
 * an arm called "rules only" measured a persona that still had the
 * imperfection. The day someone used it for the rules-on/rules-off
 * comparison, it would have measured nothing and looked like a result.
 */
function variantSwitches(variant: EvalVariant): {
  rules: "on" | "off";
  imperfection: "on" | "off";
  act: "on" | "off";
  rerank: "on" | "off";
} {
  if (variant === "withoutRules") {
    return { rules: "off", imperfection: "off", act: "off", rerank: "off" };
  }
  if (variant === "withRulesOnly") {
    return { rules: "on", imperfection: "off", act: "on", rerank: "on" };
  }
  if (variant === "withoutAct") {
    return { rules: "on", imperfection: "on", act: "off", rerank: "on" };
  }
  if (variant === "withoutRerank") {
    return { rules: "on", imperfection: "on", act: "on", rerank: "off" };
  }
  return { rules: "on", imperfection: "on", act: "on", rerank: "on" };
}

/** `--variant` aliases, plus `--without a,b`. */
export function layerOverridesForEval(options: {
  variant?: EvalVariant;
  without?: string[];
  sampleAct?: boolean;
}): Partial<Record<LayerId, boolean>> {
  const switches = variantSwitches(options.variant ?? "default");
  const overrides: Partial<Record<LayerId, boolean>> = {
    rules: switches.rules === "on",
    imperfection: switches.imperfection === "on",
    act: options.sampleAct ?? switches.act === "on",
    rerank: switches.rerank === "on",
  };
  for (const name of options.without ?? []) {
    if (isLayerId(name)) overrides[name] = false;
  }
  return overrides;
}

function averageSampleScores(samples: EvalCaseScore[]): EvalCaseScore {
  const n = samples.length;
  const first = samples[0]!;
  if (n === 1) return { ...first };
  const mean = (pick: (score: EvalCaseScore) => number) =>
    samples.reduce((sum, score) => sum + pick(score), 0) / n;
  return {
    ...first,
    overlap: mean((score) => score.overlap),
    likelihoodGap: mean((score) => score.likelihoodGap),
    lengthDelta: mean((score) => score.lengthDelta),
    generatedLength: mean((score) => score.generatedLength),
    generatedShape: {
      ...first.generatedShape,
      chars: mean((score) => score.generatedShape.chars),
      sentences: mean((score) => score.generatedShape.sentences),
      addresses: mean((score) => score.generatedShape.addresses),
    },
    actMatch: mean((score) => (score.actMatch ? 1 : 0)) >= 0.5,
    residue: first.residue
      ? { ...first.residue, rate: mean((score) => score.residue?.rate ?? 0) }
      : undefined,
  };
}

/**
 * The layers a run of these cases would actually use, without calling a
 * model.
 *
 * The ablation preview asks this before it spends anything. The static
 * switch list is not enough: the generator adds data layers (a
 * fingerprint brings projection and lengthCap, a sample pool brings
 * styleReminder, and so on) only when it plans a turn. Planning is cheap
 * and deterministic, so the preview plans the cases and reads the union.
 */
export interface PreviewLayersOptions {
  persona: Persona;
  userId: number;
  cases: EvalCaseData[];
  locale?: Locale;
  variant?: EvalVariant;
  without?: string[];
  rerank?: boolean;
  sampleAct?: boolean;
}

export async function previewLayersUsed(
  options: PreviewLayersOptions,
): Promise<LayerId[]> {
  const locale = options.locale ?? "zh";
  const variant = options.variant ?? "default";
  const switches = variantSwitches(variant);
  const useRerank = options.rerank ?? false;
  const layerOverrides = layerOverridesForEval({
    variant,
    without: options.without,
    sampleAct: options.sampleAct ?? (switches.act === "on"),
  });
  if (useRerank === false) layerOverrides.rerank = false;

  const used = new Set<LayerId>();
  for (let i = 0; i < options.cases.length; i++) {
    const caseData = options.cases[i]!;
    const lastUser = [...caseData.context].reverse().find((message) => message.role === "user");
    const now = caseData.expected.timestamp ?? new Date();
    const dayPart =
      caseData.dayPart ??
      (caseData.expected.timestamp
        ? dayPartFromHour(
            zonedHour(
              caseData.expected.timestamp,
              (options.persona as { timezone?: string }).timezone,
            ),
          )
        : null);
    const plan = await planTurn({
      persona: options.persona,
      userId: options.userId,
      userMessage: lastUser?.content ?? "",
      history: caseData.context.map((row) => ({
        role: row.role === "user" ? ("user" as const) : ("assistant" as const),
        content: row.content,
      })),
      now,
      locale,
      seed: `eval:${options.persona.id}:${i}:${caseData.expected.content}`,
      periodId: caseData.periodId ?? null,
      actCondition: {
        emotion: caseData.expectedState,
        dayPart,
      },
      layerOverrides,
      exclude: {
        recordIds: caseData.expected.id ? [caseData.expected.id] : undefined,
        texts: [caseData.expected.content],
      },
    });
    for (const layer of plan.layersUsed) used.add(layer);
  }
  return LAYERS.filter((layer) => used.has(layer));
}

/**
 * The completion budget a scored reply gets when the caller names none.
 *
 * 200 was the old default and it was too small for a reasoning model: the
 * hidden reasoning stream is billed against the same budget, so a case
 * occasionally came back with `finish_reason: "length"` and no visible
 * text. A case that cannot answer is not a case that scored badly — it was
 * excluded from the run, and it made the sample size of every arm depend on
 * the weather. 800 leaves room for the reasoning tokens and is still a
 * ceiling: the length cap (B2.7) sets the real budget when it is on, and
 * `executePlan` takes the smaller of the two.
 */
export const EVAL_DEFAULT_MAX_TOKENS = 800;

/**
 * The line the session fixture writes, so it can be recognised in an
 * audit as a fixture rather than something the user said.
 *
 * i18n:allow-identifier — a stored row value, never shown to a person.
 */
export const EVAL_SESSION_FIXTURE_CONTENT = "（评测用的会话起点）";

/**
 * Where the fixture puts the session start: before the earliest held-out
 * turn.
 *
 * The closing arithmetic (`shouldClose`, B4.6) fires when the session is
 * longer than the persona's own measured p90, and its condition gate
 * additionally asks for the session to clear a 45-minute floor. The
 * fixture therefore starts `max(p90, 45)` minutes before the first case,
 * plus the 30-minute gap the session ruler uses to split two
 * conversations — so every replayed turn is in one closing-length
 * session.
 */
const SESSION_FIXTURE_FLOOR_MIN = 45;
const SESSION_FIXTURE_HEADROOM_MIN = 30;

export interface EvalSessionFixture {
  personaId: number;
  userId: number;
  /** When the seeded session started. Must be before the held-out window. */
  startedAt: Date;
}

/**
 * The session start an evaluation should seed, or null when the persona
 * has no measured session rhythm to close against.
 *
 * `closingForTurn` reads the session start from `messages` — the app's
 * own conversation table. An evaluation database has no conversation:
 * the cases are cut from imported records and replayed, so
 * `db.getSessionStartAt()` returns null and the closing layer returns
 * before it can decide anything. Both arms of a closing comparison then
 * run with the layer silent, which is what happened to the bgen/brel
 * closing numbers (bfix1 §8: 0/12 active on the stock path).
 *
 * The fixture is written for the measurement only — see
 * `withEvalSessionFixture` — and the model never sees it: it enters the
 * prompt nowhere, and the n-gram model is fitted on `trainingTexts`,
 * which the caller passes separately.
 */
export function evalSessionStartForCases(options: {
  persona: Persona;
  cases: EvalCaseData[];
  /** The clock to fall back to when a case carries no timestamp. */
  now?: Date;
}): Date | null {
  const sessions = normalizeStyleProfile(options.persona.styleProfile).sessions;
  if (!sessions) return null;
  const p90 = Number.isFinite(sessions.lengthMin.p90) ? sessions.lengthMin.p90 : 0;
  let firstTurn: number | null = null;
  for (const caseData of options.cases) {
    const at = caseData.expected.timestamp?.getTime();
    if (at === undefined || !Number.isFinite(at)) continue;
    if (firstTurn === null || at < firstTurn) firstTurn = at;
  }
  const anchor = firstTurn ?? options.now?.getTime() ?? Date.now();
  const headroom =
    Math.max(p90, SESSION_FIXTURE_FLOOR_MIN) + SESSION_FIXTURE_HEADROOM_MIN;
  return new Date(anchor - headroom * 60_000);
}

/**
 * Writes the session start through the production `createMessage` path.
 *
 * A DB write is the honest way to seed this: `closingForTurn` asks the
 * same function on the same table in production, so the fixture cannot
 * drift from what the layer actually reads. If the row cannot be
 * written the run continues without it — a failed fixture makes the
 * closing layer inactive, exactly like the stock path, and it does not
 * turn a measurement into a crash.
 */
export async function seedEvalSession(
  fixture: EvalSessionFixture,
): Promise<number | null> {
  try {
    return await db.createMessage({
      personaId: fixture.personaId,
      userId: fixture.userId,
      role: "assistant",
      content: EVAL_SESSION_FIXTURE_CONTENT,
      createdAt: fixture.startedAt,
    });
  } catch (error) {
    console.warn(
      "[Eval] The session fixture could not be written:",
      error instanceof Error ? error.message : error,
    );
    return null;
  }
}

/** Removes exactly the line `seedEvalSession` wrote, and nothing else. */
export async function clearEvalSession(
  messageId: number,
  fixture: Pick<EvalSessionFixture, "personaId" | "userId">,
): Promise<void> {
  try {
    await db.purgeMessage(messageId, fixture.userId, fixture.personaId);
  } catch (error) {
    console.warn(
      "[Eval] The session fixture could not be removed:",
      error instanceof Error ? error.message : error,
    );
  }
}

/**
 * Runs a measurement with the session fixture in place, and removes it
 * again even when the run throws.
 *
 * A null fixture (a persona with no measured sessions, or a caller that
 * did not ask for one) simply runs the callback: the stock path is
 * unchanged.
 */
export async function withEvalSessionFixture<T>(
  fixture: EvalSessionFixture | null,
  run: () => Promise<T>,
): Promise<T> {
  if (!fixture) return run();
  const messageId = await seedEvalSession(fixture);
  try {
    return await run();
  } finally {
    if (messageId !== null) await clearEvalSession(messageId, fixture);
  }
}

export interface EvalRunOptions {
  persona: Persona;
  userId: number;
  cases: EvalCaseData[];
  /** The persona's other lines, for the n-gram model. Never the held-out ones. */
  trainingTexts: string[];
  locale?: Locale;
  variant?: EvalVariant;
  /** Extra layers to turn off, from `--without a,b`. */
  without?: string[];
  maxTokens?: number;
  temperature?: number;
  topP?: number;
  /** Called after each case, so a long run can show progress. */
  onProgress?: (done: number, total: number) => void;
  /**
   * Whether four candidates are generated and picked.
   *
   * The CLI treats this as on. Unit tests keep one call, so they pass
   * false.
   */
  rerank?: boolean;
  /** Whether an action is sampled into the prompt. */
  sampleAct?: boolean;
  /**
   * Fixes the plan seed for every case.
   *
   * Evaluation normally seeds each case from the persona, the index and
   * the held-out line. Tests that compare the chat path with this one
   * pass the same seed to both.
   */
  seed?: string;
  /** The clock the turn is planned against. Defaults to now, per case. */
  now?: Date;
  /** How many lines to generate per case. Averaged; styleDistance uses all of them. */
  samplesPerCase?: number;
  /**
   * The provider to measure.
   *
   * The audition passes one so each candidate is the one being timed.
   * Chat and the CLI leave it unset and resolve the user's default.
   */
  provider?: LLMProvider;
}

/**
 * What a run measured, and what it could not.
 *
 * A run does not stop at the first provider error — that is the point of
 * skipping the case — but the caller has to be able to tell a measured
 * run from one that mostly failed. The audition ranks candidates on
 * these numbers, and a candidate that could not answer most of the
 * cases would otherwise be ranked on the handful it managed to answer.
 *
 * The reasons are the provider's own words, kept so that a failed
 * candidate can say what happened instead of a fixed sentence.
 */
export interface EvalRunResult extends EvalMetrics {
  /** How many cases the run tried. */
  attemptedCases: number;
  /** How many cases could not be scored at all. */
  failedCases: number;
  /** The provider's own words for the calls that failed. */
  failureReasons: string[];
}

/**
 * Runs the cases and scores them.
 *
 * A provider that fails on one case does not fail the run: the case is
 * skipped and the run reports how many it managed to score. A ruler
 * that stops at the first bad answer is not a ruler.
 */
export async function runEval(options: EvalRunOptions): Promise<EvalRunResult> {
  const locale = options.locale ?? "zh";
  const variant = options.variant ?? "default";
  const provider =
    options.provider ?? (await resolveProviderForUser({ userId: options.userId }));
  if (!provider) {
    throw new Error("No LLM provider is configured for this user.");
  }

  const switches = variantSwitches(variant);
  const useRerank = options.rerank ?? false;
  const layerOverrides = layerOverridesForEval({
    variant,
    without: options.without,
    sampleAct: options.sampleAct ?? (switches.act === "on"),
  });
  if (useRerank === false) layerOverrides.rerank = false;
  const settings = normalizePersonaSettings(options.persona.settings);
  /**
   * An audition passes one provider so that provider is the one timed.
   * The CLI and the chat leave it unset and honour the persona's
   * planner / voice names, the same way the conversation does.
   */
  const stageProviders =
    !options.provider && settings.layers.twoStage && layerOverrides.twoStage !== false
      ? await resolveStageProviders({
          userId: options.userId,
          fallback: provider,
          personaProviderName: (options.persona as { llmProvider?: string | null }).llmProvider ?? undefined,
          settings,
        })
      : null;
  const model = buildCharNgramModel(options.trainingTexts);
  const scores = [];
  const whyWon: string[] = [];
  const usedLayers = new Set<LayerId>();
  const samplesPerCase = Math.max(1, options.samplesPerCase ?? 1);
  const attemptedCases = options.cases.length;
  const failureReasons: string[] = [];
  let failedCases = 0;

  for (let i = 0; i < options.cases.length; i++) {
    const caseData = options.cases[i];
    const lastUser = [...caseData.context].reverse().find((m) => m.role === "user");
    const now = caseData.expected.timestamp ?? options.now ?? new Date();
    const dayPart: ActDayPart | null =
      caseData.dayPart ??
      (caseData.expected.timestamp
        ? dayPartFromHour(
            zonedHour(
              caseData.expected.timestamp,
              (options.persona as { timezone?: string }).timezone,
            ),
          )
        : null);
    const sampleScores: ReturnType<typeof scoreCase>[] = [];
    const sampleTexts: string[] = [];
    for (let sample = 0; sample < samplesPerCase; sample++) {
      const seed =
        options.seed ??
        (`eval:${options.persona.id}:${i}:${caseData.expected.content}` +
          (samplesPerCase === 1 ? "" : `:s${sample}`));
      const turnInput = {
        persona: options.persona,
        userId: options.userId,
        userMessage: lastUser?.content ?? "",
        history: caseData.context.map((row) => ({
          role: row.role === "user" ? ("user" as const) : ("assistant" as const),
          content: row.content,
        })),
        now,
        locale,
        seed,
        periodId: caseData.periodId ?? null,
        actCondition: {
          emotion: caseData.expectedState,
          dayPart,
        },
        layerOverrides,
        exclude: {
          recordIds: caseData.expected.id ? [caseData.expected.id] : undefined,
          texts: [caseData.expected.content],
        },
      };

      let generated = "";
      let winnerNote = "";
      let sampledAct: SpeechAct | null = null;
      try {
        const plan = await planTurn(turnInput);
        sampledAct = plan.sampledAct;
        for (const id of plan.layersUsed) usedLayers.add(id);
        for await (const event of executePlan(plan, turnInput, {
          provider,
          plannerProvider: stageProviders?.planner,
          voiceProvider: stageProviders?.voice,
          mode: "once",
          rerank: useRerank && layerOverrides.rerank !== false,
          options: {
            maxTokens: options.maxTokens ?? EVAL_DEFAULT_MAX_TOKENS,
            temperature: options.temperature ?? 0.7,
            topP: options.topP,
          },
          emitDeltas: false,
          emptyAsSilence: false,
          trainingTexts: options.trainingTexts.filter(
            (text) => text !== caseData.expected.content,
          ),
        })) {
          if (event.type !== "final") continue;
          generated = typeof event.text === "string" ? event.text : "";
          const picked = event.rerank;
          if (picked) {
            const winner = picked.scores.find((row) => row.index === picked.index);
            winnerNote = `case ${i} picked #${picked.index ?? 0} distance=${winner?.distanceToMedian?.toFixed(3) ?? "n/a"} discarded=${picked.scores.filter((s) => s.discarded).length}`;
          }
        }
      } catch (error) {
        const message =
          error instanceof Error && error.message.trim()
            ? error.message.trim()
            : String(error);
        // The provider's own words: the audition reports them, and a
        // run that mostly failed is not the same thing as a short run.
        failureReasons.push(message);
        console.warn(
          `[Eval] Case ${caseData.expected.content.slice(0, 30)} failed: ${message}`,
        );
      }
      if (!generated.trim()) continue;
      if (winnerNote) whyWon.push(winnerNote);
      sampleTexts.push(generated);
      sampleScores.push(
        scoreCase({
          caseId: i,
          expected: caseData.expected.content,
          generated,
          model,
          declaredState: caseData.expectedState ?? null,
          expectedState: caseData.expectedState ?? null,
          periodId: caseData.periodId ?? null,
          dayPart,
          locale,
          expectedAct: caseData.expectedAct ?? null,
          sampledAct,
          previousUser: lastUser?.content ?? null,
        }),
      );
    }
    if (!sampleScores.length) {
      // Nothing was scored for this case — the provider failed, or it
      // answered with nothing. A case like that is not a short run; it
      // is a case that could not be measured.
      failedCases += 1;
      options.onProgress?.(i + 1, options.cases.length);
      continue;
    }
    const averaged = averageSampleScores(sampleScores);
    averaged.generatedSamples = sampleTexts;
    scores.push(averaged);
    options.onProgress?.(i + 1, options.cases.length);
  }

  const fingerprint = normalizeStyleProfile(options.persona.styleProfile).fingerprint ?? null;
  const aggregated = aggregateScores(scores, { fingerprint });
  aggregated.layersUsed = [...usedLayers];
  if (whyWon.length) {
    aggregated.variant = `${variant}; ${whyWon.join(" | ")}`;
  }
  return { ...aggregated, attemptedCases, failedCases, failureReasons };
}
