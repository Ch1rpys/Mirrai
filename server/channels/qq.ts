/**
 * The QQ official bot channel (C9.1).
 *
 * A bot account on Tencent's QQ Open Platform, connected over the
 * platform's WebSocket gateway — no public address, domain or TLS
 * certificate. Like the Telegram, Discord and Matrix channels the app
 * dials out; a home router is enough.
 *
 * Protocol checked against the official documentation on 2026-11-28:
 *   https://bot.q.qq.com/wiki/develop/api-v2/                       (introduction)
 *   https://bot.q.qq.com/wiki/develop/api-v2/dev-prepare/getting-started.html
 *   https://bot.q.qq.com/wiki/develop/api-v2/dev-prepare/access-token.html
 *   https://bot.q.qq.com/wiki/develop/api-v2/dev-prepare/event-emit/websocket.html
 *   https://bot.q.qq.com/wiki/develop/api-v2/dev-prepare/event-emit/payload.html
 *   https://bot.q.qq.com/wiki/develop/api-v2/openapi/wss/url_get.html
 *   https://bot.q.qq.com/wiki/develop/api-v2/server-inter/message/overview.html
 *   https://bot.q.qq.com/wiki/develop/api-v2/autogen/event/c2c_message_create.html
 *   https://bot.q.qq.com/wiki/develop/api-v2/autogen/api/v2_users_user_openid_messages.post.html
 *   https://bot.q.qq.com/wiki/develop/api-v2/changelog.html (2026-08-10: the
 *     API host was unified to api.bot.qq.com)
 *   https://bot.q.qq.com/wiki/bot_FAQ/ (the new console needs no sandbox
 *     setup; admin accounts and "internal experience" numbers test directly)
 *
 * The protocol, in the words of those pages:
 *
 *   - Auth: `POST https://api.bot.qq.com/app/getAppAccessToken` with
 *     `{appId, clientSecret}` returns `{access_token, expires_in}`. The
 *     token lasts 7200 seconds; requesting it inside its last 60 seconds
 *     yields a new one, and a request while it is still valid returns the
 *     same one. Every OpenAPI call carries `Authorization: QQBot <token>`.
 *   - Gateway: `GET https://api.bot.qq.com/gateway` (same Authorization)
 *     returns `{"url":"wss://api.bot.qq.com/websocket/"}`. The app then
 *     connects, waits for op 10 HELLO (`heartbeat_interval` ms), sends
 *     op 2 IDENTIFY with `{"token":"QQBot <access_token>","intents":…,
 *     "shard":[0,1]}`, and receives READY with a `session_id`.
 *   - Heartbeat: op 1 with the last dispatch sequence `s` (`null` first),
 *     answered by op 11. A missing answer means a dead link.
 *   - Reconnect: after a drop, connect again and send op 6 RESUME with
 *     `{token, session_id, seq}`; missed events are replayed and RESUMED
 *     arrives. 4009 asks for RESUME; 4006/4007 (and op 9's invalid
 *     session) ask for a fresh IDENTIFY; the table in the WebSocket page
 *     marks 4001/4002/4010/4011/4012/4013/4014/4914/4915 as not
 *     retryable, so they stop the loop instead of spinning.
 *   - Private messages: `C2C_MESSAGE_CREATE` (intent bit `1 << 25` =
 *     33554432, `GROUP_AND_C2C_EVENT`) carries `d.id` (the message id),
 *     `d.author.user_openid` (the reply address), `d.content` and
 *     `d.timestamp`. A reply is `POST /v2/users/{user_openid}/messages`
 *     with `{content, msg_type: 0, msg_id: d.id, msg_seq: n}`; it is a
 *     passive reply for 60 minutes, at most 4 replies per inbound id, and
 *     the same `msg_id + msg_seq` cannot be sent twice.
 *   - Only direct (C2C) conversations are handled; group @-messages are
 *     ignored entirely, as the binding rule requires.
 *
 * There is an official Node SDK (`@tencent-connect/qqbot-nodejs`, MIT,
 * Tencent, v1.0.6, 2026-11-23), but it is not on this project's dependency
 * whitelist and the handbook forbids adding dependencies outside it. The
 * user's decision allows the second option in that case — implement the
 * official WebSocket protocol directly, with no third-party wrapper — so
 * that is what this file does. No SDK code is copied: the implementation
 * follows the published protocol above.
 *
 * The portal's legacy `Token` credential is saved when the user fills it
 * in (the settings form asks for it), but it is not used: on 2026-11-21
 * the platform's getting-started page marks Token authentication as
 * deprecated and documents `AppID + AppSecret -> access_token` as the only
 * credential. The field stays so an existing portal value can be recorded,
 * and so the form matches what the platform shows.
 *
 * The sandbox/production switch is kept as a setting. The current docs
 * (FAQ, 2026-11-11) say the new console needs no sandbox configuration —
 * the administrator and up to 20 "internal experience" numbers can test
 * directly — while the legacy channel-bot platform had a separate sandbox
 * host. This file therefore keeps the switch but treats it as legacy: the
 * production host is the documented one, and the sandbox host is only
 * marked as unverified in the docs.
 *
 * No real QQ bot account was available on this machine; the protocol is
 * exercised against a mock peer (see `qq.test.ts`). The channel is 🟡.
 */
