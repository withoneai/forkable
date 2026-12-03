// A person's page at scale (consolidation round 4): builds a synthetic index shaped like a real one
// (mail, events, CRM records, chat, notes; a few very busy people, many quiet ones; pending matches
// and merged people) on a scratch schema of the test Postgres, then times the whole page and each
// read inside it. Never a real home.
//   npx tsx scripts/perf/entity-page.ts 200000
import { sql } from "drizzle-orm";
import { testDb, makeCtx, seedUser } from "../../test/helpers.js";
import { timeline, companyHistory, entityChips, entityItemStats, entityItemsSql } from "../../src/index.js";
import { analyzeNow } from "./analyze.js";

const N = Number(process.argv[2] ?? 200000), RUNS = Number(process.env.RUNS ?? 15);
const b = await testDb("entpage", { keyword: true });
const ctx = makeCtx(b, null);
const U = "usr_ep";
await seedUser(b.db, U);
const x = (s: ReturnType<typeof sql>) => b.db.execute(s);
const t0 = Date.now();
const P = Math.max(200, Math.round(N / 33)), C = Math.max(50, Math.round(P / 7));
const plats = ["gmail", "gmail", "google-calendar", "attio", "hubspot", "slack", "notion", "granola"];
for (let s = 0; s < plats.length; s++) await x(sql`insert into sources (id, user_id, platform, connection_key, connection_label, profile_id, profile_version_id, mode, schedule_every, status, last_success_at) values (${"src_ep" + s}, ${U}, ${plats[s]!}, ${plats[s]! + ":" + s}, ${plats[s]! + " " + s}, 'prf', 'pfv', 'fixture', 900, 'healthy', now())`);
await x(sql`insert into raw_items (id, source_id, external_id, item, fetch_hash) select 'raw_ep' || g, 'src_ep' || (g % 8), 'x' || g, '{}'::jsonb, 'f' from generate_series(1, ${N}) g`);
await x(sql`insert into items (id, user_id, source_id, raw_item_id, external_id, platform, kind, title, body, facets, occurred_at, map_hash, body_hash, content_hash, keyed_hash)
  select 'itm_ep' || g, ${U}, 'src_ep' || (g % 8), 'raw_ep' || g, 'x' || g,
    (array['gmail','gmail','google-calendar','attio','hubspot','slack','notion','granola'])[(g % 8) + 1],
    (array['email_thread','email_thread','event','person','deal','message','doc','meeting_note'])[(g % 8) + 1]::text,
    'Item ' || g, 'body ' || g, '{}'::jsonb,
    now() - ((g * 7919) % 730) * interval '1 day' + case when g % 8 = 2 and g % 5 = 0 then interval '20 days' else interval '0' end,
    'm', 'b', 'h' || g, 'h' || g
  from generate_series(1, ${N}) g`);
await x(sql`insert into entities (id, user_id, type, name, primary_email, is_self, item_count, first_seen_at, last_seen_at) values ('ent_self', ${U}, 'person', 'Dana', 'dana@acme.com', true, 0, now(), now())`);
await x(sql`insert into entities (id, user_id, type, name, domain, item_count, first_seen_at, last_seen_at) select 'ent_c' || g, ${U}, 'company', 'Company ' || g, 'co' || g || '.com', 0, now(), now() from generate_series(0, ${C - 1}) g`);
await x(sql`insert into entities (id, user_id, type, name, primary_email, company_id, item_count, first_seen_at, last_seen_at) select 'ent_p' || g, ${U}, 'person', 'Person ' || g, 'p' || g || '@co' || (g % ${C}) || '.com', 'ent_c' || (g % ${C}), 0, now(), now() from generate_series(0, ${P - 1}) g`);
await x(sql`insert into entity_keys (entity_id, user_id, key, source_id) select 'ent_p' || g, ${U}, 'email:p' || g || '@co' || (g % ${C}) || '.com', 'src_ep0' from generate_series(0, ${P - 1}) g`);
// who wrote it: a heavy head (person 0 writes about 1 in 40), then everyone; two recipients; yourself on most; the company of each
await x(sql`insert into entity_links (item_id, entity_id, role, source_id)
  select i.id, 'ent_p' || w.p, case when i.kind = 'event' then 'organizer' when i.kind in ('message', 'doc', 'meeting_note') then 'author' when i.kind = 'person' then 'is' else 'from' end, i.source_id
  from items i cross join lateral (select case when random() + 0 * length(i.id) < ${Number(process.env.HEAD ?? 0.025)} then 0 else floor(${P} * power(random() + 0 * length(i.id), 2.2))::int end as p) w where i.user_id = ${U} on conflict do nothing`);
await x(sql`insert into entity_links (item_id, entity_id, role, source_id)
  select i.id, 'ent_p' || floor(${P} * power(random(), 1.6))::int, case when i.kind = 'event' then 'attendee' else 'to' end, i.source_id from items i, generate_series(1, 2) k where i.user_id = ${U} and i.kind <> 'person' on conflict do nothing`);
