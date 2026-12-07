// E-26 (D6): a first read cut off part way picks up at its saved page on the next run instead of
// starting over (and spending the calls again), and a resumed pass never reconciles deletes.
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { and, eq, isNull } from "drizzle-orm";
import { items } from "../src/db/schema.js";
import { runSource } from "../src/engine/run.js";
import { makeCtx, seedSource, seedUser, StubTransport, testDb, ticketProfile } from "./helpers.js";

const t0 = "2026-11-30T10:00:00Z";
const tk = (id: string) => ({ id, subject: `Ticket ${id}`, description: `About ${id}`, created_at: t0, updated_at: t0, status: "open", requester: "priya@globex.example" });

describe("a cut-off first read resumes (E-26)", () => {
  let b: Awaited<ReturnType<typeof testDb>>;
  let userId: string;
  before(async () => { b = await testDb("resume"); userId = await seedUser(b.db, "usr_resume"); });
  after(async () => { await b.done(); });

  it("picks up at the saved page, reads the rest once, and deletes nothing", async () => {
    let down = true;
    const pages: Record<string, unknown> = {
      "": { tickets: [tk("A1"), tk("A2")], next_cursor: "p2" },
      p2: { tickets: [tk("B1"), tk("B2")], next_cursor: "p3" },
      p3: { tickets: [tk("C1")], next_cursor: null },
    };
    let page1 = 0;
    const t = new StubTransport({
      "sample::list": (req) => {
        const c = String(req.query?.cursor ?? "");
        if (!c) page1++;
        if (c === "p3" && down) return { status: 503, data: { error: "down" } };
        return { status: 200, data: pages[c] };
      },
    });
    const sid = await seedSource(b.db, userId, ticketProfile({ id: "testco.resume" }), "k-resume");
    const first = await runSource(makeCtx(b, t), sid, { trigger: "first" });
    assert.equal(first.outcome, "partial");
    assert.equal(page1, 1);
    down = false;
    const second = await runSource(makeCtx(b, t), sid, { trigger: "schedule" });
    assert.equal(second.outcome, "ok", JSON.stringify(second.error));
    assert.equal(page1, 1, "page 1 was not read again");
    assert.equal(second.tombstoned, 0);
    const live = await b.db.select({ id: items.externalId }).from(items).where(and(eq(items.sourceId, sid), isNull(items.deletedAt)));
    assert.deepEqual(live.map((r) => r.id).sort(), ["A1", "A2", "B1", "B2", "C1"]);
  });

  it("Update from start reads from page 1 even with a saved page", async () => {
    let down = true;
    let page1 = 0;
    const t = new StubTransport({
      "sample::list": (req) => {
        const c = String(req.query?.cursor ?? "");
        if (!c) page1++;
        if (c === "p2" && down) return { status: 503, data: {} };
        return { status: 200, data: c === "" ? { tickets: [tk("X1")], next_cursor: "p2" } : { tickets: [tk("X2")], next_cursor: null } };
      },
    });
    const sid = await seedSource(b.db, userId, ticketProfile({ id: "testco.resume2" }), "k-resume2");
    await runSource(makeCtx(b, t), sid, { trigger: "first" });
    down = false;
    await runSource(makeCtx(b, t), sid, { trigger: "manual", full: true });
    assert.equal(page1, 2);
  });
});
