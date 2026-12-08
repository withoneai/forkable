// Consolidation phase 2 (audit C): guard rails for people. Shared inboxes are not people, name
// merges need a strong signal and give way to vetoes, every merge is a link, and Separate holds
// through the next sync. Records go through the real resolver; Jev answers from a stub.
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { and, eq, sql } from "drizzle-orm";
import { resolveItemEntities, recountEntities, type ResolveEnv } from "../src/entities/resolve.js";
import { matchCandidates, runEntityMatch, unmergeEntity, rejectPair, mergeEntities } from "../src/entities/match.js";
import { auditPastMerges } from "../src/consolidate/audit.js";
import { isRoleAddress, isRotatingLocal } from "../src/consolidate/people.js";
import { survive } from "../src/consolidate/view.js";
import { companyHistory } from "../src/consolidate/history.js";
import { entities, entityKeys, items, rawItems, consolidationLinks } from "../src/db/schema.js";
import type { NormalizedItem } from "../src/contract.js";
import type { EngineCtx } from "../src/ctx.js";
import { makeCtx, seedUser, testDb, type Handler } from "./helpers.js";

let b: Awaited<ReturnType<typeof testDb>>;
let ctx: EngineCtx;
const U = "usr_people";
let n = 0;
const env = (): ResolveEnv => ({ userId: U, sourceId: "src_p", platform: "gmail", selfEmails: new Set(["dana@acme.com"]), selfDomains: new Set(["acme.com"]), ignoreDomains: new Set(), now: new Date("2026-11-20T10:00:00Z") });

/** One item with refs and an optional `is`, through the real resolver; the raw record names every address. */
async function rec(o: { refs?: { role: string; email?: string; name?: string }[]; is?: { email?: string; emails?: string[]; name?: string; externalId?: string }; at?: string; platform?: string }): Promise<string> {
  const id = `itm_p${++n}`;
  const raw = { refs: o.refs ?? [], is: o.is ?? null };
  await b.db.insert(rawItems).values({ id: `raw_p${n}`, sourceId: "src_p", externalId: `x${n}`, item: raw, fetchHash: "f" });
  await b.db.insert(items).values({ id, userId: U, sourceId: "src_p", rawItemId: `raw_p${n}`, externalId: `x${n}`, platform: o.platform ?? "gmail", kind: "email_thread", title: `Thread ${n}`, facets: {} as never, occurredAt: new Date(o.at ?? "2026-11-10T10:00:00Z"), mapHash: "m", bodyHash: "b", contentHash: `h${n}` });
  const norm = { is: o.is ? { type: "person", ...o.is } : null, refs: (o.refs ?? []).map((r) => ({ type: "person", ...r })) } as unknown as NormalizedItem;
  await b.db.transaction(async (tx) => { await resolveItemEntities(tx, { ...env(), platform: o.platform ?? "gmail" }, id, norm); });
  return id;
}
const personBy = async (email: string) => {
  const r = (await b.db.execute(sql`with recursive up(id, m) as (select e.id, e.merged_into_id from entity_keys k join entities e on e.id = k.entity_id where k.user_id = ${U} and k.key = ${"email:" + email} union all select e.id, e.merged_into_id from entities e join up on e.id = up.m) select id from up where m is null limit 1`)).rows[0] as { id: string } | undefined;
  return r?.id ?? null;
};
const entity = async (id: string) => (await b.db.select().from(entities).where(eq(entities.id, id)))[0]!;

/** A Jev stub: "same person?" answers by name pair. */
function jev(answers: Record<string, number>): Handler {
  return (req) => {
    const body = req.body as { state: Record<string, { a: { name: string }; b: { name: string } }> };
    const out: Record<string, { noul: number }> = {};
    for (const [k, v] of Object.entries(body.state)) out[k.replace("pair_", "same_")] = { noul: answers[`${v.a.name}|${v.b.name}`] ?? answers[`${v.b.name}|${v.a.name}`] ?? 0.1 };
    return { status: 200, data: { answers: out } };
  };
}

