// Plan check (perf audit E-01, E-02, E-06, E-20): seeds a scratch schema big enough for the planner to
// prefer indexes (60k items, 2k people, a word in a quarter of the items, vectors), runs each main search
// shape through the real code (hybridSearch, the entity timeline and its counts), records every SQL
// statement those send, EXPLAINs each one and fails on any read of a whole items, chunks or chunk_embeddings
// table (a Seq Scan, or an index walk expected to return half the table), unless a Limit stops it early.
// Since perf round 3 it also lists with no words (a read "with" past its read cap, a person in a sentence,
// lanes) and requires a lane's counts to be an index-only read of items_user_lane_idx. A 1M seed would take
// minutes, so the 60k seed stands in with sequential reads priced SCALE times higher (the bound it enforces:
// no statement reads half of items/chunks/chunk_embeddings outside a Limit, at any table size).
// A few seconds, on the test-only Postgres (SEARCHABLE_TEST_HOME / SEARCHABLE_TEST_PG_PORT), never ~/.searchable.
//
//   pnpm --filter @searchable/core check:plans        (CHECK_PLANS_VERBOSE=1 prints every plan)

import pg from "pg";
import { sql } from "drizzle-orm";
import { testDb } from "../test/helpers.js";
import { hybridSearch } from "../src/search/hybrid.js";
import { timeline } from "../src/time/timeline.js";
import { entityItemsSql, entityItemStats } from "../src/search/entity-items.js";
import { analyzeStale } from "../src/db/analyze.js";
import { LOCAL_MODEL } from "../src/embed/local-hash.js";
import { SAMPLE_SETTINGS } from "../src/settings.js";
import type { EngineCtx } from "../src/ctx.js";

const ITEMS = Number(process.env.CHECK_PLANS_ITEMS ?? 60_000);
const VERBOSE = !!process.env.CHECK_PLANS_VERBOSE;
const BIG = /\b(Seq Scan|Parallel Seq Scan|Index Scan|Index Only Scan|Bitmap Heap Scan|Parallel Bitmap Heap Scan|Parallel Index Scan)(?: Backward)?(?: using \S+)? on (items|chunks|chunk_embeddings)\b.*?rows=(\d+)/;
const SCALE = Number(process.env.CHECK_PLANS_SCALE ?? 10);
/** A scan that expects to read at least this share of its table reads it whole, whatever the access path. */
const WHOLE = 0.5;

/**
 * The reads of a whole big table in a plan: a Seq Scan, or any index or bitmap scan expected to return at
 * least half its rows (a full walk of an index is a scan too). Except a read directly under a Limit: it
 * stops after the first rows that match (a very common word's capped candidates), so it never reads it all.
 */
function bigScans(plan: string, rows: Map<string, number>): string[] {
  const lines = plan.split("\n");
  return lines.flatMap((l, n) => {
    const m = BIG.exec(l);
    if (!m) return [];
    const [, how, table, est] = m;
    const whole = /Seq Scan/.test(how!) || Number(est) >= WHOLE * (rows.get(table!) ?? Infinity);
    if (!whole) return [];
    const parent = lines.slice(0, n).reverse().find((p) => /->|^\S/.test(p) && p.search(/\S/) < l.search(/\S/));
    return parent && /\bLimit\b/.test(parent) ? [] : [`${how} on ${table} (${est} of ${rows.get(table!)} rows)`];
  });
}

const USER = "usr_plans";

