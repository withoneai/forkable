// A fold must not depend on the order records arrive in (production builder's note, round 3).
// The Acme sample is indexed with its sources in several orders, then the item fold is redone
// from scratch in shuffled small batches. Every run must end with the same people, companies,
// deals, meetings, documents and conversations: compared by stable names (platform, account,
// external id), never by generated ids.
import assert from "node:assert/strict";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, describe, it } from "node:test";
import { eq, sql } from "drizzle-orm";
import { consolidatePending } from "../src/consolidate/cluster.js";
import { runEntityMatch } from "../src/entities/match.js";
import { runSource } from "../src/engine/run.js";
import { items, profileVersions, rawItems, sources, users, settings as settingsTable } from "../src/db/schema.js";
import { createSampleSources, loadBuiltinPacks, upsertBuiltins } from "../src/profile/builtins.js";
import { fixtureTransport, loadSampleWorld } from "../src/sample/world.js";
import { SAMPLE_SETTINGS } from "../src/settings.js";
import type { EngineCtx } from "../src/ctx.js";
import { seedUser, testDb } from "./helpers.js";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const NOW = new Date("2026-11-27T12:00:00Z");

/** A small seeded shuffle, so a failure names an order that can be replayed. */
function shuffle<T>(xs: T[], seed: number): T[] {
  const a = [...xs];
  let s = seed;
  const rnd = () => { s = (s * 1103515245 + 12345) & 0x7fffffff; return s / 0x7fffffff; };
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [a[i], a[j]] = [a[j]!, a[i]!]; }
  return a;
}

type Shape = Record<string, string[]>;

