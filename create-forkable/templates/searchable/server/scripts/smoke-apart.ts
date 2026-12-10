// E-43: the Acme sample and a real person share one database, and nothing crosses. A real person
// (signed in with One on a stubbed setup) indexes the very same Acme world as the sample, so every
// name overlaps: search, people, the change feed, the timeline, sources and freshness, the review
// queue, counts, an agent's MCP search and fetch, the embeddings, export and delete everything must
// each answer with that person's own rows only. A tmp SEARCHABLE_HOME, its own ports; no network.
//
//   SMOKE_PORT=52463 SMOKE_PG_PORT=55606 tsx scripts/smoke-apart.ts

import "@searchable/core/test-guard";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { and, eq } from "drizzle-orm";
import { createSampleSources, dbSchema, runSource, type Db } from "@searchable/core";
import { startServer } from "../src/node.js";
import { sidKey } from "../src/session.js";
import { issueAgentSignIn } from "../src/oauth.js";

const { users, sessions, connectUsers, sources, profileVersions } = dbSchema;
const PORT = Number(process.env.SMOKE_PORT ?? 52379);
const PG = Number(process.env.SMOKE_PG_PORT ?? 55457);
const home = mkdtempSync(join(tmpdir(), "search-smoke-apart-"));
let failures = 0, passed = 0;
const check = (name: string, ok: boolean, detail?: unknown) => {
  if (ok) passed++; else failures++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${!ok && detail !== undefined ? `  (${JSON.stringify(detail).slice(0, 500)})` : ""}`);
};

const server = await startServer({ env: { CONNECT: "own", HOME: home, PORT, PG_PORT: PG, SECRETS: "file", ENV_DIR: home, UI_URL: undefined, ONE_CLIENT_ID: undefined, PUBLIC_URL: `http://localhost:${PORT}` }, serveUi: false, startScheduler: false, log: () => {} });
// audit 3 High 5: a sign-in counts only on the app this server runs; the stub own app is "smoke-own-app"
server.deps.env.ONE_CLIENT_ID = "smoke-own-app";
const deps = server.deps;
const db = deps.db as Db;
const base = `http://localhost:${PORT}`;
const REAL = "usr_smoke_real";
const REAL_SID = "sid_smoke_real_person_0000000000000000";

const jars: Record<string, string> = { sample: "", real: `search_sid=${REAL_SID}` };
async function call(who: "sample" | "real", method: string, path: string, body?: unknown): Promise<{ status: number; json: any; buf: Buffer }> {
  const res = await fetch(`${base}/api/v1${path}`, { method, redirect: "manual", headers: { ...(body !== undefined ? { "content-type": "application/json" } : {}), ...(jars[who] ? { cookie: jars[who]! } : {}), ...(method !== "GET" ? { origin: base } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const set = res.headers.getSetCookie().find((c) => c.startsWith("search_sid="));
  if (set && who === "sample") jars.sample = set.split(";")[0]!;
  const buf = Buffer.from(await res.arrayBuffer());
  let json: any = null;
  try { json = JSON.parse(buf.toString("utf8")); } catch { /* binary */ }
  return { status: res.status, json, buf };
}
const n = async (q: string) => Number(((await db.$client.query(q)).rows[0] as { n: string }).n);

/** Every id in a response, by prefix, and whose it is. Ids of no one (gone) are ignored. */
const OWNER: Record<string, string> = { itm: "items", src: "sources", ent: "entities", thg: "things", mat: "entity_matches", chk: "chunks" };
async function owners(payload: unknown): Promise<{ ids: number; owners: Set<string> }> {
  const text = typeof payload === "string" ? payload : JSON.stringify(payload);
  const ids = [...new Set(text.match(/\b(itm|src|ent|thg|mat|chk)_[A-Za-z0-9]{6,}/g) ?? [])];
  const out = new Set<string>();
  for (const id of ids) {
    const t = OWNER[id.slice(0, 3)]!;
    const r = await db.$client.query<{ u: string }>(`select user_id as u from ${t} where id = $1`, [id]);
    if (r.rows[0]) out.add(r.rows[0].u);
  }
  return { ids: ids.length, owners: out };
}
async function onlyOwn(name: string, who: "sample" | "real", payload: unknown, needIds = true) {
  const me = who === "sample" ? "usr_sample" : REAL;
  const o = await owners(payload);
  check(`${name} (${who}): ${needIds ? `${o.ids} ids, ` : ""}all its own`, (!needIds || o.ids > 0) && [...o.owners].every((u) => u === me), { ids: o.ids, owners: [...o.owners] });
}

/** The sample bootstrap's order and passes, for the real person's own copy of the Acme world. */
async function indexAcmeFor(userId: string) {
  await createSampleSources(db, userId, { connections: deps.sample().world.connections });
  const rows = await db.select({ s: sources, v: profileVersions }).from(sources).innerJoin(profileVersions, eq(profileVersions.id, sources.profileVersionId)).where(and(eq(sources.userId, userId), eq(sources.mode, "fixture")));
  const ORDER = ["hubspot", "attio", "gmail", "outlook-mail", "google-calendar", "outlook-calendar", "notion", "linear", "slack", "teams", "granola"];
  const rank = (r: (typeof rows)[number]) => (r.v.json.entities?.directory ? 0 : r.v.json.entities?.is ? 1 : 2) * 100 + Math.max(0, ORDER.indexOf(r.s.platform));
  rows.sort((a, b) => rank(a) - rank(b) || a.v.json.id.localeCompare(b.v.json.id));
  for (const pass of [1, 2]) for (const r of rows) await runSource(deps.ctx, r.s.id, { trigger: pass === 1 ? "first" : "schedule" });
  await deps.scheduler.runWorkers(userId, { match: true }).catch(() => {});
}

async function mcp(token: string, name: string, args: Record<string, unknown>): Promise<any> {
  const res = await fetch(`${base}/mcp`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json", accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name, arguments: args } }) });
  return res.json();
}

try {
  // ---- two people, one world: the sample, and a real person with the same Acme data
  let r = await call("sample", "POST", "/sources/sample");
  check("the Acme sample signs in and indexes", r.status === 200 && r.json.sources.length >= 18, r.status);
  await db.insert(users).values({ id: REAL, name: "Dana Oyelaran", email: "dana@acme.com", isSample: false });
  await db.insert(connectUsers).values({ userId: REAL, reference: "ref:cu_smoke", connectUserId: "cu_smoke", clientId: "smoke-own-app" });
  await db.insert(sessions).values({ sid: sidKey(REAL_SID), userId: REAL });
  await indexAcmeFor(REAL);
  const realItems = await n(`select count(*) as n from items where user_id = '${REAL}'`);
  const sampleItems = await n(`select count(*) as n from items where user_id = 'usr_sample'`);
  check("both hold the same Acme world (every name overlaps)", realItems > 100 && realItems === sampleItems, { realItems, sampleItems });
  r = await call("real", "GET", "/me");
  check("the real person is signed in, not the sample", r.json?.user?.id === REAL && r.json.user.isSample === false, r.json?.user);

  // ---- every read answers with the reader's own rows
  for (const who of ["sample", "real"] as const) {
    for (const q of ["globex renewal", "priya", "acme", "meeting"]) {
      r = await call(who, "GET", `/search?q=${encodeURIComponent(q)}&limit=50`);
      await onlyOwn(`search "${q}"`, who, r.json);
    }
    r = await call(who, "GET", `/search?q=globex&consolidate=0&limit=50`);
    await onlyOwn("search unconsolidated", who, r.json);
    r = await call(who, "GET", "/search/count?q=globex");
    check(`count (${who}) answers`, r.status === 200, r.status);
    r = await call(who, "GET", "/entities?q=priya");
    await onlyOwn("people", who, r.json);
    const ent = r.json?.entities?.[0]?.id ?? r.json?.items?.[0]?.id ?? (JSON.stringify(r.json).match(/ent_[A-Za-z0-9]{6,}/) ?? [])[0];
    if (ent) { r = await call(who, "GET", `/entities/${ent}`); await onlyOwn("a person's page", who, r.json); r = await call(who, "GET", `/timeline?entityId=${ent}`); await onlyOwn("a person's timeline", who, r.json, false); }
    r = await call(who, "GET", `/changes?since=${encodeURIComponent(new Date(Date.now() - 3 * 86_400_000).toISOString())}&limit=200`);
    await onlyOwn("change feed", who, r.json);
    r = await call(who, "GET", "/timeline?q=globex");
    await onlyOwn("timeline", who, r.json);
    r = await call(who, "GET", "/sources");
    await onlyOwn("sources and freshness", who, r.json);
    r = await call(who, "GET", "/review");
    await onlyOwn("review queue", who, r.json, false);
    r = await call(who, "GET", "/recent-items");
    await onlyOwn("recent items", who, r.json, false);
    r = await call(who, "GET", "/suggest?q=pri");
    await onlyOwn("suggestions", who, r.json, false);
  }

  // ---- ids of the other one are not found
  const [sItem] = (await db.$client.query<{ id: string }>(`select id from items where user_id = 'usr_sample' and deleted_at is null limit 1`)).rows;
  const [rItem] = (await db.$client.query<{ id: string }>(`select id from items where user_id = '${REAL}' and deleted_at is null limit 1`)).rows;
  const [sEnt] = (await db.$client.query<{ id: string }>(`select id from entities where user_id = 'usr_sample' limit 1`)).rows;
  const [sSrc] = (await db.$client.query<{ id: string }>(`select id from sources where user_id = 'usr_sample' limit 1`)).rows;
  check("the real person cannot open a sample item", (await call("real", "GET", `/items/${sItem!.id}`)).status === 404);
  check("the sample cannot open a real item", (await call("sample", "GET", `/items/${rItem!.id}`)).status === 404);
  check("the real person cannot open a sample person", (await call("real", "GET", `/entities/${sEnt!.id}`)).status === 404);
  check("the real person cannot open or sync a sample source", (await call("real", "GET", `/sources/${sSrc!.id}`)).status === 404 && (await call("real", "POST", `/sources/${sSrc!.id}/sync`, {})).status === 404);

  // ---- an agent of each reads only its own account
  const realTok = (await issueAgentSignIn(deps, REAL, { agentId: "claude-code", clientName: "Searchable for Claude Code", resource: `${base}/mcp` })).tokens.access_token;
  const sampleTok = (await issueAgentSignIn(deps, "usr_sample", { agentId: "cursor", clientName: "Searchable for Cursor", resource: `${base}/mcp` })).tokens.access_token;
  for (const [who, tok] of [["real", realTok], ["sample", sampleTok]] as const) {
    const s = await mcp(tok, "search", { query: "globex renewal" });
    await onlyOwn("MCP search", who, s?.result);
    const sl = await mcp(tok, "list_sources", {});
    // list_sources carries no source ids since Improvement 12 (the REST /sources check above reads them)
    await onlyOwn("MCP list_sources", who, sl?.result, false);
    const other = who === "real" ? sItem!.id : rItem!.id;
    const f = await mcp(tok, "fetch", { id: other });
    const ft = JSON.stringify(f);
    check(`MCP fetch of the other one's item (${who}) finds nothing`, !ft.includes(other) || /not found|isError":true/i.test(ft), ft.slice(0, 300));
  }

  // ---- background work never spans the two
  check("every vector belongs to its chunk's person", (await n(`select count(*) as n from chunk_embeddings ce join chunks c on c.id = ce.chunk_id where ce.user_id <> c.user_id`)) === 0);
  check("every link joins one person's item to the same person's entity", (await n(`select count(*) as n from entity_links l join items i on i.id = l.item_id join entities e on e.id = l.entity_id where i.user_id <> e.user_id`)) === 0);
  check("every thing holds one person's items", (await n(`select count(*) as n from thing_members m join things t on t.id = m.thing_id join items i on i.id = m.item_id where t.user_id <> i.user_id or m.user_id <> t.user_id`)) === 0);
  check("every match pairs one person's entities", (await n(`select count(*) as n from entity_matches m join entities a on a.id = m.a_id join entities b on b.id = m.b_id where a.user_id <> b.user_id or m.user_id <> a.user_id`)) === 0);
  check("every merge stays within one person", (await n(`select count(*) as n from entities e join entities k on k.id = e.merged_into_id where e.user_id <> k.user_id`)) === 0);
  check("every change belongs to its item's person", (await n(`select count(*) as n from item_changes c join items i on i.id = c.item_id where c.user_id <> i.user_id`)) === 0);
  check("each person's or company's count is its own person's items", (await n(`select count(*) as n from entities e where e.merged_into_id is null and e.item_count > (select count(distinct i.id) from entity_links l join items i on i.id = l.item_id where l.entity_id = e.id and i.user_id = e.user_id and i.deleted_at is null)`)) === 0);

  // ---- export and delete answer only to the real person
  r = await call("sample", "GET", "/data/usage");
  check("Your data tells the sample it cannot export or delete", r.status === 200 && r.json.sampleKeptOut === true, r.json?.sampleKeptOut);
  r = await call("real", "GET", "/data/usage");
  check("the real person can", r.status === 200 && r.json.sampleKeptOut === false, r.json?.sampleKeptOut);
  r = await call("sample", "GET", "/data/export");
  check("the sample's session cannot export (403, plain words)", r.status === 403 && /Sign in with One/.test(r.json?.error?.message ?? ""), r.json);
  r = await call("real", "GET", "/data/export");
  const lines = gunzipSync(r.buf).toString("utf8").trim().split("\n");
  const rows = lines.slice(1).map((l) => JSON.parse(l) as { t: string; r: Record<string, unknown> });
  const sampleSources = new Set((await db.$client.query<{ id: string }>(`select id from sources where user_id = 'usr_sample'`)).rows.map((x) => x.id));
  const leaked = rows.filter((x) => x.r.user_id === "usr_sample" || x.r.id === "usr_sample" || (typeof x.r.source_id === "string" && sampleSources.has(x.r.source_id)));
  check("the real person's export carries no sample row", r.status === 200 && leaked.length === 0 && rows.some((x) => x.t === "items" && x.r.user_id === REAL), { leaked: leaked.slice(0, 3).map((x) => x.t), status: r.status });
  const header = JSON.parse(lines[0]!) as { tables: Record<string, number> };
  check("its header counts the real person's items only", header.tables.items === realItems, { header: header.tables.items, realItems });
  r = await call("sample", "POST", "/data/delete", { confirm: "delete everything" });
  check("the sample's session cannot delete everything (403)", r.status === 403, r.json);
  check("and nothing was deleted", (await n(`select count(*) as n from items where user_id = '${REAL}'`)) === realItems);
  r = await call("real", "POST", "/data/delete", { confirm: "delete everything" });
  check("the real person can delete everything", r.status === 200, r.json);
  check("nothing of the real person is left", (await n(`select count(*) as n from items where user_id = '${REAL}'`)) === 0 && (await n(`select count(*) as n from users where id = '${REAL}'`)) === 0);
  jars.sample = "";
  r = await call("sample", "POST", "/sources/sample");
  check("the Acme sample comes back after", r.status === 200 && (await n(`select count(*) as n from items where user_id = 'usr_sample'`)) > 100);
} catch (e) {
  failures++;
  console.log("FAIL threw", e);
} finally {
  await server.stop();
  rmSync(home, { recursive: true, force: true });
}
console.log(`\n${passed} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);
