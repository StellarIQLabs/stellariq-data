-- Where the donations indexer stopped, per contract, so it resumes without
-- gaps or double counting after a restart.
CREATE TABLE IF NOT EXISTS indexer_state (
  contract_id TEXT PRIMARY KEY,
  cursor TEXT,
  last_ledger INTEGER NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- The campaign total right after each donation, and when its ledger closed.
ALTER TABLE donations ADD COLUMN IF NOT EXISTS raised_after NUMERIC(38, 0);
ALTER TABLE donations ADD COLUMN IF NOT EXISTS ledger_closed_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS donations_tx_hash_idx ON donations (tx_hash);
