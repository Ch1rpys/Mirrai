/**
 * Persona distillation pipeline.
 *
 * This is the single path for building a persona. Every entry point
 * (`persona.triggerAnalysis`, `skillEngine.startPipeline`) routes here, so
 * there is one implementation of the multi-stage distillation described in the
 * README rather than two divergent ones.
 *
 * Stages:
 *   intake        — collect source material
 *   analyzing     — extract behavioral patterns (persona_analyzer prompt)
 *   building      — write the structured persona (persona_builder prompt)
 *   merging       — normalize into the canonical personaData contract
 *   complete      — persist
 *
 * The `celebrity` family can add a research flow in front of those stages
 * (researching → auditing → synthesizing → validating). It only runs when the
 * selected research profile declares the complete flow; every other family
 * and profile keeps the historical five-stage behaviour.
 */
import fs from "fs";
import os from "os";
import path from "path";
import { invokeForUser, invokeForUserWithReason } from "../llm";
import { resolveProviderForUser } from "../llm/user-provider";
import type { LLMMessage, LLMOptions } from "../llm/types";
import { loadPrompt } from "./prompts";
import { asMaterial, fencedName } from "./material";
import { appendVideoMaterial } from "./video-materials";
import { distillPublicVoice } from "./public-voice";
import { runPythonTool } from "./runner";
import { extractJsonObject } from "../_core/json";
import {
  normalizePersonaData,
  PERSONA_DOCUMENT_FIELDS,
  type PersonaData,
} from "../_core/persona-schema";
import { normalizeMicroRules, microRuleRejectedKey, type MicroRule } from "@shared/micro-rules";
import { normalizeImperfectionProfile } from "@shared/imperfection";
import { normalizeSuppressions, suppressionRejectedKey, type Suppression } from "@shared/suppressions";
import { normalizeActProfile, type ActProfile } from "@shared/act-profile";
import { normalizeLifeEvents, lifeEventRejectedKey, type LifeEvent } from "@shared/life-events";
import { normalizeOpeningProfile, type OpeningProfile } from "@shared/opening-profile";
import { mergeLexicon, type LexiconEntry } from "@shared/lexicon";
import { aggregatePeople, mergePeople, type Person, type PersonCard } from "@shared/people";
import { aggregateStances, mergeStances, type Stance, type StanceCard } from "@shared/stances";
import { normalizePeriods, type PersonaPeriod } from "@shared/periods";
import { mineForgetStyles, mineSuppressions } from "./suppressions";
import { mineMultiPoint } from "@shared/multi-point";
import { mineKnowledgeBoundary } from "./knowledge-boundary";
import { mineOpenLoops } from "./open-loops";
import { mineRoutines } from "./routine";
import { minePeriods } from "./periods";
import { buildActProfile } from "./acts";
import { buildOpeningProfile } from "./openings";
import { exchangesFromRecords } from "../_core/behavior-profile";
import { ENV } from "../_core/env";
import { safeErrorMessage } from "../_core/safe-error";
import { withPersonaDataLock } from "../_core/lock";
import * as db from "../db";
import {
  resolveCelebrityProfile,
  runCelebrityResearch,
  runQualityCheck,
  sanitizeForCopyright,
  saveResearchProfile,
  type CelebrityResearchResult,
  type CelebrityResearchStage,
} from "./celebrity";
import {
  getDistillationPreset,
  type DistillationMode,
  type DistillationPreset,
} from "@shared/distillation-modes";
import {
  findContrastPairs,
  MICRO_RULE_PAIR_BUDGET,
  mineMicroRules,
  parseTranscriptMessages,
} from "./micro-rules";
import { stateRulesFromTranscript } from "./state-rules";
import { mineLexicon } from "./lexicon";
import { toMinerRows } from "./roles";
import { isTextRecord, type RecordKind } from "@shared/records";
import { parseExportTime } from "../importers/normalize";
import { copy, type CopyKey, type Locale } from "@shared/copy";
import { extractMemories } from "../chat/memory-extract";
import { storageToDataUrl } from "../storage";
import {
  MIN_RECORDS_FOR_CHUNKED,
  chunkRecords,
  renderChunkBody,
  renderChunkForModel,
  type RecordLine,
} from "./chunks";
import { DistillationMapFailed, mapObservationCards } from "./observations";
import { confirmHarmFromRecords } from "./harm";
import { mergeHarmDecision, normalizeHarmReport } from "@shared/harm";
import { extractFactsFromRecords } from "./facts";
import { commitDistilledPersona } from "./commit-distillation";
import { labelActsForRecords } from "./label-acts";
import { labelEmotionsForRecords } from "./label-emotions";
import { measureStyleProfile } from "../_core/style-profile";
import { reduceObservationCards } from "./reduce";
import { registerSkillPrompts } from "@shared/copy/skill-prompts";

/**
 * How many lines of the upload are read for the memories.
 *
 * The same ceiling the conversation extraction uses — the model is
 * given a window, not the whole file.
 */
const MEMORY_EXTRACTION_MESSAGE_LIMIT = 50;
/* The threshold lives in `chunks.ts` so the estimate uses the same one. */

// The prompt dictionary is assembled in `shared/copy/index.ts`. Registering it
// here as well means `copy()` finds these keys whether or not that wiring
// has landed yet — a prompt must never go out carrying a key name.
registerSkillPrompts();

export type CharacterFamily = "colleague" | "relationship" | "celebrity";

/**
 * One model call for the pipeline.
 *
 * It goes to the user's own provider when they have one — the uploaded
 * chat log is their material, and it must not go to the operator's
 * account, or the operator's bill, when they chose a key of their own.
 *
 * The environment's provider is used only when the user has nothing of
 * their own, which is what running your own instance means.
 */
async function invokePipeline(params: {
  userId: number;
  providerName?: string;
  messages: LLMMessage[];
  options?: LLMOptions;
  /**
   * The persona and the distillation job this call belongs to (C8.9).
   *
   * `llm_usage` has a `jobId` column and a `usage.job` route, but no
   * call ever set it: a distillation's ninety-odd calls were recorded
   * with no persona and no job, so the cost panel's "what the last
   * distillation spent" could only ever show its single last call. The
   * whole run is one job row already; it is passed down here.
   */
  personaId?: number | null;
  jobId?: number | null;
}): Promise<string> {
  /**
   * The reason, not just "no provider".
   *
   * It used to say "no LLM provider available" for a provider that was
   * there and had failed — so the user was told to configure a model
   * service they had already configured, and the actual error was
   * nowhere.
   */
  const outcome = await invokeForUserWithReason({
    ...params,
    // The job id is a number on the skill job row and a string on the
    // usage row (C8.9); the route that reads one back takes the string.
    jobId: params.jobId != null ? String(params.jobId) : null,
    options: { ...params.options, purpose: params.options?.purpose ?? "distill" },
  });
  if (outcome.text == null) {
    throw new Error(
      outcome.reason
        ? `The model service did not answer: ${outcome.reason}`
        : "No LLM provider available. Configure one in .env, or add a key of your own in the settings.",
    );
  }
  return outcome.text;
}

export type PipelineRecord = {
  id: number;
  role: "user" | "assistant" | "other";
  content: string;
  timestamp: Date | null;
  kind: RecordKind;
  speaker?: string | null;
  act?: string | null;
  actSource?: string | null;
  emotion?: string | null;
  emotionSource?: string | null;
};

export type PipelineInput = {
  personaId: number;
  userId: number;
  characterFamily: CharacterFamily;
  name: string;
  chatContent: string;
  /**
   * Structured rows from the record table.
   *
   * When they are present the v5 miners read them directly. The
   * transcript text stays for the analysis stages that have not been
   * rewritten yet. A persona that only has an old upload, and no rows,
   * keeps the text path.
   */
  records?: PipelineRecord[];
  /**
   * Zone for wall clocks in the transcript text.
   *
   * An old upload has no zone on its timestamps. They are read here,
   * not in the process zone, so a UTC server does not shift the day.
   */
  timeZone?: string | null;
  /**
   * The persona's own clock, for the routine mining (B6.3).
   *
   * 「周三下午上课」 is a fact about the persona's week, so the weekday and
   * the hour are read in the clock the persona lives in — the same clock
   * the prompt later uses when it says "you are usually in class now".
   * The transcript-day keys stay on `timeZone` (the user's).
   */
  personaTimeZone?: string | null;
  /** Image URLs to describe and fold into the persona memories. */
  imageUrls?: string[];
  /** Video frames as data URLs (B7.10); described with their own cap. */
  videoFrames?: string[];
  /** What was said in the videos, when a local engine could hear it. */
  videoTranscripts?: string[];
  /** Videos over the per-run limit, for the report. */
  videoSkipped?: number;
  intakeMeta?: Record<string, unknown>;
  /** Explicit LLM provider override; falls back to the registry default. */
  provider?: string;
  /**
   * The research profile to use for the celebrity family.
   *
   * Only a profile that declares the complete research flow (research, audit,
   * synthesis, validation) unlocks it; anything else keeps the historical
   * five-stage path.
   */
  researchProfile?: string | null;
  /**
   * The named preset for this run.
   *
   * A preset decides the family, the research profile and the three depth
   * knobs — how much material the analysis reads, how deterministic the
   * extraction is, and how many photos are described. When it is given it
   * wins over `characterFamily` and `researchProfile`; when it is not, the
   * run behaves exactly as it did before the presets existed.
   */
  mode?: DistillationMode | null;
  /**
   * The language the prompts and the progress messages are written in.
   *
   * It defaults to Chinese, which is what the app has always used.
   */
  locale?: Locale;
  /**
   * Whether the discriminative rules should be mined from the records.
   *
   * The mining is an extra model call, so a caller that does not want it
   * says so. It is optional by nature: when the material is thin, when
   * the model fails, or when it is switched off here, the run finishes
   * with no rules at all — a persona without rules is still a persona.
   */
  mineRules?: boolean;
};

/**
 * The families whose persona has a professional dimension.
 *
 * A colleague's job is part of who they are, and a public figure's craft is
 * too. A relationship persona does not need either, so it skips the work
 * stages — and the merge that depends on them.
 */
const WORK_DIMENSION_FAMILIES: CharacterFamily[] = ["colleague", "celebrity"];

/**
 * The research material limits.
 *
 * The chat sample size is not here: it is part of the distillation preset,
 * so that the user can choose how much of the material a run reads.
 */
const MAX_RESEARCH_SAMPLE = 12000;
const MAX_RESEARCH_MATERIAL = 20000;

/** The `pipeline_stage` values the job row accepts. */
type SkillJobStage = Parameters<typeof db.updateSkillJob>[2]["pipelineStage"];

