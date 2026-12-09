-- Manual reference migration (NOT run automatically in CI/deploy).
-- Enforce non-negative credit wallet balances, ledger idempotency uniqueness per
-- (user_id, type, ref_id) when ref_id IS NOT NULL, and operational lookup indexes.
--
-- Before running the unique index on an existing database, inspect for any legacy duplicates:
--   SELECT user_id, type, ref_id, count(*) FROM credit_ledger
--   WHERE ref_id IS NOT NULL GROUP BY 1, 2, 3 HAVING count(*) > 1;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'credit_wallets_balance_non_negative'
  ) THEN
    ALTER TABLE credit_wallets
      ADD CONSTRAINT credit_wallets_balance_non_negative CHECK (balance >= 0);
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS credit_ledger_user_type_ref_uidx
  ON credit_ledger (user_id, type, ref_id)
  WHERE ref_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS session_user_id_idx
  ON session (user_id);

CREATE INDEX IF NOT EXISTS account_user_id_idx
  ON account (user_id);

CREATE INDEX IF NOT EXISTS sticker_packs_user_created_id_idx
  ON sticker_packs (user_id, created_at, id);

CREATE INDEX IF NOT EXISTS sticker_packs_status_updated_idx
  ON sticker_packs (status, updated_at);
