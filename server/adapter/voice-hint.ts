/**
 * The local adapter as a style reference for the configured model (B9.1).
 *
 * The first version of the adapter routed the whole reply to the local
 * model. That made the adapter the content model as well as the voice. The
 * mode here is the smaller promise: the local adapter writes **one sample
 * reply** for this turn, in the person's wording and rhythm, and the sample
 * goes into the system prompt of the configured model — which still writes
 * the whole reply. So the strong model keeps the content, and the adapted
 * model only contributes the sound.
 *
 * Rules this module keeps:
 *
 *   - the switch is the persona's own `settings.adapterVoice` (default off,
 *     turned on from the persona switches in settings), and it does not
 *     depend on the replace-mode switch (`MIRRAI_ADAPTER_INFERENCE`);
 *   - the sample is fenced as material, and the heading says it is a
 *     reference for tone only — not something they really said;
 *   - the sample never carries pictures: only the last few text lines are
 *     given to the local model, and the image part of a turn is not read;
 *   - any failure (service down, timeout, empty output, bad adapter) means
 *     "no hint": the configured model answers exactly as before;
 *   - the hint is capped in length and time so a slow local model cannot
 *     take the turn down with it.
 */
import { copy, type Locale } from "@shared/copy";
import { asMaterial } from "../_core/material";
import type { LLMMessage, LLMProvider } from "../llm/types";
import {
  resolveAdapterAvailability,
  type AdapterInference,
} from "./inference";
import { createLocalAdapterProvider } from "./local-provider";
import { adapterServerUrlForPersona, startAdapterServer } from "./server-manager";

/** The switch lives on the persona settings (`settings.adapterVoice`). */
/** How many recent text messages the local model is shown. */
export const VOICE_HINT_HISTORY_LINES = 6;
/** One line of a hint longer than this is cut; the whole hint is capped too. */
export const VOICE_HINT_LINE_CHARS = 300;
/** The message the user just sent, capped for the local prompt. */
export const VOICE_HINT_MESSAGE_CHARS = 500;
/** The most the sample may add to the system prompt. */
export const VOICE_HINT_MAX_CHARS = 240;
/** A slow local model loses the turn instead of holding it. */
export const VOICE_HINT_TIMEOUT_MS = 2_500;
export const VOICE_HINT_MAX_TOKENS = 160;
export const VOICE_HINT_TEMPERATURE = 0.8;

export interface VoiceHintHistoryRow {
  role: string;
  content: string;
}

export interface VoiceHintTurn {
  personaName: string;
  locale: Locale;
  userMessage: string;
  history: VoiceHintHistoryRow[];
}

/** The name used when the persona has none; both spellings are ASCII. */
function displayNameFor(turn: VoiceHintTurn): string {
  const name = turn.personaName.trim();
  if (name) return name;
  return turn.locale === "en" ? "them" : "TA";
}

/**
 * The prompt the local adapter answers: recent text turns, then the line it
 * must answer, with the instruction to write one reply and nothing else.
 */
export function buildVoiceHintMessages(turn: VoiceHintTurn): LLMMessage[] {
  const recent = turn.history
    .filter((row) => typeof row.content === "string" && row.content.trim().length > 0)
    .slice(-VOICE_HINT_HISTORY_LINES)
    .map((row) => {
      const label = copy(
        turn.locale,
        row.role === "assistant" ? "prompt.adapterVoiceThemLabel" : "prompt.adapterVoiceMeLabel",
      );
      return `${label}${row.content.trim().slice(0, VOICE_HINT_LINE_CHARS)}`;
    })
    .join("\n");
  const justSaid = `${copy(turn.locale, "prompt.adapterVoiceJustSaid")}${turn.userMessage
    .trim()
    .slice(0, VOICE_HINT_MESSAGE_CHARS)}`;
  const userContent = [
    recent ? `${copy(turn.locale, "prompt.adapterVoiceRecent")}\n${recent}` : "",
    justSaid,
  ]
    .filter(Boolean)
    .join("\n\n");
  return [
    {
      role: "system",
      content: copy(turn.locale, "prompt.adapterVoiceInstruction", {
        name: displayNameFor(turn),
      }),
    },
    { role: "user", content: userContent },
  ];
}

/** The tags a hint must not be able to use to close the prompt fence early. */
const MATERIAL_TAG = /<\s*\/?\s*persona_data\s*>/gi;
/** A speaker label a small model sometimes puts in front of the sample. */
const SPEAKER_PREFIX = /^(?:ta|them|you)\s*[:：]\s*/i;

/**
 * Turns the local model's raw answer into the sample that goes into the
 * prompt, or null when there is nothing usable.
 *
 * It removes the wrapping a small model tends to add (code fences, quotes,
 * a speaker label), drops the persona-data tags so the fence cannot be
 * closed, keeps at most three message-like lines, and caps the length.
 */
