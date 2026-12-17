# How this repo and the app API fit together

StellarIQ Give has two read paths for donation data. Today the app API in
[`stellariq-app`](https://github.com/StellarIQLabs/stellariq-app) reads
everything straight from the donations contract. This repo indexes the same
contract into Postgres so history can be served without scanning the chain.
This page shows what comes from where today and what is planned.

## Today

```
donor wallet ──signs──► donations contract (Soroban)
                              │            │
              simulated reads │            │ events (getEvents)
                              ▼            ▼
                 app API (stellariq-app)   indexer (this repo) ──► Postgres
                              │                                    (not served yet)
                              ▼
                           web app
```

The app API (`apps/api/src/services/donations.ts` in `stellariq-app`)
simulates read-only contract calls against Soroban RPC and caches the results
briefly. It does not read this repo's database yet.

| App API endpoint | Contract calls | Notes |
| --- | --- | --- |
| `GET /v1/campaigns` | `campaign_count`, then `get_campaign` for each id | every campaign, newest first |
| `GET /v1/campaigns/{id}` | `get_campaign` | |
| `GET /v1/campaigns/{id}/donations` | `receipt_count`, then `get_receipt` walking back from the latest | filtered by campaign after reading |
| `GET /v1/donations` | `receipt_count`, then `get_receipt` | latest receipts across campaigns |
| `GET /v1/receipts/{id}` | `get_receipt` | |
| `GET /v1/donations/stats` | `get_campaign` for every campaign | totals summed in the API |
| `GET /ready` | a contract read | 503 when RPC is down |

### Limits of reading the contract

- **History is capped.** Receipts are read one by one in batches of 10, and a
  request stops after about the latest 100 receipts. Older donations, and
  campaign donations hidden behind newer receipts for other campaigns, are not
  returned (stellariq-app #5).
- **No donor view.** The contract has no index by donor, so "all donations by
  this address" cannot be answered without reading every receipt.
- **Cost grows with data.** Listing campaigns and stats make one RPC
  simulation per campaign.

## What this repo stores

The indexer follows the contract's events (see [`indexing.md`](indexing.md))
and writes:

| Table | Filled from | Useful for |
| --- | --- | --- |
| `campaigns` | `campaign_created`, `campaign_closed`, the running total in `donation_made`, or `get_campaign` when the creation event is older than the RPC window | campaign lists and totals without one RPC call per campaign |
| `donations` | `donation_made`: receipt id, campaign, donor, amount, ledger, tx hash, total after the donation, ledger close time | full history per campaign and per donor |
| `indexer_state` | the indexer's cursor | resuming without gaps or double counting |

New donations are also published on the Redis channel
`stellariq:donations-live` once they are committed.

## Planned: history endpoints (#17)

Issue [#17](https://github.com/StellarIQLabs/stellariq-data/issues/17) adds
`apps/history-api`, a small read-only `node:http` service over these tables:

| Endpoint | Reads | Replaces |
| --- | --- | --- |
| `GET /v1/campaigns/:id/donations?page&limit` | `donations` by `campaign_id`, newest first | the capped receipt walk in the app API |
| `GET /v1/donors/:address/donations?page&limit` | `donations` by `donor`, newest first | nothing today: new |
| `GET /health` | database connectivity | |

Responses are `{ data, page, limit, total }`, with amounts as decimal strings
(7 decimals) to match the app API.

## Who reads what once #17 lands

| Data | Source of truth | Served by |
| --- | --- | --- |
| A single campaign or receipt, current state | contract | app API (live read) |
| Campaign donation history, paginated | this repo's `donations` table | history API, called by the app API or the web app |
| A donor's donations | this repo's `donations` table | history API |
| Live donation feed | `stellariq:donations-live` | consumers of the channel |

The contract remains the source of truth. The database is a rebuildable index
of public chain data: if it is lost, the indexer and
[`scripts/backfill.mjs`](../scripts/backfill.mjs) can fill it again, within
the RPC retention window described in [`indexing.md`](indexing.md).
