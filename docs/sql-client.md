# The `SqlClient` interface

`database/sql.ts` defines the database boundary used by the indexer and the
migration runner:

```ts
interface SqlClient {
  query<T = Record<string, unknown>>(text: string, params?: unknown[]): Promise<T[]>;
  exec(script: string): Promise<void>;
  transaction<T>(fn: (tx: SqlClient) => Promise<T>): Promise<T>;
}
```

## Why this interface exists

The production process uses postgres-js, while tests use PGlite. Both provide
Postgres semantics, but exposing either driver throughout the indexer would
couple application code to a specific runtime and make tests slower and harder
to control.

`SqlClient` keeps that choice at the boundary:

- `fromPostgresJs` adapts the production postgres-js client.
- PGlite test helpers provide the same three operations.
- `DonationStore`, `runMigrations`, and tests depend only on the interface.
- SQL remains explicit and parameterized instead of being hidden behind a
  second data-access abstraction.

This is dependency inversion in a small, testable form: the indexer depends on
what it needs from SQL, not on a concrete connection library.

## Operations

### `query`

Runs one parameterized statement and returns rows:

```ts
const rows = await sql.query<{ id: number }>(
  "SELECT id FROM campaigns WHERE contract_id = $1",
  [contractId],
);
```

Use parameters for values. Do not interpolate user input or event data into
SQL text.

### `exec`

Runs a script containing one or more statements and returns no rows. The
migration runner uses it for each migration file. It is intentionally separate
from `query` because migration scripts do not take parameters.

### `transaction`

Runs a callback with a transaction-scoped `SqlClient`. The store uses it to
keep the rows derived from one event page and the cursor update atomic:

```ts
await sql.transaction(async (tx) => {
  await tx.query("INSERT ...", params);
  await tx.query("UPDATE indexer_state ...", params);
});
```

If the callback rejects, the adapter rolls the transaction back. A crash before
commit therefore leaves the previous cursor in place, allowing the page to be
retried.

## Rules for callers

Keep SQL calls in the store or migration layer. Pass a `SqlClient` into new
components rather than importing postgres-js or PGlite there. Return narrow
types from queries and convert database-specific values at the boundary.

The interface is deliberately small. Add a method only when both production and
test adapters need the same capability and the transaction semantics are clear.
