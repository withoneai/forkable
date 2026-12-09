// Spike 3: our wire gate (src/db/pglite-wire.ts). Transactions from several connections, a client
// that dies inside one, the session search_path, open and reopen on disk, and what a second
// process sees on the same folder.
// Run: NODE_ENV= npx tsx scripts/pglite-spike/03-gate.ts
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import pg from "pg";
import { startWireServer } from "../../src/db/pglite-wire.js";

const out = (k: string, v: unknown) => console.log(`${k}: ${typeof v === "string" ? v : JSON.stringify(v)}`);
const dir = process.argv[2] ?? join(mkdtempSync(join(tmpdir(), "sx-pglite-spike-")), "data");

if (process.argv[3] === "second") {
  // a second process on a folder the first still has open
  try { const l = await PGlite.create({ dataDir: dir }); out("second process opened the same folder", (await l.query("select count(*)::int n from t")).rows); await l.close(); }
  catch (e) { out("second process refused", String((e as Error).message).slice(0, 200)); }
  process.exit(0);
}

let t = Date.now();
let lite = await PGlite.create({ dataDir: dir });
out("create on disk ms", Date.now() - t);
t = Date.now(); const mem = await PGlite.create(); out("create in memory ms", Date.now() - t); await mem.close();

await lite.exec(`create schema spike; set search_path to spike, public`);
let s = await startWireServer(lite, { log: (l) => out("log", l), stallWarnMs: 600 });
const url = `postgres://search:search@127.0.0.1:${s.port}/search`;
let pool = new pg.Pool({ connectionString: url, max: 6 });
out("search_path on a new connection", (await pool.query("show search_path")).rows[0].search_path);
await pool.query("create table t (id int primary key, n int)");
await pool.query("insert into t select g, 0 from generate_series(1, 5) g");
out("table landed in", (await pool.query("select schemaname from pg_tables where tablename = 't'")).rows[0].schemaname);

// 60 read-modify-write transactions over 6 connections, some rolled back, some failing mid-way
let errs = 0;
await Promise.all(Array.from({ length: 60 }, async (_, i) => {
  const c = await pool.connect();
  try {
    await c.query("begin");
    const cur = (await c.query("select n from t where id = 2 for update")).rows[0].n;
    await new Promise((d) => setTimeout(d, 1));
    await c.query("update t set n = $1 where id = 2", [cur + 1]);
    if (i % 6 === 0) await c.query("select 1/0");
    if (i % 5 === 0) await c.query("rollback"); else await c.query("commit");
  } catch { errs++; await c.query("rollback").catch(() => {}); } finally { c.release(); }
}));
out("60 transactions: 10 fail, 10 more roll back (expect n=40, errs=10)", { n: (await pool.query("select n from t where id = 2")).rows[0].n, errs });

// a client that dies inside a transaction must not keep the session
const dead = new pg.Client({ connectionString: url }); dead.on("error", () => {});
await dead.connect(); await dead.query("begin"); await dead.query("update t set n = 999 where id = 3");
const waiting = pool.query("select n from t where id = 3").then((r) => r.rows[0].n);
await new Promise((d) => setTimeout(d, 900));   // long enough for the stall warning
(dead as unknown as { connection: { stream: { destroy(): void } } }).connection.stream.destroy();
out("after the client died mid-transaction, a waiting query got n (expect 0)", await waiting);

// pipelined statements with one error in the middle
const c = await pool.connect();
const rs = await Promise.allSettled([c.query("select 1 a"), c.query("select nope"), c.query("select $1::int a", [3])]);
out("pipeline with an error in the middle", rs.map((r) => r.status === "fulfilled" ? r.value.rows[0] : "error"));
c.release();

out("second process while open", spawnSync(process.execPath, ["--import", "tsx", import.meta.filename, dir, "second"], { encoding: "utf8" }).stdout.trim());

await pool.end(); await s.stop();
t = Date.now(); await lite.close(); out("close ms", Date.now() - t);
t = Date.now(); lite = await PGlite.create({ dataDir: dir }); out("reopen ms", Date.now() - t);
out("data after reopen (n of id 2, expect 40)", (await lite.query("select n from spike.t where id = 2")).rows);
out("search_path after reopen (session setting is gone)", (await lite.query("show search_path")).rows);
await lite.close();
rmSync(dir, { recursive: true, force: true });
process.exit(0);
