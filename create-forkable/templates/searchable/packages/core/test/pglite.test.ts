// PGlite as a second engine (docs/PGLITE.md). These always run on PGlite, whatever SEARCHABLE_TEST_DB says:
// the setting, one process per folder, the locks that replace session advisory locks, transactions
// from several pool connections on the one session, and data that is still there after a stop.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { sql } from "drizzle-orm";
import pg from "pg";
import { bootDatabase } from "../src/db/boot.js";
import { dbEngineFromEnv, DbConfigError, engineOf, PGLITE_MEMORY, pgliteDirFor } from "../src/db/engine.js";
import { leasesHeld, tryLease, waitLease } from "../src/db/locks.js";
import { PgliteStartError, pgliteHolder, pgliteLockFile } from "../src/db/pglite.js";
import { HomeRefused, realSearchHome } from "../src/home.js";
import { assertPgliteSchema } from "../src/db/boot.js";
import { analyzeStale } from "../src/db/analyze.js";
import { exportData } from "../src/data/portable.js";
import { pgliteCountCap } from "../src/search/hybrid.js";

const homes: string[] = [];
const opened: { stop(): Promise<void> }[] = [];
const boot = async (o: Parameters<typeof bootDatabase>[0]) => { const b = await bootDatabase(o); opened.push(b); return b; };
const home = () => { const h = mkdtempSync(join(process.env.SEARCHABLE_TEST_HOME ?? tmpdir(), "pglite-")); homes.push(h); return h; };
after(async () => { for (const b of opened) await b.stop().catch(() => {}); for (const h of homes) rmSync(h, { recursive: true, force: true }); });

describe("choosing the engine", () => {
  it("is Postgres unless SEARCHABLE_DB says pglite", () => {
    assert.deepEqual(dbEngineFromEnv({}), { engine: "postgres", pgliteDir: null });
    assert.deepEqual(dbEngineFromEnv({ SEARCHABLE_DB: "postgres", SEARCHABLE_PGLITE_DIR: "/x" }), { engine: "postgres", pgliteDir: null });
    assert.deepEqual(dbEngineFromEnv({ SEARCHABLE_DATABASE_URL: "postgres://h/db" }), { engine: "postgres", pgliteDir: null });
    assert.deepEqual(dbEngineFromEnv({ SEARCHABLE_DB: " PGlite " }), { engine: "pglite", pgliteDir: null });
    assert.deepEqual(dbEngineFromEnv({ SEARCHABLE_DB: "pglite", SEARCHABLE_PGLITE_DIR: "/data/sx" }), { engine: "pglite", pgliteDir: "/data/sx" });
  });
  it("refuses a value it does not know, and PGlite with an external database, in plain words", async () => {
    assert.throws(() => dbEngineFromEnv({ SEARCHABLE_DB: "sqlite" }), (e: unknown) => e instanceof DbConfigError && /"postgres" \(the default\) or "pglite"/.test((e as Error).message));
    assert.throws(() => dbEngineFromEnv({ SEARCHABLE_DB: "pglite", SEARCHABLE_DATABASE_URL: "postgres://h/db" }), (e: unknown) => e instanceof DbConfigError && /Remove one of the two/.test((e as Error).message));
    await assert.rejects(bootDatabase({ home: home(), engine: "pglite", databaseUrl: "postgres://h/db" }), DbConfigError);
  });
  it("keeps its data in <home>/pglite unless told otherwise", () => {
    assert.equal(pgliteDirFor("/h"), "/h/pglite");
    assert.equal(pgliteDirFor("/h", "/else/where"), "/else/where");
    assert.equal(pgliteDirFor("/h", PGLITE_MEMORY), PGLITE_MEMORY);
  });
  it("never opens the person's own folder from a test", async () => {
    await assert.rejects(bootDatabase({ home: home(), engine: "pglite", pgliteDir: join(realSearchHome(), "pglite") }), HomeRefused);
  });
});

