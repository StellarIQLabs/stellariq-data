# Common SQL queries

These examples target PostgreSQL and use numbered parameters where a value should
be supplied by the caller. Run them with a read-only reporting role in production.
Amounts are stored in stroops: divide by (10^7) for XLM.

## Campaigns currently open

```sql
SELECT id, creator, beneficiary, goal, raised, deadline
FROM campaigns
WHERE open = TRUE
ORDER BY deadline ASC;
```

## Campaign progress

```sql
SELECT
  id,
  goal,
  raised,
  ROUND(100 * raised / NULLIF(goal, 0), 2) AS percent_raised
FROM campaigns
WHERE id = $1;
```

## Top campaigns by amount raised

```sql
SELECT id, beneficiary, raised, goal
FROM campaigns
ORDER BY raised DESC
LIMIT $1;
```

## Donations for one campaign

```sql
SELECT receipt_id, donor, amount, ledger, tx_hash, ledger_closed_at
FROM donations
WHERE campaign_id = $1
ORDER BY receipt_id ASC;
```

## Unique donors per campaign

```sql
SELECT campaign_id, COUNT(DISTINCT donor) AS unique_donors, COUNT(*) AS donations
FROM donations
GROUP BY campaign_id
ORDER BY unique_donors DESC, donations DESC;
```

## Daily donation totals

```sql
SELECT
  DATE_TRUNC('day', ledger_closed_at) AS day,
  COUNT(*) AS donation_count,
  SUM(amount) AS amount_stroops,
  SUM(amount) / 10000000.0 AS amount_xlm
FROM donations
WHERE ledger_closed_at >= $1
  AND ledger_closed_at < $2
GROUP BY 1
ORDER BY 1;
```

## Latest indexed position

```sql
SELECT contract_id, cursor, last_ledger, updated_at
FROM indexer_state
ORDER BY updated_at DESC;
```

## Rows recovered without creation events

```sql
SELECT id, contract_id, creator, beneficiary, created_ledger
FROM campaigns
WHERE created_ledger = 0
ORDER BY id;
```

## Receipts for a donor

```sql
SELECT d.receipt_id, d.campaign_id, d.amount, d.ledger, d.tx_hash
FROM donations AS d
WHERE d.donor = $1
ORDER BY d.ledger DESC, d.receipt_id DESC;
```

Do not update indexed tables manually to “fix” totals. Use the indexer or a
reviewed backfill so replay and cursor semantics remain intact.
