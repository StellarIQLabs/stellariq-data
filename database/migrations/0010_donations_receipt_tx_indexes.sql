-- A receipt is unique per donations contract. The tx_hash index lets the app
-- resolve a just-submitted transaction to its receipt rows.
CREATE UNIQUE INDEX IF NOT EXISTS donations_contract_receipt_idx ON donations (contract_id, receipt_id);
CREATE INDEX IF NOT EXISTS donations_tx_hash_idx ON donations (tx_hash);
