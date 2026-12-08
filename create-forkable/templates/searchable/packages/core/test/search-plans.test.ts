// Search plans (audit E-01, E-02): the keyword and meaning arms read their indexes instead of scanning
// everything a person owns. On the Acme sample (no cap is ever reached) each arm must return exactly what
// the old full-scan SQL returned, in the same order, for every sample query and filter below.
import assert from "node:assert/strict";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, describe, it } from "node:test";
import { sql, type SQL } from "drizzle-orm";
import { runDemo, DEMO_USER } from "../src/sample/demo.js";
import { buildFilters, hybridSearch, isPhrase, keywordIds, listingSet, terms, titleIds, vectorIds, PLAN_OPTS, TITLE_STRONG, VEC_MAX_DISTANCE } from "../src/search/hybrid.js";
import { hashEmbed, LOCAL_MODEL } from "../src/embed/local-hash.js";
import { vectorLiteral } from "../src/embed/index.js";
import { parseQuery } from "../src/query/parse.js";
import { SAMPLE_SETTINGS } from "../src/settings.js";
import type { EngineCtx } from "../src/ctx.js";
import { analyzeStale, isStale, maybeAnalyze, tableStats } from "../src/db/analyze.js";
import { entityItemsSql, entityItemStats } from "../src/search/entity-items.js";
import { timeline } from "../src/time/timeline.js";
import { testDb, seedUser } from "./helpers.js";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");

/** Sample queries: words, phrases, OR, a negation, names, and filters that cut the candidates. */
export const PLAN_QUERIES = [
  "globex", "globex renewal", "renewal OR pilot", "\"contract review\"", "renewal -globex", "priya", "pricing", "security review",
  "lunch", "onboarding", "initech pilot", "budget", "invoice overdue", "redline final", "multi-year discount", "hiring", "q3 roadmap",
  "type:deal globex", "from:priya renewal", "in:#deals pricing", "after:30d globex", "type:email security", "source:slack pricing",
  "lane:needs-you globex", "is:open renewal", "zzzzqqq",
];

/** The keyword arm as it was before E-01 (a scan of every item with a chunk probe each): the reference. */
async function keywordBefore(ctx: EngineCtx, where: SQL, q: string): Promise<string[]> {
  const r = await ctx.db.execute(sql`
    with q as (select websearch_to_tsquery('english', ${q}) as tq)
    select i.id from items i cross join q
    left join lateral (select max(ts_rank_cd(ch.tsv, q.tq)) as r from chunks ch where ch.item_id = i.id and ch.tsv @@ q.tq) c on true
    where ${where} and (i.tsv @@ q.tq or c.r is not null)
    order by greatest(ts_rank_cd(i.tsv, q.tq, 1), coalesce(c.r, 0)) desc, i.occurred_at desc
    limit 100`);
  return (r.rows as { id: string }[]).map((x) => x.id);
}

/** The meaning arm as it was before E-02 (exact distance to every vector, grouped by item): the reference. */
async function vectorBefore(ctx: EngineCtx, where: SQL, v: number[]): Promise<string[]> {
  const r = await ctx.db.execute(sql`
    select item_id as id from (
      select ch.item_id, min(e.embedding <=> ${vectorLiteral(v)}::vector) as d
      from chunk_embeddings e join chunks ch on ch.id = e.chunk_id join items i on i.id = ch.item_id
      where e.user_id = ${DEMO_USER} and e.model = ${LOCAL_MODEL} and ${where}
      group by ch.item_id having min(e.embedding <=> ${vectorLiteral(v)}::vector) < ${VEC_MAX_DISTANCE} order by d, ch.item_id limit 100) t`);
  return (r.rows as { id: string }[]).map((x) => x.id);
}

