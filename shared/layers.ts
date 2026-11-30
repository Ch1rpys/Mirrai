/**
 * The closed set of generation layers.
 *
 * Evaluation can turn each of these off one at a time. The user's
 * switches live in `personas.settings.layers`; some layers have no
 * switch and are on whenever the data is there.
 *
 * `inSession` is the mid-chat share line (B4.8). It used to ride on the
 * `act` layer, so an ON/OFF comparison could never tell the share line
 * from the act instruction; it is its own layer now, on by default and
 * disabled only when asked for. The prompt code still treats an off
 * `act` layer as off for the share too, so the default switch state is
 * byte-identical to the old behaviour.
 */
import {
  normalizePersonaSettings,
  type PersonaSettings,
} from "./persona-settings";

export const LAYERS = [
  "rules",
  "imperfection",
  "suppressions",
  "act",
  "inSession",
  "exemplars",
  "seededTurns",
  "ritual",
  "styleReminder",
  "projection",
  "lengthCap",
  "actClusters",
  "people",
  /**
   * The stances are their own switch, separate from the people table.
   *
   * Both were rendered under `people`, so an ablation of "the people
   * table" also took the likes and dislikes out — and the other way
   * round. Either measurement is a clean A/B only when the other block
   * stays in the prompt.
   *
   * Unlike most switches this one is off by default (D3): the mined
   * likes and dislikes only enter the prompt when the persona's own
   * setting says so. `people` has no switch and keeps its default on.
   */
  "stances",
  "lexicon",
  "emotionInertia",
  "closing",
  "twoStage",
  "factRewrite",
  "rerank",
  "fingerprintRerank",
  "logitBias",
] as const;

export type LayerId = (typeof LAYERS)[number];

export function isLayerId(value: string): value is LayerId {
  return (LAYERS as readonly string[]).includes(value);
}

/** Settings keys that are not evaluation layers. */
export const USER_ONLY_LAYER_KEYS = [
  "stickers",
  "voiceNotes",
  "photos",
  "tools",
  "callMode",
  "abPairs",
  "factAnnotate",
] as const;

const SETTINGS_TO_LAYER: Partial<Record<keyof PersonaSettings["layers"], LayerId>> = {
  seededTurns: "seededTurns",
  ritualTable: "ritual",
  styleReminder: "styleReminder",
  styleProjection: "projection",
  lengthCap: "lengthCap",
  actClusters: "actClusters",
  stances: "stances",
  inSession: "inSession",
  emotionInertia: "emotionInertia",
  closing: "closing",
  twoStage: "twoStage",
  factRewrite: "factRewrite",
};

/**
 * Which layers are on for this persona, before evaluation overrides.
 *
 * Layers with a settings switch take that value. Layers without one
 * default on: the prompt builder still no-ops when the data is missing.
 * `people` has no switch and stays on; the mined `stances` do have one
 * and default off (D3). Rerank follows the existing column, not a
 * settings key.
 */
export function layersFromSettings(persona: {
  settings?: unknown;
  rerankEnabled?: boolean | null;
}): Record<LayerId, boolean> {
  const settings = normalizePersonaSettings(persona.settings);
  const enabled = {} as Record<LayerId, boolean>;
  for (const id of LAYERS) enabled[id] = true;
  for (const [setting, layer] of Object.entries(SETTINGS_TO_LAYER) as Array<
    [keyof PersonaSettings["layers"], LayerId]
  >) {
    enabled[layer] = settings.layers[setting] as boolean;
  }
  enabled.rerank = Boolean(persona.rerankEnabled);
  return enabled;
}

export function applyLayerOverrides(
  base: Record<LayerId, boolean>,
  overrides?: Partial<Record<LayerId, boolean>>,
): Record<LayerId, boolean> {
  if (!overrides) return { ...base };
  return { ...base, ...overrides };
}

export function enabledLayerIds(layers: Record<LayerId, boolean>): LayerId[] {
  return LAYERS.filter((id) => layers[id]);
}

/**
 * Layers the generator actually runs.
 *
 * A switch can be on before its code exists. Ablation only spends a run
 * on a layer that can change the reply. Rerank follows the persona's
 * column: an evaluation override may turn the mechanism on for one run,
 * but that does not make it one of this persona's layers.
 */
/**
 * `inSession` is deliberately not here: the share line fires on a draw, so
 * it is recorded in `layersUsed` from the prompt code only on the turns where
 * it actually rendered (like actClusters), instead of on every turn.
 */
export const BUILT_LAYERS = [
  "rules",
  "imperfection",
  "suppressions",
  "act",
  "exemplars",
  "factRewrite",
  "rerank",
] as const satisfies readonly LayerId[];

export function layersInEffect(
  layers: Record<LayerId, boolean>,
  persona?: { rerankEnabled?: boolean | null },
): LayerId[] {
  return BUILT_LAYERS.filter((id) => {
    if (!layers[id]) return false;
    if (id === "rerank" && persona && !persona.rerankEnabled) return false;
    return true;
  });
}
