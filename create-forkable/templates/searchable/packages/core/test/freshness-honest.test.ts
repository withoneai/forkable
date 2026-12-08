// Freshness says what an agent needs (B16 items 5 and 6): a source that updates fine but has brought nothing
// new for far longer than usual is not "current", every source shows its newest item, and a source the grant
// blocks or that waits for access is listed with what to do. Pure rules plus the database read.
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { freshnessLine, freshnessOf, sourceState, AWAITING_NOTE, type SourceClock } from "../src/time/fresh.js";
import { forgetSourceActivity, sourceClocks } from "../src/time/freshness.js";
import { items, rawItems, sources } from "../src/db/schema.js";
import type { EngineCtx } from "../src/ctx.js";
import { makeCtx, seedUser, testDb } from "./helpers.js";

const NOW = Date.parse("2026-12-07T12:00:00Z");
const DAY = 86_400_000;
const clock = (o: Partial<SourceClock>): SourceClock => ({ id: "src_x", platform: "granola", label: "dana@acme.com", status: "idle" as never, mode: "connect", scheduleEvery: 6 * 3_600_000, lastSuccessAt: new Date(NOW - 9 * 60_000), lastAttemptAt: new Date(NOW - 9 * 60_000), ...o });

describe("freshness is honest about quiet and blocked sources", () => {
  it("a source updated minutes ago whose newest note is three weeks old, with notes most days before, is not current", () => {
    const st = sourceState(clock({ newestItemAt: new Date(NOW - 21 * DAY), typicalGapMs: 1.5 * DAY, recentItems: 20 }), NOW, "UTC");
    assert.equal(st.state, "behind");
    assert.match(st.note!, /updated 9 minutes ago, but nothing new since .*usually brings something every 2 days/);
  });

  it("a source One refused on its last run is never current, even while it still syncs the rest (round 2, B16.6)", () => {
    const part = sourceState(clock({ status: "healthy", errorCode: "blocked_by_grant", newestItemAt: new Date(NOW - 3_600_000), typicalGapMs: DAY, recentItems: 20 }), NOW, "UTC");
    assert.equal(part.state, "needs_sign_in");
    assert.match(part.note!, /does not allow part of what it reads/);
    const retrying = sourceState(clock({ status: "new" as never, errorCode: "blocked_by_grant", lastSuccessAt: new Date(NOW - 10 * DAY) }), NOW, "UTC");
    assert.equal(retrying.state, "needs_sign_in");
    assert.match(retrying.note!, /updated 10 days ago, One no longer allows it/);
    const f = freshnessOf([clock({ id: "src_f", platform: "fathom", label: "Fathom", status: "syncing" as never, errorCode: "blocked_by_grant" })], NOW, "UTC");
    assert.equal(f.length, 1);
    assert.match(freshnessLine(f, NOW, "UTC"), /Fathom/);
  });

  it("a slow source keeps its rhythm: a monthly doc last edited two weeks ago is current", () => {
    assert.equal(sourceState(clock({ newestItemAt: new Date(NOW - 14 * DAY), typicalGapMs: 30 * DAY, recentItems: 20 }), NOW, "UTC").state, "current");
    assert.equal(sourceState(clock({ newestItemAt: new Date(NOW - 21 * DAY), typicalGapMs: DAY, recentItems: 4 }), NOW, "UTC").state, "current", "too few items to know a rhythm");
  });

  it("blocked and waiting sources say what to do; a waiting one stays off every answer's first line", () => {
    const f = freshnessOf([
      clock({ id: "src_g", platform: "gmail", newestItemAt: new Date(NOW - 3_600_000), typicalGapMs: 3_600_000, recentItems: 20 }),
      clock({ id: "src_f", platform: "granola", label: null, status: "grant_blocked" as never, lastSuccessAt: new Date(NOW - 10 * DAY) }),
      clock({ id: "src_q", platform: "hubspot", label: null, status: "awaiting_grant" as never, lastSuccessAt: null }),
    ], NOW, "UTC");
    const blocked = f.find((x) => x.sourceIds.includes("src_f"))!;
    assert.equal(blocked.state, "needs_sign_in");
    assert.match(blocked.note!, /allow it again in One/);
    const waiting = f.find((x) => x.sourceIds.includes("src_q"))!;
    assert.equal(waiting.note, AWAITING_NOTE);
    assert.ok(f.find((x) => x.sourceIds.includes("src_g"))!.newestItemAt, "the newest item is in the freshness data");
    const line = freshnessLine(f, NOW, "UTC");
    assert.match(line, /Granola .*allow it again in One/);
    assert.doesNotMatch(line, /HubSpot/);
  });

  describe("read from the database", () => {
    let b: Awaited<ReturnType<typeof testDb>>;
    let ctx: EngineCtx;
    const U = "usr_fresh";
    before(async () => {
      b = await testDb("fresh", { keyword: true });
      await seedUser(b.db, U);
      ctx = makeCtx(b, null, { now: () => new Date(NOW) });
      await b.db.insert(sources).values([
        { id: "src_notes", userId: U, platform: "granola", connectionKey: "live::granola::1", connectionLabel: "dana@acme.com", profileId: "prf_x", profileVersionId: "pfv_x", status: "idle", mode: "connect", scheduleEvery: 6 * 3_600_000, lastSuccessAt: new Date(NOW - 9 * 60_000) } as never,
        { id: "src_wait", userId: U, platform: "hubspot", connectionKey: "pending:hubspot", profileId: "prf_y", profileVersionId: "pfv_y", connectionLabel: "", status: "awaiting_grant", mode: "connect", scheduleEvery: 900_000 } as never,
      ]);
      // a note most days from Oct 27 to Nov 16, then nothing; one more "seen" today with no date of its own, one next month
      let n = 0;
      const add = async (at: number, extra: Record<string, unknown> = {}) => {
        n++;
        await b.db.insert(rawItems).values({ id: `raw_f${n}`, sourceId: "src_notes", externalId: `n${n}`, item: {}, fetchHash: "f" });
        await b.db.insert(items).values({ id: `itm_f${n}`, userId: U, sourceId: "src_notes", rawItemId: `raw_f${n}`, externalId: `n${n}`, platform: "granola", kind: "meeting_note", title: `Note ${n}`, facets: { kind: "meeting_note" } as never, occurredAt: new Date(at), mapHash: "m", bodyHash: "b", contentHash: `h${n}`, ...extra });
      };
      for (let i = 0; i < 20; i++) await add(NOW - (21 + i) * DAY);
      await add(NOW - 60_000, { dateKind: "first_seen" });
      await add(NOW + 20 * DAY);
      forgetSourceActivity();
    });
    after(async () => { await b.done(); });

    it("newest item skips first-seen guesses and future dates; the pending source is listed", async () => {
      const clocks = await sourceClocks(ctx, U);
      const notes = clocks.find((c) => c.id === "src_notes")!;
      assert.equal(notes.newestItemAt!.getTime(), NOW - 21 * DAY);
      assert.equal(notes.recentItems, 20);
      assert.ok(clocks.some((c) => c.id === "src_wait"), "a source waiting for access is in the list");
      const f = freshnessOf(clocks, NOW, "UTC");
      assert.equal(f.find((x) => x.sourceIds.includes("src_notes"))!.state, "behind");
    });
  });
});

describe("text-less items say so (B16 item 4)", () => {
  it("a file indexed by its name only, with a first-seen date", async () => {
    const { contentNotes } = await import("../src/data/textless.js");
    const n = contentNotes({ kind: "doc", platform: "google-drive", hasText: false, dateUnknown: true });
    assert.match(n.text!, /^This file's text was not read: Searchable keeps only its name and details from Google Drive/);
    assert.match(n.date!, /when Searchable first saw it, not when it was made or changed/);
    assert.deepEqual(contentNotes({ kind: "doc", platform: "notion", hasText: true, dateUnknown: false }), { text: null, date: null });
  });
});
