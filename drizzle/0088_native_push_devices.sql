-- mirrai: idempotent-migration
--
-- The phones that can receive system notifications (C8.8).
--
-- A native shell registers its APNs device token or its FCM registration
-- token here, and the server sends the same notification event it sends
-- to a browser subscription through Apple or Google. The token is unique:
-- one app install registers once, and signing in with another account
-- moves the row to that account.
--
-- `locale` chooses the wording of the generic notification (the default
-- carries no persona name and no message text) and `showPreview` is the
-- per-device choice to show the name and the first characters.

CREATE TABLE IF NOT EXISTS "native_push_devices" (
  "id" serial PRIMARY KEY NOT NULL,
  "userId" integer NOT NULL,
  "platform" varchar(16) NOT NULL,
  "token" text NOT NULL,
  "locale" varchar(8) DEFAULT 'zh' NOT NULL,
  "showPreview" boolean DEFAULT false NOT NULL,
  "userAgent" varchar(255),
  "failCount" integer DEFAULT 0 NOT NULL,
  "lastSuccessAt" timestamp,
  "createdAt" timestamp DEFAULT now() NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS "native_push_devices_token_idx"
  ON "native_push_devices" ("token");

CREATE INDEX IF NOT EXISTS "native_push_devices_user_idx"
  ON "native_push_devices" ("userId");

-- mirrai: down
DROP INDEX IF EXISTS "native_push_devices_user_idx";
DROP INDEX IF EXISTS "native_push_devices_token_idx";
DROP TABLE IF EXISTS "native_push_devices";