export function sanitizeVoiceHint(raw: string, maxChars = VOICE_HINT_MAX_CHARS): string | null {
  let text = String(raw ?? "").replace(/\r\n?/g, "\n").trim();
  if (!text) return null;
  text = text.replace(/^```[A-Za-z0-9_-]*\n?/, "").replace(/\n?```$/, "").trim();
  const wrappers: Array<[string, string]> = [
    ['"', '"'],
    ["'", "'"],
    ["“", "”"],
    ["「", "」"],
  ];
  for (const [open, close] of wrappers) {
    if (text.length > open.length + close.length && text.startsWith(open) && text.endsWith(close)) {
      text = text.slice(open.length, text.length - close.length).trim();
      break;
    }
  }
  text = text.replace(MATERIAL_TAG, "");
  text = text.replace(SPEAKER_PREFIX, "");
  const lines = text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .slice(0, 3);
  text = lines.join("\n").trim();
  if (!text) return null;
  const chars = Array.from(text);
  if (chars.length > maxChars) {
    text = chars.slice(0, maxChars).join("").trim();
  }
  return text || null;
}

/**
 * The system-prompt section: a visible heading and notice, then the sample
 * inside the material fence.
 */
export function buildAdapterVoiceSection(hint: string, locale: Locale): string {
  return [
    copy(locale, "prompt.adapterVoiceHeading"),
    copy(locale, "prompt.adapterVoiceNotice"),
    asMaterial(hint, locale),
  ].join("\n");
}

export interface AdapterVoiceDeps {
  env?: NodeJS.ProcessEnv;
  dataRoot?: string;
  resolveAvailability?: typeof resolveAdapterAvailability;
  localProvider?: (inference: Extract<AdapterInference, { available: true }>) => LLMProvider;
  timeoutMs?: number;
  logger?: (line: string) => void;
  /**
   * The running server's address for this persona. Production defaults to the
   * server manager; a test passes its own (or null for "not running").
   */
  serverUrl?: (personaId: number) => string | null;
  /** Kicks a background start; production defaults to the server manager. */
  startServer?: (personaId: number) => void;
}

/** Warn once per process unless a test supplies its own logger. */
let warned = false;

/**
 * Builds the style-reference section for one turn, or null.
 *
 * The configured model is not touched here; the caller only adds the
 * returned section to its system prompt.
 */
export async function adapterVoiceSectionForTurn(params: {
  /** `persona.settings.adapterVoice`: the switch the settings page owns. */
  enabled: boolean;
  persona: { id: number; name?: string | null };
  userId: number;
  locale: Locale;
  userMessage: string;
  history: VoiceHintHistoryRow[];
  deps?: AdapterVoiceDeps;
}): Promise<string | null> {
  const deps = params.deps ?? {};
  const env = deps.env ?? process.env;
  if (!params.enabled) return null;
  /**
   * The sample needs a running local service. Starting one is a background
   * action: this turn must not wait for a model to load (the sample itself has
   * a 2.5 second budget), so the first turn after training skips the sample
   * and the next one finds the server ready.
   */
  const managedServerUrl = deps.serverUrl
    ? deps.serverUrl(params.persona.id)
    : adapterServerUrlForPersona(params.persona.id);
  if (!managedServerUrl) {
    (deps.startServer ?? startAdapterServer)(params.persona.id);
    return null;
  }
  const inference = (deps.resolveAvailability ?? resolveAdapterAvailability)(params.persona.id, {
    env,
    ...(deps.dataRoot ? { dataRoot: deps.dataRoot } : {}),
    serverUrl: managedServerUrl,
  });
  if (!inference.available) return null;
  const local = (deps.localProvider ?? createLocalAdapterProvider)(inference);
  let raw: string;
  try {
    raw = await local.invoke(
      buildVoiceHintMessages({
        personaName: params.persona.name ?? "",
        locale: params.locale,
        userMessage: params.userMessage,
        history: params.history,
      }),
      {
        maxTokens: VOICE_HINT_MAX_TOKENS,
        temperature: VOICE_HINT_TEMPERATURE,
        signal: AbortSignal.timeout(deps.timeoutMs ?? VOICE_HINT_TIMEOUT_MS),
      },
    );
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    if (deps.logger) {
      deps.logger(`[Adapter voice] The local style reference failed; answering without it: ${reason}`);
    } else if (!warned) {
      warned = true;
      console.warn(`[Adapter voice] The local style reference failed; answering without it: ${reason}`);
    }
    return null;
  }
  const hint = sanitizeVoiceHint(raw);
  if (!hint) return null;
  return buildAdapterVoiceSection(hint, params.locale);
}
