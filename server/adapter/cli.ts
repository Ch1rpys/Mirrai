import { recommendedAdapterEngine } from "./platform";
/**
 * The argument parser for `pnpm adapter` (B9.1 / B9.2).
 *
 * Pure, so the shape of the command can be tested without touching the
 * database, the filesystem or a model. It returns structured errors whose
 * codes the CLI renders in its own language.
 */
import type { AdapterEngine } from "./types";

export type AdapterCommand = "status" | "plan" | "export" | "train";

export interface ParsedAdapterArgs {
  command: AdapterCommand;
  personaId: number | null;
  userId: number | null;
  engine: AdapterEngine;
  baseModel: string | null;
  outDir: string | null;
  commandFile: string | null;
  json: boolean;
  yes: boolean;
  help: boolean;
}

export type AdapterParseResult =
  | { ok: true; args: ParsedAdapterArgs }
  | { ok: false; error: AdapterParseError; detail?: string };

export type AdapterParseError =
  | "unknown-command"
  | "missing-command"
  | "missing-value"
  | "invalid-persona"
  | "invalid-user"
  | "invalid-engine"
  | "missing-out";

const COMMANDS = new Set<AdapterCommand>(["status", "plan", "export", "train"]);
const ENGINES = new Set<AdapterEngine>(["mlx", "peft", "llama.cpp"]);

function positiveInteger(value: string | undefined): number | null {
  if (!value || !/^\d+$/.test(value)) return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}

/**
 * Parses `pnpm adapter <command> [flags]`.
 *
 * `--persona` and `--user` are required by the data commands and optional by
 * `status`; `export` needs `--out`; `train` needs `--command` (a JSON file
 * with the user-approved training command). Everything else has a default.
 */
export function parseAdapterArgs(argv: string[]): AdapterParseResult {
  const args: ParsedAdapterArgs = {
    command: "status",
    personaId: null,
    userId: null,
    engine: recommendedAdapterEngine(),
    baseModel: null,
    outDir: null,
    commandFile: null,
    json: false,
    yes: false,
    help: false,
  };
  const words: string[] = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === "--persona" || arg === "--user" || arg === "--engine"
      || arg === "--base-model" || arg === "--out" || arg === "--command") {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith("--")) {
        return { ok: false, error: "missing-value", detail: arg };
      }
      i += 1;
      if (arg === "--persona") {
        const id = positiveInteger(value);
        if (id === null) return { ok: false, error: "invalid-persona" };
        args.personaId = id;
      } else if (arg === "--user") {
        const id = positiveInteger(value);
        if (id === null) return { ok: false, error: "invalid-user" };
        args.userId = id;
      } else if (arg === "--engine") {
        if (!ENGINES.has(value as AdapterEngine)) return { ok: false, error: "invalid-engine" };
        args.engine = value as AdapterEngine;
      } else if (arg === "--base-model") {
        args.baseModel = value.trim() || null;
      } else if (arg === "--out") {
        args.outDir = value;
      } else if (arg === "--command") {
        args.commandFile = value;
      }
      continue;
    }
    if (arg === "--json") {
      args.json = true;
      continue;
    }
    if (arg === "--yes") {
      args.yes = true;
      continue;
    }
    if (arg === "--help" || arg === "-h") {
      args.help = true;
      continue;
    }
    if (arg.startsWith("--")) continue;
    words.push(arg);
  }

  if (args.help) return { ok: true, args };
  if (words.length === 0) return { ok: false, error: "missing-command" };
  const command = words[0] as AdapterCommand;
  if (!COMMANDS.has(command)) return { ok: false, error: "unknown-command", detail: words[0] };
  args.command = command;
  if ((command === "plan" || command === "export" || command === "train")
    && (args.personaId === null || args.userId === null)) {
    return { ok: false, error: "missing-value", detail: "--persona/--user" };
  }
  if (command === "export" && !args.outDir) return { ok: false, error: "missing-out" };
  return { ok: true, args };
}
