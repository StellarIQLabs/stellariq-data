# Indexer batch transaction

Each RPC page is applied as one database transaction. This keeps the event rows
and the resume cursor consistent when the process stops unexpectedly.

```mermaid
sequenceDiagram
  participant RPC as Soroban RPC
  participant I as DonationsIndexer
  participant S as DonationStore
  participant DB as Postgres
  RPC->>I: getEvents(cursor, limit)
  I->>I: normalize, decode, recover missing campaigns
  I->>S: applyBatch(results, seeded, cursor)
  S->>DB: BEGIN
  S->>DB: INSERT/UPDATE campaign and donation rows
  S->>DB: UPSERT indexer_state cursor
  DB-->>S: COMMIT
  S-->>I: ApplyStats
  I-->>RPC: next poll uses committed cursor
```

## Commit boundary

Within `DonationStore.applyBatch`:

1. Missing campaigns are inserted from contract state with
   `created_ledger = 0`.
2. `campaign_created`, `donation_made`, `campaign_closed`, `goal_reached`, and
   token allowlist results are applied in event order.
3. Donation inserts use `ON CONFLICT DO NOTHING`; campaign totals use the
   contract's running value.
4. The `indexer_state` row is inserted or updated with the page cursor and
   last ledger.
5. Postgres commits the complete page.

Live donation notifications are published only after commit. A publish failure
therefore cannot roll back indexed rows.

## Failure and replay behaviour

If the process exits before commit, the rows and cursor are both rolled back.
The next run reads the same page again. If it exits after commit, the saved
cursor resumes from that page. Replayed events are harmless because row writes
are idempotent.

The transaction does not make the external RPC call atomic with Postgres. An RPC
request can be repeated, which is expected; the database commit is the source of
truth for whether a page was applied.
