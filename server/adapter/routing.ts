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
import type { LLMProvider } from "../llm/types";
import { withFallbackProvider } from "../llm/fallback-provider";
import { createLocalAdapterProvider } from "./local-provider";
import { adapterInferenceSwitch, resolveAdapterInference, type AdapterInference } from "./inference";
import { resolveDataRoot } from "../bootstrap/bootstrap";

export type AdapterRoutingReason =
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
}

export interface AdapterRoutingDecision {
  provider: LLMProvider;
  /** True when the local adapter is in front; false means the original. */
  routed: boolean;
  reason: AdapterRoutingReason;
  inference?: Extract<AdapterInference, { available: true }>;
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
  deps?: AdapterRoutingDeps;
}): AdapterRoutingDecision {
  const deps = input.deps ?? {};
  const env = deps.env ?? process.env;
  /**
   * The switch is checked before any injected resolution: the default-off
   * guarantee must not depend on a seam a test replaced.
   */
  const settings = adapterInferenceSwitch(env);
  if (!settings.enabled) {
    return { provider: input.baseProvider, routed: false, reason: "off" };
  }
  if (settings.serverUrl === null) {
    return {
      provider: input.baseProvider,
      routed: false,
      reason: settings.reason === "remote-server-not-allowed"
        ? "remote-server-not-allowed"
        : "invalid-server-url",
    };
  }
  const dataRoot = deps.dataRoot ?? resolveDataRoot();
  const inference = (deps.inference ?? resolveAdapterInference)(input.personaId, { env, dataRoot });
  if (!inference.available) {
    return {
      provider: input.baseProvider,
      routed: false,
      reason: inference.reason,
    };
  }
  const local = (deps.localProvider ?? createLocalAdapterProvider)(inference);
  const provider = withFallbackProvider(local, input.baseProvider, {
    onFallback: deps.onFallback ?? ((error) => {
      // The text of the turn is not in the message; only the failure is.
      const reason = error instanceof Error ? error.message : String(error);
      console.warn(`[Adapter] The local adapter failed, answering with the configured model: ${reason}`);
    }),
  });
  return { provider, routed: true, reason: "adapter", inference };
}