await x(sql`insert into entity_links (item_id, entity_id, role, source_id) select i.id, 'ent_self', 'to', i.source_id from items i where i.user_id = ${U} and i.kind <> 'person' and random() < 0.8 on conflict do nothing`);
await x(sql`insert into entity_links (item_id, entity_id, role, source_id) select l.item_id, p.company_id, l.role, l.source_id from entity_links l join entities p on p.id = l.entity_id where p.type = 'person' and p.company_id is not null and l.role <> 'is' on conflict do nothing`);
// merged people (5 into person 0, then 1 each into others), pending matches, links that explain them
await x(sql`insert into entities (id, user_id, type, name, primary_email, merged_into_id, item_count, first_seen_at, last_seen_at, attributes)
  select 'ent_m' || g, ${U}, 'person', 'Merged ' || g, 'm' || g || '@x.com', 'ent_p' || case when g < 5 then 0 else g end, 0, now(), now(), '{"mergedLinks": [["itm_ep1", "from", "src_ep0"]]}'::jsonb from generate_series(0, ${Math.round(P / 20)}) g`);
await x(sql`insert into consolidation_links (id, user_id, subject, a_id, b_id, rule, reason, confidence, status, decided_by, decided_at)
  select 'lnk_m' || g, ${U}, 'entity', 'ent_p' || case when g < 5 then 0 else g end, 'ent_m' || g, 'email', '{"detail": "They share an address"}'::jsonb, 1, 'auto', 'rule', now() from generate_series(0, ${Math.round(P / 20)}) g`);
await x(sql`insert into entity_matches (id, user_id, a_id, b_id, reason, probability, status) select 'mat_' || g, ${U}, 'ent_p' || g, 'ent_p' || (g + ${Math.round(P / 2)}), 'name_only', 0.7, 'pending' from generate_series(0, ${Math.round(P / 15)}) g`);
await x(sql`update entities e set item_count = s.n from (select entity_id, count(*)::int n from entity_links group by entity_id) s where s.entity_id = e.id`);
await analyzeNow(b.db);
const links = (await x(sql`select count(*)::int as n from entity_links`)).rows[0] as { n: number };
console.log(`built ${N} items, ${P} people, ${C} companies, ${links.n} links in ${((Date.now() - t0) / 1000).toFixed(0)} s`);

if (process.env.EXPLAIN) {
  const id = process.env.EXPLAIN;
  const q = process.env.EXPLAIN_SQL!.split("$ID");
  const plan = (await x(sql.join([sql.raw("explain (analyze, buffers off) "), ...q.flatMap((part, i) => (i ? [sql`${id}`, sql.raw(part)] : [sql.raw(part)]))], sql``))).rows as { "QUERY PLAN": string }[];
  console.log(plan.map((r) => r["QUERY PLAN"]).join("\n"));
  await b.done(); process.exit(0);
}
// a computed path, so core's typecheck does not pull the server into its rootDir
const viewsPath = new URL("../../../../server/src/views.ts", import.meta.url).href;
const { entityDetail } = (await import(viewsPath)) as { entityDetail: (d: never, u: string, id: string) => Promise<unknown> };
const deps = { db: b.db, ctx } as never;
const pct = (a: number[], p: number) => { const s = [...a].sort((m, n) => m - n); return s[Math.min(s.length - 1, Math.floor(p * s.length))]!; };
async function time(name: string, fn: () => Promise<unknown>): Promise<[string, number, number]> {
  await fn(); await fn();
  const ms: number[] = [];
  for (let i = 0; i < RUNS; i++) { const t = performance.now(); await fn(); ms.push(performance.now() - t); }
  return [name, Math.round(pct(ms, 0.5)), Math.round(pct(ms, 0.95))];
}
const subjects: [string, string][] = [["busiest person", "ent_p0"], ["busy person", "ent_p3"], ["typical person", `ent_p${Math.round(P / 3)}`], ["company", "ent_c0"]];
for (const [label, id] of subjects) {
  const n = (await x(sql`select item_count as n from entities where id = ${id}`)).rows[0] as { n: number };
  const rows = [
    await time("page (entityDetail)", () => entityDetail(deps, U, id)),
    await time("  timeline (past and coming up)", () => timeline(ctx, U, { entityId: id, limit: 50, upcomingLimit: 3 })),
    await time("    timeline without coming up", () => timeline(ctx, U, { entityId: id, limit: 50, upcomingLimit: 0 })),
    await time("    timeline, 1 row", () => timeline(ctx, U, { entityId: id, limit: 1, upcomingLimit: 0 })),
    await time("  per tool counts", () => x(sql`select platform, count(*)::int from items where id in (${entityItemsSql(id)}) and deleted_at is null group by platform`)),
    await time("  where they worked", () => companyHistory(ctx, U, id)),
    await time("  possible matches", async () => { const p = (await x(sql`select * from entity_matches where user_id = ${U} and status = 'pending' and (a_id = ${id} or b_id = ${id})`)).rows as { a_id: string; b_id: string }[]; await entityChips(ctx, p.map((m) => (m.a_id === id ? m.b_id : m.a_id))); }),
    await time("  merged members", () => x(sql`select * from entities where user_id = ${U} and merged_into_id = ${id}`)),
    await time("  item count", () => entityItemStats(ctx, [id])),
    await time("  company chip", () => entityChips(ctx, ["ent_c1"])),
    await time("  keys", () => x(sql`select key from entity_keys where entity_id = ${id}`)),
  ];
  console.log(`\n${label} (${id}, ${n.n} links)`);
  for (const [k, p50, p95] of rows) console.log(`  ${k.padEnd(34)} p50 ${String(p50).padStart(5)} ms   p95 ${String(p95).padStart(5)} ms`);
}
await b.done();
process.exit(0);
