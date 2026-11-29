/**
 * System notifications for the native shells (C8.8).
 *
 * A phone that installed `mobile/ios` or `mobile/android` registers its
 * push token with the server; this module then sends the same event that
 * the browser push sends, through Apple's APNs or Google's FCM. Both
 * services are contacted only when the operator has configured the
 * credentials — with no credentials nothing is sent and the settings page
 * says the feature is not configured.
 *
 * Protocols checked against the official documentation (2026-11-28):
 *   APNs provider API (HTTP/2, JWT ES256):
 *   https://developer.apple.com/documentation/usernotifications/sending-notification-requests-to-apns
 *   https://developer.apple.com/documentation/usernotifications/establishing-a-token-based-connection-to-apns
 *   FCM HTTP v1 + OAuth2 service account:
 *   https://firebase.google.com/docs/cloud-messaging/send-message
 *   https://developers.google.com/identity/protocols/oauth2/service-account
 *
 * No dependency was added: the JWT signing uses `node:crypto`, APNs is a
 * direct `node:http2` connection, and FCM is plain `fetch`. Both paths are
 * injectable so the tests drive a fake service and no test opens a socket.
 *
 * What a notification says is deliberately small: by default no persona
 * name and no message text, just "Mirrai" and "there is a new message"
 * in the device's language. The person can switch on a preview per
 * device; then the name and the first 40 characters go to Apple or
 * Google. When delivery is refused because the token is gone (APNs 410,
 * FCM 404/UNREGISTERED), the row is removed.
 */
import { createSign } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { connect as http2Connect } from "node:http2";
import { ENV } from "./env";
import * as db from "../db";
import { copy, type Locale } from "@shared/copy";
import { previewText, type PushEvent } from "./push-payload";

/** The APNs host for each environment. */
export const APNS_HOSTS = {
  production: "api.push.apple.com",
  sandbox: "api.sandbox.push.apple.com",
} as const;

export type ApnsEnvironment = keyof typeof APNS_HOSTS;

export interface ApnsConfig {
  keyId: string;
  teamId: string;
  topic: string;
  privateKey: string;
  environment: ApnsEnvironment;
}

export interface FcmConfig {
  projectId: string;
  clientEmail: string;
  privateKey: string;
}

export interface NativePushConfig {
  apns: ApnsConfig | null;
  fcm: FcmConfig | null;
}

/** The environment-shaped input, so a test can pass its own values. */
export interface NativePushEnv {
  apnsKeyId?: string;
  apnsTeamId?: string;
  apnsTopic?: string;
  apnsPrivateKey?: string;
  apnsKeyPath?: string;
  apnsEnvironment?: string;
  fcmProjectId?: string;
  fcmClientEmail?: string;
  fcmPrivateKey?: string;
}

/** The device fields delivery needs (a row, or a plain object in a test). */
export interface NativePushTarget {
  id?: number;
  token: string;
  platform: string;
  locale: string;
  showPreview: boolean;
}

export interface ApnsRequest {
  path: string;
  headers: Record<string, string>;
  payload: string;
}

export interface ApnsResponse {
  status: number;
  reason: string;
}

/** The one network operation APNs needs, so a test can fake it. */
export interface ApnsTransport {
  send(host: string, request: ApnsRequest): Promise<ApnsResponse>;
}

export interface DeliveryCounts {
  sent: number;
  failed: number;
  removed: number;
  skipped: number;
}

/** Turns a literal `\n` in an environment value into a real newline. */
function unescapePem(value: string): string {
  return value.includes("\\n") ? value.replace(/\\n/g, "\n") : value;
}

function readPrivateKey(inline: string | undefined, file: string | undefined): string {
  const fromEnv = unescapePem((inline ?? "").trim());
  if (fromEnv) return fromEnv;
  const path = (file ?? "").trim();
  if (!path || !existsSync(path)) return "";
  try {
    return readFileSync(path, "utf8").trim();
  } catch {
    return "";
  }
}

/**
 * The credentials that are configured, or null for each platform.
 *
 * Reading the key file is part of this, so a path that does not exist
 * simply means "not configured" rather than a crash at boot.
 */
