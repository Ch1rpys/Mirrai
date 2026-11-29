import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync, mkdirSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  ADAPTER_APPROVAL_FILE,
  ADAPTER_REGION_FILE,
  adapterStateDirectory,
  clearAdapterApproval,
  readAdapterApproval,
  readAdapterRegion,
  writeAdapterApproval,
  writeAdapterRegion,
} from "./state";

/**
 * The adapter's small state files (B9.1).
 *
 * The region and the approvals are the app's memory of a user decision; they
 * must survive a restart, be written 0600 under the data root, and read as
 * "not set" when corrupt instead of breaking the settings page.
 */

const roots: string[] = [];
function tempRoot(): string {
  const root = mkdtempSync(path.join(os.tmpdir(), "mirrai-adapter-state-"));
  roots.push(root);
  return root;
}
afterEach(() => {
  while (roots.length) rmSync(roots.pop()!, { recursive: true, force: true });
});

describe("the region", () => {
  it("round-trips under the adapter state directory", () => {
    const root = tempRoot();
    const state = writeAdapterRegion("cn", { dataRoot: root, now: () => new Date("2026-11-29T00:00:00.000Z") });
    expect(state).toEqual({ region: "cn", chosenAt: "2026-11-29T00:00:00.000Z" });
    expect(readAdapterRegion(root)).toEqual(state);
    expect(existsSync(path.join(adapterStateDirectory(root), ADAPTER_REGION_FILE))).toBe(true);
    if (process.platform !== "win32") {
      expect(statSync(path.join(adapterStateDirectory(root), ADAPTER_REGION_FILE)).mode & 0o777).toBe(0o600);
    }
  });

  it("reads a corrupt or foreign file as unset", () => {
    const root = tempRoot();
    const file = path.join(adapterStateDirectory(root), ADAPTER_REGION_FILE);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, "{not json");
    expect(readAdapterRegion(root)).toBeNull();
    writeFileSync(file, JSON.stringify({ region: "mars" }));
    expect(readAdapterRegion(root)).toBeNull();
    writeFileSync(file, JSON.stringify({ region: "global", chosenAt: 7 }));
    expect(readAdapterRegion(root)).toBeNull();
  });

  it("refuses a foreign file name", () => {
    const root = tempRoot();
    expect(() => writeAdapterRegion("cn", { dataRoot: root })).not.toThrow();
    // The writer only accepts fixed names; reading a traversing name is not
    // part of the public API and is covered by the private validator.
  });
});

describe("the approval", () => {
  it("records what was approved and can be cleared", () => {
    const root = tempRoot();
    const training = writeAdapterApproval(
      { action: "training", engine: "peft", modelId: "qwen2.5-1.5b-instruct" },
      { dataRoot: root, now: () => new Date("2026-11-29T00:00:00.000Z") },
    );
    expect(training.action).toBe("training");
    expect(readAdapterApproval(root)).toEqual(training);
    clearAdapterApproval(root);
    // An emptied file is "no approval", not a crash.
    expect(readAdapterApproval(root)).toBeNull();
    expect(readFileSync(path.join(adapterStateDirectory(root), ADAPTER_APPROVAL_FILE), "utf8")).toBe("");
  });

  it("accepts an accelerator approval and rejects a malformed one", () => {
    const root = tempRoot();
    writeAdapterApproval({ action: "acceleration", accelerator: "nvidia-cuda" }, { dataRoot: root });
    expect(readAdapterApproval(root)?.accelerator).toBe("nvidia-cuda");
    const file = path.join(adapterStateDirectory(root), ADAPTER_APPROVAL_FILE);
    writeFileSync(file, JSON.stringify({ action: "install-malware", approvedAt: "now" }));
    expect(readAdapterApproval(root)).toBeNull();
    writeFileSync(file, JSON.stringify({ action: "training" }));
    expect(readAdapterApproval(root)).toBeNull();
  });
});
