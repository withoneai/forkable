// The change log (audit D, migration 0008): a fixed sequence on one deal, created, moved from
// Proposal to Won, then removed at the source, read back as a change feed with a cursor (no
// misses, no repeats), as history intervals, and as "what was true then".
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { sql } from "drizzle-orm";
import type { FixtureRequest } from "../src/contract.js";
import { runSource, remapSource } from "../src/engine/run.js";
import { changes, history, valueAt } from "../src/time/changes.js";
import { makeCtx, seedSource, seedUser, StubTransport, testDb, ticketProfile } from "./helpers.js";

const b = await testDb("changes");
const userId = await seedUser(b.db, "usr_changes");
after(async () => { await b.done(); });

let clock = new Date("2026-11-30T09:00:00Z");
const ctx = makeCtx(b, null, { now: () => clock });
let deal: Record<string, unknown> = { id: "d1", subject: "Globex renewal 2027", stage: "Proposal", amount: 80000, status: "open", created_at: "2026-11-02T10:00:00Z", updated_at: "2026-11-29T10:00:00Z", requester: "priya@globex.com" };
const t = new StubTransport({ "sample::list": (_req: FixtureRequest) => ({ status: 200, data: { tickets: [deal], next_cursor: null } }) });
ctx.transport = t;
const p = ticketProfile({
  id: "testco.deals", kind: "deal", incremental: { strategy: "full" } as never,
  fields: { title: "item.subject", occurredAt: { path: "item.created_at", decode: "datetime" }, updatedAt: { path: "item.updated_at", decode: "datetime" }, status: "item.status", facets: { stage: "item.stage", amount: "item.amount" } },
});
let sid = "";

describe("changes: one deal, created, moved, removed", () => {
  before(async () => {
    sid = await seedSource(b.db, userId, p, "k-deals");
    assert.equal((await runSource(ctx, sid, { trigger: "first" })).outcome, "ok");
    clock = new Date("2026-12-01T09:00:00Z");
    deal = { ...deal, stage: "Won", amount: 84000, updated_at: "2026-12-01T08:30:00Z" };
    assert.equal((await runSource(ctx, sid, { trigger: "schedule" })).outcome, "ok");
    clock = new Date("2026-12-02T09:00:00Z");
    deal = { ...deal, status: "deleted", updated_at: "2026-12-02T08:00:00Z" };
    assert.equal((await runSource(ctx, sid, { trigger: "schedule" })).outcome, "ok");
    clock = new Date("2026-12-03T11:05:00Z");
  });

  it("the feed lists new, changed, removed, oldest first, in the reader's zone", async () => {
    const r = await changes(ctx, userId, { since: "2026-11-29T00:00:00Z", tz: "Asia/Qatar" });
    assert.deepEqual(r.changes.map((c) => c.change), ["new", "changed", "deleted"]);
    assert.equal(r.changes[0]!.at, "2026-11-30T12:00:00+03:00");
    assert.deepEqual(r.changes[1]!.fields.map((f) => f.sentence).sort(), ["Amount: 80000 to 84000", "Stage: Proposal to Won"]);
    assert.equal(r.changes[1]!.changedAt, "2026-12-01T11:30:00+03:00");
    assert.equal(r.changes[1]!.summary, "Globex renewal 2027: Amount: 80000 to 84000; Stage: Proposal to Won".replace(/Amount.*Won/, r.changes[1]!.fields.map((f) => f.sentence).join("; ")));
    assert.equal(r.changes[2]!.summary, "Globex renewal 2027: Removed at the source");
    assert.equal(r.asOf, "2026-12-03T14:05:00+03:00");
  });

  it("a cursor pages through without missing or repeating, then stays quiet", async () => {
    const seen: string[] = [];
    let cursor: string | undefined;
    let first = true;
    for (let i = 0; i < 6; i++) {
      const r = await changes(ctx, userId, first ? { since: "2026-11-29T00:00:00Z", limit: 1 } : { cursor, limit: 1 });
      first = false;
      for (const c of r.changes) seen.push(c.change);
      cursor = r.nextCursor;
      if (!r.changes.length) break;
    }
    assert.deepEqual(seen, ["new", "changed", "deleted"]);
    const again = await changes(ctx, userId, { cursor });
    assert.equal(again.changes.length, 0);
  });

  it("history keeps the earlier value with its interval, and answers what was true then", async () => {
    const itemId = ((await b.db.execute(sql`select id from items where source_id = ${sid}`)).rows as { id: string }[])[0]!.id;
    const h = await history(ctx, userId, itemId, "UTC");
    const stage = h.fields.find((f) => f.field === "stage")!;
    assert.equal(stage.current, "Won");
    assert.deepEqual(stage.values.map((v) => [v.value, v.validFrom, v.validTo, v.basis]), [
      ["Proposal", "2026-11-30T09:00:00+00:00", "2026-12-01T08:30:00+00:00", "first_seen"],
      ["Won", "2026-12-01T08:30:00+00:00", null, "source"],
    ]);
    assert.equal(valueAt(h, Date.parse("2026-12-01T00:00:00Z")).stage, "Proposal");
    assert.equal(valueAt(h, Date.parse("2026-12-02T00:00:00Z")).stage, "Won");
    assert.equal(valueAt(h, Date.parse("2026-11-01T00:00:00Z")).stage, undefined, "before Searchable saw it: unknown");
    assert.equal(h.removedAt, "2026-12-02T09:00:00+00:00");
  });

  it("a re-map from stored records is not a change", async () => {
    const n = async () => Number(((await b.db.execute(sql`select count(*)::int as n from item_changes where source_id = ${sid}`)).rows[0] as { n: number }).n);
    const before = await n();
    await b.db.execute(sql`update sources set map_hash = 'old' where id = ${sid}`);
    await b.db.execute(sql`update items set map_hash = 'old' where source_id = ${sid}`);
    await remapSource(ctx, sid);
    assert.equal(await n(), before);
  });
});

