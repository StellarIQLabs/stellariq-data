-- Scope campaign and donation keys by donations contract. Campaign ids restart
-- at 1 in every deployment, so a redeployed or second contract must not collide
-- with rows already indexed for another contract.
ALTER TABLE donations DROP CONSTRAINT IF EXISTS donations_campaign_id_fkey;
ALTER TABLE donations DROP CONSTRAINT IF EXISTS donations_contract_campaign_fkey;
ALTER TABLE campaigns DROP CONSTRAINT IF EXISTS campaigns_pkey;
ALTER TABLE campaigns ADD CONSTRAINT campaigns_pkey PRIMARY KEY (contract_id, id);

ALTER TABLE donations ADD COLUMN IF NOT EXISTS contract_id TEXT;
-- Rows indexed before this migration all come from the testnet deployment.
UPDATE donations
SET contract_id = 'CBCHKIDRFJ4KO2DGJEP75NJPYN65YVD6QOVVHC5IU7PRTHGHW75OF2KX'
WHERE contract_id IS NULL;
ALTER TABLE donations ALTER COLUMN contract_id SET NOT NULL;

ALTER TABLE donations ADD CONSTRAINT donations_contract_campaign_fkey
  FOREIGN KEY (contract_id, campaign_id) REFERENCES campaigns (contract_id, id);
