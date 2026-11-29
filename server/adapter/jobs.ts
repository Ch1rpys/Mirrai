/**
 * The long-running adapter jobs (B9.1).
 *
 * Model download, training and the optional GPU build can take minutes to
 * hours. They run in the background, the settings page polls their state, and
 * a job can be cancelled. There is one process (the app server), so the live
 * registry is in memory; a small snapshot is also written under
 * `<data root>/adapter/jobs/` so a restart shows the last state instead of a
 * blank page (a job that was running during the restart is marked interrupted
 * on the next read, not left "running" forever).
 *
 * The runner is a plain async function that receives a signal and a reporter;
 * this module knows nothing about models, POST bodies or the database.
 */
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { resolveDataRoot } from "../bootstrap/bootstrap";
import { adapterStateDirectory } from "./state";

export type AdapterJobKind = "model-download" | "training" | "acceleration";
export type AdapterJobStatus = "queued" | "running" | "succeeded" | "failed" | "cancelled";

export interface AdapterJobProgress {
  /** A short phase name ("model files", "training", "verifying the GPU"). */
  phase: string;
  /** 0–100 when a total is known; null for an indeterminate step. */
  percent: number | null;
  /** A detail line under the phase, e.g. "12.3 of 15.2 GB". */
  detail: string | null;
}

export interface AdapterJobView {
  id: string;
  kind: AdapterJobKind;
  title: string;
  status: AdapterJobStatus;
  createdAt: string;
  updatedAt: string;
  progress: AdapterJobProgress;
  /** The last few status lines; never record text. */
  logs: string[];
  result?: Record<string, unknown>;
  error?: string;
}

export interface AdapterJobReporter {
  progress(update: Partial<AdapterJobProgress>): void;
  log(line: string): void;
}

export type AdapterJobRunner = (
  reporter: AdapterJobReporter,
  signal: AbortSignal,
) => Promise<Record<string, unknown> | void>;

interface MutableJob extends AdapterJobView {
  controller: AbortController;
  runner: Promise<void>;
}

/** Keep the logs bounded; the UI only shows the tail. */
export const ADAPTER_JOB_MAX_LOGS = 200;
/** Keep this many job snapshots on disk. */
export const ADAPTER_JOB_HISTORY = 20;

let sequence = 0;

function jobId(now: Date): string {
  sequence = (sequence + 1) % 10_000;
  return `${now.getTime().toString(36)}-${sequence.toString(36)}`;
}

export class AdapterJobManager {
  private readonly jobs = new Map<string, MutableJob>();

  constructor(private readonly options: {
    dataRoot?: string;
    now?: () => Date;
    /** A test can keep everything in memory. */
    persist?: boolean;
  } = {}) {}

  private now(): Date {
    return this.options.now?.() ?? new Date();
  }

  private directory(): string {
    return path.join(adapterStateDirectory(this.options.dataRoot ?? resolveDataRoot()), "jobs");
  }

  /** The live job, or a snapshot restored from disk. */
  get(id: string): AdapterJobView | null {
    const live = this.jobs.get(id);
    if (live) return this.view(live);
    return this.readSnapshot(id);
  }

  /** The live jobs first, newest first, then the disk history. */
  list(limit = 20): AdapterJobView[] {
    // The Map keeps insertion order; reversing it is "newest started first",
    // which stays right even when two jobs start in the same millisecond.
    const live = [...this.jobs.values()].reverse().map((job) => this.view(job));
    const seen = new Set(live.map((job) => job.id));
    const history = this.readSnapshots()
      .filter((job) => !seen.has(job.id))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return [...live, ...history].slice(0, Math.max(1, limit));
  }

  /** The most recent job of a kind, live or persisted. */
  latest(kind: AdapterJobKind): AdapterJobView | null {
    return this.list(50).find((job) => job.kind === kind) ?? null;
  }

