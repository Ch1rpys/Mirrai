/**
 * The MiniMax cloud side of voice cloning (B7.7).
 *
 * This is the process's only MiniMax client. It lists the voices an
 * account already cloned, uploads one reference clip, asks MiniMax to
 * clone it, synthesises a line in the cloned voice, and deletes the
 * voice again. Nothing here touches the database or the filesystem: the
 * caller decrypts the account's key, hands over the bytes of a clip and
 * stores whatever comes back.
 *
 * Two promises shape the code:
 *
 * - The user's key is only ever an `Authorization` header. It is not
 *   put in a URL, a log line or an error message — a status message that
 *   echoes it is redacted before it is used.
 * - The base URL is one of MiniMax's own hosts over https. The address
 *   comes from a settings field, and a typo (or a hand edit of the
 *   column) must not turn this client into a request forwarder, so
 *   `resolveMinimaxBaseUrl` refuses everything else with a typed error.
 *
 * This is an outbound call site: rows `minimax-voice-tts` and
 * `minimax-voice-clone` in `docs/egress.md` are what it does.
 */

import { validateVoiceId } from "@shared/voice-clone";

/** The address used when the user has not saved one, and the documented shape. */
export const MINIMAX_DEFAULT_BASE_URL = "https://api.minimaxi.com/v1";

/**
 * The only hostnames a user key may be sent to.
 *
 * MiniMax serves the same API from several regions; the list is exact,
 * so `api.minimaxi.com.evil.example` is not "the same host with a
 * suffix", it is a different host and is refused.
 */
export const MINIMAX_ALLOWED_HOSTS = [
  "api.minimaxi.com",
  "api.minimax.io",
  "api.minimax.chat",
  "api.minimaxi.chat",
] as const;

/** The text-to-speech model used when neither the caller nor the operator picks one. */
export const MINIMAX_TTS_MODEL_DEFAULT = "speech-2.6-hd";

/**
 * How long one call may take, per endpoint.
 *
 * Cloning is a job behind a single request, so it gets the longest
 * ceiling; uploading a reference clip is slow but bounded; listing,
 * deleting and a single line of speech answer quickly.
 */
export const MINIMAX_TIMEOUTS_MS = {
  metadata: 60_000,
  t2a: 60_000,
  upload: 120_000,
  clone: 180_000,
} as const;

/** The reasons a call to MiniMax can fail, as a machine-readable code. */
export type MinimaxVoiceErrorCode =
  | "key-missing"
  | "key-invalid"
  | "quota"
  | "rate-limit"
  | "network"
  | "server"
  | "voice-not-found"
  | "voice-id-invalid"
  | "clone-failed"
  | "delete-failed"
  | "audio-invalid"
  | "base-url-invalid";

/**
 * A refused or failed MiniMax call.
 *
 * `message` is written for the user: English, one sentence, and never
 * containing the API key. `status` is the HTTP status when there was
 * one, so a settings page can tell "the key is wrong" from "MiniMax is
 * down" without re-reading the message.
 */
export class MinimaxVoiceError extends Error {
  readonly code: MinimaxVoiceErrorCode;
  readonly status?: number;

  constructor(code: MinimaxVoiceErrorCode, message: string, status?: number) {
    super(message);
    this.name = "MinimaxVoiceError";
    this.code = code;
    if (status !== undefined) this.status = status;
  }
}

/**
 * The base URL this client would use, or a `base-url-invalid` error.
 *
 * An empty value means "the official address". A saved address is
 * accepted only when it is https, its host is one of
 * `MINIMAX_ALLOWED_HOSTS`, it carries no credentials/query/fragment and
 * it uses the standard port; otherwise the account's key would be sent
 * somewhere else.
 *
 * The version path is put back when the user typed only the host
 * (`https://api.minimax.chat` becomes `https://api.minimax.chat/v1`),
 * because that is the form the documented endpoints append to.
 */
