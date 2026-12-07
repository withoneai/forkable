# Database migrations, upstream and in forks

Searchable keeps its schema in Postgres and changes it with migrations that run at every start
(`packages/core/src/db/migrate.ts`). Two sets, two tables:

| Set | Folder | Recorded in | Who writes it |
|---|---|---|---|
| Core | `packages/core/src/db/migrations/` | `drizzle.__drizzle_migrations` | upstream (this repo), `pnpm db:generate` from `schema.ts` |
| Fork | `packages/core/src/db/migrations-local/` | `drizzle.__search_local_migrations` | your fork, `pnpm db:generate:local` from `schema-local.ts` |

Core runs first, then the fork's.

## How a migration is applied
- Every journal entry the database has not recorded runs, in journal order. "Recorded" means its
  hash or its journal date is in the table. Drizzle's own runner applied only migrations newer than
  the last one recorded, so after a fork update an upstream migration with an older date was
  skipped for good and queries failed with "column does not exist". This runner does not skip it.
- One transaction per migration, under an advisory lock, so two processes starting on one
  database wait for each other. If a statement fails, that migration is rolled back, nothing from
  it is kept, and Searchable stops with `The database update "<tag>" did not apply: <reason>`.
- A migration whose first line is `-- search:no-transaction` runs statement by statement outside
  a transaction (needed for `create index concurrently`). Write those so they can run again
  (`if not exists`), since a failure part way keeps the statements before it.

## Rules for forks
1. Your tables go in `schema-local.ts`. Run `pnpm db:generate:local` and commit what it writes in
   `migrations-local/`.
2. Never add files to `migrations/` and never edit `schema.ts`. Upstream owns both; leaving them
   alone is what lets `npm create forkable@latest update` merge cleanly.
3. To add a column or index to a core table, write a plain SQL file in `migrations-local/` and add
   it to `migrations-local/meta/_journal.json` by hand. Keep it additive and idempotent
   (`add column if not exists`), because a later upstream migration may add the same thing.

## Rules for upstream
- Migrations are additive and safe on a large index (hundreds of thousands of items): no long
  exclusive locks, no calls to One or any provider, resumable.
- Never edit a migration that has shipped. Its date still marks it applied, but a fork that has not
  run it yet would get the new text.