export function nativePushConfig(env: NativePushEnv = ENV): NativePushConfig {
  const apnsPrivateKey = readPrivateKey(env.apnsPrivateKey, env.apnsKeyPath);
  const apns: ApnsConfig | null =
    env.apnsKeyId && env.apnsTeamId && env.apnsTopic && apnsPrivateKey
      ? {
          keyId: env.apnsKeyId.trim(),
          teamId: env.apnsTeamId.trim(),
          topic: env.apnsTopic.trim(),
          privateKey: apnsPrivateKey,
          environment: env.apnsEnvironment === "sandbox" ? "sandbox" : "production",
        }
      : null;

  const fcmPrivateKey = unescapePem((env.fcmPrivateKey ?? "").trim());
  const fcm: FcmConfig | null =
    env.fcmProjectId && env.fcmClientEmail && fcmPrivateKey
      ? {
          projectId: env.fcmProjectId.trim(),
          clientEmail: env.fcmClientEmail.trim(),
          privateKey: fcmPrivateKey,
        }
      : null;

  return { apns, fcm };
}

/** What the settings page may know: whether each service is configured. */
export function nativePushStatus(env: NativePushEnv = ENV): {
  apnsConfigured: boolean;
  fcmConfigured: boolean;
  apnsEnvironment: ApnsEnvironment;
} {
  const config = nativePushConfig(env);
  return {
    apnsConfigured: Boolean(config.apns),
    fcmConfigured: Boolean(config.fcm),
    apnsEnvironment: env.apnsEnvironment === "sandbox" ? "sandbox" : "production",
  };
}