// ---------- record the statements a call sends ----------
// each statement keeps the `set local` lines its transaction ran before it (the code prices paths out that way)
type Stmt = { text: string; values: unknown[]; sets: string[] };
const rec: Stmt[] = [];
let recording = false;
const sets = new WeakMap<object, string[]>();
const orig = pg.Client.prototype.query as unknown as (...a: unknown[]) => unknown;
(pg.Client.prototype as unknown as { query: (...a: unknown[]) => unknown }).query = function (this: object, cfg: unknown, values?: unknown, cb?: unknown) {
  const text = typeof cfg === "string" ? cfg : (cfg as { text?: string } | null)?.text;
  const vals = (typeof cfg === "object" && (cfg as { values?: unknown[] } | null)?.values) || (Array.isArray(values) ? values : []);
  if (text && /^\s*(begin|commit|rollback)\b/i.test(text)) sets.set(this, []);
  else if (text && /^\s*set local\b/i.test(text)) sets.set(this, [...(sets.get(this) ?? []), ...text.split(";").map((x) => x.trim()).filter(Boolean)]);
  else if (recording && text && /^\s*(with|select)\b/i.test(text)) rec.push({ text, values: vals as unknown[], sets: [...(sets.get(this) ?? [])] });
  return orig.call(this, cfg, values, cb);
};