// B1, B9, B10 (MCP test run 2026-12-07): catching up reads the whole window newest first, by when Searchable
// saw each change, with an honest total; a calendar's "changed_at" (the event's new start) is never when it
// changed; since takes hours and minutes and refuses what it cannot read; filters by tool and by person.
describe("changes: newest first over the whole window", () => {
  let itemId = "";
  before(async () => {
    itemId = ((await b.db.execute(sql`select id from items where source_id = ${sid}`)).rows as { id: string }[])[0]!.id;
    // three more moments a sync saw this deal move; the last one says it changed a month ahead (a calendar's start)
    for (const [at, field, from, to, changedAt] of [
      ["2026-12-02T10:00:00Z", "owner", "Mia", "Lena", null],
      ["2026-12-03T09:00:00Z", "closeDate", "2026-12-20", "2026-12-28", null],
      ["2026-12-03T10:30:00Z", "title", "Globex renewal 2027", "Globex renewal 2027 (signed)", "2027-01-13T18:00:00Z"],
    ] as const) {
      await b.db.execute(sql`insert into item_changes (user_id, item_id, source_id, field, old_value, new_value, changed_at, observed_at, basis)
        values (${userId}, ${itemId}, ${sid}, ${field}, ${JSON.stringify(from)}::jsonb, ${JSON.stringify(to)}::jsonb, ${changedAt}, ${at}::timestamptz, 'sync_diff')`);
    }
  });

  it("the newest change comes first and the total is the window's", async () => {
    const r = await changes(ctx, userId, { since: "2026-11-29T00:00:00Z", order: "newest", limit: 2, tz: "UTC" });
    assert.equal(r.sort, "newest");
    assert.equal(r.total, 6, "new, changed, deleted, and the three moves");
    assert.equal(r.changes[0]!.fields[0]!.field, "title");
    assert.equal(r.changes[0]!.at, "2026-12-03T10:30:00+00:00");
    assert.equal(r.changes[1]!.at, "2026-12-03T09:00:00+00:00");
    assert.equal(r.nextOffset, 2);
    const at = r.changes.map((c) => Date.parse(c.at));
    assert.deepEqual(at, [...at].sort((x, y) => y - x));
  });

  it("paging by offset never repeats and keeps the total", async () => {
    const seen: string[] = [];
    let offset: number | null = 0;
    while (offset !== null) {
      const r = await changes(ctx, userId, { since: "2026-11-29T00:00:00Z", order: "newest", limit: 2, offset, tz: "UTC" });
      assert.equal(r.total, 6);
      for (const c of r.changes) seen.push(`${c.change}@${c.at}`);
      offset = r.nextOffset ?? null;
    }
    assert.equal(seen.length, 6);
    assert.equal(new Set(seen).size, 6);
    assert.equal(seen.at(-1)!.split("@")[0], "new");
  });

  it("an event time in changed_at is not when it changed, in the feed or in history (B9)", async () => {
    const r = await changes(ctx, userId, { since: "2026-12-03T10:00:00Z", order: "newest", tz: "UTC" });
    assert.equal(r.changes[0]!.changedAt, null, "a time after Searchable saw the change is not a change time");
    const h = await history(ctx, userId, itemId, "UTC");
    const title = h.fields.find((f) => f.field === "title")!;
    assert.equal(title.since, "2026-12-03T10:30:00+00:00");
    assert.equal(title.values.at(-1)!.basis, "sync");
  });

  it("since reads hours and minutes, and an unreadable one is an error naming since (B10)", async () => {
    const one = await changes(ctx, userId, { since: "1h", order: "newest", tz: "UTC" });
    assert.equal(one.timeFilter!.since, "2026-12-03T10:05:00+00:00");
    assert.deepEqual(one.changes.map((c) => c.at), ["2026-12-03T10:30:00+00:00"]);
    const ninety = await changes(ctx, userId, { since: "90m", order: "newest", tz: "UTC" });
    assert.equal(ninety.timeFilter!.since, "2026-12-03T09:35:00+00:00");
    const words = await changes(ctx, userId, { since: "3 hours ago", order: "newest", tz: "UTC" });
    assert.equal(words.total, 2);
    await assert.rejects(changes(ctx, userId, { since: "blursday" }), (e: Error & { code?: string }) => e.code === "bad_request" && /^since: "blursday"/.test(e.message));
  });

  it("filters by tool and by a person the item involves", async () => {
    const none = await changes(ctx, userId, { since: "2026-11-29T00:00:00Z", order: "newest", platforms: ["notion"] });
    assert.equal(none.total, 0);
    const platform = ((await b.db.execute(sql`select platform from items where id = ${itemId}`)).rows as { platform: string }[])[0]!.platform;
    const own = await changes(ctx, userId, { since: "2026-11-29T00:00:00Z", order: "newest", platforms: [platform] });
    assert.equal(own.total, 6);
    await b.db.execute(sql`insert into entities (id, user_id, type, name, primary_email) values ('ent_chg_priya', ${userId}, 'person', 'Priya Shah', 'priya@globex.com') on conflict do nothing`);
    await b.db.execute(sql`insert into entities (id, user_id, type, name) values ('ent_chg_owen', ${userId}, 'person', 'Owen Price') on conflict do nothing`);
    await b.db.execute(sql`insert into entity_links (item_id, entity_id, role, source_id) values (${itemId}, 'ent_chg_priya', 'attendee', ${sid}) on conflict do nothing`);
    const her = await changes(ctx, userId, { since: "2026-11-29T00:00:00Z", order: "newest", entityId: "ent_chg_priya" });
    assert.equal(her.total, 6, "a deal she is on counts as about her");
    const him = await changes(ctx, userId, { since: "2026-11-29T00:00:00Z", order: "newest", entityId: "ent_chg_owen" });
    assert.equal(him.total, 0);
  });

  it("the forward cursor still polls oldest first with nothing missed", async () => {
    const seen: string[] = [];
    let cursor: string | undefined;
    for (let i = 0; i < 10; i++) {
      const r = await changes(ctx, userId, cursor ? { cursor, limit: 2 } : { since: "2026-11-29T00:00:00Z", limit: 2 });
      if (!r.changes.length) break;
      seen.push(...r.changes.map((c) => c.at));
      cursor = r.nextCursor;
    }
    assert.equal(seen.length, 6);
    assert.deepEqual(seen, [...seen].sort());
  });
});