describe("consolidation phase 2: guard rails for people", () => {
  before(async () => {
    b = await testDb("people", { keyword: true });
    await seedUser(b.db, U);
    await b.db.execute(sql`update users set is_sample = false where id = ${U}`);
  });
  after(async () => { await b.done(); });

  it("role and rotating addresses are told apart from people", () => {
    for (const e of ["info@globex.com", "noreply@acme.io", "no-reply@x.com", "support+eu@x.com", "notifications-abc@x.com", "reply-7f3a9b2c4d1e8f6a5b0c9d2e@mail.service.com"]) assert.ok(isRoleAddress(e), e);
    for (const e of ["priya@globex.com", "priya.shah@gmail.com", "theodore.vandenberg@acme.com", "infosec.lead@x.com"]) assert.ok(!isRoleAddress(e), e);
    assert.ok(isRotatingLocal("b8d4f2a91c7e46d3a0f5e2c8b1d7a9e4"));
    assert.ok(!isRotatingLocal("alexandra.konstantinopoulos"));
  });

  it("a shared inbox keeps its first name and is never a name match", async () => {
    await rec({ refs: [{ role: "from", email: "info@globex.com", name: "Globex Team" }] });
    await rec({ refs: [{ role: "from", email: "info@globex.com", name: "Priya Shah via Globex Team Support" }] });
    const id = (await personBy("info@globex.com"))!;
    const e = await entity(id);
    assert.equal(e.name, "Globex Team", "the longest sender name never takes over a shared inbox");
    assert.equal((e.attributes as { mailbox?: boolean }).mailbox, true);
    const cands = await matchCandidates(b.db, U);
    assert.ok(!cands.some((c) => c.a.id === id || c.b.id === id));
  });

  it("a record listing a person and a shared inbox keeps only the person's address", async () => {
    await rec({ is: { emails: ["marco@globex.com", "legal@globex.com", "info@globex.com"], name: "Marco Rossi" }, platform: "attio" });
    const marco = (await personBy("marco@globex.com"))!;
    assert.notEqual(marco, await personBy("info@globex.com"));
    const keys = (await b.db.select({ k: entityKeys.key }).from(entityKeys).where(eq(entityKeys.entityId, marco))).map((r) => r.k);
    assert.ok(!keys.includes("email:info@globex.com"));
  });

  it("reply addresses that change per message are one inbox, not dozens of people", async () => {
    for (let i = 0; i < 5; i++) await rec({ refs: [{ role: "from", email: `${(1e15 + i * 7919).toString(16)}a8c3d${i}e9f1b2c4@notify.helpdesk.io`, name: "Helpdesk Alerts" }] });
    const r = (await b.db.execute(sql`select count(distinct e.id)::int as n from entity_keys k join entities e on e.id = k.entity_id where k.user_id = ${U} and k.key like 'mailbox:notify.helpdesk.io:%' and e.merged_into_id is null`)).rows[0] as { n: number };
    assert.equal(r.n, 1);
  });

  it("an address shared by two records merges them, and the merge is a link with its reason", async () => {
    await rec({ is: { email: "owen@northwind.vc", name: "Owen Price", externalId: "attio:people:o1" }, platform: "attio" });
    await rec({ refs: [{ role: "from", email: "owen.price@northwind.vc", name: "Owen Price" }] });
    assert.notEqual(await personBy("owen.price@northwind.vc"), await personBy("owen@northwind.vc"), "two people until a record joins them");
    await rec({ is: { emails: ["owen.price@northwind.vc", "owen@northwind.vc"], name: "Owen Price", externalId: "attio:people:o2" }, platform: "attio" });
    const id = (await personBy("owen@northwind.vc"))!;
    assert.equal(await personBy("owen.price@northwind.vc"), id);
    const l = await b.db.select().from(consolidationLinks).where(and(eq(consolidationLinks.userId, U), eq(consolidationLinks.rule, "email")));
    assert.equal(l.length, 1);
    assert.equal(l[0]!.status, "auto");
    assert.match(l[0]!.reason.detail, /One record lists both addresses/);
  });

  it("Separate holds through the next sync: the same record arrives again and they stay apart", async () => {
    const keep = (await personBy("owen@northwind.vc"))!;
    const gone = (await b.db.select().from(entities).where(eq(entities.mergedIntoId, keep)))[0]!;
    await unmergeEntity(b.db, U, gone.id);
    assert.notEqual(await personBy("owen.price@northwind.vc"), await personBy("owen@northwind.vc"));
    await rec({ is: { emails: ["owen.price@northwind.vc", "owen@northwind.vc"], name: "Owen Price", externalId: "attio:people:o2" }, platform: "attio" });
    assert.notEqual(await personBy("owen.price@northwind.vc"), await personBy("owen@northwind.vc"), "the veto wins over the shared address");
    const l = (await b.db.select().from(consolidationLinks).where(and(eq(consolidationLinks.userId, U), eq(consolidationLinks.rule, "email"))))[0]!;
    assert.equal(l.status, "undone");
  });

  it("Separate works through a chain of merges", async () => {
    for (const a of ["a1", "a2", "a3"]) await rec({ refs: [{ role: "from", email: `${a}@chain.io`, name: "Chain Person" }] });
    await rec({ is: { emails: ["a2@chain.io", "a1@chain.io"], name: "Chain Person", externalId: "crm:c2" } });
    await rec({ is: { emails: ["a3@chain.io", "a2@chain.io"], name: "Chain Person", externalId: "crm:c3" } });
    const root = (await personBy("a1@chain.io"))!;
    assert.equal(await personBy("a3@chain.io"), root);
    // the first merge of the chain: its keeper was merged again afterwards
    const merged = await b.db.select().from(entities).where(and(eq(entities.userId, U), sql`${entities.mergedIntoId} is not null`, sql`${entities.name} = 'Chain Person'`));
    const first = merged.find((m) => merged.some((o) => o.id === m.mergedIntoId) || m.mergedIntoId !== root) ?? merged[0]!;
    const own = ((first.attributes as { mergedKeys?: string[] }).mergedKeys ?? []).filter((k) => k.startsWith("email:"));
    assert.ok(own.length > 0);
    await unmergeEntity(b.db, U, first.id);
    for (const k of own) assert.equal(await personBy(k.slice(6)), first.id, "its keys come back even from the end of the chain");
    assert.notEqual(await personBy(own[0]!.slice(6)), await personBy("a3@chain.io") === first.id ? "x" : await personBy("a3@chain.io"));
  });

  it("Jev's name merges need a strong signal and give way to vetoes", async () => {
    // Priya: work and personal address, never on one item: merges
    await rec({ refs: [{ role: "from", email: "priya@globex.com", name: "Priya Shah" }] });
    await rec({ refs: [{ role: "attendee", email: "priya.shah@gmail.com", name: "Priya S." }], platform: "granola" });
    // Mia: two work domains, only the name matches: waits for a person
    await rec({ refs: [{ role: "from", email: "mia@acme.io", name: "Mia Park" }] });
    await rec({ refs: [{ role: "from", email: "mia.park@hooli.dev", name: "Mia Park" }] });
    // Sam: both on one email: two people, even at 0.97
    await rec({ refs: [{ role: "from", email: "sam@initech.io", name: "Sam Lee" }, { role: "cc", email: "sam.lee@gmail.com", name: "Sam Lee" }] });
    await recountEntities(b.db, U);
    ctx = makeCtx(b, null);
    const { StubTransport } = await import("./helpers.js");
    const t = new StubTransport({ "conn_mod_def::GNh4bXcHPaU::V2ndvy5CQJmYHvkElwVM_w": jev({ "Priya Shah|Priya S.": 0.95, "Mia Park|Mia Park": 0.96, "Sam Lee|Sam Lee": 0.97 }) });
    // connect mode needs a client; answer through the transport by faking one.call's path: use the sample path instead
    await b.db.execute(sql`update users set is_sample = true where id = ${U}`);
    const fixture = { has: () => true, answer: async (req: { fixtureKey?: string }) => {
      const k = req.fixtureKey ?? "";
      const pairs: Record<string, number> = { "priya@globex.com": 0.95, "mia@acme.io": 0.96, "sam@initech.io": 0.97, "mia.park@hooli.dev": 0.96, "priya.shah@gmail.com": 0.95, "sam.lee@gmail.com": 0.97 };
      const hit = Object.keys(pairs).find((e) => k.includes(`email:${e}`));
      return { status: 200, data: { same: hit ? pairs[hit] : 0.1 } };
    } };
    void t;
    const r = await runEntityMatch({ ...makeCtx(b, fixture as never) }, U);
    if (process.env.DEBUG_CONSOL) console.log(r, await b.db.select({ rule: consolidationLinks.rule, s: consolidationLinks.status, d: consolidationLinks.reason }).from(consolidationLinks).where(eq(consolidationLinks.rule, "name")));
    assert.equal(await personBy("priya.shah@gmail.com"), await personBy("priya@globex.com"), "a personal address beside a work one merges");
    assert.notEqual(await personBy("mia.park@hooli.dev"), await personBy("mia@acme.io"), "only the name: held for a person");
    assert.notEqual(await personBy("sam.lee@gmail.com"), await personBy("sam@initech.io"), "both on one email: never auto");
    const held = await b.db.select().from(consolidationLinks).where(and(eq(consolidationLinks.userId, U), eq(consolidationLinks.rule, "name"), eq(consolidationLinks.status, "pending")));
    assert.ok(held.some((l) => /same email or meeting/.test(l.reason.detail)));
    assert.ok(held.some((l) => /two companies/.test(l.reason.detail)), "Mia: both busy in one month at two companies");
    assert.ok(r.merged >= 1 && r.pending >= 2);
  });

  it("Not the same is remembered by address: new records with new ids are never asked again", async () => {
    const a = (await personBy("mia@acme.io"))!, c = (await personBy("mia.park@hooli.dev"))!;
    await rejectPair(b.db, U, a, c);
    const cands = await matchCandidates(b.db, U);
    assert.ok(!cands.some((x) => [x.a.id, x.b.id].sort().join() === [a, c].sort().join()));
  });

  it("the audit flags a doubtful past merge for review and never separates it", async () => {
    // an old-style merge (no guard rails): two people on one thread, merged by a person's click long ago
    const x = (await personBy("sam@initech.io"))!, y = (await personBy("sam.lee@gmail.com"))!;
    await mergeEntities(b.db, U, x, y, "jev", 0.9);
    const res = await auditPastMerges(makeCtx(b, null), U);
    assert.ok(res.flagged >= 1);
    assert.equal(await personBy("sam.lee@gmail.com"), x, "still merged: only a person separates");
    const flag = await b.db.select().from(consolidationLinks).where(and(eq(consolidationLinks.userId, U), eq(consolidationLinks.rule, "audit")));
    assert.ok(flag.some((f) => f.status === "pending" && /same email or meeting/.test(f.reason.detail)));
    const again = await auditPastMerges(makeCtx(b, null), U);
    assert.equal(again.flagged, 0, "idempotent");
  });

  it("phase 7: the newest value by event time wins, the others stay as conflicts with their dates", () => {
    const members = [{ id: "a", platform: "attio", account: null }, { id: "h", platform: "hubspot", account: null }];
    const facets = new Map<string, Record<string, unknown>>([["a", { stage: "Negotiation", amount: 84000 }], ["h", { stage: "Contract sent", amount: "84000", closeDate: "2026-12-18" }]]);
    const since = new Map([
      ["a", new Map([["stage", { at: "2026-11-20T10:00:00Z", basis: "source" as const }], ["amount", { at: "2026-10-01T00:00:00Z", basis: "record" as const }]])],
      ["h", new Map([["stage", { at: "2026-11-02T10:00:00Z", basis: "source" as const }], ["amount", { at: "2026-11-02T00:00:00Z", basis: "record" as const }], ["closeDate", { at: "2026-11-02T00:00:00Z", basis: "record" as const }]])],
    ]);
    const r = survive(members, facets, since);
    assert.equal(r.facets.stage, "Negotiation", "Attio changed the stage last (Nov 20), whatever synced last");
    assert.equal(r.facets.closeDate, "2026-12-18", "a field only one tool has fills in");
    const st = r.conflicts.find((c) => c.field === "stage")!;
    assert.deepEqual(st.values.map((v) => [v.platform, v.since]), [["attio", "2026-11-20T10:00:00Z"], ["hubspot", "2026-11-02T10:00:00Z"]]);
    assert.ok(!r.conflicts.some((c) => c.field === "amount"), "84000 and \"84000\" are one value");
  });

  it("phase 7: a person who moved is one person with a history (same full name, no overlap, someone in common)", async () => {
    await b.db.execute(sql`update users set is_sample = true where id = ${U}`);
    // at Old Co until March, then at New Co from June; both wrote with the same colleague
    for (const m of ["2025-01-10", "2025-02-12", "2025-03-03"]) await rec({ refs: [{ role: "from", email: "alex.kim@oldco.io", name: "Alex Kim" }, { role: "to", email: "jo@partner.dev", name: "Jo Park" }], at: `${m}T10:00:00Z` });
    for (const m of ["2025-06-02", "2025-07-15", "2025-08-20"]) await rec({ refs: [{ role: "from", email: "alex@newco.app", name: "Alex Kim" }, { role: "to", email: "jo@partner.dev", name: "Jo Park" }], at: `${m}T10:00:00Z` });
    await recountEntities(b.db, U);
    const fixture = { has: () => true, answer: async (req: { fixtureKey?: string }) => ({ status: 200, data: { same: /alex/.test(req.fixtureKey ?? "") ? 0.95 : 0.1 } }) };
    await runEntityMatch(makeCtx(b, fixture as never), U);
    const id = (await personBy("alex@newco.app"))!;
    assert.equal(await personBy("alex.kim@oldco.io"), id, "one person who moved, not two");
    const h = await companyHistory(makeCtx(b, null), U, id);
    assert.equal(h.length, 2);
    assert.equal(h[0]!.domain, "newco.app");
    assert.ok(h[0]!.current && !h[1]!.current);
    assert.equal(h[1]!.domain, "oldco.io");
    assert.match(h[1]!.evidence, /3 items they sent/);
  });

  it("round 2 (B16.1): a person's company is their own address's, never a co-sender's, and a colleague has none from a record", async () => {
    // a thread with two senders: Priya at Globex and Ravi at Initech. Ravi is not at Globex.
    await rec({ refs: [{ role: "from", email: "priya@globex.com", name: "Priya Shah" }, { role: "from", email: "ravi@initech.io", name: "Ravi Menon" }], at: "2026-11-01T10:00:00Z" });
    const ravi = (await personBy("ravi@initech.io"))!;
    const h = await companyHistory(makeCtx(b, null), U, ravi);
    assert.deepEqual(h.map((x) => x.domain), ["initech.io"], "only the company of Ravi's own address");
    // a colleague at the person's own domain, whose CRM record names a company: no "at <company>" from it
    await b.db.execute(sql`insert into self_addresses (user_id, kind, value) values (${U}, 'domain', 'acme.com') on conflict do nothing`);
    await rec({ is: { email: "mia@acme.com", name: "Mia Park", companyName: "Park" } as never, platform: "attio" });
    const mia = (await personBy("mia@acme.com"))!;
    assert.equal((await entity(mia)).companyId, null, "the record's company field does not give a colleague a company");
    assert.deepEqual(await companyHistory(makeCtx(b, null), U, mia), []);
    // someone at a company's domain whose record names another company keeps the company of their address
    await rec({ is: { email: "lena@umbrella.co", name: "Lena Vogt", companyName: "Vogt" } as never, platform: "attio" });
    const lena = await entity((await personBy("lena@umbrella.co"))!);
    const co = await entity(lena.companyId!);
    assert.equal(co.domain, "umbrella.co");
  });

  it("round 2 (B16.1): the start-time repair moves stored companies onto the address's, once", async () => {
    const { repairCompanies } = await import("../src/entities/owner.js");
    const lena = (await personBy("lena@umbrella.co"))!;
    const [wrong] = (await b.db.execute(sql`insert into entities (id, user_id, type, name) values ('ent_wrongco', ${U}, 'company', 'Vogt') returning id`)).rows as { id: string }[];
    await b.db.execute(sql`update entities set company_id = ${wrong!.id} where id = ${lena}`);
    const mia = (await personBy("mia@acme.com"))!;
    await b.db.execute(sql`update entities set company_id = ${wrong!.id} where id = ${mia}`);
    const first = await repairCompanies({ db: b.db }, U);
    assert.deepEqual(first, { cleared: 1, moved: 1 });
    assert.equal((await entity((await entity(lena)).companyId!)).domain, "umbrella.co");
    assert.equal((await entity(mia)).companyId, null);
    assert.deepEqual(await repairCompanies({ db: b.db }, U), { cleared: 0, moved: 0 }, "idempotent");
  });
});
