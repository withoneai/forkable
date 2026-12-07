// Rows indexed before migration 0006 have no first-seen time (audit D). The fill after the migrations
// estimates it, bounded by what the item's own dates and its source's first good update allow, and marks
// it estimated so the change feed never lists it as new. Merge rehearsal 2 on a real index: dating old rows
// by their last index or fetch time made 2,606 re-fetched old records show as New; the seed below has
// such rows, and the old rule fails on it.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, describe, it } from "node:test";
import { sql } from "drizzle-orm";
import type { EngineCtx } from "../src/ctx.js";
import { runDemo, DEMO_USER } from "../src/sample/demo.js";
import { backfillFirstSeen, runMigrations } from "../src/db/client.js";
import { remapSource } from "../src/engine/run.js";
import { changes } from "../src/time/changes.js";
import { SAMPLE_SETTINGS } from "../src/settings.js";
import { testDb } from "./helpers.js";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const NOW = new Date("2026-12-03T11:05:00Z");

describe("first seen for an index from before 0006", () => {
  let b: Awaited<ReturnType<typeof testDb>>;
  let ctx: EngineCtx;
  const n = async (q: ReturnType<typeof sql>) => Number(((await b.db.execute(q)).rows[0] as { n: number }).n);
  // the state a pre-0006 index is in: no first-seen, indexed weeks ago
  // sources added 60 days ago, first good update the next day; a third of the records fetched again
  // (and re-indexed) in the last two days, as a real index has after its syncs
  const day = (d: number) => new Date(NOW.getTime() - d * 86_400_000).toISOString();
  const seedOld = async () => {
    await b.db.execute(sql`update sources set created_at = ${day(60)}::timestamptz where user_id = ${DEMO_USER}`);
    await b.db.execute(sql`update runs set started_at = ${day(59)}::timestamptz, finished_at = ${day(59)}::timestamptz + interval '5 minutes' where source_id in (select id from sources where user_id = ${DEMO_USER})`);
    await b.db.execute(sql`update items set first_seen_estimated = false, first_seen_at = null, indexed_at = ${day(30)}::timestamptz - (random() * interval '20 days') where user_id = ${DEMO_USER}`);
    await b.db.execute(sql`update raw_items set fetched_at = ${day(40)}::timestamptz where source_id in (select id from sources where user_id = ${DEMO_USER})`);
    await b.db.execute(sql`update items set indexed_at = ${day(1)}::timestamptz - (random() * interval '1 day') where user_id = ${DEMO_USER} and abs(hashtext(id)) % 3 = 0`);
    await b.db.execute(sql`update raw_items r set fetched_at = i.indexed_at from items i where i.raw_item_id = r.id and i.user_id = ${DEMO_USER} and abs(hashtext(i.id)) % 3 = 0`);
  };
  const weekAgo = () => new Date(NOW.getTime() - 7 * 86_400_000).toISOString();
  before(async () => {
    b = await testDb("firstseen");
    ctx = { db: b.db, oneConnect: null, capability: b.capability, transport: null, settingsFor: async () => SAMPLE_SETTINGS, emit() {}, log() {}, now: () => NOW };
    assert.equal((await runDemo({ db: b.db, capability: b.capability, root: ROOT, now: NOW, database: { kind: "embedded", version: b.serverVersion, port: b.port } }, () => {})).failures.length, 0);
  });
  after(async () => { await b.done(); });

  it("the old rule (last index or fetch time) would list re-fetched old records as new", async () => {
    await seedOld();
    const old = await n(sql`select count(*)::int as n from items i left join raw_items r on r.id = i.raw_item_id where i.user_id = ${DEMO_USER} and least(i.indexed_at, coalesce(r.fetched_at, i.indexed_at)) > ${weekAgo()}::timestamptz`);
    assert.ok(old > 10, `the seed has re-fetched old rows (${old})`);
    const file = readFileSync(resolve(ROOT, "packages/core/src/db/migrations/0009_time_indexes.sql"), "utf8");
    assert.ok(!/^\s*UPDATE/m.test(file), "0009 no longer fills first seen itself");
  });

  it("the fill bounds every row by its source and its own dates, and marks it estimated", async () => {
    await seedOld();
    const total = await n(sql`select count(*)::int as n from items where user_id = ${DEMO_USER}`);
    assert.equal(await backfillFirstSeen(b.db), total);
    assert.equal(await n(sql`select count(*)::int as n from items where first_seen_at is null`), 0);
    assert.equal(await n(sql`select count(*)::int as n from items where user_id = ${DEMO_USER} and not first_seen_estimated`), 0);
    // never before the source existed, never after when Searchable stored it
    assert.equal(await n(sql`select count(*)::int as n from items i join sources s on s.id = i.source_id where i.user_id = ${DEMO_USER} and i.first_seen_at < s.created_at`), 0);
    assert.equal(await n(sql`select count(*)::int as n from items i where i.user_id = ${DEMO_USER} and i.first_seen_at > i.indexed_at`), 0);
    // a record the source dates before its first good update: seen by the end of that update
    assert.equal(await n(sql`select count(*)::int as n from items i where i.user_id = ${DEMO_USER} and least(i.created_at_src, i.occurred_at) < ${day(59)}::timestamptz and i.first_seen_at > ${day(59)}::timestamptz + interval '5 minutes'`), 0);
    // a re-fetched record the source dates after that update: seen around its own date, not at the re-fetch
    const late = (await b.db.execute(sql`select i.first_seen_at as f, least(i.created_at_src, i.occurred_at) as own from items i where i.user_id = ${DEMO_USER} and abs(hashtext(i.id)) % 3 = 0
      and least(i.created_at_src, i.occurred_at) between ${day(50)}::timestamptz and ${day(3)}::timestamptz`)).rows as { f: Date | string; own: Date | string }[];
    assert.ok(late.length > 0, "the seed has re-fetched rows dated after the first update");
    for (const r of late) assert.ok(+new Date(r.f) <= +new Date(r.own), "first seen no later than the record's own date");
    // nothing estimated is "new"
    const feed = await changes(ctx, DEMO_USER, { since: weekAgo(), limit: 500 });
    assert.equal(feed.changes.filter((c) => c.change === "new").length, 0);
  });

  it("a database that applied 0009 earlier is filled after migrations, and the re-map that follows is not 'new'", async () => {
    await seedOld();
    await runMigrations(b.db, { schema: b.schema });
    assert.equal(await n(sql`select count(*)::int as n from items where first_seen_at is null`), 0);
    assert.equal(await backfillFirstSeen(b.db), 0, "idempotent");
    // the one-time re-map after the upgrade refreshes indexed_at on every row
    const srcs = (await b.db.execute(sql`select id from sources where user_id = ${DEMO_USER}`)).rows as { id: string }[];
    for (const s of srcs) {
      await b.db.execute(sql`update sources set map_hash = 'old' where id = ${s.id}`);
      await b.db.execute(sql`update items set map_hash = 'old', content_hash = null where source_id = ${s.id}`);
      await remapSource(ctx, s.id);
    }
    assert.ok(await n(sql`select count(*)::int as n from items where user_id = ${DEMO_USER} and indexed_at >= ${NOW.toISOString()}::timestamptz`) > 0, "the re-map touched the rows (stamped by the engine's clock, NOW)");
    const feed = await changes(ctx, DEMO_USER, { since: new Date(NOW.getTime() - 7 * 86_400_000).toISOString(), limit: 500 });
    assert.equal(feed.changes.filter((c) => c.change === "new").length, 0, "no old item shows up as new");
  });
});