import { decryptSecret, encryptSecret } from "../_core/crypto";
import { ENV } from "../_core/env";
import * as db from "../db";
import { handleChannelChat } from "./bridge";
import { sendChannelParts } from "./send-parts";
import { getActivePersonaId, handleCommand } from "./commands";
import {
  DEFAULT_COMMAND_PREFIX,
  clearBindCode,
  ensureBindCode,
  handleBindAttempt,
  readChannelCursor,
  requireBoundChannel,
} from "./binding";
import type { ChannelAdapter, ChannelStatus } from "./types";
import { copy, type Locale } from "@shared/copy";

const CHANNEL_ID = "qq" as const;

/** The documented production OpenAPI host (unified on 2026-08-10). */
export const QQ_API_BASE = "https://api.bot.qq.com";
/**
 * The legacy sandbox host of the old channel-bot platform.
 *
 * The current pages do not document a separate sandbox host — the FAQ
 * says the new console needs no sandbox setup. It is kept because the
 * environment switch is a setting; a real sandbox connection is
 * unverified (see the progress file's unverified list).
 */
export const QQ_SANDBOX_API_BASE = "https://sandbox.api.sgroup.qq.com";
/** Where an access token is exchanged for the app id and secret. */
export const QQ_TOKEN_URL = `${QQ_API_BASE}/app/getAppAccessToken`;
/** `GROUP_AND_C2C_EVENT` — the only intent a private-message channel needs. */
export const QQ_INTENTS_C2C = 1 << 25;
/** At most four passive replies per inbound message (official limit). */
export const QQ_MAX_PASSIVE_REPLIES = 4;
/** Backoff after a dropped connection. */
export const QQ_RECONNECT_MS = 2_000;
/** Refresh the access token this long before it expires (docs: last 60 s). */
export const QQ_TOKEN_REFRESH_MS = 60_000;
/**
 * A heartbeat interval below this would be a runaway loop.
 *
 * The platform sends 45000 ms. The floor is low because a test shortens
 * the interval through `heartbeatIntervalScale`; a malformed HELLO
 * cannot turn into a busy loop.
 */
export const QQ_HEARTBEAT_MIN_MS = 100;
/** The longest command prefix worth accepting. */
export const QQ_MAX_COMMAND_PREFIX = 8;

/** The portal values the settings form asks for. */
export interface QQCredentials {
  appId: string;
  appSecret: string;
  /**
   * The portal's legacy bot Token.
   *
   * Deprecated for authentication; saved when given (see the file header),
   * never sent anywhere.
   */
  token?: string;
  /** Legacy sandbox switch; production is the documented environment. */
  environment: "production" | "sandbox";
  /** Event-subscription bitmask. `1 << 25` covers C2C messages. */
  intents: number;
  /** The prefix commands are sent with; `/bind 123456` by default. */
  commandPrefix: string;
}

/** The part of the environment the channel reads as a last resort. */
export interface QQEnvSource {
  qqBotAppId?: string;
  qqBotAppSecret?: string;
  qqBotToken?: string;
}

/** A private message, once the envelope has been interpreted. */
export interface QQMessage {
  messageId: string;
  userOpenId: string;
  username: string | null;
  text: string;
}

/**
 * The WebSocket surface the loop needs.
 *
 * The same shape as the browser/Node `WebSocket`, reduced to what the
 * loop uses so a test can pass a fake peer.
 */
export interface QQSocket {
  send(data: string): void;
  close(code?: number, reason?: string): void;
  addEventListener(
    type: "message" | "close" | "error" | "open",
    handler: (event: any) => void,
  ): void;
}

export type QQSocketFactory = (url: string) => QQSocket;

interface RunningChannel {
  controller: AbortController;
  done: Promise<void>;
  ready: boolean;
}

const running = new Map<number, RunningChannel>();

/** The OpenAPI host for this credential set. */
export function qqApiBase(credentials: Pick<QQCredentials, "environment">): string {
  return credentials.environment === "sandbox" ? QQ_SANDBOX_API_BASE : QQ_API_BASE;
}

