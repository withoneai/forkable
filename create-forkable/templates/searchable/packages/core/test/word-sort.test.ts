// Time sort with words (round 2, N2 / B5) on the Acme sample: every item with the words in time order,
// a true total, narrower windows never count more than wider ones, and two words require both.
import assert from "node:assert/strict";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, describe, it } from "node:test";
import { sql } from "drizzle-orm";
import type { EngineCtx } from "../src/ctx.js";
import { runDemo, DEMO_USER } from "../src/sample/demo.js";
import { hybridSearch, PLAN_OPTS, WORD_CAPS } from "../src/search/hybrid.js";
import { SAMPLE_SETTINGS } from "../src/settings.js";
import { testDb } from "./helpers.js";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");

describe("time sort with words", () => {
  let b: Awaited<ReturnType<typeof testDb>>;
  let ctx: EngineCtx;
  const saved = { ...WORD_CAPS };
  const withWords = async (q: string): Promise<string[]> => ((await b.db.execute(sql`select i.id from items i where i.user_id = ${DEMO_USER} and i.deleted_at is null and i.directory = false
    and (i.tsv @@ websearch_to_tsquery('english', ${q}) or to_tsvector('english', search_unaccent(coalesce(i.title, ''))) @@ websearch_to_tsquery('english', ${q}))`)).rows as { id: string }[]).map((r) => r.id);
  before(async () => {
    b = await testDb("word_sort");
    ctx = { db: b.db, oneConnect: null, capability: b.capability, transport: null, settingsFor: async () => SAMPLE_SETTINGS, emit() {}, log() {}, now: () => new Date() };
    const r = await runDemo({ db: b.db, capability: b.capability, root: ROOT, database: { kind: "embedded", version: b.serverVersion, port: b.port } }, () => {});
    assert.deepEqual(r.failures, []);
  });
  after(async () => { Object.assign(WORD_CAPS, saved); await b.done(); });

  it("lists every item with the word, newest first, and the total is all of them", async () => {
    const want = await withWords("renewal");
    assert.ok(want.length >= 4, `the sample has renewal in ${want.length} items`);
    const r = await hybridSearch(ctx, DEMO_USER, { q: "renewal", sort: "newest", limit: 200, consolidate: false });
    assert.deepEqual(new Set(r.results.map((x) => x.id)), new Set(want));
    assert.equal(r.total, want.length);
  });

  it("past its read, the total still counts every match and the page says what it read", async () => {
    const want = await withWords("renewal");
    const full = await hybridSearch(ctx, DEMO_USER, { q: "renewal", sort: "newest", limit: 200, consolidate: false });
    Object.assign(WORD_CAPS, { timeRead: 2, timeReadMax: 2 });
    try {
      const r = await hybridSearch(ctx, DEMO_USER, { q: "renewal", sort: "newest", limit: 2, consolidate: false });
      assert.equal(r.total, want.length);
      assert.equal(r.partial?.reason, "newest");
      assert.equal(r.partial?.matches, want.length);
      assert.deepEqual(r.results.map((x) => x.id), full.results.slice(0, 2).map((x) => x.id), "the newest two are the first two of the whole list");
    } finally { Object.assign(WORD_CAPS, saved); }
  });

  it("best first past its ranked pool says how many have the words", async () => {
    const want = await withWords("renewal");
    Object.assign(WORD_CAPS, { ranked: 2 });
    try {
      const r = await hybridSearch(ctx, DEMO_USER, { q: "renewal", limit: 10, consolidate: false });
      assert.equal(r.partial?.reason, "ranked");
      assert.equal(r.partial?.matches, want.length);
      assert.match(r.partial!.text, /Sort by newest/);
    } finally { Object.assign(WORD_CAPS, saved); }
  });

  it("a narrower window never counts more than a wider one", async () => {
    const all = await hybridSearch(ctx, DEMO_USER, { q: "renewal", sort: "newest", limit: 1 });
    const recent = await hybridSearch(ctx, DEMO_USER, { q: "renewal", sort: "newest", limit: 1, since: new Date(Date.now() - 30 * 86_400_000).toISOString() });
    const older = await hybridSearch(ctx, DEMO_USER, { q: "renewal", sort: "newest", limit: 1, until: new Date(Date.now() - 30 * 86_400_000).toISOString() });
    assert.ok(recent.total <= all.total && older.total <= all.total, `${recent.total} and ${older.total} within ${all.total}`);
  });

  it("two words in time order are items with both words, not a near meaning match", async () => {
    const both = new Set(await withWords("globex renewal"));
    const r = await hybridSearch(ctx, DEMO_USER, { q: "globex renewal", sort: "newest", limit: 50, consolidate: false });
    assert.ok(r.results.length > 0);
    for (const x of r.results) assert.ok(both.has(x.id), `${x.title} has both words`);
    assert.equal(r.total, both.size);
  });

  it("words in Arabic and Chinese are searched like any others (round 2, N7)", async () => {
    const two = (await b.db.execute(sql`select id from items where user_id = ${DEMO_USER} and kind = 'email_thread' and deleted_at is null order by id limit 2`)).rows as { id: string }[];
    await b.db.execute(sql`update items set body = body || ' مرحبا بكم في الدوحة، نراكم في الاجتماع' where id = ${two[0]!.id}`);
    await b.db.execute(sql`update items set title = '中文测试资料 Acme', body = body || ' 我们下周讨论中文测试资料' where id = ${two[1]!.id}`);
    const ar = await hybridSearch(ctx, DEMO_USER, { q: "مرحبا", limit: 10 });
    assert.ok(ar.results.some((x) => x.id === two[0]!.id), "the Arabic greeting finds its mail");
    assert.ok(!ar.suggestion || ar.suggestion.kind !== "no_words");
    const ar2 = await hybridSearch(ctx, DEMO_USER, { q: "الدوحة", sort: "newest", limit: 10 });
    assert.deepEqual(ar2.results.map((x) => x.id), [two[0]!.id]);
    const zh = await hybridSearch(ctx, DEMO_USER, { q: "中文", limit: 10 });
    assert.ok(zh.results.some((x) => x.id === two[1]!.id), "a Chinese word at the start of a run finds it");
    assert.equal((await hybridSearch(ctx, DEMO_USER, { q: "中文 测试", limit: 10 })).total >= 0, true);
  });

  it("only common words: nothing to search for, and the page says so (round 2, B13)", async () => {
    for (const q of ["the", "of the", "what about"]) {
      const r = await hybridSearch(ctx, DEMO_USER, { q, limit: 10 });
      assert.equal(r.total, 0, q);
      assert.equal(r.suggestion?.kind, "no_words", q);
      assert.match(r.suggestion!.text, /too common/);
    }
    const f = await hybridSearch(ctx, DEMO_USER, { q: "the type:deal", limit: 10 });
    assert.ok(f.total > 0, "with a filter, the filter lists");
  });

  it("a quoted phrase nobody wrote finds nothing, never any one of its words (round 2, B13)", async () => {
    const r = await hybridSearch(ctx, DEMO_USER, { q: '"globex zebra renewal quantum"', limit: 10 });
    assert.equal(r.total, 0);
    assert.equal(r.fallback, null);
  });

  it("debug says why each row matched and the pools (round 2, B13)", async () => {
    const r = await hybridSearch(ctx, DEMO_USER, { q: "globex renewal", limit: 5, debug: true });
    assert.ok(r.debug && r.debug.pools.keyword > 0 && typeof r.debug.relevance.vecClose === "number");
    assert.ok(r.results.length && r.results.every((x) => x.debug && ["words", "title", "exact", "meaning", "loose"].includes(x.debug.matchedBy)));
    const plain = await hybridSearch(ctx, DEMO_USER, { q: "globex renewal", limit: 5 });
    assert.equal(plain.debug, undefined);
    assert.ok(plain.results.every((x) => x.debug === undefined));
  });

  it("is:open is unfinished work with a status, by the tool's own state type, never mail (round 2, N4)", async () => {
    const t = (await b.db.execute(sql`select id from items where user_id = ${DEMO_USER} and kind = 'task' and deleted_at is null order by id limit 4`)).rows as { id: string }[];
    assert.ok(t.length >= 4, "the sample has four tasks");
    await b.db.execute(sql`update items set status = 'Released to Customers', facets = facets || '{"state": "Released to Customers", "stateType": "completed"}'::jsonb where id = ${t[0]!.id}`);
    await b.db.execute(sql`update items set status = 'Shipped', facets = facets - 'stateType' - 'state' where id = ${t[1]!.id}`);
    await b.db.execute(sql`update items set status = null, facets = facets - 'stateType' - 'state' where id = ${t[2]!.id}`);
    await b.db.execute(sql`update items set status = 'In Review', facets = facets || '{"state": "In Review", "stateType": "started"}'::jsonb where id = ${t[3]!.id}`);
    const open = await hybridSearch(ctx, DEMO_USER, { q: "is:open", limit: 200, consolidate: false });
    const ids = new Set(open.results.map((x) => x.id));
    assert.ok(open.results.every((x) => x.kind === "task" || x.kind === "deal"), `only work with a status: ${[...new Set(open.results.map((x) => x.kind))]}`);
    assert.ok(!ids.has(t[0]!.id), "released (completed state type) is finished");
    assert.ok(!ids.has(t[1]!.id), "shipped is finished");
    assert.ok(!ids.has(t[2]!.id), "no status is not open");
    assert.ok(ids.has(t[3]!.id), "in review is open");
    const closed = await hybridSearch(ctx, DEMO_USER, { q: "status:closed", limit: 200, consolidate: false });
    const cids = new Set(closed.results.map((x) => x.id));
    assert.ok(cids.has(t[0]!.id) && cids.has(t[1]!.id) && !cids.has(t[2]!.id) && !cids.has(t[3]!.id));
  });

  it("a filter listing longer than the rows it reads still states its true total (round 2, N2)", async () => {
    const all = await hybridSearch(ctx, DEMO_USER, { q: "type:mail", limit: 200, consolidate: false });
    const was = PLAN_OPTS.listRows;
    try {
      PLAN_OPTS.listRows = 3;
      const r = await hybridSearch(ctx, DEMO_USER, { q: "type:mail", limit: 2, consolidate: false });
      assert.ok(all.total > 5);
      assert.equal(r.total, all.total);
      const deep = await hybridSearch(ctx, DEMO_USER, { q: "type:mail", limit: 2, offset: 4, consolidate: false });
      assert.equal(deep.results.length, 2, "a deeper page reads deeper");
    } finally { PLAN_OPTS.listRows = was; }
  });
});