function base64Url(value: Buffer | string): string {
  return Buffer.from(value)
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

/**
 * The APNs provider token: ES256 over a P-256 key.
 *
 * The header names the key, the claims name the team; Apple wants a
 * token younger than one hour and asks for it to be refreshed no more
 * often than every 20 minutes, so the caller caches it for 45. The
 * signature must be the raw `r || s` form (`ieee-p1363`), not DER.
 */
export function buildApnsJwt(
  config: Pick<ApnsConfig, "keyId" | "teamId" | "privateKey">,
  now = Date.now(),
): string {
  const header = base64Url(JSON.stringify({ alg: "ES256", kid: config.keyId }));
  const claims = base64Url(JSON.stringify({ iss: config.teamId, iat: Math.floor(now / 1000) }));
  const signingInput = `${header}.${claims}`;
  const signer = createSign("SHA256");
  signer.update(signingInput);
  const signature = signer.sign({ key: config.privateKey, dsaEncoding: "ieee-p1363" });
  return `${signingInput}.${base64Url(signature)}`;
}

interface CachedApnsToken {
  token: string;
  expiresAt: number;
  keyId: string;
  teamId: string;
}

let cachedApnsToken: CachedApnsToken | null = null;
/** Refresh before Apple's one-hour limit; 45 minutes leaves room. */
export const APNS_TOKEN_TTL_MS = 45 * 60_000;

/** The provider token, cached for 45 minutes per key. */
export function apnsAuthorization(
  config: ApnsConfig,
  now = Date.now(),
): { token: string; cached: boolean } {
  const cached = cachedApnsToken;
  if (
    cached
    && cached.keyId === config.keyId
    && cached.teamId === config.teamId
    && cached.expiresAt > now
  ) {
    return { token: cached.token, cached: true };
  }
  const token = buildApnsJwt(config, now);
  cachedApnsToken = {
    token,
    expiresAt: now + APNS_TOKEN_TTL_MS,
    keyId: config.keyId,
    teamId: config.teamId,
  };
  return { token, cached: false };
}

/** Forgets the cached APNs token (a 403 expired-token response). */
export function clearApnsTokenCache(): void {
  cachedApnsToken = null;
}

/** The host APNs will be asked at, from the configured environment. */
export function apnsHost(config: Pick<ApnsConfig, "environment">): string {
  return APNS_HOSTS[config.environment];
}

/**
 * The visible text of a native notification.
 *
 * Without a preview it is only the product name and a sentence in the
 * device's language — no persona, no message. With a preview it is the
 * persona name and the first 40 characters, exactly like the browser
 * payload.
 */
export function nativeNotificationText(
  device: Pick<NativePushTarget, "locale" | "showPreview">,
  event: PushEvent,
): { title: string; body: string } {
  const locale: Locale = device.locale === "en" || device.locale === "zh-Hant"
    ? device.locale
    : "zh";
  const generic = copy(locale, "push.nativeBody");
  if (!device.showPreview) return { title: "Mirrai", body: generic };
  return {
    title: event.personaName || "Mirrai",
    body: event.text ? previewText(event.text) : generic,
  };
}

/** The JSON body APNs receives for one device. */
export function buildApnsPayload(
  device: Pick<NativePushTarget, "locale" | "showPreview">,
  event: PushEvent,
): string {
  const text = nativeNotificationText(device, event);
  return JSON.stringify({
    aps: {
      alert: { title: text.title, body: text.body },
      sound: "default",
    },
    kind: event.kind,
    personaId: event.personaId,
    url: `/chat/${event.personaId}`,
  });
}

/** Sends one notification through APNs. Never includes secrets in errors. */
export async function sendApnsNotification(params: {
  config: ApnsConfig;
  device: NativePushTarget;
  event: PushEvent;
  transport: ApnsTransport;
  now?: number;
}): Promise<{ ok: boolean; status: number; invalidToken: boolean; detail: string }> {
  const { config, device, event, transport } = params;
  const { token } = apnsAuthorization(config, params.now);
  const payload = buildApnsPayload(device, event);
  const response = await transport.send(apnsHost(config), {
    path: `/3/device/${encodeURIComponent(device.token)}`,
    headers: {
      authorization: `bearer ${token}`,
      "apns-topic": config.topic,
      "apns-push-type": "alert",
      "apns-priority": "10",
      "content-type": "application/json",
    },
    payload,
  });
  const ok = response.status === 200;
  const invalidToken = response.status === 410
    || (response.status === 400
      && /BadDeviceToken|DeviceTokenNotForTopic|Unregistered/i.test(response.reason));
  if (response.status === 403 && /ExpiredProviderToken/i.test(response.reason)) {
    clearApnsTokenCache();
  }
  return {
    ok,
    status: response.status,
    invalidToken,
    detail: ok ? "" : `${response.status} ${response.reason}`.trim().slice(0, 200),
  };
}

/**
 * The real APNs transport: one HTTP/2 connection per send.
 *
 * The connection is closed when the response ends. A timeout is derived
 * from the request so a network black hole cannot hold a notification
 * job open for ever.
 */
export function createHttp2ApnsTransport(
  timeoutMs = 10_000,
  connect: typeof http2Connect = http2Connect,
): ApnsTransport {
  return {
    send(host, request) {
      return new Promise<ApnsResponse>((resolve, reject) => {
        const client = connect(`https://${host}`);
        let settled = false;
        const finish = (fn: () => void) => {
          if (settled) return;
          settled = true;
          try {
            client.close();
          } catch {
            // Already closed.
          }
          fn();
        };
        client.on("error", (error) => finish(() => reject(error)));
        const stream = client.request({
          ":method": "POST",
          ":path": request.path,
          ...request.headers,
        });
        stream.setEncoding("utf8");
        let status = 0;
        let body = "";
        stream.on("response", (headers) => {
          status = Number(headers[":status"] ?? 0);
        });
        stream.on("data", (chunk: string) => {
          body += chunk;
        });
        stream.on("end", () => finish(() => resolve({ status, reason: body.slice(0, 300) })));
        stream.on("error", (error) => finish(() => reject(error)));
        stream.setTimeout(timeoutMs, () => {
          finish(() => reject(new Error("APNs did not answer in time.")));
        });
        stream.end(request.payload);
      });
    },
  };
}

// ─── FCM (Google) ─────────────────────────────────────────────────────────

export const FCM_SCOPE = "https://www.googleapis.com/auth/firebase.messaging";
export const FCM_TOKEN_URL = "https://oauth2.googleapis.com/token";
export const FCM_SEND_URL = "https://fcm.googleapis.com/v1/projects";
export const FCM_TOKEN_TTL_MS = 50 * 60_000;

/**
 * The OAuth2 assertion for a service account: RS256 over the usual
 * claims. The audience is Google's token endpoint.
 */
export function buildFcmJwt(config: FcmConfig, now = Date.now()): string {
  const issuedAt = Math.floor(now / 1000);
  const header = base64Url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claims = base64Url(JSON.stringify({
    iss: config.clientEmail,
    scope: FCM_SCOPE,
    aud: FCM_TOKEN_URL,
    iat: issuedAt,
    exp: issuedAt + 3600,
  }));
  const signingInput = `${header}.${claims}`;
  const signer = createSign("RSA-SHA256");
  signer.update(signingInput);
  return `${signingInput}.${base64Url(signer.sign(config.privateKey))}`;
}

interface CachedFcmToken {
  token: string;
  expiresAt: number;
  key: string;
}

const fcmTokens = new Map<string, CachedFcmToken>();

/** Forgets cached FCM access tokens (tests, or a revoked service account). */
export function clearFcmTokenCache(): void {
  fcmTokens.clear();
}

function fcmCacheKey(config: FcmConfig): string {
  return `${config.projectId}:${config.clientEmail}`;
}

/**
 * Exchanges the service-account assertion for an access token.
 *
 * Cached for 50 minutes; the token endpoint returns `expires_in` and the
 * cache never outlives it.
 */
export async function fetchFcmAccessToken(
  fetchImpl: typeof fetch,
  config: FcmConfig,
  now = Date.now(),
): Promise<string> {
  const key = fcmCacheKey(config);
  const cached = fcmTokens.get(key);
  if (cached && cached.expiresAt > now) return cached.token;
  const assertion = buildFcmJwt(config, now);
  const response = await fetchImpl(FCM_TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion,
    }).toString(),
  });
  const body = (await response.json().catch(() => ({}))) as {
    access_token?: unknown;
    expires_in?: unknown;
  };
  if (!response.ok || typeof body.access_token !== "string" || !body.access_token) {
    throw new Error(`Google refused the service-account assertion (${response.status}).`);
  }
  const expiresIn = Number(body.expires_in);
  const ttl = Number.isFinite(expiresIn) && expiresIn > 0
    ? Math.min(expiresIn * 1000, FCM_TOKEN_TTL_MS)
    : FCM_TOKEN_TTL_MS;
  fcmTokens.set(key, { token: body.access_token, expiresAt: now + ttl, key });
  return body.access_token;
}

