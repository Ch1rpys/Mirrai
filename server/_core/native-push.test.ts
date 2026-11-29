import { generateKeyPairSync, verify, type KeyObject } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  APNS_HOSTS,
  APNS_TOKEN_TTL_MS,
  FCM_TOKEN_URL,
  apnsAuthorization,
  buildApnsJwt,
  buildApnsPayload,
  buildFcmJwt,
  buildFcmMessage,
  clearApnsTokenCache,
  clearFcmTokenCache,
  createHttp2ApnsTransport,
  fetchFcmAccessToken,
  maskNativeToken,
  nativeNotificationText,
  nativePushConfig,
  nativePushStatus,
  sendApnsNotification,
  sendFcmNotification,
  sendNativePushToUser,
  type ApnsConfig,
  type ApnsTransport,
  type FcmConfig,
  type NativePushTarget,
} from "./native-push";
import type { PushEvent } from "./push-payload";

/**
 * The native phone push (C8.8).
 *
 * Apple's APNs and Google's FCM are fake services here: the transport and
 * `fetch` are injected. The tests check the protocol-shaped parts — the
 * JWT headers/claims/signatures, the APNs request path and headers, the
 * FCM message body, the privacy default (no name, no text), the token
 * cleanup on a dead token — and the delivery loop over several devices.
 */

const EVENT: PushEvent = {
  kind: "reply",
  personaId: 7,
  personaName: "小满",
  text: "今天路过那家店，想起你说过的话。".repeat(5),
};

const TOKEN = "a".repeat(64);

function target(overrides: Partial<NativePushTarget> = {}): NativePushTarget & { id: number } {
  return {
    id: 11,
    token: TOKEN,
    platform: "ios",
    locale: "zh",
    showPreview: false,
    ...overrides,
  } as NativePushTarget & { id: number };
}

function ecKeys() {
  const { privateKey, publicKey } = generateKeyPairSync("ec", {
    namedCurve: "prime256v1",
  });
  return {
    privateKeyPem: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
    publicKey,
  };
}

function rsaKeys() {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
  });
  return {
    privateKeyPem: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
    publicKey,
  };
}

function decodeSegment(segment: string): any {
  return JSON.parse(Buffer.from(segment, "base64url").toString("utf8"));
}

function apnsConfig(privateKey: string): ApnsConfig {
  return {
    keyId: "KEYID12345",
    teamId: "TEAMID12345",
    topic: "com.example.mirraishell",
    privateKey,
    environment: "production",
  };
}

