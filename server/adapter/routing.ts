/**
 * The adapter switch in front of a persona's reply provider (B9.1).
 *
 * What the user asked for is a switch: a persona's reply may be answered by
 * its local adapter, but the configured model stays the model of record. So
 * this module answers one question — "which provider should this turn use?"
 * — and every answer is safe:
 *
 *   - the switch is off (the default): the original provider, untouched;
 *   - there is no adapter, or its files fail verification: the original;
 *   - the local server address is bad or not on this machine: the original;
 *   - otherwise: the local provider, wrapped so that any failure at call time
 *     falls back to the original.
 *
 * It reads configuration and the filesystem only. It never loads weights and
 * never calls a model.
 */
import type { LLMMessage, LLMProvider } from "../llm/types";
import { messagesHaveNonTextContent } from "../llm/types";
import { withFallbackProvider } from "../llm/fallback-provider";
import { getRerankModel } from "../chat/rerank-model";
import { createLocalAdapterProvider } from "./local-provider";
import {
  adapterInferenceSwitch,
  resolveAdapterInference,
  type AdapterInference,
} from "./inference";
import { createShallowFusionProvider } from "./fusion-provider";
import type { CharProbabilityModel } from "./types";
import { resolveDataRoot } from "../bootstrap/bootstrap";

/**
 * The shallow-fusion switch (B9.2). Off by default, like the adapter switch;
 * only the literal `on` turns it on. When it is on, the local provider samples
 * a few lines and the persona's own n-gram model reranks them.
 */
export const ADAPTER_FUSION_ENV = "MIRRAI_ADAPTER_FUSION";
export const ADAPTER_FUSION_ON = "on";

export function adapterFusionEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return (env[ADAPTER_FUSION_ENV] ?? "").trim() === ADAPTER_FUSION_ON;
}

/** The character model reranking uses; null when the persona has too little text. */
async function loadFusionModel(personaId: number, userId: number): Promise<CharProbabilityModel | null> {
  const model = await getRerankModel(personaId, userId);
  return model?.ngram ?? null;
}

export type AdapterRoutingReason =
  | "voice-mode"
  | "adapter"
  | "off"
  | "invalid-server-url"
  | "remote-server-not-allowed"
  | "no-adapter"
  | "invalid-adapter";

/** Injectable seams, so the decision is testable without a local server. */
export interface AdapterRoutingDeps {
  env?: NodeJS.ProcessEnv;
  dataRoot?: string;
  inference?: (personaId: number, options: { env: NodeJS.ProcessEnv; dataRoot: string }) => AdapterInference;
  localProvider?: (inference: Extract<AdapterInference, { available: true }>) => LLMProvider;
  /** Where a local failure is reported; production logs it. */
  onFallback?: (error: unknown) => void;
  /** Where the shallow-fusion n-gram model comes from; production reads records. */
  fusionModel?: (personaId: number, userId: number) => Promise<CharProbabilityModel | null>;
}

export interface AdapterRoutingDecision {
  provider: LLMProvider;
  /** True when the local adapter is in front; false means the original. */
  routed: boolean;
  reason: AdapterRoutingReason;
  inference?: Extract<AdapterInference, { available: true }>;
  /** True when the shallow-fusion rerank is in front of the local provider. */
  fusion: boolean;
}

/**
 * Decides the provider for one reply.
 *
 * The persona id is all that is needed: the manifest is per persona, and the
 * switch is process-wide.
 */
export function resolveAdapterReplyProvider(input: {
  baseProvider: LLMProvider;
  personaId: number;
  userId: number;
  /** `persona.settings.adapterVoice`: the settings-page switch. */
  adapterVoice?: boolean;
  deps?: AdapterRoutingDeps;
}): AdapterRoutingDecision {
  const deps = input.deps ?? {};
  const env = deps.env ?? process.env;
  /**
   * The voice-reference mode (a persona setting, passed by the caller) is
   * the switched-on shape of the adapter: the local model only writes style
   * references for the prompt, and the configured provider still answers the
   * turn. So it wins over the replace-mode routing below — the reply is
   * never handed to the local model in that mode.
   */
  if (input.adapterVoice === true) {
    return { provider: input.baseProvider, routed: false, reason: "voice-mode", fusion: false };
  }
  /**
   * The switch is checked before any injected resolution: the default-off
   * guarantee must not depend on a seam a test replaced.
   */
  const settings = adapterInferenceSwitch(env);
  if (!settings.enabled) {
    return { provider: input.baseProvider, routed: false, reason: "off", fusion: false };
  }
  if (settings.serverUrl === null) {
    return {
      provider: input.baseProvider,
      routed: false,
      reason: settings.reason === "remote-server-not-allowed"
        ? "remote-server-not-allowed"
        : "invalid-server-url",
      fusion: false,
    };
  }
  const dataRoot = deps.dataRoot ?? resolveDataRoot();
  const inference = (deps.inference ?? resolveAdapterInference)(input.personaId, { env, dataRoot });
  if (!inference.available) {
    return {
      provider: input.baseProvider,
      routed: false,
      reason: inference.reason,
      fusion: false,
    };
  }
  let local = (deps.localProvider ?? createLocalAdapterProvider)(inference);
  const fusion = adapterFusionEnabled(env);
  if (fusion) {
    const load = deps.fusionModel ?? loadFusionModel;
    local = createShallowFusionProvider(local, () => load(input.personaId, input.userId));
  }
  const provider = withFallbackProvider(local, input.baseProvider, {
    onFallback: deps.onFallback ?? ((error) => {
      // The text of the turn is not in the message; only the failure is.
      const reason = error instanceof Error ? error.message : String(error);
      console.warn(`[Adapter] The local adapter failed, answering with the configured model: ${reason}`);
    }),
    /**
     * Pictures stay on the model that can see them.
     *
     * The local adapter is a text model: a turn whose history or current
     * message carries an image part would fail at the local service and be
     * answered by the configured model anyway — one wasted round trip per
     * image turn. So the wrapper sends those requests straight to the
     * configured model. A future local provider that declares vision keeps
     * receiving pictures (`capabilities.vision` is checked here, not the
     * engine name).
     */
    ...(local.capabilities.vision ? {} : {
      skipPrimary: (messages: LLMMessage[]) => messagesHaveNonTextContent(messages),
    }),
  });
  return { provider, routed: true, reason: "adapter", inference, fusion };
}
