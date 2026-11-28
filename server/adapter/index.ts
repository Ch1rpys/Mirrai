/**
 * The local adapter and the shallow fusion (B9.1 / B9.2).
 *
 * The app does not import this module at boot, and the module does not import
 * a training framework: it is the data preparation, the plan (with the list of
 * packages the user has to approve), the manifest and the pure shallow-fusion
 * math. The training itself is a separate command (`pnpm adapter`), because
 * it needs a stack that is deliberately not a dependency of the app.
 */
export * from "./types";
export {
  buildAdapterDataset,
  buildAdapterDatasetFromInput,
  assistantTextLines,
  normalizeLine,
  lineIsHeldOut,
} from "./dataset";
export {
  ADAPTER_TRAINING_DEPENDENCIES,
  ADAPTER_APPROVAL_ENV,
  ADAPTER_APPROVAL_VALUE,
  ADAPTER_PYTHON_ENV,
  ADAPTER_VENV_PYTHON,
  dependenciesForEngine,
  resolvePythonInterpreter,
  detectTrainingEnvironment,
  engineReady,
  isTrainingApproved,
} from "./dependencies";
export {
  MIN_SFT_EXAMPLES,
  MIN_TA_TEXT_LINES,
  PLAN_BATCH_SIZE,
  PLAN_EPOCHS,
  PLAN_MAX_STEPS,
  describeAdapterPlan,
  estimateTokens,
  planAdapterTraining,
} from "./plan";
export {
  ADAPTER_MANIFEST_VERSION,
  adapterDirectory,
  adapterManifestPath,
  adapterStatus,
  describeArtifacts,
  fileSha256,
  readAdapterManifest,
  sha256,
  writeAdapterManifest,
} from "./manifest";
export { datasetToJsonl, preferencesToJsonl, planToFile } from "./export";
export {
  ADAPTER_INFERENCE_ENV,
  ADAPTER_INFERENCE_ON,
  ADAPTER_SERVER_MODEL_NAME,
  ADAPTER_SERVER_URL_ENV,
  DEFAULT_ADAPTER_SERVER_URL,
  adapterInferenceSwitch,
  adapterServerCommand,
  adapterServerPort,
  describeAdapterInference,
  resolveAdapterInference,
} from "./inference";
export {
  LocalAdapterProvider,
  createLocalAdapterProvider,
} from "./local-provider";
export { resolveAdapterReplyProvider } from "./routing";
export {
  LLAMA_CPP_ADAPTER_ARTIFACT,
  MLX_ADAPTER_ARTIFACT,
  MLX_DEFAULT_LEARNING_RATE,
  MLX_DEFAULT_MAX_SEQ_LENGTH,
  MLX_DEFAULT_NUM_LAYERS,
  MLX_DEFAULT_SEED,
  MLX_LORA_PARAMETERS,
  MLX_TRAINING_CONFIG_FILE,
  TRAINING_COMMAND_FILE,
  buildMlxLoraConfig,
  buildTrainingCommand,
  clampTrainingSteps,
  commandPath,
  describeTrainingConfig,
  mlxLoraConfigYaml,
  yamlPath,
} from "./training-config";
export {
  BACKENDS_WITH_LOGITS,
  DEFAULT_FUSION_CONFIG,
  FUSION_RERANK_SAMPLES,
  MAX_FUSION_BIAS,
  MAX_FUSION_WEIGHT,
  applyFusionBias,
  backendSupportsFusion,
  fusionBias,
  fusionCandidates,
  fusionLineScore,
  fusionSupportNote,
  mixFusionScores,
  rerankFusionCandidates,
  standardiseScores,
} from "./fusion";
export {
  ShallowFusionProvider,
  createShallowFusionProvider,
} from "./fusion-provider";
export {
  DEFAULT_TRAINING_TIMEOUT_MS,
  commandAllowedForEngine,
  createSpawnTrainingRunner,
  runAdapterTraining,
  suggestedTrainingCommand,
} from "./train";
export {
  loadAdapterDataset,
  loadAdapterSource,
  heldOutFromCases,
  preferenceSourcesFromRows,
  toAdapterRecords,
} from "./data";