export function resolveMinimaxBaseUrl(raw?: string | null): string {
  const text = typeof raw === "string" ? raw.trim() : "";
  if (!text) return MINIMAX_DEFAULT_BASE_URL;

  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw new MinimaxVoiceError(
      "base-url-invalid",
      "The MiniMax base URL is not a valid address. It must start with https://.",
    );
  }

  if (url.protocol !== "https:") {
    throw new MinimaxVoiceError(
      "base-url-invalid",
      "The MiniMax base URL must use https.",
    );
  }
  if (!(MINIMAX_ALLOWED_HOSTS as readonly string[]).includes(url.hostname)) {
    throw new MinimaxVoiceError(
      "base-url-invalid",
      "The MiniMax base URL must be one of the official MiniMax hosts.",
    );
  }
  if (url.username || url.password) {
    throw new MinimaxVoiceError(
      "base-url-invalid",
      "The MiniMax base URL must not carry credentials.",
    );
  }
  if (url.search || url.hash) {
    throw new MinimaxVoiceError(
      "base-url-invalid",
      "The MiniMax base URL must not carry a query or a fragment.",
    );
  }
  // `URL` removes the default https port, so a port here is a custom one.
  if (url.port) {
    throw new MinimaxVoiceError(
      "base-url-invalid",
      "The MiniMax base URL must use the standard https port.",
    );
  }

  const path = url.pathname.replace(/\/+$/, "");
  return `${url.origin}${path || "/v1"}`;
}

/** What every call needs. */
export interface MinimaxBaseParams {
  /**
   * The user's own MiniMax key, already decrypted by the caller.
   *
   * It is sent as `Authorization: Bearer <key>` and nowhere else.
   */
  apiKey: string;
  /** A saved base URL; unset means the official address. */
  baseUrl?: string | null;
  /** A stand-in for `fetch` so tests never touch the network. */
  fetchImpl?: typeof fetch;
  /** Overrides this endpoint's timeout; tests use it to expire a fake connection. */
  timeoutMs?: number;
}

export interface GetVoiceListParams extends MinimaxBaseParams {}

export interface UploadVoiceReferenceParams extends MinimaxBaseParams {
  audio: Buffer;
  mime: string;
  fileName: string;
}

export interface CloneVoiceParams extends MinimaxBaseParams {
  voiceId: string;
  fileId: number;
  promptFileId?: number;
}

export interface SynthesizeParams extends MinimaxBaseParams {
  text: string;
  voiceId: string;
  /** Speaking rate, 0.5–2; 1 when unset or outside the range. */
  speed?: number;
  /** Overrides `VOICE_CLONE_MINIMAX_MODEL` and the default model. */
  model?: string;
}

export interface DeleteVoiceParams extends MinimaxBaseParams {
  voiceId: string;
}

export interface VoiceListResult {
  voiceIds: string[];
}

export interface VoiceUploadResult {
  fileId: number;
}

export interface SynthesizeResult {
  audio: Buffer;
  traceId?: string;
}

type JsonObject = Record<string, unknown>;
type FetchImpl = typeof fetch;

const JSON_HEADERS: Record<string, string> = { "Content-Type": "application/json" };

/** The little speech range MiniMax documents for `voice_setting.speed`. */
const MIN_SPEED = 0.5;
const MAX_SPEED = 2;

function isRecord(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function requireApiKey(raw: string): string {
  const apiKey = typeof raw === "string" ? raw.trim() : "";
  if (!apiKey) throw new MinimaxVoiceError("key-missing", "No MiniMax API key is configured.");
  // A header value cannot carry a line break; refusing it here keeps the
  // key out of a fetch error that would be harder to read.
  if (/[\r\n\0]/.test(apiKey)) {
    throw new MinimaxVoiceError(
      "key-invalid",
      "The MiniMax API key contains characters that cannot be sent.",
    );
  }
  return apiKey;
}

/**
 * The voice id rule both engines share.
 *
 * A malformed id is refused before a request is made; MiniMax's own
 * "voice id invalid" answer still maps to `voice-id-invalid` for ids
 * that only its servers can judge.
 */
function requireVoiceId(raw: string): string {
  const voiceId = validateVoiceId(raw);
  if (!voiceId) {
    throw new MinimaxVoiceError("voice-id-invalid", "The MiniMax voice id is not valid.");
  }
  return voiceId;
}

function resolveSpeed(raw?: number): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return 1;
  return Math.min(MAX_SPEED, Math.max(MIN_SPEED, raw));
}