/**
 * The research stages are part of `pipeline_stage` — the enum carries
 * `researching`, `auditing`, `synthesizing` and `validating` so the database
 * accepts them. The cast only exists to keep the two stage vocabularies
 * (TypeScript union and PG enum) from drifting at compile time.
 */
function researchStage(stage: CelebrityResearchStage): SkillJobStage {
  return stage as unknown as SkillJobStage;
}

/**
 * Builds a stable skill directory name.
 *
 * `skill_writer.py` derives its slug from the display name with pypinyin,
 * which is an optional dependency — so the slug is computed here and passed
 * explicitly. The persona id keeps two people with the same name apart.
 */
/**
 * What the user decided, kept across a re-run.
 *
 * A re-distillation rebuilds the persona from the records, and it would
 * happily throw away everything the user worked out by hand: the rules
 * they confirmed, and the per-state imperfection they wrote. Those are
 * not the model's to overwrite — the whole point of them is that they are
 * the user's decisions about a person the model cannot see.
 *
 * So the confirmed rules and the whole imperfection profile are carried
 * over. The mined *candidates* are not: they are read off the records
 * again, and a fresh reading is a better reading.
 */
export interface MinedV5 {
  suppressions?: Suppression[];
  lifeEvents?: LifeEvent[];
  actProfile?: ActProfile | null;
  openingProfile?: OpeningProfile | null;
  periods?: PersonaPeriod[];
  lexicon?: LexiconEntry[];
  people?: Person[];
  stances?: Stance[];
}

export function mergeUserDecisions(
  fresh: PersonaData,
  previous: Partial<PersonaData>,
  minedRules: MicroRule[],
  locale: Locale = "zh",
  mined: MinedV5 = {},
): PersonaData {
  const confirmed = normalizeMicroRules(previous.microRules).filter(
    (rule) => rule.verified,
  );
  const imperfectionProfile = normalizeImperfectionProfile(
    previous.imperfectionProfile,
    locale,
  );
  /**
   * Everything the user has said "no" to (C10.6).
   *
   * The inference view offers a reject button on every unverified
   * candidate. Deleting the row is not enough: the next distillation
   * reads the records again and offers the same candidate once more.
   * The rejection is recorded here, in the user's own decisions, and
   * every miner's fresh output is filtered against it.
   */
  const rejectedKeys: string[] = Array.isArray(previous.rejectedFeedbackKeys)
    ? previous.rejectedFeedbackKeys.filter((key): key is string => typeof key === "string")
    : Array.isArray(fresh.rejectedFeedbackKeys)
      ? fresh.rejectedFeedbackKeys.filter((key): key is string => typeof key === "string")
      : [];
  const rejected = new Set(rejectedKeys);
  // A mined rule whose trigger the user has already confirmed is dropped:
  // the user's version is the one they checked, and two rules about the
  // same word are two contradictory instructions in one prompt.
  const covered = new Set(confirmed.map((rule) => rule.trigger.join("|")));
  const uncovered = minedRules.filter(
    (rule) => !covered.has(rule.trigger.join("|"))
      && !rejected.has(microRuleRejectedKey(rule.id)),
  );

  const confirmedSuppressions = normalizeSuppressions(previous.suppressions).filter(
    (row) => row.verified,
  );
  const suppressionKeys = new Set(
    confirmedSuppressions.map((row) => `${row.kind}:${row.pattern}`),
  );
  const freshSuppressions = normalizeSuppressions(mined.suppressions).filter(
    (row) => !suppressionKeys.has(`${row.kind}:${row.pattern}`)
      && !rejected.has(suppressionRejectedKey(row.kind, row.pattern)),
  );

  const keptEvents = normalizeLifeEvents(previous.lifeEvents).filter(
    (event) => event.verified || event.source === "manual",
  );
  const eventKeys = new Set(keptEvents.map((event) => event.id));
  const eventTitles = new Set(keptEvents.map((event) => event.title));
  const freshEvents = normalizeLifeEvents(mined.lifeEvents).filter(
    (event) => !eventKeys.has(event.id)
      && !eventTitles.has(event.title)
      && !rejected.has(lifeEventRejectedKey(event.title)),
  );

  const merged: PersonaData = {
    ...fresh,
    microRules: [...confirmed, ...uncovered],
    imperfectionProfile,
    suppressions: [...confirmedSuppressions, ...freshSuppressions],
    lifeEvents: [...keptEvents, ...freshEvents],
    actProfile: previous.actProfile
      ? normalizeActProfile(previous.actProfile)
      : mined.actProfile ?? normalizeActProfile(fresh.actProfile),
    openingProfile: previous.openingProfile
      ? normalizeOpeningProfile(previous.openingProfile)
      : mined.openingProfile ?? normalizeOpeningProfile(fresh.openingProfile),
    periods: normalizePeriods(previous.periods).length
      ? normalizePeriods(previous.periods)
      : mined.periods ?? normalizePeriods(fresh.periods),
    rejectedFeedbackKeys: rejectedKeys,
    lexicon: mergeLexicon(
      previous.lexicon,
      mined.lexicon,
      rejectedKeys,
    ),
    people: mergePeople(
      previous.people,
      mined.people,
      rejectedKeys,
    ),
    stances: mergeStances(
      previous.stances,
      mined.stances,
      rejectedKeys,
    ),
    imperfectionDefaultsReviewed: Boolean(
      previous.imperfectionDefaultsReviewed ?? fresh.imperfectionDefaultsReviewed,
    ),
  };
  const nextHarm = mergeHarmDecision(fresh.harmReport, previous.harmReport);
  if (nextHarm) merged.harmReport = nextHarm;
  else delete merged.harmReport;
  const clarified = Array.isArray(previous.clarified)
    ? previous.clarified.filter((key): key is string => typeof key === "string")
    : Array.isArray(fresh.clarified)
      ? fresh.clarified.filter((key): key is string => typeof key === "string")
      : undefined;
  if (clarified) merged.clarified = clarified;
  else delete merged.clarified;
  return merged;
}

export function skillSlug(name: string, personaId: number): string {
  const ascii = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  return `${ascii || "persona"}_${personaId}`;
}

/** The storage root a character family's generated skills live in. */
export function skillBaseDir(characterFamily: CharacterFamily): string {
  return path.resolve(ENV.skillEngineDir, "skills", characterFamily);
}

/**
 * Describes uploaded photos so they can contribute to the persona memories.
 *
 * Exported so the test can prove that the pictures are inlined before
 * they are handed to the model — a test that only looked at the result
 * would pass while the model was describing photos it had never seen.
 */
export async function describeImages(
  name: string,
  imageUrls: string[],
  providerName: string | undefined,
  maxImages: number = 6,
  locale: Locale = "zh",
  /** Whose pictures these are — and whose key they go to. */
  userId?: number,
  /** The persona and job the call is recorded under (C8.9). */
  personaId?: number | null,
  jobId?: number | null,
): Promise<string> {
  if (imageUrls.length === 0) return "";

  /**
   * The model has to be able to see.
   *
   * It was never checked — and a provider that cannot read images
   * simply drops the picture parts and answers the text. So the model
   * was asked "these are photos of X and me, please describe them" and
   * it *invented* a description of a photo it had never seen — and the
   * invention was stored as a memory of the persona, shown in the
   * persona's editor and fed back into the prompt.
   *
   * The chat path has this check ("this model cannot see images"); the
   * distillation did not.
   */
  const resolved = await resolveProviderForUser({
    userId: userId ?? 0,
    providerName: providerName,
  });
  if (resolved && !resolved.capabilities.vision) {
    console.warn(
      `[SkillEngine] The photos were not described: ${resolved.name} cannot see images.`,
    );
    return "";
  }

  try {
    const content: Array<{ type: "text"; text: string } | { type: "image_url"; url: string }> = [
      {
        type: "text",
        text: copy(locale, "skillPrompts.pipeline.describeImages", { name: fencedName(name, locale) }),
      },
    ];
    /**
     * The pictures are inlined, the way the chat path inlines them.
     *
     * What is stored is a *path* — "/uploads/personas/1/2/photo.png" —
     * with no host name in it. A provider cannot fetch that: OpenAI
     * answers "Invalid image URL" and the whole stage fails, and a
     * local model quietly drops the picture and answers the text. So
     * the model was asked to describe photos it had never seen, and it
     * invented a description — which was then stored as a memory of
     * the persona, shown in the editor and fed back into the prompt.
     *
     * Inlining works for every provider, needs no public host name (a
     * self-hosted app on a home network has none), and keeps the
     * picture off the internet.
     */
    const inlined: string[] = [];
    for (const url of imageUrls.slice(0, maxImages)) {
      const dataUrl = await storageToDataUrl(url).catch(() => null);
      if (dataUrl) inlined.push(dataUrl);
    }
    /**
     * A picture that cannot be read is a picture that cannot be
     * described.
     *
     * So the model is not asked about it at all: asking it to
     * describe a picture it cannot see is how the invention happens.
     */
    if (inlined.length === 0) {
      console.warn(
        "[SkillEngine] The photos could not be read, so they were not described.",
      );
      return "";
    }
    for (const url of inlined) {
      content.push({ type: "image_url", url });
    }

    const response = await invokePipeline({
      userId: userId ?? 0,
      providerName: providerName,
      messages: [{ role: "user", content }],
      options: { provider: providerName, maxTokens: 500 },
      personaId: personaId ?? null,
      jobId: jobId ?? null,
    });
    return response?.trim() || "";
  } catch (e) {
    console.warn("[SkillEngine] Image analysis failed (non-critical):", e);
    return "";
  }
}

/**
 * Renders the persona document of the generated skill package.
 *
 * The content is sanitised because the rendered `SKILL.md` is checked by the
 * quality gate: code fences, quote blocks and timestamps fail the copyright
 * check.
 */
function renderPersonaDocument(name: string, personaData: PersonaData, locale: Locale): string {
  /**
   * The heading each field gets in the document.
   *
   * The list of fields itself lives in the schema — the one place that
   * owns it — so a field cannot be added to the persona and forgotten
   * in the document.
   */
  const HEADINGS: Partial<Record<keyof PersonaData, CopyKey>> = {
    personality: "skillPrompts.document.personality",
    speakingStyle: "skillPrompts.document.speakingStyle",
    catchphrases: "skillPrompts.document.catchphrases",
    nickname: "skillPrompts.document.nickname",
    attachmentStyle: "skillPrompts.document.attachmentStyle",
    loveLanguage: "skillPrompts.document.loveLanguage",
    conflictStyle: "skillPrompts.document.conflictStyle",
    touchingMoments: "skillPrompts.document.touchingMoments",
    memories: "skillPrompts.document.memories",
    summary: "skillPrompts.document.summary",
  };

  const parts: string[] = [copy(locale, "skillPrompts.document.personaTitle", { name }), ""];
  for (const field of PERSONA_DOCUMENT_FIELDS) {
    const headingKey = HEADINGS[field];
    if (!headingKey) continue;
    const value = personaData[field];
    const text = Array.isArray(value)
      ? value.map((entry) => `- ${entry}`).join("\n")
      : String(value ?? "");
    parts.push(copy(locale, headingKey), text, "");
  }

  return sanitizeForCopyright(parts.join("\n"));
}

