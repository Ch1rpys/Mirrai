-- mirrai: idempotent-migration
--
-- The user's own MiniMax voice clone credentials (B7.7).
--
-- `{ provider, baseUrl, keyEnc, updatedAt, lastTestAt, lastTestOk }`.
-- The API key is stored wrapped by `encryptSecret` in `keyEnc`, never in
-- the clear. The credential is per account because it is the user's own
-- key; empty means no cloud voice is configured, which is the default.
-- The per-persona switch and the clone state live in
-- `personas.settings.voiceClone`; this column carries only the account's
-- cloud credential and the last connection test.

ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "voiceConfig" jsonb;

-- mirrai: down
ALTER TABLE "users" DROP COLUMN IF EXISTS "voiceConfig";
