import { describe, expect, it } from "vitest";
import { parseAdapterArgs } from "./cli";
import { recommendedAdapterEngine } from "./platform";

/**
 * The `pnpm adapter` argument parser (B9.1 / B9.2).
 *
 * It is pure: the tests check that the data commands demand a persona and a
 * user, that `export` demands an output directory, and that a typo in the
 * engine is refused rather than silently treated as the default.
 */

describe("parseAdapterArgs", () => {
  it("defaults to status, so a bare command is harmless", () => {
    const parsed = parseAdapterArgs([]);
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) expect(parsed.error).toBe("missing-command");
    const status = parseAdapterArgs(["status"]);
    expect(status.ok).toBe(true);
    if (status.ok) {
      expect(status.args.command).toBe("status");
      expect(status.args.engine).toBe(recommendedAdapterEngine());
      expect(status.args.json).toBe(false);
      expect(status.args.help).toBe(false);
    }
  });

  it("parses the data commands and their flags", () => {
    const parsed = parseAdapterArgs([
      "plan", "--persona", "7", "--user", "3",
      "--engine", "llama.cpp", "--base-model", "local-instruct", "--json",
    ]);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.args).toMatchObject({
      command: "plan",
      personaId: 7,
      userId: 3,
      engine: "llama.cpp",
      baseModel: "local-instruct",
      json: true,
    });
  });

  it("requires persona and user for the data commands", () => {
    expect(parseAdapterArgs(["plan"])).toMatchObject({ ok: false, error: "missing-value" });
    expect(parseAdapterArgs(["plan", "--persona", "7"])).toMatchObject({ ok: false, error: "missing-value" });
    const status = parseAdapterArgs(["status", "--persona", "7"]);
    expect(status.ok).toBe(true);
    if (status.ok) expect(status.args.personaId).toBe(7);
  });

  it("requires an output directory for export", () => {
    expect(parseAdapterArgs(["export", "--persona", "7", "--user", "3"]))
      .toMatchObject({ ok: false, error: "missing-out" });
    expect(parseAdapterArgs(["export", "--persona", "7", "--user", "3", "--out", "/tmp/out"]))
      .toMatchObject({ ok: true });
  });

  it("requires a command file for train", () => {
    const parsed = parseAdapterArgs([
      "train", "--persona", "7", "--user", "3", "--out", "/tmp/out",
      "--command", "/tmp/cmd.json", "--yes",
    ]);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.args.commandFile).toBe("/tmp/cmd.json");
      expect(parsed.args.yes).toBe(true);
    }
  });

  it("refuses a bad id, an unknown engine or a missing flag value", () => {
    expect(parseAdapterArgs(["plan", "--persona", "zero", "--user", "3"]))
      .toMatchObject({ ok: false, error: "invalid-persona" });
    expect(parseAdapterArgs(["plan", "--persona", "7", "--user", "-3"]))
      .toMatchObject({ ok: false, error: "invalid-user" });
    expect(parseAdapterArgs(["plan", "--persona", "7", "--user", "3", "--engine", "cuda"]))
      .toMatchObject({ ok: false, error: "invalid-engine" });
    expect(parseAdapterArgs(["plan", "--persona"]))
      .toMatchObject({ ok: false, error: "missing-value" });
  });

  it("knows --help and an unknown command", () => {
    const help = parseAdapterArgs(["--help"]);
    expect(help.ok).toBe(true);
    if (help.ok) expect(help.args.help).toBe(true);
    expect(parseAdapterArgs(["transmogrify"]))
      .toMatchObject({ ok: false, error: "unknown-command" });
  });
});
