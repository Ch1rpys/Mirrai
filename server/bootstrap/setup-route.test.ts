import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import { copy } from "@shared/copy";

const instanceIsEmptyForRoute = vi.fn();
const createFirstAdminAccount = vi.fn();
const rateLimited = vi.fn(() => false);

vi.mock("../backup/service", () => ({
  instanceIsEmptyForRoute: (...a: unknown[]) => instanceIsEmptyForRoute(...a),
}));

vi.mock("./bootstrap", () => ({
  createFirstAdminAccount: (...a: unknown[]) => createFirstAdminAccount(...a),
}));

vi.mock("../_core/rate-limit", () => ({
  RATE_LIMITS: {
    firstRunAdmin: { name: "first-run-admin", limit: 10, windowMs: 900_000, scope: "ip" },
  },
  rateLimiter: {
    check: vi.fn(() => (rateLimited() ? { allowed: false, retryAfterMs: 1000, remaining: 0 } : { allowed: true, retryAfterMs: 0, remaining: 9 })),
  },
  getClientIp: vi.fn(() => "127.0.0.1"),
}));

import { ENV } from "../_core/env";
import { registerSetupRoutes } from "./setup-route";

let server: Server;
let baseUrl: string;

function startApp(): Promise<void> {
  return new Promise((resolve) => {
    const app = express();
    app.use(express.json({ limit: "1mb" }));
    registerSetupRoutes(app);
    server = app.listen(0, "127.0.0.1", () => {
      baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      resolve();
    });
  });
}

async function post(headers: Record<string, string> = {}): Promise<Response> {
  return fetch(`${baseUrl}/api/setup/create-admin`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: "{}",
  });
}

let originalMode: (typeof ENV)["bootstrapAdmin"];

beforeEach(async () => {
  originalMode = ENV.bootstrapAdmin;
  ENV.bootstrapAdmin = "ask";
  instanceIsEmptyForRoute.mockReset();
  createFirstAdminAccount.mockReset();
  rateLimited.mockReturnValue(false);
  instanceIsEmptyForRoute.mockResolvedValue(true);
  createFirstAdminAccount.mockResolvedValue({
    created: true,
    username: "admin",
    password: "correct horse battery",
    credentialsPath: "/data/first-run-credentials.txt",
  });
  await startApp();
});

afterEach(async () => {
  ENV.bootstrapAdmin = originalMode;
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

describe("the first-run create-administrator route", () => {
  it("creates the administrator on an empty instance and hands the password back once", async () => {
    const response = await post();

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(createFirstAdminAccount).toHaveBeenCalledTimes(1);
    const payload = (await response.json()) as Record<string, unknown>;
    expect(payload).toMatchObject({
      ok: true,
      message: copy("zh", "setup.created"),
      username: "admin",
      password: "correct horse battery",
      credentialsPath: "/data/first-run-credentials.txt",
    });
  });

  it("refuses once the instance has an account, before creating anything", async () => {
    instanceIsEmptyForRoute.mockResolvedValue(false);

    const response = await post();

    expect(response.status).toBe(409);
    expect((await response.json()).error).toBe(copy("zh", "setup.errorAlreadySetUp"));
    expect(createFirstAdminAccount).not.toHaveBeenCalled();
  });

  it("refuses in manual-registration mode, before creating anything", async () => {
    ENV.bootstrapAdmin = "manual";

    const response = await post();

    expect(response.status).toBe(403);
    expect((await response.json()).error).toBe(copy("zh", "setup.errorManual"));
    expect(instanceIsEmptyForRoute).not.toHaveBeenCalled();
    expect(createFirstAdminAccount).not.toHaveBeenCalled();
  });

  it("answers in the language the client asked for", async () => {
    ENV.bootstrapAdmin = "manual";

    const response = await post({ "x-mirrai-locale": "en" });

    expect((await response.json()).error).toBe(copy("en", "setup.errorManual"));
  });

  it("refuses when the instance cannot be checked", async () => {
    instanceIsEmptyForRoute.mockRejectedValue(new Error("database down"));

    const response = await post();

    expect(response.status).toBe(503);
    expect((await response.json()).error).toBe(copy("zh", "setup.errorFailed"));
    expect(createFirstAdminAccount).not.toHaveBeenCalled();
  });

  it("says what to do when the account could not be created", async () => {
    createFirstAdminAccount.mockResolvedValue({ created: false, reason: "failed" });

    const response = await post();

    expect(response.status).toBe(500);
    expect((await response.json()).error).toBe(copy("zh", "setup.errorFailed"));
  });

  it("calls a lost race 'already set up' rather than 'broken'", async () => {
    // The other tab created the account between our check and our insert.
    createFirstAdminAccount.mockResolvedValue({ created: false, reason: "exists" });
    instanceIsEmptyForRoute.mockResolvedValueOnce(true).mockResolvedValueOnce(false);

    const response = await post();

    expect(response.status).toBe(409);
    expect((await response.json()).error).toBe(copy("zh", "setup.errorAlreadySetUp"));
  });

  it("is rate limited per address", async () => {
    rateLimited.mockReturnValue(true);

    const response = await post();

    expect(response.status).toBe(429);
    expect(createFirstAdminAccount).not.toHaveBeenCalled();
  });

  it("is wired into the server next to the restore route", () => {
    /**
     * The page cannot offer the choice if the route is never registered —
     * and a route file that compiles but is not mounted fails silently.
     */
    const index = readFileSync(path.join(__dirname, "..", "_core", "index.ts"), "utf-8");
    expect(index).toMatch(/registerSetupRoutes\(app\)/);
    expect(index).toMatch(/from "\.\.\/bootstrap\/setup-route"/);
    // And the boot in "ask" mode must not create the account first.
    const bootstrap = readFileSync(path.join(__dirname, "bootstrap.ts"), "utf-8");
    expect(bootstrap).toMatch(/ENV\.bootstrapAdmin !== "auto"/);
  });
});
