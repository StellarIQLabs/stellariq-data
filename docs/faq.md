# FAQ for people running the indexer

Short answers, with links to the details. If your question is not here, open
an issue.

## What does the indexer actually do?

It follows one donations contract through Soroban RPC `getEvents`, decodes
`campaign_created`, `donation_made` and `campaign_closed`, and writes campaigns
and donation receipts to Postgres. New donations are also published on the
Redis channel `stellariq:donations-live`. It never signs or sends a
transaction. See [indexing.md](indexing.md).

## What do I need to run it?

Node 20 or later, a Postgres database, a Soroban RPC endpoint and, optionally,
Redis. Locally, `docker compose up -d postgres redis` provides the databases
and the public testnet RPC is the default. See [Quickstart](../README.md#quickstart)
and [env-examples.md](env-examples.md).

## Can I run two indexers?

- **Against separate databases:** yes. Each keeps its own cursor and they do
  not know about each other.
- **Against the same database and contract:** it is safe but pointless.
  Donations are keyed by `<contract id>:<receipt id>` and inserted with
  `ON CONFLICT DO NOTHING`, and campaign totals take the largest running total,
  so nothing is double counted. But both write the same cursor row in
  `indexer_state`, so they repeat each other's work and spend twice the RPC
  calls. Run one, and let your platform restart it if it crashes.
- **For several contracts:** run one indexer per `DONATIONS_CONTRACT_ID`. They
  can share a database, because the cursor is stored per contract. Campaign ids
  are only unique within one contract, though, and `campaigns.id` is the
  primary key, so two contracts with overlapping campaign ids should use
  separate databases.

## How much does it cost to run?

Very little:

- **RPC:** the public SDF testnet endpoint is free. On mainnet you need an RPC
  provider or your own `stellar-rpc` node; event reads at one poll every
  `INDEXER_POLL_MS` (5 s by default) fit in most free or entry tiers.
- **Postgres:** one row per campaign and one per donation, a few hundred bytes
  each. A million donations is well under 1 GB, so the smallest managed plan is
  enough.
- **Redis:** optional and tiny. Only pub/sub, no stored data.
- **Compute:** a single small Node process, mostly idle between polls.

The indexer itself never pays network fees: it only reads.

## Can I index mainnet?

Yes, the code is network agnostic. Set the mainnet passphrase, a mainnet RPC
and Horizon URL and the mainnet contract id. There is no mainnet donations
contract yet, so for now only testnet has something to follow. Use a fresh
database: never mix networks in one database. See the production example in
[env-examples.md](env-examples.md#production-mainnet).

## Where do the numbers come from?

Everything comes from events the contract emits, so they match the chain:

- **Donation amounts** come from `donation_made.amount`, in stroops (1 XLM =
  10,000,000 stroops), stored as exact `NUMERIC` values.
- **Campaign `raised`** is the running total the contract includes in each
  `donation_made`. The indexer stores the largest total it has seen, and never
  sums donations itself. It stays correct even if some donation events were
  missed.
- **Goal, deadline, beneficiary and token** come from `campaign_created`, or
  from `get_campaign` when the campaign is older than the RPC window
  (`created_ledger = 0` marks those rows).

See [Guarantees](indexing.md#guarantees).

## The indexer was down for a while. Did I lose data?

Not if it was down for less than the RPC retention window (about seven days on
public RPC): it resumes from its saved cursor. If it was down longer, the
cursor is rejected, it logs `possible gap` and restarts at the oldest ledger
RPC still has. Donations in the gap are missing from `donations`, but campaign
totals catch up with the next donation. See
[Retention limits](indexing.md#retention-limits).

## How do I re-read or fill a range of ledgers?

```bash
npm run build
node scripts/backfill.mjs <fromLedger> <toLedger>
```

It adds anything missing and leaves the cursor alone, so it is safe to run
next to the live indexer. The range must still be inside the RPC window. See
[Backfill](indexing.md#backfill).

## How do I start from scratch?

Stop the indexer, drop its tables (or the whole database), and start it again.
It runs the migrations and starts from `INDEXER_START_LEDGER` or the oldest
ledger RPC keeps. See [Removing a database](privacy.md#removing-a-database).

## The contract was redeployed. What do I change?

A redeploy creates a new contract id. Set the new `DONATIONS_CONTRACT_ID`, and
use a fresh database so old and new campaign ids do not collide. The current
testnet deployment is listed under
[Contract followed by default](../README.md#contract-followed-by-default).

## Why are some events ignored?

`goal_reached`, `token_allowed` and `token_disallowed` are decoded but not
stored yet (the store skips them). Events from other contracts, unknown event names, malformed events
and events with an unsupported schema `version` are skipped, so a contract
upgrade cannot write bad rows. See
[Events not stored yet](indexing.md#events-not-stored-yet).

## Does the app API use this database?

Not yet. The app API reads the contract directly today. The history endpoints
planned in #17 will serve donations from these tables. See
[app-api.md](app-api.md).

## Is any personal data stored?

Only public chain data: Stellar addresses of creators, beneficiaries and
donors, with amounts and transaction hashes. See [privacy.md](privacy.md).