/** The model for one synthesis: the caller's choice, then the operator's, then the default. */
function resolveModel(raw?: string | null): string {
  const explicit = typeof raw === "string" ? raw.trim() : "";
  if (explicit) return explicit;
  const configured = (process.env.VOICE_CLONE_MINIMAX_MODEL ?? "").trim();
  return configured || MINIMAX_TTS_MODEL_DEFAULT;
}

function timeoutFor(requested: number | undefined, fallback: number): number {
  if (typeof requested !== "number" || !Number.isFinite(requested) || requested <= 0) {
    return fallback;
  }
  return Math.max(1, Math.floor(requested));
}

/**
 * Cuts a service message down to something a toast can show, with the
 * user's key taken out even if MiniMax (or something in between) echoes
 * it back.
 */
function redact(value: string | undefined, apiKey: string): string {
  if (!value) return "";
  const clipped = value.trim().slice(0, 200);
  if (!apiKey) return clipped;
  return clipped.split(apiKey).join("[redacted]");
}

/**
 * The bound on one request.
 *
 * Every call is time-boxed, so a MiniMax instance that accepts the
 * connection and then says nothing cannot pin a request open for ever.
 */
function timeoutSignal(timeoutMs: number): AbortSignal {
  return AbortSignal.timeout(timeoutMs);
}

function networkFailure(error: unknown): MinimaxVoiceError {
  const name = error instanceof Error ? error.name : "";
  if (name === "TimeoutError" || name === "AbortError") {
    return new MinimaxVoiceError("network", "The MiniMax request timed out. Try again.");
  }
  return new MinimaxVoiceError(
    "network",
    "Could not reach MiniMax. Check the connection and try again.",
  );
}

