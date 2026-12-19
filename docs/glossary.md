# Indexer glossary

## Backfill

A bounded re-read of ledger events using `scripts/backfill.mjs`. It fills
missing rows without changing the live cursor.

## Campaign

A fundraising campaign created by the donations contract. Campaign metadata is
stored in `campaigns`, including its contract ID, title, goal, recipient,
open state, and running `raised` amount.

## Cursor

The opaque Stellar RPC paging token saved in `indexer_state`. The next live
request uses it to continue after the last committed page.

## Donation receipt

The contract-level receipt identifier for one donation. The database uses the
contract ID and receipt ID as the idempotency key.

## Event page

One response from Soroban RPC `getEvents`, containing events, a cursor, and
ledger bounds. The indexer decodes and commits one page at a time.

## Indexer state

The row in `indexer_state` containing the contract ID, last cursor, and last
processed ledger. It is the durable resume point for live indexing.

## Latest ledger

The newest ledger currently available from the RPC. It helps the indexer report
progress and determine when it has caught up.

## Oldest ledger

The oldest ledger still retained by the public RPC. Requests before this point
cannot be served by that RPC.

## PGlite

The in-process Postgres-compatible database used by tests. It lets unit and
integration tests run without a separate Postgres server.

## Raw event

The normalized event shape produced from the RPC response before protocol-specific
decoding.

## Retention window

The interval of ledgers still available from the RPC. The public testnet RPC
typically retains about seven days of events.

## Seeded campaign

A campaign row reconstructed through the contract `get_campaign` reader when
an event references a campaign whose creation event is outside the retained
window. Its `created_ledger` is set to `0`.

## SQL client

The small `SqlClient` interface used by the store and migration runner. It
provides parameterized queries, scripts, and transactions while hiding the
production-versus-test database driver.

## Sync page

One call to `DonationsIndexer.syncOnce()`. The page is decoded, missing
campaigns are seeded, and rows plus the cursor are committed together.

## Transaction boundary

The database transaction around one event page. If the process crashes before
commit, neither that page's rows nor its cursor advance is retained.

## Caught up

A sync result where the returned page contains fewer events than the configured
page size. The polling loop waits for `INDEXER_POLL_MS` before checking again.

## Replay

Processing an event range more than once. Replays are safe because donation
inserts are conflict-safe and campaign totals use the contract's running total.
