# Data retention and privacy

What a stellariq-data deployment stores, how long it keeps it, and how to
remove it. Operators running their own indexer should use this page as the
starting point for their own privacy notice.

## Everything stored is public chain data

The indexer reads the events published by the donations contract on Stellar
and nothing else. It has no sign-up, accounts, cookies, emails, names, IP
addresses or payment card data, and it never asks donors for anything.

Every value it stores can already be read by anyone from the Stellar ledger,
through Soroban RPC, Horizon or a block explorer. Copying it into Postgres
makes queries faster. It does not make the data any more public.

Stellar addresses are pseudonymous, not anonymous. An address can be linked to
a person if they reveal it, or through exchanges and other on-chain activity.
Treat donor addresses with care when you build features on top of this data,
such as donor leaderboards or public profile pages.

## What is stored

| Where | Data | Personal? |
| --- | --- | --- |
| Postgres `campaigns` | campaign id, contract id, creator and beneficiary addresses, token, goal, raised, deadline, open flag, ledger, update time | creator and beneficiary addresses |
| Postgres `donations` | receipt id, campaign id, **donor address**, amount, ledger, ledger close time, transaction hash, campaign total after the donation, insert time | donor address |
| Postgres `indexer_state` | the indexer's cursor and last ledger per contract | no |
| Redis channel `stellariq:donations-live` | one message per new donation: campaign id, receipt id, donor address, amount, transaction hash | donor address, not stored: pub/sub messages go only to subscribers listening at that moment |
| Logs | indexer progress and warnings (for example `possible gap`) | not by design; check your log settings if you add more logging |

## How long it is kept

- **Postgres:** until the operator deletes it. The indexer never deletes or
  expires rows, so campaigns and donations stay for as long as the database
  exists.
- **Redis:** the live channel keeps nothing. Cache helpers in `packages/core`
  set a TTL on every key.
- **The chain:** a database copy can be deleted, but the original events and
  contract state stay on the Stellar ledger and in third-party archives. No
  operator can remove them, and this project cannot either.

Operators who need a shorter retention period can delete old rows on a
schedule, for example:

```sql
-- Keep 24 months of donations. Campaign totals are unaffected, because
-- campaigns.raised comes from the contract's running total.
DELETE FROM donations WHERE ledger_closed_at < NOW() - INTERVAL '24 months';
```

Deleted rows come back if the same ledgers are indexed again with
`scripts/backfill.mjs`, while they are still inside the RPC retention window.

## Removing a database

Stop the indexer first, so it does not write again.

**Docker Compose (local):**

```bash
docker compose stop indexer
docker compose down -v      # -v also deletes the Postgres and Redis volumes
```

**Any Postgres:**

```sql
-- Remove only the indexer's tables, and the migration record so a fresh
-- start creates them again:
DROP TABLE IF EXISTS donations, campaigns, indexer_state, schema_migrations;

-- Or drop the whole database (connect to another database first):
DROP DATABASE stellariq;
```

Applied migrations are recorded in `schema_migrations`, which is dropped too,
so the next start runs them again.

**Redis:** nothing persistent belongs to the indexer. If the Redis instance is
dedicated to it, `redis-cli FLUSHDB` clears any cache keys left behind.

**Managed hosting:** delete the database from the provider's dashboard, and
check its backup and snapshot policy. Backups can keep data after the live
database is gone.

After removal, starting the indexer again rebuilds the tables from the chain,
within the RPC retention window described in
[`indexing.md`](indexing.md#retention-limits).

## Requests from donors

Because the data is public and pseudonymous, a donor asking to be removed can
be removed from your database and its backups as above, but not from the
ledger. Say so in your own privacy notice, and decide whether you will stop
indexing that address or only hide it when serving data.
