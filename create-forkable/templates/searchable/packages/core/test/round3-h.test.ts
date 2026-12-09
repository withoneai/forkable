// Round 3 (builder H): is:mine on issues once the tool says who the person is (A2), Slack mentions by name and
// a Slack id lookup (A7), gibberish finds nothing (B13), a time sort keeps only very close meaning matches
// beside items with the words (N2), calendar answers after the rest in a time listing (I6), one company kept
// as several records shows a card (I4/I5/I7) and the owner goes by one name (I2). Acme names only.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, describe, it } from "node:test";
import { sql } from "drizzle-orm";
import type { FixtureRequest, NormalizedItem, SearchProfile, SearchProfilePack } from "../src/contract.js";
import type { EngineCtx } from "../src/ctx.js";
import { entities, entityKeys, items, rawItems, selfAddresses, users } from "../src/db/schema.js";
import { runSource } from "../src/engine/run.js";
import { resolveItemEntities, type ResolveEnv } from "../src/entities/resolve.js";
import { companyFamily, domainRoot, findEntity } from "../src/entities/lookup.js";
import { nameMentions, repairSlackMentions, slackNames } from "../src/entities/mentions.js";
import { repairOwnerName, repairSelf } from "../src/entities/owner.js";
import { callHash } from "../src/profile/hash.js";
import { describeProfileChange } from "../src/profile/upgrade.js";
import { hybridSearch, relevanceFloor, RELEVANCE, timeSortMeaning } from "../src/search/hybrid.js";
import { guidanceFor } from "../src/search/guidance.js";
import { makeCtx, seedSource, seedUser, StubTransport, testDb, ticketProfile } from "./helpers.js";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const LINEAR = (JSON.parse(readFileSync(resolve(ROOT, "profiles/linear/pack.json"), "utf8")) as SearchProfilePack).profiles.find((p) => p.id === "linear.issues")!;
const GQL = LINEAR.list.actionId;

describe("round 3 H: the pure parts", () => {
  it("N2: beside items with the words a time sort keeps only very close meaning matches", () => {
    const vec = [{ id: "near", d: 0.3 }, { id: "vendor", d: 0.48 }, { id: "far", d: 0.6 }];
    assert.deepEqual(timeSortMeaning(vec, 3, true).map((v) => v.id), ["near"], "an invoice of another vendor at 0.48 does not lead the list");
    assert.deepEqual(timeSortMeaning(vec, 0, true).map((v) => v.id), ["near", "vendor"], "with nothing that has the words the usual cut decides");
    assert.deepEqual(timeSortMeaning(vec, 2, false), [], "a words-only model's distances never join a time sort");
    assert.ok(RELEVANCE.timeVecClose < RELEVANCE.vecClose);
  });
  it("A7: a mention id is written with the person's name; an unknown id stays", () => {
    const names = new Map([["U01ACME01", "Priya Shah"]]);
    assert.equal(nameMentions("@U01ACME01 can you look? cc @U09NOBODY", names), "@Priya Shah can you look? cc @U09NOBODY");
    assert.equal(nameMentions("mail me at x@U01ACME01.com", names), "mail me at x@U01ACME01.com", "an address is not a mention");
    assert.equal(nameMentions(null, names), null);
  });
  it("I4: a domain's own name, whatever its ending", () => {
    assert.equal(domainRoot("globex.com"), "globex");
    assert.equal(domainRoot("globex.co.uk"), "globex");
    assert.equal(domainRoot("www.globex.ca"), "globex");
    assert.equal(domainRoot("globex.com.au"), "globex");
    assert.equal(domainRoot("globexhq.io"), "globexhq");
  });
  it("A2: an account call reads no records, so adding one never reads everything again", () => {
    const { account: _a, ...without } = LINEAR;
    assert.equal(callHash(without as SearchProfile), callHash(LINEAR));
    const said = describeProfileChange(without as SearchProfile, LINEAR);
    assert.ok(said.some((x) => /who you are/.test(x)), said.join(" | "));
    assert.ok(!said.some((x) => /reads everything again|deleted records/.test(x)), said.join(" | "));
  });
  it("B13: the loose fallback stays for real words (gibberish is dropped in the search itself)", () => {
    const fl = relevanceFloor([{ id: "a", kw: false, title: false, exact: false, d: 0.62, textless: false }]);
    assert.ok(fl.loose && fl.keep.has("a"));
  });
});