describe("PGlite on a folder", () => {
  it("boots with every migration and search by meaning, keeps its data across a stop, and is one process's alone", async () => {
    const h = home();
    const dir = join(h, "pglite");
    const b = await boot({ home: h, engine: "pglite" });
    assert.equal(b.kind, "pglite");
    assert.equal(b.dataDir, dir);
    assert.deepEqual({ mode: b.capability.mode, where: b.capability.where }, { mode: "hybrid", where: "pglite" });
    assert.equal(engineOf(b.db), "pglite");
    assert.equal(statSync(dir).mode & 0o777, 0o700);
    assert.equal(pgliteHolder(dir)?.pid, process.pid);
    const ext = (await b.db.execute(sql`select extname from pg_extension where extname in ('vector', 'pg_trgm', 'unaccent') order by 1`)).rows.map((r) => (r as { extname: string }).extname);
    assert.deepEqual(ext, ["pg_trgm", "unaccent", "vector"]);
    // node-postgres parses as on Postgres
    const [t] = (await b.db.$client.query(`select 7::int8 as big, 1.5::numeric as num, now() as ts, '{"a":1}'::jsonb as j, count(*) as n from users`)).rows as Record<string, unknown>[];
    assert.deepEqual([typeof t!.big, typeof t!.num, t!.ts instanceof Date, t!.j, t!.n], ["string", "string", true, { a: 1 }, "0"]);
    await b.db.execute(sql`insert into users (id, name, email, is_sample) values ('usr_keep', 'Dana Oyelaran', 'dana@acme.com', true)`);

    // the same folder again in this process: the open instance is shared; another schema is refused
    const again = await boot({ home: h, engine: "pglite" });
    assert.equal(again.port, b.port);
    await assert.rejects(bootDatabase({ home: h, engine: "pglite", schema: "other" }), (e: unknown) => e instanceof PgliteStartError && /one schema at a time/.test((e as Error).message));
    await again.stop();
    assert.equal((await b.db.execute(sql`select 1 as one`)).rows.length, 1, "the first user still has it");

    // a second process is refused while this one has the folder
    const probe = `import { bootDatabase } from "./src/db/boot.ts"; try { const b = await bootDatabase({ home: ${JSON.stringify(h)}, engine: "pglite" }); await b.stop(); console.log("OPENED"); } catch (e) { console.log("REFUSED " + e.name + " " + e.message); }`;
    const run = () => spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", probe], { encoding: "utf8", cwd: join(import.meta.dirname, "..") }).stdout;
    assert.match(run(), new RegExp(`REFUSED PgliteStartError Another Searchable \\(process ${process.pid}\\) has the database in`));

    const [still] = (await b.db.execute(sql`select count(*)::int as n from users where id = 'usr_keep'`)).rows as { n: number }[];
    assert.equal(still!.n, 1, "and the refused process changed nothing: the first still has its row");

    await b.stop();
    assert.equal(existsSync(pgliteLockFile(dir)), false, "a clean stop removes the lock file");
    assert.equal(pgliteHolder(dir), null);
    // a lock a dead process left behind is stale
    writeFileSync(pgliteLockFile(dir), JSON.stringify({ pid: 2 ** 22 - 3, started: "long ago", port: 1, at: "2020-01-01T00:00:00Z" }));
    assert.match(run(), /OPENED/, "and now another process may open it");

    const c = await boot({ home: h, engine: "pglite" });
    const kept = (await c.db.execute(sql`select name from users where id = 'usr_keep'`)).rows as { name: string }[];
    assert.equal(kept[0]?.name, "Dana Oyelaran", "what was written before the stop is there after it");
    await c.stop();
  });
});

