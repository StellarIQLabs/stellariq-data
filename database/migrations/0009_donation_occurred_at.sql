-- When the donation happened on the ledger (ledger close time). created_at
-- stays the time the indexer stored the row.
ALTER TABLE donations ADD COLUMN IF NOT EXISTS occurred_at TIMESTAMPTZ;
-- Rows indexed before this migration only have a real time when the RPC
-- supplied ledger_closed_at. The rest fall back to created_at (insert time),
-- so re-run the backfill for those ledgers to replace them.
UPDATE donations SET occurred_at = COALESCE(ledger_closed_at, created_at) WHERE occurred_at IS NULL;
ALTER TABLE donations ALTER COLUMN occurred_at SET NOT NULL;
