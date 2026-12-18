# Adding support for a contract event

This repository treats the contract event schema as an external protocol. When the
contract adds an event, update the decoder and its tests together so an indexer
restart or replay produces the same result.

## 1. Confirm the contract schema

Read the contract's event documentation and record:

- the exact event name;
- the order and types of topic fields;
- the data-map field names and Soroban types;
- the event schema version;
- whether the event changes a campaign or donation row.

Do not infer the layout from a single RPC response. Capture a fixture from the contract
documentation or a known testnet transaction.

## 2. Add a normalized record

In `packages/protocols/src/donations.ts`, define a record containing the values the
data layer needs. Keep amounts as integer strings and use safe JavaScript numbers only
for values that fit `Number.MAX_SAFE_INTEGER`. Add the new record to
`DonationDecodeResult`.

## 3. Decode defensively

Add the event name to the known-event set and add a switch case. Use the existing
`topic`, `field`, `intString`, and `toNumber` helpers so missing fields, invalid
integers, unsupported versions, and out-of-range values return an ignored result rather
than crashing the indexer.

## 4. Persist the event

If the event changes stored state, update `apps/indexer/src/store.ts` in the same
change. Use parameterized SQL, make replay behaviour idempotent, and include the
operation in `ApplyStats` if operators need to see it. Schema changes require an
append-only migration under `database/migrations/` and a matching Drizzle model update.

## 5. Add fixtures and tests

Extend `tests/helpers/events.mjs` with a builder using the exact XDR topic/data
layout. Add decoder unit tests for valid, malformed, wrong-version, and wrong-contract
events. Add an integration test that verifies the persisted rows and replay behaviour.

Run:

```bash
npm run lint
npm run typecheck
npm test
```

## 6. Document the operational effect

Update `README.md`'s event table and `docs/indexing.md` if the event changes
cursoring, retries, live notifications, or backfill behaviour. Include a changelog line
in the PR description as required by `CONTRIBUTING.md`.
