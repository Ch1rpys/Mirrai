/**
 * Loading a trained adapter for inference (B9.1).
 *
 * Training is one half; this is the other: the app has to know whether a
 * persona has a usable adapter, where it is, and what local service to ask.
 * The weights never enter the process — a local inference server loads them
 * (for MLX that is `mlx_lm.server --model <base> --adapter-path <dir>`, whose
 * OpenAI-compatible endpoint takes the request; for llama.cpp it is
 * `llama-server --lora <file>`). What this module resolves is:
 *
 *   - the explicit switch, `MIRRAI_ADAPTER_INFERENCE=on` (default off);
 *   - the local server URL, `MIRRAI_ADAPTER_SERVER_URL` (default
 *     `http://127.0.0.1:8080/v1`);
 *   - the persona's manifest, re-verified (weights present and unchanged);
 *   - the server command line, so the user can start the right service.
 *
 * Safety rules, all checked here rather than at a call site:
 *
 *  - the switch defaults off, and anything but the literal word `on` keeps it
 *    off;
 *  - the server URL must be loopback. The data stays on this machine, so a
 *    remote address is refused instead of quietly becoming an outbound call;
 *  - a missing, corrupt or half-trained adapter is "not available", which the
 *    router treats as "use the original model".
 */
import path from "node:path";
import { adapterDirectory, adapterStatus, type AdapterStatus } from "./manifest";
import { resolveDataRoot } from "../bootstrap/bootstrap";
import { defaultSystemPython } from "./platform";
import { adapterScriptsDirectory } from "./runtime";
import type { AdapterEngine, AdapterManifest } from "./types";

/** The switch. Anything but `on` means off — a typo must not enable it. */
export const ADAPTER_INFERENCE_ENV = "MIRRAI_ADAPTER_INFERENCE";
export const ADAPTER_INFERENCE_ON = "on";
/** Where the local OpenAI-compatible inference service listens. */
export const ADAPTER_SERVER_URL_ENV = "MIRRAI_ADAPTER_SERVER_URL";
export const DEFAULT_ADAPTER_SERVER_URL = "http://127.0.0.1:8080/v1";
/**
 * The model name an mlx-lm server answers to when it was started with
 * `--model`. In `server.py` the request's `model` field is looked up in a map
 * whose `default_model` key points at that command-line model and adapter, so
 * this is how a request reaches the loaded weights instead of asking the
 * server to load another model.
 */
export const ADAPTER_SERVER_MODEL_NAME = "default_model";

export type AdapterInferenceSwitchReason =
  | "off"
  | "invalid-server-url"
  | "remote-server-not-allowed";

export interface AdapterInferenceSwitch {
  enabled: boolean;
  serverUrl: string | null;
  reason: "on" | AdapterInferenceSwitchReason;
}

function isLoopbackHost(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  return host === "127.0.0.1" || host === "::1" || host === "localhost";
}

/**
 * Parses the switch and the server address.
 *
 * `enabled` means the operator asked for adapter inference; `reason` says
 * whether the address is usable. An enabled switch with a bad address is still
 * disabled for routing purposes, but it is reported separately so the CLI can
 * tell the user what to fix.
 */
/** The local server address, parsed from the environment, or why it is unusable. */
function adapterServerAddress(env: NodeJS.ProcessEnv): {
  serverUrl: string | null;
  reason: "invalid-server-url" | "remote-server-not-allowed" | null;
} {
  const raw = (env[ADAPTER_SERVER_URL_ENV] ?? "").trim() || DEFAULT_ADAPTER_SERVER_URL;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { serverUrl: null, reason: "invalid-server-url" };
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return { serverUrl: null, reason: "invalid-server-url" };
  }
  if (!isLoopbackHost(url.hostname)) {
    return { serverUrl: null, reason: "remote-server-not-allowed" };
  }
  return { serverUrl: url.toString().replace(/\/+$/, ""), reason: null };
}

