# Data model and event flow

The indexer converts Soroban contract events into queryable Postgres rows. The
cursor is advanced only in the same transaction as the page's row changes.

```mermaid
flowchart LR
  RPC["Soroban RPC\ngetEvents pages"] --> XDR["XDR normalizer\napps/indexer/src/xdr.ts"]
  XDR --> DEC["DonationsDecoder\npackages/protocols"]
  DEC --> STORE["DonationStore\napps/indexer/src/store.ts"]
  STORE --> DB["Postgres"]
  DB --> C["campaigns"]
  DB --> D["donations"]
  DB --> S["indexer_state"]
  S --> RPC
```

## Event-to-row mapping

| Contract event | Normalized result | Database effect |
| --- | --- | --- |
| `campaign_created` | `CampaignCreatedRecord` | Inserts one `campaigns` row |
| `donation_made` | `DonationRecord` | Inserts one `donations` row and raises the campaign total |
| `campaign_closed` | `CampaignClosedRecord` | Marks the campaign closed, updates its raised total, and records the closing ledger and time |
| `goal_reached` | `GoalReachedRecord` | Records the first ledger and time when the campaign reached its goal |
| `token_allowed` / `token_disallowed` | `TokenAllowlistRecord` | Inserts an idempotent allowlist audit row in `token_events` |
| Unknown, malformed, or unsupported version | `ignored` | No row is written; the reason is logged in the sync result |

## Tables

### `campaigns`

One row per campaign known to the configured donations contract.

- `id` is the contract campaign id and the primary key.
- `contract_id` prevents ambiguity when the same database is used for more than
  one contract deployment.
- `goal` and `raised` are integer stroops stored as numeric values.
- `donor_count` counts distinct donor addresses; `donation_count` counts indexed receipts.
- `open` is set to `false` by `campaign_closed`.
- `closed_ledger` and `closed_at` record the first indexed close event; replayed
  close events do not overwrite those values.
- `goal_reached_ledger` and `goal_reached_at` record the first indexed
  `goal_reached` event; replayed events do not overwrite those values.
- `created_ledger = 0` means the campaign was recovered from contract state
  because its creation event was outside the RPC retention window.

### `donations`

One row per donation receipt.

- `id` is `<contract id>:<receipt id>` and is the primary key.
- `receipt_id` and `campaign_id` identify the contract receipt and campaign.
- `amount` and `raised_after` are integer stroops; divide by (10^7) only
  when presenting XLM to a user.
- `ledger_closed_at` is the close time supplied by the RPC event, when present.
- Replays are safe because inserts use `ON CONFLICT DO NOTHING`.

### `token_events`

One row per token allowlist change. The action records whether the token was
allowed or disallowed; the composite primary key makes replay idempotent.

### `indexer_state`

One row per indexed contract.

- `contract_id` is the primary key.
- `cursor` is the Soroban RPC continuation cursor.
- `last_ledger` is the highest ledger committed with that cursor.
- The row is updated in the same transaction as the event rows, so a crash
  before commit causes the page to be read again.

## Consistency and replay

A page is applied in this order:

1. Recover campaigns missing from the event-retention window.
2. Insert campaign and donation rows idempotently.
3. Update campaign totals and increment counts only for newly inserted receipts.
4. Save the RPC cursor and last ledger.
5. Publish live donation notifications after the database transaction commits.

If the process stops before step 4, the page is replayed. Existing rows are
ignored and the running total is not double-counted.
