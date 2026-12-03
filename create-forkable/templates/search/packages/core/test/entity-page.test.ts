// The person and company page reads its set once (consolidation round 4, the page got slower with its new
// parts). Same answers as the three reads it replaced: for every person and company of the Acme sample, the
// timeline's past and coming-up rows are the newest and soonest of the page's set, in that order, with the
// same totals, and the item count is the sum of the per-tool counts the page shows.
import assert from "node:assert/strict";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, describe, it } from "node:test";
import { sql } from "drizzle-orm";
import { runDemo, DEMO_USER } from "../src/sample/demo.js";
import { MOMENT_SQL } from "../src/search/hybrid.js";
import { entityItemsSql, entityItemStats } from "../src/search/entity-items.js";
import { timeline } from "../src/time/timeline.js";
import { SAMPLE_SETTINGS } from "../src/settings.js";
import type { EngineCtx } from "../src/ctx.js";
import { testDb } from "./helpers.js";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const NOW = new Date("2026-11-27T12:00:00Z");

describe("the person page reads its set once, with the same answers", () => {
  let b: Awaited<ReturnType<typeof testDb>>;
  let ctx: EngineCtx;
  before(async () => {
    b = await testDb("entity_page", { keyword: true });
    const r = await runDemo({ db: b.db, capability: b.capability, root: ROOT, now: NOW, database: { kind: "embedded", version: b.serverVersion, port: b.port } }, () => {});
    assert.deepEqual(r.failures, []);
    ctx = { db: b.db, oneConnect: null, capability: b.capability, transport: null, settingsFor: async () => SAMPLE_SETTINGS, emit() {}, log() {}, now: () => NOW };
  });
  after(async () => { await b.done(); });

  it("every person and company: the same rows, order and totals as three separate reads", async () => {
    const ents = (await b.db.execute(sql`select id from entities where user_id = ${DEMO_USER} and merged_into_id is null and exists (select 1 from entity_links l where l.entity_id = entities.id) order by id`)).rows as { id: string }[];
    assert.ok(ents.length > 20, `${ents.length} people and companies`);
    const at = sql`${NOW.toISOString()}::timestamptz`;
    let checked = 0;
    for (const { id } of ents) {
      const base = sql`i.user_id = ${DEMO_USER} and i.deleted_at is null and i.directory = false and i.id in (${entityItemsSql(id)})
        and not exists (select 1 from entity_links o where o.entity_id = ${id} and o.role = 'is' and o.item_id = i.id)`;
      const ids = async (s: ReturnType<typeof sql>) => ((await b.db.execute(s)).rows as { id: string; m: Date }[]);
      const past = await ids(sql`select i.id, ${MOMENT_SQL} as m from items i where ${base} and ${MOMENT_SQL} <= ${at} order by ${MOMENT_SQL} desc, i.id`);
      const ahead = await ids(sql`select i.id, ${MOMENT_SQL} as m from items i where ${base} and ${MOMENT_SQL} > ${at} order by ${MOMENT_SQL} asc, i.id`);
      const tl = await timeline(ctx, DEMO_USER, { entityId: id, limit: 50, upcomingLimit: 3 });
      assert.equal(tl.pastTotal, past.length, `${id} past total`);
      assert.equal(tl.upcomingTotal, ahead.length, `${id} coming-up total`);
      // each row shown is one of the newest (or soonest) records of the set, in that order (copies fold into one row)
      const momentOf = new Map([...past, ...ahead].map((p) => [p.id, +new Date(p.m)]));
      const check = (rows: typeof tl.past, all: typeof past, n: number, dir: 1 | -1, what: string) => {
        const ms = rows.map((r) => momentOf.get(r.best ?? r.id) ?? NaN);
        assert.ok(ms.every((m) => !Number.isNaN(m)), `${id} ${what}: every row is in the page's set`);
        for (let i = 1; i < ms.length; i++) assert.ok(dir * (ms[i]! - ms[i - 1]!) >= 0, `${id} ${what}: in order`);
        if (all.length) assert.equal(ms[0], +new Date(all[0]!.m), `${id} ${what}: starts with the newest or soonest`);
        const edge = all[Math.min(all.length, n * 2) - 1];
        if (edge) assert.ok(ms.every((m) => dir * (m - +new Date(edge.m)) <= 0), `${id} ${what}: nothing from beyond the read`);
      };
      check(tl.past, past, 50, -1, "past");
      check(tl.upcoming, ahead, 3, 1, "coming up");
      const tools = (await b.db.execute(sql`select count(*)::int as n from items where id in (${entityItemsSql(id)}) and deleted_at is null`)).rows as { n: number }[];
      assert.equal((await entityItemStats(ctx, [id])).get(id)?.count ?? 0, tools[0]!.n, `${id} item count is the per-tool sum`);
      checked++;
    }
    assert.equal(checked, ents.length);
  });
});
