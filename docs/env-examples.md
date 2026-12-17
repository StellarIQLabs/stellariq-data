# Environment examples

Annotated `.env` examples for local development, testnet and production.
[`.env.example`](../.env.example) holds the local defaults. Copy it to `.env`
and change only what differs for your environment.

> Every value below is a placeholder or a public endpoint. Never commit a real
> `.env` file: `.env` and `.env.local` are in `.gitignore`. Keep production
> credentials in your host's secret store (Render, Railway, Docker secrets and
> so on), not in the repository.

| Variable | Secret? | Notes |
| --- | --- | --- |
| `DATABASE_URL` | yes, outside local | contains the database password |
| `REDIS_URL` | yes, outside local | may contain a password (`rediss://:password@host`) |
| `STELLAR_RPC_URL` | sometimes | some RPC providers put an API key in the URL |
| `HORIZON_URL` | no | |
| `NETWORK_PASSPHRASE` | no | must match the network the contract is on |
| `DONATIONS_CONTRACT_ID` | no | public contract address |
| `INDEXER_START_LEDGER` | no | |
| `INDEXER_POLL_MS` | no | |
| `INDEXER_PORT` | no | |

The indexer only reads the chain. It never signs transactions, so it needs no
secret key or seed phrase in any environment.

## Local

Postgres and Redis from `docker compose up -d postgres redis`, indexing the
testnet contract. This is the same as `.env.example`.

```dotenv
# Postgres from docker-compose.yml. Local-only credentials.
DATABASE_URL=postgres://stellariq:stellariq@localhost:5432/stellariq
# Redis from docker-compose.yml, no password.
REDIS_URL=redis://localhost:6379

# Public SDF testnet endpoints. Free, rate limited, about 7 days of events.
STELLAR_RPC_URL=https://soroban-testnet.stellar.org
HORIZON_URL=https://horizon-testnet.stellar.org
NETWORK_PASSPHRASE=Test SDF Network ; September 2015

# The testnet donations contract.
DONATIONS_CONTRACT_ID=CBCHKIDRFJ4KO2DGJEP75NJPYN65YVD6QOVVHC5IU7PRTHGHW75OF2KX

# Leave unset to start at the oldest ledger RPC still keeps.
# INDEXER_START_LEDGER=

# Poll every 5 s once caught up.
INDEXER_POLL_MS=5000
INDEXER_PORT=4101
```

When the indexer runs inside Docker Compose, use the service names instead of
`localhost`: `postgres://stellariq:stellariq@postgres:5432/stellariq` and
`redis://redis:6379`.

## Testnet (hosted)

A shared or deployed indexer for the testnet contract, with managed Postgres
and Redis.

```dotenv
# Managed Postgres. Require TLS. Set the real value in the host's secret store.
DATABASE_URL=postgres://<user>:<password>@<db-host>:5432/stellariq_testnet?sslmode=require
# Managed Redis over TLS (rediss://).
REDIS_URL=rediss://:<password>@<redis-host>:6379

# Public testnet RPC is fine here. Use a provider URL if you hit rate limits.
STELLAR_RPC_URL=https://soroban-testnet.stellar.org
HORIZON_URL=https://horizon-testnet.stellar.org
NETWORK_PASSPHRASE=Test SDF Network ; September 2015

DONATIONS_CONTRACT_ID=CBCHKIDRFJ4KO2DGJEP75NJPYN65YVD6QOVVHC5IU7PRTHGHW75OF2KX

# Optional: the contract's deployment ledger, if it is still inside the RPC
# window. Leave unset otherwise.
# INDEXER_START_LEDGER=<deployment ledger>

INDEXER_POLL_MS=5000
# Many hosts set PORT themselves. Match it if needed.
INDEXER_PORT=4101
```

Testnet is reset from time to time. After a reset the contract must be
redeployed, `DONATIONS_CONTRACT_ID` updated, and the testnet database dropped
and indexed again.

## Production (mainnet)

```dotenv
# Managed Postgres with TLS. Use a dedicated database and a least-privilege
# user. Never reuse the testnet database.
DATABASE_URL=postgres://<user>:<password>@<db-host>:5432/stellariq?sslmode=require
REDIS_URL=rediss://:<password>@<redis-host>:6379

# Mainnet Soroban RPC from a provider (or your own stellar-rpc node).
# If the provider puts an API key in the URL, treat this value as a secret.
STELLAR_RPC_URL=https://<mainnet-rpc-provider>/<api-key-if-any>
HORIZON_URL=https://horizon.stellar.org
NETWORK_PASSPHRASE=Public Global Stellar Network ; September 2015

# The mainnet donations contract (C...). Not deployed yet: set it once it is.
DONATIONS_CONTRACT_ID=<mainnet donations contract id>

# Set to the deployment ledger on the first run if the provider still has it,
# so no early donations are missed.
# INDEXER_START_LEDGER=<deployment ledger>

INDEXER_POLL_MS=5000
INDEXER_PORT=4101
```

Checklist before going live:

- `NETWORK_PASSPHRASE`, `STELLAR_RPC_URL`, `HORIZON_URL` and
  `DONATIONS_CONTRACT_ID` all point at the same network. A testnet contract id
  with mainnet endpoints finds no events.
- The RPC provider's event retention is long enough for your downtime budget.
  See [Retention limits](indexing.md#retention-limits).
- Database and Redis connections use TLS (`sslmode=require`, `rediss://`).
- Secrets live in the host's secret store, not in files in the image or repo.
