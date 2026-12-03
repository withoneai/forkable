// Consolidation phase 1 (audit C): exact copies become one thing. Synthetic items on a scratch
// schema: two connections of one tool, one invite in two calendars, one email in two inboxes,
// and the cases that must never merge (one source, a series, a veto, a key shared too widely).
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { sql } from "drizzle-orm";
import { consolidatePending, consolidateAll } from "../src/consolidate/cluster.js";
import { itemKeys } from "../src/consolidate/keys.js";
import { consolidationVetoes, items, rawItems, sources } from "../src/db/schema.js";
import { hybridSearch } from "../src/search/hybrid.js";
import type { EngineCtx } from "../src/ctx.js";
import { makeCtx, seedUser, testDb, count } from "./helpers.js";

let b: Awaited<ReturnType<typeof testDb>>;
let ctx: EngineCtx;
const U = "usr_consol";
let n = 0;

async function source(platform: string, label: string): Promise<string> {
  const id = `src_${platform}_${label}`.replace(/[^a-z0-9_]/gi, "_");
  await b.db.insert(sources).values({ id, userId: U, platform, connectionKey: `${platform}:${label}`, connectionLabel: label, profileId: "prf_x", profileVersionId: "pfv_none", mode: "fixture", scheduleEvery: 900, status: "healthy" }).onConflictDoNothing();
  return id;
}

async function item(o: { src: string; platform: string; ext: string; kind: string; title: string; at?: string; raw?: Record<string, unknown>; facets?: Record<string, unknown>; hash?: string }): Promise<string> {
  const id = `itm_c${++n}`;
  const rawId = `raw_c${n}`;
  await b.db.insert(rawItems).values({ id: rawId, sourceId: o.src, externalId: o.ext, item: o.raw?.item ?? {}, detail: o.raw?.detail ?? null, fetchHash: "f" });
  await b.db.insert(items).values({
    id, userId: U, sourceId: o.src, rawItemId: rawId, externalId: o.ext, platform: o.platform, kind: o.kind as never, title: o.title, body: o.title,
    facets: (o.facets ?? {}) as never, occurredAt: new Date(o.at ?? "2026-11-20T10:00:00Z"), mapHash: "m", bodyHash: "b", contentHash: o.hash ?? `h${n}`,
  });
  return id;
}

const thingOf = async (id: string) => ((await b.db.execute(sql`select thing_id from thing_members where item_id = ${id}`)).rows[0] as { thing_id?: string } | undefined)?.thing_id ?? null;

