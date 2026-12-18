# Indexer troubleshooting

Start with the structured `message` field in indexer logs. The lines below
show the text inside that field; `…` stands for a value that varies. Check
`indexer_state` and `schema_migrations` in Postgres when a case calls for it.
See [indexing](indexing.md) for cursor, replay, and retention behavior.

| Symptom | Log line or error to look for | Likely cause | Fix |
| --- | --- | --- | --- |
| Startup stops before following a contract | `Missing required environment variable DATABASE_URL` (or another name) | An environment variable is explicitly empty. | Set a nonempty value, or remove it to use the documented default. Check the [configuration reference](configuration.md). |
| Startup rejects the first ledger | `INDEXER_START_LEDGER must be a positive integer, got "…"` | The value is zero, negative, fractional, or outside JavaScript's safe integer range. | Set a positive integer, or unset it to use the oldest retained ledger. |
| Indexer cannot connect to Postgres | `ECONNREFUSED` or `ENOTFOUND` in the startup error | The host, port, or service name in `DATABASE_URL` is wrong, or Postgres is down. | Start Postgres and use `localhost` from the host or `postgres` inside Docker Compose. Verify credentials and TLS settings. |
| Startup fails while applying migrations | A SQL error following `runMigrations`, such as `permission denied for schema public` | The database user cannot create or alter schema objects, or a migration failed. | Grant the indexer database role migration permissions; inspect the failing SQL file and `schema_migrations`. Fix a merged migration with a new migration, never by editing the old one. |
| Indexer restarts after its cursor expires | `cursor rejected (…); restarting at ledger …, possible gap` | The saved cursor fell outside the RPC event retention window. | Compare the last stored ledger with `getHealth.oldestLedger`. Backfill any still retained range with `node scripts/backfill.mjs <fromLedger> <toLedger>`; older events require a provider with longer retention. |
| RPC throttles or rejects requests | `sync failed (attempt …): RPC getEvents error: HTTP 429; retrying in … ms` | The RPC endpoint rate limits requests. | Wait for automatic backoff, reduce concurrent clients, or use a provider with a higher quota. Check whether its event retention covers the delay. |
| RPC is unavailable | `sync failed (attempt …): RPC getHealth error: HTTP 503; retrying in … ms` | The RPC provider is temporarily unavailable or the endpoint is wrong. | Check `STELLAR_RPC_URL` and provider status. The indexer retries automatically. |
| No donations appear after startup | `following donations contract …` followed by `no saved cursor; starting at ledger …` and no `ledger …: … events` line | The contract ID or network may be wrong, or there are no retained matching events. | Match the contract ID, RPC endpoint, and network passphrase to the same deployment. Check the contract's events and the RPC retention window before changing the cursor. |
| An event is skipped | `ignored event …: …` | The decoder does not store that event type, or its payload does not match an indexed event. | Check the reason at debug output and compare it with the supported events in [indexing](indexing.md#events-not-stored-yet). |
| Campaign data cannot be filled from contract state | `campaign … is referenced by an event but not found on the contract` | The event refers to a campaign absent from the configured contract, often after a contract mismatch or redeployment. | Verify `DONATIONS_CONTRACT_ID` and network settings. For a new deployment, use a separate database so old rows are not mixed with new contract data. |
| Live updates stop but rows keep arriving | `failed to publish live donation receipt …: …` | Redis is unavailable or `REDIS_URL` is wrong. The database transaction already committed. | Restore Redis connectivity and confirm the URL. Existing rows remain in Postgres; live messages are not replayed by this publisher. |

For a backfill, `range … is outside what RPC keeps (…..…)` means the requested
ledger range is outside the provider's current window. Choose an available
range or a provider that retains the missing ledgers.
