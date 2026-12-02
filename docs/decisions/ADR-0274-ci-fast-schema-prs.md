# ADR-0274: A schema or migration pull request also merges on the fast check

|           |                                                                                             |
| --------- | ------------------------------------------------------------------------------------------- |
| Status    | Accepted                                                                                    |
| Date      | 2026-12-02                                                                                  |
| Deciders  | Owner (2026-12-02, decision card «Тийм, шууд гарга»: schema changes go out once they pass the quick checks), Claude |
| Amends    | ADR-0256 (schema and migrations kept the full check before the merge)                       |

## Context

On 2026-12-02 several threads' schema pull requests collided, and each one ran the full
`pnpm check` again (about 25 minutes) before it could merge. Bto is still only tried by staff
(ADR-0254), and the owner chose to let schema changes out as soon as their quick checks pass,
accepting that a bad migration can stop the site or damage test data until it is fixed forward.

## Decision

1. CI's `check` job no longer treats `apps/api/src/db/` as a reason for the full check. A pull
   request takes the full `pnpm check` only when it changes a dependency (`package.json`, the
   lockfile, the workspace file), a tsconfig or a check (`.github/`, `ci/`, `tools/fast-check/`,
   the eslint config).
2. A fast-checked pull request that touches `apps/api/src/db/` also runs `db:check` (the schema
   matches its migrations, drizzle-kit) and the integration suites `migrations` and `*-schema`,
   which apply every migration on a fresh PostgreSQL 18: a few minutes.
3. The full `pnpm check` still runs on `main` after the merge. A migration is not rolled back by
   auto-deploy (ADR-0206): a red `main` past a migration is fixed forward.

## Consequences

A schema change reaches app.puljika.site within about ten minutes of its pull request. A migration
that breaks the integrity suites is found on `main` after it is already live. **Before the company
uses Bto for real, this ADR, ADR-0256 and ADR-0254 are reverted to the full check.**
