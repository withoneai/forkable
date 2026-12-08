// The owner as one known person, service senders, and entity lookup (MCP fix job, B15 item 6, B16 items 1
// and 2, improvement 5). Records go through the real resolver on a scratch schema; Acme sample names only.
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { eq, sql } from "drizzle-orm";
import { resolveItemEntities, type ResolveEnv } from "../src/entities/resolve.js";
import { ownerIdentity, repairSelf, repairServiceSenders, provenSelfAddresses } from "../src/entities/owner.js";
import { findEntity } from "../src/entities/lookup.js";
import { namesMatch, retireStaleMatches } from "../src/entities/match.js";
import { isServiceSender, serviceSenderName } from "../src/consolidate/people.js";
import { resolveEntityValue } from "../src/search/hybrid.js";
import { entities, entityKeys, entityLinks, entityMatches, items, rawItems, selfAddresses } from "../src/db/schema.js";
import type { NormalizedItem } from "../src/contract.js";
import type { EngineCtx } from "../src/ctx.js";
import { makeCtx, seedUser, testDb } from "./helpers.js";

let b: Awaited<ReturnType<typeof testDb>>;
let ctx: EngineCtx;
const U = "usr_owner";
let n = 0;
// the account call stored only dana@acme.com; dana@acme.eu is the One account email (seedUser), dana+news@acme.com a plus address
const env = (): ResolveEnv => ({ userId: U, sourceId: "src_o", platform: "gmail", selfEmails: new Set(["dana@acme.com"]), selfDomains: new Set(["acme.com"]), ignoreDomains: new Set(), now: new Date("2026-11-20T10:00:00Z") });

async function rec(o: { kind?: string; platform?: string; refs?: { role: string; email?: string; name?: string }[]; facets?: Record<string, unknown> }): Promise<string> {
  const id = `itm_o${++n}`;
  await b.db.insert(rawItems).values({ id: `raw_o${n}`, sourceId: "src_o", externalId: `x${n}`, item: {}, fetchHash: "f" });
  await b.db.insert(items).values({ id, userId: U, sourceId: "src_o", rawItemId: `raw_o${n}`, externalId: `x${n}`, platform: o.platform ?? "gmail", kind: (o.kind ?? "email_thread") as never, title: `Item ${n}`, facets: { kind: o.kind ?? "email_thread", ...(o.facets ?? {}) } as never, occurredAt: new Date("2026-11-10T10:00:00Z"), mapHash: "m", bodyHash: "b", contentHash: `h${n}` });
  const norm = { kind: o.kind ?? "email_thread", is: null, refs: (o.refs ?? []).map((r) => ({ type: "person", ...r })) } as unknown as NormalizedItem;
  await b.db.transaction(async (tx) => { await resolveItemEntities(tx, { ...env(), platform: o.platform ?? "gmail" }, id, norm); });
  return id;
}
const byEmail = async (email: string) => ((await b.db.execute(sql`select e.id, e.name, e.is_self, e.merged_into_id from entity_keys k join entities e on e.id = k.entity_id where k.user_id = ${U} and k.key = ${"email:" + email}`)).rows[0] as { id: string; name: string; is_self: boolean; merged_into_id: string | null } | undefined);
const live = async (id: string): Promise<string> => { let cur = id; for (let i = 0; i < 8; i++) { const [e] = await b.db.select().from(entities).where(eq(entities.id, cur)); if (!e?.mergedIntoId) return cur; cur = e.mergedIntoId; } return cur; };

