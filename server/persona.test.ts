import { describe, expect, it, vi, beforeEach } from "vitest";
import { appRouter } from "./routers";
import type { TrpcContext } from "./_core/context";

// Mock db helpers
vi.mock("./db", () => ({
  getDb: vi.fn().mockResolvedValue(null),
  upsertUser: vi.fn(),
  getUserByOpenId: vi.fn(),
  getUserById: vi.fn(),
  getUserByUsername: vi.fn(),
  createUser: vi.fn(),
  updateUserLastSignedIn: vi.fn(),
  getPersonasByUserId: vi.fn().mockResolvedValue([]),
  getPersonasWithStats: vi.fn().mockResolvedValue([]),
  getPersonaById: vi.fn().mockResolvedValue(null),
  createPersona: vi.fn().mockResolvedValue({ id: 1, name: "Test", userId: 1 }),
  updatePersona: vi.fn().mockResolvedValue({ id: 1, name: "Updated" }),
  softDeletePersona: vi.fn().mockResolvedValue(true),
  purgePersona: vi.fn().mockResolvedValue(true),
  restorePersona: vi.fn().mockResolvedValue(true),
  listDeletedPersonas: vi.fn().mockResolvedValue([]),
  getPersonaByIdIncludingDeleted: vi.fn().mockResolvedValue(null),
  softDeleteMessage: vi.fn().mockResolvedValue(true),
  restoreMessage: vi.fn().mockResolvedValue(true),
  softDeleteMemory: vi.fn().mockResolvedValue(true),
  restoreMemory: vi.fn().mockResolvedValue(true),
  getMessagesByPersonaId: vi.fn().mockResolvedValue([]),
  createMessage: vi.fn().mockResolvedValue({ id: 1, content: "hi" }),
  createPersonaFile: vi.fn(),
  getFilesByPersonaId: vi.fn().mockResolvedValue([]),
  clearMessagesByPersonaId: vi.fn(),
  createWechatBinding: vi.fn(),
  getWechatBindingsByUserId: vi.fn().mockResolvedValue([]),
  getWechatBindingByContactId: vi.fn(),
  deleteWechatBinding: vi.fn(),
  createSkillJob: vi.fn(),
  getSkillJobById: vi.fn(),
  updateSkillJob: vi.fn(),
  getLlmConfigsByUserId: vi.fn().mockResolvedValue([]),
  upsertLlmConfig: vi.fn(),
  setDefaultLlmConfig: vi.fn(),
  getWechatBotState: vi.fn(),
  upsertWechatBotState: vi.fn(),
  bumpUserTokenVersion: vi.fn(),
}));

function makeCtx(userId = 1): TrpcContext {
  return {
    user: {
      id: userId,
      username: "test-user",
      passwordHash: null,
      openId: "test-open-id",
      email: "test@example.com",
      name: "Test User",
      loginMethod: "local",
      role: "user",
      tokenVersion: 0,
      graduationMode: "suggest",
      timezone: null,
      budget: null,
    backupSettings: null,
    lockPinHash: null,
    lockSettings: null,
    encryption: null,
    features: null,
    voiceConfig: null,
    locale: "zh",
      addressStyle: null,
      boundaries: null,
      trajectoryAssessment: "auto",
      createdAt: new Date(),
      updatedAt: new Date(),
      lastSignedIn: new Date(),
    },
    locale: "zh",
    req: { protocol: "https", headers: {} } as TrpcContext["req"],
    res: { clearCookie: vi.fn() } as unknown as TrpcContext["res"],
  };
}

describe("persona.list", () => {
  it("returns empty array when no personas exist", async () => {
    const ctx = makeCtx();
    const caller = appRouter.createCaller(ctx);
    const result = await caller.persona.list();
    expect(Array.isArray(result)).toBe(true);
  });

  it("carries the last-chat time the /chat/last shortcut sorts by", async () => {
    /**
     * The shortcut reads `lastChatAt` from this response; if the route
     * started projecting a narrower row, the page would silently fall
     * back to `updatedAt` (the last edit) and open the wrong persona.
     */
    const { getPersonasWithStats } = await import("./db");
    vi.mocked(getPersonasWithStats).mockResolvedValueOnce([
      {
        id: 1,
        name: "小满",
        lastChatAt: new Date("2026-11-21T08:00:00.000Z"),
        updatedAt: new Date("2026-11-19T00:00:00.000Z"),
        settings: {},
      },
    ] as never);
    const caller = appRouter.createCaller(makeCtx());
    const rows = (await caller.persona.list()) as Array<{ lastChatAt?: Date | string | null }>;
    expect(rows[0]?.lastChatAt).toEqual(new Date("2026-11-21T08:00:00.000Z"));
  });
});

describe("auth.logout", () => {
  it("clears session cookie and returns success", async () => {
    const ctx = makeCtx();
    const caller = appRouter.createCaller(ctx);
    const result = await caller.auth.logout();
    expect(result).toEqual({ success: true });
  });
});

describe("auth.me", () => {
  it("returns current user when authenticated", async () => {
    const ctx = makeCtx();
    const caller = appRouter.createCaller(ctx);
    const result = await caller.auth.me();
    expect(result?.id).toBe(1);
    expect(result?.name).toBe("Test User");
  });

  it("returns null when not authenticated", async () => {
    const ctx: TrpcContext = {
      user: null,
      locale: "zh",
      req: { protocol: "https", headers: {} } as TrpcContext["req"],
      res: { clearCookie: vi.fn() } as unknown as TrpcContext["res"],
    };
    const caller = appRouter.createCaller(ctx);
    const result = await caller.auth.me();
    expect(result).toBeNull();
  });
});
