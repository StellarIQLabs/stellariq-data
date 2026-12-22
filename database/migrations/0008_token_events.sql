CREATE TABLE IF NOT EXISTS token_events (
  token TEXT NOT NULL,
  action TEXT NOT NULL CHECK (action IN ('allowed', 'disallowed')),
  ledger INTEGER NOT NULL,
  tx_hash TEXT NOT NULL,
  PRIMARY KEY (ledger, tx_hash, token, action)
);
