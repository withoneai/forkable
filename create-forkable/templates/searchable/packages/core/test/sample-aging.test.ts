// The sample as days pass (scripts/aged): its day count on its own calendar, and the quiet re-read
// that moves it to today without writing a change for every record.
import assert from "node:assert/strict";
import { after, describe, it } from "node:test";
import { sql } from "drizzle-orm";
import { runSource } from "../src/engine/run.js";
import { loadSampleWorld, resolveRel, sampleDaysBehind } from "../src/sample/world.js";
import { changes } from "../src/time/changes.js";
import { count, makeCtx, seedSource, seedUser, StubTransport, testDb, ticketProfile } from "./helpers.js";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

describe("sampleDaysBehind counts days on the sample's calendar", () => {
  it("same day, the next morning, a week, and across the November DST change", () => {
    const at = new Date("2026-12-02T09:00:00Z"); // 1:00 AM Pacific
    assert.equal(sampleDaysBehind(at, new Date("2026-12-02T23:00:00Z")), 0);
    assert.equal(sampleDaysBehind(at, new Date("2026-12-03T08:30:00Z")), 1, "00:30 Pacific the next day");
    assert.equal(sampleDaysBehind(at, new Date("2026-12-09T09:00:00Z")), 7);
    assert.equal(sampleDaysBehind(new Date("2026-10-31T19:00:00Z"), new Date("2026-11-01T19:00:00Z")), 1, "the day the clocks go back");
    assert.equal(sampleDaysBehind(at, new Date("2027-01-11T09:00:00Z")), 40);
  });
  it("a world read from one anchor gives the same dates however late it is read", () => {
    const root = join(fileURLToPath(new URL(".", import.meta.url)), "..", "..", "..", "fixtures", "sample");
    const anchor = new Date("2026-11-20T18:00:00Z");
    const a = JSON.stringify([...loadSampleWorld(root, anchor).pages.entries()]);
    const b = JSON.stringify([...loadSampleWorld(root, new Date(anchor)).pages.entries()]);
    assert.equal(a, b);
    // whole days forward keep every wall time: "-2d 14:00" lands at 14:00 Pacific either way
    const x = resolveRel("-2d 14:00", anchor), y = resolveRel("-2d 14:00", new Date(+anchor + 7 * 86_400_000));
    assert.equal(+y - +x, 7 * 86_400_000);
  });
});

const b = await testDb("aging");
after(async () => { await b.done(); });

describe("a quiet re-read moves the dates and writes no change rows", () => {
  it("on a fixture source the dates move and the change feed stays quiet", async () => {
    const userId = await seedUser(b.db, "usr_aging");
    let clock = new Date("2026-12-01T09:00:00Z");
    const ctx = makeCtx(b, null, { now: () => clock });
    let created = "2026-11-28T10:00:00Z";
    ctx.transport = new StubTransport({ "sample::list": () => ({ status: 200, data: { tickets: [{ id: "t1", subject: "Lunch", status: "open", created_at: created, updated_at: created, requester: "owen@acme.com" }], next_cursor: null } }) });
    const p = ticketProfile({ id: "testco.aging", incremental: { strategy: "full" } as never });
    const sid = await seedSource(b.db, userId, p, "k-aging");
    assert.equal((await runSource(ctx, sid, { trigger: "first" })).outcome, "ok");
    clock = new Date("2026-12-08T09:00:00Z");
    created = "2026-12-05T10:00:00Z";
    assert.equal((await runSource(ctx, sid, { trigger: "reindex", full: true, quiet: true })).outcome, "ok");
    const at = ((await b.db.execute(sql`select occurred_at from items where source_id = ${sid}`)).rows as { occurred_at: Date }[])[0]!.occurred_at;
    assert.equal(new Date(at).toISOString(), "2026-12-05T10:00:00.000Z", "the date moved");
    assert.equal(await count(b.db, sql`select count(*) as n from item_changes where source_id = ${sid}`), 0, "no change rows");
    const feed = await changes(ctx, userId, { since: "2026-12-02T00:00:00Z" });
    assert.equal(feed.changes.filter((c) => c.change === "changed").length, 0);
  });
});
