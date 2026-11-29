/**
 * The local instruct models the adapter can train on (B9.1).
 *
 * The model is several gigabytes and is not shipped in the release package;
 * the settings page downloads it from Hugging Face (or the mainland mirror)
 * after the user chooses a size. The repositories and revisions are pinned
 * here so the download, the plan and the manifest all talk about the same
 * bytes; a `model.json` written after a complete download records what
 * actually landed on disk.
 *
 * Both entries are Apache-2.0. The 1.5B is the one a CPU-only machine can
 * fine-tune; the 7B is what a GPU machine should use.
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { resolveDataRoot } from "../bootstrap/bootstrap";
import type { LocalizedText } from "./types";
import type { HardwareReport } from "./hardware";

export interface AdapterModelSpec {
  id: string;
  repo: string;
  /** The exact Hugging Face revision, so the weights cannot drift silently. */
  revision: string;
  license: string;
  /** Download size from the repository's file list, in MB (decimal). */
  approxDownloadMb: number;
  /** The RAM the training/inference needs, conservatively. */
  minRamMb: number;
  /** The VRAM a GPU should have for comfortable full-precision LoRA training. */
  recommendedVramMb: number | null;
  /** Number of parameters, for the dialog. */
  paramsB: number;
  /** The model's context window, for the dialog. */
  contextTokens: number;
  recommendedFor: "cpu" | "gpu";
  label: LocalizedText;
  note: LocalizedText;
  /** The pinned canonical page and the mainland mirrors shown to the user. */
  huggingFaceUrl: string;
  mirrorUrls: { hfMirror: string; modelScope: string };
}

/**
 * The one model the local adapter uses.
 *
 * It is pinned on purpose: one revision, one size, one licence, so the
 * download, the plan, the manifest and the support instructions all talk
 * about the same bytes. Qwen3-4B-Instruct-2507 is a plain text causal LM
 * (`Qwen3ForCausalLM`), which the PEFT route and mlx-lm both load as they are;
 * the newer Qwen3.5/3.8 releases are multimodal `Qwen3_5ForConditionalGeneration`
 * models that this text-only stack does not support, and 14B full-precision
 * LoRA does not fit a normal GPU.
 */
export const ADAPTER_MODELS: AdapterModelSpec[] = [
  {
    id: "qwen3-4b-instruct-2507",
    repo: "Qwen/Qwen3-4B-Instruct-2507",
    revision: "cdbee75f17c01a7cc42f958dc650907174af0554",
    license: "Apache-2.0",
    approxDownloadMb: 8_061,
    minRamMb: 16 * 1024,
    recommendedVramMb: 12 * 1024,
    paramsB: 4,
    contextTokens: 262_144,
    recommendedFor: "gpu",
    label: {
      zh: "Qwen3-4B-Instruct-2507（固定模型）",
      en: "Qwen3-4B-Instruct-2507 (the pinned model)",
    },
    note: {
      zh: "约 8.06 GB；纯文本 Qwen3 因果 LM，Apache-2.0。推荐 12 GB 以上显存；纯 CPU 能跑但很慢。",
      en: "About 8.06 GB; a plain-text Qwen3 causal LM under Apache-2.0. 12 GB+ VRAM recommended; CPU works but is slow.",
    },
    huggingFaceUrl: "https://huggingface.co/Qwen/Qwen3-4B-Instruct-2507",
    mirrorUrls: {
      hfMirror: "https://hf-mirror.com/Qwen/Qwen3-4B-Instruct-2507",
      modelScope: "https://modelscope.cn/models/Qwen/Qwen3-4B-Instruct-2507",
    },
  },
];

/** The model with this id, or null. */
export function adapterModelById(id: string): AdapterModelSpec | null {
  return ADAPTER_MODELS.find((model) => model.id === id) ?? null;
}

/**
 * The model to recommend for this machine.
 *
 * There is exactly one pinned model, so the recommendation is the same
 * everywhere; the hardware is used by the settings page to warn about slow CPU
 * training or a small GPU, not to pick a different download.
 */
export function recommendedAdapterModel(_hardware: Pick<HardwareReport, "accelerator" | "totalMemoryMb">): AdapterModelSpec {
  return ADAPTER_MODELS[0]!;
}

/** The directory one downloaded model lives in. */
export function adapterModelDirectory(modelId: string, dataRoot = resolveDataRoot()): string {
  if (!/^[a-z0-9.-]+$/.test(modelId)) throw new Error(`Bad adapter model id: ${modelId}`);
  return path.join(dataRoot, "models", modelId);
}

/** The file name of the completion manifest inside the model directory. */
export const MODEL_MANIFEST_FILE = "model.json";

export interface DownloadedModelFile {
  name: string;
  bytes: number;
  /** The LFS SHA-256, when Hugging Face publishes one for the file. */
  sha256: string | null;
}

export interface DownloadedModel {
  version: 1;
  id: string;
  repo: string;
  revision: string;
  /** The endpoint that was used; a mirror and the official host are the same bytes. */
  endpoint: string;
  files: DownloadedModelFile[];
  downloadedAt: string;
}

function validateDownloadedModel(value: unknown): DownloadedModel | null {
  if (!value || typeof value !== "object") return null;
  const row = value as Record<string, unknown>;
  if (row.version !== 1) return null;
  if (typeof row.id !== "string" || typeof row.repo !== "string") return null;
  if (typeof row.revision !== "string" || typeof row.endpoint !== "string") return null;
  if (!Array.isArray(row.files)) return null;
  const files: DownloadedModelFile[] = [];
  for (const entry of row.files) {
    if (!entry || typeof entry !== "object") return null;
    const file = entry as Record<string, unknown>;
    if (typeof file.name !== "string" || typeof file.bytes !== "number") return null;
    files.push({
      name: file.name,
      bytes: file.bytes,
      sha256: typeof file.sha256 === "string" ? file.sha256 : null,
    });
  }
  if (!files.length) return null;
  return {
    version: 1,
    id: row.id,
    repo: row.repo,
    revision: row.revision,
    endpoint: row.endpoint,
    files,
    downloadedAt: typeof row.downloadedAt === "string" ? row.downloadedAt : "",
  };
}

/** Reads the completion manifest; null means "not completely downloaded". */
export function readDownloadedModel(
  modelId: string,
  dataRoot = resolveDataRoot(),
): DownloadedModel | null {
  const file = path.join(adapterModelDirectory(modelId, dataRoot), MODEL_MANIFEST_FILE);
  if (!existsSync(file)) return null;
  try {
    return validateDownloadedModel(JSON.parse(readFileSync(file, "utf8")));
  } catch {
    return null;
  }
}

/**
 * The model directory to hand to the training command.
 *
 * Only a completely downloaded model counts: a partial directory would make
 * the training script fail halfway through.
 */
export function adapterModelPath(modelId: string, dataRoot = resolveDataRoot()): string | null {
  return readDownloadedModel(modelId, dataRoot) ? adapterModelDirectory(modelId, dataRoot) : null;
}

/**
 * The files a model needs locally.
 *
 * Everything at the repository root that is weights, tokenizer, config or the
 * licence; READMEs and the git attributes are not needed to load or train.
 */
export function isAdapterModelFile(name: string): boolean {
  if (!name || name.includes("/") || name.includes("\\") || name.startsWith(".")) return false;
  return /\.(safetensors|json|txt|model)$/i.test(name);
}
