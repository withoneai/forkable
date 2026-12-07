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