describe("consolidation does not depend on arrival order", () => {
  let b: Awaited<ReturnType<typeof testDb>>;
  const world = () => loadSampleWorld(join(ROOT, "fixtures", "sample"), NOW);
  const ctxFor = (): EngineCtx => ({
    db: b.db, oneConnect: null, capability: b.capability, transport: fixtureTransport(world()),
    settingsFor: async () => SAMPLE_SETTINGS, emit: () => {}, log: () => {}, now: () => new Date(NOW),
  });

  before(async () => {
    b = await testDb("consol_order", { keyword: true });
    await upsertBuiltins(b.db, loadBuiltinPacks(join(ROOT, "profiles")));
  });
  after(async () => { await b.done(); });

  /** Indexes the sample for a fresh user with its sources in `order` (a permutation of source indexes). */
  async function indexAs(userId: string, seed: number | null): Promise<void> {
    await b.db.insert(users).values({ id: userId, name: "Dana Oyelaran", email: "dana@acme.com", isSample: true });
    await b.db.insert(settingsTable).values({ userId, data: SAMPLE_SETTINGS });
    await createSampleSources(b.db, userId, { connections: world().connections });
    const rows = await b.db.select({ id: sources.id, platform: sources.platform, label: sources.connectionLabel, pid: profileVersions.json })
      .from(sources).innerJoin(profileVersions, eq(profileVersions.id, sources.profileVersionId)).where(eq(sources.userId, userId));
    rows.sort((x, y) => `${x.platform}|${x.label}|${x.pid.id}`.localeCompare(`${y.platform}|${y.label}|${y.pid.id}`));
    const order = seed === null ? rows : seed < 0 ? [...rows].reverse() : shuffle(rows, seed);
    const ctx = ctxFor();
    for (const pass of [1, 2]) for (const r of order) await runSource(ctx, r.id, { trigger: pass === 1 ? "first" : "schedule" });
    await runEntityMatch(ctx, userId);
  }

  /** Every thing, person and company of a user, by stable names. */
  async function shape(userId: string): Promise<Shape> {
    const name = sql`i.platform || '|' || s.connection_label || '|' || i.external_id`;
    const things = (await b.db.execute(sql`select t.kind, string_agg(${name}, ' + ' order by ${name}) as m
      from things t join thing_members tm on tm.thing_id = t.id join items i on i.id = tm.item_id join sources s on s.id = i.source_id
      where t.user_id = ${userId} group by t.id, t.kind`)).rows as { kind: string; m: string }[];
    // a person or company is named by its strong keys (else its name); each link is one line
    const ents = (await b.db.execute(sql`with ident as (
        select e.id, e.type, coalesce((select min(k.key) from entity_keys k where k.entity_id = e.id and (k.key like 'email:%' or k.key like 'domain:%')),
          (select min(k.key) from entity_keys k where k.entity_id = e.id and k.key not like 'name:%'), 'name:' || lower(e.name)) as who
        from entities e where e.user_id = ${userId} and e.merged_into_id is null)
      select d.type, d.who || ' ' || l.role || ':' || ${name} as m
      from ident d join entity_links l on l.entity_id = d.id join items i on i.id = l.item_id join sources s on s.id = i.source_id
      where i.deleted_at is null`)).rows as { type: string; m: string }[];
    const out: Shape = {};
    for (const t of things) (out[`thing:${t.kind}`] ??= []).push(t.m);
    for (const e of ents) (out[`entity:${e.type}`] ??= []).push(e.m);
    for (const k of Object.keys(out)) out[k]!.sort();
    return out;
  }

  const diff = (a: Shape, c: Shape): string[] => {
    const lines: string[] = [];
    for (const k of [...new Set([...Object.keys(a), ...Object.keys(c)])].sort()) {
      const x = new Set(a[k] ?? []), y = new Set(c[k] ?? []);
      for (const v of x) if (!y.has(v)) lines.push(`${k} only in first: ${v}`);
      for (const v of y) if (!x.has(v)) lines.push(`${k} only in second: ${v}`);
    }
    return lines;
  };

  let base: Shape;
  it("the sample gives meetings, deals, people and companies to compare", async () => {
    await indexAs("usr_ord_base", null);
    base = await shape("usr_ord_base");
    for (const k of ["thing:deal", "thing:meeting", "entity:person", "entity:company"]) assert.ok(base[k]?.length, `no ${k} in the sample`);
  });

  for (const seed of [-1, 7, 42, 1234]) {
    it(`sources in ${seed < 0 ? "reverse" : `shuffled order ${seed}`} end in the same things, people and companies`, async () => {
      const u = `usr_ord_${seed < 0 ? "rev" : seed}`;
      await indexAs(u, seed);
      assert.deepEqual(diff(base, await shape(u)), []);
    });
  }

  for (const seed of [3, 99]) {
    it(`the item fold redone in shuffled batches of 5 (order ${seed}) ends where it began`, async () => {
      const u = "usr_ord_base";
      const ids = ((await b.db.execute(sql`select id from items where user_id = ${u} order by id`)).rows as { id: string }[]).map((r) => r.id);
      await b.db.execute(sql`delete from thing_members where user_id = ${u}`);
      await b.db.execute(sql`delete from things where user_id = ${u}`);
      await b.db.execute(sql`delete from consolidation_links where user_id = ${u} and subject = 'item' and decided_by = 'rule'`);
      await b.db.execute(sql`delete from identity_keys where user_id = ${u}`);
      await b.db.execute(sql`update items set keyed_hash = null where user_id = ${u}`);
      const ctx = ctxFor();
      const order = shuffle(ids, seed);
      for (let i = 0; i < order.length; i += 5) await consolidatePending(ctx, u, { itemIds: order.slice(i, i + 5) });
      assert.deepEqual(diff(base, await shape(u)), []);
    });
  }

});