describe("search plans on the Acme sample (E-01, E-02)", () => {
  let b: Awaited<ReturnType<typeof testDb>>;
  let ctx: EngineCtx;
  before(async () => {
    b = await testDb("plans");
    ctx = { db: b.db, oneConnect: null, capability: b.capability, transport: null, settingsFor: async () => SAMPLE_SETTINGS, emit() {}, log() {}, now: () => new Date() };
    const r = await runDemo({ db: b.db, capability: b.capability, root: ROOT, database: { kind: "embedded", version: b.serverVersion, port: b.port } }, () => {});
    assert.deepEqual(r.failures, []);
  });
  after(async () => { await b.done(); });

  it("the keyword arm returns the same ids in the same order as the full scan", async () => {
    let compared = 0;
    for (const q of PLAN_QUERIES) {
      const parsed = parseQuery(q);
      const f = await buildFilters(ctx, DEMO_USER, parsed);
      const want = await keywordBefore(ctx, f.where, parsed.text);
      const got = (await keywordIds(ctx, DEMO_USER, f.where, parsed.text)).map((x) => x.id);
      assert.deepEqual(got, want, q);
      if (want.length) compared++;
    }
    assert.ok(compared >= 15, `most sample queries match something (${compared})`);
  });

  it("the keyword arm caps a very common word's candidates and still ranks them", async () => {
    const f = await buildFilters(ctx, DEMO_USER, parseQuery(""));
    const all = await keywordBefore(ctx, f.where, "globex");
    const capped = (await keywordIds(ctx, DEMO_USER, f.where, "globex", 4)).map((x) => x.id);
    assert.ok(capped.length >= 4 && capped.length <= 4 + 4 + 1, `newest 4 + title 4 + 1 chunk (${capped.length})`);
    for (const id of capped) assert.ok(all.includes(id), id);
  });
  it("the meaning arm returns the same ids in the same order as the exact scan", async () => {
    let compared = 0;
    for (const q of PLAN_QUERIES) {
      const parsed = parseQuery(q);
      const f = await buildFilters(ctx, DEMO_USER, parsed);
      const v = hashEmbed(parsed.text || q);
      const want = await vectorBefore(ctx, f.where, v);
      // the default first pass, a tiny one that has to read more, and one small enough to take the exact path
      for (const first of [undefined, 20, 2]) {
        const got = (await vectorIds(ctx, DEMO_USER, LOCAL_MODEL, v, f.where, f.extra, first)).map((x) => x.id);
        if (first === 2 && !f.extra) continue; // no filter: the exact path is never taken, two passes of 2 and 20 are a partial answer
        assert.deepEqual(got, want, `${q} (first pass ${first ?? "default"})`);
      }
      if (want.length) compared++;
    }
    assert.ok(compared >= 15, `most sample queries have neighbours (${compared})`);
  });

  it("the meaning arm reads the HNSW index", async () => {
    const v = vectorLiteral(hashEmbed("globex renewal"));
    const plan = await b.db.transaction(async (tx) => {
      // the sample is tiny, so the planner would rightly sort it in memory: price that out to see what the big-index plan reads
      await tx.execute(sql`set local enable_seqscan = off`);
      await tx.execute(sql`set local enable_sort = off`);
      return ((await tx.execute(sql`explain select e.chunk_id from chunk_embeddings e where e.user_id = ${DEMO_USER} and e.model = ${LOCAL_MODEL} order by e.embedding <=> ${v}::vector limit 400`)).rows as { "QUERY PLAN": string }[]).map((r) => r["QUERY PLAN"]).join("\n");
    });
    assert.match(plan, /chunk_embeddings_hnsw_idx/);
  });
  it("date filters keep the same items with their wider plain range (planner help only)", async () => {
    const ids = async (q: string) => {
      const f = await buildFilters(ctx, DEMO_USER, parseQuery(q), { tz: "Asia/Qatar" });
      return ((await b.db.execute(sql`select i.id from items i where ${f.where} order by i.id`)).rows as { id: string }[]).map((x) => x.id);
    };
    for (const q of ["after:30d", "before:2026-01-01", "on:today", "after:7d before:today", "before:90d", "on:tomorrow", "after:2025-06-01", "on:yesterday", "type:meeting after:1d"]) {
      const withBounds = await ids(q);
      PLAN_OPTS.dateBounds = false;
      try { assert.deepEqual(withBounds, await ids(q), q); } finally { PLAN_OPTS.dateBounds = true; }
    }
  });
  it("a listing with no words (a read \"with\", a lane, filters) is the same page and counts as reading every item (perf round 3)", async () => {
    const cases: { q: string; scope?: "email_thread" | "note" }[] = [
      "where are we with globex", "notes with Priya", "lunch with Anika", "meetings with theo", "anything with initech", "what is new with hannah",
      "with globex", "lane:needs-you", "lane:vip", "type:email", "from:priya", "is:unread", "type:deal", "is:open", "in:#deals", "type:task is:open",
    ].map((q): { q: string; scope?: "email_thread" | "note" } => ({ q })).concat([{ q: "where are we with globex", scope: "email_thread" }, { q: "lane:needs-you", scope: "note" }]);
    const shape = (r: Awaited<ReturnType<typeof hybridSearch>>) => ({
      ids: r.results.map((x) => x.id), total: r.total, counts: r.counts, hiddenBy: r.hiddenBy, hiddenByFilters: r.hiddenByFilters,
      fallback: r.fallback, unmatched: r.unmatched, topRows: r.topRows, suggestion: r.suggestion?.text ?? null,
    });
    let soft = 0, listed = 0;
    for (const c of cases) {
      const req = { q: c.q, understand: true, ...(c.scope ? { scope: c.scope } : {}), limit: 200 };
      const got = await hybridSearch(ctx, DEMO_USER, req);
      PLAN_OPTS.listing = false;
      let want;
      try { want = await hybridSearch(ctx, DEMO_USER, req); } finally { PLAN_OPTS.listing = true; }
      assert.deepEqual(shape(got), shape(want), c.q + (c.scope ? ` (${c.scope})` : ""));
      assert.equal(got.partial ?? null, null, c.q);
      if (got.understood.some((u) => u.filter.startsWith("with:"))) soft++;
      if (got.results.length) listed++;
    }
    assert.ok(soft >= 4, `sentences read as a soft "with" (${soft})`);
    assert.ok(listed >= 12, `most listings list something (${listed})`);
  });

  it("past its read cap a listing is the newest items, says so, and keeps exact counts when it can", async () => {
    const f = await buildFilters(ctx, DEMO_USER, parseQuery("type:email"));
    const all = ((await b.db.execute(sql`select i.id from items i where ${f.where} order by i.occurred_at desc nulls last`)).rows as { id: string }[]).map((x) => x.id);
    assert.ok(all.length > 6, `sample mail (${all.length})`);
    const capped = await listingSet(ctx, f, 5);
    assert.equal(capped.partial, true);
    const got = ((await b.db.execute(sql`select i.id from items i where ${capped.where} order by i.occurred_at desc nulls last`)).rows as { id: string }[]).map((x) => x.id);
    assert.deepEqual(got, all.slice(0, 5));
    const whole = await listingSet(ctx, f, all.length);
    assert.equal(whole.partial, false);
    PLAN_OPTS.listingRead = 5;
    try {
      const r = await hybridSearch(ctx, DEMO_USER, { q: "type:email", understand: true });
      assert.equal(r.partial?.reason, "newest");
      assert.equal(r.partial?.read, 5);
      assert.equal(r.partial?.countsExact, true);
      assert.match(r.partial!.text, /^More than 5 items match these filters; the \d+ listed are the newest of them, not all\. Add a word/);
      assert.ok(r.partial!.text.includes(` ${r.results.length} listed`), "the note names the rows the page has (B15 item 12)");
      // round 2: the total is the exact count when it came quickly, never the rows read
      assert.equal(r.partial?.matches, r.total);
      assert.equal(r.total, r.counts.scope.all);
      assert.equal(r.counts.scope.email_thread, (await hybridSearch(ctx, DEMO_USER, { q: "type:email", understand: true, limit: 1 })).counts.scope.email_thread);
      // a read "with" past its cap: the counts are of the items read, and the text says so
      const w = await hybridSearch(ctx, DEMO_USER, { q: "where are we with globex", understand: true });
      assert.equal(w.partial?.countsExact, false);
      assert.match(w.partial!.text, /and the counts are of the newest too\./);
      assert.doesNotMatch(w.partial!.text, /[\u2013\u2014!]/);
    } finally { PLAN_OPTS.listingRead = 2000; }
  });

  it("the title arm ranks the titles holding a word when there are enough, the same as every title (perf round 3)", async () => {
    let strongPath = 0, compared = 0;
    const qs = [...PLAN_QUERIES, "acme", "globex", "renewal", "priya", "initech", "q3", "secuirty reviw", "globx"];
    for (const q of qs) {
      const parsed = parseQuery(q);
      const ts = terms(parsed.text);
      if (!ts.length || ts.length > 3) continue;
      const f = await buildFilters(ctx, DEMO_USER, parsed);
      const want = (await titleIds(ctx, f.where, ts.join(" "), 0)).map((x) => x.id);
      const got = (await titleIds(ctx, f.where, ts.join(" "))).map((x) => x.id);
      assert.deepEqual(got, want, q);
      if (want.length) compared++;
      const n = (await b.db.execute(sql`select count(*)::int as n from items i where to_tsvector('english', search_unaccent(coalesce(i.title, ''))) @@ to_tsquery('english', ${ts.map((w) => `'${w.replace(/[^\p{L}\p{N}]+/gu, "")}'`).join(" | ")}) and ${f.where}`)).rows[0] as { n: number };
      if (n.n >= TITLE_STRONG) strongPath++;
    }
    assert.ok(compared >= 10, `title matches compared (${compared})`);
    assert.ok(strongPath >= 3, `queries the ranked-among-word-hits path answered (${strongPath})`);
  });

  it("analyzes the big tables whose statistics are missing, once, and then leaves them", async () => {
    const before = await tableStats(b.db);
    assert.ok(before.some((t) => t.table === "items") && before.some((t) => t.table === "chunk_embeddings"), JSON.stringify(before));
    await analyzeStale(b.db);
    const after = await tableStats(b.db);
    for (const t of after) assert.equal(isStale(t), false, `${t.table} ${JSON.stringify(t)}`);
    assert.ok((after.find((t) => t.table === "items")?.rows ?? 0) > 100, `items has its real row count ${JSON.stringify(after)}`);
    assert.deepEqual(await analyzeStale(b.db), [], "nothing left to analyze");
    assert.ok(isStale({ table: "items", analyzed: false, rows: 82_000, changed: 0 }), "lost counters count as missing");
    assert.ok(isStale({ table: "items", analyzed: true, rows: 10_000, changed: 2_500 }));
    assert.ok(!isStale({ table: "items", analyzed: true, rows: 10_000, changed: 900 }));
    assert.ok(isStale({ table: "items", analyzed: true, rows: 6, changed: 627 }), "a table analyzed while nearly empty");
    const t0 = 1_000_000_000;
    await maybeAnalyze(b.db, undefined, t0);
    assert.deepEqual(await maybeAnalyze(b.db, undefined, t0 + 1000), [], "throttled");
  });
});