/** The FCM v1 message for one device. */
export function buildFcmMessage(
  device: Pick<NativePushTarget, "locale" | "showPreview" | "token">,
  event: PushEvent,
): Record<string, unknown> {
  const text = nativeNotificationText(device, event);
  return {
    message: {
      token: device.token,
      notification: { title: text.title, body: text.body },
      data: {
        kind: event.kind,
        personaId: String(event.personaId),
        url: `/chat/${event.personaId}`,
      },
      android: {
        priority: "high",
        notification: { channel_id: "mirrai_messages" },
      },
      apns: {
        payload: { aps: { sound: "default" } },
      },
    },
  };
}

/** Sends one notification through FCM. Never includes the token in errors. */
export async function sendFcmNotification(params: {
  config: FcmConfig;
  device: NativePushTarget;
  event: PushEvent;
  fetchImpl: typeof fetch;
  now?: number;
}): Promise<{ ok: boolean; status: number; invalidToken: boolean; detail: string }> {
  const { config, device, event } = params;
  const accessToken = await fetchFcmAccessToken(params.fetchImpl, config, params.now);
  const response = await params.fetchImpl(
    `${FCM_SEND_URL}/${encodeURIComponent(config.projectId)}/messages:send`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json; charset=utf-8",
      },
      body: JSON.stringify(buildFcmMessage(device, event)),
    },
  );
  const raw = await response.text().catch(() => "");
  let parsed: any = {};
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch {
    parsed = {};
  }
  const errorStatus = String(parsed?.error?.status ?? "");
  const errorCode = String(
    parsed?.error?.details?.find?.((detail: any) => typeof detail?.errorCode === "string")?.errorCode
      ?? "",
  );
  const invalidToken = response.status === 404
    || errorStatus === "NOT_FOUND"
    || errorCode === "UNREGISTERED"
    || errorStatus === "UNREGISTERED";
  const ok = response.ok;
  return {
    ok,
    status: response.status,
    invalidToken,
    detail: ok
      ? ""
      : `${response.status} ${parsed?.error?.message ?? raw.slice(0, 200)}`.trim().slice(0, 200),
  };
}

