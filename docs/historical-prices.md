# Historical XLM donation values

Set PRICE_QUOTE_ASSET to a USD stablecoin in CODE:ISSUER form on the same network as
HORIZON_URL and NETWORK_PASSPHRASE. Leaving it empty disables pricing. The stablecoin
is assumed to track USD; these values do not adjust for depegging.

The indexer derives the native Stellar Asset Contract from
Asset.native().contractId(NETWORK_PASSPHRASE). Other token contracts remain unvalued.
For a donation with a ledger close timestamp, packages/prices requests Horizon
trade_aggregations with native XLM as the base asset and the configured stablecoin
as the counter asset. It chooses the nearest nonempty one-minute weighted-average
bucket within one hour, breaking equal-distance ties toward the earlier bucket.
This is an aggregation near the donation time, not the current price or a promise
of execution at that price.

No market, invalid observations, an unavailable provider or a five-second timeout
leave usd_value and price_source null. Unknown ledger timestamps stay null; the
insertion time is never substituted. Caller cancellation propagates to stop indexing.

The database calculates amount * price * 0.0000001 using NUMERIC arithmetic.
Integer stroops and decimal quote prices never pass through JavaScript floating
point. price_source records the provider, quote, chosen bucket time and resolution,
without copying credentials or API-key query strings from the Horizon URL.

## Backfill existing rows

After building the workspace in your environment:

```sh
node scripts/backfill-prices.mjs
```

The script runs migrations and fills only unpriced native-XLM donations that have
a ledger timestamp. It pages by donation ID, advances past missing prices, preserves
existing values, and leaves campaign totals, live notifications and the indexer
cursor alone. It is safe to run repeatedly or alongside live indexing. Missing
prices can be retried later with the same command. SIGINT and SIGTERM stop the
backfill and close its database connection.

Event backfills through scripts/backfill.mjs also value newly inserted XLM rows
when pricing is configured. Replaying an existing receipt does not replace an
existing valuation.

## Shutdown and validation

The run loop stops promptly while sleeping or awaiting a sync. RPC, retry delays,
campaign simulations and price requests receive its abort signal. Cancellation
checkpoints prevent a late RPC response from starting a database batch, and an
aborted batch rolls back at its next checkpoint before committing its cursor.
Already-issued database statements cannot be forcibly cancelled through the
shared SQL interface; connection cleanup waits for their transaction to finish.

The indexer closes both Redis clients and Postgres in cleanup. Ready Redis clients
receive QUIT; unused/disconnected clients are disconnected without reconnecting.
A stalled QUIT is disconnected after one second. The memory queue close is a no-op.

Regression tests use mocked Horizon/RPC and PGlite. No local dependencies, builds,
tests, migrations or backfill commands were run during this API-only change.
CI and deployment validation remain required before merge.
