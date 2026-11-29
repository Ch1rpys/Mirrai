import { describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

/**
 * The adapter command and its documentation (B9.1 / B9.2).
 *
 * The training stack is installed outside the app's dependencies, so what is
 * guarded here is the packaging and the two default-off switches: the command
 * exists, the documentation lists the dependencies that needed approval and
 * the real-effect caveat, and `status --json` really runs and reports both
 * switches as off out of the box.
 */

const ROOT = resolve(import.meta.dirname, "..");
const TSX = resolve(ROOT, "node_modules/tsx/dist/cli.mjs");

function read(relative: string): string {
  return readFileSync(resolve(ROOT, relative), "utf8");
}

function adapterStatus(env: NodeJS.ProcessEnv): { status: number | null; report: any } {
  const result = spawnSync(process.execPath, [TSX, "scripts/adapter.ts", "status", "--json"], {
    cwd: ROOT,
    encoding: "utf8",
    timeout: 120_000,
    // A non-existent interpreter keeps the dependency probe fast and
    // deterministic; these cases are about the switches, not the machine.
    env: {
      ...process.env,
      MIRRAI_ADAPTER_PYTHON: "/nonexistent-python-for-the-adapter-test",
      DATABASE_URL: "",
      ...env,
    },
  });
  const line = result.stdout.trim().split("\n").filter(Boolean).pop() ?? "{}";
  return { status: result.status, report: JSON.parse(line) };
}

describe("the adapter command", () => {
  it("is in package.json and is the documented entry point", () => {
    const pkg = JSON.parse(read("package.json")) as { scripts?: Record<string, string> };
    expect(pkg.scripts?.adapter).toBe("tsx scripts/adapter.ts");
    expect(read("scripts/adapter.ts")).toContain("pnpm adapter");
  });

  it("documents the dependency approval, both switches and the fallback", () => {
    const docs = read("docs/local-adapter.md");
    expect(docs).toContain("MIRRAI_ADAPTER_TRAINING_APPROVED");
    expect(docs).toContain("MIRRAI_ADAPTER_INFERENCE");
    expect(docs).toContain("MIRRAI_ADAPTER_FUSION");
    expect(docs).toContain("mlx-lm");
    expect(docs).toContain("llama.cpp");
    // The status is now measured on one machine (2026-11-29): the
    // documentation has to state the real training and blind measurement, the
    // honest negatives, and keep the remaining gaps visible.
    expect(docs).toContain("真实训练");
    expect(docs).toContain("盲测");
    expect(docs).toContain("没有测出");
    expect(docs).toContain("Windows");
    expect(docs).toContain("回退");
    expect(docs).toContain("本机");
  });

  it("runs, and reports the adapter switch off by default", () => {
    const { status, report } = adapterStatus({ MIRRAI_ADAPTER_INFERENCE: "", MIRRAI_ADAPTER_FUSION: "" });
    expect(status).toBe(0);
    expect(report.inference.switch).toEqual({ enabled: false, serverUrl: null, reason: "off" });
    expect(report.inference.fusion).toBe(false);
    expect(report.inference.persona).toBeNull();
  });

  it("reports a switch that is on but has a bad address, without sending anything", () => {
    const { status, report } = adapterStatus({
      MIRRAI_ADAPTER_INFERENCE: "on",
      MIRRAI_ADAPTER_SERVER_URL: "http://192.168.1.9:8080/v1",
    });
    expect(status).toBe(0);
    expect(report.inference.switch).toEqual({
      enabled: true,
      serverUrl: null,
      reason: "remote-server-not-allowed",
    });
  });
});
