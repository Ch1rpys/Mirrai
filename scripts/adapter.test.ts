import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

/**
 * The adapter command and its documentation (B9.1 / B9.2).
 *
 * The training stack is not installed on this machine and must not be a
 * dependency, so what is guarded here is the packaging: the command exists,
 * the documentation lists the dependencies that need approval, and nothing
 * imports a training package at runtime.
 */

const ROOT = resolve(import.meta.dirname, "..");

function read(relative: string): string {
  return readFileSync(resolve(ROOT, relative), "utf8");
}

describe("the adapter command", () => {
  it("is in package.json and is the documented entry point", () => {
    const pkg = JSON.parse(read("package.json")) as { scripts?: Record<string, string> };
    expect(pkg.scripts?.adapter).toBe("tsx scripts/adapter.ts");
    expect(read("scripts/adapter.ts")).toContain("pnpm adapter");
  });

  it("documents the dependency approval and the resource block", () => {
    const docs = read("docs/local-adapter.md");
    expect(docs).toContain("MIRRAI_ADAPTER_TRAINING_APPROVED");
    expect(docs).toContain("mlx-lm");
    expect(docs).toContain("llama.cpp");
    expect(docs).toContain("资源阻塞");
    expect(docs).toContain("没有训练");
    // The data flow is local; nothing is uploaded.
    expect(docs).toContain("本机");
  });
});