describe("owner identity, service senders and lookup", () => {
  before(async () => {
    b = await testDb("owner", { keyword: true });
    await seedUser(b.db, U);
    await b.db.execute(sql`update users set is_sample = false, email = 'dana@acme.eu' where id = ${U}`);
    await b.db.insert(selfAddresses).values({ userId: U, kind: "email", value: "dana@acme.com", sourceId: "src_o" });
    ctx = makeCtx(b, null);
  });
  after(async () => { await b.done(); });

  it("a service sender is told apart and named after its service", () => {
    for (const e of ["noreply@calendly.com", "no-reply@cal.com", "notifications@acme-tools.com", "calendar-notification@google.com"]) assert.ok(isServiceSender(e), e);
    for (const e of ["priya@globex.com", "sales@globex.com", "jo@calendly.com"]) assert.ok(!isServiceSender(e), e);
    assert.equal(serviceSenderName("noreply@calendly.com"), "Calendly");
    assert.equal(serviceSenderName("no-reply@info.mail.globex.com"), "Globex");
  });

  it("a booking service's noreply never organizes a meeting and never takes a booker's name", async () => {
    const ev = await rec({ kind: "event", platform: "google-calendar", refs: [{ role: "organizer", email: "noreply@calendly.com", name: "Globex Inc" }, { role: "attendee", email: "priya@globex.com", name: "Priya Shah" }] });
    const links = (await b.db.select().from(entityLinks).where(eq(entityLinks.itemId, ev))).map((l) => l.role);
    assert.ok(!links.includes("organizer"), `no organizer link: ${links}`);
    assert.equal(await byEmail("noreply@calendly.com"), undefined, "no person for the service on a meeting");
    // the same address sending mail in someone's name is still the service, by the service's name
    await rec({ refs: [{ role: "from", email: "noreply@calendly.com", name: "Initech via Calendly" }] });
    assert.equal((await byEmail("noreply@calendly.com"))!.name, "Calendly");
  });

  it("repairs a service sender an older index named after a booker and made an organizer", async () => {
    const id = "ent_svc_old";
    await b.db.insert(entities).values({ id, userId: U, type: "person", name: "Globex Inc", primaryEmail: "noreply@cal.com", attributes: { mailbox: true } });
    await b.db.insert(entityKeys).values({ entityId: id, userId: U, key: "email:noreply@cal.com", sourceId: "src_o" });
    const ev = await rec({ kind: "event", platform: "google-calendar", refs: [{ role: "attendee", email: "ravi@initech.io", name: "Ravi Menon" }] });
    await b.db.insert(entityLinks).values({ itemId: ev, entityId: id, role: "organizer", sourceId: "src_o" });
    const r1 = await repairServiceSenders(ctx, U);
    assert.ok(r1.renamed >= 1 && r1.unlinked >= 1, JSON.stringify(r1));
    const [e] = await b.db.select().from(entities).where(eq(entities.id, id));
    assert.equal(e!.name, "Cal");
    assert.equal((await b.db.select().from(entityLinks).where(eq(entityLinks.entityId, id))).filter((l) => l.role === "organizer").length, 0);
    const r2 = await repairServiceSenders(ctx, U);
    assert.deepEqual(r2, { renamed: 0, unlinked: 0 }, "idempotent");
  });

  it("the owner is one person: account address, One account email, plus address and own calendar self; not a colleague's shared calendar", async () => {
    await rec({ refs: [{ role: "from", email: "dana@acme.com", name: "Dana Oyelaran" }] });
    await rec({ refs: [{ role: "to", email: "dana@acme.eu", name: "Dana O." }] });
    await rec({ refs: [{ role: "to", email: "dana+news@acme.com", name: "Dana" }] });
    await rec({ refs: [{ role: "from", email: "dana.o@acme.com", name: "Dana Oyelaran" }] });
    await rec({ refs: [{ role: "from", email: "theo@acme.com", name: "Theo Park" }] });
    // her own calendar (id dana@acme.com) lists her as self under another address of hers
    await rec({ kind: "event", platform: "google-calendar", facets: { calendar: "dana@acme.com", attendees: [{ email: "dana.o@acme.com", self: true }] } });
    // a colleague's calendar shared with her: self there is the colleague
    await rec({ kind: "event", platform: "google-calendar", facets: { calendar: "theo@acme.com", attendees: [{ email: "theo@acme.com", self: true }] } });
    const before = (await b.db.execute(sql`select count(*)::int n from entities where user_id = ${U} and is_self and merged_into_id is null`)).rows[0] as { n: number };
    assert.equal(before.n, 1, "the account address made one self record");
    assert.ok(!(await byEmail("dana@acme.eu"))!.is_self, "before the repair the One account address is another person");

    const proven = await provenSelfAddresses(b.db, U);
    for (const a of ["dana@acme.com", "dana@acme.eu", "dana+news@acme.com", "dana.o@acme.com"]) assert.ok(proven.has(a), a);
    assert.ok(!proven.has("theo@acme.com"), "a shared calendar's self proves nothing");

    const r = await repairSelf(ctx, U);
    assert.ok(r.merged >= 2, JSON.stringify(r)); // dana+news@ was already the owner: a plus address of hers is hers at resolve time
    const selfId = await live((await byEmail("dana@acme.com"))!.id);
    for (const a of ["dana@acme.eu", "dana+news@acme.com", "dana.o@acme.com"]) assert.equal(await live((await byEmail(a))!.id), selfId, a);
    assert.notEqual(await live((await byEmail("theo@acme.com"))!.id), selfId);
    const again = await repairSelf(ctx, U);
    assert.equal(again.merged, 0, "idempotent");

    const who = await ownerIdentity(ctx, U);
    assert.equal(who.entityId, selfId);
    assert.equal(who.name, "Dana Oyelaran");
    assert.equal(who.addresses[0], "dana@acme.eu", "the One account's address first");
    for (const a of ["dana@acme.com", "dana+news@acme.com", "dana.o@acme.com"]) assert.ok(who.addresses.includes(a), a);
    // from: "me" reads one person that holds every address
    assert.deepEqual(await resolveEntityValue(ctx, U, "me"), [selfId]);
    // a new record from a plus address after the repair is the owner straight away
    await rec({ refs: [{ role: "from", email: "dana+travel@acme.com", name: "Dana" }] });
    assert.ok((await byEmail("dana+travel@acme.com"))!.is_self);
  });

  it("lookup: like wildcards match only themselves, me and the owner's first name find the owner", async () => {
    assert.equal(await findEntity(ctx, U, "%"), null, "% is not everything");
    assert.equal(await findEntity(ctx, U, "_"), null);
    const selfId = (await ownerIdentity(ctx, U)).entityId!;
    assert.deepEqual(await findEntity(ctx, U, "me"), { id: selfId });
    const dana = await findEntity(ctx, U, "Dana");
    assert.ok(dana && "id" in dana && dana.id === selfId, JSON.stringify(dana));
    const byAlias = await findEntity(ctx, U, "dana+news@acme.com");
    assert.ok(byAlias && "id" in byAlias && byAlias.id === selfId);
  });

  it("lookup: a company typed the way people say it finds the record, with a note", async () => {
    await rec({ refs: [{ role: "from", email: "priya@globex.com", name: "Priya Shah" }] });
    await rec({ refs: [{ role: "from", email: "owen@northwind.vc", name: "Owen Hart" }] });
    await b.db.execute(sql`update entities set name = 'Northwind Ventures' where user_id = ${U} and type = 'company' and domain = 'northwind.vc'`);
    await b.db.execute(sql`update entities e set item_count = (select count(*) from entity_links l where l.entity_id = e.id) where user_id = ${U}`);
    const globex = (await b.db.execute(sql`select id from entities where user_id = ${U} and type = 'company' and domain = 'globex.com'`)).rows[0] as { id: string };
    const g = await findEntity(ctx, U, "Globex Ventures");
    assert.ok(g && "id" in g && g.id === globex.id, JSON.stringify(g));
    assert.match((g as { note?: string }).note ?? "", /closest company is Globex/);
    const g2 = await findEntity(ctx, U, "Globex Inc.");
    assert.ok(g2 && "id" in g2 && g2.id === globex.id);
    const nw = await findEntity(ctx, U, "Northwind Capital");
    assert.ok(nw && "id" in nw, JSON.stringify(nw));
    assert.equal(await findEntity(ctx, U, "Hooli Labs"), null, "nothing near: nothing");
  });

  it("names match on the same surname or its initial, never on a longer start of another surname", () => {
    assert.ok(namesMatch("Priya Shah", "Priya S."));
    assert.ok(namesMatch("Priya Shah", "priya shah"));
    assert.ok(!namesMatch("Owen Lee", "Owen Leeds"));
    assert.ok(!namesMatch("Anika Rao", "Ravi Menon"));
  });

  it("a waiting duplicate question whose names no longer match is retired, never shown as same name only", async () => {
    await b.db.insert(entities).values([
      { id: "ent_m1", userId: U, type: "person", name: "Anika Rao" }, { id: "ent_m2", userId: U, type: "person", name: "Ravi Menon" },
      { id: "ent_m3", userId: U, type: "person", name: "Marco Bellini" }, { id: "ent_m4", userId: U, type: "person", name: "Marco B." },
    ]);
    // asked when both were "Anika R..."; one side was renamed by a later merge
    await b.db.insert(entityMatches).values([
      { id: "mat_stale", userId: U, aId: "ent_m1", bId: "ent_m2", reason: "name_only", probability: 0.84 },
      { id: "mat_live", userId: U, aId: "ent_m3", bId: "ent_m4", reason: "name_only", probability: 0.7 },
    ]);
    assert.equal(await retireStaleMatches(b.db, U), 1);
    const st = Object.fromEntries((await b.db.select().from(entityMatches).where(eq(entityMatches.userId, U))).map((m) => [m.id, `${m.status}/${m.decidedBy}`]));
    assert.equal(st.mat_stale, "rejected/rule");
    assert.equal(st.mat_live, "pending/null");
    assert.equal(await retireStaleMatches(b.db, U), 0, "idempotent");
  });
});
