// A source too costly to re-read in full (Slack history) re-reads a recent window on schedule and
// removes what vanished inside it (audit D-11): an older message outside the window is left alone,
// and the removal shows in the change feed.
import assert from "node:assert/strict";
import { after, it } from "node:test";
import { sql } from "drizzle-orm";
import type { FixtureRequest } from "../src/contract.js";
import { runSource } from "../src/engine/run.js";
import { changes } from "../src/time/changes.js";
import { makeCtx, seedSource, seedUser, StubTransport, testDb, ticketProfile } from "./helpers.js";

const b = await testDb("recwin");
const userId = await seedUser(b.db, "usr_recwin");
after(async () => { await b.done(); });

let clock = new Date("2026-12-01T09:00:00Z");
let list = [
  { id: "old", subject: "Old note", status: "open", created_at: "2026-09-01T10:00:00Z", updated_at: "2026-09-01T10:00:00Z", requester: "a@acme.com" },
  { id: "keep", subject: "Kept", status: "open", created_at: "2026-11-25T10:00:00Z", updated_at: "2026-11-25T10:00:00Z", requester: "a@acme.com" },
  { id: "gone", subject: "Deleted later", status: "open", created_at: "2026-11-28T10:00:00Z", updated_at: "2026-11-28T10:00:00Z", requester: "a@acme.com" },
];
const reads: string[] = [];
const t = new StubTransport({
  "sample::list": (req: FixtureRequest) => {
    const since = String((req.query as Record<string, string>).updated_since);
    reads.push(since);
    return { status: 200, data: { tickets: list.filter((x) => x.updated_at >= since), next_cursor: null } };
  },
});
const ctx = makeCtx(b, t, { now: () => clock });

it("a due pass re-reads 30 days, removes what vanished there, and leaves older items alone", async () => {
  const p = ticketProfile({ id: "testco.win", incremental: { strategy: "watermark", field: "item.updated_at", overlap: "1m", initial: "365d" }, deletes: { reconcile: "onFullPass", fullPassEvery: "7d", reconcileWindow: "30d" } } as never);
  const sid = await seedSource(b.db, userId, p, "k-win");
  assert.equal((await runSource(ctx, sid, { trigger: "first" })).outcome, "ok");
  assert.equal(reads.at(-1), "2025-12-01T09:00:00.000Z", "the first run reads the whole backfill");
  // the source deletes one message and the scheduled pass comes due a week later; "old" is outside the window and not re-read
  list = list.filter((x) => x.id !== "gone");
  clock = new Date("2026-12-09T09:00:00Z");
  const r = await runSource(ctx, sid, { trigger: "schedule" });
  assert.equal(r.outcome, "ok");
  assert.equal(r.fullPass, true);
  assert.equal(reads.at(-1), "2026-11-09T09:00:00.000Z", "a window pass, never the whole backfill");
  const live = ((await b.db.execute(sql`select external_id from items where source_id = ${sid} and deleted_at is null order by external_id`)).rows as { external_id: string }[]).map((x) => x.external_id);
  assert.deepEqual(live, ["keep", "old"]);
  const feed = await changes(ctx, userId, { since: "2026-12-08T00:00:00Z" });
  assert.deepEqual(feed.changes.map((c) => [c.change, c.item.title]), [["deleted", "Deleted later"]]);
});
