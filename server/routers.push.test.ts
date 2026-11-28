import { readFileSync } from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TrpcContext } from "./_core/context";

const listPushSubscriptions = vi.fn();
const upsertPushSubscription = vi.fn();
const deletePushSubscription = vi.fn();
const setPushSubscriptionPreview = vi.fn();
const getPersonasByUserId = vi.fn();
const pushToUser = vi.fn();
const listNativePushDevices = vi.fn();
const upsertNativePushDevice = vi.fn();
const deleteNativePushDevice = vi.fn();
const setNativePushDevicePreview = vi.fn();

vi.mock("./db", () => ({
  listPushSubscriptions: (...args: unknown[]) => listPushSubscriptions(...args),
  upsertPushSubscription: (...args: unknown[]) => upsertPushSubscription(...args),
  deletePushSubscription: (...args: unknown[]) => deletePushSubscription(...args),
  setPushSubscriptionPreview: (...args: unknown[]) => setPushSubscriptionPreview(...args),
  getPersonasByUserId: (...args: unknown[]) => getPersonasByUserId(...args),
  listNativePushDevices: (...args: unknown[]) => listNativePushDevices(...args),
  upsertNativePushDevice: (...args: unknown[]) => upsertNativePushDevice(...args),
  deleteNativePushDevice: (...args: unknown[]) => deleteNativePushDevice(...args),
  setNativePushDevicePreview: (...args: unknown[]) => setNativePushDevicePreview(...args),
}));

vi.mock("./_core/push", () => ({
  getVapidKeys: () => ({
    publicKey: "test-public",
    privateKey: "test-private",
    subject: "mailto:test@localhost",
  }),
  pushToUser: (...args: unknown[]) => pushToUser(...args),
}));

import { appRouter } from "./routers";

function ctxFor(userId: number): TrpcContext {
  return {
    user: {
      id: userId,
      username: `user-${userId}`,
      passwordHash: null,
      openId: null,
      email: null,
      loginMethod: "local",
      role: "user",
      tokenVersion: 0,
      createdAt: new Date(),
      updatedAt: new Date(),
      lastSignedIn: new Date(),
      name: `User ${userId}`,
      timezone: null,
      locale: "zh",
    },
    req: { ip: "127.0.0.1", socket: { remoteAddress: "127.0.0.1" }, headers: { "user-agent": "TestBrowser" } } as any,
    res: {} as any,
    locale: "zh",
  } as unknown as TrpcContext;
}

const ENDPOINT = "https://push.example/one";

describe("push subscriptions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    listPushSubscriptions.mockImplementation(async (userId: number) =>
      userId === 1
        ? [{ endpoint: ENDPOINT, showPreview: false, createdAt: new Date("2026-11-19T00:00:00.000Z") }]
        : [],
    );
    upsertPushSubscription.mockImplementation(async (userId: number, input: { endpoint: string }) => ({
      id: 3,
      userId,
      endpoint: input.endpoint,
    }));
    deletePushSubscription.mockResolvedValue(true);
    getPersonasByUserId.mockResolvedValue([{ id: 9, name: "小满" }]);
    pushToUser.mockResolvedValue(1);
    listNativePushDevices.mockResolvedValue([]);
    upsertNativePushDevice.mockResolvedValue({ id: 4 });
    deleteNativePushDevice.mockResolvedValue(true);
    setNativePushDevicePreview.mockResolvedValue(true);
  });

  it("lists and deletes only the caller's own subscriptions", async () => {
    const mine = await appRouter.createCaller(ctxFor(1)).push.list();
    const theirs = await appRouter.createCaller(ctxFor(2)).push.list();
    expect(listPushSubscriptions).toHaveBeenNthCalledWith(1, 1);
    expect(listPushSubscriptions).toHaveBeenNthCalledWith(2, 2);
    expect(mine).toHaveLength(1);
    expect(theirs).toHaveLength(0);
    expect(JSON.stringify(mine)).not.toContain("p256dh");

    await appRouter.createCaller(ctxFor(2)).push.unsubscribe({ endpoint: ENDPOINT });
    expect(deletePushSubscription).toHaveBeenCalledWith(2, ENDPOINT);
    expect(deletePushSubscription).not.toHaveBeenCalledWith(1, ENDPOINT);
  });

  it("treats a repeated endpoint as an update, not a second insert", async () => {
    const source = readFileSync(path.join(__dirname, "db.ts"), "utf8");
    const start = source.indexOf("export async function upsertPushSubscription");
    const end = source.indexOf("export async function deletePushSubscription");
    const body = source.slice(start, end);
    expect(body).toContain(".insert(pushSubscriptions)");
    expect(body).toContain("onConflictDoUpdate");
    expect(body).toContain("pushSubscriptions.endpoint");

    const caller = appRouter.createCaller(ctxFor(1));
    const input = {
      endpoint: ENDPOINT,
      keys: { p256dh: "first-key", auth: "first-auth" },
    };
    await caller.push.subscribe(input);
    await caller.push.subscribe({
      endpoint: ENDPOINT,
      keys: { p256dh: "second-key", auth: "second-auth" },
    });
    expect(upsertPushSubscription).toHaveBeenCalledTimes(2);
    expect(upsertPushSubscription.mock.calls[0][0]).toBe(1);
    expect(upsertPushSubscription.mock.calls[1][0]).toBe(1);
    expect(upsertPushSubscription.mock.calls[1][1]).toEqual(
      expect.objectContaining({ endpoint: ENDPOINT, p256dh: "second-key", auth: "second-auth" }),
    );
  });
});

