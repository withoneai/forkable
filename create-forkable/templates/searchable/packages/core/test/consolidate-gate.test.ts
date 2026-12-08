// The consolidation gate on the Acme sample (audit C): the labeled pairs in
// fixtures/sample/consolidation-pairs.json against what the demo's index decided.
// No pair labeled different may be merged (wrong-merge rate 0). Recall per phase only grows.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, describe, it } from "node:test";
import { runDemo, DEMO_USER } from "../src/sample/demo.js";
import { evaluatePairs, type LabeledPair } from "../src/consolidate/evaluate.js";
import { decideReview, lookupEntity, reviewMatches } from "../src/consolidate/review.js";
import { unmergeEntity } from "../src/entities/match.js";
import { SAMPLE_SETTINGS } from "../src/settings.js";
import type { EngineCtx } from "../src/ctx.js";
import { testDb } from "./helpers.js";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const PAIRS = (JSON.parse(readFileSync(join(ROOT, "fixtures/sample/consolidation-pairs.json"), "utf8")) as { pairs: LabeledPair[] }).pairs;
/** The phases built so far: positives of later phases are reported, not required. */
export const BUILT_PHASE = 5;

describe("consolidation gate (Acme sample)", () => {
  let b: Awaited<ReturnType<typeof testDb>>;
  before(async () => {
    b = await testDb("consol_gate", { keyword: true });
    const r = await runDemo({ db: b.db, capability: b.capability, root: ROOT, database: { kind: "embedded", version: b.serverVersion, port: b.port } }, () => {});
    assert.deepEqual(r.failures, []);
  });
  after(async () => { await b.done(); });

  it("every labeled pair resolves to real records", async () => {
    const rep = await evaluatePairs(b.db, DEMO_USER, PAIRS);
    const missing = rep.outcomes.filter((o) => !o.resolved).map((o) => JSON.stringify([o.pair.a, o.pair.b]));
    assert.deepEqual(missing, []);
  });

  it("no wrong merge, and every pair of a built phase merges", async () => {
    const rep = await evaluatePairs(b.db, DEMO_USER, PAIRS, { upToPhase: BUILT_PHASE });
    assert.equal(rep.wrongMerges, 0, `wrong merges: ${rep.wrong.map((w) => w.pair.why).join("; ")}`);
    assert.equal(rep.precision, 1);
    const missed = rep.outcomes.filter((o) => o.pair.same && !o.pair.byPerson && (o.pair.phase ?? 0) <= BUILT_PHASE && !o.merged).map((o) => o.pair.why);
    assert.deepEqual(missed, []);
  });

  const ctx = (): EngineCtx => ({ db: b.db, oneConnect: null, capability: b.capability, transport: null, settingsFor: async () => SAMPLE_SETTINGS, emit() {}, log() {}, now: () => new Date() });

  it("the Globex deal is one row: the copy's close date fills in, its reason reads as a copy", async () => {
    const { hybridSearch } = await import("../src/search/hybrid.js");
    const r = await hybridSearch(ctx(), DEMO_USER, { q: "type:deal globex", limit: 10 });
    const deal = r.results.find((x) => x.title === "Globex renewal 2027")!;
    assert.equal(deal.members?.length, 2);
    assert.deepEqual(deal.sources!.map((s) => s.platform).sort(), ["attio", "hubspot"]);
    const copy = deal.members!.find((m) => m.id !== deal.best)!;
    assert.equal(copy.mergedBecause?.rule, "copy");
    assert.match(copy.mergedBecause!.detail, /Same deal in two tools/);
    assert.ok((deal.facets as Record<string, unknown>).closeDate, "the close date kept in one CRM shows on the row");
    assert.equal(deal.when?.kind, "closes");
  });

  it("every sample deal is about its company, and a person list is one row per person", async () => {
    const { sql } = await import("drizzle-orm");
    const r = await b.db.execute(sql`select i.title, count(e.id)::int as n from items i left join entity_links l on l.item_id = i.id left join entities e on e.id = l.entity_id and e.type = 'company'
      where i.user_id = ${DEMO_USER} and i.kind = 'deal' and i.deleted_at is null group by i.id, i.title`);
    assert.deepEqual((r.rows as { title: string; n: number }[]).filter((x) => x.n === 0).map((x) => x.title), []);
    const { hybridSearch } = await import("../src/search/hybrid.js");
    const p = await hybridSearch(ctx(), DEMO_USER, { q: "type:person", limit: 100 });
    assert.equal(new Set(p.results.map((x) => x.people.find((y) => y.role === "is")?.entityId ?? x.id)).size, p.results.length, "no person twice");
  });

  it("mentions and channel days: ACME-311 says where it is named, one channel's threads of one day are one row", async () => {
    const { hybridSearch } = await import("../src/search/hybrid.js");
    const r = await hybridSearch(ctx(), DEMO_USER, { q: "ACME-311", limit: 10 });
    const issue = r.results.find((x) => x.kind === "task" && x.title.startsWith("ACME-311"))!;
    assert.ok((issue.mentionedIn?.count ?? 0) >= 2, "named in a mail and a message");
    const all = await hybridSearch(ctx(), DEMO_USER, { q: "type:message", limit: 200 });
    const days = new Map<string, number>();
    for (const x of all.results.filter((x) => x.kind === "message")) { const k = `${x.sourceId}|${x.title}|${x.occurredAt.slice(0, 10)}`; days.set(k, (days.get(k) ?? 0) + 1); }
    assert.ok([...days.values()].every((n) => n === 1), "no channel twice on one day");
    assert.ok(all.results.some((x) => x.grouped?.by === "channel_day"));
  });

  it("many at once: a group is answered with one press and undone with one, back to the same queue", async () => {
    const { decideGroup, undoBatch } = await import("../src/consolidate/review.js");
    const { companyCandidates } = await import("../src/consolidate/companies.js");
    const { sql } = await import("drizzle-orm");
    // two company records with one name and two web addresses (a made-up Acme-world vendor)
    await b.db.execute(sql`insert into entities (id, user_id, type, name, domain, item_count) values ('ent_vand_1', ${DEMO_USER}, 'company', 'Vandelay', 'vandelay.com', 3), ('ent_vand_2', ${DEMO_USER}, 'company', 'Vandelay Inc.', 'vandelay.io', 2)`);
    await b.db.execute(sql`insert into entity_keys (entity_id, user_id, key) values ('ent_vand_1', ${DEMO_USER}, 'domain:vandelay.com'), ('ent_vand_2', ${DEMO_USER}, 'domain:vandelay.io')`);
    assert.equal(await companyCandidates(b.db, DEMO_USER), 1);
    const q = await reviewMatches(ctx(), DEMO_USER);
    const g = q.groups?.find((x) => x.id === "companies");
    assert.ok(g && g.count >= 1 && g.preview.length >= 1, "the two web addresses wait as a company group");
    assert.equal(g!.suggested, null, "Searchable does not suggest an answer for companies");
    const r = await decideGroup(ctx(), DEMO_USER, "companies", "merge");
    assert.equal(r.done, g!.count);
    assert.equal((await reviewMatches(ctx(), DEMO_USER)).total, q.total - g!.count);
    assert.equal(await undoBatch(ctx(), DEMO_USER, r.batchId), g!.count);
    assert.equal((await reviewMatches(ctx(), DEMO_USER)).total, q.total);
  });

  it("check round: raw lists every deal with its thingId, deals carry their company, Teams-only Mia waits in Review, one row per person", async () => {
    const { hybridSearch } = await import("../src/search/hybrid.js");
    const { sql } = await import("drizzle-orm");
    const nDeals = Number(((await b.db.execute(sql`select count(*)::int as n from items where user_id = ${DEMO_USER} and kind = 'deal' and deleted_at is null`)).rows[0] as { n: number }).n);
    const raw = await hybridSearch(ctx(), DEMO_USER, { q: "type:deal", limit: 50, consolidate: false });
    assert.equal(raw.results.length, nDeals, "raw hides nothing");
    assert.ok(raw.results.every((x) => typeof x.thingId === "string"));
    const globex = raw.results.filter((x) => x.title === "Globex renewal 2027");
    assert.equal(globex.length, 2);
    assert.equal(globex[0]!.thingId, globex[1]!.thingId, "both records name the same thing");
    assert.match(globex[0]!.thingId!, /^thg_/);
    const folded = await hybridSearch(ctx(), DEMO_USER, { q: "type:deal", limit: 50 });
    const deal = folded.results.find((x) => x.title === "Globex renewal 2027")!;
    const co = (await b.db.execute(sql`select e.id from entity_keys k join entities e on e.id = k.entity_id where k.user_id = ${DEMO_USER} and k.key = 'domain:globex.com'`)).rows[0] as { id: string };
    assert.ok(deal.entityIds?.includes(co.id), "the deal is about Globex");
    assert.ok(folded.results.filter((x) => x.kind === "deal").every((x) => (x.entityIds ?? []).length >= 1), "every deal names its company");
    for (const q of ["priya", "type:person", "mia"]) {
      const r = await hybridSearch(ctx(), DEMO_USER, { q, limit: 50 });
      const ids = r.results.filter((x) => x.kind === "person").map((x) => x.people.find((p) => p.role === "is")?.entityId);
      assert.equal(new Set(ids).size, ids.length, `one row per person for ${q}`);
    }
    const q = await reviewMatches(ctx(), DEMO_USER);
    const mia = q.items.find((x) => [x.a.email, x.b.email].includes("mia@acme.com"));
    assert.ok(mia, "Acme's Mia and her Teams guest record wait in Review");
    assert.match(mia!.reason, /60% sure/);
  });

  it("a lookup never guesses: an address is one person, a shared name is a list", async () => {
    const one = await lookupEntity(ctx(), DEMO_USER, "priya@globex.com");
    assert.ok(one.entityId && one.ambiguous === null);
    const two = await lookupEntity(ctx(), DEMO_USER, "Mia Park");
    assert.equal(two.entityId, null);
    // Acme's Mia, Hooli's Mia, and the Teams guest known only by name: all listed, none picked
    assert.ok((two.ambiguous?.length ?? 0) >= 2);
    const emails = two.ambiguous!.flatMap((x) => x.emails);
    assert.ok(emails.includes("mia@acme.com") && emails.includes("mia.park@hooli.dev"));
    const none = await lookupEntity(ctx(), DEMO_USER, "Nobody Atall");
    assert.deepEqual(none, { entityId: null, ambiguous: [] });
  });

  it("the review queue shows Ravi with both sides, and a person's Merge settles it (phase 4 recall)", async () => {
    const q = await reviewMatches(ctx(), DEMO_USER);
    const ravi = q.items.find((x) => [x.a.email, x.b.email].includes("ravi@initech.io"));
    assert.ok(ravi, "Ravi waits for a person");
    assert.equal(ravi!.kind, "possible_match");
    assert.ok(ravi!.a.recent.length >= 1 && ravi!.b.recent.length >= 1, "both sides show what they wrote");
    assert.match(ravi!.reason, /60% sure/);
    assert.ok(await decideReview(ctx(), DEMO_USER, ravi!.id, "merge"));
    const after = await reviewMatches(ctx(), DEMO_USER);
    assert.equal(after.total, q.total - 1);
    // Undo right after a Merge puts the question back (no "not the same" is remembered)
    await unmergeEntity(b.db, DEMO_USER, ravi!.b.id, { undo: true });
    assert.equal((await reviewMatches(ctx(), DEMO_USER)).total, q.total);
    assert.ok(await decideReview(ctx(), DEMO_USER, ravi!.id, "merge"));
    const rep = await evaluatePairs(b.db, DEMO_USER, PAIRS);
    assert.equal(rep.wrongMerges, 0);
    assert.ok(rep.outcomes.find((o) => o.pair.why?.startsWith("Ravi M."))!.merged);
  });
});
