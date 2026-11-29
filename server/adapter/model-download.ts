/**
 * Downloading a local instruct model (B9.1).
 *
 * Hugging Face weight files are usually several gigabytes, so this is a real
 * downloader rather than `fetch().arrayBuffer()`: it lists the repository at a
 * pinned revision, downloads one file at a time with progress, resumes a
 * `.part` file with an HTTP `Range` request, verifies the LFS SHA-256 when the
 * repository publishes one, and writes a completion manifest only after every
 * byte is on disk. The URL is the region's endpoint (the official host, or the
 * mainland mirror) and the same file can resume from the other one, because it
 * is the same content.
 *
 * The caller owns the job/progress UI; this function is a plain async function
 * with an injectable `fetch` and an `AbortSignal`, which is what the tests use.
 */
import { createHash, type Hash } from "node:crypto";
import {
  createReadStream,
  createWriteStream,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { once } from "node:events";
import { Readable } from "node:stream";
import { resolveDataRoot } from "../bootstrap/bootstrap";
import {
  MODEL_MANIFEST_FILE,
  adapterModelDirectory,
  isAdapterModelFile,
  type AdapterModelSpec,
  type DownloadedModel,
  type DownloadedModelFile,
} from "./model-registry";
import { HUGGING_FACE_ENDPOINTS } from "./mirrors";
import type { AdapterRegion } from "./state";

export interface ModelDownloadProgress {
  modelId: string;
  file: string;
  filesDone: number;
  filesTotal: number;
  bytesDone: number;
  totalBytes: number;
  percent: number;
  /** Average speed since the download started, for the progress line. */
  speedBytesPerSecond: number;
  /** Seconds left at that average speed; null before any bytes arrive. */
  etaSeconds: number | null;
}

export interface ModelDownloadDeps {
  dataRoot?: string;
  region?: AdapterRegion;
  /** Extra endpoints tried after the region's endpoint (resume-friendly). */
  endpoints?: string[];
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
  onProgress?: (progress: ModelDownloadProgress) => void;
  now?: () => Date;
  logger?: (line: string) => void;
  /** How many times one file is retried on a network error. */
  retries?: number;
}

interface RemoteFile {
  name: string;
  bytes: number;
  sha256: string | null;
}

function hashOfFile(file: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash("sha256");
    const stream = createReadStream(file);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("error", reject);
    stream.on("end", () => resolve(hash.digest("hex")));
  });
}

function parseSiblings(raw: unknown): RemoteFile[] {
  if (!raw || typeof raw !== "object") throw new Error("The model API answer has no file list.");
  const siblings = (raw as { siblings?: unknown }).siblings;
  if (!Array.isArray(siblings)) throw new Error("The model API answer has no file list.");
  const files: RemoteFile[] = [];
  for (const entry of siblings) {
    if (!entry || typeof entry !== "object") continue;
    const row = entry as Record<string, unknown>;
    const name = typeof row.rfilename === "string" ? row.rfilename : "";
    if (!isAdapterModelFile(name)) continue;
    const size = typeof row.size === "number" ? row.size : Number(row.size);
    if (!Number.isFinite(size) || size <= 0) continue;
    const lfs = row.lfs && typeof row.lfs === "object" ? (row.lfs as Record<string, unknown>) : null;
    const sha256 = lfs && typeof lfs.sha256 === "string" ? lfs.sha256 : null;
    files.push({ name, bytes: Math.round(size), sha256 });
  }
  return files;
}

