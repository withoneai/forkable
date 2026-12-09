// Spike 1: the stock PGLiteSocketServer (pglite-socket 0.3.3) under node-postgres.
// Run: NODE_ENV= npx tsx scripts/pglite-spike/01-stock-socket.ts
// Answers: do the extensions load, are node-postgres types the same as on Postgres, do several
// connections share one session, do transactions and extended-protocol messages interleave.
import { PGlite } from "@electric-sql/pglite";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import { unaccent } from "@electric-sql/pglite/contrib/unaccent";
import { vector } from "@electric-sql/pglite-pgvector";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";
import pg from "pg";

const out = (k: string, v: unknown) => console.log(`${k}: ${typeof v === "string" ? v : JSON.stringify(v)}`);
const t0 = Date.now();
const lite = await PGlite.create({ extensions: { vector, pg_trgm, unaccent } });
out("pglite ready ms", Date.now() - t0);
const server = new PGLiteSocketServer({ db: lite, port: 0, host: "127.0.0.1", maxConnections: 20 });
await server.start();
const port = Number(server.getServerConn().split(":")[1]);
const url = `postgres://search:search@127.0.0.1:${port}/postgres`;
const pool = new pg.Pool({ connectionString: url, max: 8 });
pool.on("error", () => {});

out("version", (await pool.query("select version() v")).rows[0].v);
for (const e of ["vector", "pg_trgm", "unaccent"]) await pool.query(`create extension if not exists ${e}`);
out("extensions", (await pool.query("select extname, extversion from pg_extension order by 1")).rows);
const r = await pool.query(`select 1::int8 as i8, 1.5::numeric as num, now() as ts, '{"a":1}'::jsonb as j, array[1,2]::int4[] as arr, array['a']::text[] as ta, true as b, 1::int4 as i4, '2026-01-01'::date as d, 1.5::float8 as f8, '[1,2]'::vector as v, similarity('abc','abd') as sim, unaccent('été') as un, to_tsvector('simple','a b') as tsv, null::text as n`);
const row = r.rows[0];
out("types", Object.fromEntries(Object.entries(row).map(([k, v]) => [k, v === null ? "null" : v instanceof Date ? "Date" : Array.isArray(v) ? `array<${typeof v[0]}>` : typeof v])));
await pool.query("create table t (id int primary key, n int)");
out("rowCount insert", (await pool.query("insert into t select g, 0 from generate_series(1, 5) g")).rowCount);
out("rowCount update", (await pool.query("update t set n = 1 where id <= $1", [3])).rowCount);

// one session? backend pid and a session setting seen from two connections
const a = await pool.connect(), b = await pool.connect();
out("backend pids", [(await a.query("select pg_backend_pid() p")).rows[0].p, (await b.query("select pg_backend_pid() p")).rows[0].p]);
await a.query("set application_name = 'from_a'");
out("b sees a's session setting", (await b.query("show application_name")).rows[0].application_name);

// startup options (search_path) per connection
const sp = new pg.Client({ connectionString: url, options: "-c search_path=spike,public" });
await sp.connect();
out("search_path via startup options (new conn)", (await sp.query("show search_path")).rows[0].search_path);
out("search_path seen by pooled conn after", (await a.query("show search_path")).rows[0].search_path);
await sp.end();

// advisory locks: does b get a lock a holds?
await a.query("select pg_advisory_lock(42)");
out("b try_advisory_lock while a holds it (Postgres: false)", (await b.query("select pg_try_advisory_lock(42) ok")).rows[0].ok);
await a.query("select pg_advisory_unlock_all()");

// transactions from two clients: a opens one, b queries meanwhile
await a.query("begin");
await a.query("update t set n = 100 where id = 1");
const bq = b.query("select n from t where id = 1").then((x) => x.rows[0].n);
const first = await Promise.race([bq.then((n) => `b answered n=${n} (inside a's transaction: ${n === 100})`), new Promise<string>((d) => setTimeout(() => d("b waits while a is idle in transaction"), 700))]);
out("b during a's open transaction", first);
await a.query("rollback");
out("b after a's rollback", await bq);

// extended protocol interleave: many parameterized queries at once over 8 connections
let wrong = 0, errors = 0;
const jobs = Array.from({ length: 400 }, (_, i) => pool.query(i % 2 ? "select $1::int as x, 'odd' as k" : "select 'even' as k, $1::text as y", [i]).then((x) => {
  const row = x.rows[0];
  if (i % 2 ? row.x !== i || row.k !== "odd" : row.y !== String(i) || row.k !== "even") wrong++;
}).catch(() => { errors++; }));
await Promise.all(jobs);
out("400 concurrent parameterized queries on 8 connections", { wrong, errors });

// interleaved transactions over the pool
await pool.query("update t set n = 0");
let txErrors = 0;
await Promise.all(Array.from({ length: 40 }, async (_, i) => {
  const c = await pool.connect();
  try {
    await c.query("begin");
    const cur = (await c.query("select n from t where id = 2 for update")).rows[0].n;
    await new Promise((d) => setTimeout(d, 2));
    await c.query("update t set n = $1 where id = 2", [cur + 1]);
    if (i % 5 === 0) await c.query("rollback"); else await c.query("commit");
  } catch { txErrors++; await c.query("rollback").catch(() => {}); } finally { c.release(); }
}));
out("40 read-modify-write transactions, 8 rolled back (expect n=32)", { n: (await pool.query("select n from t where id = 2")).rows[0].n, txErrors });

a.release(); b.release();
await pool.end(); await server.stop(); await lite.close();
process.exit(0);
