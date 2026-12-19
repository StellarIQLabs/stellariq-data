# Production deployment guide

This guide deploys the indexer as a long-running service against managed Postgres,
managed Redis, and a Stellar RPC provider. The repository's Docker Compose file is
intended for local development; production credentials and persistent services
should be provisioned separately.

## 1. Provision dependencies

Create:

- a PostgreSQL database with automated backups, TLS, and a restricted application user;
- a Redis instance with TLS and authentication if live donation notifications are used;
- a Soroban RPC endpoint and, if required by the surrounding application, a Horizon endpoint;
- a host, container platform, or Kubernetes workload with outbound access to those services.

Keep Postgres and Redis private. Allow the indexer host to connect only to the required
ports. Do not expose the database, Redis, or the indexer process directly to the public
internet.

## 2. Build and configure

Use Node.js 20 or newer and install from the lockfile:

```bash
npm ci
npm run lint
npm run typecheck
npm run build
```

Create a secret-managed environment file. Required values are documented in
[`docs/configuration.md`](configuration.md):

```dotenv
DATABASE_URL=postgres://...
REDIS_URL=rediss://...
STELLAR_RPC_URL=https://soroban.example/rpc
HORIZON_URL=https://horizon.example
NETWORK_PASSPHRASE=...
DONATIONS_CONTRACT_ID=C...
INDEXER_POLL_MS=5000
INDEXER_PORT=4101
LOG_LEVEL=info
```

Use a contract id and network passphrase from the same Stellar network. Do not
copy `.env.example` into a production deployment unchanged.

## 3. Apply migrations

Run migrations using the same build artifact that will run the indexer:

```bash
node dist/database/migrate.js
```

The migration runner records applied filenames in `schema_migrations`. It is
safe to run at deploy time, but only one deployment should perform migrations
at a time. Verify the result before starting additional replicas.

## 4. Start one indexer

The indexer owns one cursor per contract. Start one active worker for a contract
unless you have designed an external lease or separate database for each worker:

```bash
node dist/apps/indexer/src/index.js
```

A container deployment can use `apps/indexer/Dockerfile`. Run it as a non-root
user, mount no writable application directory, and inject environment variables
through the platform's secret manager.

## 5. Verify startup

Confirm:

- the process logs the selected contract and network configuration;
- `schema_migrations` contains the expected migration files;
- `indexer_state` receives a cursor after the first successful page;
- `campaigns` and `donations` increase when new contract events arrive;
- Redis delivery failures do not roll back committed database rows.

Useful read-only checks are in [SQL queries](sql-queries.md).

## 6. Observe and alert

Collect structured process logs and alert on:

- repeated RPC failures or cursor rejection;
- a `possible gap` warning, which means the public RPC retention window was crossed;
- no cursor movement while new chain ledgers are available;
- database connection errors or migration failures;
- Redis publish errors;
- disk, memory, and connection-pool exhaustion.

The public RPC keeps only a limited event window. If the indexer is down beyond
that window, follow the recovery procedure in [indexing](indexing.md#retention-limits)
and run a bounded backfill where the required events are still available.

## 7. Deploy updates

1. Build and run `npm test` in CI.
2. Build the new image or artifact.
3. Apply migrations once.
4. Stop or drain the old worker, then start the new worker.
5. Confirm the saved cursor is advancing and no duplicate rows were created.
6. Keep the previous image available for rollback.

Never delete `indexer_state` during a normal deploy. Deleting it causes a replay
from the configured starting ledger and may create an avoidable retention gap.

## Backup and recovery

Back up Postgres, especially `campaigns`, `donations`, and `indexer_state`.
Redis is a delivery/cache dependency and is not the source of truth. Restore the
database first, verify the cursor, then restart the indexer. If the cursor is no
longer accepted by the RPC, expect a gap and follow the retention guidance above.
