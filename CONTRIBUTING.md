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
