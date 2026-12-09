# PGlite, a second database engine

Searchable runs on Postgres. By default that is the embedded Postgres it starts itself, or your own
when `SEARCHABLE_DATABASE_URL` is set. Nothing about that changed.

`SEARCHABLE_DB=pglite` picks [PGlite](https://pglite.dev) instead: Postgres compiled to WASM, running
inside the Searchable process. No Postgres program is started and no port is needed for one.

| Variable | Default | What it does |
|---|---|---|
| `SEARCHABLE_DB` | `postgres` | `postgres` (embedded, or external with `SEARCHABLE_DATABASE_URL`) or `pglite` |
| `SEARCHABLE_PGLITE_DIR` | `<home>/pglite` | where PGlite keeps its data (0700). `memory://` keeps nothing: gone when the process ends |
| `SEARCHABLE_TEST_DB` | unset | `pglite` runs the core tests and `check:perf` on PGlite, one in-memory instance per test database |

`SEARCHABLE_PGLITE_DIR` is read by the server and the CLI, never by `bootDatabase` itself, and the
server ignores it when a caller hands it a home of its own. So the demo (`pnpm start`, a throwaway
home), the tests and the smokes can never land in a real folder through a variable left in a shell.
The demo, `pnpm dev` and every server smoke follow `SEARCHABLE_DB`; the core tests follow only
`SEARCHABLE_TEST_DB`.

`SEARCHABLE_DB=pglite` together with `SEARCHABLE_DATABASE_URL` stops the start with a plain error.
The two engines keep separate data: `<home>/db` (Postgres) and `<home>/pglite`. Switching engine does
not move anything across. `searchable export` on one and `searchable import` on the other does.

## Versions (pinned, exact)
- `@electric-sql/pglite` 0.6.3 (reports `PostgreSQL 19.0`; the embedded Postgres is 18.4)
- `@electric-sql/pglite-pgvector` 0.1.3 (pgvector 0.8.7, the same version as the embedded build)
- `pg_trgm` 1.6 and `unaccent` 1.1 from `@electric-sql/pglite/contrib/*`
- `@electric-sql/pglite-socket` 0.3.3 is installed for the spike only. The app does not use it.

`server/package.json` lists `@electric-sql/pglite` too, although only core imports it: drizzle-orm
names PGlite as an optional peer, and pnpm would otherwise give core and the server two copies of
drizzle-orm whose types do not match.

## How it is wired
node-postgres stays the client, so every result is parsed exactly as on Postgres (int8 and numeric
as strings, timestamptz as Date, jsonb as objects, `rowCount`). PGlite is opened in the process
(`packages/core/src/db/pglite.ts`) and served over the Postgres wire protocol on `127.0.0.1`, on a
port the system picks (`packages/core/src/db/pglite-wire.ts`). `pg.Pool`, `pg.Client`, drizzle's
node-postgres driver and the migration runner connect to it as they would to Postgres.

Like the embedded Postgres, it listens on loopback only with a fixed user, and the folder is the
person's alone. Another program run by the same person can reach the port while Searchable runs.

### One session
PGlite is a single Postgres session. Every connection shares it (spike 01: one backend pid for all,
a `SET` on one connection is seen on the others). What follows from that:

- **Transactions never interleave.** Our wire server gives the session to one connection at a time
  and keeps it there until the backend reports idle. A connection inside `BEGIN ... COMMIT` holds
  it until it ends; all others wait. Every transaction behaves as if it took one global lock.
- **Why not the stock socket server.** `@electric-sql/pglite-socket` 0.3.3 queues protocol messages
  one by one. It does hold other connections out of an open transaction, but a
  Parse/Bind/Execute/Sync group that arrives in several TCP chunks (a large parameter) can be cut by
  another connection's group, and both use the session's one unnamed statement. Spike 02 shows it:
  300 concurrent queries on 8 connections, a third of them with a 600 KB parameter, 2 failed with
  `bind message supplies 2 parameters, but prepared statement "" requires 1`. The same run on our
  server: 0 wrong, 0 errors.
- **A query on the pool, awaited inside an open transaction on another client, waits for itself.**
  On Postgres that works (two sessions). `exportData` did exactly that (it read the applied
  migrations on the pool after `begin` on its own client) and hung; it now reads them first. To keep
  a second case from hiding, the wire server can fail such a query instead of waiting:
  `SEARCHABLE_PGLITE_STALL_FAIL_MS` (set to 15 s by `test-guard.ts` for every test and smoke) answers
  error `55P03` to a query that waited that long behind a connection sitting idle in a transaction.
  With it, the core tests and all 14 server smokes pass on PGlite. Outside tests it is off, and the
  server writes a line to the log after 30 s instead.
- **A client that goes away mid-transaction** is rolled back by the wire server before anyone else
  gets the session (spike 03).
- **Session advisory locks exclude nothing** (spike 01: a second connection got a lock the first
  held). Locks used for mutual exclusion go through `packages/core/src/db/locks.ts`: session
  advisory locks on Postgres, exactly as before, and locks in the process on PGlite, keyed the same
  way. That covers the migration lock and the lease that lets one run at a time read a source. The two
  `pg_advisory_xact_lock` calls (consolidation, entity writes) are left as they are: on PGlite only
  one transaction runs at a time, so they cannot overlap.
- **One search_path.** A connection's startup `options` are ignored. The scratch schema the demo and
  the tests ask for is set once on the session when PGlite opens. One process can use one schema on
  one PGlite folder at a time; a second schema in the same process is refused with a plain error.
- **`FOR UPDATE SKIP LOCKED`** runs, and never skips: nobody else can hold a row lock.

### One process per folder
PGlite does not stop a second process from opening a folder that is open (spike 03: the second
process opened it), and two writers would corrupt it. So `<dir>.lock` beside the folder records the
pid, when that process started and the port. A second Searchable on the same folder stops at once:

    Another Searchable (process 1234) has the database in ~/.searchable/pglite open. PGlite lets
    one program use its folder at a time. Use that Searchable (its app, API or MCP), or stop it and
    run this again.

That includes the CLI's two in-process commands while the server runs (`searchable export` and
`searchable import`): stop the server first, or use Export in the app (Settings, Database), which
runs inside the server. With the embedded Postgres those commands join the running Postgres
instead. `searchable doctor` and every other CLI command talk to the running server over HTTP and
are not affected; with the server stopped, `doctor` says whether the folder is open and by whom. A lock whose
process is gone, or whose pid now belongs to a process started at another time, is stale and is
replaced. Inside one process, a second `bootDatabase` on the same folder shares the open instance.

