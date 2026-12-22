# stellariq-data

[![CI](https://github.com/StellarIQLabs/stellariq-data/actions/workflows/ci.yml/badge.svg)](https://github.com/StellarIQLabs/stellariq-data/actions/workflows/ci.yml)
[![Secret scan](https://github.com/StellarIQLabs/stellariq-data/actions/workflows/gitleaks.yml/badge.svg)](https://github.com/StellarIQLabs/stellariq-data/actions/workflows/gitleaks.yml)
[![Labeler](https://github.com/StellarIQLabs/stellariq-data/actions/workflows/labeler.yml/badge.svg)](https://github.com/StellarIQLabs/stellariq-data/actions/workflows/labeler.yml)
[![Stale](https://github.com/StellarIQLabs/stellariq-data/actions/workflows/stale.yml/badge.svg)](https://github.com/StellarIQLabs/stellariq-data/actions/workflows/stale.yml)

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
├── docs/                # indexing, app API, env examples, privacy, FAQ
├── tests/               # unit and integration suites (node:test, PGlite)
└── docker-compose.yml   # postgres, redis and the indexer for local dev
```

## Events handled

| Event | Stored as |
| --- | --- |
| `campaign_created` | a `campaigns` row |
| `donation_made` | a `donations` row keyed by receipt id, and the campaign's `raised` |
| `campaign_closed` | `campaigns.open = false`, with closing ledger and time recorded |
| `goal_reached` | the campaign's first goal-reaching ledger and time |
| `token_allowed` / `token_disallowed` | a replay-safe audit row in `token_events` |

The event layout is documented in
[`stellariq-contract/docs/events.md`](https://github.com/StellarIQLabs/stellariq-contract/blob/main/docs/events.md).

## Quickstart

```bash
npm run setup
npm run lint && npm run typecheck && npm test
docker compose up -d redis
```

`docker compose up` starts Postgres and Redis. The indexer sits behind the
`app` profile, so `docker compose --profile app up` starts all three and waits
for Postgres and Redis to be healthy before the indexer starts.

`npm run setup` copies `.env.example` to `.env` if it is missing, installs the
workspace, starts Postgres and applies the database migrations. It is safe to
run more than once.

## Environment

| Variable | Default | Purpose |
| --- | --- | --- |
| `DATABASE_URL` | `postgres://stellariq:stellariq@localhost:5432/stellariq` | Postgres |
| `REDIS_URL` | `redis://localhost:6379` | cache and pub/sub helpers in `packages/core` |
| `STELLAR_RPC_URL` | `https://soroban-testnet.stellar.org` | Soroban RPC |
| `STELLAR_RPC_FALLBACK_URL` | — | Optional Soroban RPC endpoint used if the primary fails |
| `HORIZON_URL` | `https://horizon-testnet.stellar.org` | Horizon |
| `NETWORK_PASSPHRASE` | `Test SDF Network ; September 2015` | network identity |
| `DONATIONS_CONTRACT_ID` | testnet deployment | contract to index |
| `INDEXER_START_LEDGER` | oldest ledger RPC keeps | first ledger when there is no saved cursor |
| `INDEXER_START_DATE` | — | ISO-8601 date alternative to `INDEXER_START_LEDGER` |
| `INDEXER_POLL_MS` | `5000` | wait between polls once caught up |
| `INDEXER_PORT` | `4101` | indexer port |

Annotated examples for local, testnet and production:
[`docs/env-examples.md`](docs/env-examples.md).
Defaults, accepted values, and effects for every setting:
[`docs/configuration.md`](docs/configuration.md).

## Scripts

| Script | What it does |
| --- | --- |
| `npm run build` | compile to `dist/` |
| `npm run dev` | rebuild with `tsc --watch` and restart the indexer with `node --watch` |
| `npm run typecheck` | `tsc --noEmit` over the workspace |
| `npm run lint` | ESLint |
| `npm run check:schema` | build, then compare migrated PGlite tables and columns with Drizzle models |
| `npm run setup` | copy `.env.example` to `.env` if missing, install, start Postgres and run migrations |
| `npm test` | build, check schema drift, then run `tests/**/*.test.mjs` (see [Testing](#testing)) |

## Testing

`npm test` compiles the TypeScript to `dist/`, checks the migrated PGlite schema
against the Drizzle models, then runs every
`tests/**/*.test.mjs` file with the built-in `node:test` runner. Tests import
the compiled code from `dist/`, so always go through `npm test` (or run
`npm run build` first). No network, Postgres, Redis or Docker is needed.

| Kind | Where | What it covers |
| --- | --- | --- |
| Unit | `tests/unit/` | pure pieces: the donations decoder, XDR to native values, the migration runner, the in-memory pub/sub channel |
| Integration | `tests/integration/` | the whole path, RPC page → decoder → store → Postgres, including resume, replays, gaps and the live channel |

Integration tests use two stand-ins for the outside world:

- **Postgres: [PGlite](https://pglite.dev)**, a real Postgres compiled to
  WebAssembly that runs in the test process. Each test gets a fresh, empty
  database and the real SQL migrations.
- **RPC: a scripted client.** `ScriptedRpc` in
  `tests/integration/indexer.test.mjs` returns a fixed list of `getEvents`
  pages (or errors) in order and records each query, so tests can assert on
  cursors and retries.

### Helpers (`tests/helpers/`)

| File | Gives you |
| --- | --- |
| `pglite.mjs` | `createTestDb()`, returning `{ client, close }`. `client` has the same `SqlClient` interface (`query`, `exec`, `transaction`) the indexer uses in production. |
| `events.mjs` | Builders for RPC-shaped events with the exact XDR layout the contract publishes: `campaignCreated`, `donationMade`, `campaignClosed`, `goalReached`, plus `CONTRACT`, `TOKEN` and random `CREATOR`, `CHARITY`, `DONOR_A`, `DONOR_B` addresses. |

### Writing an integration test

```js
import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { runMigrations } from "../../dist/database/migrate.js";
import { DonationsIndexer } from "../../dist/apps/indexer/src/donations-indexer.js";
import { DonationStore } from "../../dist/apps/indexer/src/store.js";
import { createTestDb } from "../helpers/pglite.mjs";
import { CONTRACT, DONOR_A, campaignCreated, donationMade } from "../helpers/events.mjs";

// One page of events, then nothing. Copy ScriptedRpc from indexer.test.mjs
// when you need several pages, errors or recorded queries.
const rpc = (events) => {
  const pages = [{ events, cursor: "c1", latestLedger: 500, oldestLedger: 100 }];
  return {
    getHealth: async () => ({ status: "healthy", oldestLedger: 100, latestLedger: 500 }),
    getEvents: async () => pages.shift() ?? { events: [], cursor: "end", latestLedger: 500, oldestLedger: 100 },
  };
};

describe("my feature", () => {
  let db;
  beforeEach(async () => {
    db = await createTestDb();
    await runMigrations(db.client);
  });
  afterEach(() => db.close());

  it("stores a donation", async () => {
    const indexer = new DonationsIndexer(
      rpc([campaignCreated(110, 1), donationMade(120, 1, DONOR_A, 1, 5_0000000n, 5_0000000n)]),
      new DonationStore(db.client),
      { getCampaign: async () => null },
      { contractId: CONTRACT },
    );
    await indexer.syncOnce();
    const rows = await db.client.query("SELECT donor FROM donations");
    assert.deepEqual(rows.map((r) => r.donor), [DONOR_A]);
  });
});
```

Tips:

- Save the file as `tests/integration/<name>.test.mjs`. `npm test` finds it
  without any registration.
- Amounts are in stroops as `bigint` (`5_0000000n` is 5 XLM).
- Use ledgers inside the scripted RPC window (100 to 500 above), and give each
  event a higher ledger than the one before.
- Schema changes: see the migration rules in [CONTRIBUTING.md](CONTRIBUTING.md#database-migrations).

## Running the indexer

```bash
npm run build
node dist/apps/indexer/src/index.js     # migrates, then follows the contract
node scripts/backfill.mjs <from> <to>   # re-read a ledger range
npm run dev                             # rebuild and restart the indexer on changes
```

### Docker image

The indexer image runs as the non-root user `stellariq` (uid 10001) and works
with a read-only root filesystem. `DATABASE_URL` must point at a reachable
Postgres:

```bash
docker build -f apps/indexer/Dockerfile -t stellariq-indexer .
docker run --read-only --tmpfs /tmp --env-file .env stellariq-indexer
```

How it works, what it guarantees and its limits:
[`docs/indexing.md`](docs/indexing.md). Common operator questions:
[`docs/faq.md`](docs/faq.md). For symptoms and fixes, see
[`docs/troubleshooting.md`](docs/troubleshooting.md).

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


## Indexer operator guides

- [Batch transaction diagram](docs/indexer-batch-transaction.md)
- [Campaign raised totals](docs/campaign-raised-total.md)
- [RPC retention window](docs/rpc-retention.md)
- [Live donation pub/sub](docs/donations-pubsub.md)
