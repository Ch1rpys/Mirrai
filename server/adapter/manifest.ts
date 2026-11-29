/**
 * Where a trained adapter lives and how it is verified (B9.1).
 *
 * Weights are never committed and never put in the database: they sit under
 * the data root, next to `vapid.json` and the uploads:
 *
 *   <data root>/adapters/<persona id>/adapter.json   the manifest
 *   <data root>/adapters/<persona id>/...            the weights
 *
 * The manifest is the record that the adapter exists, which persona it
 * belongs to, which base model it was trained on, the hash of the exported
 * dataset and the hashes of the weight files. The app never loads the
 * weights by itself — the training command and the local inference backend
 * do — so a corrupt manifest can only make the adapter "not available", not
 * crash the app.
 *
 * Reading and writing are path-checked: the persona id must be a positive
 * integer and every artifact name must be a bare file name, so a manifest
 * cannot point outside its own directory.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { resolveDataRoot } from "../bootstrap/bootstrap";
import type { AdapterArtifact, AdapterManifest } from "./types";

export const ADAPTER_MANIFEST_VERSION = 1;

/** The directory for one persona's adapter. */
export function adapterDirectory(personaId: number, dataRoot = resolveDataRoot()): string {
  if (!Number.isInteger(personaId) || personaId <= 0) {
    throw new Error("The adapter directory needs a positive persona id.");
  }
  return path.join(dataRoot, "adapters", String(personaId));
}

export function adapterManifestPath(personaId: number, dataRoot = resolveDataRoot()): string {
  return path.join(adapterDirectory(personaId, dataRoot), "adapter.json");
}

function isBareName(name: string): boolean {
  return Boolean(name) && !name.includes("/") && !name.includes("\\") && name !== "." && name !== "..";
}

/** SHA-256 of a string, as the manifest and the dataset export use it. */
export function sha256(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

/** SHA-256 of a file on disk; null when it is missing. */
export function fileSha256(file: string): string | null {
  if (!existsSync(file)) return null;
  try {
    return createHash("sha256").update(readFileSync(file)).digest("hex");
  } catch {
    return null;
  }
}

/** The artifact list for a finished run: every named file, hashed. */
export function describeArtifacts(directory: string, names: string[]): AdapterArtifact[] {
  const artifacts: AdapterArtifact[] = [];
  for (const name of names) {
    if (!isBareName(name)) throw new Error(`The adapter artifact name is not a file name: ${name}`);
    const file = path.join(directory, name);
    const hash = fileSha256(file);
    if (!hash) throw new Error(`The training did not produce the artifact ${name}.`);
    artifacts.push({ name, sha256: hash, bytes: statSync(file).size });
  }
  return artifacts;
}

/**
 * Reads a manifest, checking its shape.
 *
 * A file that is not JSON, the wrong version, another persona's id or with
 * an artifact name that escapes the directory is treated as "no adapter"
 * rather than as an error a page has to handle.
 */
export function readAdapterManifest(
  personaId: number,
  dataRoot = resolveDataRoot(),
): AdapterManifest | null {
  const file = adapterManifestPath(personaId, dataRoot);
  if (!existsSync(file)) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  const row = parsed as Record<string, unknown>;
  if (row.version !== ADAPTER_MANIFEST_VERSION) return null;
  if (row.personaId !== personaId) return null;
  if (row.engine !== "mlx" && row.engine !== "peft" && row.engine !== "llama.cpp") return null;
  if (typeof row.baseModel !== "string" || !row.baseModel) return null;
  if (typeof row.datasetSha256 !== "string" || !/^[0-9a-f]{64}$/.test(row.datasetSha256)) return null;
  if (!Array.isArray(row.artifacts)) return null;
  const artifacts: AdapterArtifact[] = [];
  for (const entry of row.artifacts) {
    if (!entry || typeof entry !== "object") return null;
    const artifact = entry as Record<string, unknown>;
    if (typeof artifact.name !== "string" || !isBareName(artifact.name)) return null;
    if (typeof artifact.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(artifact.sha256)) return null;
    if (typeof artifact.bytes !== "number" || !Number.isFinite(artifact.bytes)) return null;
    artifacts.push({ name: artifact.name, sha256: artifact.sha256, bytes: artifact.bytes });
  }
  const examples = typeof row.examples === "number" && Number.isFinite(row.examples) ? row.examples : 0;
  const preferences = typeof row.preferences === "number" && Number.isFinite(row.preferences) ? row.preferences : 0;
  const trainedAt = typeof row.trainedAt === "string" ? row.trainedAt : "";
  // The weights must still be there and unmodified; otherwise this is not a
  // usable adapter, whatever the manifest says.
  const directory = path.dirname(file);
  for (const artifact of artifacts) {
    const actual = fileSha256(path.join(directory, artifact.name));
    if (!actual || actual !== artifact.sha256) return null;
  }
  return {
    version: ADAPTER_MANIFEST_VERSION,
    personaId,
    engine: row.engine,
    baseModel: row.baseModel,
    datasetSha256: row.datasetSha256,
    examples,
    preferences,
    artifacts,
    trainedAt,
  };
}

/** Writes a manifest, creating the directory. Replaces an older adapter. */
export function writeAdapterManifest(
  manifest: AdapterManifest,
  dataRoot = resolveDataRoot(),
): string {
  if (!Number.isInteger(manifest.personaId) || manifest.personaId <= 0) {
    throw new Error("The manifest needs a positive persona id.");
  }
  for (const artifact of manifest.artifacts) {
    if (!isBareName(artifact.name)) {
      throw new Error(`The adapter artifact name is not a file name: ${artifact.name}`);
    }
  }
  const directory = adapterDirectory(manifest.personaId, dataRoot);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const file = path.join(directory, "adapter.json");
  writeFileSync(file, `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o600 });
  return file;
}

export type AdapterStatus =
  | { state: "trained"; manifest: AdapterManifest }
  | { state: "not-trained" }
  | { state: "invalid" };

/** What the CLI and a future settings page show. */
export function adapterStatus(personaId: number, dataRoot = resolveDataRoot()): AdapterStatus {
  const file = adapterManifestPath(personaId, dataRoot);
  if (!existsSync(file)) return { state: "not-trained" };
  const manifest = readAdapterManifest(personaId, dataRoot);
  return manifest ? { state: "trained", manifest } : { state: "invalid" };
}
