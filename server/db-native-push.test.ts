import { afterAll, describe, expect, it } from "vitest";
import {
  deleteNativePushDevice,
  deleteNativePushDeviceByToken,
  deleteUserAccount,
  listNativePushDevices,
  markNativePushFailure,
  markNativePushSuccess,
  setNativePushDevicePreview,
  upsertNativePushDevice,
} from "./db";

/**
 * The native push device table (C8.8).
 *
 * The token is the identity of one app install: registering it again
 * updates the row (and moves it to the account that is signed in now),
 * deleting it removes it wherever it is, and account deletion takes it
 * with everything else.
 */

let sequence = 0;
function nextUserId(): number {
  sequence += 1;
  return 9_950_000 + Math.floor(Math.random() * 1_000) * 10 + sequence;
}

describe.skipIf(!process.env.DATABASE_URL)("the native push devices", () => {
  const createdUsers = new Set<number>();

  afterAll(async () => {
    for (const userId of createdUsers) {
      await deleteUserAccount(userId).catch(() => undefined);
    }
  });

  it("registers one app install once, and moves it on an account change", async () => {
    const first = nextUserId();
    const second = nextUserId();
    createdUsers.add(first);
    createdUsers.add(second);
    const token = `token-${first}-${"x".repeat(40)}`;

    await upsertNativePushDevice(first, {
      token,
      platform: "ios",
      locale: "zh",
      showPreview: false,
      userAgent: "iPhone",
    });
    await upsertNativePushDevice(first, {
      token,
      platform: "ios",
      locale: "en",
      showPreview: true,
      userAgent: "iPhone",
    });

    const rows = await listNativePushDevices(first);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ locale: "en", showPreview: true, platform: "ios" });
    expect(await listNativePushDevices(second)).toHaveLength(0);

    // The same install signs in with another account: one row, new owner.
    await upsertNativePushDevice(second, {
      token,
      platform: "ios",
      locale: "zh",
      showPreview: false,
    });
    expect(await listNativePushDevices(first)).toHaveLength(0);
    const moved = await listNativePushDevices(second);
    expect(moved).toHaveLength(1);
    expect(moved[0]!.userId).toBe(second);

    expect(await deleteNativePushDeviceByToken(token)).toBe(true);
    expect(await listNativePushDevices(second)).toHaveLength(0);
  });

  it("does not carry a preview choice over to another account", async () => {
    const first = nextUserId();
    const second = nextUserId();
    createdUsers.add(first);
    createdUsers.add(second);
    const token = `token-transfer-${first}-${"y".repeat(30)}`;

    const row = await upsertNativePushDevice(first, {
      token,
      platform: "ios",
      locale: "zh",
    });
    expect(await setNativePushDevicePreview(first, row!.id, true)).toBe(true);

    // The shell registers on every launch without a preview field: the
    // account that made the choice keeps it.
    await upsertNativePushDevice(first, { token, platform: "ios", locale: "en" });
    expect((await listNativePushDevices(first))[0]!.showPreview).toBe(true);

    // The same install signs in with another account: the row moves, and
    // the new account gets the default (no name, no text), not the old
    // account's opt-in.
    await upsertNativePushDevice(second, { token, platform: "ios", locale: "zh" });
    expect(await listNativePushDevices(first)).toHaveLength(0);
    const moved = (await listNativePushDevices(second))[0]!;
    expect(moved.userId).toBe(second);
    expect(moved.showPreview).toBe(false);
  });

  it("only lets the owner remove or reconfigure a phone", async () => {
    const owner = nextUserId();
    const other = nextUserId();
    createdUsers.add(owner);
    createdUsers.add(other);
    const row = await upsertNativePushDevice(owner, {
      token: `token-${owner}`,
      platform: "android",
      locale: "zh",
    });

    expect(await setNativePushDevicePreview(other, row!.id, true)).toBe(false);
    expect(await deleteNativePushDevice(other, row!.id)).toBe(false);
    expect((await listNativePushDevices(owner))[0]!.showPreview).toBe(false);

    expect(await setNativePushDevicePreview(owner, row!.id, true)).toBe(true);
    expect((await listNativePushDevices(owner))[0]!.showPreview).toBe(true);
    expect(await deleteNativePushDevice(owner, row!.id)).toBe(true);
    expect(await listNativePushDevices(owner)).toHaveLength(0);
  });

  it("records a successful and a failed delivery", async () => {
    const userId = nextUserId();
    createdUsers.add(userId);
    const row = await upsertNativePushDevice(userId, {
      token: `token-${userId}`,
      platform: "android",
      locale: "zh",
    });

    await markNativePushSuccess(userId, row!.id);
    let listed = await listNativePushDevices(userId);
    expect(listed[0]!.failCount).toBe(0);
    expect(listed[0]!.lastSuccessAt).toBeInstanceOf(Date);

    await markNativePushFailure(userId, row!.id);
    await markNativePushFailure(userId, row!.id);
    listed = await listNativePushDevices(userId);
    expect(listed[0]!.failCount).toBe(2);
  });

  it("takes the phones with the account", async () => {
    const userId = nextUserId();
    createdUsers.add(userId);
    await upsertNativePushDevice(userId, {
      token: `token-${userId}-a`,
      platform: "ios",
      locale: "zh",
    });
    await upsertNativePushDevice(userId, {
      token: `token-${userId}-b`,
      platform: "android",
      locale: "zh",
    });
    expect(await listNativePushDevices(userId)).toHaveLength(2);

    await deleteUserAccount(userId);
    expect(await listNativePushDevices(userId)).toHaveLength(0);
    createdUsers.delete(userId);
  });
});