describe("round 3 H: on a scratch index", () => {
  let b: Awaited<ReturnType<typeof testDb>>;
  let ctx: EngineCtx;
  const U = "usr_r3h";
  let n = 0;
  const env = (platform = "gmail"): ResolveEnv => ({ userId: U, sourceId: "src_r3h", platform, selfEmails: new Set(["dana@acme.com"]), selfDomains: new Set(["acme.com"]), ignoreDomains: new Set(), now: new Date("2026-11-20T10:00:00Z") });
  async function rec(o: { kind?: string; platform?: string; title?: string; body?: string; at?: string; refs?: { role: string; email?: string; name?: string; type?: string; domain?: string }[] }): Promise<string> {
    const id = `itm_r3h${++n}`;
    await b.db.insert(rawItems).values({ id: `raw_r3h${n}`, sourceId: "src_r3h", externalId: `x${n}`, item: {}, fetchHash: "f" });
    await b.db.insert(items).values({ id, userId: U, sourceId: "src_r3h", rawItemId: `raw_r3h${n}`, externalId: `x${n}`, platform: o.platform ?? "gmail", kind: (o.kind ?? "email_thread") as never, title: o.title ?? `Item ${n}`, body: o.body ?? "", facets: { kind: o.kind ?? "email_thread" } as never, occurredAt: new Date(o.at ?? "2026-11-10T10:00:00Z"), mapHash: "m", bodyHash: "b", contentHash: `h${n}` });
    const norm = { kind: o.kind ?? "email_thread", is: null, refs: (o.refs ?? []).map((r) => ({ type: "person", ...r })) } as unknown as NormalizedItem;
    await b.db.transaction(async (tx) => { await resolveItemEntities(tx, env(o.platform ?? "gmail"), id, norm); });
    return id;
  }
  const recount = () => b.db.execute(sql`update entities e set item_count = (select count(distinct l.item_id) from entity_links l where l.entity_id = e.id) where user_id = ${U}`);

  before(async () => {
    b = await testDb("r3h", { keyword: true });
    await seedUser(b.db, U);
    await b.db.execute(sql`update users set is_sample = false, name = 'Dana Oyelaran' where id = ${U}`);
    await b.db.insert(selfAddresses).values({ userId: U, kind: "email", value: "dana@acme.com", sourceId: "src_r3h" });
    ctx = makeCtx(b, null, { now: () => new Date("2026-11-20T12:00:00Z") });
  });
  after(async () => { await b.done(); });

  it("I2: the owner goes by their One account's name, whatever a mail called them", async () => {
    await rec({ refs: [{ role: "from", email: "dana@acme.com", name: "Dana O. (Acme)" }] });
    const self = () => b.db.execute(sql`select name from entities where user_id = ${U} and is_self and merged_into_id is null`).then((r) => (r.rows[0] as { name: string }).name);
    assert.equal(await self(), "Dana Oyelaran", "a new self record takes the account name");
    await rec({ refs: [{ role: "from", email: "dana@acme.com", name: "Dana Oyelaran-Smith (work)" }] });
    assert.equal(await self(), "Dana Oyelaran", "a later display name never renames the owner");
    await b.db.execute(sql`update entities set name = 'Dana O. (Acme)' where user_id = ${U} and is_self`);
    assert.equal(await repairOwnerName(ctx, U), true);
    assert.equal(await self(), "Dana Oyelaran");
    assert.equal(await repairOwnerName(ctx, U), false, "idempotent");
  });

  it("I4/I5/I7: one company kept as several records shows the largest one's card; two companies that only share a word do not", async () => {
    await rec({ refs: [{ role: "from", email: "a@globex.com", name: "Ann Lee" }, { role: "from", email: "b@globex.com", name: "Bo Kim" }] });
    await rec({ refs: [{ role: "from", email: "a@globex.com", name: "Ann Lee" }] });
    await rec({ refs: [{ role: "from", email: "c@globex.ca", name: "Cy Ray" }] });
    await rec({ refs: [{ role: "from", email: "d@globex.com.au", name: "Di Fox" }] });
    await rec({ refs: [{ role: "from", email: "e@initech.com", name: "Ed Mora" }] });
    await rec({ refs: [{ role: "from", email: "f@initechlabs.io", name: "Fay Lu" }] });
    await b.db.execute(sql`update entities set name = 'Globex' where user_id = ${U} and type = 'company' and domain like 'globex.%'`);
    await b.db.execute(sql`update entities set name = 'Initech' where user_id = ${U} and type = 'company' and domain in ('initech.com', 'initechlabs.io')`);
    await recount();
    const big = (await b.db.execute(sql`select id from entities where user_id = ${U} and type = 'company' and domain = 'globex.com'`)).rows[0] as { id: string };
    const g = await findEntity(ctx, U, "Globex");
    assert.ok(g && "id" in g && g.id === big.id, JSON.stringify(g));
    assert.match((g as { note?: string }).note ?? "", /2 other records have the same name: globex\.(ca|com\.au)/);
    assert.match((g as { note?: string }).note ?? "", /review queue/);
    const i = await findEntity(ctx, U, "Initech");
    assert.ok(i && "candidates" in i, `two families stay a choice: ${JSON.stringify(i)}`);
    // a person among them is never folded into a company card
    const ids = (await b.db.execute(sql`select id from entities where user_id = ${U} and (domain like 'globex.%' or primary_email = 'a@globex.com')`)).rows.map((r) => (r as { id: string }).id);
    assert.equal(await companyFamily(ctx, U, ids), null);
  });

  it("A7: a Slack id finds the person, a stored mention is written by name, and a new message is stored by name", async () => {
    const pid = "ent_r3h_priya";
    await b.db.insert(entities).values({ id: pid, userId: U, type: "person", name: "Priya Shah", primaryEmail: "priya@globex.com" });
    await b.db.insert(entityKeys).values({ entityId: pid, userId: U, key: "ext:slack:u01acme01", sourceId: "src_r3h" });
    const f = await findEntity(ctx, U, "U01ACME01");
    assert.deepEqual(f, { id: pid });
    assert.deepEqual(await findEntity(ctx, U, "@U01ACME01"), { id: pid });
    assert.equal((await slackNames(b.db, U)).get("U01ACME01"), "Priya Shah");
    const old = await rec({ kind: "message", platform: "slack", title: "#deals", body: "@U01ACME01 can you check the renewal? cc @U09NOBODY" });
    assert.equal(await repairSlackMentions(b.db, U), 1);
    const row = (await b.db.execute(sql`select body from items where id = ${old}`)).rows[0] as { body: string };
    assert.equal(row.body, "@Priya Shah can you check the renewal? cc @U09NOBODY");
    assert.equal(await repairSlackMentions(b.db, U), 0, "a second pass changes nothing");
    // found by the name now
    const r = await hybridSearch(ctx, U, { q: "priya renewal", tz: "UTC" });
    assert.ok(r.results.some((x) => x.id === old || x.best === old), JSON.stringify(r.results.map((x) => x.title)));
    // a message read by the engine is stored with the name
    const p = ticketProfile({ platform: "slack", kind: "message" as never, fields: { ...ticketProfile().fields, body: { path: "item.description" } } });
    const sid = await seedSource(b.db, U, p);
    const t = new StubTransport({ "sample::list": () => ({ status: 200, data: { tickets: [{ id: "m1", subject: "#deals", description: "@U01ACME01 ship it", created_at: "2026-11-19T10:00:00Z", updated_at: "2026-11-19T10:00:00Z", status: "open", requester: "theo@acme.com" }], next_cursor: null } }) });
    await runSource(makeCtx(b, t, { now: () => new Date("2026-11-20T12:00:00Z") }), sid, { trigger: "first" });
    const m = (await b.db.execute(sql`select body from items where source_id = ${sid}`)).rows[0] as { body: string };
    assert.equal(m.body, "@Priya Shah ship it");
  });

  it("I6: a listing by time puts calendar answers sent as mail after the rest", async () => {
    const a = await rec({ title: "Accepted: Globex renewal sync", at: "2026-11-19T09:00:00Z", refs: [{ role: "from", email: "zed@umbrella.io", name: "Zed Wu" }] });
    const m = await rec({ title: "Renewal pricing", at: "2026-11-18T09:00:00Z", refs: [{ role: "from", email: "zed@umbrella.io", name: "Zed Wu" }] });
    const r = await hybridSearch(ctx, U, { q: "from:zed@umbrella.io", sort: "newest", tz: "UTC" });
    const order = r.results.map((x) => x.best ?? x.id);
    assert.deepEqual(order, [m, a], "the mail about it first, the answer after");
    const raw = await hybridSearch(ctx, U, { q: "from:zed@umbrella.io", sort: "newest", tz: "UTC", consolidate: false });
    assert.deepEqual(raw.results.map((x) => x.id), [a, m], "a raw list stays in plain time order");
  });

  it("B13: gibberish finds nothing and gets no spelling toward a near name; a real misspelt name still does", async () => {
    await rec({ title: "Xyzzz onboarding", refs: [{ role: "from", email: "kai@xyzzz.io", name: "Kai Ito" }] });
    await rec({ title: "Xyzzz invoice", refs: [{ role: "from", email: "kai@xyzzz.io", name: "Kai Ito" }] });
    const r = await hybridSearch(ctx, U, { q: "xyzzy plugh", tz: "UTC" });
    assert.equal(r.total, 0, JSON.stringify(r.results.map((x) => x.title)));
    assert.notEqual(r.suggestion?.kind, "spelling", r.suggestion?.text);
    const ok = await hybridSearch(ctx, U, { q: "xyzzy", tz: "UTC" });
    assert.equal(ok.suggestion?.kind, "spelling", "one misspelt name: the person's own word is offered");
    // pure: a suggestion needs every unknown word fixed
    const s = await guidanceFor(ctx, U, { q: "globx plugh", text: "globx plugh", total: 0, fallback: null, hiddenBy: [], nearPerson: null, freshness: [], timeAsked: false, platforms: [], count: async () => 3 });
    assert.notEqual(s?.kind, "spelling");
  });

  it("A2: once the tool says who the person is, their issues are theirs (is:mine), across an assignee kept by address", async () => {
    const sid = await seedSource(b.db, U, LINEAR, "conn:linear");
    const issue = (id: string, who: { name: string; email: string }) => ({
      id, identifier: `ACM-${id}`, title: `Issue ${id}`, description: "", url: `https://linear.app/acme/issue/ACM-${id}`, priority: 2,
      createdAt: "2026-11-15T10:00:00Z", updatedAt: "2026-11-19T10:00:00Z", archivedAt: null, completedAt: null, canceledAt: null, dueDate: null,
      state: { name: "Todo", type: "unstarted" }, assignee: who, creator: { name: "Theo Park", email: "theo@acme.com" }, externalUserCreator: null,
      team: { key: "ACM", name: "Acme" }, project: null, labels: { nodes: [] }, history: { nodes: [] }, needs: { nodes: [] },
    });
    const t = new StubTransport({
      [GQL]: (req: FixtureRequest) => {
        const q = String((req.body as { query?: string } | undefined)?.query ?? "");
        if (q.includes("viewer")) return { status: 200, data: { data: { viewer: { id: "lin_dana", name: "Dana Oyelaran", email: "dana@acme-eng.com" } } } };
        return { status: 200, data: { data: { issues: { nodes: [issue("1", { name: "Dana Oyelaran", email: "dana@acme-eng.com" }), issue("2", { name: "Theo Park", email: "theo@acme.com" })], pageInfo: { endCursor: null, hasNextPage: false } } } } };
      },
    });
    await runSource(makeCtx(b, t, { now: () => new Date("2026-11-20T12:00:00Z") }), sid, { trigger: "first" });
    assert.ok(t.calls.some((c) => String((c.body as { query?: string })?.query ?? "").includes("viewer")), "the account call ran");
    const r = await hybridSearch(ctx, U, { q: "is:mine is:open", tz: "UTC" });
    assert.deepEqual(r.results.map((x) => x.title), ["ACM-1 Issue 1"]);
    // the repair at start folds a record made before the address was known
    assert.deepEqual(await repairSelf(ctx, U), { added: 0, merged: 0 });
  });
});
