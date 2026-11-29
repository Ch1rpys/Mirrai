import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TrpcContext } from "./_core/context";

/**
 * The QQ credentials route (C9.1).
 *
 * The settings form always sends the environment it shows, and the
 * adapter's merge treats a missing field as "keep the stored value". The
 * route used to map everything that was not "sandbox" to `undefined`, so
 * after saving the sandbox environment the user could never switch back
 * to production: the request looked fine, the form kept saying
 * "production", and the stored value stayed "sandbox".
 *
 * These cases go through the real router and the real adapter over an
 * in-memory channel_state row, so the field mapping, the merge and the
 * validation are all exercised together.
 */
interface Row {
  id: number;
  userId: number;
  channel: string;
  credentialsEnc?: string | null;
  status?: string;
  lastError?: string | null;
}

const rows = new Map<string, Row>();
let nextId = 1;

vi.mock("./db", () => ({
  getChannelState: async (userId: number, channel: string) =>
    rows.get(`${userId}:${channel}`) ?? null,
  upsertChannelState: async (
    userId: number,
    channel: string,
    data: Record<string, unknown>,
  ) => {
    const key = `${userId}:${channel}`;
    const current = rows.get(key) ?? { id: nextId++, userId, channel };
    rows.set(key, { ...current, ...data });
    return current.id;
  },
}));

import { appRouter } from "./routers";
import { readQQCredentials } from "./channels/qq";

function ctxFor(userId = 1): TrpcContext {
  return {
    user: {
      id: userId,
      name: "阿树",
      timezone: "Asia/Shanghai",
      locale: "zh",
      tokenVersion: 0,
    },
    locale: "zh",
    req: { headers: {}, socket: { remoteAddress: "127.0.0.1" } } as TrpcContext["req"],
    res: { cookie: () => {}, clearCookie: () => {} } as unknown as TrpcContext["res"],
  } as unknown as TrpcContext;
}

/** Read the stored credentials without falling back to the process env. */
const NO_ENV = {} as Parameters<typeof readQQCredentials>[1];

beforeEach(() => {
  rows.clear();
  nextId = 1;
});

describe("the QQ credentials route keeps the environment the user chose", () => {
  it("switches from sandbox back to production", async () => {
    const api = appRouter.createCaller(ctxFor());
    await api.channel.setBotCredentials({
      channel: "qq",
      credentials: { appId: "102000000", appSecret: "s3cret", environment: "sandbox" },
    });
    expect((await readQQCredentials(1, NO_ENV))?.environment).toBe("sandbox");

    // The form sends the environment it shows; it used to be dropped here.
    await api.channel.setBotCredentials({
      channel: "qq",
      credentials: { environment: "production" },
    });

    const stored = await readQQCredentials(1, NO_ENV);
    expect(stored?.environment).toBe("production");
    // The partial update still keeps the fields it was not given.
    expect(stored?.appId).toBe("102000000");
    expect(stored?.appSecret).toBe("s3cret");
  });

  it("leaves the stored environment alone when the field is not sent", async () => {
    const api = appRouter.createCaller(ctxFor());
    await api.channel.setBotCredentials({
      channel: "qq",
      credentials: { appId: "102000000", appSecret: "s3cret", environment: "sandbox" },
    });

    await api.channel.setBotCredentials({
      channel: "qq",
      credentials: { appSecret: "rotated" },
    });

    const stored = await readQQCredentials(1, NO_ENV);
    expect(stored?.environment).toBe("sandbox");
    expect(stored?.appSecret).toBe("rotated");
  });
});