function fcmConfig(privateKey: string): FcmConfig {
  return {
    projectId: "mirrai-test",
    clientEmail: "mirrai@mirrai-test.iam.gserviceaccount.com",
    privateKey,
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

beforeEach(() => {
  clearApnsTokenCache();
  clearFcmTokenCache();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("the configured credentials", () => {
  it("are off when nothing is set", () => {
    const config = nativePushConfig({});
    expect(config).toEqual({ apns: null, fcm: null });
    expect(nativePushStatus({})).toEqual({
      apnsConfigured: false,
      fcmConfigured: false,
      apnsEnvironment: "production",
    });
  });

  it("read the APNs key and the FCM service account", () => {
    const config = nativePushConfig({
      apnsKeyId: "KEY",
      apnsTeamId: "TEAM",
      apnsTopic: "com.example.app",
      apnsPrivateKey: "-----BEGIN PRIVATE KEY-----\\nline\\n-----END PRIVATE KEY-----",
      apnsEnvironment: "sandbox",
      fcmProjectId: "proj",
      fcmClientEmail: "svc@proj.iam.gserviceaccount.com",
      fcmPrivateKey: "-----BEGIN PRIVATE KEY-----\\nline\\n-----END PRIVATE KEY-----",
    });
    expect(config.apns).toMatchObject({
      keyId: "KEY",
      teamId: "TEAM",
      topic: "com.example.app",
      environment: "sandbox",
    });
    // The literal \n in an env value becomes a real PEM newline.
    expect(config.apns?.privateKey).toContain("\nline\n");
    expect(config.fcm).toMatchObject({ projectId: "proj" });
    expect(config.fcm?.privateKey).toContain("\nline\n");
    expect(nativePushStatus({ apnsKeyId: "K", apnsTeamId: "T", apnsTopic: "c", apnsPrivateKey: "p" }))
      .toEqual({ apnsConfigured: true, fcmConfigured: false, apnsEnvironment: "production" });
  });

  it("read the APNs key from a file when given a path", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "mirrai-apns-"));
    try {
      const file = path.join(dir, "key.p8");
      writeFileSync(file, "-----BEGIN PRIVATE KEY-----\nfile-key\n-----END PRIVATE KEY-----\n");
      const config = nativePushConfig({
        apnsKeyId: "K",
        apnsTeamId: "T",
        apnsTopic: "com.example.app",
        apnsKeyPath: file,
      });
      expect(config.apns?.privateKey).toContain("file-key");
      expect(nativePushConfig({
        apnsKeyId: "K",
        apnsTeamId: "T",
        apnsTopic: "com.example.app",
        apnsKeyPath: path.join(dir, "missing.p8"),
      }).apns).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("the APNs provider token", () => {
  it("is an ES256 JWT with the documented header and claims", () => {
    const keys = ecKeys();
    const config = apnsConfig(keys.privateKeyPem);
    const jwt = buildApnsJwt(config, 1_700_000_000_000);
    const [header, claims, signature] = jwt.split(".");
    expect(decodeSegment(header)).toEqual({ alg: "ES256", kid: "KEYID12345" });
    expect(decodeSegment(claims)).toEqual({ iss: "TEAMID12345", iat: 1_700_000_000 });
    expect(signature.length).toBeGreaterThan(60);
    // The signature is raw r||s, verifiable with the same public key.
    const valid = verify(
      "sha256",
      Buffer.from(`${header}.${claims}`),
      { key: keys.publicKey, dsaEncoding: "ieee-p1363" },
      Buffer.from(signature, "base64url"),
    );
    expect(valid).toBe(true);
  });

  it("is cached for 45 minutes, and invalidated on demand", () => {
    const keys = ecKeys();
    const config = apnsConfig(keys.privateKeyPem);
    const first = apnsAuthorization(config, 1_000);
    const second = apnsAuthorization(config, 1_000 + APNS_TOKEN_TTL_MS - 1);
    expect(first.cached).toBe(false);
    expect(second.cached).toBe(true);
    expect(second.token).toBe(first.token);
    const third = apnsAuthorization(config, 1_000 + APNS_TOKEN_TTL_MS);
    expect(third.cached).toBe(false);
    clearApnsTokenCache();
    expect(apnsAuthorization(config, 1_000).cached).toBe(false);
  });
});

describe("the APNs payload", () => {
  it("carries no name and no text by default", () => {
    const payload = JSON.parse(buildApnsPayload(target(), EVENT));
    expect(payload.aps.alert.title).toBe("Mirrai");
    expect(payload.aps.alert.body).toBe("有一条新消息");
    expect(JSON.stringify(payload)).not.toContain("小满");
    expect(JSON.stringify(payload)).not.toContain("今天路过");
    expect(payload).toMatchObject({ kind: "reply", personaId: 7, url: "/chat/7" });
  });

  it("carries the name and the first 40 characters when the device asks", () => {
    const payload = JSON.parse(buildApnsPayload(target({ showPreview: true }), EVENT));
    expect(payload.aps.alert.title).toBe("小满");
    const expected = Array.from(EVENT.text as string).slice(0, 40).join("");
    expect(payload.aps.alert.body).toBe(expected);
    expect(Array.from(payload.aps.alert.body as string)).toHaveLength(40);
  });

  it("writes the generic body in the device's language", () => {
    expect(nativeNotificationText(target({ locale: "en" }), EVENT).body)
      .toBe("There is a new message");
    // Without the runtime OpenCC converter registered (the server registers
    // it at boot), zh-Hant falls back to the simplified sentence.
    expect(nativeNotificationText(target({ locale: "zh-Hant" }), EVENT).body)
      .toBe("有一条新消息");
    expect(nativeNotificationText(target({ locale: "xx" }), EVENT).body).toBe("有一条新消息");
  });
});

describe("one APNs send", () => {
  it("posts to the device path with the documented headers", async () => {
    const keys = ecKeys();
    const config = apnsConfig(keys.privateKeyPem);
    const requests: Array<{ host: string; request: any }> = [];
    const transport: ApnsTransport = {
      async send(host, request) {
        requests.push({ host, request });
        return { status: 200, reason: "" };
      },
    };
    const result = await sendApnsNotification({
      config,
      device: target(),
      event: EVENT,
      transport,
      now: 5_000,
    });
    expect(result).toMatchObject({ ok: true, status: 200, invalidToken: false });
    expect(requests).toHaveLength(1);
    expect(requests[0]!.host).toBe(APNS_HOSTS.production);
    expect(requests[0]!.request.path).toBe(`/3/device/${TOKEN}`);
    expect(requests[0]!.request.headers).toMatchObject({
      "apns-topic": "com.example.mirraishell",
      "apns-push-type": "alert",
      "apns-priority": "10",
      "content-type": "application/json",
    });
    expect(requests[0]!.request.headers.authorization).toMatch(/^bearer [\w-]+\.[\w-]+\.[\w-]+$/);
    expect(JSON.parse(requests[0]!.request.payload).kind).toBe("reply");

    const sandbox = { ...config, environment: "sandbox" as const };
    await sendApnsNotification({ config: sandbox, device: target(), event: EVENT, transport });
    expect(requests[1]!.host).toBe(APNS_HOSTS.sandbox);
  });

  it("recognises a dead token and an expired provider token", async () => {
    const keys = ecKeys();
    const config = apnsConfig(keys.privateKeyPem);
    const transport = (status: number, reason: string): ApnsTransport => ({
      async send() {
        return { status, reason };
      },
    });
    await expect(sendApnsNotification({
      config, device: target(), event: EVENT, transport: transport(410, "Unregistered"),
    })).resolves.toMatchObject({ invalidToken: true, ok: false });
    await expect(sendApnsNotification({
      config, device: target(), event: EVENT, transport: transport(400, "BadDeviceToken"),
    })).resolves.toMatchObject({ invalidToken: true });
    await expect(sendApnsNotification({
      config, device: target(), event: EVENT, transport: transport(400, "BadTopic"),
    })).resolves.toMatchObject({ invalidToken: false });

    // A 403 ExpiredProviderToken drops the cached token so the next send
    // mints a new one.
    apnsAuthorization(config, 1_000);
    expect(apnsAuthorization(config, 1_001).cached).toBe(true);
    await sendApnsNotification({
      config, device: target(), event: EVENT, transport: transport(403, "ExpiredProviderToken"),
    });
    expect(apnsAuthorization(config, 1_002).cached).toBe(false);
  });

});

describe("the FCM service-account token", () => {
  it("is an RS256 JWT with the documented claims", () => {
    const keys = rsaKeys();
    const config = fcmConfig(keys.privateKeyPem);
    const jwt = buildFcmJwt(config, 1_700_000_000_000);
    const [header, claims, signature] = jwt.split(".");
    expect(decodeSegment(header)).toEqual({ alg: "RS256", typ: "JWT" });
    expect(decodeSegment(claims)).toEqual({
      iss: "mirrai@mirrai-test.iam.gserviceaccount.com",
      scope: "https://www.googleapis.com/auth/firebase.messaging",
      aud: FCM_TOKEN_URL,
      iat: 1_700_000_000,
      exp: 1_700_003_600,
    });
    expect(verify(
      "RSA-SHA256",
      Buffer.from(`${header}.${claims}`),
      keys.publicKey as KeyObject,
      Buffer.from(signature, "base64url"),
    )).toBe(true);
  });

  it("exchanges the assertion once and caches the access token", async () => {
    const keys = rsaKeys();
    const config = fcmConfig(keys.privateKeyPem);
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const fetchImpl = (async (input: any, init?: any) => {
      calls.push({ url: String(input), init });
      return jsonResponse({ access_token: "fcm-access", expires_in: 3600 });
    }) as unknown as typeof fetch;

    expect(await fetchFcmAccessToken(fetchImpl, config, 10_000)).toBe("fcm-access");
    expect(await fetchFcmAccessToken(fetchImpl, config, 20_000)).toBe("fcm-access");
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe(FCM_TOKEN_URL);
    expect(calls[0]!.init?.method).toBe("POST");
    const body = new URLSearchParams(String(calls[0]!.init?.body));
    expect(body.get("grant_type")).toBe("urn:ietf:params:oauth:grant-type:jwt-bearer");
    expect(body.get("assertion")?.split(".")).toHaveLength(3);

    clearFcmTokenCache();
    const refused = (async () => jsonResponse({ error: "invalid_grant" }, 400)) as unknown as typeof fetch;
    await expect(fetchFcmAccessToken(refused, config, 30_000)).rejects.toThrow(/400/);
  });
});

describe("the FCM message", () => {
  it("is the v1 message shape with the generic text by default", () => {
    const message = buildFcmMessage(target({ platform: "android" }), EVENT);
    expect(message.message).toMatchObject({
      token: TOKEN,
      notification: { title: "Mirrai", body: "有一条新消息" },
      data: { kind: "reply", personaId: "7", url: "/chat/7" },
      android: { priority: "high", notification: { channel_id: "mirrai_messages" } },
    });
    expect(JSON.stringify(message)).not.toContain("小满");
    expect(JSON.stringify(message)).not.toContain("今天路过");
  });

  it("carries the preview when the device asks", () => {
    const message = buildFcmMessage(target({ showPreview: true }), EVENT);
    expect((message.message as any).notification.title).toBe("小满");
  });

  it("posts to the project's send endpoint with the bearer token", async () => {
    const keys = rsaKeys();
    const config = fcmConfig(keys.privateKeyPem);
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const fetchImpl = (async (input: any, init?: any) => {
      calls.push({ url: String(input), init });
      if (String(input) === FCM_TOKEN_URL) {
        return jsonResponse({ access_token: "fcm-access", expires_in: 3600 });
      }
      return jsonResponse({ name: "projects/mirrai-test/messages/1" });
    }) as unknown as typeof fetch;

    const result = await sendFcmNotification({
      config,
      device: target({ platform: "android" }),
      event: EVENT,
      fetchImpl,
      now: 1_000,
    });
    expect(result).toMatchObject({ ok: true, status: 200, invalidToken: false });
    const send = calls.find((call) => call.url.includes("messages:send"))!;
    expect(send.url).toBe("https://fcm.googleapis.com/v1/projects/mirrai-test/messages:send");
    expect((send.init?.headers as Record<string, string>).Authorization).toBe("Bearer fcm-access");
    expect(JSON.parse(String(send.init?.body)).message.token).toBe(TOKEN);

    const invalid = (async (input: any) => {
      if (String(input) === FCM_TOKEN_URL) return jsonResponse({ access_token: "t", expires_in: 3600 });
      return jsonResponse({ error: { status: "NOT_FOUND", message: "Requested entity was not found." } }, 404);
    }) as unknown as typeof fetch;
    await expect(sendFcmNotification({
      config, device: target({ platform: "android" }), event: EVENT, fetchImpl: invalid, now: 1_000,
    })).resolves.toMatchObject({ ok: false, invalidToken: true });
  });
});

describe("the delivery loop", () => {
  it("does nothing when neither service is configured", async () => {
    const listDevices = vi.fn();
    const counts = await sendNativePushToUser(4, EVENT, {
      config: { apns: null, fcm: null },
      listDevices,
    });
    expect(counts).toEqual({ sent: 0, failed: 0, removed: 0, skipped: 0 });
    expect(listDevices).not.toHaveBeenCalled();
  });

  it("sends to each registered phone, removes a dead token and survives one failure", async () => {
    const keys = ecKeys();
    const rsa = rsaKeys();
    const config = { apns: apnsConfig(keys.privateKeyPem), fcm: fcmConfig(rsa.privateKeyPem) };
    const markSuccess = vi.fn(async () => undefined);
    const markFailure = vi.fn(async () => undefined);
    const removeDevice = vi.fn(async () => true);
    const fetchImpl = (async (input: any) => {
      if (String(input) === FCM_TOKEN_URL) return jsonResponse({ access_token: "t", expires_in: 3600 });
      return jsonResponse({ error: { status: "UNREGISTERED" } }, 404);
    }) as unknown as typeof fetch;
    const transport: ApnsTransport = {
      async send(_host, request) {
        if (request.path.includes("dead")) return { status: 410, reason: "Unregistered" };
        if (request.path.includes("boom")) throw new Error("network down");
        return { status: 200, reason: "" };
      },
    };
    const devices: Array<NativePushTarget & { id: number }> = [
      target({ id: 1 }),
      target({ id: 2, token: "dead".padEnd(64, "b") }),
      target({ id: 3, token: "boom".padEnd(64, "c") }),
      target({ id: 4, platform: "android", token: "d".repeat(120) }),
      target({ id: 5, platform: "symbian", token: "e".repeat(64) }),
    ];
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);

    const counts = await sendNativePushToUser(4, EVENT, {
      config,
      listDevices: async () => devices,
      apnsTransport: transport,
      fetchImpl,
      markSuccess,
      markFailure,
      removeDevice,
    });
    expect(counts).toEqual({ sent: 1, failed: 1, removed: 2, skipped: 1 });
    expect(markSuccess).toHaveBeenCalledWith(4, 1);
    expect(removeDevice).toHaveBeenCalledWith("dead".padEnd(64, "b"));
    expect(removeDevice).toHaveBeenCalledWith("d".repeat(120));
    expect(markFailure).toHaveBeenCalledWith(4, 3);
    // No warning may carry a full device token.
    for (const call of warn.mock.calls) {
      expect(String(call.join(" "))).not.toContain("dead".padEnd(64, "b"));
    }
  });

  it("skips a platform whose credentials are missing", async () => {
    const keys = ecKeys();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const counts = await sendNativePushToUser(4, EVENT, {
      config: { apns: apnsConfig(keys.privateKeyPem), fcm: null },
      listDevices: async () => [
        target({ id: 1, platform: "android", token: "d".repeat(120) }),
        target({ id: 2 }),
      ],
      apnsTransport: { async send() { return { status: 200, reason: "" }; } },
      markSuccess: async () => undefined,
    });
    expect(counts).toEqual({ sent: 1, failed: 0, removed: 0, skipped: 1 });
    expect(warn).not.toHaveBeenCalled();
  });
});

describe("the small helpers", () => {
  it("masks a token for the settings list", () => {
    expect(maskNativeToken("a".repeat(64))).toBe("aaaa…aaaa");
    expect(maskNativeToken("short")).toBe("…");
  });

  it("sends over the HTTP/2 stream the APNs transport builds", async () => {
    // The transport is the only part of the native push that talks to
    // Apple; a construction smoke test said nothing about the request.
    // The connection factory is injectable so the stream can be driven
    // here without a network.
    const handlers: Record<string, Array<(arg?: any) => void>> = {};
    const requested: any[] = [];
    const ended: unknown[] = [];
    const stream: any = {
      setEncoding: () => stream,
      on(event: string, handler: (arg?: any) => void) {
        (handlers[event] ??= []).push(handler);
        return stream;
      },
      setTimeout: (_ms: number, handler: () => void) => {
        (handlers.timeout ??= []).push(handler);
        return stream;
      },
      end: (payload?: unknown) => {
        ended.push(payload);
        handlers.response?.[0]?.({ ":status": 410 });
        handlers.data?.[0]?.("Unregistered");
        handlers.end?.[0]?.();
      },
    };
    const client: any = {
      on: () => client,
      request: (headers: unknown) => {
        requested.push(headers);
        return stream;
      },
      close: () => undefined,
    };
    const connect = vi.fn(() => client) as any;
    const transport = createHttp2ApnsTransport(50, connect);
    const response = await transport.send("api.push.apple.com", {
      path: "/3/device/abc",
      headers: { authorization: "bearer x" },
      payload: "{}",
    } as any);
    expect(connect).toHaveBeenCalledWith("https://api.push.apple.com");
    // The request the stream is built from is part of the transport, not
    // an implementation detail: the path carries the device token and the
    // headers carry the provider JWT.
    expect(requested[0]).toMatchObject({
      ":method": "POST",
      ":path": "/3/device/abc",
      authorization: "bearer x",
    });
    expect(ended).toEqual(["{}"]);
    expect(response).toEqual({ status: 410, reason: "Unregistered" });
  });
});
