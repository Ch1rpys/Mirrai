/**
 * The adapter's small state files (B9.1).
 *
 * The machine-wide choices — the download region, the user's explicit
 * approval for a training run or an accelerator install, the last runtime
 * install result — are not records and do not belong in the database. They
 * live under `<data root>/adapter/` as small JSON files, written atomically
 * and 0600, exactly like the adapter manifest and the tone summary.
 *
 * Reading is defensive: a corrupt or foreign state file is "not set", never
 * an error that blocks a turn or a settings page.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { resolveDataRoot } from "../bootstrap/bootstrap";

/** The directory for the adapter's small state files. */
export function adapterStateDirectory(dataRoot = resolveDataRoot()): string {
  return path.join(dataRoot, "adapter");
}

function statePath(name: string, dataRoot = resolveDataRoot()): string {
  if (!/^[a-z0-9-]+\.json$/.test(name)) throw new Error(`Bad adapter state file name: ${name}`);
  return path.join(adapterStateDirectory(dataRoot), name);
}

/** Reads one state file, or null when absent/corrupt/for another shape. */
export function readAdapterState<T>(
  name: string,
  validate: (value: unknown) => T | null,
  dataRoot = resolveDataRoot(),
): T | null {
  const file = statePath(name, dataRoot);
  if (!existsSync(file)) return null;
  try {
    return validate(JSON.parse(readFileSync(file, "utf8")));
  } catch {
    return null;
  }
}

/** Writes one state file atomically (temp file + rename), 0600. */
export function writeAdapterState<T>(name: string, value: T, dataRoot = resolveDataRoot()): string {
  const file = statePath(name, dataRoot);
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const temporary = `${file}.${process.pid}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  renameSync(temporary, file);
  return file;
}

// ─── Region ─────────────────────────────────────────────────────────────────

/** The two download regions the settings page offers. */
export type AdapterRegion = "cn" | "global";

export interface AdapterRegionState {
  region: AdapterRegion;
  chosenAt: string;
}

export const ADAPTER_REGION_FILE = "region.json";

function validateRegion(value: unknown): AdapterRegionState | null {
  if (!value || typeof value !== "object") return null;
  const row = value as Record<string, unknown>;
  if (row.region !== "cn" && row.region !== "global") return null;
  if (typeof row.chosenAt !== "string" || !row.chosenAt) return null;
  return { region: row.region, chosenAt: row.chosenAt };
}

export function readAdapterRegion(dataRoot = resolveDataRoot()): AdapterRegionState | null {
  return readAdapterState(ADAPTER_REGION_FILE, validateRegion, dataRoot);
}

export function writeAdapterRegion(
  region: AdapterRegion,
  options: { dataRoot?: string; now?: () => Date } = {},
): AdapterRegionState {
  const state: AdapterRegionState = {
    region,
    chosenAt: (options.now?.() ?? new Date()).toISOString(),
  };
  writeAdapterState(ADAPTER_REGION_FILE, state, options.dataRoot ?? resolveDataRoot());
  return state;
}

// ─── Approval ───────────────────────────────────────────────────────────────

/** What the user approved; the versions make a stale approval not count. */
export interface AdapterApproval {
  approvedAt: string;
  /** `training` runs the local training; `acceleration` installs a GPU build. */
  action: "training" | "acceleration";
  /** The engine the approval was shown for. */
  engine?: string;
  /** The local model the training was approved for. */
  modelId?: string;
  /** `nvidia-cuda` / `amd-rocm` for an acceleration install. */
  accelerator?: string;
}

export const ADAPTER_APPROVAL_FILE = "approval.json";

function validateApproval(value: unknown): AdapterApproval | null {
  if (!value || typeof value !== "object") return null;
  const row = value as Record<string, unknown>;
  if (row.action !== "training" && row.action !== "acceleration") return null;
  const approvedAt = typeof row.approvedAt === "string" ? row.approvedAt : "";
  if (!approvedAt) return null;
  return {
    approvedAt,
    action: row.action,
    ...(typeof row.engine === "string" ? { engine: row.engine } : {}),
    ...(typeof row.modelId === "string" ? { modelId: row.modelId } : {}),
    ...(typeof row.accelerator === "string" ? { accelerator: row.accelerator } : {}),
  };
}

/** The latest approval, whichever action it was for. */
export function readAdapterApproval(dataRoot = resolveDataRoot()): AdapterApproval | null {
  return readAdapterState(ADAPTER_APPROVAL_FILE, validateApproval, dataRoot);
}

export function writeAdapterApproval(
  approval: Omit<AdapterApproval, "approvedAt">,
  options: { dataRoot?: string; now?: () => Date } = {},
): AdapterApproval {
  const value: AdapterApproval = {
    ...approval,
    approvedAt: (options.now?.() ?? new Date()).toISOString(),
  };
  writeAdapterState(ADAPTER_APPROVAL_FILE, value, options.dataRoot ?? resolveDataRoot());
  return value;
}

export function clearAdapterApproval(dataRoot = resolveDataRoot()): void {
  const file = statePath(ADAPTER_APPROVAL_FILE, dataRoot);
  try {
    if (existsSync(file)) writeFileSync(file, "", { mode: 0o600 });
  } catch {
    // Nothing to clear is not an error.
  }
}
