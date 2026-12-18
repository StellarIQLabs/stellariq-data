# Getting started: zero to indexed data

This tutorial runs the indexer locally against Stellar testnet and a local
Postgres database. It uses the default donations contract configured in
`.env.example`.

## Prerequisites

Install Node.js 20 or newer, npm, and Docker with Compose. The testnet RPC
does not require a wallet or a secret key.

## 1. Install the workspace

```bash
git clone https://github.com/StellarIQLabs/stellariq-data.git
cd stellariq-data
npm ci
cp .env.example .env
```

Review `.env` before starting. The default values target Stellar testnet:

- `DATABASE_URL` points to the Postgres container.
- `REDIS_URL` points to the Redis container.
- `STELLAR_RPC_URL`, `HORIZON_URL`, and `NETWORK_PASSPHRASE` identify testnet.
- `DONATIONS_CONTRACT_ID` selects the contract to index.
- `INDEXER_START_LEDGER` is used only when no cursor exists.

Do not put wallet secrets in this repository or in `.env`.

## 2. Start the dependencies

```bash
docker compose up -d postgres redis
```

Check that the containers are ready before starting the indexer:

```bash
docker compose ps
```

## 3. Build and run the indexer

```bash
npm run build
node dist/apps/indexer/src/index.js
```

On startup the indexer applies pending SQL migrations, creates the database
connection, and begins polling the configured contract. Leave this process
running while it follows new events. Stop it with Ctrl-C; SIGINT and SIGTERM
close the database connection cleanly.

## 4. Verify that rows are populated

Connect to Postgres using the credentials in `.env`:

```bash
docker compose exec postgres psql -U stellariq -d stellariq
```

Then inspect the indexed tables:

```sql
SELECT id, contract_id, title, open, raised
FROM campaigns
ORDER BY id;

SELECT receipt_id, campaign_id, donor, amount, tx_hash
FROM donations
ORDER BY id;
```

The `indexer_state` table shows the saved cursor and last processed ledger:

```sql
SELECT * FROM indexer_state;
```

An empty result can be normal when the selected contract has no events in the
RPC window. Confirm the contract ID and RPC health before changing the start
ledger.

## 5. Run a bounded backfill

The public RPC keeps only a recent event window. Query its health first, then
backfill a range inside that window:

```bash
npm run build
node scripts/backfill.mjs <fromLedger> <toLedger>
```

Backfill is additive and does not move the live indexer's cursor. Re-running a
range is safe because donation receipts are unique.

## 6. Stop and clean up

Stop the services when finished:

```bash
docker compose down
```

To remove the local database volume and start over, use
`docker compose down -v`. This deletes only local development data.

## Troubleshooting

- **Connection refused:** run `docker compose ps` and inspect
  `docker compose logs postgres`.
- **Cursor or range is too old:** choose a range newer than
  `getHealth.oldestLedger`; public RPC retention is limited.
- **No rows:** verify `DONATIONS_CONTRACT_ID`, the network passphrase, and
  that the contract has emitted events.
- **Schema errors:** stop the indexer, run `npm run build`, and start it again
  so the migration runner can apply pending files.

For the event pipeline and its guarantees, see [indexing.md](indexing.md).