### Stopping
`stop()` closes the pool, the wire server and PGlite. Closing PGlite is what writes the last of its
data out, so a process must call `stop()` (the server and the CLI do). A killed process leaves the
folder as the last finished statement left it (PGlite syncs after every query; `relaxedDurability`
is off) and a stale lock file that the next start replaces.

## Settings given at every open
`pgliteSettings()` in `packages/core/src/db/pglite.ts`, passed as `postgresqlconf` (the embedded
Postgres gets its own from `tunedFlags()`):

| Setting | Value | PGlite's default | Why |
|---|---|---|---|
| `maintenance_work_mem` | `1GB` (`512MB` under 8 GB of memory) | 64MB | rebuilding the HNSW index over 20,000 vectors took 96 s at 64MB and 22 s at 1GB in the audit |
| `work_mem` | `32MB` | 4MB | the same value the embedded Postgres runs with |
| `timezone` | the computer's zone | UTC | the embedded Postgres takes the computer's zone by itself; `date_trunc('month', ...)` in `consolidate/people.ts` buckets in the server's zone, so now both engines agree |
| `max_wal_size` | `256MB` | 1GB | the write-ahead log kept 544 MB beside a 475 MB database in the audit. The effect of this value on disk was not measured |

`shared_buffers` is left at 128MB: 512MB made nothing faster in the audit and added 500 MB of memory.
The three extensions are passed on every open too. They are part of the schema: a folder first
opened without them would fold no accents and skip the trigram index without a word, and a folder
made with them fails every insert when opened without. After the migrations, a PGlite start checks
that `pg_trgm`, `unaccent` and `vector` are installed, that `search_unaccent` really calls
`unaccent`, and that the trigram index exists, and stops with a plain error otherwise
(`assertPgliteSchema` in `db/boot.ts`). `SEARCHABLE_FORCE_KEYWORD=1` is the one way to run without
vector, as on Postgres.

## What behaves differently