export function adapterInferenceSwitch(env: NodeJS.ProcessEnv = process.env): AdapterInferenceSwitch {
  if ((env[ADAPTER_INFERENCE_ENV] ?? "").trim() !== ADAPTER_INFERENCE_ON) {
    return { enabled: false, serverUrl: null, reason: "off" };
  }
  const address = adapterServerAddress(env);
  if (address.serverUrl === null) {
    return { enabled: true, serverUrl: null, reason: address.reason ?? "invalid-server-url" };
  }
  return { enabled: true, serverUrl: address.serverUrl, reason: "on" };
}

export type AdapterInferenceReason =
  | "off"
  | "invalid-server-url"
  | "remote-server-not-allowed"
  | "no-adapter"
  | "invalid-adapter";

export type AdapterInference =
  | { available: false; reason: AdapterInferenceReason }
  | {
      available: true;
      personaId: number;
      engine: AdapterEngine;
      baseModel: string;
      /** The directory the manifest and the weights live in. */
      adapterPath: string;
      /** The OpenAI-compatible base URL of the local server. */
      serverUrl: string;
      /** The `model` field a request to that server must carry. */
      modelName: string;
      manifest: AdapterManifest;
    };

export interface ResolveAdapterInferenceOptions {
  env?: NodeJS.ProcessEnv;
  dataRoot?: string;
  /** Injectable for tests; production reads the manifest from disk. */
  status?: (personaId: number, dataRoot?: string) => AdapterStatus;
  /**
   * A server address the caller already manages (the voice-reference mode's
   * server manager); it goes through the same loopback check as the env one.
   */
  serverUrl?: string;
}

/** The manifest and directory, once the address is known. */
function loadAdapter(
  personaId: number,
  serverUrl: string,
  options: ResolveAdapterInferenceOptions,
): AdapterInference {
  const dataRoot = options.dataRoot ?? resolveDataRoot();
  const status = (options.status ?? adapterStatus)(personaId, dataRoot);
  if (status.state === "not-trained") return { available: false, reason: "no-adapter" };
  if (status.state === "invalid") return { available: false, reason: "invalid-adapter" };
  return {
    available: true,
    personaId,
    engine: status.manifest.engine,
    baseModel: status.manifest.baseModel,
    adapterPath: adapterDirectory(personaId, dataRoot),
    serverUrl,
    modelName: ADAPTER_SERVER_MODEL_NAME,
    manifest: status.manifest,
  };
}

/** Resolves whether this persona can be served by its local adapter. */
export function resolveAdapterInference(
  personaId: number,
  options: ResolveAdapterInferenceOptions = {},
): AdapterInference {
  const env = options.env ?? process.env;
  const resolved = adapterInferenceSwitch(env);
  if (!resolved.enabled) return { available: false, reason: "off" };
  if (resolved.serverUrl === null) {
    return {
      available: false,
      reason: resolved.reason === "remote-server-not-allowed"
        ? "remote-server-not-allowed"
        : "invalid-server-url",
    };
  }
  return loadAdapter(personaId, resolved.serverUrl, options);
}

/**
 * The adapter availability for a caller that has its own switch.
 *
 * The voice-reference mode (B9.1) asks the local adapter for a style sample
 * while the configured model writes the reply, so it must not depend on the
 * replace-mode switch. The server address rules are the same: loopback only,
 * and a missing/corrupt adapter is "not available" rather than an error.
 */
export function resolveAdapterAvailability(
  personaId: number,
  options: ResolveAdapterInferenceOptions = {},
): AdapterInference {
  const env = options.env ?? process.env;
  let serverUrl: string | null = null;
  let reason: "invalid-server-url" | "remote-server-not-allowed" | null = null;
  if (options.serverUrl !== undefined) {
    try {
      const url = new URL(options.serverUrl);
      if (url.protocol !== "http:" && url.protocol !== "https:") {
        reason = "invalid-server-url";
      } else if (!isLoopbackHost(url.hostname)) {
        reason = "remote-server-not-allowed";
      } else {
        serverUrl = url.toString().replace(/\/+$/, "");
      }
    } catch {
      reason = "invalid-server-url";
    }
  } else {
    const address = adapterServerAddress(env);
    serverUrl = address.serverUrl;
    reason = address.reason;
  }
  if (serverUrl === null) {
    return { available: false, reason: reason ?? "invalid-server-url" };
  }
  return loadAdapter(personaId, serverUrl, options);
}

