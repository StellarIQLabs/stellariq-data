# Donations indexing pipeline

How donation events get from the donations contract into Postgres.

```
Soroban RPC getEvents ──► xdr.ts ──► DonationsDecoder ──► DonationStore ──► Postgres
   (contract filter,       (XDR to     (campaign_created,     (one transaction
    cursor paging)          native)     donation_made,         per page, with
                                        campaign_closed)       the cursor)
                                               │
                         campaign row missing? ─┴─► ContractCampaignReader (get_campaign)
```

| Step | File |
| --- | --- |
| RPC calls | `apps/indexer/src/rpc.ts` |
| XDR to native values | `apps/indexer/src/xdr.ts` |
| Event decoding | `packages/protocols/src/donations.ts` |
| Reading a campaign from the contract | `apps/indexer/src/contract-reader.ts` |
| Writing rows and the cursor | `apps/indexer/src/store.ts` |
| The loop, resume and backfill | `apps/indexer/src/donations-indexer.ts` |
| Entrypoint | `apps/indexer/src/index.ts` |

## Running it

```bash
npm run build
node dist/database/migrate.js      # optional, the indexer also migrates on start
node dist/apps/indexer/src/index.js
```

Or with Docker: `docker compose up -d postgres redis indexer`.

## Guarantees

- **No double counting.** Donations are keyed by `<contract id>:<receipt id>`
  and inserted with `ON CONFLICT DO NOTHING`. Campaign `raised` is set to the
  largest running total the contract reported, never summed, so replaying a
  range changes nothing.
- **No partial pages.** Each page of events and the cursor after it are written
  in one transaction. A crash mid-page leaves the previous cursor, and the page
  is read again.
- **Resume.** The cursor lives in `indexer_state`. On a first run with no
  cursor, the indexer starts at `INDEXER_START_LEDGER`, or at the oldest
  ledger RPC still has, whichever is later.

## Retention limits

Public RPC keeps about seven days of events (`getHealth.oldestLedger`).

- **Campaign created before the window.** When a donation or close event
  arrives for a campaign that has no row, the indexer reads the campaign with
  `get_campaign` and inserts it with `created_ledger = 0`, which marks a row
  filled from contract state.
- **Indexer down longer than the window.** The saved cursor is rejected. The
  indexer logs a warning containing `possible gap` and restarts at the oldest
  retained ledger. Donations in the gap are missing from `donations`, but
  campaign totals catch up with the next donation, because events carry the
  running total. Issue #19 tracks detecting receipt id gaps.

## Backfill

```bash
node scripts/backfill.mjs <fromLedger> <toLedger>
```

Re-reads a range and adds anything missing. It does not move the cursor, so it
is safe to run beside the indexer. The range must be inside the RPC window.

## Events not stored yet

`goal_reached`, `token_allowed` and `token_disallowed` are decoded as ignored.
They can be added to the decoder and store without changing existing tables.

## Live donations channel

After `DonationStore.applyBatch` commits a transaction, it publishes one compact
JSON message per newly inserted donation to `CHANNELS.donationsLive`
(`"stellariq:donations-live"`). Replayed donations that hit `ON CONFLICT DO NOTHING`
are not republished, and publishing errors are caught and logged so pub/sub issues
never fail or roll back an indexed batch.

Payload shape:

```json
{
  "campaignId": 1,
  "receiptId": 42,
  "donor": "G...",
  "amount": "300000000",
  "txHash": "..."
}
```

| Field | Type | Description |
| --- | --- | --- |
| `campaignId` | `number` | Campaign id from the donations contract |
| `receiptId` | `number` | Unique donation receipt id |
| `donor` | `string` | Stellar address of the donor |
| `amount` | `string` | Donation amount in stroops (base-10 integer string) |
| `txHash` | `string` | Transaction hash on Stellar |

## Tests

`tests/integration/indexer.test.mjs` runs the whole path against PGlite (an
in-process Postgres) with XDR events built the same way the contract encodes
them (`tests/helpers/events.mjs`). No network or Docker is needed.