describe("PGlite, one session for every connection", () => {
  it("keeps transactions from different pool connections apart", async () => {
    const b = await bootDatabase({ home: home(), engine: "pglite", pgliteDir: PGLITE_MEMORY, schema: "t_tx" });
    try {
      await b.db.execute(sql`create table counter (id int primary key, n int not null)`);
      await b.db.execute(sql`insert into counter values (1, 0)`);
      let failed = 0;
      await Promise.all(Array.from({ length: 30 }, (_, i) => b.db.transaction(async (tx) => {
        const [r] = (await tx.execute(sql`select n from counter where id = 1 for update`)).rows as { n: number }[];
        await new Promise((d) => setTimeout(d, 1));
        await tx.execute(sql`update counter set n = ${r!.n + 1} where id = 1`);
        if (i % 6 === 0) throw new Error("roll this one back");
      }).catch(() => { failed++; })));
      const [r] = (await b.db.execute(sql`select n from counter where id = 1`)).rows as { n: number }[];
      assert.deepEqual({ n: r!.n, failed }, { n: 25, failed: 5 });
      // a large parameter beside small queries: each gets its own statement's answer
      const big = "x".repeat(400_000);
      const out = await Promise.all(Array.from({ length: 60 }, (_, i) => i % 3 === 0
        ? b.db.$client.query("select length($1::text) as v, $2::int as i", [big, i]).then((q) => q.rows[0].v === big.length && q.rows[0].i === i)
        : b.db.$client.query("select $1::int + 1 as v", [i]).then((q) => q.rows[0].v === i + 1)));
      assert.equal(out.filter(Boolean).length, 60);
      // the scratch schema is the session's, for every connection and for a client made from the URL
      const c = new pg.Client({ connectionString: b.url });
      await c.connect();
      assert.equal((await c.query("select current_schema() as s")).rows[0].s, "t_tx");
      await c.end();
    } finally { await b.stop(); }
  });

  it("leases exclude although session advisory locks cannot", async () => {
    const b = await bootDatabase({ home: home(), engine: "pglite", pgliteDir: PGLITE_MEMORY });
    try {
      // why the lock interface exists: a second connection gets an advisory lock the first holds
      const c1 = await b.db.$client.connect(), c2 = await b.db.$client.connect();
      await c1.query("select pg_advisory_lock(7)");
      assert.equal((await c2.query("select pg_try_advisory_lock(7) as ok")).rows[0].ok, true);
      await c1.query("select pg_advisory_unlock_all()");
      c1.release(); c2.release();

      const a = await tryLease(b.db, "src_1");
      assert.ok(a);
      assert.equal(await tryLease(b.db, "src_1"), null, "held: nobody else gets it");
      const other = await tryLease(b.db, "src_2");
      assert.ok(other, "another key is free");
      assert.deepEqual([...await leasesHeld(b.db, ["src_1", "src_2", "src_3"])].sort(), ["src_1", "src_2"]);
      await a.release(); await a.release();
      assert.deepEqual([...await leasesHeld(b.db, ["src_1", "src_2"])], ["src_2"]);
      const again = await tryLease(b.db, "src_1");
      assert.ok(again, "released: free again");
      await again.release(); await other.release();
    } finally { await b.stop(); }
  });
});

describe("PGlite waiting lease (audit 6.2 #10)", () => {
  it("a waiter that timed out never ends up holding the lock", async () => {
    const b = await boot({ home: home(), engine: "pglite", pgliteDir: PGLITE_MEMORY });
    try {
      const a = await waitLease(b.db, "connect-tokens:u1", 1000);
      assert.ok(a, "free: the first caller gets it");
      assert.equal(await waitLease(b.db, "connect-tokens:u1", 30), null, "held: the second times out");
      await a.release();
      const c = await waitLease(b.db, "connect-tokens:u1", 200);
      assert.ok(c, "after the holder lets go, the next caller gets it (the timed-out one does not keep it)");
      const d = waitLease(b.db, "connect-tokens:u1", 1000);
      await c.release();
      const got = await d;
      assert.ok(got, "a waiter still in time is handed the lock");
      await got.release();
      assert.deepEqual([...await leasesHeld(b.db, ["connect-tokens:u1"])], [], "nothing left held");
    } finally { await b.stop(); }
  });
});

