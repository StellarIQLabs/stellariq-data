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
| Campaign and donation tables | `packages/models/src/donations.ts`, `database/migrations/` |
| Indexer: events to Postgres | `apps/indexer/src`, see [`docs/indexing.md`](docs/indexing.md) |
| Donations contract (testnet) | [`CBCHKIDR...F2KX`](https://stellar.expert/explorer/testnet/contract/CBCHKIDRFJ4KO2DGJEP75NJPYN65YVD6QOVVHC5IU7PRTHGHW75OF2KX) |

## Contract followed by default

`DONATIONS_CONTRACT_ID` in `.env.example` points at the donations contract on
testnet. To follow another deployment, change that variable, together with the
network settings if it is on another network.

| Field | Value |
| --- | --- |
| Contract | `donations` 0.1.0 from [`stellariq-contract`](https://github.com/StellarIQLabs/stellariq-contract) |
| Contract id | `CBCHKIDRFJ4KO2DGJEP75NJPYN65YVD6QOVVHC5IU7PRTHGHW75OF2KX` |
| Network | Stellar testnet (`Test SDF Network ; September 2015`) |
| Deployed | 2026-10-08 |
| Accepted token | native XLM (SAC `CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC`) |
| Deployment record | [`docs/testnet-deployment.md`](https://github.com/StellarIQLabs/stellariq-contract/blob/main/docs/testnet-deployment.md), machine readable: [`deployments/testnet-donations.json`](https://github.com/StellarIQLabs/stellariq-contract/blob/main/deployments/testnet-donations.json) |
| Explorer | [stellar.expert](https://stellar.expert/explorer/testnet/contract/CBCHKIDRFJ4KO2DGJEP75NJPYN65YVD6QOVVHC5IU7PRTHGHW75OF2KX) |

When the contract is redeployed it gets a new id. Update `.env.example` and
this table together, and start the indexer on a fresh database so rows from
the old contract are not mixed with the new one.

## Layout

```
stellariq-data/
├── apps/indexer/        # RPC client, XDR decoding, store, indexer loop
├── packages/
│   ├── core/            # config, logger, Redis queue and cache helpers
│   ├── models/          # campaigns and donations tables (Drizzle)
│   └── protocols/       # RawEvent type and the donations decoder
├── database/            # Postgres client and SQL migrations
├── scripts/             # backfill.mjs
├── docs/                # indexing, app API, env examples, privacy
├── tests/               # unit and integration suites (node:test, PGlite)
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
| `REDIS_URL` | `redis://localhost:6379` | cache and pub/sub helpers in `packages/core` |
| `STELLAR_RPC_URL` | `https://soroban-testnet.stellar.org` | Soroban RPC |
| `HORIZON_URL` | `https://horizon-testnet.stellar.org` | Horizon |
| `NETWORK_PASSPHRASE` | `Test SDF Network ; September 2015` | network identity |
| `DONATIONS_CONTRACT_ID` | testnet deployment | contract to index |
| `INDEXER_START_LEDGER` | oldest ledger RPC keeps | first ledger when there is no saved cursor |
| `INDEXER_POLL_MS` | `5000` | wait between polls once caught up |
| `INDEXER_PORT` | `4101` | indexer port |

Annotated examples for local, testnet and production:
[`docs/env-examples.md`](docs/env-examples.md).

## Scripts

| Script | What it does |
| --- | --- |
| `npm run build` | compile to `dist/` |
| `npm run typecheck` | `tsc --noEmit` over the workspace |
| `npm run lint` | ESLint |
| `npm test` | build, then run `tests/**/*.test.mjs` with `node --test` |

## Running the indexer

```bash
npm run build
node dist/apps/indexer/src/index.js     # migrates, then follows the contract
node scripts/backfill.mjs <from> <to>   # re-read a ledger range
```

How it works, what it guarantees and its limits:
[`docs/indexing.md`](docs/indexing.md).

## How this fits with the app API

The app API in `stellariq-app` reads the contract directly today. What it reads,
what it will read from this database and the planned history endpoints (#17):
[`docs/app-api.md`](docs/app-api.md).

## Data retention and privacy

What is stored, that it is all public chain data, and how to remove a
database: [`docs/privacy.md`](docs/privacy.md).

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md), including the one-line changelog entry
every pull request needs.

## License

See [LICENSE](LICENSE).