/**
 * Renders the work document of the generated skill package.
 *
 * For the celebrity family the research artefacts are part of the work
 * profile: the mental models and the known answers are what make the skill
 * answerable, not just the persona voice.
 */
function renderWorkDocument(
  name: string,
  personaData: PersonaData,
  research: CelebrityResearchResult | null,
  producedWorkDocument?: string | null,
  locale: Locale = "zh",
): string {
  const lines: string[] = [];

  // When the work dimension ran, its document is the work file — the
  // derived summary below would only repeat it in less detail.
  if (producedWorkDocument && producedWorkDocument.trim()) {
    lines.push(producedWorkDocument.trim());
  } else {
    lines.push(copy(locale, "skillPrompts.document.workTitle", { name }));
    lines.push("");
    lines.push(copy(locale, "skillPrompts.document.positioning"));
    lines.push(personaData.summary);
    lines.push("");
    lines.push(copy(locale, "skillPrompts.document.experienceMaterial"));
    lines.push(personaData.memories);
  }

  if (research) {
    lines.push("");
    lines.push(copy(locale, "skillPrompts.document.mentalModels"));
    if (research.mentalModels.length > 0) {
      for (const model of research.mentalModels) {
        lines.push(
          copy(locale, "skillPrompts.draft.modelLine", {
            name: model.name,
            definition: model.definition,
            evidence: model.evidence_anchors,
          }),
        );
        lines.push(copy(locale, "skillPrompts.draft.modelSeesFirst", { value: model.sees_first }));
        lines.push(copy(locale, "skillPrompts.draft.modelFiltersOut", { value: model.filters_out }));
        lines.push(
          copy(locale, "skillPrompts.draft.modelFailureMode", { value: model.failure_mode }),
        );
      }
    } else {
      lines.push(copy(locale, "skillPrompts.document.noMentalModels"));
    }
    lines.push("");
    lines.push(copy(locale, "skillPrompts.document.knownAnswers"));
    if (research.knownAnswerQuestions.length > 0) {
      for (const answer of research.knownAnswerQuestions) {
        lines.push(`- Question: ${answer.question}`);
        lines.push(`  Evidence anchors: ${answer.evidence_anchors}`);
      }
    } else {
      lines.push(copy(locale, "skillPrompts.document.noKnownAnswers"));
    }
    lines.push("");
    lines.push(copy(locale, "skillPrompts.document.genealogy"));
    if (research.genealogy.length > 0) {
      for (const entry of research.genealogy) lines.push(`- ${entry}`);
    } else {
      lines.push(copy(locale, "skillPrompts.draft.noGenealogy"));
    }
    lines.push("");
    lines.push(copy(locale, "skillPrompts.document.protocol"));
    for (const step of copy(locale, "skillPrompts.agenticProtocol").split("\n")) lines.push(step);
    lines.push("");
    lines.push(copy(locale, "skillPrompts.document.sources"));
    if (research.sources.length > 0) {
      for (const source of research.sources) lines.push(`- ${source}`);
    } else {
      lines.push(copy(locale, "skillPrompts.draft.noSources"));
    }
    if (research.audit) {
      lines.push("");
      lines.push(copy(locale, "skillPrompts.document.researchAudit"));
      lines.push(sanitizeForCopyright(research.audit).slice(0, 4000));
    }
  }

  return sanitizeForCopyright(lines.join("\n"));
}

/** Reads the generated skill directory out of the writer output. */
function parseGeneratedSkillPath(stdout: string): string | null {
  for (const line of stdout.split("\n")) {
    const match = line.match(/^Created skill:\s*(.+)$/);
    if (match) return match[1].trim();
  }
  return null;
}

/**
 * Writes the skill package through `skill_writer.py`.
 *
 * The writer takes file paths rather than inline content, so the rendered
 * work and persona documents are staged in a temporary directory first. The
 * real persona data is what makes the package worth exporting — an empty
 * `work.md` / `persona.md` produces a skill that says nothing.
 */
async function writeSkillPackage(input: {
  characterFamily: CharacterFamily;
  name: string;
  slug: string;
  baseDir: string;
  personaData: PersonaData;
  research: CelebrityResearchResult | null;
  researchProfile: string | null;
  /** The work document produced by the work-dimension stages. */
  workDocument?: string | null;
  /** The merged persona document, when the merge stage ran. */
  personaDocument?: string | null;
  /** The language the documents are written in. */
  locale?: Locale;
}): Promise<string | null> {
  const locale = input.locale ?? "zh";
  const stagingDir = fs.mkdtempSync(path.join(os.tmpdir(), "mirrai-skill-"));
  try {
    const workPath = path.join(stagingDir, "work.md");
    const personaPath = path.join(stagingDir, "persona.md");
    fs.writeFileSync(
      workPath,
      renderWorkDocument(
        input.name,
        input.personaData,
        input.research,
        input.workDocument,
        locale,
      ),
      "utf-8",
    );
    fs.writeFileSync(
      personaPath,
      input.personaDocument?.trim()
        ? input.personaDocument.trim()
        : renderPersonaDocument(input.name, input.personaData, locale),
      "utf-8",
    );

    const args = [
      "--action", "create",
      "--character", input.characterFamily,
      "--name", input.name,
      "--slug", input.slug,
      "--base-dir", input.baseDir,
      "--work", workPath,
      "--persona", personaPath,
      /**
       * The skill is not installed into the operator's home.
       *
       * The writer installs what it creates into `~/.claude/skills` by
       * default — so every distillation dropped a folder into the
       * operator's own Claude directory, outside the application, with
       * nothing said. The subprocess environment is stripped, so the
       * variable that turns it off could not be set from `.env` either.
       *
       * The skill belongs to the app; the app exports it when the user
       * asks for it.
       */
      "--no-install-claude-skill",
    ];
    if (input.researchProfile) {
      args.push("--research-profile", input.researchProfile);
    }

    try {
      const { stdout } = await runPythonTool("skill_writer.py", args);
      return parseGeneratedSkillPath(stdout) ?? path.join(input.baseDir, input.slug);
    } catch (e) {
      // The writer installs into the host skills directory as a side effect;
      // that step can fail even though the package itself was written.
      const fallback = path.join(input.baseDir, input.slug);
      if (fs.existsSync(fallback)) {
        console.warn("[SkillEngine] skill_writer reported a failure but the package exists:", e);
        return fallback;
      }
      throw e;
    }
  } finally {
    fs.rmSync(stagingDir, { recursive: true, force: true });
  }
}

/** Reads the PASS/FAIL verdict out of an audit review. */
function parseAuditVerdict(audit: string): string {
  const match = audit.match(/Status:\s*(PASS|FAIL)/i);
  return match ? match[1].toUpperCase() : "UNKNOWN";
}

/**
 * The intake stage: takes stock of the material and names what is missing.
 *
 * The output is the "gap list" the plan asks for — it goes into the job's
 * `inputMeta` so the UI can tell the user what else to upload. For the
 * colleague family this is exactly what `colleague/intake.md` asks for; the
 * relationship and celebrity intake prompts are interview scripts, and their
 * questions become the gap list just as usefully.
 *
 * A failure here is not fatal — the pipeline continues with the material it
 * has.
 */
async function runIntakeStage(input: {
  characterFamily: CharacterFamily;
  profile: string | null;
  name: string;
  chatContent: string;
  imageCount: number;
  /** Whose material this is — and whose key it goes to. */
  userId: number;
  provider?: string;
  locale?: Locale;
  personaId?: number | null;
  jobId?: number | null;
}): Promise<string> {
  const locale = input.locale ?? "zh";
  try {
    const prompt = loadPrompt(input.characterFamily, "intake", input.profile);
    const material = [
      copy(locale, "skillPrompts.pipeline.intakePersonName", { name: fencedName(input.name, locale) }),
      copy(locale, "skillPrompts.pipeline.intakeChatLength", {
        length: input.chatContent.length,
      }),
      copy(locale, "skillPrompts.pipeline.intakeImageCount", { count: input.imageCount }),
      input.chatContent.slice(0, 4000) || copy(locale, "skillPrompts.pipeline.intakeNoChat"),
    ].join("\n\n");

    const response = await invokePipeline({
      userId: input.userId,
      providerName: input.provider,
      messages: [
        { role: "system", content: prompt },
        {
          role: "user",
          content:
            copy(locale, "skillPrompts.pipeline.intakeInstruction") + asMaterial(material, locale),
        },
      ],
      options: { provider: input.provider, temperature: 0.3, maxTokens: 1200 },
      personaId: input.personaId ?? null,
      jobId: input.jobId ?? null,
    });
    return (response || "").trim();
  } catch (e) {
    console.warn("[SkillEngine] Intake stage failed:", e);
    return "";
  }
}

/**
 * The work dimension: what this person does and how they do it.
 *
 * Only the families that have a professional dimension run it — a colleague,
 * or a public figure whose craft is part of who they are. A relationship
 * persona does not need a job description, so it skips this and the merge
 * that follows it.
 */
