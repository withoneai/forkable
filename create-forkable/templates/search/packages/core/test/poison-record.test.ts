// E-10 (D1): one bad record never blocks a source. A NUL character is stripped, a record Postgres
// refuses and a record whose detail will not load are skipped and written to item_errors, and
// the rest of the page and the next pages are read.
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { and, eq, isNull } from "drizzle-orm";
import { itemErrors, items, sources } from "../src/db/schema.js";
import { runSource } from "../src/engine/run.js";
import { makeCtx, seedSource, seedUser, StubTransport, testDb, ticketProfile } from "./helpers.js";

const t0 = "2026-11-30T10:00:00Z";
const tk = (id: string, extra: Record<string, unknown> = {}) => ({ id, subject: `Ticket ${id}`, description: `About ${id}`, created_at: t0, updated_at: t0, status: "open", requester: "priya@globex.example", ...extra });

describe("a bad record never blocks a source (E-10)", () => {
  let b: Awaited<ReturnType<typeof testDb>>;
  let userId: string;
  before(async () => { b = await testDb("poison"); userId = await seedUser(b.db, "usr_poison"); });
  after(async () => { await b.done(); });

  it("a NUL record is read with the NUL removed; a record Postgres refuses is skipped and written down; the next page still comes", async () => {
    const t = new StubTransport({
      "sample::list": (req) => req.query?.cursor === "p2"
        ? { status: 200, data: { tickets: [tk("T4")], next_cursor: null } }
        // per_page 2 in the helper profile, but a page may carry more
        : { status: 200, data: { tickets: [tk("T1", { description: "a\u0000b with a NUL" }), tk("T2", { subject: "broken \ud800 surrogate", weird: "\ud800" }), tk("T3")], next_cursor: "p2" } },
    });
    const sid = await seedSource(b.db, userId, ticketProfile({ id: "testco.poison" }), "k-poison");
    const r = await runSource(makeCtx(b, t), sid, { trigger: "first" });
    assert.equal(r.outcome, "ok", JSON.stringify(r.error));
    const live = await b.db.select().from(items).where(and(eq(items.sourceId, sid), isNull(items.deletedAt)));
    assert.deepEqual(live.map((i) => i.externalId).sort(), ["T1", "T3", "T4"]);
    assert.equal(live.find((i) => i.externalId === "T1")!.body.includes("\u0000"), false);
    const errs = await b.db.select().from(itemErrors).where(eq(itemErrors.sourceId, sid));
    assert.equal(errs.length, 1);
    assert.equal(errs[0]!.externalId, "T2");
    assert.equal(errs[0]!.stage, "normalize");
    // a second run tries it again and counts the attempt; the source stays healthy
    await runSource(makeCtx(b, t), sid, { trigger: "manual", full: true });
    const [again] = await b.db.select().from(itemErrors).where(eq(itemErrors.sourceId, sid));
    assert.equal(again!.attempts, 2);
    const [s] = await b.db.select().from(sources).where(eq(sources.id, sid));
    assert.equal(s!.status, "healthy");
  });

  it("a record whose detail fetch fails is skipped; the others on the page are read", async () => {
    const t = new StubTransport({
      "sample::list": () => ({ status: 200, data: { tickets: [tk("H1"), tk("H2"), tk("H3")], next_cursor: null } }),
      "sample::get": (req) => req.path.includes("H2") || JSON.stringify(req.pathParams ?? {}).includes("H2")
        ? { status: 400, data: { error: "this one is malformed at the provider" } }
        : { status: 200, data: { ticket: { notes: "detail" } } },
    });
    const p = ticketProfile({ id: "testco.poisonhyd", hydrate: { request: { actionId: "sample::get", pathVars: { id: "{{ item.id }}" } }, resultsPath: "ticket", fingerprint: "{{ item.updated_at }}" } });
    const sid = await seedSource(b.db, userId, p, "k-poisonhyd");
    const r = await runSource(makeCtx(b, t), sid, { trigger: "first" });
    assert.equal(r.outcome, "ok", JSON.stringify(r.error));
    const live = await b.db.select().from(items).where(and(eq(items.sourceId, sid), isNull(items.deletedAt)));
    assert.deepEqual(live.map((i) => i.externalId).sort(), ["H1", "H3"]);
    const errs = await b.db.select().from(itemErrors).where(eq(itemErrors.sourceId, sid));
    assert.deepEqual(errs.map((e) => [e.externalId, e.stage]), [["H2", "hydrate"]]);
  });

  it("when every detail on a page fails, the page fails as before (the provider is down, not a record)", async () => {
    const t = new StubTransport({
      "sample::list": () => ({ status: 200, data: { tickets: [tk("D1"), tk("D2")], next_cursor: null } }),
      "sample::get": () => ({ status: 400, data: { error: "down" } }),
    });
    const p = ticketProfile({ id: "testco.alldown", hydrate: { request: { actionId: "sample::get", pathVars: { id: "{{ item.id }}" } }, resultsPath: "ticket" } });
    const sid = await seedSource(b.db, userId, p, "k-alldown");
    const r = await runSource(makeCtx(b, t), sid, { trigger: "first" });
    assert.equal(r.outcome, "partial");
  });
});
