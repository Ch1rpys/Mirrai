-- mirrai: idempotent-migration
--
-- The channel enum gains the QQ official bot channel of C9.1. Messages
-- that arrive on, or are sent through, a QQ bot conversation are stored
-- with this channel value like every other channel.
--
-- Adding a value is idempotent; PostgreSQL cannot remove one, so it stays
-- after a rollback.

ALTER TYPE "channel" ADD VALUE IF NOT EXISTS 'qq';

-- mirrai: down
-- PostgreSQL cannot remove a value from an enum type, so the value stays
-- behind. What the rollback can do is refuse to pretend: a database whose
-- messages already use the channel cannot go back to a version that does
-- not know it. It says so instead of rolling back into a broken state.
--
-- With no such message the down half is a declarative no-op, which is all
-- PostgreSQL allows.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM "messages"
    WHERE "channel" = 'qq'
  ) THEN
    RAISE EXCEPTION 'Cannot roll back 0087: messages already use the qq channel; remove or migrate those rows first.';
  END IF;
END $$;
