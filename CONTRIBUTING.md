# Contributing to stellariq-data

Thanks for helping. This guide covers the workflow from picking an issue to a
merged pull request.

## Workflow

1. Comment on the issue to be assigned before you start.
2. Fork the repository, clone your fork and add this repo as `upstream`:

   ```bash
   git clone https://github.com/<your-username>/stellariq-data.git
   cd stellariq-data
   git remote add upstream https://github.com/StellarIQLabs/stellariq-data.git
   npm ci
   ```

3. Create a branch from an up-to-date `main`, for example
   `git checkout -b docs/short-topic`. Use a `feat/`, `fix/`, `docs/`,
   `test/` or `chore/` prefix.
4. Make your change. Before pushing, run:

   ```bash
   npm run lint
   npm run typecheck
   npm test
   ```

5. Open a pull request from your fork against `main`. Put `Closes #<issue>` in
   the description and fill in the changelog entry described below.

## Rules

- All CI checks must pass before a pull request can be merged.
- Do not add a new dependency unless the issue says you may. If you think one
  is needed, ask in the issue first and wait for a maintainer to agree.
- Do not change anything under `.github/` unless the issue asks for it.
- Never commit keys, seed phrases, `.env` files or real wallet secrets. Use
  testnet accounts only.
- Commit messages follow [Conventional Commits](https://www.conventionalcommits.org/),
  for example `fix(indexer): keep the cursor when a page fails`.

## Changelog entry

Every pull request includes **one changelog line** that tells users what
changed, so maintainers can collect release notes without rereading the diff.
Add it to your pull request description under a `## Changelog` heading:

```markdown
## Changelog

- <Type>: <what changed, from a user's or operator's point of view> (#<issue>)
```

Pick one type:

| Type | Use it for |
| --- | --- |
| `Added` | a new feature, endpoint, event, script or doc page |
| `Changed` | a change in existing behaviour, config or output |
| `Fixed` | a bug fix |
| `Removed` | something taken away |
| `Security` | a fix or hardening with security impact |

Guidelines:

- One line, in the past or present tense, under about 100 characters.
- Describe the effect, not the implementation: "Indexer resumes after an RPC
  timeout" rather than "wrap getEvents in try/catch".
- Mention breaking changes: start the line with `Changed (breaking):` and say
  what operators must do.
- Changes with nothing for users to notice (tests, CI, refactors) use
  `- Internal: <short summary>`.

Examples:

```markdown
- Added: `docs/privacy.md` explains what the indexer stores and how to remove it (#138)
- Fixed: donations replayed by a backfill are no longer published twice (#23)
- Changed (breaking): `INDEXER_POLL_MS` now defaults to 10000 (#42)
- Internal: integration tests share one PGlite instance (#51)
```

## Database migrations

Schema changes are plain SQL files in `database/migrations/`.
`database/migrate.ts` applies them in file name order, each once and inside a
transaction, and records the file name in `schema_migrations`. The indexer runs
them on start. Migrations are **append only**.

### Naming

- `NNNN_short_description.sql`: a four-digit number, one higher than the
  current last file, then a lower-case snake_case summary, for example
  `0003_campaign_titles.sql`.
- Numbers are never reused or reordered. If another PR merges a migration with
  your number first, rebase and rename yours to the next free number.

### Rules

- **Never edit a migration that has been merged.** It has already run on
  existing databases, and `schema_migrations` stops it from running again, so
  the edit would only reach new databases. Fix mistakes in a new migration.
- **One change per file.** Group statements only when they belong to the same
  change (for example a new column and its index). Unrelated changes go in
  separate files.
- **Write it to be safe on existing data.** Prefer `IF NOT EXISTS` /
  `IF EXISTS`, give new `NOT NULL` columns a default or backfill them in the
  same file, and remember tables may already hold rows.
- **No transaction statements.** The runner wraps each file in a transaction,
  so do not add `BEGIN`/`COMMIT`. Statements that cannot run in a transaction
  (such as `CREATE INDEX CONCURRENTLY`) are not supported.
- **Update the models too.** Keep `packages/models/src/donations.ts` (Drizzle)
  in step with the SQL in the same PR.
- **Comment the why.** Start the file with a `--` comment saying what the
  change is for.

### Testing a migration with PGlite

The test suite runs every migration against [PGlite](https://pglite.dev), an
in-process Postgres, so no database or Docker is needed:

```js
import { runMigrations } from "../../dist/database/migrate.js";
import { createTestDb } from "../helpers/pglite.mjs";

const { client, close } = await createTestDb();
await runMigrations(client);
const cols = await client.query(
  "SELECT column_name FROM information_schema.columns WHERE table_name = 'campaigns'",
);
await close();
```

- `tests/unit/migrate.test.mjs` checks that every file applies once and is
  recorded. Add assertions there, or a new test, for the tables, columns or
  indexes your migration creates.
- Integration tests call `runMigrations` in `beforeEach`, so the indexer is
  tested against your new schema as well.
- `npm test` builds the TypeScript first. The SQL files are not copied:
  the built migrator reads them straight from `database/migrations/`.

### Review checklist

Reviewers check that the file name is the next number, no merged migration
changed, the change is a single concern, it is safe on a populated database,
the models match, and a test covers it.


## Local seed data

After building the workspace, you can load deterministic development data into the configured
database:

```bash
npm run seed
```

The command runs the migrations first and inserts two sample campaigns and three donations.
It is safe to run repeatedly because campaign and donation identifiers are idempotent. Never
run it against a production database; use a local `DATABASE_URL` from `.env`.

## Dependency audit failures

The `npm audit (high severity)` job runs `npm audit --audit-level=high` and is
not a required check. If it fails on your pull request:

1. Run `npm audit` locally to see which advisory and which package is affected.
2. If the advisory is in a package you did not touch, leave it alone and mention
   it in the pull request. Open a separate issue for the upgrade.
3. If your change introduced it, move to a patched version with
   `npm update <package>` and commit the updated `package-lock.json`.
4. Do not add `npm audit fix --force` or ignore rules to make the job pass.

## Documentation changes

Event support belongs in `docs/adding-contract-events.md`. Keep that guide updated when the
decoder, event schema, or test fixtures change. New contributors should also add or update
tests under `tests/unit` or `tests/integration` for the behaviour they change.
