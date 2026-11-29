/**
 * The local adapter and the shallow fusion (B9.1 / B9.2) — the shapes.
 *
 * Both were locked in v5 behind conditions, and the 2026-11-28 decision is
 * that they should be built. What can be built on this machine is the part
 * that does not need a training stack: the dataset cut from the imported
 * records, the training plan (with the exact dependency list the user has to
 * approve), the adapter manifest, and the logits-level interface the shallow
 * fusion will plug into. The training itself needs packages that are not on
 * the handbook's dependency whitelist, a GPU-class machine and a real
 * persona, so it stays a documented, one-command-away step.
 */

/** One imported message, in the shape the dataset cutter works on. */
export interface AdapterRecord {
  id?: number;
  role: "user" | "assistant";
  content: string;
  timestamp: Date | null;
  /** "text" unless the record is a voice note or a picture. */
  kind?: string | null;
}

/** The lines that were held out for evaluation, so they never train. */
export interface AdapterHeldOutLine {
  recordId?: number;
  content?: string;
}

/** One preference pair the user already produced (B8.8 / B2.5). */
export interface AdapterPreferenceSource {
  messageId: number;
  chosenText: string;
  rejectedText: string;
  source: "ab" | "rewrite";
}

/**
 * One supervised example: the conversation before a burst, and the burst.
 *
 * The completion is the whole run of consecutive messages they sent without
 * the user replying in between — the adapter is trained on their rhythm, not
 * on one sentence at a time. The lines are never cut in the middle of a burst,
 * and a burst that contains a held-out line is dropped entirely.
 */
export interface AdapterSftExample {
  context: Array<{ role: "user" | "assistant"; content: string }>;
  completion: string;
  recordIds: number[];
}

/** One preference example: the same prompt, two answers, one the user chose. */
export interface AdapterPreferenceExample {
  context: Array<{ role: "user" | "assistant"; content: string }>;
  chosen: string;
  rejected: string;
  source: "ab" | "rewrite";
  recordIds: number[];
}

export interface AdapterDatasetStats {
  records: number;
  assistantTextRows: number;
  /** How many bursts were found before any filter. */
  bursts: number;
  keptBursts: number;
  skippedHeldOut: number;
  skippedNoContext: number;
  skippedTooShort: number;
  heldOutLines: number;
  examples: number;
  preferences: number;
  averageContextChars: number;
  averageCompletionChars: number;
}

export interface AdapterDataset {
  examples: AdapterSftExample[];
  preferences: AdapterPreferenceExample[];
  stats: AdapterDatasetStats;
}

export interface AdapterDatasetOptions {
  heldOut?: AdapterHeldOutLine[];
  preferences?: AdapterPreferenceSource[];
  /** Messages of context before a burst (default 8). */
  contextSize?: number;
  /** A silence this long starts a new scene (default 6 hours). */
  sceneBreakHours?: number;
  /** A burst shorter than this is not worth a training pair (default 2 chars). */
  minCompletionChars?: number;
  /** Examples kept per split; the rest are dropped deterministically. */
  maxExamples?: number;
  maxPreferences?: number;
  /** A single line longer than this is dropped, not truncated (default 2000). */
  maxLineChars?: number;
}

/** A sentence that has both languages, as the server's copy tables do. */
export interface LocalizedText {
  zh: string;
  en: string;
}

/**
 * The engines the plans know how to talk about.
 *
 * - `mlx`: Apple Silicon, mlx-lm trains and serves.
 * - `peft`: everyone else, HF PEFT (torch + transformers + peft) trains and
 *   our own OpenAI-compatible `serve_peft.py` serves. This is the route the
 *   Windows/Linux release runtime carries.
 * - `llama.cpp`: the old non-Apple plan. Upstream removed `finetune` and
 *   `train-text-from-scratch` (be6d7c07d, PR #8669), so this engine is kept
 *   only for reading existing manifests; it is not offered for new plans.
 */
export type AdapterEngine = "mlx" | "peft" | "llama.cpp";

/**
 * One package or binary the training needs.
 *
 * `outsideWhitelist` is always true: none of these are on the handbook's
 * dependency whitelist, so adding one needs the user's explicit approval.
 */
export interface AdapterDependency {
  name: string;
  /** The import name when it differs from the package name (mlx-lm → mlx_lm). */
  moduleName?: string;
  kind: "python-module" | "binary";
  purpose: LocalizedText;
  license: LocalizedText;
  /** Rough download size; the real number is whatever the installer fetches. */
  approxDownloadMb?: number;
  note?: LocalizedText;
}

/** What the dependency probe found on this machine. */
export interface AdapterEnvironmentReport {
  /** The interpreter the probe used (the bundled runtime or the venv). */
  pythonPath?: string;
  pythonVersion: string | null;
  modules: Record<string, boolean>;
  binaries: Record<string, boolean>;
  missing: string[];
  ready: boolean;
  /** The platform the probe ran on, e.g. `win32-x64`. */
  platform?: string;
  /** The bundled adapter runtime the probe used, if a release package has one. */
  runtime?: { root: string; python: string } | null;
}

/** Everything the plan knows, in a form a test can check line by line. */
export interface AdapterTrainingPlan {
  ready: boolean;
  /** Stable codes (tests read these), one per reason it is not ready. */
  blockers: AdapterBlockerCode[];
  dependencies: AdapterDependency[];
  environment: AdapterEnvironmentReport;
  approved: boolean;
  engine: AdapterEngine;
  baseModel: string | null;
  estimate: AdapterTrainingEstimate;
}

export type AdapterBlockerCode =
  | "dependencies-missing"
  | "training-not-approved"
  | "data-too-small"
  | "no-examples"
  | "base-model-missing";

export interface AdapterTrainingEstimate {
  examples: number;
  preferences: number;
  epochs: number;
  batchSize: number;
  steps: number;
  /** Tokens are estimated from characters: CJK ≈ 1 token, Latin ≈ 1/4. */
  approximateTokens: number;
}

/** One file a finished training produced, hashed so it can be verified. */
export interface AdapterArtifact {
  name: string;
  sha256: string;
  bytes: number;
}

/**
 * The manifest that says an adapter exists and what it was trained from.
 *
 * It lives under the data root, never in the repository; `files` are the
 * adapter weights produced by the training command.
 */
export interface AdapterManifest {
  version: 1;
  personaId: number;
  engine: AdapterEngine;
  baseModel: string;
  /** SHA-256 of the exported JSONL, so the weights can be traced to data. */
  datasetSha256: string;
  examples: number;
  preferences: number;
  artifacts: AdapterArtifact[];
  trainedAt: string;
}

/** The shallow fusion's per-token settings (B9.2). */
export interface FusionConfig {
  enabled: boolean;
  /** How strongly the n-gram model pulls on the logits (0..MAX_FUSION_WEIGHT). */
  weight: number;
  /** Softmax temperature over the candidate scores; lower is sharper. */
  temperature: number;
  /** A bias is never larger than this in either direction. */
  maxBias: number;
  /** How many characters of the local n-gram model may be considered. */
  candidateLimit: number;
}

/** Anything with `logProb` — `buildCharNgramModel` already returns this. */
export interface CharProbabilityModel {
  logProb(text: string): number;
}