/** The port the resolved server URL points at. */
export function adapterServerPort(inference: Extract<AdapterInference, { available: true }>): number {
  const url = new URL(inference.serverUrl);
  if (url.port) return Number(url.port);
  return url.protocol === "https:" ? 443 : 80;
}

/**
 * The command that starts the local inference service for one adapter.
 *
 * Printed by the CLI and documented in `docs/local-adapter.md`; the app does
 * not run it. The arguments come from the installed mlx-lm 0.32.2
 * (`mlx_lm/server.py`) and llama.cpp; the adapter path is the verified one
 * from the manifest.
 */
export function adapterServerCommand(
  inference: Extract<AdapterInference, { available: true }>,
  options: { python?: string; host?: string; scriptsDir?: string } = {},
): string[] {
  const host = options.host ?? "127.0.0.1";
  const port = String(adapterServerPort(inference));
  if (inference.engine === "mlx") {
    return [
      options.python ?? "python3",
      "-m",
      "mlx_lm.server",
      "--model",
      inference.baseModel,
      "--adapter-path",
      inference.adapterPath,
      "--host",
      host,
      "--port",
      port,
    ];
  }
  if (inference.engine === "peft") {
    // The Windows/Linux route: our own OpenAI-compatible server, because the
    // trained adapter is a PEFT directory, not a GGUF file.
    const scriptsDir = options.scriptsDir ?? adapterScriptsDirectory();
    return [
      options.python ?? defaultSystemPython(),
      path.join(scriptsDir, "serve_peft.py"),
      "--model",
      inference.baseModel,
      "--adapter",
      inference.adapterPath,
      "--host",
      host,
      "--port",
      port,
    ];
  }
  const weights = inference.manifest.artifacts[0]?.name ?? "adapter.gguf";
  return [
    "llama-server",
    "--model",
    inference.baseModel,
    "--lora",
    path.join(inference.adapterPath, weights),
    "--host",
    host,
    "--port",
    port,
  ];
}

/**
 * A short bilingual line for the CLI and a future settings page.
 *
 * It is a copy pair, not a rendered string: server code carries both
 * languages (the guard in `server/i18n.test.ts` reads it that way), and the
 * caller renders the one the reader uses.
 */
export function describeAdapterInference(inference: AdapterInference): { zh: string; en: string } {
  if (!inference.available) {
    switch (inference.reason) {
      case "off":
        return {
          zh: ["本地适配器推理：关着（默认；设 ", ADAPTER_INFERENCE_ENV, "=on 打开）"].join(""),
          en: `Local adapter inference: off (the default; set ${ADAPTER_INFERENCE_ENV}=on to enable it)`,
        };
      case "invalid-server-url":
        return {
          zh: `本地适配器推理：地址不对（${ADAPTER_SERVER_URL_ENV}）`,
          en: `Local adapter inference: the address is not a URL (${ADAPTER_SERVER_URL_ENV})`,
        };
      case "remote-server-not-allowed":
        return {
          zh: `本地适配器推理：只接受本机地址（${ADAPTER_SERVER_URL_ENV}）`,
          en: `Local adapter inference: only a loopback address is accepted (${ADAPTER_SERVER_URL_ENV})`,
        };
      case "no-adapter":
        return {
          zh: "本地适配器推理：这个分身还没有训练过的适配器",
          en: "Local adapter inference: this persona has no trained adapter yet",
        };
      case "invalid-adapter":
        return {
          zh: "本地适配器推理：适配器文件校验失败，按没有适配器处理",
          en: "Local adapter inference: the adapter failed verification and is treated as missing",
        };
    }
  }
  const server = new URL(inference.serverUrl);
  return {
    zh: [
      "本地适配器推理：",
      inference.manifest.baseModel,
      "（",
      inference.engine,
      "），服务 ",
      server.host,
    ].join(""),
    en: `Local adapter inference: ${inference.manifest.baseModel} (${inference.engine}), service ${server.host}`,
  };
}