// Kinds the sample has no copies of (a conversation in two inboxes, a document in two tools, an
// issue named in chat), plus the deal cases that used to depend on order: a second same-named deal
// that arrives late, and a longer company name ("Globex Labs") that arrives after "Globex".
describe("every kind folds the same whatever order its records arrive in", () => {
  let b: Awaited<ReturnType<typeof testDb>>;
  before(async () => { b = await testDb("consol_order_kinds", { keyword: true }); });
  after(async () => { await b.done(); });

  interface Spec { platform: string; acct: string; ext: string; kind: string; title: string; at?: string; raw?: Record<string, unknown>; facets?: Record<string, unknown>; url?: string; company?: { name: string; domain: string } }
  const mid = (id: string) => ({ detail: { messages: [{ payload: { headers: [{ name: "Message-ID", value: `<${id}>` }] } }] } });
  const WORLD: Spec[] = [
    // conversations: one email in two inboxes, a reply thread in a third, an unrelated mail of the same subject
    { platform: "gmail", acct: "dana@acme.com", ext: "t1", kind: "email_thread", title: "Lisbon offsite", raw: mid("lis@x.io") },
    { platform: "gmail", acct: "dana@acme.dev", ext: "t2", kind: "email_thread", title: "Lisbon offsite", raw: mid("LIS@x.io") },
    { platform: "gmail", acct: "dana@acme.eu", ext: "t4", kind: "email_thread", title: "Lisbon offsite", raw: mid("lis@x.io") },
    { platform: "gmail", acct: "dana@acme.com", ext: "t3", kind: "email_thread", title: "Lisbon offsite", raw: mid("other@x.io") },
    // documents: one page reached from two tools by its link
    { platform: "notion", acct: "Acme", ext: "n1", kind: "doc", title: "Pricing memo", url: "https://www.notion.so/acme/Pricing-memo-0123456789abcdef0123456789abcdef" },
    { platform: "google-drive", acct: "dana@acme.com", ext: "g1", kind: "doc", title: "Pricing memo", url: "https://docs.google.com/document/d/1AbCdEfGhIjKlMnOpQrStUv/edit" },
    { platform: "google-drive", acct: "dana@acme.dev", ext: "g2", kind: "doc", title: "Pricing memo (copy)", url: "https://docs.google.com/document/d/1AbCdEfGhIjKlMnOpQrStUv/view" },
    // meetings: an event, its notes, a second calendar's copy of the invite, and a note three hours later
    { platform: "google-calendar", acct: "dana@acme.com", ext: "e1", kind: "event", title: "Umbrella procurement review", at: "2026-11-18T15:00:00Z", raw: { item: { iCalUID: "umb@acme" } }, facets: { start: "2026-11-18T15:00:00Z" } },
    { platform: "google-calendar", acct: "dana@acme.dev", ext: "e2", kind: "event", title: "Umbrella procurement review", at: "2026-11-18T15:00:00Z", raw: { item: { iCalUID: "umb@acme" } }, facets: { start: "2026-11-18T15:00:00Z" } },
    { platform: "granola", acct: "Acme", ext: "gr1", kind: "meeting_note", title: "Umbrella procurement review", at: "2026-11-18T15:03:00Z" },
    { platform: "granola", acct: "Acme", ext: "gr2", kind: "meeting_note", title: "Umbrella procurement review", at: "2026-11-18T18:00:00Z" },
    // companies (CRM records), then deals: same name in two tools, a late second same-named deal, a longer name
    { platform: "attio", acct: "Acme", ext: "c_globex", kind: "company", title: "Globex", company: { name: "Globex", domain: "globex.com" } },
    { platform: "attio", acct: "Acme", ext: "c_labs", kind: "company", title: "Globex Labs", company: { name: "Globex Labs", domain: "globexlabs.com" } },
    { platform: "attio", acct: "Acme", ext: "c_initech", kind: "company", title: "Initech", company: { name: "Initech", domain: "initech.io" } },
    { platform: "attio", acct: "Acme", ext: "d1", kind: "deal", title: "Globex renewal 2027", facets: { amount: 48000 } },
    { platform: "hubspot", acct: "Acme", ext: "d2", kind: "deal", title: "Globex Renewal 2027", facets: { amount: "48000" } },
    { platform: "attio", acct: "Acme", ext: "d3", kind: "deal", title: "Initech pilot", facets: { amount: 12000 } },
    { platform: "hubspot", acct: "Acme", ext: "d4", kind: "deal", title: "Initech pilot", facets: { amount: 12000 } },
    { platform: "hubspot", acct: "Acme", ext: "d5", kind: "deal", title: "Initech pilot", facets: { amount: 12000 } },
    { platform: "hubspot", acct: "Acme", ext: "d6", kind: "deal", title: "Globex Labs expansion", facets: { amount: 9000 } },
  ];

  async function arrive(userId: string, order: Spec[], batch: number): Promise<void> {
    await seedUser(b.db, userId);
    const ctx: EngineCtx = { db: b.db, oneConnect: null, capability: b.capability, transport: null, settingsFor: async () => SAMPLE_SETTINGS, emit() {}, log() {}, now: () => new Date(NOW) };
    for (let i = 0; i < order.length; i += batch) {
      const ids: string[] = [];
      for (const x of order.slice(i, i + batch)) {
        const src = `src_${userId}_${x.platform}_${x.acct}`.replace(/[^a-z0-9_]/gi, "_");
        await b.db.insert(sources).values({ id: src, userId, platform: x.platform, connectionKey: `${x.platform}:${x.acct}`, connectionLabel: x.acct, profileId: "prf_x", profileVersionId: "pfv_none", mode: "fixture", scheduleEvery: 900, status: "healthy" }).onConflictDoNothing();
        const id = `itm_${userId}_${x.ext}`;
        await b.db.insert(rawItems).values({ id: `raw_${userId}_${x.ext}`, sourceId: src, externalId: x.ext, item: x.raw?.item ?? {}, detail: x.raw?.detail ?? null, fetchHash: "f" });
        await b.db.insert(items).values({ id, userId, sourceId: src, rawItemId: `raw_${userId}_${x.ext}`, externalId: x.ext, platform: x.platform, kind: x.kind as never, title: x.title, body: x.title, url: x.url ?? null,
          facets: (x.facets ?? {}) as never, occurredAt: new Date(x.at ?? "2026-11-20T10:00:00Z"), mapHash: "m", bodyHash: "b", contentHash: `h_${x.ext}` });
        if (x.company) {
          const eid = `ent_${userId}_${x.ext}`;
          await b.db.execute(sql`insert into entities (id, user_id, type, name, domain, item_count) values (${eid}, ${userId}, 'company', ${x.company.name}, ${x.company.domain}, 1)`);
          await b.db.execute(sql`insert into entity_keys (entity_id, user_id, key, source_id) values (${eid}, ${userId}, ${"domain:" + x.company.domain}, ${src})`);
          await b.db.execute(sql`insert into entity_links (item_id, entity_id, role, source_id) values (${id}, ${eid}, 'is', ${src})`);
        }
        ids.push(id);
      }
      await consolidatePending(ctx, userId, { itemIds: ids });
    }
  }

  async function shape(userId: string): Promise<string[]> {
    const things = (await b.db.execute(sql`select t.kind || ': ' || string_agg(i.platform || '/' || i.external_id, ' + ' order by i.platform, i.external_id) as m
      from things t join thing_members tm on tm.thing_id = t.id join items i on i.id = tm.item_id where t.user_id = ${userId} group by t.id, t.kind`)).rows as { m: string }[];
    const about = (await b.db.execute(sql`select 'about: ' || i.platform || '/' || i.external_id || ' -> ' || e.name as m from entity_links l join items i on i.id = l.item_id join entities e on e.id = l.entity_id
      where i.user_id = ${userId} and i.kind = 'deal' and e.type = 'company'`)).rows as { m: string }[];
    return [...things, ...about].map((r) => r.m).sort();
  }

  let want: string[];
  it("in the listed order: one conversation, one document, one meeting, one deal, and every deal about its company", async () => {
    await arrive("usr_k_base", WORLD, WORLD.length);
    want = await shape("usr_k_base");
    assert.deepEqual(want.filter((x) => !x.startsWith("about")), [
      "conversation: gmail/t1 + gmail/t2 + gmail/t4",
      "deal: attio/d1 + hubspot/d2",
      "doc: google-drive/g1 + google-drive/g2",
      "meeting: google-calendar/e1 + google-calendar/e2 + granola/gr1",
    ]);
    assert.ok(want.includes("about: hubspot/d6 -> Globex Labs"), "the longer company name wins");
    assert.ok(!want.some((x) => x.includes("d4") && x.startsWith("deal")), "two same-named deals in one tool: no guess");
  });

  for (const seed of [-1, 5, 11, 23, 71, 404]) for (const batch of [1, 3]) {
    it(`order ${seed < 0 ? "reversed" : seed}, ${batch} at a time: the same things`, async () => {
      const order = seed < 0 ? [...WORLD].reverse() : shuffle(WORLD, seed);
      const u = `usr_k_${seed < 0 ? "r" : seed}_${batch}`;
      await arrive(u, order, batch);
      assert.deepEqual(await shape(u), want);
    });
  }
});

describe("a person's name does not depend on which record came first", () => {
  it("two equally good names: the same one wins in either order", async () => {
    const { betterName } = await import("../src/entities/resolve.js");
    const a = "Customer With A Very Long Display Name Number One", b = "Customer With A Very Long Display Name Number Two";
    assert.equal(betterName(a, b), betterName(b, a));
    assert.equal(betterName("Priya Shah", "priya@globex.com"), "Priya Shah");
    assert.equal(betterName("priya@globex.com", "Priya Shah"), "Priya Shah");
  });
});
