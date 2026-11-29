import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { AdapterJobManager } from "./jobs";

/**
 * The background job manager (B9.1).
 *
 * The settings page polls these jobs; the cases that matter are "progress and
 * logs reach the view", "a failure is a failed job rather than a lost
 * promise", "cancel actually signals the runner", and "a restart does not
 * leave a job running forever".
 */

const roots: string[] = [];
function tempRoot(): string {
  const root = mkdtempSync(path.join(os.tmpdir(), "mirrai-adapter-jobs-"));
  roots.push(root);
  return root;
}
afterEach(() => {
  while (roots.length) rmSync(roots.pop()!, { recursive: true, force: true });
});

describe("AdapterJobManager", () => {
  it("reports progress and logs, then a succeeded job", async () => {
    const manager = new AdapterJobManager({ persist: false });
    const view = manager.start("model-download", "Download a model", async (reporter) => {
      reporter.progress({ phase: "download", percent: 42, detail: "4.2 of 10 GB" });
      reporter.log("one file done");
      return { modelId: "qwen" };
    });
    expect(view.status).toBe("running");
    const done = await manager.wait(view.id);
    expect(done?.status).toBe("succeeded");
    expect(done?.progress.percent).toBe(100);
    expect(done?.logs).toContain("one file done");
    expect(done?.result).toEqual({ modelId: "qwen" });
  });

  it("turns a thrown error into a failed job", async () => {
    const manager = new AdapterJobManager({ persist: false });
    const view = manager.start("training", "Train", async () => {
      throw new Error("not enough records");
    });
    const done = await manager.wait(view.id);
    expect(done?.status).toBe("failed");
    expect(done?.error).toContain("not enough records");
  });

  it("cancels through the signal the runner receives", async () => {
    const manager = new AdapterJobManager({ persist: false });
    const view = manager.start("acceleration", "Install", async (_reporter, signal) => {
      await new Promise<void>((resolve) => {
        if (signal.aborted) return resolve();
        signal.addEventListener("abort", () => resolve(), { once: true });
      });
      throw new Error("aborted");
    });
    manager.cancel(view.id);
    const done = await manager.wait(view.id);
    expect(done?.status).toBe("cancelled");
  });

  it("marks a snapshot that was running at restart as failed, not running", () => {
    const dataRoot = tempRoot();
    const id = "snapshot-1";
    const directory = path.join(dataRoot, "adapter", "jobs");
    mkdirSync(directory, { recursive: true });
    writeFileSync(path.join(directory, `${id}.json`), JSON.stringify({
      id,
      kind: "model-download",
      title: "Download",
      status: "running",
      createdAt: "2026-11-29T00:00:00.000Z",
      updatedAt: "2026-11-29T00:01:00.000Z",
      progress: { phase: "download", percent: 40, detail: "4 of 10 GB" },
      logs: [],
    }));
    const manager = new AdapterJobManager({ dataRoot, persist: true });
    const restored = manager.get(id);
    expect(restored?.status).toBe("failed");
    expect(restored?.error).toContain("restarted");
    expect(manager.latest("model-download")?.id).toBe(id);
    expect(manager.list(10).some((job) => job.id === id)).toBe(true);
  });

  it("lists live jobs before history, newest first", async () => {
    const manager = new AdapterJobManager({ persist: false });
    const older = manager.start("model-download", "older", async () => undefined);
    const newer = manager.start("training", "newer", async () => undefined);
    await manager.wait(older.id);
    await manager.wait(newer.id);
    const list = manager.list(5);
    expect(list.map((job) => job.kind)).toEqual(["training", "model-download"]);
  });
});
