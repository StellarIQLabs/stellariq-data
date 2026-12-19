# Why campaign `raised` uses `GREATEST`

The donations contract includes the campaign's running `raised` total in each
donation event. The indexer stores the greatest total observed:

```sql
UPDATE campaigns
SET raised = GREATEST(raised, $2::numeric), updated_at = NOW()
WHERE id = $1;
```

It does not sum donation rows.

## Why a sum is unsafe

An indexer may read the same event more than once:

- a page can be replayed after a crash;
- an RPC cursor can be retried;
- a bounded backfill can overlap the live cursor;
- a donation can already exist while a later page is reprocessed.

Summing each replay would inflate the campaign total. Donation inserts are
idempotent, but a separate sum update could still count the same event twice.

The contract's running total is authoritative. Taking the maximum is monotonic,
safe under replay, and also repairs a campaign total after a recovered or
previously missing page is seen. A smaller value is never allowed to overwrite a
larger committed value.

## Important limitation

`GREATEST` protects against duplicate and out-of-order observations; it does
not invent events that the RPC has permanently discarded. If the indexer was
offline beyond the RPC retention window, follow the retention and backfill
guidance in [indexing](indexing.md#retention-limits).