/** Half-hides a token for the settings list. */
export function maskNativeToken(token: string): string {
  if (token.length <= 10) return "…";
  return `${token.slice(0, 4)}…${token.slice(-4)}`;
}

export interface SendNativePushDeps {
  config?: NativePushConfig;
  listDevices?: (userId: number) => Promise<Array<NativePushTarget & { id: number }>>;
  apnsTransport?: ApnsTransport;
  fetchImpl?: typeof fetch;
  markSuccess?: (userId: number, id: number) => Promise<void>;
  markFailure?: (userId: number, id: number) => Promise<void>;
  removeDevice?: (token: string) => Promise<boolean>;
  now?: number;
}

/**
 * Sends one event to every phone this user registered.
 *
 * A device whose platform has no credentials configured is skipped, not
 * failed — the server may have APNs configured and FCM not. One device's
 * failure never stops the others, and this function never throws: a push
 * that fails does not undo the message.
 */
export async function sendNativePushToUser(
  userId: number,
  event: PushEvent,
  deps: SendNativePushDeps = {},
): Promise<DeliveryCounts> {
  const counts: DeliveryCounts = { sent: 0, failed: 0, removed: 0, skipped: 0 };
  const config = deps.config ?? nativePushConfig();
  if (!config.apns && !config.fcm) return counts;
  const listDevices = deps.listDevices ?? db.listNativePushDevices;
  const markSuccess = deps.markSuccess ?? db.markNativePushSuccess;
  const markFailure = deps.markFailure ?? db.markNativePushFailure;
  const removeDevice = deps.removeDevice ?? db.deleteNativePushDeviceByToken;
  const transport = deps.apnsTransport
    ?? (defaultApnsTransport ??= createHttp2ApnsTransport());
  const fetchImpl: typeof fetch = deps.fetchImpl ?? ((input, init) => fetch(input, init));

  let devices: Array<NativePushTarget & { id: number }>;
  try {
    devices = await listDevices(userId) as Array<NativePushTarget & { id: number }>;
  } catch (error) {
    console.warn("[NativePush] Could not list the registered devices:", (error as Error).message);
    return counts;
  }

  for (const device of devices) {
    try {
      let result: { ok: boolean; invalidToken: boolean; detail: string };
      if (device.platform === "ios") {
        if (!config.apns) {
          counts.skipped += 1;
          continue;
        }
        result = await sendApnsNotification({
          config: config.apns,
          device,
          event,
          transport,
          now: deps.now,
        });
      } else if (device.platform === "android") {
        if (!config.fcm) {
          counts.skipped += 1;
          continue;
        }
        result = await sendFcmNotification({
          config: config.fcm,
          device,
          event,
          fetchImpl,
          now: deps.now,
        });
      } else {
        counts.skipped += 1;
        continue;
      }

      if (result.ok) {
        counts.sent += 1;
        if (device.id) await markSuccess(userId, device.id).catch(() => undefined);
      } else if (result.invalidToken) {
        counts.removed += 1;
        await removeDevice(device.token).catch(() => undefined);
      } else {
        counts.failed += 1;
        if (device.id) await markFailure(userId, device.id).catch(() => undefined);
      }
    } catch (error) {
      counts.failed += 1;
      if (device.id) await markFailure(userId, device.id).catch(() => undefined);
      // The token is not printed: it is a credential for that device.
      console.warn("[NativePush] Could not send to a device:", (error as Error).message);
    }
  }
  return counts;
}

let defaultApnsTransport: ApnsTransport | null = null;
