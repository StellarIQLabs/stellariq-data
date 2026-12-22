# Database schema reference

The indexer stores campaign and donation data in PostgreSQL. Migrations in
`database/migrations/` are the source of truth; this page is a human-readable
reference for operators and consumers.

## `campaigns`

| Column | Type | Meaning |
| --- | --- | --- |
| `id` | `bigint` | Campaign identifier from the contract (`u32`). |
| `contract_id` | `text` | Contract that owns the campaign. |
| `creator` | `text` | Stellar address that created the campaign. |
| `beneficiary` | `text` | Address receiving campaign funds. |
| `token` | `text` | Token contract/address used for donations. |
| `goal` | `numeric(38,0)` | Goal in the token's smallest unit. |
| `raised` | `numeric(38,0)` | Current total raised in the smallest unit. |
| `donor_count` | `bigint` | Number of distinct donors to the campaign. |
| `donation_count` | `bigint` | Number of indexed donation receipts. |
| `deadline` | `bigint` | Contract deadline value. |
| `open` | `boolean` | Whether the campaign accepts new donations. |
| `title` | `text` (nullable) | Campaign title read from the contract. |
| `description` | `text` (nullable) | Campaign description read from the contract. |
| `created_ledger` | `integer` | Ledger where the campaign was created. |
| `created_at` | `timestamptz` (nullable) | Close time of the ledger that created the campaign, when known. |
| `closed_ledger` | `integer` | Ledger where the campaign was closed, when known. |
| `closed_at` | `timestamptz` | Close time of the ledger that closed the campaign, when known. |
| `goal_reached_ledger` | `integer` | Ledger where the campaign first reached its goal, when known. |
| `goal_reached_at` | `timestamptz` | Close time of the ledger where the campaign first reached its goal, when known. |
| `updated_at` | `timestamptz` | Last database update time. |

## `donations`

| Column | Type | Meaning |
| --- | --- | --- |
| `id` | `text` | Stable event identifier. |
| `receipt_id` | `integer` | Contract receipt identifier. |
| `campaign_id` | `bigint` | Referenced campaign. |
| `donor` | `text` | Donor Stellar address. |
| `amount` | `numeric(38,0)` | Donation in the token's smallest unit. |
| `usd_value` | `numeric` (nullable) | Donation-time native-XLM USD value when a historical quote exists. |
| `price_source` | `text` (nullable) | Horizon provider, quote asset, aggregation timestamp and resolution. |
| `ledger` | `integer` | Ledger containing the donation event. |
| `tx_hash` | `text` | Transaction hash containing the event. |
| `raised_after` | `numeric(38,0)` | Campaign total immediately after this donation. |
| `occurred_at` | `timestamptz` | When the donation happened: close time of the event ledger. Use this for time-series charts. |
| `ledger_closed_at` | `timestamptz` (nullable) | Close time of the event ledger, when known. Same value as `occurred_at` for rows indexed after migration 0009. |
| `created_at` | `timestamptz` | Time the row was inserted. Not the time of the donation. |

`campaign_id` references `campaigns.id`. The `(campaign_id, receipt_id DESC)`
and `donor` indexes support campaign history and donor lookups; `tx_hash` is
indexed for transaction-level idempotency checks.

## `token_events`

| Column | Type | Meaning |
| --- | --- | --- |
| `token` | `text` | Token address whose allowlist status changed. |
| `action` | `text` | `allowed` or `disallowed`. |
| `ledger` | `integer` | Ledger containing the event. |
| `tx_hash` | `text` | Transaction hash containing the event. |

The `(ledger, tx_hash, token, action)` primary key prevents replayed events
from creating duplicate audit rows.

## `indexer_state`

| Column | Type | Meaning |
| --- | --- | --- |
| `contract_id` | `text` | Primary key for the indexed contract. |
| `cursor` | `text` | Last event cursor returned by the RPC. |
| `last_ledger` | `integer` | Highest processed ledger. |
| `updated_at` | `timestamptz` | Last checkpoint update time. |

The indexer updates this checkpoint after a page is applied. On restart it
resumes from the saved cursor instead of replaying the entire history.
