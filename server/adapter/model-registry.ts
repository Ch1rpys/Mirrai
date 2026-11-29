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
  /** The download size from the repository's file list, in MB (decimal). */
  approxDownloadMb: number;
  /** The RAM the training/inference needs, conservatively. */
  minRamMb: number;
  recommendedFor: "cpu" | "gpu";
  label: LocalizedText;
  note: LocalizedText;
}

export const ADAPTER_MODELS: AdapterModelSpec[] = [
  {
    id: "qwen2.5-1.5b-instruct",
    repo: "Qwen/Qwen2.5-1.5B-Instruct",
    revision: "989aa7980e4cf806f80c7fef2b1adb7bc71aa306",
    license: "Apache-2.0",
    approxDownloadMb: 3_099,
    minRamMb: 8 * 1024,
    recommendedFor: "cpu",
    label: {
      zh: "Qwen2.5-1.5B-Instruct（轻量，CPU 也能训练）",
      en: "Qwen2.5-1.5B-Instruct (small; trains on a CPU)",
    },
    note: {
      zh: "约 3.1 GB；CPU 训练慢但能跑，适合先验证整条链路。Apache-2.0。",
      en: "About 3.1 GB; CPU training is slow but works, good for checking the whole chain. Apache-2.0.",
    },
  },
  {
    id: "qwen2.5-7b-instruct",
    repo: "Qwen/Qwen2.5-7B-Instruct",
    revision: "a09a35458c702b33eeacc393d103063234e8bc28",
    license: "Apache-2.0",
    approxDownloadMb: 15_243,
    minRamMb: 24 * 1024,
    recommendedFor: "gpu",
    label: {
      zh: "Qwen2.5-7B-Instruct（推荐的 GPU 模型）",
      en: "Qwen2.5-7B-Instruct (the recommended GPU model)",
    },
    note: {
      zh: "约 15 GB；用 NVIDIA/AMD 显卡训练与推理才现实。Apache-2.0。",
      en: "About 15 GB; realistic only with an NVIDIA/AMD GPU. Apache-2.0.",
    },
  },
];

/** The model with this id, or null. */
export function adapterModelById(id: string): AdapterModelSpec | null {
  return ADAPTER_MODELS.find((model) => model.id === id) ?? null;
}

/**
 * Which model the machine should start with.
 *
 * A CPU-only machine gets the small one; a machine with a usable accelerator
 * gets the 7B, because that is the one whose voice is worth the download.
 */
export function recommendedAdapterModel(hardware: Pick<HardwareReport, "accelerator" | "totalMemoryMb">): AdapterModelSpec {
  if (hardware.accelerator !== "cpu" && hardware.totalMemoryMb >= 24 * 1024) {
    return adapterModelById("qwen2.5-7b-instruct")!;
  }
  return adapterModelById("qwen2.5-1.5b-instruct")!;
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