describe("a person with 70,000 linked items (E-20)", () => {
  let b: Awaited<ReturnType<typeof testDb>>;
  let ctx: EngineCtx;
  before(async () => {
    b = await testDb("plans_links", { keyword: true });
    ctx = { db: b.db, oneConnect: null, capability: b.capability, transport: null, settingsFor: async () => SAMPLE_SETTINGS, emit() {}, log() {}, now: () => new Date() };
    await seedUser(b.db, "usr_big");
    await b.db.execute(sql`insert into entities (id, user_id, type, name) values ('ent_big', 'usr_big', 'person', 'Bea Busy')`);
    await b.db.execute(sql`insert into items (id, user_id, source_id, raw_item_id, external_id, platform, kind, title, body, facets, occurred_at, map_hash, body_hash)
      select 'itm_big_' || g, 'usr_big', 'src_big_' || (g % 3), 'raw_big_' || g, 'ext' || g, (array['gmail', 'slack', 'hubspot'])[1 + g % 3], 'message', 'Note ' || g, '', '{}'::jsonb,
        ${new Date().toISOString()}::timestamptz - g * interval '1 minute', 'm', 'b' -- the engine's clock: the timeline splits past from ahead by ctx.now()
      from generate_series(1, 70000) g`);
    await b.db.execute(sql`insert into entity_links (item_id, entity_id, role, source_id) select 'itm_big_' || g, 'ent_big', case when g = 1 then 'is' else 'to' end, 'src_big_' || (g % 3) from generate_series(1, 70000) g`);
  });
  after(async () => { await b.done(); });

  it("the timeline, the card count and the per-tool counts answer in SQL, with no list of ids", async () => {
    const tl = await timeline(ctx, "usr_big", { entityId: "ent_big", limit: 50 });
    assert.equal(tl.past.length, 50);
    assert.equal(tl.pastTotal, 69_999, "every linked item but its own record");
    assert.equal(tl.past[0]!.id, "itm_big_2", "newest first, its own record left out");
    assert.equal((await entityItemStats(ctx, ["ent_big"])).get("ent_big")?.count, 70_000);
    const per = (await b.db.execute(sql`select platform, count(*)::int as n from items where id in (${entityItemsSql("ent_big")}) and deleted_at is null group by platform order by platform`)).rows as { platform: string; n: number }[];
    assert.deepEqual(per.map((x) => [x.platform, Number(x.n)]), [["gmail", 23_333], ["hubspot", 23_333], ["slack", 23_334]]);
  });
});

describe("phrase queries read the GIN index (1M measure)", () => {
  it("a quoted run of two or more words is a phrase; one quoted word or loose words are not", () => {
    for (const q of ['"final redline"', 'globex "contract review" -acme', '"a  b"']) assert.equal(isPhrase(q), true, q);
    for (const q of ["final redline", '"globex"', "renewal OR pilot", '"" x']) assert.equal(isPhrase(q), false, q);
  });
});

