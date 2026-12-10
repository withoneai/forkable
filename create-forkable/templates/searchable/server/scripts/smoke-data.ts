// Your data (E-16, E-27): export then import into a fresh home gives the same counts, removing a
// source leaves no orphan people, addresses or cached vectors, and Delete everything leaves no
// items. On the Acme sample, a tmp SEARCHABLE_HOME, its own ports; no network.
//
//   SMOKE_PORT=52463 SMOKE_PG_PORT=55606 tsx scripts/smoke-data.ts

import "@searchable/core/test-guard";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bootDatabase, dataTables, importData, readExportFile, type Db } from "@searchable/core";
import { startServer } from "../src/node.js";

const PORT = Number(process.env.SMOKE_PORT ?? 52377);
const PG = Number(process.env.SMOKE_PG_PORT ?? 55451);
const home = mkdtempSync(join(tmpdir(), "search-smoke-data-"));
const home2 = mkdtempSync(join(tmpdir(), "search-smoke-data2-"));
let failures = 0, passed = 0;
const check = (name: string, ok: boolean, detail?: unknown) => {
  if (ok) passed++; else failures++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${!ok && detail !== undefined ? `  (${JSON.stringify(detail).slice(0, 400)})` : ""}`);
};

const server = await startServer({ env: { CONNECT: "own", HOME: home, PORT, PG_PORT: PG, SECRETS: "file", ENV_DIR: home, UI_URL: undefined, ONE_CLIENT_ID: undefined }, serveUi: false, log: () => {} });
const db = server.deps.db as Db;
const base = `http://127.0.0.1:${PORT}`;
let cookie = "";
async function call(method: string, path: string, body?: unknown): Promise<{ status: number; json: any; buf: Buffer }> {
  const res = await fetch(`${base}/api/v1${path}`, { method, redirect: "manual", headers: { ...(body !== undefined ? { "content-type": "application/json" } : {}), ...(cookie ? { cookie } : {}), host: `localhost:${PORT}` }, body: body === undefined ? undefined : JSON.stringify(body) });
  const set = res.headers.getSetCookie().find((c) => c.startsWith("search_sid="));
  if (set) cookie = set.split(";")[0]!;
  const buf = Buffer.from(await res.arrayBuffer());
  let json: any = null;
  try { json = JSON.parse(buf.toString("utf8")); } catch { /* binary */ }
  return { status: res.status, json, buf };
}
const n = async (d: Db, q: string) => Number(((await d.$client.query(q)).rows[0] as { n: string }).n);
async function counts(d: Db): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const t of await dataTables(d)) out[t] = await n(d, `select count(*) as n from "${t}"`);
  return out;
}
let b2: Awaited<ReturnType<typeof bootDatabase>> | null = null;

try {
  let r = await call("POST", "/sources/sample");
  check("the Acme sample signs in and indexes", r.status === 200 && r.json.sources.length >= 18);
  await server.deps.scheduler.runWorkers((await call("GET", "/me")).json.user.id, { match: true }).catch(() => {});
  await server.deps.scheduler.idle();

  // ---- export, then import into a fresh home
  const before = await counts(db);
  r = await call("GET", "/data/export");
  check("GET /data/export downloads a gzip file", r.status === 200 && r.buf[0] === 0x1f && r.buf[1] === 0x8b, { status: r.status, json: r.json });
  const file = join(home2, "export.jsonl.gz");
  writeFileSync(file, r.buf);
  b2 = await bootDatabase({ home: home2, pgPort: PG + 7 });
  const imp = await importData(b2.db, readExportFile(file));
  const after = await counts(b2.db);
  const differ = Object.keys(before).filter((t) => t !== "oauth_pending" && t !== "sessions" && before[t] !== (after[t] ?? 0)).map((t) => `${t}: ${before[t]} vs ${after[t]}`);
  check("the import into a fresh home has the same counts in every table", differ.length === 0 && Object.values(imp.imported).reduce((a, x) => a + x, 0) > 0, differ);
  let refused = false;
  try { await importData(b2.db, readExportFile(file)); } catch { refused = true; }
  check("a second import into a home that has data is refused", refused);
  r = await call("POST", "/data/delete", { confirm: "nope" });
  check("Delete everything without the typed words is refused", r.status === 400, r.json);

  // ---- delete one source: nothing it alone taught stays behind
  const me = (await call("GET", "/me")).json.user;
  const src = (await call("GET", "/sources")).json.sources.find((s: any) => s.platform === "gmail");
  const orphansBefore = await n(db, `select count(*) as n from entities e where e.user_id = '${me.id}' and not e.is_self and not exists (select 1 from entity_links l where l.entity_id = e.id) and e.merged_into_id is null`);
  r = await call("DELETE", `/sources/${src.id}`, { keepItems: false });
  check("DELETE /sources/:id", r.status === 204, r.json);
  const orphansAfter = await n(db, `select count(*) as n from entities e where e.user_id = '${me.id}' and not e.is_self and not exists (select 1 from entity_links l where l.entity_id = e.id) and e.merged_into_id is null`);
  const gone = await n(db, `select count(*) as n from entities where user_id = '${me.id}'`);
  check("no person or company is left that only that source knew", orphansAfter === orphansBefore, { orphansBefore, orphansAfter, entitiesNow: gone });
  check("the addresses that source taught are gone", (await n(db, `select count(*) as n from self_addresses where source_id = '${src.id}'`)) === 0);
  if (server.deps.capability.mode === "hybrid") {
    check("no vector is left that no chunk uses", (await n(db, `select count(*) as n from chunk_embeddings ce where not exists (select 1 from chunks c where c.id = ce.chunk_id)`)) === 0);
  }

  // ---- delete everything
  r = await call("POST", "/data/delete", { confirm: "delete everything" });
  check("POST /data/delete with the typed words", r.status === 200 && r.json.deleted > 0, r.json);
  check("no items are left", (await n(db, "select count(*) as n from items")) === 0);
  check("no users, sources or chunks are left", (await n(db, "select (select count(*) from users) + (select count(*) from sources) + (select count(*) from chunks) as n")) === 0);
  check("the built-in sources are back so Searchable starts as new", (await n(db, "select count(*) as n from profiles where user_id is null")) > 0);
  cookie = "";
  r = await call("GET", "/me");
  check("signed out afterwards, and Searchable still answers", r.status === 200 && r.json.signedIn === false);
} catch (e) {
  failures++;
  console.log(`FAIL crashed: ${(e as Error).stack}`);
} finally {
  await b2?.stop();
  await server.stop();
  rmSync(home, { recursive: true, force: true });
  rmSync(home2, { recursive: true, force: true });
}
console.log(failures ? `\n${failures} failed, ${passed} passed` : `\nall ${passed} passed`);
process.exit(failures ? 1 : 0);
