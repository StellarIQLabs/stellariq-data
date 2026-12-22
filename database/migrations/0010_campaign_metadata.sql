-- Campaign text read from the contract (get_campaign), and the ledger close
-- time of campaign_created. closed_ledger already exists (0006) and is set
-- from campaign_closed.
ALTER TABLE campaigns ADD COLUMN IF NOT EXISTS title TEXT;
ALTER TABLE campaigns ADD COLUMN IF NOT EXISTS description TEXT;
ALTER TABLE campaigns ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ;
