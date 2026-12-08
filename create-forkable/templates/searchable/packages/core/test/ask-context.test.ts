// What `ask` reads (B14): never less than search would show, and for a question about time the newest items
// first. On the Acme sample plus one mail saying the Globex signature call moved (the sample has none).
import assert from "node:assert/strict";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, describe, it } from "node:test";
import { sql } from "drizzle-orm";
import { runDemo, DEMO_USER } from "../src/sample/demo.js";
import { askContext, namesIn } from "../src/chat/retrieve.js";
import { contextBlock } from "../src/chat/run.js";
import { hybridSearch } from "../src/search/hybrid.js";
import { entityLinks, items, rawItems } from "../src/db/schema.js";
import { SAMPLE_SETTINGS } from "../src/settings.js";
import type { EngineCtx } from "../src/ctx.js";
import { testDb } from "./helpers.js";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const NOW = new Date("2026-11-27T12:00:00Z");

describe("ask reads what search would, newest first for a question about time", () => {
  let b: Awaited<ReturnType<typeof testDb>>;
  let ctx: EngineCtx;
  let moved = "";
  before(async () => {
    b = await testDb("ask_context", { keyword: true });
    const r = await runDemo({ db: b.db, capability: b.capability, root: ROOT, now: NOW, database: { kind: "embedded", version: b.serverVersion, port: b.port } }, () => {});
    assert.deepEqual(r.failures, []);
    ctx = { db: b.db, oneConnect: null, capability: b.capability, transport: null, settingsFor: async () => SAMPLE_SETTINGS, emit() {}, log() {}, now: () => NOW };
    // two hours ago Priya asked to move the signature call; the words say "signature call", never "meeting"
    const src = (await b.db.execute(sql`select id from sources where user_id = ${DEMO_USER} and platform = 'gmail' limit 1`)).rows[0] as { id: string };
    moved = "itm_moved_call";
    await b.db.insert(rawItems).values({ id: "raw_moved_call", sourceId: src.id, externalId: "moved-call", item: {}, fetchHash: "f" });
    await b.db.insert(items).values({ id: moved, userId: DEMO_USER, sourceId: src.id, rawItemId: "raw_moved_call", externalId: "moved-call", platform: "gmail", kind: "email_thread", title: "Re: signature call", body: "Can we push the signature call to Thursday at 10? Something came up on our side.", snippet: "Can we push the signature call to Thursday at 10? Something came up on our side.", facets: { kind: "email_thread" } as never, occurredAt: new Date(NOW.getTime() - 2 * 3_600_000), mapHash: "m", bodyHash: "b", contentHash: "h-moved" });
    const priya = (await b.db.execute(sql`select e.id from entity_keys k join entities e on e.id = k.entity_id where k.user_id = ${DEMO_USER} and k.key = 'email:priya@globex.com' and e.merged_into_id is null`)).rows[0] as { id: string };
    const globex = (await b.db.execute(sql`select id from entities where user_id = ${DEMO_USER} and type = 'company' and domain = 'globex.com' and merged_into_id is null`)).rows[0] as { id: string };
    await b.db.insert(entityLinks).values([{ itemId: moved, entityId: priya.id, role: "from", sourceId: src.id }, { itemId: moved, entityId: globex.id, role: "from", sourceId: src.id }]);
  });
  after(async () => { await b.done(); });

  it("names in a question", () => {
    assert.deepEqual(namesIn("When is my meeting with Globex Ventures and has the time changed?"), ["Globex Ventures"]);
    assert.deepEqual(namesIn("What did Priya Shah send me on Monday?"), ["Priya Shah"]);
    assert.deepEqual(namesIn("anything from ravi@initech.io this week"), ["ravi@initech.io"]);
  });

  it("a company typed the way people say it: its newest mail (the move) and its coming-up call reach the model, in date order", async () => {
    const q = "When is my meeting with Globex Ventures and has the time changed?";
    const first = (await hybridSearch(ctx, DEMO_USER, { q, limit: 12, understand: true })).results;
    assert.ok(!first.some((r) => r.id === moved), "the question's own search alone misses the mail (it reads \"my meeting\" as type:meeting)");
    const c = await askContext(ctx, DEMO_USER, q, first, { max: 20 });
    assert.ok(c.byDate);
    const ids = c.rows.map((r) => r.id);
    assert.ok(ids.includes(moved), "the mail that moved it is read");
    assert.ok(c.rows.some((r) => /signature call/i.test(r.title) && r.kind === "event"), "the call itself is read");
    const past = c.rows.filter((r) => Date.parse(r.when?.at ?? r.occurredAt) <= NOW.getTime());
    assert.equal(past[0]!.id, moved, "newest past item first");
    for (let i = 1; i < past.length; i++) assert.ok(Date.parse(past[i - 1]!.when?.at ?? past[i - 1]!.occurredAt) >= Date.parse(past[i]!.when?.at ?? past[i]!.occurredAt));
    assert.ok(c.notes.some((n) => /closest company is Globex/.test(n)), c.notes.join());
    const block = contextBlock(c.rows.map((r, i) => ({ ...r, n: i + 1 })), "BOUNDARY", c);
    assert.match(block, /The items are in date order/);
    assert.match(block, /Note from the lookup: Nothing is named "Globex Ventures"/);
  });

  it("most recent email: the newest mail is first", async () => {
    const q = "What was the last email I got?";
    const first = (await hybridSearch(ctx, DEMO_USER, { q, limit: 12, understand: true })).results;
    const c = await askContext(ctx, DEMO_USER, q, first, { max: 20 });
    const newestMail = (await b.db.execute(sql`select id from items where user_id = ${DEMO_USER} and kind = 'email_thread' and deleted_at is null and occurred_at <= ${NOW.toISOString()}::timestamptz order by occurred_at desc limit 1`)).rows[0] as { id: string };
    const firstPast = c.rows.find((r) => Date.parse(r.when?.at ?? r.occurredAt) <= NOW.getTime())!;
    assert.equal(firstPast.id, newestMail.id);
  });

  it("a question not about time keeps the search's own order", async () => {
    const q = "what is in the Globex account plan";
    const first = (await hybridSearch(ctx, DEMO_USER, { q, limit: 12, understand: true })).results;
    const c = await askContext(ctx, DEMO_USER, q, first, { max: 20 });
    assert.equal(c.byDate, false);
    assert.ok(c.rows.length >= first.length || c.rows.length === 20);
  });
});
