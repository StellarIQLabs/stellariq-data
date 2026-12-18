# RPC event retention window

Public Soroban RPC endpoints retain only a rolling window of event history. This
repository treats the value returned by `getHealth.oldestLedger` as the lower
bound of what can currently be queried. The exact number of days can vary by
provider, so operators should monitor the ledger range rather than rely on a
fixed duration.

## Normal startup

When no cursor exists, the indexer starts at the later of:

- `INDEXER_START_LEDGER`, when configured; and
- the RPC's current `oldestLedger`.

This prevents a request for history the provider no longer serves.

## Cursor rejected

When a saved cursor falls outside the provider's window, the indexer:

1. reads `oldestLedger` from RPC health;
2. logs a warning containing `possible gap`;
3. restarts from that oldest retained ledger;
4. continues indexing from the new cursor.

Events between the old cursor and the new oldest ledger cannot be reconstructed
from that RPC endpoint. The next available donation event still carries a
running campaign total, so campaign totals can catch up, but individual donation
rows in the missing range remain unavailable.

## Operator procedure

- Alert on `possible gap` warnings and stalled cursor movement.
- Record the old cursor and the provider's oldest ledger.
- Check whether another archive-capable RPC or event export covers the missing range.
- If it does, run `node scripts/backfill.mjs <fromLedger> <toLedger>` against
  that range and verify row counts.
- If no source covers it, document the gap; do not manually fabricate donation
  rows or move `indexer_state` backward.
- Keep the indexer running after recovery so the current cursor is saved.

A backfill does not move the live cursor. Its range must still be available from
the RPC used for the backfill.