describe("consolidation phase 1: exact copies", () => {
  before(async () => {
    b = await testDb("consol", { keyword: true });
    ctx = makeCtx(b, null);
    await seedUser(b.db, U);
  });
  after(async () => { await b.done(); });

  it("keys: copy always, ical with the instance start, message id lowercased", () => {
    const k = itemKeys({ platform: "google-calendar", externalId: "e1", kind: "event", start: "2026-11-20T10:00:00+03:00", raw: { item: { iCalUID: "abc123@google.com" } } });
    assert.deepEqual(k.map((x) => x.key).sort(), ["copy:google-calendar:e1", "ical:abc123@google.com@2026-11-20T07:00:00.000Z"]);
    const g = itemKeys({ platform: "gmail", externalId: "t1", kind: "email_thread", start: null, raw: { detail: { messages: [{ payload: { headers: [{ name: "Message-ID", value: "<AbC@mail.acme.com>" }] } }] } } });
    assert.ok(g.some((x) => x.key === "msgid:abc@mail.acme.com"));
  });

  it("the same record through two connections is one thing; the second is a copy", async () => {
    const a = await source("attio", "dana@acme.com"), c = await source("attio", "ops@acme.com");
    const x = await item({ src: a, platform: "attio", ext: "rec_globex", kind: "company", title: "Globex" });
    const y = await item({ src: c, platform: "attio", ext: "rec_globex", kind: "company", title: "Globex" });
    await consolidateAll(ctx, U);
    const t = await thingOf(x);
    assert.ok(t && t === (await thingOf(y)));
    const link = (await b.db.execute(sql`select rule, status, reason->>'detail' as detail from consolidation_links where a_id in (${x}, ${y}) and b_id in (${x}, ${y})`)).rows[0] as { rule: string; status: string; detail: string };
    assert.deepEqual([link.rule, link.status], ["copy", "auto"]);
    assert.match(link.detail, /in two accounts/);
  });

  it("one invite in two calendars folds; another instance of the series does not", async () => {
    const w = await source("google-calendar", "dana@acme.com"), p = await source("google-calendar", "dana@acme.dev");
    const raw = { item: { iCalUID: "sig-call@acme" } };
    const x = await item({ src: w, platform: "google-calendar", ext: "ev_w", kind: "event", title: "Globex renewal signature call", raw, facets: { start: "2026-11-24T17:00:00Z" } });
    const y = await item({ src: p, platform: "google-calendar", ext: "ev_p", kind: "event", title: "Globex renewal signature call", raw, facets: { start: "2026-11-24T17:00:00Z" } });
    const z = await item({ src: p, platform: "google-calendar", ext: "ev_p2", kind: "event", title: "Globex renewal signature call", raw, facets: { start: "2026-12-01T17:00:00Z" } });
    await consolidateAll(ctx, U);
    assert.ok((await thingOf(x)) && (await thingOf(x)) === (await thingOf(y)));
    assert.equal(await thingOf(z), null, "a different instance stays its own thing");
  });

  it("one email in two inboxes folds by Message-ID; a different email does not", async () => {
    const g1 = await source("gmail", "dana@acme.com"), g2 = await source("gmail", "dana@acme.dev");
    const h = (id: string) => ({ detail: { messages: [{ payload: { headers: [{ name: "Message-ID", value: `<${id}>` }] } }] } });
    const x = await item({ src: g1, platform: "gmail", ext: "thr_a", kind: "email_thread", title: "Lisbon trip", raw: h("m1@x.com") });
    const y = await item({ src: g2, platform: "gmail", ext: "thr_b", kind: "email_thread", title: "Lisbon trip", raw: h("M1@x.com") });
    const z = await item({ src: g2, platform: "gmail", ext: "thr_c", kind: "email_thread", title: "Lisbon trip", raw: h("m2@x.com") });
    await consolidateAll(ctx, U);
    assert.ok((await thingOf(x)) && (await thingOf(x)) === (await thingOf(y)));
    assert.equal(await thingOf(z), null, "the same subject alone never folds");
  });

  it("never two items of one source, never a key shared by too many", async () => {
    const s1 = await source("gmail", "one@acme.com"), s2 = await source("gmail", "two@acme.com");
    const h = { detail: { messages: [{ payload: { headers: [{ name: "Message-ID", value: "<dup@x.com>" }] } }] } };
    const x = await item({ src: s1, platform: "gmail", ext: "d1", kind: "email_thread", title: "Dup", raw: h });
    const y = await item({ src: s1, platform: "gmail", ext: "d2", kind: "email_thread", title: "Dup", raw: h });
    await consolidateAll(ctx, U);
    assert.equal(await thingOf(x), null);
    assert.equal(await thingOf(y), null);
    // a template id on 13 records from different sources is not an identity
    const many: string[] = [];
    for (let i = 0; i < 13; i++) many.push(await item({ src: await source("outlook-mail", `box${i}`), platform: "outlook-mail", ext: `m${i}`, kind: "email_thread", title: "Newsletter", raw: { item: { internetMessageId: "<same@news>" } } }));
    await consolidateAll(ctx, U);
    for (const m of many) assert.equal(await thingOf(m), null);
    void s2;
  });

  it("a veto keeps two copies apart, and survives a re-key", async () => {
    const a = await source("hubspot", "acme-a"), c = await source("hubspot", "acme-b");
    const x = await item({ src: a, platform: "hubspot", ext: "deal_9", kind: "deal", title: "Initech pilot" });
    const y = await item({ src: c, platform: "hubspot", ext: "deal_9", kind: "deal", title: "Initech pilot" });
    const [ka, kb] = [`item:${a}:deal_9`, `item:${c}:deal_9`].sort();
    await b.db.insert(consolidationVetoes).values({ userId: U, kind: "item", aKey: ka!, bKey: kb! });
    await consolidateAll(ctx, U);
    assert.equal(await thingOf(x), null);
    await b.db.execute(sql`update items set content_hash = 'changed' where id = ${y}`);
    await consolidateAll(ctx, U);
    assert.equal(await thingOf(y), null);
  });

  it("a changed record that loses its key leaves; a deleted copy leaves", async () => {
    const w = await source("google-calendar", "w2"), p = await source("google-calendar", "p2");
    const x = await item({ src: w, platform: "google-calendar", ext: "q1", kind: "event", title: "QBR", raw: { item: { iCalUID: "qbr@acme" } }, facets: { start: "2026-11-10T09:00:00Z" } });
    const y = await item({ src: p, platform: "google-calendar", ext: "q2", kind: "event", title: "QBR", raw: { item: { iCalUID: "qbr@acme" } }, facets: { start: "2026-11-10T09:00:00Z" } });
    await consolidateAll(ctx, U);
    const t = await thingOf(x);
    assert.ok(t && t === (await thingOf(y)));
    await b.db.execute(sql`update items set deleted_at = now(), content_hash = 'gone' where id = ${y}`);
    await consolidatePending(ctx, U);
    assert.equal(await thingOf(x), null, "a thing of one is no thing");
    assert.equal(await count(b.db, sql`select count(*)::int as n from things where id = ${t}`), 0);
  });

  it("search shows one row with both sources; consolidate:false shows each record with its thingId", async () => {
    const r = await hybridSearch(ctx, U, { q: "signature", limit: 10 });
    const rows = r.results.filter((x) => x.title === "Globex renewal signature call");
    assert.equal(rows.length, 2, "the folded pair and the other instance");
    const folded = rows.find((x) => (x.members?.length ?? 0) === 2)!;
    assert.match(folded.id, /^thg_/);
    assert.equal(folded.thingId, folded.id);
    assert.deepEqual(folded.sources!.map((s) => s.account).sort(), ["dana@acme.com", "dana@acme.dev"]);
    assert.equal(folded.members![0]!.id, folded.best);
    assert.equal(folded.members![0]!.mergedBecause, null);
    assert.equal(folded.members![1]!.mergedBecause!.rule, "ical");
    assert.equal(folded.confidence, 1);
    const lone = rows.find((x) => x !== folded)!;
    assert.equal(lone.thingId, lone.id);
    assert.equal(lone.sources!.length, 1);
    const raw = await hybridSearch(ctx, U, { q: "signature", limit: 10, consolidate: false });
    const rr = raw.results.filter((x) => x.title === "Globex renewal signature call");
    assert.equal(rr.length, 3);
    assert.equal(rr.filter((x) => x.thingId === folded.id).length, 2);
    assert.equal(rr.filter((x) => x.mergedBecause?.rule === "ical").length, 1);
    assert.equal(raw.total, r.total + 1, "the total counts records when unconsolidated");
  });

  it("meetings: an event and its notes are one meeting; far apart or two equal events is no guess", async () => {
    const cal = await source("google-calendar", "dana@meet.io"), gr = await source("granola", "dana@meet.io"), fa = await source("fathom", "dana@meet.io");
    const ev = await item({ src: cal, platform: "google-calendar", ext: "m_ev", kind: "event", title: "Umbrella x Acme procurement review", at: "2026-11-18T15:00:00Z" });
    const n1 = await item({ src: gr, platform: "granola", ext: "m_n1", kind: "meeting_note", title: "Umbrella procurement review", at: "2026-11-18T15:02:00Z" });
    const n2 = await item({ src: fa, platform: "fathom", ext: "m_n2", kind: "meeting_note", title: "Procurement review with Umbrella", at: "2026-11-18T15:06:00Z" });
    const far = await item({ src: gr, platform: "granola", ext: "m_far", kind: "meeting_note", title: "Umbrella procurement review", at: "2026-11-18T18:00:00Z" });
    await consolidateAll(ctx, U);
    const t = await thingOf(ev);
    assert.ok(t && t === (await thingOf(n1)) && t === (await thingOf(n2)), "one meeting: event, Granola and Fathom");
    assert.equal(await thingOf(far), null, "three hours later is another meeting");
    const role = (await b.db.execute(sql`select role from thing_members where item_id = ${n1}`)).rows[0] as { role: string };
    assert.equal(role.role, "note");
    const kind = (await b.db.execute(sql`select kind from things where id = ${t}`)).rows[0] as { kind: string };
    assert.equal(kind.kind, "meeting");
    // two events at once with the same title: the note could be either, so it joins neither
    const e1 = await item({ src: cal, platform: "google-calendar", ext: "dup_1", kind: "event", title: "Weekly standup", at: "2026-11-19T09:00:00Z" });
    const cal2 = await source("google-calendar", "team@meet.io");
    const e2 = await item({ src: cal2, platform: "google-calendar", ext: "dup_2", kind: "event", title: "Weekly standup", at: "2026-11-19T09:00:00Z" });
    const nn = await item({ src: gr, platform: "granola", ext: "dup_n", kind: "meeting_note", title: "Weekly standup", at: "2026-11-19T09:01:00Z" });
    await consolidateAll(ctx, U);
    assert.equal(await thingOf(nn), null);
    void e1; void e2;
  });

  it("deals: the same deal in two CRMs is one thing; a different amount or a second candidate is no guess", async () => {
    await b.db.execute(sql`insert into entities (id, user_id, type, name, domain, item_count) values ('ent_co_hooli', ${U}, 'company', 'Hooli', 'hooli.com', 3)`);
    const at = await source("attio", "deals@acme"), hs = await source("hubspot", "deals@acme"), pd = await source("pipedrive", "deals@acme");
    const a = await item({ src: at, platform: "attio", ext: "d_a", kind: "deal", title: "Hooli design partner", facets: { amount: 24000 } });
    const h = await item({ src: hs, platform: "hubspot", ext: "d_h", kind: "deal", title: "Hooli Design Partner", facets: { amount: "24500" } });
    const p1 = await item({ src: pd, platform: "pipedrive", ext: "d_p", kind: "deal", title: "Hooli design partner", facets: { amount: 60000 } });
    const g = await item({ src: at, platform: "attio", ext: "d_g", kind: "deal", title: "Renewal 2027", facets: {} });
    const g2 = await item({ src: hs, platform: "hubspot", ext: "d_g2", kind: "deal", title: "Renewal 2027", facets: {} });
    await consolidateAll(ctx, U);
    assert.ok((await thingOf(a)) && (await thingOf(a)) === (await thingOf(h)), "same name and amount within 5%");
    assert.notEqual(await thingOf(p1), await thingOf(a), "60,000 is another deal");
    assert.equal(await thingOf(g), null, "a title naming no company is never folded");
    void g2;
  });

  it("a profile's own identity block: a tool nobody planned for still folds (phase 6)", async () => {
    const { seedSource, ticketProfile } = await import("./helpers.js");
    const prof = (platform: string) => ({ ...ticketProfile({ id: `${platform}.tickets`, platform } as never), identity: { keys: [{ ns: "url" as const, paths: ["item.permalink"], lower: true }] } });
    const s1 = await seedSource(b.db, U, prof("deskone") as never), s2 = await seedSource(b.db, U, prof("desktwo") as never);
    const x = await item({ src: s1, platform: "deskone", ext: "t1", kind: "record", title: "Refund for order 4471", raw: { item: { permalink: "https://Acme.example/tickets/4471" } } });
    const y = await item({ src: s2, platform: "desktwo", ext: "z9", kind: "record", title: "Order 4471 refund", raw: { item: { permalink: "https://acme.example/tickets/4471" } } });
    await consolidateAll(ctx, U);
    assert.ok((await thingOf(x)) && (await thingOf(x)) === (await thingOf(y)), "the same link in two tools is one record");
    const l = (await b.db.execute(sql`select rule from consolidation_links where a_id in (${x}, ${y}) and b_id in (${x}, ${y})`)).rows[0] as { rule: string };
    assert.equal(l.rule, "url");
  });

  it("a full batch of 500 seeds still folds its copies (the growth bound counts beyond the seeds)", async () => {
    const a = await source("linear", "ws-a"), c = await source("linear", "ws-b");
    const twins: [string, string][] = [];
    for (let i = 0; i < 260; i++) twins.push([await item({ src: a, platform: "linear", ext: `iss_${i}`, kind: "task", title: `Issue ${i}` }), await item({ src: c, platform: "linear", ext: `iss_${i}`, kind: "task", title: `Issue ${i}` })]);
    await consolidatePending(ctx, U, { limit: 500 });
    await consolidatePending(ctx, U, { limit: 500 });
    let folded = 0;
    for (const [x, y] of twins) if ((await thingOf(x)) && (await thingOf(x)) === (await thingOf(y))) folded++;
    assert.equal(folded, 260);
  });

  it("C-13: a recurring meeting's instances are one row that says how many, and never one thing", async () => {
    const cal = await source("google-calendar", "series@acme");
    const ids: string[] = [];
    for (const [i, d] of ["2026-11-02", "2026-11-09", "2026-11-16"].entries()) ids.push(await item({ src: cal, platform: "google-calendar", ext: `wk_${i}`, kind: "event", title: "Zebra weekly sync", at: `${d}T15:00:00Z`, raw: { item: { iCalUID: "wk@acme", recurringEventId: "wk-series" } }, facets: { start: `${d}T15:00:00Z` } }));
    await consolidateAll(ctx, U);
    for (const id of ids) assert.equal(await thingOf(id), null, "each instance stays its own meeting");
    const r = await hybridSearch(ctx, U, { q: "zebra weekly", limit: 10 });
    const rows = r.results.filter((x) => x.title === "Zebra weekly sync");
    assert.equal(rows.length, 1);
    assert.deepEqual(rows[0]!.grouped, { by: "series", count: 3 });
  });

  it("C-16: a fresh profile for a tool not in the packs proposes identity and joins an existing thing", async () => {
    const { proposeIdentity } = await import("../src/consolidate/propose-identity.js");
    const { seedSource, ticketProfile } = await import("./helpers.js");
    // the tool's sample records: a ticket that names its Linear issue by key and links a Drive doc
    const samples = [0, 1].map((i) => ({ id: `T-${i}`, key: `ZEB-${40 + i}`, spec_url: `https://docs.google.com/document/d/1AbCdEfGhIjKlMnOpQrStUv${i}xyz/edit`, subject: "x" }));
    const identity = proposeIdentity(samples)!;
    assert.deepEqual(identity.keys.map((k) => k.ns).sort(), ["issue", "url"]);
    const lin = await source("linear", "acme-ws");
    const issue = await item({ src: lin, platform: "linear", ext: "lin_40", kind: "task", title: "ZEB-40 Export fails", facets: { key: "ZEB-40" } });
    await b.db.execute(sql`update items set url = 'https://linear.app/acme/issue/ZEB-40/export-fails' where id = ${issue}`);
    const prof = { ...ticketProfile({ id: "ticketeer.tickets", platform: "ticketeer" } as never), identity };
    const src = await seedSource(b.db, U, prof as never);
    const t = await item({ src, platform: "ticketeer", ext: "T-0", kind: "record", title: "Customer cannot export", raw: { item: samples[0] } });
    await consolidateAll(ctx, U);
    assert.ok((await thingOf(issue)) && (await thingOf(issue)) === (await thingOf(t)), "the ticket and the Linear issue are one thing");
  });

  it("deals indexed before their company still fold once the company arrives", async () => {
    const at = await source("attio", "late@acme"), hs = await source("hubspot", "late@acme");
    const a = await item({ src: at, platform: "attio", ext: "late_a", kind: "deal", title: "Soylent expansion", facets: { amount: 5000 } });
    const h = await item({ src: hs, platform: "hubspot", ext: "late_h", kind: "deal", title: "Soylent expansion", facets: { amount: 5000 } });
    await consolidateAll(ctx, U);
    assert.equal(await thingOf(a), null, "no company known yet: no guess");
    await b.db.execute(sql`insert into entities (id, user_id, type, name, domain, item_count) values ('ent_soylent', ${U}, 'company', 'Soylent', 'soylent.example', 1)`);
    const co = await item({ src: at, platform: "attio", ext: "late_co", kind: "company", title: "Soylent" });
    await b.db.execute(sql`insert into entity_links (item_id, entity_id, role, source_id) values (${co}, 'ent_soylent', 'is', ${at})`);
    await consolidateAll(ctx, U);
    assert.ok((await thingOf(a)) && (await thingOf(a)) === (await thingOf(h)));
  });

  it("a backfill is resumable in batches and idempotent", async () => {
    await b.db.execute(sql`update items set keyed_hash = null where user_id = ${U}`);
    const before = await count(b.db, sql`select count(*)::int as n from thing_members where user_id = ${U}`);
    const first = await consolidatePending(ctx, U, { limit: 5 });
    assert.equal(first.keyed, 5);
    await consolidateAll(ctx, U, { batch: 7 });
    assert.equal(await count(b.db, sql`select count(*)::int as n from items where user_id = ${U} and keyed_hash is distinct from content_hash`), 0);
    assert.equal(await count(b.db, sql`select count(*)::int as n from thing_members where user_id = ${U}`), before);
  });
});
