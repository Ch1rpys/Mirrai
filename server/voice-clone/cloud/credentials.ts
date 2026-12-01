/**
 * The account's MiniMax credential (B7.7).
 *
 * The cloud voice needs one thing from the user that the app does not
 * otherwise have: their own MiniMax API key. It is stored wrapped by
 * `encryptSecret` in `users.voiceConfig`, next to the optional base URL;
 * this module is the only place that turns that row into something the
 * client can use, and the only place that reads the plaintext back.
 *
 * The split is deliberate:
 *
 * - `getVoiceProvider` is for the settings page. It never decrypts, so
 *   the panel can say "configured" and show which URL is in effect
 *   without the key being in the process at all.
 * - `resolveVoiceApiKey` is for the call path. It decrypts, returns
 *   nothing when the row is absent or the ciphertext no longer opens, and
 *   the router treats both as "ask the user to enter the key again".
 * - `saveVoiceProvider` replaces the whole small object, because the
 *   plaintext key exists only long enough to wrap it.
 *
 * The encryption helpers are the repo's existing ones (`server/_core/crypto`);
 * no new cryptography is introduced here.
 */

import { decryptIfEncrypted, encryptSecret } from "../../_core/crypto";
import * as db from "../../db";
import {
  MINIMAX_DEFAULT_BASE_URL,
  MinimaxVoiceError,
  resolveMinimaxBaseUrl,
} from "./minimax";

/** The key field's ceiling, matching the credential column's reader. */
export const MAX_VOICE_API_KEY_LENGTH = 512;

/** What the settings page is allowed to know about the credential. */
export interface VoiceProviderInfo {
  configured: boolean;
  /** The address in effect: the saved one, or the official default. */
  baseUrl: string;
  /** The wrapped key as stored. Never the plaintext. */
  keyEnc?: string;
}

/** What `saveVoiceProvider` accepts. */
export interface SaveVoiceProviderInput {
  apiKey: string;
  /** A saved address; unset/empty means the official default. */
  baseUrl?: string | null;
}

/**
 * The saved address, normalised, with the official default as fallback.
 *
 * A credential written before the host allowlist existed (or edited by
 * hand) can hold an address this build refuses. The key is still there
 * and still "configured", so the panel keeps saying so — but the client
 * will not be pointed at that address; the official one is used instead.
 */
function storedBaseUrl(raw: string | undefined): string {
  try {
    return resolveMinimaxBaseUrl(raw);
  } catch {
    return MINIMAX_DEFAULT_BASE_URL;
  }
}

/**
 * Whether the account has a cloud voice credential, and where it points.
 *
 * No database, an unknown provider or an empty row all read as "not
 * configured". Nothing here decrypts: the wrapped value is handed back
 * as-is for display, and the plaintext never enters this call.
 */
export async function getVoiceProvider(userId: number): Promise<VoiceProviderInfo> {
  const config = await db.getUserVoiceConfig(userId);
  const baseUrl = storedBaseUrl(config.baseUrl);
  const keyEnc = typeof config.keyEnc === "string" ? config.keyEnc.trim() : "";
  if (!keyEnc) return { configured: false, baseUrl };
  return { configured: true, baseUrl, keyEnc };
}

/**
 * Saves the account's key, replacing any previous credential.
 *
 * The key is trimmed, checked against the length ceiling (the column's
 * own reader refuses anything longer), encrypted, and written with the
 * provider name and the time. `saveVoiceProvider` never merges: the old
 * object — including any last-connection-test fields — is replaced
 * whole, so a key that was just replaced cannot inherit an old verdict.
 *
 * A base URL that is not an official MiniMax address over https is
 * refused here rather than stored; the user gets the same typed error
 * the client would have raised.
 */
export async function saveVoiceProvider(
  userId: number,
  input: SaveVoiceProviderInput,
): Promise<{ configured: true; baseUrl: string }> {
  const apiKey = typeof input?.apiKey === "string" ? input.apiKey.trim() : "";
  if (!apiKey) {
    throw new MinimaxVoiceError("key-missing", "Enter a MiniMax API key.");
  }
  if (apiKey.length > MAX_VOICE_API_KEY_LENGTH) {
    throw new MinimaxVoiceError(
      "key-invalid",
      "The MiniMax API key is longer than 512 characters.",
    );
  }
  if (/[\r\n\0]/.test(apiKey)) {
    throw new MinimaxVoiceError(
      "key-invalid",
      "The MiniMax API key contains characters that cannot be sent.",
    );
  }

  const baseUrl = resolveMinimaxBaseUrl(input.baseUrl);
  const keyEnc = await encryptSecret(apiKey);
  await db.setUserVoiceConfig(userId, {
    provider: "minimax",
    baseUrl,
    keyEnc,
    updatedAt: new Date().toISOString(),
  });
  return { configured: true, baseUrl };
}

/**
 * The decrypted key and base URL for a call, or null when unusable.
 *
 * Null means "there is no saved key, or the saved value no longer
 * decrypts" — both are the same answer to the router: the user has to
 * enter the key again. `decryptIfEncrypted` still reads a plaintext
 * value written before encryption existed, which is why legacy rows
 * keep working.
 */
export async function resolveVoiceApiKey(
  userId: number,
): Promise<{ apiKey: string; baseUrl: string } | null> {
  const config = await db.getUserVoiceConfig(userId);
  const keyEnc = typeof config.keyEnc === "string" ? config.keyEnc.trim() : "";
  if (!keyEnc) return null;

  let decrypted: string | null;
  try {
    decrypted = await decryptIfEncrypted(keyEnc);
  } catch {
    return null;
  }
  const apiKey = typeof decrypted === "string" ? decrypted.trim() : "";
  if (!apiKey) return null;
  return { apiKey, baseUrl: storedBaseUrl(config.baseUrl) };
}

/** Forgets the account's cloud voice credential. */
export async function clearVoiceProvider(userId: number): Promise<void> {
  await db.setUserVoiceConfig(userId, null);
}