describe("native phone registration (C8.8)", () => {
  const APNS = "a".repeat(64);

  it("reports whether APNs and FCM are configured, without any secret", async () => {
    const status = await appRouter.createCaller(ctxFor(1)).push.nativeStatus();
    expect(status).toEqual({
      apnsConfigured: false,
      fcmConfigured: false,
      apnsEnvironment: "production",
    });
    expect(JSON.stringify(status)).not.toMatch(/private|key|token/i);
  });

  it("lists the caller's phones with a masked token only", async () => {
    listNativePushDevices.mockImplementation(async (userId: number) => userId === 1
      ? [{
          id: 5,
          userId: 1,
          platform: "ios",
          token: APNS,
          locale: "zh",
          showPreview: false,
          userAgent: null,
          failCount: 0,
          lastSuccessAt: null,
          createdAt: new Date("2026-11-28T00:00:00Z"),
        }]
      : []);
    const mine = await appRouter.createCaller(ctxFor(1)).push.listNativeDevices();
    const theirs = await appRouter.createCaller(ctxFor(2)).push.listNativeDevices();
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ id: 5, platform: "ios", tokenHint: "aaaa…aaaa" });
    expect(JSON.stringify(mine)).not.toContain(APNS);
    expect(theirs).toHaveLength(0);
    expect(listNativePushDevices).toHaveBeenCalledWith(1);
    expect(listNativePushDevices).toHaveBeenCalledWith(2);
  });

  it("registers a token for the caller and passes the locale and user agent", async () => {
    const caller = appRouter.createCaller(ctxFor(7));
    await caller.push.registerNativeDevice({
      platform: "android",
      token: "fcm-token_1234567890",
      locale: "zh-Hant",
      showPreview: true,
    });
    expect(upsertNativePushDevice).toHaveBeenCalledWith(7, {
      token: "fcm-token_1234567890",
      platform: "android",
      locale: "zh-Hant",
      userAgent: "TestBrowser",
      showPreview: true,
    });
  });

  it("refuses a token shape that is not a push token", async () => {
    const caller = appRouter.createCaller(ctxFor(1));
    await expect(caller.push.registerNativeDevice({
      platform: "ios",
      token: "has spaces and is long enough",
    })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(caller.push.registerNativeDevice({
      platform: "windows",
      token: APNS,
    } as any)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(upsertNativePushDevice).not.toHaveBeenCalled();
  });

  it("unregisters and toggles the preview only through the owner's db call", async () => {
    const caller = appRouter.createCaller(ctxFor(3));
    await expect(caller.push.unregisterNativeDevice({ id: 5 })).resolves.toEqual({ deleted: true });
    expect(deleteNativePushDevice).toHaveBeenCalledWith(3, 5);

    await expect(caller.push.setNativeDevicePreview({ id: 5, showPreview: true }))
      .resolves.toEqual({ updated: true });
    expect(setNativePushDevicePreview).toHaveBeenCalledWith(3, 5, true);

    deleteNativePushDevice.mockResolvedValue(false);
    await expect(caller.push.unregisterNativeDevice({ id: 99 })).resolves.toEqual({ deleted: false });
  });
});