function clean(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function parseIntents(value: unknown, fallback: number): number {
  if (typeof value === "number" && Number.isInteger(value)) return value;
  if (typeof value === "string" && /^\d+$/.test(value.trim())) {
    const parsed = Number(value.trim());
    if (Number.isSafeInteger(parsed)) return parsed;
  }
  return fallback;
}

/**
 * Fills the defaults and drops the fields the platform does not own.
 *
 * Pure: the settings form and the environment fallback both go through it,
 * so the stored JSON always has the same shape.
 */
export function normalizeQQCredentials(input: Partial<QQCredentials> | null | undefined): QQCredentials {
  const raw = input ?? {};
  const environment =
    raw.environment === "sandbox" || raw.environment === "production"
      ? raw.environment
      : "production";
  const prefix = raw.commandPrefix === undefined
    ? DEFAULT_COMMAND_PREFIX
    : clean(raw.commandPrefix).slice(0, QQ_MAX_COMMAND_PREFIX);
  return {
    appId: clean(raw.appId),
    appSecret: clean(raw.appSecret),
    ...(clean(raw.token) ? { token: clean(raw.token) } : {}),
    environment,
    intents: Math.max(0, Math.min(0x7fffffff, parseIntents(raw.intents, QQ_INTENTS_C2C))),
    commandPrefix: prefix,
  };
}

/**
 * Merges a patch into the stored credentials.
 *
 * A field that is left out keeps the value it had — so a user rotating the
 * secret does not have to retype the AppID, which they cannot see, because
 * it is never shown to them again.
 */
export function mergeQQCredentials(
  current: QQCredentials | null,
  patch: Partial<QQCredentials>,
): QQCredentials {
  const next = normalizeQQCredentials({
    ...(current ?? {}),
    ...Object.fromEntries(
      Object.entries(patch).filter(([, value]) => value !== undefined),
    ),
  });
  return next;
}

/** The credentials an operator may put in the environment instead. */
export function credentialsFromEnv(source: QQEnvSource): QQCredentials | null {
  const appId = clean(source.qqBotAppId);
  const appSecret = clean(source.qqBotAppSecret);
  if (!appId || !appSecret) return null;
  return normalizeQQCredentials({
    appId,
    appSecret,
    ...(clean(source.qqBotToken) ? { token: clean(source.qqBotToken) } : {}),
  });
}

/** The saved credentials, or the environment ones, or nothing. */
export function resolveQQCredentials(
  stored: QQCredentials | null,
  env: QQEnvSource,
): QQCredentials | null {
  return stored ?? credentialsFromEnv(env);
}

function envSource(): QQEnvSource {
  return {
    qqBotAppId: ENV.qqBotAppId,
    qqBotAppSecret: ENV.qqBotAppSecret,
    qqBotToken: ENV.qqBotToken,
  };
}

/** Reads and decrypts the stored credentials. */
async function readStoredCredentials(userId: number): Promise<QQCredentials | null> {
  const state = await db.getChannelState(userId, CHANNEL_ID);
  if (!state?.credentialsEnc) return null;
  const plain = await decryptSecret(state.credentialsEnc);
  if (!plain) return null;
  try {
    const parsed = JSON.parse(plain) as Partial<QQCredentials>;
    const normalized = normalizeQQCredentials(parsed);
    return normalized.appId && normalized.appSecret ? normalized : null;
  } catch {
    return null;
  }
}

/**
 * The effective credentials: the settings page first, the environment after.
 *
 * Exported so a test can prove the precedence without touching the
 * environment of the module load.
 */
export async function readQQCredentials(
  userId: number,
  env: QQEnvSource = envSource(),
): Promise<QQCredentials | null> {
  return resolveQQCredentials(await readStoredCredentials(userId), env);
}

/** The AppID, half hidden, so the interface can say which bot is configured. */
export function maskQQAppId(appId: string): string {
  if (appId.length <= 6) return "…";
  return `${appId.slice(0, 3)}…${appId.slice(-2)}`;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * The text of a QQ message, with the platform's inline markers removed.
 *
 * QQ can put a legacy `<@!id>` mention and `<faceType=…>` face markers in
 * a message body. They are addresses rather than words, so they are not
 * material for the persona.
 */
export function sanitizeQQText(text: string): string {
  return text
    .replace(/<@!?[^>]*>/g, "")
    .replace(/<faceType=[^>]*>/g, "")
    .replace(/\u00a0/g, " ")
    .trim();
}

/** What one dispatch event says, when it is a private message from a person. */
export function interpretQQMessage(type: string, data: any): QQMessage | null {
  if (type !== "C2C_MESSAGE_CREATE") return null;
  if (!data || typeof data !== "object") return null;
  const messageId = typeof data.id === "string" ? data.id : "";
  const author = data.author ?? {};
  const userOpenId = typeof author.user_openid === "string"
    ? author.user_openid
    : typeof author.id === "string"
      ? author.id
      : "";
  if (!messageId || !userOpenId) return null;
  if (author.bot) return null;
  const text = sanitizeQQText(typeof data.content === "string" ? data.content : "");
  if (!text) return null;
  return {
    messageId,
    userOpenId,
    username: typeof author.username === "string" && author.username ? author.username : null,
    text,
  };
}

interface QQAccessToken {
  accessToken: string;
  expiresAt: number;
}

/**
 * The access token, refreshed on time and fetched once at a time.
 *
 * The docs say a token lasts 7200 seconds and that a request inside its
 * last 60 seconds returns a new one; repeated requests otherwise return
 * the same token. Caching it avoids a request per heartbeat, and the
 * single-flight promise keeps a burst of sends from asking twice.
 */
export class QQTokenManager {
  private cached: QQAccessToken | null = null;
  private pending: Promise<QQAccessToken> | null = null;

  constructor(
    private readonly credentials: QQCredentials,
    private readonly fetchImpl: typeof fetch = (input, init) => fetch(input, init),
    private readonly now: () => number = () => Date.now(),
  ) {}

  /** Forgets the token (a 4006/4007/4004 close means it may be stale). */
  invalidate(): void {
    this.cached = null;
  }

  async get(): Promise<string> {
    const cached = this.cached;
    if (cached && cached.expiresAt - QQ_TOKEN_REFRESH_MS > this.now()) {
      return cached.accessToken;
    }
    this.pending ??= this.fetchToken().finally(() => {
      this.pending = null;
    });
    return (await this.pending).accessToken;
  }

  private async fetchToken(): Promise<QQAccessToken> {
    const response = await this.fetchImpl(QQ_TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json; charset=utf-8" },
      body: JSON.stringify({
        appId: this.credentials.appId,
        clientSecret: this.credentials.appSecret,
      }),
    });
    const body = (await response.json().catch(() => ({}))) as {
      access_token?: unknown;
      expires_in?: unknown;
      code?: unknown;
      message?: unknown;
    };
    if (!response.ok) {
      throw new Error(`QQ answered ${response.status} when asked for an access token.`);
    }
    // The token endpoint reports business errors with HTTP 200 and a code.
    if (typeof body.code === "number" && body.code !== 0) {
      const message = typeof body.message === "string" ? body.message : String(body.code);
      throw new Error(`QQ refused the AppID/AppSecret: ${message}`);
    }
    const accessToken = typeof body.access_token === "string" ? body.access_token : "";
    if (!accessToken) throw new Error("QQ returned no access token.");
    const expiresIn = Number(body.expires_in);
    const seconds = Number.isFinite(expiresIn) && expiresIn > 0 ? expiresIn : 7200;
    const token = { accessToken, expiresAt: this.now() + seconds * 1000 };
    this.cached = token;
    return token;
  }
}

/** Asks the platform for the gateway address of this bot. */
export async function fetchQQGatewayUrl(
  fetchImpl: typeof fetch,
  credentials: QQCredentials,
  accessToken: string,
): Promise<string> {
  const response = await fetchImpl(`${qqApiBase(credentials)}/gateway`, {
    headers: { Authorization: `QQBot ${accessToken}` },
  });
  const body = (await response.json().catch(() => ({}))) as { url?: unknown; err_code?: unknown; message?: unknown };
  if (!response.ok) {
    throw new Error(`QQ answered ${response.status} when asked for the gateway.`);
  }
  if (typeof body.err_code === "number" && body.err_code !== 0) {
    throw new Error(`QQ refused the gateway request: ${String(body.message ?? body.err_code)}`);
  }
  const url = typeof body.url === "string" ? body.url : "";
  if (!/^wss:\/\//i.test(url)) {
    throw new Error("QQ did not return a websocket address.");
  }
  return url;
}

export interface QQSentMessage {
  replyToMessageId?: string;
  /** Which passive reply of the same inbound message this is (1..4). */
  messageSequence?: number;
}

/**
 * One private message send.
 *
 * With `replyToMessageId` it is a passive reply (60-minute window, at most
 * four per inbound message, and a unique `messageSequence` per reply);
 * without one it is a proactive message, which the platform limits
 * separately and the user can switch off.
 */
export async function sendQQMessage(
  fetchImpl: typeof fetch,
  credentials: QQCredentials,
  accessToken: string,
  userOpenId: string,
  text: string,
  sent: QQSentMessage = {},
): Promise<void> {
  const body: Record<string, unknown> = { content: text, msg_type: 0 };
  if (sent.replyToMessageId && sent.messageSequence) {
    body.msg_id = sent.replyToMessageId;
    body.msg_seq = sent.messageSequence;
  }
  const response = await fetchImpl(
    `${qqApiBase(credentials)}/v2/users/${encodeURIComponent(userOpenId)}/messages`,
    {
      method: "POST",
      headers: {
        Authorization: `QQBot ${accessToken}`,
        "Content-Type": "application/json; charset=utf-8",
      },
      body: JSON.stringify(body),
    },
  );
  const raw = await response.text().catch(() => "");
  let parsed: { err_code?: unknown; message?: unknown } = {};
  try {
    parsed = JSON.parse(raw) as typeof parsed;
  } catch {
    parsed = {};
  }
  const failed = !response.ok
    || (typeof parsed.err_code === "number" && parsed.err_code !== 0);
  if (failed) {
    const detail = typeof parsed.message === "string"
      ? parsed.message
      : raw.slice(0, 200);
    throw new Error(`QQ answered ${response.status}: ${detail}`);
  }
}

/**
 * Handles one private QQ message for one user.
 *
 * The order is the binding rule: an unbound conversation may only say the
 * bind command; only a bound conversation reaches commands and the
 * pipeline, and an unbound message never touches the database.
 */
export async function handleQQMessage(params: {
  userId: number;
  message: QQMessage;
  sendText: (userOpenId: string, text: string, sent?: QQSentMessage) => Promise<void>;
  locale?: Locale;
  commandPrefix?: string;
}): Promise<void> {
  const { userId, message, sendText } = params;
  const locale = params.locale ?? (await db.getUserLocale(userId).catch(() => "zh" as Locale));
  const commandPrefix = params.commandPrefix ?? DEFAULT_COMMAND_PREFIX;

  /**
   * Each outgoing bubble is a passive reply to the same inbound message.
   *
   * The platform accepts at most four of them; after that the bubble is
   * sent as a proactive message instead of a duplicate `msg_seq`, which
   * the platform rejects. This only happens on a long burst.
   */
  let sequence = 0;
  const reply = async (text: string) => {
    sequence += 1;
    const passive = sequence <= QQ_MAX_PASSIVE_REPLIES;
    await sendText(
      message.userOpenId,
      text,
      passive
        ? { replyToMessageId: message.messageId, messageSequence: sequence }
        : {},
    );
  };

  const binding = await requireBoundChannel({
    userId,
    channel: CHANNEL_ID,
    conversationKey: message.userOpenId,
  });
  if (!binding) {
    const outcome = await handleBindAttempt({
      userId,
      channel: CHANNEL_ID,
      conversationKey: message.userOpenId,
      conversationName: message.username,
      text: message.text,
      locale,
      commandPrefix,
    });
    if (outcome.handled && outcome.reply) await reply(outcome.reply);
    return;
  }

  const defaultPersona = await db.getChannelDefaultPersona(userId, CHANNEL_ID);
  if (!defaultPersona) return;
  let commandResult: Awaited<ReturnType<typeof handleCommand>>;
  try {
    commandResult = await handleCommand({
      userId,
      conversationKey: message.userOpenId,
      text: message.text,
      defaultPersonaId: defaultPersona.personaId,
      channel: CHANNEL_ID,
      sendLetter: async (letter) => {
        await reply(letter);
        return true;
      },
    });
  } catch (error) {
    console.warn("[QQ] The command failed:", (error as Error).message);
    await reply(copy(locale, "channels.replyFailed"));
    return;
  }
  if (commandResult.handled) {
    if (commandResult.reply) await reply(commandResult.reply);
    return;
  }

  const personaId = getActivePersonaId(message.userOpenId, binding.personaId, userId);
  let conversation: Awaited<ReturnType<typeof handleChannelChat>> = null;
  try {
    conversation = await handleChannelChat({
      userId,
      conversationKey: message.userOpenId,
      personaId,
      messageText: message.text,
      channel: CHANNEL_ID,
      locale,
    });
  } catch (error) {
    console.warn("[QQ] Could not answer:", (error as Error).message);
    await reply(copy(locale, "channels.replyFailed"));
    return;
  }
  if (!conversation) return;
  try {
    await sendChannelParts(conversation, (part) => reply(part));
  } catch (error) {
    console.warn("[QQ] Could not send the reply:", (error as Error).message);
    await reply(
      copy(locale, "channels.messageFailed", {
        reason: copy(locale, "channels.deliveryFailed"),
      }),
    ).catch(() => undefined);
  }
}

/** A bounded set of the message ids already handled, so redelivery is not answered twice. */
function createSeenMessages(limit = 5000): (userId: number, messageId: string) => boolean {
  const seen = new Set<string>();
  return (userId, messageId) => {
    const key = `${userId}:${messageId}`;
    if (seen.has(key)) return false;
    if (seen.size >= limit) {
      const oldest = seen.values().next().value;
      if (oldest) seen.delete(oldest);
    }
    seen.add(key);
    return true;
  };
}

type DispatchHandler = (type: string, data: unknown) => void;

export interface QQRunOptions {
  userId: number;
  credentials: QQCredentials;
  signal: AbortSignal;
  fetchImpl?: typeof fetch;
  tokenManager?: QQTokenManager;
  socketFactory?: QQSocketFactory;
  onMessage: (message: QQMessage) => Promise<void>;
  onReady?: () => void;
  onDisconnected?: (info: { code: number; fatal: boolean }) => void;
  onError?: (error: Error) => void;
  /** Tests shorten the wait; production uses the documented backoff. */
  reconnectDelayMs?: number;
  /** Tests shorten the heartbeat; production uses HELLO's own interval. */
  heartbeatIntervalScale?: number;
}

/** Close codes the official table marks as not retryable. */
export const QQ_FATAL_CLOSE_CODES = new Set([4001, 4002, 4010, 4011, 4012, 4013, 4014, 4914, 4915]);
/** Close codes after which the session cannot be resumed. */
export const QQ_REIDENTIFY_CLOSE_CODES = new Set([4004, 4006, 4007]);

/**
 * The gateway loop.
 *
 * It reconnects until the signal aborts; a resumable session is preferred
 * after a drop, exactly as the WebSocket page documents. Everything the
 * loop needs — socket, fetch, clock — is injected so a test can drive a
 * protocol peer without a network.
 */
export async function runQQGateway(params: QQRunOptions): Promise<void> {
  const fetchImpl: typeof fetch = params.fetchImpl ?? ((input, init) => fetch(input, init));
  const tokenManager = params.tokenManager ?? new QQTokenManager(params.credentials, fetchImpl);
  const socketFactory: QQSocketFactory =
    params.socketFactory ?? ((url) => new WebSocket(url) as unknown as QQSocket);
  const delay = params.reconnectDelayMs ?? QQ_RECONNECT_MS;
  const heartbeatScale = params.heartbeatIntervalScale ?? 1;
  const seen = createSeenMessages();

  let sessionId: string | null = null;
  let lastSequence: number | null = null;

  for (;;) {
    if (params.signal.aborted) return;

    let fatal = false;
    try {
      const accessToken = await tokenManager.get();
      const gatewayUrl = await fetchQQGatewayUrl(fetchImpl, params.credentials, accessToken);
      await new Promise<void>((resolve) => {
        const socket = socketFactory(gatewayUrl);
        let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
        let awaitingAck = false;
        let settled = false;

        const finish = () => {
          if (settled) return;
          settled = true;
          if (heartbeatTimer) clearInterval(heartbeatTimer);
          params.signal.removeEventListener("abort", onAbort);
          resolve();
        };

        /**
         * A stopped channel closes its socket.
         *
         * Waiting for the socket to fail would leave the platform's
         * connection open after the user stopped the channel.
         */
        const onAbort = () => {
          try {
            socket.close(1000, "stopped");
          } catch {
            // Already closed.
          }
          finish();
        };
        if (params.signal.aborted) {
          onAbort();
          return;
        }
        params.signal.addEventListener("abort", onAbort, { once: true });

        const sendHeartbeat = () => {
          if (awaitingAck) {
            // A previous beat was never acknowledged: the link is dead.
            socket.close(4009, "heartbeat ACK timeout");
            return;
          }
          awaitingAck = true;
          try {
            socket.send(JSON.stringify({ op: 1, d: lastSequence }));
          } catch {
            // The close handler reconnects.
          }
        };

        socket.addEventListener("open", () => undefined);
        socket.addEventListener("error", (event: unknown) => {
          params.onError?.(
            event instanceof Error ? event : new Error("The QQ socket failed."),
          );
        });
        socket.addEventListener("close", (event: any) => {
          const parsedCode = Number(event?.code ?? 0);
          const code = Number.isFinite(parsedCode) ? parsedCode : 0;
          if (QQ_FATAL_CLOSE_CODES.has(code)) {
            fatal = true;
          } else if (QQ_REIDENTIFY_CLOSE_CODES.has(code)) {
            sessionId = null;
            lastSequence = null;
            tokenManager.invalidate();
          } else if (code >= 4900 && code <= 4913) {
            sessionId = null;
          }
          // 4009 keeps the session: the platform replays what was missed.
          params.onDisconnected?.({ code, fatal });
          finish();
        });

        const dispatch: DispatchHandler = (type, data) => {
          if (type === "READY") {
            const session = (data as { session_id?: unknown } | null)?.session_id;
            sessionId = typeof session === "string" ? session : null;
            params.onReady?.();
            return;
          }
          if (type === "RESUMED") {
            params.onReady?.();
            return;
          }
          const message = interpretQQMessage(type, data);
          if (!message) return;
          if (!seen(params.userId, message.messageId)) return;
          void params.onMessage(message).catch((error: unknown) => {
            params.onError?.(error instanceof Error ? error : new Error(String(error)));
          });
        };

        socket.addEventListener("message", (event: any) => {
          let payload: any;
          try {
            payload = JSON.parse(String(event?.data ?? "{}"));
          } catch {
            return;
          }
          if (typeof payload?.s === "number") lastSequence = payload.s;
          switch (payload?.op) {
            case 10: {
              const rawInterval = Number(payload?.d?.heartbeat_interval);
              const interval = Number.isFinite(rawInterval) && rawInterval > 0
                ? Math.max(QQ_HEARTBEAT_MIN_MS, Math.floor(rawInterval * heartbeatScale))
                : 45_000;
              if (sessionId && lastSequence !== null) {
                socket.send(JSON.stringify({
                  op: 6,
                  d: {
                    token: `QQBot ${accessToken}`,
                    session_id: sessionId,
                    seq: lastSequence,
                  },
                }));
              } else {
                socket.send(JSON.stringify({
                  op: 2,
                  d: {
                    token: `QQBot ${accessToken}`,
                    intents: params.credentials.intents,
                    shard: [0, 1],
                    properties: {
                      $os: process.platform,
                      $browser: "mirrai",
                      $device: "mirrai",
                    },
                  },
                }));
              }
              sendHeartbeat();
              heartbeatTimer = setInterval(sendHeartbeat, interval);
              return;
            }
            case 11:
              awaitingAck = false;
              return;
            case 7:
              socket.close();
              return;
            case 9:
              // The identify/resume parameters were wrong. If the platform
              // says the session cannot be resumed, forget it and identify
              // from scratch next time; otherwise keep it for RESUME.
              if (!payload?.d) {
                sessionId = null;
                lastSequence = null;
                tokenManager.invalidate();
              }
              socket.close();
              return;
            case 0:
              dispatch(String(payload?.t ?? ""), payload?.d);
              return;
            default:
              return;
          }
        });
      });
    } catch (error) {
      params.onError?.(error instanceof Error ? error : new Error(String(error)));
    }

    if (params.signal.aborted) return;
    if (fatal) return;
    await new Promise((resolve) => setTimeout(resolve, delay));
  }
}

function cancelRunning(userId: number): void {
  const channel = running.get(userId);
  if (!channel) return;
  channel.controller.abort();
  running.delete(userId);
}

function messageFailureCode(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.slice(0, 200);
}

/**
 * The QQ channel adapter.
 */
class QQAdapter implements ChannelAdapter {
  id = CHANNEL_ID;
  label = "QQ";
  labelForLocale = (locale: Locale) => copy(locale, "channels.channelNameQQ");
  requiresCredentials = true;

  /**
   * Stores the credentials, merged over the ones already saved.
   *
   * Every field except the AppID and AppSecret may be left out, and the
   * one left out keeps its old value. The secret half is encrypted before
   * it touches the database, and it is never read back into a response.
   */
  async setCredentials(
    userId: number,
    credentials: Partial<QQCredentials>,
    locale: Locale = "zh",
  ): Promise<void> {
    const appId = credentials.appId === undefined ? undefined : clean(credentials.appId);
    if (appId !== undefined && appId && !/^\d{5,32}$/.test(appId)) {
      throw new Error(copy(locale, "errors.qqAppIdInvalid"));
    }
    if (credentials.intents !== undefined) {
      const intents = typeof credentials.intents === "number"
        ? credentials.intents
        : Number(String(credentials.intents).trim());
      if (!Number.isInteger(intents) || intents < 0 || intents > 0x7fffffff) {
        throw new Error(copy(locale, "errors.qqIntentsInvalid"));
      }
    }
    if (credentials.commandPrefix !== undefined) {
      const prefix = clean(credentials.commandPrefix);
      if (prefix.length > QQ_MAX_COMMAND_PREFIX || /\s/.test(prefix)) {
        throw new Error(copy(locale, "errors.qqCommandPrefixInvalid"));
      }
    }
    const stored = await readStoredCredentials(userId);
    const merged = mergeQQCredentials(stored, {
      ...credentials,
      ...(appId !== undefined ? { appId } : {}),
      ...(credentials.commandPrefix !== undefined
        ? { commandPrefix: clean(credentials.commandPrefix) }
        : {}),
    });
    if (!merged.appId || !merged.appSecret) {
      throw new Error(copy(locale, "errors.qqCredentialsIncomplete"));
    }
    await db.upsertChannelState(userId, CHANNEL_ID, {
      credentialsEnc: await encryptSecret(JSON.stringify(merged)),
      status: "configured",
      lastError: null,
    });
  }

  /**
   * Forgets the credentials and stops the channel.
   *
   * The row keeps its own cursor; only the secret and the status go. A
   * later start asks for new credentials instead of using a half
   * configured channel.
   */
  async clearCredentials(userId: number): Promise<void> {
    cancelRunning(userId);
    await db.upsertChannelState(userId, CHANNEL_ID, {
      credentialsEnc: null,
      status: "unconfigured",
      lastError: null,
    });
  }

  async start(userId: number, locale: Locale = "zh"): Promise<void> {
    /**
     * The slot is reserved synchronously, before the first await.
     *
     * Starting takes several awaits (read the credentials, make a bind code,
     * write the state) before the gateway can open. Two starts in that window
     * used to both see "nothing running", both connect, and the platform
     * delivered every event twice; a stop pressed in that window could be
     * overwritten by the connection that finished setting up afterwards.
     * Reserving first gives the second call something to replace: it aborts
     * this attempt, so only one gateway can be live and a stop wins.
     */
    cancelRunning(userId);
    const controller = new AbortController();
    const entry: RunningChannel = {
      controller,
      ready: false,
      done: Promise.resolve(),
    };
    running.set(userId, entry);
    const isCurrent = () => running.get(userId) === entry;
    const giveUp = () => {
      if (isCurrent()) running.delete(userId);
      return;
    };

    let credentials: Awaited<ReturnType<typeof readQQCredentials>>;
    try {
      credentials = await readQQCredentials(userId);
    } catch (error) {
      giveUp();
      throw error;
    }
    if (!isCurrent()) return;
    if (!credentials) {
      giveUp();
      throw new Error(copy(locale, "errors.channelCredentialsMissing"));
    }

    try {
      await ensureBindCode(userId, CHANNEL_ID);
    } catch (error) {
      giveUp();
      throw error;
    }
    if (!isCurrent()) return;

    try {
      await db.upsertChannelState(userId, CHANNEL_ID, {
        status: "running",
        lastError: null,
      });
    } catch (error) {
      giveUp();
      throw error;
    }
    if (!isCurrent()) return;

    const tokenManager = new QQTokenManager(credentials);
    const sendText = async (
      userOpenId: string,
      text: string,
      sent: QQSentMessage = {},
    ) => {
      const accessToken = await tokenManager.get();
      await sendQQMessage(fetch, credentials, accessToken, userOpenId, text, sent);
    };

    /**
     * Only the connection that is still the one running may write state.
     *
     * A stopped or replaced connection can deliver its close event after
     * the next start has already begun (WebSocket close events are
     * asynchronous), and its "reconnecting" write would then overwrite the
     * new state — or a "stopped" status the user just asked for.
     */
    entry.done = runQQGateway({
      userId,
      credentials,
      signal: controller.signal,
      tokenManager,
      onMessage: (message) =>
        handleQQMessage({
          userId,
          message,
          sendText,
          locale,
          commandPrefix: credentials.commandPrefix,
        }),
      onReady: () => {
        if (!isCurrent()) return;
        entry.ready = true;
        void db
          .upsertChannelState(userId, CHANNEL_ID, { status: "connected", lastError: null })
          .catch(() => undefined);
      },
      onDisconnected: ({ code, fatal }) => {
        if (!isCurrent()) return;
        entry.ready = false;
        if (fatal) {
          void db
            .upsertChannelState(userId, CHANNEL_ID, {
              status: "error",
              lastError: copy(locale, "errors.qqConnectionClosed", { code }),
            })
            .catch(() => undefined);
        } else {
          void db
            .upsertChannelState(userId, CHANNEL_ID, { status: "reconnecting" })
            .catch(() => undefined);
        }
      },
      onError: (error) => {
        if (!isCurrent()) return;
        void db
          .upsertChannelState(userId, CHANNEL_ID, { lastError: messageFailureCode(error) })
          .catch(() => undefined);
      },
    }).catch((error) => {
      console.warn("[QQ] The gateway loop stopped:", (error as Error).message);
    });
  }

  async stop(userId: number): Promise<void> {
    cancelRunning(userId);
    const credentials = await readQQCredentials(userId).catch(() => null);
    await db
      .upsertChannelState(userId, CHANNEL_ID, {
        status: credentials ? "stopped" : "unconfigured",
      })
      .catch(() => undefined);
  }

  async stopAll(): Promise<void> {
    for (const userId of [...running.keys()]) cancelRunning(userId);
  }

  async status(userId: number): Promise<ChannelStatus> {
    const state = await db.getChannelState(userId, CHANNEL_ID).catch(() => undefined);
    const credentials = await readQQCredentials(userId).catch(() => null);
    const entry = running.get(userId);
    const cursor = await readChannelCursor(userId, CHANNEL_ID);
    const bindings = await db
      .getChannelBindingsByUserId(userId, CHANNEL_ID)
      .catch(() => []);
    const bindingCount = bindings.filter((row) => row.isActive).length;
    const configured = Boolean(credentials);
    const connected = Boolean(entry?.ready) || state?.status === "connected";
    return {
      channel: CHANNEL_ID,
      connected,
      status: state?.status ?? (configured ? (connected ? "connected" : "stopped") : "unconfigured"),
      detail: {
        configured,
        ...(credentials
          ? {
              appId: maskQQAppId(credentials.appId),
              environment: credentials.environment,
              intents: credentials.intents,
              commandPrefix: credentials.commandPrefix,
              hasLegacyToken: Boolean(credentials.token),
            }
          : {}),
        ...(state?.lastError ? { error: state.lastError } : {}),
        ...(cursor.bindCode && bindingCount === 0 ? { bindCode: cursor.bindCode } : {}),
        ...(cursor.bindCode && bindingCount === 0
          ? { bindNoteKey: "channels.bindCodeNote" }
          : {}),
      },
    };
  }

  async send(
    userId: number,
    targetId: string,
    text: string,
    locale: Locale = "zh",
  ): Promise<void> {
    const credentials = await readQQCredentials(userId);
    if (!credentials) throw new Error(copy(locale, "errors.channelCredentialsMissing"));
    const tokenManager = new QQTokenManager(credentials);
    const accessToken = await tokenManager.get();
    await sendQQMessage(fetch, credentials, accessToken, targetId, text);
  }

  async setDefaultPersona(userId: number, personaId: number): Promise<void> {
    await db.setChannelDefaultPersona({ userId, channel: CHANNEL_ID, personaId });
  }

  async restore(userId: number): Promise<boolean> {
    const credentials = await readQQCredentials(userId);
    if (!credentials) return false;
    const state = await db.getChannelState(userId, CHANNEL_ID).catch(() => undefined);
    if (!state?.status || !["running", "connected", "reconnecting"].includes(state.status)) {
      return false;
    }
    await this.start(userId);
    return true;
  }
}

export const qqAdapter = new QQAdapter();

/** The channel id as the enum knows it. Kept next to the adapter. */
export const QQ_CHANNEL = CHANNEL_ID;

/** Uses the code up after a bind; exported for the tests. */
export { clearBindCode as clearQQBindCode };