async function runWorkDimension(input: {
  characterFamily: CharacterFamily;
  profile: string | null;
  name: string;
  analysisResult: string;
  research?: CelebrityResearchResult | null;
  /** Whose material this is — and whose key it goes to. */
  userId: number;
  provider?: string;
  /** The extraction stages run at a lower temperature than the default. */
  temperature?: number;
  locale?: Locale;
  personaId?: number | null;
  jobId?: number | null;
}): Promise<{ analysis: string; document: string } | null> {
  const locale = input.locale ?? "zh";
  try {
    const analyzerPrompt = loadPrompt(input.characterFamily, "work_analyzer", input.profile);
    const builderPrompt = loadPrompt(input.characterFamily, "work_builder", input.profile);

    const researchBlock = input.research?.digest
      ? `\n\n${copy(locale, "skillPrompts.pipeline.researchNotesHeading")}\n\n${input.research.digest.slice(0, MAX_RESEARCH_SAMPLE)}`
      : "";

    const analysis = await invokePipeline({
      userId: input.userId,
      providerName: input.provider,
      messages: [
        { role: "system", content: analyzerPrompt },
        {
          role: "user",
          content:
            copy(locale, "skillPrompts.pipeline.workAnalyzerName", { name: fencedName(input.name, locale) }) +
            "\n\n" +
            copy(locale, "skillPrompts.pipeline.workAnalyzerResult", {
              result: input.analysisResult,
            }) +
            researchBlock,
        },
      ],
      options: { provider: input.provider, temperature: input.temperature },
      personaId: input.personaId ?? null,
      jobId: input.jobId ?? null,
    });

    const document = await invokePipeline({
      userId: input.userId,
      providerName: input.provider,
      messages: [
        { role: "system", content: builderPrompt },
        {
          role: "user",
          content:
            copy(locale, "skillPrompts.pipeline.workAnalyzerName", { name: fencedName(input.name, locale) }) +
            "\n\n" +
            copy(locale, "skillPrompts.pipeline.workBuilderResult", { analysis }) +
            researchBlock,
        },
      ],
      options: { provider: input.provider, temperature: input.temperature },
      personaId: input.personaId ?? null,
      jobId: input.jobId ?? null,
    });

    return { analysis: analysis || "", document: document || "" };
  } catch (e) {
    console.warn("[SkillEngine] Work dimension failed (non-critical):", e);
    return null;
  }
}

/**
 * The merge stage: folds the work dimension and the persona dimension into
 * one document.
 *
 * This is a different job from the structurer, which normalises a document
 * into the canonical JSON contract: the merger is about reconciling two
 * sources that may disagree, and it leaves the conflicts visible.
 */
async function runMerger(input: {
  characterFamily: CharacterFamily;
  profile: string | null;
  name: string;
  personaDocument: string;
  workDocument: string;
  /** Whose material this is — and whose key it goes to. */
  userId: number;
  provider?: string;
  /** The extraction stages run at a lower temperature than the default. */
  temperature?: number;
  locale?: Locale;
  personaId?: number | null;
  jobId?: number | null;
}): Promise<string> {
  const locale = input.locale ?? "zh";
  try {
    const prompt = loadPrompt(input.characterFamily, "merger", input.profile);
    const merged = await invokePipeline({
      userId: input.userId,
      providerName: input.provider,
      messages: [
        { role: "system", content: prompt },
        {
          role: "user",
          content:
            copy(locale, "skillPrompts.pipeline.mergerName", { name: fencedName(input.name, locale) }) + "\n\n" +
            `=== persona.md ===\n${input.personaDocument}\n\n` +
            `=== work.md ===\n${input.workDocument}`,
        },
      ],
      options: { provider: input.provider, temperature: input.temperature },
      personaId: input.personaId ?? null,
      jobId: input.jobId ?? null,
    });
    return (merged || "").trim();
  } catch (e) {
    console.warn("[SkillEngine] Merge stage failed (non-critical):", e);
    return "";
  }
}

/**
 * The mining stage: finds the smallest contrasts in the records and asks
 * the model what they mean.
 *
 * It runs after the persona has been assembled, because a rule is only
 * worth mining when there is a person to attach it to. It changes nothing
 * else about the persona: the rules are added to the contract and every
 * other field is left exactly as the structurer wrote it.
 *
 * Only the persona's own words are read. The rules are about how *she*
 * discriminates, so a contrast between her messages and the user's says
 * nothing about her — unless the records do not say whose the words are,
 * in which case the whole transcript is offered and the model is left to
 * quote what it can source.
 */
function coerceTimestamp(
  value: Date | string | null | undefined,
  timeZone?: string | null,
): Date | null {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
  if (typeof value !== "string" || !value.trim()) return null;
  const trimmed = value.trim();
  const wall = parseExportTime(trimmed, timeZone);
  if (wall) return wall;
  // An absolute instant. A zoneless string must not fall through to
  // `new Date`, which would read it in the process zone.
  if (/[zZ]|[+-]\d{2}:?\d{2}$/.test(trimmed)) {
    const parsed = new Date(trimmed);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
  }
  return null;
}

function asMeta(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

/**
 * A helper on the db module, when the test mock actually exported it.
 *
 * Vitest's module mock throws if a name was not in the factory. The
 * pipeline has to keep running on the old mocks that never heard of
 * the record iterator.
 */
function dbFn(name: string): ((...args: never[]) => unknown) | undefined {
  try {
    const value = (db as Record<string, unknown>)[name];
    return typeof value === "function" ? (value as (...args: never[]) => unknown) : undefined;
  } catch {
    return undefined;
  }
}

function toRecordLine(row: {
  id: number;
  role: string;
  content: string;
  timestamp?: Date | string | null;
  kind?: string | null;
  speaker?: string | null;
  meta?: unknown;
  act?: string | null;
  actSource?: string | null;
  emotion?: string | null;
  emotionSource?: string | null;
}): RecordLine | null {
  if (row.role !== "user" && row.role !== "assistant" && row.role !== "other") {
    return null;
  }
  const timestamp =
    row.timestamp instanceof Date
      ? row.timestamp
      : row.timestamp
        ? new Date(row.timestamp)
        : null;
  return {
    id: row.id,
    role: row.role,
    content: row.content,
    timestamp: timestamp && !Number.isNaN(timestamp.getTime()) ? timestamp : null,
    kind: row.kind,
    speaker: row.speaker,
    meta: asMeta(row.meta),
    act: row.act ?? null,
    actSource: row.actSource ?? null,
    emotion: row.emotion ?? null,
    emotionSource: row.emotionSource ?? null,
  };
}

async function loadPipelineRecords(input: PipelineInput): Promise<RecordLine[]> {
  if (input.records && input.records.length > 0) {
    return input.records
      .map((row) => toRecordLine(row))
      .filter((row): row is RecordLine => Boolean(row));
  }
  const iterate = dbFn("iterateRecords") as
    | ((personaId: number, userId: number) => AsyncIterable<unknown>)
    | undefined;
  if (!iterate) return [];
  const rows: RecordLine[] = [];
  for await (const row of iterate(input.personaId, input.userId)) {
    const line = toRecordLine(row as Parameters<typeof toRecordLine>[0]);
    if (line) rows.push(line);
  }
  return rows;
}

/**
 * The public register, read separately (B7.12).
 *
 * A public post is not something said in a one-to-one conversation,
 * but it is still something they said. It becomes a fact card with
 * `source: "moments"` and never enters the private analysis.
 */
async function loadPublicPipelineRecords(input: PipelineInput): Promise<RecordLine[]> {
  const iterate = dbFn("iterateRecords") as
    | ((
        personaId: number,
        userId: number,
        options?: { register?: string },
      ) => AsyncIterable<unknown>)
    | undefined;
  if (!iterate) return [];
  try {
    const rows: RecordLine[] = [];
    for await (const row of iterate(input.personaId, input.userId, { register: "public" })) {
      const line = toRecordLine(row as Parameters<typeof toRecordLine>[0]);
      if (line) rows.push(line);
    }
    return rows;
  } catch {
    return [];
  }
}

/**
 * The written register, read separately (C1.8).
 *
 * Letters, diaries and articles are read for what they *say* — facts,
 * people, likes, the words they use — and never for how they chat. They
 * do not enter the private transcript, the tone measurements, the acts or
 * the exemplars; they get their own factual extraction and join the
 * content miners.
 */
async function loadWrittenPipelineRecords(input: PipelineInput): Promise<RecordLine[]> {
  const iterate = dbFn("iterateRecords") as
    | ((
        personaId: number,
        userId: number,
        options?: { register?: string },
      ) => AsyncIterable<unknown>)
    | undefined;
  if (!iterate) return [];
  try {
    const rows: RecordLine[] = [];
    for await (const row of iterate(input.personaId, input.userId, { register: "written" })) {
      const line = toRecordLine(row as Parameters<typeof toRecordLine>[0]);
      if (line) rows.push(line);
    }
    return rows;
  } catch {
    return [];
  }
}

type TranscriptRow = {
  id: number;
  role: string;
  content: string;
  timestamp: Date | null;
  kind?: string | null;
  speaker?: string | null;
  act?: string | null;
  actSource?: string | null;
  emotion?: string | null;
};

function transcriptRowsFrom(
  input: PipelineInput,
  loaded: RecordLine[] = [],
): TranscriptRow[] {
  const rows = loaded.length > 0 ? loaded : input.records ?? [];
  if (rows.length > 0) {
    return rows
      .filter((row) => (row.role === "user" || row.role === "assistant") && isTextRecord(row))
      .map((row) => ({
        id: row.id,
        role: row.role,
        content: row.content,
        timestamp: coerceTimestamp(row.timestamp, input.timeZone),
        kind: row.kind,
        speaker: "speaker" in row ? row.speaker : undefined,
        act: "act" in row ? row.act : undefined,
        actSource: "actSource" in row ? row.actSource : undefined,
        emotion: "emotion" in row ? row.emotion : undefined,
      }));
  }
  return toMinerRows(
    parseTranscriptMessages(input.chatContent, { personaName: input.name }),
    input.name,
  ).map((row, index) => ({
    id: index + 1,
    role: row.role,
    content: row.content,
    timestamp: coerceTimestamp(row.timestamp, input.timeZone),
    kind: "text",
  }));
}

async function runMicroRuleStage(input: {
  messages: Array<{ role: string; content: string; timestamp?: Date | string | null }>;
  userId: number;
  /** The persona and the job this run's model calls are recorded under (C8.9). */
  personaId: number;
  jobId?: number | null;
  provider?: string;
  mode: DistillationMode;
  temperature?: number;
  locale?: Locale;
  onProgress?: (message: string) => void;
}): Promise<MicroRule[]> {
  const locale = input.locale ?? "zh";
  try {
    const known = input.messages.some((message) => message.role === "assistant");
    const pairs = findContrastPairs(input.messages, {
      role: known ? "assistant" : undefined,
      // The presets promise how much of the material a run reads, and the
      // mining reads the same records: the deep preset mines more pairs
      // than the quick one.
      limit: MICRO_RULE_PAIR_BUDGET[input.mode] ?? 12,
    });
    if (!pairs.length) return [];

    return await mineMicroRules({
      pairs,
      userId: input.userId,
      personaId: input.personaId,
      jobId: input.jobId ?? null,
      providerName: input.provider,
      locale,
      temperature: input.temperature,
      onProgress: input.onProgress,
    });
  } catch (e) {
    console.warn("[SkillEngine] Micro rule mining failed (non-critical):", e);
    return [];
  }
}

/**
 * How a failed run is retried.
 *
 * The pauses exist to get past a rate limit rather than to hammer it, so
 * they grow with the attempt number.
 */
export const pipelineRetryPolicy: {
  maxAttempts: number;
  delaysMs: number[];
} = {
  maxAttempts: 3,
  delaysMs: [1000, 2000],
};

/**
 * Runs the full distillation pipeline for a persona.
 *
 * Never throws: failures are recorded on the persona and the skill job so the
 * UI can surface them, but the caller is not left with an unhandled rejection.
 *
 * A failed attempt is retried: the stages call a model, and a model call can
 * fail for reasons that have nothing to do with the material — a timeout, a
 * rate limit, a provider that was briefly unavailable. The retry count is
 * kept on the job so the UI can show that a run had to be repeated.
 */
export async function runSkillPipeline(input: PipelineInput): Promise<void> {
  const maxAttempts = pipelineRetryPolicy.maxAttempts;

  /**
   * The job row is created once, before the first attempt.
   *
   * It used to be created inside the attempt, so a run that was retried
   * left one row per attempt behind: the earlier rows stayed in the
   * non-terminal stage "intake" with a "retrying" message on them, for
   * ever. And the retry count was written to the last row, which nothing
   * read.
   */
  const jobId = await createPipelineJob(input);
  if (jobId) {
    // The persona points at the job straight away, so the interface
    // polls the run that is happening — not the one before it.
    await db
      .updatePersona(input.personaId, input.userId, { skillJobId: jobId })
      .catch((e) => console.warn("[SkillEngine] Could not link the job:", e));
  }

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      await runSkillPipelineOnce(input, attempt, maxAttempts, jobId);
      return;
    } catch (error) {
      console.error(
        `[SkillEngine] Pipeline attempt ${attempt}/${maxAttempts} failed:`,
        error,
      );
      if (jobId) {
        // The retry count is on the one row, so it can be counted.
        await db
          .updateSkillJob(jobId, input.userId, { retryCount: attempt })
          .catch((e) => console.warn("[SkillEngine] Job update failed:", e));
      }
      if (attempt >= maxAttempts) return;

      // A short pause before the next attempt — an immediate retry would
      // hit the same rate limit.
      const delay = pipelineRetryPolicy.delaysMs[attempt - 1] ?? 1000;
      if (delay > 0) {
        await new Promise((resolve) => setTimeout(resolve, delay));
      }
    }
  }
}