- **Reads wait behind writes.** Any open transaction holds the one session, so a search waits for
  a sync page, a re-map batch or a whole export to finish. A 0.2 ms listing took 302 ms while a write
  transaction stayed open 300 ms. Ten searches at once take about three times as long as on
  Postgres, because they run one after another.
- **No statement can be interrupted.** `statement_timeout` never fires and a cancel request is
  ignored. The two "count, but give up after N ms" helpers in `search/hybrid.ts` (`countsWithin`,
  `countWithin`) therefore do something else on PGlite: they stop after a cap of matching rows
  (500 for each millisecond of their budget, at least 20,000: 125,000 for a listing, 200,000 for a
  match count) and answer "gave up" past it, which the callers already handle. This bounds a
  filter that matches a great many rows. It does not bound a filter that matches few rows but must
  read many to find them. On Postgres both helpers are unchanged.
- **Nothing vacuums or analyzes by itself**, and the activity counters are lost at every close.
  `db/analyze.ts` runs `VACUUM (ANALYZE)` instead of `ANALYZE` on PGlite, and also counts a table as
  behind when a fifth of it is dead rows. In practice: every big table once at each start (the
  server calls `analyzeStale` then), and again after syncs and embedding batches once enough has
  changed, at most every 5 minutes (`maybeAnalyze`). Without it the lane counts go from an
  index-only read back to reading the table. Each vacuum holds the session while it runs (0.25 s
  for 20,000 rows with 60,000 dead in the audit).
- **Text that is not plain ASCII folds and splits differently.** PGlite's character type is
  `C.UTF-8`, the embedded Postgres was initialised with `C`. On PGlite `lower('ÉCOLE')` is `école`
  (Postgres: unchanged), `ilike` ignores the case of accented and Cyrillic letters, the full-text
  parser lower-cases them and drops punctuation of other scripts (an Arabic comma, an em dash, an
  emoji stop being words), and trigram similarity of non-Latin titles is no longer zero. So a
  search for a name with an accented capital, or for Cyrillic in another case, finds rows on PGlite
  that it misses on Postgres, and "Did you mean" can offer non-Latin titles. English and
  Latin-accented text gives identical vectors, ranks and results. Nothing was done to hide this.
  No test in the core suite or the smokes came out differently because of it: the suites hold no
  case that depends on it.
- **It is Postgres 19.0**, the embedded one is 18.4. The folders are not interchangeable; an
  export and an import move data across.
- **`fsync` is off inside PGlite.** Five rounds of `kill -9` during commits lost nothing in the
  audit. A power cut or an operating system crash was not tested and could lose recent writes.
- **`isTransientDbError` retries never happen** (no deadlock or serialization failure is possible
  with one session). Harmless.

## Limits known today
- 32-bit WebAssembly: one statement that needs about 1 GB fails with an ordinary out-of-memory
  error (the instance keeps working). The Node process held 0.7 to 1.2 GB at 20,000 vectors.
- Disk: the folder was about 2.4 times the database size before `max_wal_size` was lowered.
- Nothing was measured above 20,000 rows. A real index of 80,000 items and more is untested.
- Writing vectors is the slow part: about 5 times slower per row into the HNSW index than the
  embedded Postgres (8 ms against 1.6 ms), and no setting helped. Queries were 1.4 to 3 times
  slower, in low milliseconds either way.
- One Apple silicon Mac. Linux and Windows are untested.

## What is skipped on PGlite
The embedded Postgres machinery: the pgvector build in `packages/pgvector`, tuned server flags,
`postmaster.pid` handling, `ensureDatabase` (PGlite has one database), the Postgres major check, the
presence lock that lets several Searchable processes share one embedded Postgres.

## Migrations
The same files, unchanged. All of them apply on a fresh PGlite, including the extension creates and
the `-- search:no-transaction` ones. The runner takes its lock through `db/locks.ts`.

## The spike
`packages/core/scripts/pglite-spike/` (run each with `NODE_ENV= npx tsx <file>` from `packages/core`):

- `01-stock-socket.ts`: extensions, node-postgres types, the shared session, startup options,
  advisory locks, a transaction seen from a second connection, all on the stock socket server.
- `02-split-messages.ts [stock|gate]`: the extended-protocol corruption above, and its absence on ours.
- `03-gate.ts`: our server. 60 read-modify-write transactions on 6 connections with failures and
  rollbacks end on the right count, a client killed mid-transaction, a pipeline with an error in
  the middle, a second process on an open folder, close and reopen.