  start(kind: AdapterJobKind, title: string, runner: AdapterJobRunner): AdapterJobView {
    const now = this.now().toISOString();
    const job: MutableJob = {
      id: jobId(new Date()),
      kind,
      title,
      status: "queued",
      createdAt: now,
      updatedAt: now,
      progress: { phase: "queued", percent: null, detail: null },
      logs: [],
      controller: new AbortController(),
      runner: Promise.resolve(),
    };
    this.jobs.set(job.id, job);
    this.persist(job);
    job.status = "running";
    job.progress.phase = "starting";
    job.updatedAt = this.now().toISOString();
    this.persist(job);
    const reporter: AdapterJobReporter = {
      progress: (update) => {
        if (job.status !== "running") return;
        job.progress = { ...job.progress, ...update };
        job.updatedAt = this.now().toISOString();
        this.persist(job);
      },
      log: (line) => {
        if (!line.trim()) return;
        job.logs.push(line.slice(0, 2_000));
        if (job.logs.length > ADAPTER_JOB_MAX_LOGS) job.logs.splice(0, job.logs.length - ADAPTER_JOB_MAX_LOGS);
        job.updatedAt = this.now().toISOString();
      },
    };
    job.runner = (async () => {
      try {
        const result = await runner(reporter, job.controller.signal);
        if (job.controller.signal.aborted) {
          job.status = "cancelled";
          job.progress = { phase: "cancelled", percent: null, detail: null };
        } else {
          job.status = "succeeded";
          job.progress = { phase: "done", percent: 100, detail: null };
          if (result) job.result = result;
        }
      } catch (error) {
        if (job.controller.signal.aborted) {
          job.status = "cancelled";
          job.progress = { phase: "cancelled", percent: null, detail: null };
        } else {
          job.status = "failed";
          job.error = error instanceof Error ? error.message : String(error);
          job.progress = { phase: "failed", percent: null, detail: job.error };
        }
      } finally {
        job.updatedAt = this.now().toISOString();
        this.persist(job);
      }
    })();
    return this.view(job);
  }

  /** Asks a running job to stop; the runner decides how quickly. */
  cancel(id: string): AdapterJobView | null {
    const job = this.jobs.get(id);
    if (!job) return this.readSnapshot(id);
    if (job.status === "running" || job.status === "queued") {
      job.controller.abort();
      job.logs.push("Cancellation requested.");
      job.updatedAt = this.now().toISOString();
      this.persist(job);
    }
    return this.view(job);
  }

  /** Waits for a job; used by tests and the CLI route. */
  async wait(id: string): Promise<AdapterJobView | null> {
    const job = this.jobs.get(id);
    if (job) await job.runner;
    return this.get(id);
  }

  private view(job: MutableJob): AdapterJobView {
    return {
      id: job.id,
      kind: job.kind,
      title: job.title,
      status: job.status,
      createdAt: job.createdAt,
      updatedAt: job.updatedAt,
      progress: job.progress,
      logs: [...job.logs],
      ...(job.result ? { result: job.result } : {}),
      ...(job.error ? { error: job.error } : {}),
    };
  }

  private persist(job: MutableJob): void {
    if (this.options.persist === false) return;
    try {
      const directory = this.directory();
      mkdirSync(directory, { recursive: true, mode: 0o700 });
      writeFileSync(path.join(directory, `${job.id}.json`), `${JSON.stringify(this.view(job), null, 2)}\n`, { mode: 0o600 });
      this.trimHistory();
    } catch {
      // A snapshot is a convenience; a read-only data root must not fail a job.
    }
  }

  private trimHistory(): void {
    const directory = this.directory();
    let entries: string[] = [];
    try {
      entries = readdirSync(directory).filter((name) => name.endsWith(".json"));
    } catch {
      return;
    }
    if (entries.length <= ADAPTER_JOB_HISTORY) return;
    const views = entries
      .map((name) => this.readSnapshot(name.replace(/\.json$/, "")))
      .filter((view): view is AdapterJobView => view !== null)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    for (const stale of views.slice(ADAPTER_JOB_HISTORY)) {
      try {
        rmSync(path.join(directory, `${stale.id}.json`), { force: true });
      } catch {
        // Best effort.
      }
    }
  }

  private readSnapshot(id: string): AdapterJobView | null {
    if (!/^[a-z0-9-]+$/i.test(id)) return null;
    try {
      const raw = JSON.parse(readFileSync(path.join(this.directory(), `${id}.json`), "utf8"));
      if (!raw || typeof raw !== "object") return null;
      const row = raw as Record<string, unknown>;
      if (typeof row.id !== "string" || typeof row.kind !== "string" || typeof row.status !== "string") return null;
      const status = row.status as AdapterJobStatus;
      return {
        ...(row as unknown as AdapterJobView),
        // A snapshot that was running when the process died is not running now.
        status: status === "running" || status === "queued" ? "failed" : status,
        ...(status === "running" || status === "queued"
          ? { error: "The app restarted while this job was running; start it again." }
          : {}),
      };
    } catch {
      return null;
    }
  }

  private readSnapshots(): AdapterJobView[] {
    try {
      return readdirSync(this.directory())
        .filter((name) => name.endsWith(".json"))
        .map((name) => this.readSnapshot(name.replace(/\.json$/, "")))
        .filter((view): view is AdapterJobView => view !== null);
    } catch {
      return [];
    }
  }
}

/** The process-wide manager the routes use. */
export const adapterJobs = new AdapterJobManager();
