# Environment variable reference

`getConfig()` in `packages/core/src/config.ts` reads these variables at startup.
The defaults target the local Postgres and Redis services and the Stellar testnet.
Use [environment examples](env-examples.md) for complete local, hosted testnet,
and mainnet setups. Keep connection credentials and provider keys in your host's
secret store.

| Variable | Default | Allowed values | Effect | Example |
| --- | --- | --- | --- | --- |
| `DATABASE_URL` | `postgres://stellariq:stellariq@localhost:5432/stellariq` | Nonempty Postgres connection string accepted by `postgres` | Connects the indexer to Postgres; migrations run there at startup. | `postgres://stellariq:stellariq@localhost:5432/stellariq` |
| `REDIS_URL` | `redis://localhost:6379` | Nonempty Redis URL accepted by `ioredis` (`redis://` or `rediss://`) | Connects the live donation publisher to Redis. | `redis://localhost:6379` |
| `STELLAR_RPC_URL` | `https://soroban-testnet.stellar.org` | Nonempty URL of a Stellar RPC endpoint | Supplies event pages, ledger health, and contract simulations. | `https://soroban-testnet.stellar.org` |
| `HORIZON_URL` | `https://horizon-testnet.stellar.org` | Nonempty Horizon URL | Supplies historical XLM/stablecoin trade aggregates when pricing is enabled. | `https://horizon-testnet.stellar.org` |
| `PRICE_QUOTE_ASSET` | Unset (pricing disabled) | USD stablecoin in `CODE:ISSUER` form on the configured network | Values native-XLM donations using historical Horizon trades; missing prices remain null. | `USDC:<testnet issuer>` |
| `NETWORK_PASSPHRASE` | `Test SDF Network ; September 2015` | Nonempty passphrase for the same network as the RPC and contract | Used to build transactions for read-only contract simulation. | `Test SDF Network ; September 2015` |
| `DONATIONS_CONTRACT_ID` | `CBCHKIDRFJ4KO2DGJEP75NJPYN65YVD6QOVVHC5IU7PRTHGHW75OF2KX` | Nonempty deployed donations contract ID (`C...`); the loader does not validate its format | Filters RPC events and reads campaign state for that contract. | `CBCHKIDRFJ4KO2DGJEP75NJPYN65YVD6QOVVHC5IU7PRTHGHW75OF2KX` |
| `INDEXER_START_LEDGER` | Unset; oldest ledger retained by RPC | Unset, empty, or a positive safe integer | Sets the first ledger only when there is no saved cursor. If it is older than the RPC window, the oldest retained ledger is used. | `123456` |
| `INDEXER_POLL_MS` | `5000` | Decimal integer from 1000 to 2147483647 milliseconds | Sets the delay between polls once caught up and the base for retry backoff. Invalid, empty, nonnumeric and out-of-range values fail startup. | `5000` |
| `INDEXER_PORT` | `4101` | Decimal integer port from 1 to 65535 | Port used by the indexer's `/health` and `/metrics` HTTP endpoints. | `4101` |
| `INDEXER_HEALTH_MAX_SYNC_AGE_SECONDS` | `120` | Unset, empty, or a positive safe integer | Makes `/health` return 503 when the last successful sync is older than this many seconds. | `120` |
| `LOG_LEVEL` | `info` | Any nonempty string; conventional values are `debug`, `info`, `warn`, `error` | Stored in the shared config; the current logger does not filter messages by this value. | `info` |

An explicitly empty value for a required setting fails startup. All numeric
settings use the same positive-integer parser; optional empty start-ledger and
health-age settings retain their documented defaults. Keep
`STELLAR_RPC_URL`, `HORIZON_URL`, `NETWORK_PASSPHRASE`, and
`DONATIONS_CONTRACT_ID` on the same Stellar network. A saved cursor takes
precedence over `INDEXER_START_LEDGER`; see [indexing](indexing.md#guarantees).

See [historical prices](historical-prices.md) for quote selection, null semantics and price backfill.
