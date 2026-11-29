import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The first-run probe (C8.3).
 *
 * `getSetupStatus` decides three things the wizard depends on: whether
 * this is an empty instance, whether a provider is configured, and how
 * "new" behaves (`create` asks the app to make the local administrator,
 * `register` sends the operator to the sign-up form when
 * `MIRRAI_BOOTSTRAP_ADMIN=manual`). The `firstRunAccount` mapping had no
 * test, so a change to it would only show up in the interface.
 */
const state = vi.hoisted(() => ({
  bootstrapAdmin: "ask" as "ask" | "auto" | "manual",
  userIds: [] as number[],
  userConfigs: [] as Array<{ apiKey?: string | null }>,
  providers: [] as Array<{ configured: boolean }>,
  dbFails: false,
}));

const getAllUserIds = vi.fn(async () => {
  if (state.dbFails) throw new Error("database is down");
  return state.userIds;
});
const getLlmConfigsByUserId = vi.fn(async (_userId?: number) => state.userConfigs);

vi.mock("../db", () => ({
  getAllUserIds: () => getAllUserIds(),
  getLlmConfigsByUserId: (userId?: number) => getLlmConfigsByUserId(userId),
}));

vi.mock("../llm", () => ({
  registry: { list: () => state.providers },
}));

vi.mock("../_core/env", () => ({ ENV: state }));

import { getSetupStatus } from "./setup-status";

beforeEach(() => {
  vi.clearAllMocks();
  state.bootstrapAdmin = "ask";
  state.userIds = [];
  state.userConfigs = [];
  state.providers = [];
  state.dbFails = false;
});

describe("the first-run status", () => {
  it("says how a new account is made, per bootstrap mode", async () => {
    state.bootstrapAdmin = "ask";
    await expect(getSetupStatus()).resolves.toMatchObject({ firstRunAccount: "create" });
    state.bootstrapAdmin = "auto";
    await expect(getSetupStatus()).resolves.toMatchObject({ firstRunAccount: "create" });
    state.bootstrapAdmin = "manual";
    await expect(getSetupStatus()).resolves.toMatchObject({ firstRunAccount: "register" });
  });

  it("asks for setup only while the instance has no users", async () => {
    await expect(getSetupStatus()).resolves.toMatchObject({
      needsBootstrap: true,
      databaseUnavailable: false,
    });
    state.userIds = [1];
    await expect(getSetupStatus()).resolves.toMatchObject({ needsBootstrap: false });
  });

  it("does not claim the database is empty when it cannot be read", async () => {
    // "Unknown" must not send the operator into the creation flow: the
    // route would fail on the same database anyway.
    state.dbFails = true;
    await expect(getSetupStatus()).resolves.toMatchObject({
      needsBootstrap: false,
      databaseUnavailable: true,
    });
  });

  it("reports the instance provider and the user's own provider separately", async () => {
    state.providers = [{ configured: true }];
    state.userConfigs = [{ apiKey: "sk-user" }];
    await expect(getSetupStatus(1)).resolves.toMatchObject({
      hasLlmProvider: true,
      hasUserProvider: true,
    });
    // A signed-out probe cannot know about a user's key.
    await expect(getSetupStatus(null)).resolves.toMatchObject({ hasUserProvider: false });
    expect(getLlmConfigsByUserId).toHaveBeenCalledWith(1);
  });
});