async function readJsonObject(response: Response): Promise<JsonObject | null> {
  let text = "";
  try {
    text = await response.text();
  } catch {
    return null;
  }
  if (!text.trim()) return null;
  try {
    const parsed: unknown = JSON.parse(text);
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/** MiniMax's envelope: HTTP 200 is not success by itself. */
function readBaseResp(root: JsonObject | null): { code?: number; message?: string } {
  const base = root && isRecord(root.base_resp) ? root.base_resp : undefined;
  if (!base) return {};
  const code =
    typeof base.status_code === "number" && Number.isInteger(base.status_code)
      ? base.status_code
      : undefined;
  const message =
    typeof base.status_msg === "string"
      ? base.status_msg
      : typeof base.message === "string"
        ? base.message
        : undefined;
  if (code === undefined) return message === undefined ? {} : { message };
  return message === undefined ? { code } : { code, message };
}

function httpFailure(status: number): MinimaxVoiceError {
  if (status === 401 || status === 403) {
    return new MinimaxVoiceError(
      "key-invalid",
      "MiniMax rejected the API key. Check the key in the voice settings.",
      status,
    );
  }
  if (status === 429) {
    return new MinimaxVoiceError(
      "rate-limit",
      "MiniMax is rate-limiting requests. Try again in a moment.",
      status,
    );
  }
  if (status >= 500) {
    return new MinimaxVoiceError("server", `MiniMax is unavailable (HTTP ${status}).`, status);
  }
  return new MinimaxVoiceError("server", `MiniMax refused the request (HTTP ${status}).`, status);
}

/**
 * Maps `base_resp` to the code the settings page shows.
 *
 * The documented codes are matched first; the message regexes after
 * them are the fallback for a code that is new or not in the table yet
 * (MiniMax has added both over time). A message with no recognisable
 * meaning is a plain server error that keeps the numeric code so a bug
 * report can quote it.
 */
function baseRespFailure(
  code: number,
  message: string | undefined,
  apiKey: string,
  status?: number,
): MinimaxVoiceError {
  const detail = redact(message, apiKey);
  const explained = (text: string) => (detail ? `${text}: ${detail}` : text);

  if (code === 1004) {
    return new MinimaxVoiceError("key-invalid", explained("MiniMax rejected the API key"), status);
  }
  if (code === 1008) {
    return new MinimaxVoiceError(
      "quota",
      explained("MiniMax reports insufficient account balance"),
      status,
    );
  }
  if (code === 1013) {
    return new MinimaxVoiceError(
      "rate-limit",
      explained("MiniMax is rate-limiting requests"),
      status,
    );
  }
  if (code === 2013) {
    const missing = /(not\s*(?:exist|found)|no\s*such|missing)/i.test(detail);
    if (missing) {
      return new MinimaxVoiceError(
        "voice-not-found",
        explained("MiniMax could not find that voice"),
        status,
      );
    }
    return new MinimaxVoiceError(
      "voice-id-invalid",
      explained("MiniMax rejected that voice id"),
      status,
    );
  }
  if (code === 2037 || code === 2038) {
    return new MinimaxVoiceError(
      "clone-failed",
      explained("MiniMax could not finish cloning the voice"),
      status,
    );
  }

  if (/rate.?limit|too\s*many\s*requests|request.*frequen/i.test(detail)) {
    return new MinimaxVoiceError(
      "rate-limit",
      explained("MiniMax is rate-limiting requests"),
      status,
    );
  }
  if (/insufficient|balance|quota|credit|arrears/i.test(detail)) {
    return new MinimaxVoiceError(
      "quota",
      explained("MiniMax reports insufficient account balance"),
      status,
    );
  }
  if (/api.?key|unauthorized|authentication|account|login/i.test(detail)) {
    return new MinimaxVoiceError("key-invalid", explained("MiniMax rejected the API key"), status);
  }
  if (/voice.?\s?id/i.test(detail) && /(not\s*(?:exist|found)|no\s*such)/i.test(detail)) {
    return new MinimaxVoiceError(
      "voice-not-found",
      explained("MiniMax could not find that voice"),
      status,
    );
  }
  if (/voice.?\s?id/i.test(detail)) {
    return new MinimaxVoiceError(
      "voice-id-invalid",
      explained("MiniMax rejected that voice id"),
      status,
    );
  }
  if (/clone/i.test(detail) && /fail|error|invalid/i.test(detail)) {
    return new MinimaxVoiceError(
      "clone-failed",
      explained("MiniMax could not finish cloning the voice"),
      status,
    );
  }
  if (/(?:delete|remove)/i.test(detail) && /fail|error|invalid/i.test(detail)) {
    return new MinimaxVoiceError(
      "delete-failed",
      explained("MiniMax could not delete the voice"),
      status,
    );
  }

  const note = detail ? `: ${detail}` : "";
  return new MinimaxVoiceError(
    "server",
    `MiniMax reported an error (base_resp ${code})${note}`,
    status,
  );
}

interface PostOptions extends MinimaxBaseParams {
  timeoutMs: number;
  /**
   * Whether a 2xx response must carry `base_resp.status_code === 0`.
   *
   * Cloning and deleting have nothing else to check — without the
   * envelope a 200 would let the app claim a voice that was never made.
   * Listing, uploading and synthesis prove themselves with a payload.
   */
  requireBaseResp?: boolean;
}

/**
 * One POST with the key on it, an abort signal on it, and the response
 * envelope checked.
 *
 * Everything leaves through here; the endpoint functions below only
 * deal with their own payload.
 */
async function post(
  path: string,
  body: BodyInit,
  extraHeaders: Record<string, string>,
  options: PostOptions,
): Promise<JsonObject | null> {
  const apiKey = requireApiKey(options.apiKey);
  // Refusing a bad base URL happens before the key is used: the address
  // is checked first, so a foreign host never sees this account's key.
  const url = `${resolveMinimaxBaseUrl(options.baseUrl)}${path}`;
  const fetchImpl: FetchImpl = options.fetchImpl ?? ((input, init) => fetch(input, init));
  const headers = { ...extraHeaders, Authorization: `Bearer ${apiKey}` };

  let response: Response;
  try {
    response = await fetchImpl(url, {
      method: "POST",
      headers,
      body,
      signal: timeoutSignal(options.timeoutMs),
    });
  } catch (error) {
    throw networkFailure(error);
  }

  const root = await readJsonObject(response);
  const baseResp = readBaseResp(root);
  if (!response.ok) {
    if (baseResp.code !== undefined && baseResp.code !== 0) {
      throw baseRespFailure(baseResp.code, baseResp.message, apiKey, response.status);
    }
    throw httpFailure(response.status);
  }
  if (baseResp.code === undefined) {
    if (options.requireBaseResp) {
      throw new MinimaxVoiceError("server", "MiniMax did not confirm the request.");
    }
  } else if (baseResp.code !== 0) {
    throw baseRespFailure(baseResp.code, baseResp.message, apiKey);
  }
  return root;
}

/**
 * The wire shapes, kept in one place on purpose.
 *
 * These field names are MiniMax's published API at the time of writing
 * (`get_voice`, `files/upload`, `voice_clone`, `t2a_v2`, `delete_voice`);
 * if one of them turns out to be named differently, only the builders
 * here have to change.
 */

/** The body `get_voice` takes: every voice of every type this account owns. */
function voiceListBody(): JsonObject {
  return { voice_type: "all" };
}

/** The multipart form `files/upload` takes for a reference clip. */
function voiceUploadForm(audio: Buffer, mime: string, fileName: string): FormData {
  const form = new FormData();
  form.append("purpose", "voice_clone");
  form.append("file", new File([new Uint8Array(audio)], fileName, { type: mime }));
  return form;
}

/** The body `voice_clone` takes. `clone_prompt` is only sent when there is a prompt clip. */
function voiceCloneBody(
  voiceId: string,
  fileId: number,
  promptFileId?: number,
): JsonObject {
  const body: JsonObject = { voice_id: voiceId, file_id: fileId };
  if (promptFileId !== undefined) body.clone_prompt = { prompt_audio: promptFileId };
  return body;
}

/** The body `t2a_v2` takes for one non-streamed line of speech. */
function synthesizeBody(input: {
  model: string;
  text: string;
  voiceId: string;
  speed: number;
}): JsonObject {
  return {
    model: input.model,
    text: input.text,
    stream: false,
    voice_setting: {
      voice_id: input.voiceId,
      speed: input.speed,
      vol: 1,
      pitch: 0,
    },
    audio_setting: {
      format: "mp3",
      sample_rate: 32000,
      bitrate: 128000,
    },
  };
}

/** The body `delete_voice` takes. */
function deleteVoiceBody(voiceId: string): JsonObject {
  return { voice_type: "voice_cloning", voice_id: voiceId };
}

/**
 * The voices this account has cloned.
 *
 * The list is MiniMax's answer to `voice_type: "all"`; the app keeps
 * only the ids, because that is what the picker needs. A response that
 * nests the same field under `data` is accepted too — MiniMax has used
 * both shapes.
 */
export async function getVoiceList(params: GetVoiceListParams): Promise<VoiceListResult> {
  const root = await post("/get_voice", JSON.stringify(voiceListBody()), JSON_HEADERS, {
    ...params,
    timeoutMs: timeoutFor(params.timeoutMs, MINIMAX_TIMEOUTS_MS.metadata),
  });
  if (!root) throw new MinimaxVoiceError("server", "MiniMax returned an unreadable response.");

  const nested = isRecord(root.data) ? root.data : undefined;
  const raw = nested?.voice_cloning ?? root.voice_cloning;
  if (!Array.isArray(raw)) {
    throw new MinimaxVoiceError("server", "MiniMax did not return a voice list.");
  }

  const seen = new Set<string>();
  for (const entry of raw) {
    if (!isRecord(entry) || typeof entry.voice_id !== "string") continue;
    const voiceId = entry.voice_id.trim();
    if (voiceId) seen.add(voiceId);
  }
  return { voiceIds: [...seen] };
}

/**
 * Uploads one reference clip and returns MiniMax's file id.
 *
 * The clip is sent as `purpose: "voice_clone"`. The id it comes back
 * with is what `cloneVoice` (and an optional prompt) refers to; it is
 * not a voice id.
 */
export async function uploadVoiceReference(
  params: UploadVoiceReferenceParams,
): Promise<VoiceUploadResult> {
  const root = await post(
    "/files/upload",
    voiceUploadForm(params.audio, params.mime, params.fileName),
    {},
    { ...params, timeoutMs: timeoutFor(params.timeoutMs, MINIMAX_TIMEOUTS_MS.upload) },
  );

  const file = root && isRecord(root.file) ? root.file : undefined;
  const fileId = file?.file_id ?? root?.file_id;
  if (typeof fileId !== "number" || !Number.isInteger(fileId) || fileId <= 0) {
    throw new MinimaxVoiceError("server", "MiniMax did not return an upload id.");
  }
  return { fileId };
}

/**
 * Asks MiniMax to clone the uploaded clip into `voiceId`.
 *
 * `voiceId` is the caller's chosen id for the new voice; `fileId` is
 * what `uploadVoiceReference` returned. `promptFileId` is an optional
 * second upload used as the cloning prompt.
 */
export async function cloneVoice(params: CloneVoiceParams): Promise<Record<string, never>> {
  const voiceId = requireVoiceId(params.voiceId);
  if (!Number.isInteger(params.fileId) || params.fileId <= 0) {
    throw new MinimaxVoiceError("clone-failed", "The reference upload id is not usable.");
  }
  if (
    params.promptFileId !== undefined &&
    (!Number.isInteger(params.promptFileId) || params.promptFileId <= 0)
  ) {
    throw new MinimaxVoiceError("clone-failed", "The prompt upload id is not usable.");
  }

  await post(
    "/voice_clone",
    JSON.stringify(voiceCloneBody(voiceId, params.fileId, params.promptFileId)),
    JSON_HEADERS,
    {
      ...params,
      timeoutMs: timeoutFor(params.timeoutMs, MINIMAX_TIMEOUTS_MS.clone),
      requireBaseResp: true,
    },
  );
  return {};
}

/**
 * Synthesises one line of speech in a cloned voice.
 *
 * The response carries the mp3 as a hex string under `data.audio`; it
 * is decoded here and the caller stores it. A response without usable
 * audio is a failure, not an empty sound.
 */
export async function synthesize(params: SynthesizeParams): Promise<SynthesizeResult> {
  const voiceId = requireVoiceId(params.voiceId);
  const root = await post(
    "/t2a_v2",
    JSON.stringify(
      synthesizeBody({
        model: resolveModel(params.model),
        text: params.text,
        voiceId,
        speed: resolveSpeed(params.speed),
      }),
    ),
    JSON_HEADERS,
    { ...params, timeoutMs: timeoutFor(params.timeoutMs, MINIMAX_TIMEOUTS_MS.t2a) },
  );

  const data = root && isRecord(root.data) ? root.data : undefined;
  const hex = typeof data?.audio === "string" ? data.audio.trim() : "";
  if (!hex || hex.length % 2 !== 0 || !/^[0-9a-f]+$/i.test(hex)) {
    throw new MinimaxVoiceError("audio-invalid", "MiniMax returned no usable audio.");
  }
  const audio = Buffer.from(hex, "hex");
  if (audio.length === 0) {
    throw new MinimaxVoiceError("audio-invalid", "MiniMax returned no usable audio.");
  }

  const result: SynthesizeResult = { audio };
  const traceId = typeof root?.trace_id === "string" ? root.trace_id.trim() : "";
  if (traceId) result.traceId = traceId;
  return result;
}

/**
 * Deletes a cloned voice from the account.
 *
 * Deleting a voice that is already gone is still a refusal at MiniMax;
 * the caller may treat `voice-not-found` as "already done".
 */
export async function deleteVoice(params: DeleteVoiceParams): Promise<Record<string, never>> {
  const voiceId = requireVoiceId(params.voiceId);
  await post(
    "/delete_voice",
    JSON.stringify(deleteVoiceBody(voiceId)),
    JSON_HEADERS,
    {
      ...params,
      timeoutMs: timeoutFor(params.timeoutMs, MINIMAX_TIMEOUTS_MS.metadata),
      requireBaseResp: true,
    },
  );
  return {};
}