/**
 * The job row for a run.
 *
 * It is created once, whatever happens to the run.
 */
async function createPipelineJob(input: PipelineInput): Promise<number> {
  const preset = getDistillationPreset(input.mode);
  const characterFamily: CharacterFamily = input.mode
    ? preset.characterFamily
    : input.characterFamily;
  const requestedProfile = input.mode ? preset.researchProfile : input.researchProfile;
  const resolution = resolveCelebrityProfile(characterFamily, requestedProfile);
  const effectiveProfile = resolution.profile;

  // What the job row records about the run: the research profile and the
  // preset, if there were any. Nothing at all stays NULL, as it was.
  const jobMeta: Record<string, unknown> = {
    ...(input.intakeMeta ?? {}),
    ...(effectiveProfile ? { researchProfile: effectiveProfile } : {}),
    ...(input.mode ? { distillationMode: preset.id } : {}),
  };

  return db.createSkillJob({
    personaId: input.personaId,
    userId: input.userId,
    characterFamily,
    // The profile is stored on the job row so it can be read back without
    // digging through `inputMeta`, and so the UI can show which research
    // profile a run used.
    researchProfile: effectiveProfile ?? null,
    pipelineStage: "intake",
    inputMeta: Object.keys(jobMeta).length > 0 ? jobMeta : null,
  }).catch((e) => {
    console.error("[SkillEngine] Failed to create skill job:", e);
    return 0;
  });
}

