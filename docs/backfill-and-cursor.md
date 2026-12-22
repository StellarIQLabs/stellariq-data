# Backfill and the live cursor

Backfill and live indexing read the same contract events but have different
responsibilities.

## Live indexing

The live loop calls `DonationsIndexer.syncOnce()`. It reads the saved cursor
from `indexer_state`, requests the next RPC page, decodes it, and asks
`DonationStore.applyBatch` to write the rows and the new cursor in one
transaction.

That transaction is the key relationship:

```
RPC page -> decode -> store rows + cursor -> commit
```

A successful live page advances the cursor. If the process crashes or the
transaction fails before commit, the cursor stays at the previous value and the
same page is read again. Receipt idempotency makes this replay safe.

## Backfill

The command re-reads an explicit inclusive ledger range:

```bash
npm run build
node scripts/backfill.mjs <fromLedger> <toLedger>
```

The indexer requests `endLedger = toLedger + 1`, filters the response back to
the inclusive upper bound, and continues through RPC pages. It calls
`applyBatch` without cursor metadata, so it inserts missing campaigns and
donations but does not update `indexer_state`.

Backfill is therefore safe to run while the live indexer is running. It should
not make the live process jump over pages or change its resume point.

## How they work together

Use the saved cursor for continuous operation and backfill only for a bounded
gap or repair. Both paths share decoding, campaign seeding, and store writes,
so they produce the same row shapes and idempotency behavior.

A typical recovery sequence is:

1. Check the RPC's `oldestLedger` and `latestLedger`.
2. Compare the missing range with the retention window.
3. Run backfill for the missing range if it is still retained.
4. Restart or leave the live indexer running; its cursor remains authoritative
   for normal progress.
5. Verify `campaigns`, `donations`, and `indexer_state`.

If the cursor is rejected because it has aged out, the live indexer restarts at
the RPC's oldest retained ledger and logs `possible gap`. Backfill cannot
recover ledgers that the RPC no longer serves; use another archival source if
those events are required.

## What backfill does not do

Backfill does not delete rows, rewrite the cursor, or publish duplicate live
donation messages for receipts already inserted. It is a repair/read-through
operation, not a second live indexing loop.

For retention details and seeded campaigns, see [indexing.md](indexing.md).

## Historical USD prices

To enrich existing native-XLM donation rows without replaying events or moving the cursor,
configure `PRICE_QUOTE_ASSET` and run `node scripts/backfill-prices.mjs` after building.
Only unpriced rows with a known ledger timestamp are considered; missing market data stays null.
See [historical prices](historical-prices.md) for selection rules and operational details.
