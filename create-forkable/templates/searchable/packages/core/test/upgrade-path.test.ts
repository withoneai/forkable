// The upgrade a forker meets (upgrade path): an index from an older version (an old map on every source,
// nothing grouped) is brought up to date by the next runs. Every source re-maps at once, so two re-maps
// must never deadlock on the people they share; an interrupted re-map or grouping pass resumes where it
// was; the end state equals a clean index; catchingUp() reports the way there and is null at the end.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, describe, it } from "node:test";
import { sql } from "drizzle-orm";
import type { EngineCtx } from "../src/ctx.js";
import { runDemo, DEMO_USER } from "../src/sample/demo.js";
import { remapSource } from "../src/engine/run.js";
import { catchingUp } from "../src/engine/upgrade.js";
import { consolidateAll, consolidatePending } from "../src/consolidate/cluster.js";
import { SAMPLE_SETTINGS } from "../src/settings.js";
import { testDb } from "./helpers.js";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const NOW = new Date("2026-12-03T11:05:00Z");

describe("upgrade path: an index from an older version", () => {
  let b: Awaited<ReturnType<typeof testDb>>;
  let ctx: EngineCtx;
  const logs: string[] = [];
  const n = async (q: ReturnType<typeof sql>) => Number(((await b.db.execute(q)).rows[0] as { n: number }).n);
  const counts = async () => ({
    things: await n(sql`select count(*)::int as n from things where user_id = ${DEMO_USER}`),
    members: await n(sql`select count(*)::int as n from thing_members where user_id = ${DEMO_USER}`),
    // keys of live items (a record tombstoned after it was keyed keeps its rows until it changes again)
    keys: await n(sql`select count(*)::int as n from identity_keys k join items i on i.id = k.item_id and i.deleted_at is null where k.user_id = ${DEMO_USER}`),
    orphans: await n(sql`select count(*)::int as n from thing_members m where not exists (select 1 from things t where t.id = m.thing_id)`),
    dated: await n(sql`select count(*)::int as n from items where user_id = ${DEMO_USER} and (date_kind is not null or local_date is not null or created_at_src is not null)`),
  });
  // the state a 0.1.1 index wakes up in: every source and item on an old map, nothing grouped, named times empty
  const ungroup = async () => {
    await b.db.execute(sql`delete from thing_members where user_id = ${DEMO_USER}`);
    await b.db.execute(sql`delete from things where user_id = ${DEMO_USER}`);
    await b.db.execute(sql`delete from identity_keys where user_id = ${DEMO_USER}`);
    await b.db.execute(sql`update items set keyed_hash = null where user_id = ${DEMO_USER}`);
    await b.db.execute(sql`insert into catch_up (user_id, reason) values (${DEMO_USER}, 'grouping') on conflict do nothing`);
  };
  const makeOld = async () => {
    await b.db.execute(sql`delete from thing_members where user_id = ${DEMO_USER}`);
    await b.db.execute(sql`delete from things where user_id = ${DEMO_USER}`);
    await b.db.execute(sql`delete from identity_keys where user_id = ${DEMO_USER}`);
    await b.db.execute(sql`delete from consolidation_links where user_id = ${DEMO_USER} and decided_by = 'rule'`);
    await b.db.execute(sql`update sources set map_hash = 'old' where user_id = ${DEMO_USER}`);
    await b.db.execute(sql`update items set map_hash = 'old', content_hash = 'old', keyed_hash = null, created_at_src = null, occurred_end = null, due_at = null, src_tz = null, date_kind = null, local_date = null where user_id = ${DEMO_USER}`);
    // migration 0017's own insert marks who still has items to group
    const file = readFileSync(resolve(ROOT, "packages/core/src/db/migrations/0017_catch_up.sql"), "utf8");
    for (const stmt of file.split("--> statement-breakpoint").map((s) => s.trim()).filter((s) => /^(--[^\n]*\n)*INSERT/.test(s))) await b.db.execute(sql.raw(stmt));
  };
  const sourceIds = async () => ((await b.db.execute(sql`select id from sources where user_id = ${DEMO_USER} order by id`)).rows as { id: string }[]).map((r) => r.id);
  let clean: Awaited<ReturnType<typeof counts>>;

  before(async () => {
    b = await testDb("upgrade");
    ctx = { db: b.db, oneConnect: null, capability: b.capability, transport: null, settingsFor: async () => SAMPLE_SETTINGS, emit() {}, log: (l: string) => { logs.push(l); }, now: () => NOW };
    assert.equal((await runDemo({ db: b.db, capability: b.capability, root: ROOT, now: NOW, database: { kind: "embedded", version: b.serverVersion, port: b.port } }, () => {})).failures.length, 0);
    await consolidateAll(ctx, DEMO_USER);
    clean = await counts();
    assert.ok(clean.things > 0 && clean.dated > 0, "the sample has grouped rows and named times to lose");
    assert.equal(clean.orphans, 0);
  });
  after(async () => { await b.done(); });

  it("reports what is left after an update, from the database alone", async () => {
    await makeOld();
    const c = await catchingUp(ctx, DEMO_USER, { fresh: true });
    assert.ok(c, "catching up");
    assert.equal(c.reread.left, c.reread.total, "every stored record waits for the new map");
    assert.equal(c.grouping.left, c.grouping.total, "every item waits to be grouped");
    assert.equal(c.percent, 0);
    assert.equal(c.staleSourceIds.length, (await sourceIds()).length);
    assert.match(c.line, /^Searchable is bringing your index up to date \(0%\): re-reading [\d,]+ stored records and grouping [\d,]+ items/);
    assert.doesNotMatch(c.line, /[–—!]/);
  });

  it("every source re-maps at once without a deadlock, and an interrupted grouping pass resumes", async () => {
    logs.length = 0;
    // all at once, as the scheduler does after an update (it allows 4; all of them is harder)
    await Promise.all((await sourceIds()).map((id) => remapSource(ctx, id)));
    assert.deepEqual(logs.filter((l) => /re-map (skipped|will retry)|deadlock/.test(l)), [], "no record refused by another writer");
    assert.equal(await n(sql`select count(*)::int as n from items where user_id = ${DEMO_USER} and map_hash = 'old' and deleted_at is null`), 0);
    assert.equal(await n(sql`select count(*)::int as n from sources where user_id = ${DEMO_USER} and map_hash = 'old'`), 0);
    // remapSource groups what it touched; take that back to test the grouping backfill on its own
    await ungroup();
    // a grouping pass stopped after two small batches (a kill), then the rest
    await consolidatePending(ctx, DEMO_USER, { limit: 20 });
    await consolidatePending(ctx, DEMO_USER, { limit: 20 });
    const mid = await catchingUp(ctx, DEMO_USER, { fresh: true });
    assert.ok(mid && mid.grouping.left > 0 && mid.grouping.left < mid.grouping.total && mid.reread.left === 0, "part way");
    assert.ok(mid.percent > 0 && mid.percent < 100);
    await consolidateAll(ctx, DEMO_USER);
    assert.deepEqual(await counts(), clean, "the same index as a clean run");
    assert.equal(await catchingUp(ctx, DEMO_USER, { fresh: true }), null, "up to date");
    assert.equal(await n(sql`select count(*)::int as n from catch_up where user_id = ${DEMO_USER}`), 0, "the marker is dropped");
  });

  it("a re-map stopped part way resumes with only what is left", async () => {
    await makeOld();
    const ids = await sourceIds();
    // a kill mid re-map: half the records of one source already carry the new map
    const big = ((await b.db.execute(sql`select source_id as id, count(*)::int as c from items where user_id = ${DEMO_USER} group by 1 order by 2 desc limit 1`)).rows as { id: string; c: number }[])[0]!;
    const first = await remapSource(ctx, big.id);
    await b.db.execute(sql`update sources set map_hash = 'old' where id = ${big.id}`);
    const half = ((await b.db.execute(sql`select id from items where source_id = ${big.id} order by id`)).rows as { id: string }[]).slice(0, Math.floor(big.c / 2)).map((r) => r.id);
    await b.db.execute(sql`update items set map_hash = 'old', content_hash = 'old' where id in (${sql.join(half.map((x) => sql`${x}`), sql`, `)})`);
    const again = await remapSource(ctx, big.id);
    assert.ok(first.remapped > 0 && again.remapped > 0 && again.remapped <= half.length, `only the half left (${again.remapped} of ${half.length})`);
    await Promise.all(ids.filter((id) => id !== big.id).map((id) => remapSource(ctx, id)));
    await consolidateAll(ctx, DEMO_USER);
    assert.deepEqual(await counts(), clean);
  });
});
