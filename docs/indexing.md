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

## Read only database role

Migration `0003_campaign_id_range_and_reader_role.sql` creates the
`stellariq_reader` NOLOGIN role and grants it `USAGE` on `public` plus `SELECT`
on `campaigns` and `donations`. Provision a separate login for the history API,
then grant it membership with `GRANT stellariq_reader TO <history_api_login>`.
The role cannot write donation data. Campaign ids use `BIGINT` so the database
can store every id in the contract's `u32` range.

## Exporting donations

Build the project, then redirect the export to a CSV file:

```bash
npm run build
node scripts/export-donations.mjs <campaign-id> > donations.csv
```

The CSV contains `receipt_id`, `ledger_time` (the ledger close timestamp, when
available), `donor`, `amount_xlm`, and `tx_hash`. Amounts are formatted from
stroops using integer arithmetic and always include seven decimal places.
Memos are not stored by the indexer, so the export contains no memo field. The
command uses the configured `DATABASE_URL` and needs database `SELECT` access
to `donations`.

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

## Token allowlist events

`token_allowed` and `token_disallowed` are stored in `token_events` with the
token address, action, ledger, and transaction hash. Replays do not create
duplicate rows.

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


## Batch transaction diagram

A full RPC page follows this sequence:

\`\`\`mermaid
flowchart LR
  A["Read RPC page"] --> B["Decode events"]
  B --> C["Seed missing campaigns"]
  C --> D["BEGIN transaction"]
  D --> E["Insert rows and update totals"]
  E --> F["Save cursor"]
  F --> G["COMMIT"]
  G --> H["Publish live donations"]
\`\`\`

The cursor is saved only after the page's rows commit. If the process stops
before commit, both rows and cursor roll back and the page is replayed. Publishing
happens after commit, so a Redis failure cannot roll back indexed data. See
[the detailed transaction guide](indexer-batch-transaction.md).

## Why \`raised\` uses \`GREATEST\`

The contract includes a running campaign total in each donation event. The store
uses \`GREATEST(raised, event.raised)\` instead of adding the donation amount.

For example, if a campaign is at 300 XLM and a page containing a 50 XLM donation
is committed, the event reports 350 XLM and the row becomes 350 XLM. If a crash
causes that page to replay, the donation insert conflicts and the same event still
reports 350 XLM; summing would incorrectly produce 400 XLM. If an event is missed
because it fell outside RPC retention and a later event reports 500 XLM,
\`GREATEST\` safely advances the total to 500 XLM, but it cannot recreate the
individual missing donation row. See [the full explanation](campaign-raised-total.md).

## RPC retention window for operators

Check the provider's health response and record \`oldestLedger\`. The indexer uses
that value when starting without a cursor and logs \`possible gap\` if a saved
cursor is rejected. Downtime beyond the provider's rolling window means individual
events in the gap cannot be recovered from that endpoint.

If another archive-capable source covers the range, run:

\`\`\`bash
node scripts/backfill.mjs <fromLedger> <toLedger>
\`\`\`

A backfill does not move the live cursor. See [the operator retention guide](rpc-retention.md).

## Live donation pub/sub

After commit, new donations are published as JSON on
\`stellariq:donations-live\`. The payload is:

\`\`\`json
{"campaignId":1,"receiptId":42,"donor":"G...","amount":"300000000","txHash":"abc123..."}
\`\`\`

A minimal Node consumer using \`ioredis\`:

\`\`\`js
import Redis from "ioredis";

const subscriber = new Redis(process.env.REDIS_URL);
await subscriber.subscribe("stellariq:donations-live");
subscriber.on("message", (channel, raw) => {
  const donation = JSON.parse(raw);
  console.log(channel, donation);
});
\`\`\`

Pub/sub delivery is best effort and at-most-once. An offline consumer can miss
messages, so use Postgres as the source of truth or build a durable queue/outbox
when replayable delivery is required. See [payload details](donations-pubsub.md).
