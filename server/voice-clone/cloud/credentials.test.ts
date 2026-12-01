import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The account's cloud voice credential.
 *
 * The key is the user's own and must never leave the process except in
 * the Authorization header the client builds. These tests pin the split:
 * the settings read never decrypts, the call path decrypts, and both
 * degrade to "not configured" instead of throwing when the row is absent
 * or the ciphertext no longer opens.
 */

const getUserVoiceConfig = vi.fn();
const setUserVoiceConfig = vi.fn();
const encryptSecret = vi.fn();
const decryptIfEncrypted = vi.fn();

vi.mock("../../db", () => ({
  getUserVoiceConfig: (...args: unknown[]) => getUserVoiceConfig(...args),
  setUserVoiceConfig: (...args: unknown[]) => setUserVoiceConfig(...args),
}));

vi.mock("../../_core/crypto", () => ({
  encryptSecret: (...args: unknown[]) => encryptSecret(...args),
  decryptIfEncrypted: (...args: unknown[]) => decryptIfEncrypted(...args),
}));

import {
  MAX_VOICE_API_KEY_LENGTH,
  clearVoiceProvider,
  getVoiceProvider,
  resolveVoiceApiKey,
  saveVoiceProvider,
} from "./credentials";
import { MINIMAX_DEFAULT_BASE_URL, MinimaxVoiceError } from "./minimax";

beforeEach(() => {
  vi.clearAllMocks();
  getUserVoiceConfig.mockResolvedValue({});
  setUserVoiceConfig.mockResolvedValue({});
  encryptSecret.mockImplementation(async (value: string) => `enc:${value}`);
  decryptIfEncrypted.mockImplementation(async (value: string) =>
    value.startsWith("enc:") ? value.slice(4) : value,
  );
});

describe("getVoiceProvider", () => {
  it("says not configured when the row is empty", async () => {
    await expect(getVoiceProvider(7)).resolves.toEqual({
      configured: false,
      baseUrl: MINIMAX_DEFAULT_BASE_URL,
    });
    expect(encryptSecret).not.toHaveBeenCalled();
    expect(decryptIfEncrypted).not.toHaveBeenCalled();
  });

  it("reports configured without decrypting and uses the saved URL", async () => {
    getUserVoiceConfig.mockResolvedValue({
      provider: "minimax",
      baseUrl: "https://api.minimaxi.com/v1",
      keyEnc: "enc:secret",
    });

    const info = await getVoiceProvider(7);

    expect(info.configured).toBe(true);
    expect(info.baseUrl).toBe("https://api.minimaxi.com/v1");
    expect(info.keyEnc).toBe("enc:secret");
    expect(decryptIfEncrypted).not.toHaveBeenCalled();
  });

  it("falls back to the official URL when the stored one is not allowed", async () => {
    getUserVoiceConfig.mockResolvedValue({
      provider: "minimax",
      baseUrl: "https://evil.example.com/v1",
      keyEnc: "enc:secret",
    });

    const info = await getVoiceProvider(7);

    expect(info.configured).toBe(true);
    expect(info.baseUrl).toBe(MINIMAX_DEFAULT_BASE_URL);
  });
});

describe("saveVoiceProvider", () => {
  it("trims, encrypts and replaces the stored object", async () => {
    const result = await saveVoiceProvider(7, { apiKey: "  key-123  " });

    expect(result).toEqual({
      configured: true,
      baseUrl: MINIMAX_DEFAULT_BASE_URL,
    });
    expect(encryptSecret).toHaveBeenCalledWith("key-123");
    const [, stored] = setUserVoiceConfig.mock.calls[0];
    expect(stored).toMatchObject({
      provider: "minimax",
      baseUrl: MINIMAX_DEFAULT_BASE_URL,
      keyEnc: "enc:key-123",
    });
    expect(typeof stored.updatedAt).toBe("string");
    // The stored object carries the wrapped value under keyEnc, never as
    // the apiKey field the settings panel speaks in.
    expect(stored).not.toHaveProperty("apiKey");
    expect(stored.keyEnc).toBe("enc:key-123");
  });

  it("keeps an allowed MiniMax address", async () => {
    const result = await saveVoiceProvider(7, {
      apiKey: "key-123",
      baseUrl: "https://api.minimax.io/v1/",
    });

    expect(result.baseUrl).toBe("https://api.minimax.io/v1");
  });

  it("refuses an empty key", async () => {
    await expect(saveVoiceProvider(7, { apiKey: "   " })).rejects.toMatchObject({
      code: "key-missing",
    });
    expect(setUserVoiceConfig).not.toHaveBeenCalled();
  });

  it("refuses an oversized key", async () => {
    await expect(
      saveVoiceProvider(7, { apiKey: "k".repeat(MAX_VOICE_API_KEY_LENGTH + 1) }),
    ).rejects.toMatchObject({ code: "key-invalid" });
    expect(setUserVoiceConfig).not.toHaveBeenCalled();
  });

  it("refuses a key with a line break", async () => {
    await expect(saveVoiceProvider(7, { apiKey: "key\n123" })).rejects.toBeInstanceOf(
      MinimaxVoiceError,
    );
  });

  it("refuses an address that is not a MiniMax host", async () => {
    await expect(
      saveVoiceProvider(7, { apiKey: "key-123", baseUrl: "http://localhost:8080/v1" }),
    ).rejects.toMatchObject({ code: "base-url-invalid" });
    expect(encryptSecret).not.toHaveBeenCalled();
  });
});

describe("resolveVoiceApiKey", () => {
  it("returns null when nothing is stored", async () => {
    await expect(resolveVoiceApiKey(7)).resolves.toBeNull();
  });

  it("decrypts for the call path and returns the base URL", async () => {
    getUserVoiceConfig.mockResolvedValue({
      provider: "minimax",
      baseUrl: "https://api.minimaxi.com/v1",
      keyEnc: "enc:key-123",
    });

    await expect(resolveVoiceApiKey(7)).resolves.toEqual({
      apiKey: "key-123",
      baseUrl: "https://api.minimaxi.com/v1",
    });
    expect(decryptIfEncrypted).toHaveBeenCalledWith("enc:key-123");
  });

  it("returns null when the ciphertext no longer opens", async () => {
    getUserVoiceConfig.mockResolvedValue({ provider: "minimax", keyEnc: "broken" });
    decryptIfEncrypted.mockRejectedValue(new Error("bad tag"));

    await expect(resolveVoiceApiKey(7)).resolves.toBeNull();
  });

  it("returns null when the decrypted value is empty", async () => {
    getUserVoiceConfig.mockResolvedValue({ provider: "minimax", keyEnc: "enc:   " });

    await expect(resolveVoiceApiKey(7)).resolves.toBeNull();
  });
});

describe("clearVoiceProvider", () => {
  it("writes null so the column is cleared", async () => {
    await clearVoiceProvider(7);
    expect(setUserVoiceConfig).toHaveBeenCalledWith(7, null);
  });
});