/** Fetches the pinned file list, trying the endpoints in order. */
async function listModelFiles(
  model: AdapterModelSpec,
  endpoints: string[],
  fetchImpl: typeof fetch,
  signal: AbortSignal | undefined,
  logger: (line: string) => void,
): Promise<{ files: RemoteFile[]; endpoint: string }> {
  let lastError: unknown = null;
  for (const endpoint of endpoints) {
    const url = `${endpoint.replace(/\/+$/, "")}/api/models/${model.repo}?blobs=true&revision=${encodeURIComponent(model.revision)}`;
    try {
      const response = await fetchImpl(url, {
        redirect: "follow",
        ...(signal ? { signal } : {}),
        headers: { accept: "application/json" },
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const files = parseSiblings(await response.json());
      if (!files.length) throw new Error("no downloadable model files at this revision");
      return { files, endpoint };
    } catch (error) {
      lastError = error;
      logger(`[Adapter model] ${endpoint} did not answer: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  throw new Error(`Could not list the model files: ${lastError instanceof Error ? lastError.message : String(lastError)}`);
}

interface DownloadOneOptions {
  url: (endpoint: string) => string;
  endpoints: string[];
  target: string;
  expectedBytes: number;
  expectedSha256: string | null;
  fetchImpl: typeof fetch;
  signal: AbortSignal | undefined;
  onBytes: (delta: number) => void;
  retries: number;
  logger: (line: string) => void;
}

function openHashForExisting(file: string): Promise<Hash> {
  return new Promise((resolve, reject) => {
    const hash = createHash("sha256");
    const stream = createReadStream(file);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("error", reject);
    stream.on("end", () => resolve(hash));
  });
}

/** Downloads one file, resuming the `.part` when it exists. */
async function downloadOne(options: DownloadOneOptions): Promise<DownloadedModelFile> {
  const { target, expectedBytes, expectedSha256, fetchImpl, signal, onBytes } = options;
  const part = `${target}.part`;
  let attempt = 0;
  let lastError: unknown = null;
  while (attempt <= options.retries) {
    attempt += 1;
    let start = existsSync(part) ? statSync(part).size : 0;
    if (start > expectedBytes) {
      rmSync(part, { force: true });
      start = 0;
    }
    if (start === expectedBytes) {
      const hash = await openHashForExisting(part);
      const digest = hash.digest("hex");
      if (expectedSha256 && digest !== expectedSha256) {
        rmSync(part, { force: true });
        lastError = new Error("The resumed file does not match the published SHA-256.");
        continue;
      }
      renameSync(part, target);
      return { name: path.basename(target), bytes: expectedBytes, sha256: digest };
    }
    const endpoint = options.endpoints[(attempt - 1) % options.endpoints.length]!;
    try {
      const headers: Record<string, string> = {};
      if (start > 0) headers.Range = `bytes=${start}-`;
      const response = await fetchImpl(options.url(endpoint), {
        redirect: "follow",
        ...(signal ? { signal } : {}),
        headers,
      });
      if (response.status === 416) {
        // The server says the range is already complete; verify and finish.
        if (start === expectedBytes) continue;
        rmSync(part, { force: true });
        throw new Error("The server refused the resume range.");
      }
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      if (!response.body) throw new Error("The response has no body.");

      let hash: Hash;
      if (response.status === 206 && start > 0) {
        hash = await openHashForExisting(part);
      } else {
        // A 200 means the server ignored the range; start over.
        start = 0;
        rmSync(part, { force: true });
        hash = createHash("sha256");
      }
      const stream = createWriteStream(part, { flags: start > 0 ? "a" : "w", mode: 0o600 });
      let received = start;
      try {
        for await (const chunk of Readable.fromWeb(response.body as never)) {
          if (signal?.aborted) throw new Error("aborted");
          const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
          hash.update(buffer);
          if (!stream.write(buffer)) await once(stream, "drain");
          received += buffer.length;
          onBytes(buffer.length);
          if (received > expectedBytes) throw new Error("The server sent more bytes than the file should have.");
        }
      } finally {
        stream.end();
        await once(stream, "close");
      }
      if (received !== expectedBytes) {
        throw new Error(`The download ended at ${received} of ${expectedBytes} bytes.`);
      }
      const digest = hash.digest("hex");
      if (expectedSha256 && digest !== expectedSha256) {
        rmSync(part, { force: true });
        throw new Error("The downloaded file does not match the published SHA-256.");
      }
      renameSync(part, target);
      return { name: path.basename(target), bytes: expectedBytes, sha256: digest };
    } catch (error) {
      lastError = error;
      if (signal?.aborted) throw error;
      options.logger(`[Adapter model] ${path.basename(target)} attempt ${attempt} failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

/**
 * Downloads a model completely.
 *
 * Returns the completion manifest that was written. Existing complete files
 * are verified rather than re-downloaded, so pressing the button again after
 * an interruption continues where it stopped.
 */
export async function downloadAdapterModel(
  model: AdapterModelSpec,
  deps: ModelDownloadDeps = {},
): Promise<DownloadedModel> {
  const dataRoot = deps.dataRoot ?? resolveDataRoot();
  const region = deps.region ?? "global";
  const logger = deps.logger ?? (() => undefined);
  const fetchImpl = deps.fetchImpl ?? fetch;
  const endpoints = [
    ...(deps.endpoints ?? []),
    HUGGING_FACE_ENDPOINTS[region],
    HUGGING_FACE_ENDPOINTS[region === "cn" ? "global" : "cn"],
  ].filter((endpoint, index, all) => all.indexOf(endpoint) === index);
  const list = await listModelFiles(model, endpoints, fetchImpl, deps.signal, logger);
  const directory = adapterModelDirectory(model.id, dataRoot);
  mkdirSync(directory, { recursive: true, mode: 0o700 });

  const totalBytes = list.files.reduce((sum, file) => sum + file.bytes, 0);
  const downloaded: DownloadedModelFile[] = [];
  const startedAt = Date.now();
  let bytesDone = 0;
  /** The progress line: bytes, percent, average speed and ETA. */
  const progress = (file: string, filesDone: number): ModelDownloadProgress => {
    const seconds = Math.max(0.001, (Date.now() - startedAt) / 1_000);
    const speed = bytesDone / seconds;
    return {
      modelId: model.id,
      file,
      filesDone,
      filesTotal: list.files.length,
      bytesDone,
      totalBytes,
      percent: Math.min(100, Math.round((bytesDone / totalBytes) * 100)),
      speedBytesPerSecond: Math.round(speed),
      etaSeconds: speed > 0 ? Math.ceil((totalBytes - bytesDone) / speed) : null,
    };
  };
  for (const [index, file] of list.files.entries()) {
    const target = path.join(directory, file.name);
    let existing: DownloadedModelFile | null = null;
    if (existsSync(target) && statSync(target).size === file.bytes) {
      const digest = await hashOfFile(target);
      if (!file.sha256 || digest === file.sha256) {
        existing = { name: file.name, bytes: file.bytes, sha256: digest };
      } else {
        rmSync(target, { force: true });
      }
    }
    if (existing) {
      downloaded.push(existing);
      bytesDone += file.bytes;
      deps.onProgress?.(progress(file.name, index + 1));
      continue;
    }
    const result = await downloadOne({
      url: (endpoint) => `${endpoint.replace(/\/+$/, "")}/${model.repo}/resolve/${encodeURIComponent(model.revision)}/${encodeURIComponent(file.name)}?download=true`,
      endpoints,
      target,
      expectedBytes: file.bytes,
      expectedSha256: file.sha256,
      fetchImpl,
      signal: deps.signal,
      onBytes: (delta) => {
        bytesDone += delta;
        deps.onProgress?.(progress(file.name, index));
      },
      retries: deps.retries ?? 3,
      logger,
    });
    downloaded.push(result);
  }

  const manifest: DownloadedModel = {
    version: 1,
    id: model.id,
    repo: model.repo,
    revision: model.revision,
    endpoint: list.endpoint,
    files: downloaded,
    downloadedAt: (deps.now?.() ?? new Date()).toISOString(),
  };
  const file = path.join(directory, MODEL_MANIFEST_FILE);
  const temporary = `${file}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o600 });
  renameSync(temporary, file);
  return manifest;
}

/** Reads a local model file's text, for a caller that needs the tokenizer config. */
export function readModelFile(modelId: string, name: string, dataRoot = resolveDataRoot()): string | null {
  if (!isAdapterModelFile(name)) return null;
  const file = path.join(adapterModelDirectory(modelId, dataRoot), name);
  if (!existsSync(file)) return null;
  try {
    return readFileSync(file, "utf8");
  } catch {
    return null;
  }
}