/** Runs the pipeline once. Throws when it fails, so the caller can retry. */
async function runSkillPipelineOnce(
  input: PipelineInput,
  attempt: number,
  maxAttempts: number,
  /** The job row, created once for the whole run. */
  jobId: number,
): Promise<void> {
  const { personaId, userId, name, chatContent } = input;
  // Chinese is the default: it is what the app has always said, and a
  // caller that does not name a locale keeps the historical behaviour.
  const locale = input.locale ?? "zh";

  // The preset decides the family, the research profile and the three depth
  // knobs. When the caller named one, it wins over the family and the
  // profile that were passed alongside it; when it did not, the run keeps
  // the family and the profile it was given and takes the depth knobs from
  // the standard preset — which is what the app always used.
  const preset: DistillationPreset = getDistillationPreset(input.mode);
  const characterFamily: CharacterFamily = input.mode
    ? preset.characterFamily
    : input.characterFamily;
  const requestedProfile = input.mode ? preset.researchProfile : input.researchProfile;

  // The research profile only applies to the celebrity family, and only a
  // profile that declares the complete research flow unlocks the extra stages.
  const resolution = resolveCelebrityProfile(characterFamily, requestedProfile);
  const effectiveProfile = resolution.profile;

  // What the job row records about the run: the research profile and the
  // preset, if there were any. Nothing at all stays NULL, as it was.
  const jobMeta: Record<string, unknown> = {
    ...(input.intakeMeta ?? {}),
    ...(effectiveProfile ? { researchProfile: effectiveProfile } : {}),
    ...(input.mode ? { distillationMode: preset.id } : {}),
  };

  const setPersonaProgress = (analysisProgress: number, analysisMessage: string) =>
    db
      .updatePersona(personaId, userId, { analysisProgress, analysisMessage })
      .catch((e) => console.warn("[SkillEngine] Progress update failed:", e));

  /** Job tracking is best-effort: if the job row could not be created, skip it. */
  const setJobStage = (stage: Parameters<typeof db.updateSkillJob>[2], jobId: number) =>
    jobId
      ? db.updateSkillJob(jobId, userId, stage).catch((e) => console.warn("[SkillEngine] Job update failed:", e))
      : Promise.resolve();

  // The celebrity research flow claims the first slice of the progress bar.
  const stageProgress = resolution.hasResearchStages
    ? {
        intake: 40,
        analyzing_persona: 55,
        building: 70,
        analyzing_work: 78,
        merging: 84,
        structuring: 92,
      }
    : {
        intake: 8,
        analyzing_persona: 18,
        building: 45,
        analyzing_work: 58,
        merging: 68,
        structuring: 78,
      };

  const slug = skillSlug(name, personaId);
  const baseDir = skillBaseDir(characterFamily);
  const skillDir = path.join(baseDir, slug);

  try {
    const recordLines = await loadPipelineRecords(input);
    const publicRecordLines = await loadPublicPipelineRecords(input);
    const writtenRecordLines = await loadWrittenPipelineRecords(input);

    // ── Celebrity research (researching → auditing → synthesizing → validating)
    let research: CelebrityResearchResult | null = null;
    if (resolution.hasResearchStages && effectiveProfile) {
      fs.mkdirSync(skillDir, { recursive: true });
      try {
        research = await runCelebrityResearch({
          personaId,
          userId,
          name,
          profile: effectiveProfile,
          skillDir,
          sourceMaterial: buildResearchMaterial(chatContent, input.intakeMeta),
          provider: input.provider,
          locale,
          onStage: async (stage, progress, message) => {
            await setJobStage(
              {
                pipelineStage: researchStage(stage),
                stageProgress: progress,
                stageMessage: message,
              },
              jobId,
            );
            await setPersonaProgress(progress, message);
          },
        });
      } catch (e) {
        // The research is evidence, not a precondition: without it the persona
        // stages still run, they just have less material.
        console.warn("[SkillEngine] Celebrity research failed (non-critical):", e);
      }
    }

    // ── Stage 0: intake ─────────────────────────────────────────────────────
    // Takes stock of the material and names what is missing, so the user can
    // be told what else to upload.
    let intakeNotes = "";
    // With no material at all the run is really still *collecting* — the
    // stage id has to say so, otherwise a consumer cannot tell "we are
    // waiting for the chat logs" from "we are reading them".
    const hasMaterial =
      chatContent.trim().length > 0 ||
      (input.imageUrls?.length ?? 0) > 0 ||
      (input.videoFrames?.length ?? 0) > 0 ||
      recordLines.length > 0 ||
      writtenRecordLines.length > 0;
    const intakeMessage = hasMaterial
      ? copy(locale, "skill.takingStock")
      : copy(locale, "skill.waitingMaterial");
    await setJobStage(
      {
        pipelineStage: hasMaterial ? "intake" : "collecting",
        stageProgress: stageProgress.intake,
        stageMessage: intakeMessage,
      },
      jobId,
    );
    await setPersonaProgress(stageProgress.intake, intakeMessage);

    intakeNotes = await runIntakeStage({
      characterFamily,
      profile: effectiveProfile,
      name,
      chatContent,
      imageCount: input.imageUrls?.length ?? 0,
      userId,
      provider: input.provider,
      locale,
      personaId,
      jobId,
    });

    if (intakeNotes && jobId) {
      /**
       * The notes are added to what the row already had.
       *
       * The write replaced the whole blob — so the preset the run used
       * was dropped the moment the intake notes were stored. The run's
       * own metadata was the first thing to go.
       */
      const existing = await db
        .getSkillJobById(jobId, userId)
        .catch(() => undefined);
      await db
        .updateSkillJob(jobId, userId, {
          inputMeta: {
            ...((existing?.inputMeta as Record<string, unknown> | null) ?? {}),
            ...(input.intakeMeta ?? {}),
            ...(effectiveProfile ? { researchProfile: effectiveProfile } : {}),
            intake: intakeNotes.slice(0, 8000),
          },
        })
        .catch((e) => console.warn("[SkillEngine] Failed to store the intake notes:", e));
    }

    // ── Stage 1: analyze ────────────────────────────────────────────────────
    await setJobStage(
      {
        pipelineStage: "analyzing_persona",
        stageProgress: stageProgress.analyzing_persona,
        stageMessage: copy(locale, "skill.analyzingPersona"),
      },
      jobId,
    );
    await setPersonaProgress(stageProgress.analyzing_persona, copy(locale, "skill.analyzingPersona"));

    const invokeForDistill = (messages: LLMMessage[], extra?: LLMOptions) =>
      invokePipeline({
        userId,
        providerName: input.provider,
        messages,
        options: {
          provider: input.provider,
          temperature: preset.analysisTemperature,
          ...extra,
        },
        // Every extraction call belongs to this run (C8.9).
        personaId,
        jobId,
      });

    let analysisResult = "";
    let usedChunkedAnalysis = false;
    const recordChunks = recordLines.length > 0
      ? chunkRecords(recordLines, {
          locale,
          timeZone: input.timeZone,
          themName: name,
        })
      : [];
    const publicRecordChunks = publicRecordLines.length > 0
      ? chunkRecords(publicRecordLines, {
          locale,
          timeZone: input.timeZone,
          themName: name,
        })
      : [];
    const writtenRecordChunks = writtenRecordLines.length > 0
      ? chunkRecords(writtenRecordLines, {
          locale,
          timeZone: input.timeZone,
          themName: name,
        })
      : [];
    /**
     * A persona whose only material is written (C1.8).
     *
     * There is no conversation to analyse, so the analysis reads the
     * written pieces for content and is told not to guess at a chat
     * voice. The voice fields are replaced with honest words after the
     * model answers, below.
     */
    const writtenOnlyMaterial =
      recordLines.length === 0
      && writtenRecordLines.length > 0
      && chatContent.trim().length === 0
      && (input.imageUrls?.length ?? 0) === 0
      && (input.videoFrames?.length ?? 0) === 0;
    try {
      if (recordLines.length >= MIN_RECORDS_FOR_CHUNKED) {
        usedChunkedAnalysis = true;
        const chunks = recordChunks;
        const cards = await mapObservationCards({
          chunks,
          personaId,
          userId,
          name,
          locale,
          timeZone: input.timeZone,
          themName: name,
          mode: input.mode,
          invoke: invokeForDistill,
          onProgress: (message) => {
            void setPersonaProgress(stageProgress.analyzing_persona, message);
          },
        });
        analysisResult = await reduceObservationCards({
          cards,
          chunks,
          name,
          locale,
          timeZone: input.timeZone,
          invoke: invokeForDistill,
        });
      } else {
        const analyzerPrompt = loadPrompt(characterFamily, "persona_analyzer", effectiveProfile);
        const chatSample = chatContent.slice(0, preset.chatSampleLimit);
        /**
         * The start of the records, when the history is short (B1.1).
         *
         * Below two hundred rows the block map never runs, and the one
         * analyser call read `chatContent` alone. The upload entry point
         * no longer puts the record table into `chatContent`, so a
         * persona imported through the wizard or the CLI — the normal
         * way to get 1–199 rows — was analysed from nothing. This is the
         * same stretch of conversation the older transcript path read:
         * the beginning, capped by the preset.
         */
        const recordsSample = recordChunks.length > 0
          ? renderChunkBody(recordChunks[0], {
              locale,
              timeZone: input.timeZone,
              themName: name,
            }).slice(0, preset.chatSampleLimit)
          : "";
        const chatBlock = writtenOnlyMaterial
          ? [
              copy(locale, "skillPrompts.pipeline.writtenOnlyAnalysis", { name }),
              ...writtenRecordChunks.map((chunk) =>
                renderChunkForModel(chunk, {
                  locale,
                  timeZone: input.timeZone,
                  themName: name,
                }),
              ),
            ].join("\n\n")
          : recordsSample || chatSample || copy(locale, "skillPrompts.pipeline.noChatBlock");
        const analysisMaterial = research
          ? [
              chatBlock,
              copy(locale, "skill.researchNote", {
                notes: research.digest.slice(0, MAX_RESEARCH_SAMPLE),
              }),
            ].join("\n\n")
          : chatBlock;
        analysisResult = await invokeForDistill([
          { role: "system", content: analyzerPrompt },
          {
            role: "user",
            content:
              copy(locale, "skillPrompts.pipeline.analyzerName", { name: fencedName(name, locale) }) +
              "\n\n" +
              copy(locale, "skillPrompts.pipeline.analyzerMaterial", {
                // The material is fenced: it is the user's own chat log,
                // and it can say anything.
                material: asMaterial(analysisMaterial, locale),
              }),
          },
        ]);
      }
    } catch (error) {
      /**
       * Too many blocks failed. That is the run, not a blip.
       *
       * Retrying the whole pipeline would pay for the same blocks
       * again and still fail the same way. The persona is marked
       * broken once, with the reason the map stage already wrote.
       */
      if (error instanceof DistillationMapFailed) {
        await setJobStage(
          {
            pipelineStage: "error",
            stageMessage: error.message,
          },
          jobId,
        );
        await db.updatePersona(personaId, userId, {
          analysisStatus: "error",
          analysisMessage: error.message,
        });
        return;
      }
      throw error;
    }

    const harmReport = await confirmHarmFromRecords({
      records: recordLines,
      locale,
      invoke: invokeForDistill,
    });

    // ── Stage 2: build ─────────────────────────────────────────────────────
    await setJobStage(
      {
        pipelineStage: "building",
        stageProgress: stageProgress.building,
        stageMessage: copy(locale, "skill.buildingPortrait"),
      },
      jobId,
    );
    await setPersonaProgress(stageProgress.building, copy(locale, "skill.buildingPortrait"));

    const builderPrompt = loadPrompt(characterFamily, "persona_builder", effectiveProfile);
    const builderMaterial = asMaterial(
      research
        ? [
            copy(locale, "skillPrompts.pipeline.builderAnalysis", { result: analysisResult }),
            copy(locale, "skillPrompts.pipeline.builderResearchNotes", {
              notes: research.digest.slice(0, MAX_RESEARCH_SAMPLE),
            }),
          ].join("\n\n")
        : copy(locale, "skillPrompts.pipeline.builderAnalysis", { result: analysisResult }),
      locale,
    );
    const builtPersona = await invokePipeline({
      userId,
      providerName: input.provider,
      messages: [
        { role: "system", content: builderPrompt },
        {
          role: "user",
          content:
            copy(locale, "skillPrompts.pipeline.builderName", { name: fencedName(name, locale) }) +
            "\n\n" +
            (usedChunkedAnalysis ? `${copy(locale, "distill.builderNowPeriod")}\n\n` : "") +
            builderMaterial,
        },
      ],
      options: { provider: input.provider, temperature: preset.analysisTemperature },
      personaId,
      jobId,
    });

    // ── Stage 2b: the work dimension ───────────────────────────────────────
    // Only for the families that have a professional side. A relationship
    // persona skips it, and with it the merge that depends on it.
    let workDocument: string | null = null;
    if (WORK_DIMENSION_FAMILIES.includes(characterFamily)) {
      await setJobStage(
        {
          pipelineStage: "analyzing_work",
          stageProgress: stageProgress.analyzing_work,
          stageMessage: copy(locale, "skill.analyzingWork"),
        },
        jobId,
      );
      await setPersonaProgress(stageProgress.analyzing_work, copy(locale, "skill.analyzingWork"));

      const work = await runWorkDimension({
        characterFamily,
        profile: effectiveProfile,
        name,
        analysisResult,
        research,
        userId,
        provider: input.provider,
        temperature: preset.analysisTemperature,
        locale,
        personaId,
        jobId,
      });
      workDocument = work?.document?.trim() || null;
    }

    // ── Stage 3: merge the work and persona dimensions ──────────────────────
    // `builtPersona` is the layered persona document the builder produced; the
    // merge reconciles it with the work document rather than restructuring
    // either one.
    let mergedPersonaDocument: string | null = null;
    if (workDocument) {
      await setJobStage(
        {
          pipelineStage: "merging",
          stageProgress: stageProgress.merging,
          stageMessage: copy(locale, "skill.mergingDimensions"),
        },
        jobId,
      );
      await setPersonaProgress(stageProgress.merging, copy(locale, "skill.mergingDimensions"));

      mergedPersonaDocument =
        (await runMerger({
          characterFamily,
          profile: effectiveProfile,
          name,
          userId,
          personaDocument: builtPersona,
          workDocument,
          provider: input.provider,
          temperature: preset.analysisTemperature,
          locale,
          personaId,
          jobId,
        })) || null;
    }

    // ── Stage 4: structure into the canonical contract ─────────────────────
    await setJobStage(
      {
        // Its own stage id: the merge step and the structurer step are
        // different, and a consumer of `pipeline_stage` has to be able to
        // tell them apart.
        pipelineStage: "structuring",
        stageProgress: stageProgress.structuring,
        stageMessage: copy(locale, "skill.integrating"),
      },
      jobId,
    );
    await setPersonaProgress(stageProgress.structuring, copy(locale, "skill.integrating"));

    /**
     * The words said in the videos (B7.10).
     *
     * They are material, not instruction, and they are fenced. The
     * structurer reads them even when the analysis went through the
     * chunked path, which reads the record table and not `chatContent`.
     */
    analysisResult = appendVideoMaterial(
      analysisResult,
      {
        transcripts: input.videoTranscripts ?? [],
        skipped: input.videoSkipped ?? 0,
      },
      locale,
    );

    const structurerPrompt = loadPrompt(characterFamily, "structurer", effectiveProfile);
    const structuredRaw = await invokePipeline({
      userId,
      providerName: input.provider,
      messages: [
        { role: "system", content: structurerPrompt },
        {
          role: "user",
          content:
            copy(locale, "skillPrompts.pipeline.structurerName", { name: fencedName(name, locale) }) +
            "\n\n" +
            copy(locale, "skillPrompts.pipeline.structurerAnalysis", {
              analysis: analysisResult,
            }) +
            "\n\n" +
            copy(locale, "skillPrompts.pipeline.structurerPortrait", {
              portrait: mergedPersonaDocument || builtPersona,
            }),
        },
      ],
      options: { provider: input.provider, temperature: preset.analysisTemperature },
      personaId,
      jobId,
    });

    const parsed = extractJsonObject(structuredRaw);

    // ── Stage 4: enrich with photo memories ────────────────────────────────
    const imageNote = await describeImages(
      name,
      input.imageUrls ?? [],
      input.provider,
      preset.maxImages,
      locale,
      userId,
      personaId,
      jobId,
    );
    /**
     * Video frames have their own budget (B7.10): four videos, three
     * frames each. They do not take seats from the photos.
     */
    const videoNote = await describeImages(
      name,
      input.videoFrames ?? [],
      input.provider,
      12,
      locale,
      userId,
      personaId,
      jobId,
    );
    /**
     * The public voice (B7.12): a separate description, from the public
     * register, never mixed into the one-to-one prompt.
     */
    const publicVoice = await distillPublicVoice({
      personaId,
      userId,
      name,
      locale,
      invoke: invokeForDistill,
    }).catch((error) => {
      console.warn("[SkillEngine] The public voice could not be distilled:", error);
      return null;
    });
    const baseData = normalizePersonaData(parsed, { name, locale });
    const memoryParts = [baseData.memories];
    if (imageNote) {
      memoryParts.push(`${copy(locale, "skillPrompts.pipeline.photoMemories")}${imageNote}`);
    }
    if (videoNote) {
      memoryParts.push(`${copy(locale, "skillPrompts.pipeline.videoFrameMemories")}${videoNote}`);
    }
    const enrichedData: PersonaData = {
      ...baseData,
      memories: memoryParts.filter((part) => part.trim().length > 0).join("\n\n").trim(),
      ...(publicVoice ? { publicVoice } : {}),
      ...(harmReport ? { harmReport } : {}),
    };
    if (writtenOnlyMaterial) {
      /**
       * No chat voice is invented from written pieces.
       *
       * The model was asked for content only; these fields are where a
       * model would reach for a voice anyway. A letter says what someone
       * cares about, not how they greet you at midnight — so they say so.
       */
      enrichedData.speakingStyle = copy(locale, "labels.persona.writtenSpeakingStyle");
      enrichedData.catchphrases = [];
      enrichedData.attachmentStyle = copy(locale, "labels.persona.unknown");
      enrichedData.loveLanguage = copy(locale, "labels.persona.unknown");
      enrichedData.conflictStyle = copy(locale, "labels.persona.unknown");
    }

    // ── Stage 4b: mine the discriminative rules ─────────────────────────────
    // The rules are read off the records and written into the contract; the
    // persona itself is left exactly as the structurer wrote it.
    await setJobStage(
      {
        pipelineStage: "structuring",
        stageProgress: stageProgress.structuring,
        stageMessage: copy(locale, "labels.microRules.mining"),
      },
      jobId,
    );
    await setPersonaProgress(
      stageProgress.structuring,
      copy(locale, "labels.microRules.mining"),
    );

    const transcriptRows = transcriptRowsFrom(input, recordLines);
    /**
     * What the content miners read.
     *
     * The written rows are facts about the person — what they care about,
     * who they mention, the words they use — so they join the content
     * miners. The tone miners above and below keep reading only the
     * private transcript.
     */
    const writtenTranscriptRows = writtenRecordLines.length > 0
      ? transcriptRowsFrom(input, writtenRecordLines)
      : [];
    const contentRows =
      writtenTranscriptRows.length > 0
        ? [...transcriptRows, ...writtenTranscriptRows]
        : transcriptRows;

    let microRules =
      input.mineRules === false
        ? []
        : await runMicroRuleStage({
            messages: transcriptRows,
            userId,
            personaId,
            jobId,
            provider: input.provider,
            mode: preset.id,
            temperature: preset.analysisTemperature,
            locale,
            onProgress: (message) => {
              void setPersonaProgress(stageProgress.structuring, message);
            },
          });

    await setPersonaProgress(
      stageProgress.structuring,
      microRules.length
        ? copy(locale, "labels.microRules.mined", { count: microRules.length })
        : copy(locale, "labels.microRules.minedNone"),
    );

    const minedSuppressions = [
      ...mineSuppressions({ messages: transcriptRows, locale }),
      ...mineForgetStyles({ messages: transcriptRows, locale }),
      ...mineMultiPoint({ messages: transcriptRows, locale }),
      ...mineKnowledgeBoundary(recordLines.length ? recordLines : transcriptRows, { locale }),
    ];
    const minedLifeEvents = [
      ...mineOpenLoops({ messages: transcriptRows }),
      ...mineRoutines(transcriptRows, input.personaTimeZone ?? input.timeZone, {
        locale,
      }),
    ];
    /**
     * Labelling writes back to `collected_messages`, which only exists
     * on the records path. The upload-only path keeps its old profile
     * (see `legacy` below): it has no rows to label.
     */
    if (recordLines.length > 0) {
      await labelActsForRecords({
        personaId,
        userId,
        mode: preset.id,
        locale,
        timeZone: input.timeZone,
        records: transcriptRows,
        write: true,
        invoke: invokeForDistill,
      }).catch((e) =>
        console.warn("[SkillEngine] The acts could not be labelled:", e.message),
      );
      await labelEmotionsForRecords({
        personaId,
        userId,
        mode: preset.id,
        locale,
        timeZone: input.timeZone,
        records: transcriptRows,
        write: true,
        invoke: invokeForDistill,
      }).catch((e) =>
        console.warn("[SkillEngine] The emotions could not be labelled:", e.message),
      );
    }
    /**
     * The user's decision survives a re-run, so the measurement has to
     * read it too (C10.1).
     *
     * `confirmHarmFromRecords` always answers with `pending`: on a re-run
     * the user may long since have chosen keep, and the manual's rule is
     * that keep filters nothing. Measuring with this run's pending report
     * alone would filter the very lines the user asked to keep. The merge
     * below is the same one the persona write does before it saves, so
     * what this run measures and what the persona holds agree.
     */
    const storedHarmReport = await (async () => {
      try {
        const persona = await db.getPersonaById(personaId, userId);
        return normalizeHarmReport(
          (persona?.personaData as Partial<PersonaData> | null | undefined)?.harmReport,
        );
      } catch {
        // A persona that cannot be read is a persona whose decision is
        // unknown. The run still measures; this run's report stands.
        return null;
      }
    })();
    const measuredHarmReport = mergeHarmDecision(harmReport, storedHarmReport);
    if (input.mineRules !== false) {
      microRules = [
        ...microRules,
        ...stateRulesFromTranscript(transcriptRows, {
          locale,
          name: input.name,
          nickname: enrichedData.nickname,
          timeZone: input.timeZone,
        }),
      ];
      await setPersonaProgress(
        stageProgress.structuring,
        microRules.length
          ? copy(locale, "labels.microRules.mined", { count: microRules.length })
          : copy(locale, "labels.microRules.minedNone"),
      );
    }
    const minedActProfile = await buildActProfile({
      messages: transcriptRows,
      userId,
      locale,
      timezone: input.timeZone,
      relationshipPhase: enrichedData.relationshipPhase,
      legacy: recordLines.length === 0,
    }).catch(() => null);
    const exchanges = exchangesFromRecords(
      transcriptRows.map((row) => ({
        role: row.role,
        content: row.content,
        timestamp: row.timestamp instanceof Date ? row.timestamp : row.timestamp ? new Date(row.timestamp) : null,
      })),
    );
    const minedOpeningProfile = buildOpeningProfile({
      messages: transcriptRows,
      exchangesCounted: exchanges.length,
      spokeFirstCount: exchanges.filter((item) => item.personaSpokeFirst).length,
    });
    const minedPeriods = minePeriods({
      messages: transcriptRows.map((row) => ({
        role: row.role,
        content: row.content,
        timestamp: row.timestamp,
      })),
      locale,
    });

    /**
     * The facts in the upload become memories.
     *
     * The distillation wrote the persona's personality and its rules —
     * and the individual facts (the birthday, the anniversary, the
     * place they went) stayed in the upload. So the memory panel was
     * empty after the very upload the person did to fill it, and the
     * anchors and the pinning had nothing to work with.
     *
     * The extraction reads the transcript itself, so it is the same
     * reading the persona is built from.
     */
    if (recordChunks.length > 0) {
      await extractFactsFromRecords({
        chunks: recordChunks,
        rows: recordLines,
        personaId,
        userId,
        name,
        locale,
        timeZone: input.timeZone,
        themName: name,
        mode: input.mode,
        invoke: invokeForDistill,
        onProgress: (message) => {
          void setPersonaProgress(stageProgress.analyzing_persona, message);
        },
      }).catch((e) =>
        console.warn("[SkillEngine] The facts could not be extracted from the records:", e.message),
      );
    } else if (chatContent.trim()) {
      const transcript = parseTranscriptMessages(chatContent, { personaName: name });
      const uploaded = transcript
        .filter((m) => m.content.trim())
        .slice(0, MEMORY_EXTRACTION_MESSAGE_LIMIT)
        .map((m, index) => ({
          id: index + 1,
          // The role is optional in the parser's shape — a line with no
          // speaker has none — and the extraction wants a string.
          role: m.role ?? "",
          content: m.content,
          createdAt: new Date(0),
        }));
      if (uploaded.length >= 1) {
        /**
         * The extraction is a bonus, not a step.
         *
         * A persona that cannot be read is a persona whose own decisions
         * are unknown — and the run still finishes. So the extraction
         * never stops the distillation.
         */
        let persona: Awaited<ReturnType<typeof db.getPersonaById>> | undefined;
        try {
          persona = await db.getPersonaById(personaId, userId);
        } catch {
          persona = undefined;
        }
        if (persona) {
          await extractMemories({
            persona,
            userId,
            locale,
            history: uploaded,
          }).catch((e) =>
            console.warn("[SkillEngine] The memories could not be extracted from the upload:", e.message),
          );
        }
      }
    }

    /**
     * The public register contributes facts too (B7.12).
     *
     * These are things they posted for everyone, not things they said
     * to the user. They are read in their own batch and written with
     * `source: "moments"`, so the memory panel can tell the two apart
     * and a one-to-one conversation does not present a post as a
     * private message.
     */
    if (publicRecordChunks.length > 0) {
      await extractFactsFromRecords({
        chunks: publicRecordChunks,
        rows: publicRecordLines,
        personaId,
        userId,
        name,
        locale,
        timeZone: input.timeZone,
        themName: name,
        mode: input.mode,
        source: "moments",
        invoke: invokeForDistill,
        onProgress: (message) => {
          void setPersonaProgress(stageProgress.analyzing_persona, message);
        },
      }).catch((e) =>
        console.warn("[SkillEngine] The facts could not be extracted from the public posts:", e.message),
      );
    }

    /**
     * The written register contributes facts too (C1.8).
     *
     * They are read as what the person wrote, with their own `source`, so
     * the memory panel can tell a letter from a chat line — and the
     * one-to-one prompt never presents one as the other.
     */
    if (writtenRecordChunks.length > 0) {
      await extractFactsFromRecords({
        chunks: writtenRecordChunks,
        rows: writtenRecordLines,
        personaId,
        userId,
        name,
        locale,
        timeZone: input.timeZone,
        themName: name,
        mode: input.mode,
        source: "written",
        invoke: invokeForDistill,
        onProgress: (message) => {
          void setPersonaProgress(stageProgress.analyzing_persona, message);
        },
      }).catch((e) =>
        console.warn("[SkillEngine] The facts could not be extracted from the written pieces:", e.message),
      );
    }

    /**
     * Person cards become a table the user can confirm.
     *
     * Distillation already wrote a card per name. Folding happens
     * here, on the same records the cards came from, so a re-run
     * sees the same people the last run did.
     */
    const minedPeople = await (async (): Promise<Person[]> => {
      const listCards = dbFn("listDistillationCards") as
        | ((personaId: number, userId: number, options?: { kind?: string }) => Promise<PersonCard[]>)
        | undefined;
      if (!listCards) return [];
      try {
        const cards = await listCards(personaId, userId, { kind: "person" });
        /**
         * The persona's own name is not a person in their table: a
         * model card for "阿哲" made the persona a third party in its
         * own life, listed with a relation to the user.
         */
        return aggregatePeople(cards ?? [], contentRows, { excludeNames: [name] });
      } catch (e) {
        console.warn(
          "[SkillEngine] The people could not be aggregated:",
          e instanceof Error ? e.message : e,
        );
        return [];
      }
    })();
    /**
     * The names this run found — people and pets alike (D11, B3.7).
     *
     * The address-history miner and the word miner both have to tell a
     * term used for the user apart from somebody the records mention.
     * The people table is written at the end of this run, so on a first
     * distillation the stored table is still empty at this point; the
     * cards were just folded into `minedPeople`, and those names are
     * handed to both miners here.
     */
    const minedPeopleForms = [
      ...new Set(minedPeople.flatMap((person) => [person.name, ...person.aliases]).filter(Boolean)),
    ];

    /**
     * Per-state pools read the emotion column. Labelling does not
     * change the records-version string, so a profile measured at
     * import would otherwise keep only `any`.
     *
     * It runs here, after the person cards were folded, so the address
     * history can exclude the names this run found (D11) — on the
     * upload-only path there are no cards and nothing changes.
     */
    await measureStyleProfile({
      personaId,
      userId,
      force: true,
      /**
       * The harm decision from this run, before it is stored (C10.1).
       *
       * Without it the first distillation measured the sample pool, the
       * act clusters and the conflict lines from the same hurtful
       * sentences the notice is asking the user about — the report exists
       * only in this run's memory until the persona is written below.
       *
       * A stored `keep` / `soften` / `remove` wins over this run's
       * `pending` decision (merged above): the categories are this run's,
       * the decision is the user's.
       */
      ...(measuredHarmReport ? { personaDataOverride: { harmReport: measuredHarmReport } } : {}),
      addressExcludeForms: minedPeopleForms,
    }).catch((e) =>
      console.warn("[SkillEngine] The style profile could not be remade after labelling:", e.message),
    );

    /**
     * The words only these two use (B3.7).
     *
     * Mined here, after the people cards: a name or a pet is not a
     * private word, and letting the miner see the names this run found
     * keeps them out of the confirm list (and out of the model material).
     */
    const minedLexicon = await mineLexicon({
      personaId,
      userId,
      locale,
      records: contentRows,
      excludeForms: minedPeopleForms,
      invoke: invokeForDistill,
    }).catch((e) => {
      console.warn("[SkillEngine] The lexicon could not be mined:", e.message);
      return [];
    });

    const minedStances = await (async (): Promise<Stance[]> => {
      const listCards = dbFn("listDistillationCards") as
        | ((personaId: number, userId: number, options?: { kind?: string }) => Promise<StanceCard[]>)
        | undefined;
      if (!listCards) return [];
      try {
        const cards = await listCards(personaId, userId, { kind: "stance" });
        return aggregateStances(cards ?? [], contentRows);
      } catch (e) {
        console.warn(
          "[SkillEngine] The stances could not be aggregated:",
          e instanceof Error ? e.message : e,
        );
        return [];
      }
    })();

    /**
     * The read and the write are under the persona's lock.
     *
     * The persona's own fields are one column, so writing them is a
     * read and a write of the whole thing — and every other path that
     * writes them (the correction, the imperfection profile, the
     * rules) takes the same lock.
     *
     * The distillation did not: so a correction typed in the persona
     * editor while the run was going was written, the toast said it
     * was applied, and a minute later the run finished and put the
     * persona back exactly as it was before the correction. The
     * correction log kept the record; the persona did not.
     */
    let personaData: PersonaData = enrichedData;
    await withPersonaDataLock(personaId, async () => {
      const previous = await (async () => {
        try {
          const persona = await db.getPersonaById(personaId, userId);
          return (persona?.personaData as Partial<PersonaData>) || {};
        } catch {
          // A persona that cannot be read is a persona whose own decisions
          // are unknown. The distillation still runs; it just cannot carry
          // anything over.
          return {};
        }
      })();

      /**
       * The persona is read again, right before the write.
       *
       * Between the read above and the write there is a model call — so
       * a correction typed in the persona editor in that window ("she
       * actually says X, not Y") was written, the toast said it was
       * applied, and a minute later the distillation finished and put
       * the persona back exactly as it was before the correction. The
       * correction log kept the record; the persona did not.
       *
       * So the persona is read again, and if it has changed, the user's
       * own words win.
       */
      const changedWhileRunning = await (async () => {
        try {
          const persona = await db.getPersonaById(personaId, userId);
          const latest = (persona?.personaData as Partial<PersonaData>) || {};
          return JSON.stringify(latest) !== JSON.stringify(previous);
        } catch {
          return false;
        }
      })();

      personaData = (changedWhileRunning
        ? {
            ...enrichedData,
            ...(await (async () => {
              try {
                const persona = await db.getPersonaById(personaId, userId);
                return (persona?.personaData as Partial<PersonaData>) || {};
              } catch {
                return {};
              }
            })()),
          }
        : mergeUserDecisions(enrichedData, previous, microRules, locale, {
            suppressions: minedSuppressions,
            lifeEvents: minedLifeEvents,
            actProfile: minedActProfile,
            openingProfile: minedOpeningProfile,
            periods: minedPeriods,
            lexicon: minedLexicon,
            people: minedPeople,
            stances: minedStances,
          })) as PersonaData;

      if (changedWhileRunning) {
        console.warn(
          "[SkillEngine] The persona was changed while the run was going — the newer version was kept.",
        );
      }

      // ── Stage 5: persist ───────────────────────────────────────────────────
      /**
       * The write is inside the lock.
       *
       * The lock was taken before the read, and it is released after the
       * write — so nothing can slip in between: a correction typed in the
       * persona editor while the run was going is either before the read
       * (and is carried over) or after the write (and is not touched).
       */
      await commitDistilledPersona(personaId, userId, {
        personaData,
        analysisStatus: "ready",
        analysisProgress: 100,
        analysisMessage: copy(locale, "skillPrompts.pipeline.personaReady", { name }),
        // Only link the job when one was actually created.
        ...(jobId ? { skillJobId: jobId } : {}),
      });
    });

    if (usedChunkedAnalysis) {
      const prune = dbFn("deleteOrphanDistillationCards") as
        | ((personaId: number, userId: number, keepHashes: string[]) => Promise<unknown>)
        | undefined;
      try {
        await prune?.(
          personaId,
          userId,
          recordChunks.map((chunk) => chunk.hash),
        );
      } catch (error) {
        console.warn("[SkillEngine] Orphan distillation cards were not cleared:", error);
      }
    }

    if (jobId) {
      await db.updateSkillJob(jobId, userId, {
        pipelineStage: "complete",
        stageProgress: 100,
        stageMessage: copy(locale, "skill.done"),
        analysisResult: personaData as any,
      });
    }

    // Optional: generate a reusable skill package (non-blocking).
    let generatedSkillPath: string | null = null;
    try {
      generatedSkillPath = await writeSkillPackage({
        characterFamily,
        name,
        slug,
        baseDir,
        personaData,
        research,
        researchProfile: effectiveProfile,
        workDocument,
        personaDocument: mergedPersonaDocument,
        locale,
      });
    } catch (e) {
      console.warn("[SkillEngine] Python skill_writer failed (non-critical):", e);
    }
    if (jobId && generatedSkillPath) {
      await db
        .updateSkillJob(jobId, userId, { generatedSkillPath })
        .catch((e) => console.warn("[SkillEngine] Job update failed:", e));
    }

    // The research artefacts are stored separately from the job row so the
    // research history survives a re-run of the persona pipeline.
    if (research) {
      await saveResearchProfile({
        userId,
        personaId,
        profile: research.profile,
        notes: { digest: research.digest },
        audit: { verdict: parseAuditVerdict(research.audit), text: research.audit },
        synthesis: {
          text: research.synthesis,
          mental_models: research.mentalModels,
          known_answer_questions: research.knownAnswerQuestions,
        },
        validation: { text: research.validation },
        qualityReport: {
          afterAudit: research.qualityReport,
          afterValidation: research.finalQualityReport,
          afterPackage: generatedSkillPath
            ? await runQualityCheck(generatedSkillPath, research.profile)
            : null,
        },
        status: research.status,
      });
    }
  } catch (error) {
    console.error("[SkillEngine] Pipeline error:", error);

    // The retry count lives on the job, so the UI can tell "this failed
    // three times" from "this failed once".
    await db
      .updateSkillJob(jobId, userId, { retryCount: Math.max(0, attempt) })
      .catch(() => undefined);

    if (attempt < maxAttempts) {
      // The run is going to be repeated, so the job stays in a retryable
      // state rather than being marked as failed.
      await setJobStage(
        {
          pipelineStage: "intake",
          stageMessage: copy(locale, "skill.retrying", { attempt }),
        },
        jobId,
      );
      throw error;
    }

    /**
     * Why the run failed.
     *
     * The reason is shown to the user — a failed distillation used to
     * say only "the analysis failed", so there was no way to tell a bad
     * key from a bad upload. The reason is the provider's own error,
     * so it is stripped of the endpoint and the credentials first.
     */
    const reason = safeErrorMessage(error);
    await setJobStage(
      {
        pipelineStage: "error",
        stageMessage: reason,
      },
      jobId,
    );
    await db.updatePersona(personaId, userId, {
      analysisStatus: "error",
      analysisMessage: copy(locale, "skill.analysisFailedReason", { reason }),
    });
  }
}

/**
 * Collects the material the research stage starts from.
 *
 * The research stage works on the user-supplied source material; the intake
 * metadata may carry additional collected material.
 */
function buildResearchMaterial(
  chatContent: string,
  intakeMeta?: Record<string, unknown>,
): string {
  const parts: string[] = [];
  if (chatContent.trim()) parts.push(chatContent.trim());

  const extra = intakeMeta?.material ?? intakeMeta?.collectedMaterial ?? intakeMeta?.sourceMaterial;
  if (typeof extra === "string" && extra.trim()) parts.push(extra.trim());

  return parts.join("\n\n---\n\n").slice(0, MAX_RESEARCH_MATERIAL);
}