describe("PGlite, what the audit found (COMPAT F2 to F11)", () => {
  it("opens with the computer's time zone and the raised settings, so month buckets match Postgres", async () => {
    const b = await boot({ home: home(), engine: "pglite", pgliteDir: PGLITE_MEMORY });
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const [r] = (await b.db.$client.query(`select current_setting('timezone') as tz, current_setting('work_mem') as wm, current_setting('maintenance_work_mem') as mwm, current_setting('max_wal_size') as wal,
      to_char(date_trunc('month', '2026-03-31T23:30:00Z'::timestamptz), 'YYYY-MM') as utc_edge, to_char(date_trunc('month', '2026-04-01T00:30:00Z'::timestamptz), 'YYYY-MM') as utc_edge2`)).rows;
    assert.equal(r.tz, zone);
    assert.equal(r.wm, "32MB");
    assert.match(r.mwm, /^(1GB|512MB)$/);
    assert.equal(r.wal, "256MB");
    // the month an instant falls in, as this computer's zone sees it (what the embedded Postgres answers)
    const month = (iso: string) => { const p = new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit" }).formatToParts(new Date(iso)); return `${p.find((x) => x.type === "year")!.value}-${p.find((x) => x.type === "month")!.value}`; };
    assert.equal(r.utc_edge, month("2026-03-31T23:30:00Z"));
    assert.equal(r.utc_edge2, month("2026-04-01T00:30:00Z"));
    await b.stop();
  });

  it("exports (the export once queried the pool inside its own transaction and waited for itself)", async () => {
    const b = await boot({ home: home(), engine: "pglite", pgliteDir: PGLITE_MEMORY });
    await b.db.execute(sql`insert into users (id, name, email, is_sample) values ('usr_x', 'Dana Oyelaran', 'dana@acme.com', true)`);
    const lines: string[] = [];
    const header = await Promise.race([
      exportData(b.db, (l) => { lines.push(l); }, { sample: "include" }),
      new Promise<null>((d) => setTimeout(() => d(null), 20_000)),
    ]);
    assert.ok(header, "the export finished");
    assert.equal(header.tables.users, 1);
    assert.ok(header.migrations.length > 0);
    assert.ok(lines.some((l) => l.includes('"usr_x"')));
    await b.stop();
  });

  it("a pool query behind a transaction this process holds open fails loudly when the tests ask for that", async () => {
    const before = process.env.SEARCHABLE_PGLITE_STALL_FAIL_MS;
    process.env.SEARCHABLE_PGLITE_STALL_FAIL_MS = "300";
    const b = await boot({ home: home(), engine: "pglite", pgliteDir: PGLITE_MEMORY });
    if (before === undefined) delete process.env.SEARCHABLE_PGLITE_STALL_FAIL_MS; else process.env.SEARCHABLE_PGLITE_STALL_FAIL_MS = before;
    const c = await b.db.$client.connect();
    await c.query("begin");
    await assert.rejects(b.db.$client.query("select 1"), (e: unknown) => (e as { code?: string }).code === "55P03" && /one session/.test((e as Error).message));
    assert.equal((await c.query("select 2 as two")).rows[0].two, 2, "the transaction itself is untouched");
    await c.query("commit");
    c.release();
    assert.equal((await b.db.$client.query("select 3 as three")).rows[0].three, 3, "and the pool works again");
    // a transaction that is busy, not idle, makes others wait as long as it takes
    const slow = b.db.$client.query("select pg_sleep(0.8)");
    assert.equal((await b.db.$client.query("select 4 as four")).rows[0].four, 4);
    await slow;
    await b.stop();
  });

  it("vacuums as well as analyzes, since nothing else ever will", async () => {
    const b = await boot({ home: home(), engine: "pglite", pgliteDir: PGLITE_MEMORY });
    const log: string[] = [];
    const done = await analyzeStale(b.db, (l) => log.push(l));
    assert.ok(done.includes("items") && done.includes("chunk_embeddings"), done.join(","));
    assert.ok(log.every((l) => l.startsWith("vacuumed and analyzed ")), log.join(" | "));
    const [v] = (await b.db.execute(sql`select count(*)::int as n from pg_stat_user_tables where relname = 'items' and last_vacuum is not null`)).rows as { n: number }[];
    assert.equal(v!.n, 1);
    assert.deepEqual(await analyzeStale(b.db), [], "nothing changed since: nothing to do");
    await b.stop();
  });

  it("refuses to run on a database that lost part of its schema, instead of searching worse", async () => {
    const b = await boot({ home: home(), engine: "pglite", pgliteDir: PGLITE_MEMORY });
    await assertPgliteSchema(b.db, b.capability);
    await b.db.execute(sql`drop index items_title_trgm_idx`);
    await assert.rejects(assertPgliteSchema(b.db, b.capability), (e: unknown) => e instanceof PgliteStartError && /items_title_trgm_idx/.test((e as Error).message));
    await assert.rejects(assertPgliteSchema(b.db, { mode: "keyword", reason: "extension_unavailable", where: "pglite" }), /search by meaning cannot work/);
    await b.stop();
  });

  it("counts stop at a cap of matches where a timeout cannot fire", () => {
    assert.equal(pgliteCountCap(250), 125_000);
    assert.equal(pgliteCountCap(400), 200_000);
    assert.equal(pgliteCountCap(1), 20_000);
  });
});
