# stellariq-data

Data layer for **StellarIQ Give**, transparent charity donations on Stellar.
It reads the events published by the
[donations contract](https://github.com/StellarIQLabs/stellariq-contract) and
stores campaigns and donation receipts in Postgres, so history, donor pages
and statistics can be served without scanning the chain.

**Live demo:** https://stellariq-web.vercel.app (testnet) | **API:** https://stellariq-api-p1hz.onrender.com/docs

| Piece | Where |
| --- | --- |
| Donation event decoder and per-campaign aggregation | `packages/protocols/src/donations.ts` |
| Campaign and donation tables | `packages/models/src/donations.ts`, `database/migrations/0001_donations.sql` |
| Ledger and event ingestion | `apps/indexer/src` |
| Donations contract (testnet) | [`CBCHKIDR...F2KX`](https://stellar.expert/explorer/testnet/contract/CBCHKIDRFJ4KO2DGJEP75NJPYN65YVD6QOVVHC5IU7PRTHGHW75OF2KX) |

## Layout

```
stellariq-data/
├── apps/indexer/        # RPC client, ledger poller, checkpoints, backfill
├── packages/
│   ├── core/            # config, logger, Redis queue and cache helpers
│   ├── models/          # campaigns and donations tables (Drizzle)
│   └── protocols/       # RawEvent type and the donations decoder
├── database/            # Postgres client and SQL migrations
├── scripts/             # backfill.mjs
├── tests/unit/          # node:test suites
└── docker-compose.yml   # postgres, redis and the indexer for local dev
```

## Events handled

| Event | Stored as |
| --- | --- |
| `campaign_created` | a `campaigns` row |
| `donation_made` | a `donations` row keyed by receipt id, and the campaign's `raised` |
| `campaign_closed` | `campaigns.open = false` |

The event layout is documented in
[`stellariq-contract/docs/events.md`](https://github.com/StellarIQLabs/stellariq-contract/blob/main/docs/events.md).

## Quickstart

```bash
cp .env.example .env
npm install
npm run lint && npm run typecheck && npm test
docker compose up -d postgres redis
```

## Environment

| Variable | Default | Purpose |
| --- | --- | --- |
| `DATABASE_URL` | `postgres://stellariq:stellariq@localhost:5432/stellariq` | Postgres |
| `REDIS_URL` | `redis://localhost:6379` | queues |
| `STELLAR_RPC_URL` | `https://soroban-testnet.stellar.org` | Soroban RPC |
| `HORIZON_URL` | `https://horizon-testnet.stellar.org` | Horizon |
| `NETWORK_PASSPHRASE` | `Test SDF Network ; September 2015` | network identity |
| `INDEXER_PORT` | `4101` | indexer port |

## Scripts

| Script | What it does |
| --- | --- |
| `npm run build` | compile to `dist/` |
| `npm run typecheck` | `tsc --noEmit` over the workspace |
| `npm run lint` | ESLint |
| `npm test` | build, then run `tests/**/*.test.mjs` with `node --test` |

## Status

The decoder, tables and migration are in place and tested. Connecting them to
the RPC poller so events land in Postgres is tracked in issues #1 to #4. Until
then the app API reads campaigns straight from the contract.

## License

See [LICENSE](LICENSE).