const b = await testDb("check_plans");
const ctx: EngineCtx = { db: b.db, oneConnect: null, capability: b.capability, transport: null, settingsFor: async () => SAMPLE_SETTINGS, emit() {}, log() {}, now: () => new Date() };
const hybrid = b.capability.mode === "hybrid";
let failures = 0;
try {
  const t0 = Date.now();
  // ---------- seed ----------
  await b.db.execute(sql`insert into users (id, name, email, is_sample) values (${USER}, 'Plan Check', 'plans@acme.com', true)`);
  // words: "renewal" in a quarter of the items, a few hundred others, "brougham" in a handful
  await b.db.execute(sql`create table plan_words (id int primary key, w text)`);
  await b.db.execute(sql`insert into plan_words select g, 'word' || g from generate_series(1, 400) g`);
  await b.db.execute(sql`insert into entities (id, user_id, type, name, primary_email, item_count)
    select 'ent_p' || g, ${USER}, 'person', 'Person' || g || ' Plancheck', 'p' || g || '@acme.com', 15 from generate_series(1, 2000) g`);
  // a company with 100 people at it: "where are we with Globex" reads as a soft "with" (linked to Globex, to someone
  // at Globex, or naming it with no person linked), the shape that listed 260k of 1M items in 3.7 s (perf round 3)
  await b.db.execute(sql`insert into entities (id, user_id, type, name, domain, item_count) values ('ent_globex', ${USER}, 'company', 'Globex', 'globex.com', 20)`);
  await b.db.execute(sql`update entities set company_id = 'ent_globex' where user_id = ${USER} and type = 'person' and substr(id, 6)::int % 20 = 0`);
  await b.db.execute(sql`insert into entity_keys (entity_id, user_id, key) select id, user_id, 'email:' || primary_email from entities where user_id = ${USER} and primary_email is not null`);
  await b.db.execute(sql`insert into entity_keys (entity_id, user_id, key) values ('ent_globex', ${USER}, 'domain:globex.com'), ('ent_globex', ${USER}, 'name:globex')`);
  await b.db.execute(sql`insert into items (id, user_id, source_id, raw_item_id, external_id, platform, kind, title, body, container, group_key, facets, occurred_at, map_hash, body_hash, lane, local_date)
    select 'itm_p' || g, ${USER}, 'src_p' || (g % 4), 'raw_p' || g, 'e' || g,
      (array['gmail', 'slack', 'hubspot', 'google-calendar'])[1 + g % 4], (array['email_thread', 'message', 'deal', 'event'])[1 + g % 4],
      (select w from plan_words where id = 1 + (g * 7) % 400) || ' ' || (select w from plan_words where id = 1 + (g * 13) % 397) || case when g % 4 = 0 then ' renewal' else '' end || case when g % 5000 = 0 then ' brougham' else '' end,
      'Body ' || (select string_agg(w, ' ') from plan_words where id between 1 + g % 390 and 1 + g % 390 + 8) || case when g % 4 = 0 then ' renewal' else '' end || case when g % 3 = 0 then ' globex' else '' end,
      case when g % 4 = 1 then '#deals' end, case when g % 4 in (0, 1) then 'thr' || (g / 3) end,
      case when g % 4 = 3 then jsonb_build_object('start', now() - g * interval '1 hour') else '{}'::jsonb end,
      now() - g * interval '1 hour', 'm', 'b', (array['vip', 'needs_you', 'fyi', null])[1 + g % 4],
      case when g % 40 = 3 then to_char(now() - g * interval '1 hour', 'YYYY-MM-DD') end
    from generate_series(1, ${ITEMS}) g`);
  await b.db.execute(sql`insert into chunks (id, item_id, user_id, ord, text, text_hash, tokens) select 'chk_' || id, id, user_id, 0, title || ' ' || body, md5(id), 40 from items where user_id = ${USER}`);
  await b.db.execute(sql`insert into entity_links (item_id, entity_id, role, source_id) select id, 'ent_p' || (1 + (substr(id, 6)::int % 2000)), 'from', source_id from items where user_id = ${USER} and substr(id, 6)::int % 10 <> 0`);
  await b.db.execute(sql`insert into entity_links (item_id, entity_id, role, source_id) select id, 'ent_globex', 'mentioned', source_id from items where user_id = ${USER} and substr(id, 6)::int % 997 = 0`);
  if (hybrid) {
    await b.db.execute(sql`insert into chunk_embeddings (chunk_id, user_id, model, embedding)
      select c.id, ${USER}, ${LOCAL_MODEL}, (select array_agg(case when d % 97 = (substr(c.id, 10)::int % 97) then 1 else 0.01 end) from generate_series(1, 1536) d where d > -1)::vector
      from chunks c where c.user_id = ${USER} and substr(c.id, 10)::int % 15 = 0`);
  }
  // statistics and the visibility map, as autovacuum leaves a settled index (and db/analyze.ts after a big sync)
  for (const t of ["items", "chunks", "entity_links", "entities", ...(hybrid ? ["chunk_embeddings"] : [])]) await b.db.execute(sql.raw(`vacuum analyze ${t}`));
  await analyzeStale(b.db);
  console.log(`seeded ${ITEMS} items in ${Date.now() - t0} ms (${hybrid ? "hybrid" : "keyword-only"})`);

  // ---------- run each shape, explain every statement ----------
  const tableRows = new Map(((await b.db.execute(sql`select relname as t, reltuples::bigint as n from pg_class c join pg_namespace s on s.oid = c.relnamespace
    where s.nspname = current_schema() and relname in ('items', 'chunks', 'chunk_embeddings')`)).rows as { t: string; n: string }[]).map((x) => [x.t, Number(x.n)]));
  const explainer = new pg.Client({ connectionString: b.url, options: `-c search_path=${b.schema},public` });
  await explainer.connect();
  const check = async (label: string, run: () => Promise<unknown>) => {
    rec.length = 0;
    recording = true;
    try { await run(); } finally { recording = false; }
    let bad = 0;
    for (const s of rec) {
      const knn = /order by e\.embedding <=>/i.test(s.text);
      await explainer.query("begin");
      try {
        // a full read priced as if the tables were SCALE times bigger: at a few seconds of seeding the planner
        // would rightly read 60k rows whole where a real index of hundreds of thousands takes the index
        await explainer.query(`set local seq_page_cost = ${SCALE}`);
        for (const x of s.sets) await explainer.query(x);
        const e = await explainer.query({ text: `explain ${s.text}`, values: s.values as unknown[] });
        const plan = e.rows.map((r: { "QUERY PLAN": string }) => r["QUERY PLAN"]).join("\n");
        if (knn && !/chunk_embeddings_hnsw_idx/.test(plan)) { bad++; console.log(`FAIL ${label}: the neighbour read does not use chunk_embeddings_hnsw_idx\n${plan}\n`); }
        // a lane listing's counts by tool and kind come from items_user_lane_idx alone (migration 0011)
        if (/count\(\*\)/.test(s.text) && /group by 1, 2/.test(s.text) && /i\.lane = /.test(s.text) && !/Index Only Scan using items_user_lane_idx/.test(plan)) { bad++; console.log(`FAIL ${label}: a lane's counts do not read items_user_lane_idx alone\n${plan}\n`); }
        const scans = bigScans(plan, tableRows);
        if (scans.length) { bad++; console.log(`FAIL ${label}: ${scans.join(", ")}\n  ${s.text.replace(/\s+/g, " ").slice(0, 300)}\n${plan}\n`); }
        else if (VERBOSE) console.log(`ok ${label}: ${s.text.replace(/\s+/g, " ").slice(0, 120)}\n${plan}\n`);
      } finally { await explainer.query("rollback"); }
    }
    failures += bad;
    console.log(`${bad ? "FAIL" : "ok  "} ${label} (${rec.length} statements)`);
  };
  const search = (q: string) => () => hybridSearch(ctx, USER, { q, understand: true, fresh: true, limit: 30 });
  await check("keyword, a rare word", search("brougham"));
  await check("keyword, a word in a quarter of the items", search("renewal"));
  await check("keyword, two words", search("renewal word7"));
  await check("keyword, a phrase and OR", search("\"title word7\" OR brougham"));
  await check("keyword, a word no item holds", search("zzzzqqq"));
  await check("hybrid with filters: type and person", search("renewal type:deal from:p7@acme.com"));
  await check("hybrid with a date filter", search("renewal after:30d"));
  await check("hybrid with a channel filter", search("in:#deals renewal"));
  await check("title, a typo", search("renewl"));
  // a time sort with words reads every match in time order and counts them all (round 2, N2)
  const newest = (q: string) => () => hybridSearch(ctx, USER, { q, understand: true, fresh: true, limit: 30, sort: "newest" });
  await check("newest with words, a word in a quarter of the items", newest("renewal"));
  await check("newest with words, a rare word", newest("brougham"));
  await check("newest with two words and a date", newest("renewal word7 after:30d"));
  // filter-only listings (perf round 3): a read "with" over a large set, a person in a sentence, lanes
  const listing = (q: string, scope?: "deal", partial?: boolean) => async () => {
    const r = await hybridSearch(ctx, USER, { q, understand: true, fresh: true, limit: 30, ...(scope ? { scope } : {}) });
    if (partial !== undefined && !!r.partial !== partial) throw new Error(`"${q}": partial ${JSON.stringify(r.partial)}, expected ${partial}`);
    if (/with/.test(q) && !r.understood.some((u) => u.filter.startsWith("with:"))) throw new Error(`"${q}" was not read as a "with" (${JSON.stringify(r.understood)})`);
    return r;
  };
  await check("listing, a read \"with\" a company (soft with, past its read cap)", listing("where are we with globex", undefined, true));
  await check("listing, a read \"with\" in a tab", listing("where are we with globex", "deal"));
  await check("listing, words and a read \"with\"", listing("renewal with globex"));
  await check("listing, a read \"with\" a person", listing("anything with Person7 Plancheck"));
  await check("listing, a lane", listing("lane:needs-you"));
  await check("listing, a lane and a type", listing("is:vip type:deal"));
  await check("entity page: timeline, card count, per-tool counts", async () => {
    await timeline(ctx, USER, { entityId: "ent_p7", limit: 50 });
    await entityItemStats(ctx, ["ent_p7"]);
    await b.db.execute(sql`select platform, count(*)::int as count from items where id in (${entityItemsSql("ent_p7")}) and deleted_at is null group by platform`);
  });
  await explainer.end();
} finally {
  await b.done();
}
if (failures) {
  console.log(`\n${failures} statement(s) scan a big table. Fix the query or its index, then run this again.`);
  process.exit(1);
}
console.log("\nEvery search statement reads items, chunks and chunk_embeddings through an index.");
