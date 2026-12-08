// Findings from the MCP test run of 2026-12-07 (builder B: search core and time): the relevance floor
// under time sorts and counts (B5, B11, B13), a recurring series shown as its next meeting (B7),
// plain sentences read as filters (B12), guidance that blames the right filter and never repeats the
// call (B12, improvement 10), the executive filters (improvement 3), calendar answers sent as mail
// (improvement 6), hours and minutes as time units, and the small text fixes (B15 items 9, 11, 12).
import assert from "node:assert/strict";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, describe, it } from "node:test";
import { sql } from "drizzle-orm";
import type { EngineCtx } from "../src/ctx.js";
import { runDemo, DEMO_USER } from "../src/sample/demo.js";
import { hybridSearch, isCalendarReply, normalQuery, ownerAddresses, relevanceFloor, seriesFirst, isBulkMail, LOOSE_KEEP, RELEVANCE, type FloorRow } from "../src/search/hybrid.js";
import { dropOps } from "../src/search/guidance.js";
import { queryCacheKey } from "../src/embed/index.js";
import { durationMs, findDates, resolveDateValue } from "../src/query/dates.js";
import { parseQuery } from "../src/query/parse.js";
import { understandQuery, type Vocab } from "../src/query/understand.js";
import { timeFilterOf } from "../src/time/filter.js";
import { baseSubject, timeline } from "../src/time/timeline.js";
import { SAMPLE_SETTINGS } from "../src/settings.js";
import { testDb } from "./helpers.js";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const NOW = new Date("2026-12-03T11:05:00Z");

describe("the relevance floor (pure)", () => {
  const row = (id: string, o: Partial<FloorRow>): FloorRow => ({ id, kw: false, title: false, exact: false, d: null, textless: false, ...o });
  it("keyword, title and exact hits always count; a far meaning tail does not", () => {
    const f = relevanceFloor([row("kw", { kw: true }), row("t", { title: true, titleSim: 0.8 }), row("near", { d: 0.42 }), row("tail1", { d: 0.7 }), row("tail2", { d: 0.73 })]);
    assert.deepEqual([...f.keep].sort(), ["kw", "near", "t"]);
    assert.equal(f.loose, false);
    assert.equal(f.matched, 3);
  });
  it("a meaning match near a close best one counts (round 2: only when the best is itself close)", () => {
    const f = relevanceFloor([row("a", { d: 0.52 }), row("b", { d: 0.56 }), row("c", { d: 0.58 }), row("d", { d: 0.7 })]);
    assert.deepEqual([...f.keep].sort(), ["a", "b"]);
    assert.equal(f.loose, false);
  });
  it("gibberish whose best is over the close cut-off: only loosely related, never real matches (round 2, B13)", () => {
    const f = relevanceFloor([row("a", { d: 0.58 }), row("b", { d: 0.62 }), row("c", { d: 0.64 }), row("d", { d: 0.7 })]);
    assert.equal(f.loose, true);
    assert.equal(f.matched, 0);
    assert.deepEqual([...f.why.values()].every((w) => w === "loose"), true);
  });
  it("a title only a little like the words is no match ('the' and 'the-acme', round 2, B13)", () => {
    const f = relevanceFloor([row("weak", { title: true, titleSim: 0.33 }), row("kw", { kw: true })]);
    assert.deepEqual([...f.keep], ["kw"]);
    const typo = relevanceFloor([row("globex", { title: true, titleSim: 0.55 })], { meaning: false });
    assert.deepEqual([...typo.keep], ["globex"]);
    assert.equal(typo.why.get("globex"), "title");
  });
  it("weak titles alone, no meaning model: kept only as loosely related", () => {
    const f = relevanceFloor([row("w1", { title: true, titleSim: 0.32 }), row("w2", { title: true, titleSim: 0.4 })], { meaning: false });
    assert.equal(f.loose, true);
    assert.deepEqual([...f.keep], ["w2", "w1"]);
  });
  it("a quoted phrase matches only its words: nothing near, nothing loose", () => {
    const none = relevanceFloor([row("near", { d: 0.3 }), row("t", { title: true, titleSim: 0.9 })], { phrase: true });
    assert.equal(none.keep.size, 0);
    assert.equal(none.loose, false);
    const hit = relevanceFloor([row("kw", { kw: true }), row("near", { d: 0.3 })], { phrase: true });
    assert.deepEqual([...hit.keep], ["kw"]);
  });
  it("the cut-offs live in one place and the floor reads them on each call", () => {
    const was = RELEVANCE.vecClose, under = RELEVANCE.nearBestUnder;
    try {
      RELEVANCE.vecClose = 0.3; RELEVANCE.nearBestUnder = 0.3;
      assert.equal(relevanceFloor([row("a", { d: 0.42 }), row("k", { kw: true })]).keep.has("a"), false);
    } finally { RELEVANCE.vecClose = was; RELEVANCE.nearBestUnder = under; }
    assert.equal(relevanceFloor([row("a", { d: 0.42 }), row("k", { kw: true })]).keep.has("a"), true);
  });
  it("bulk mail is told apart from mail a person wrote", () => {
    assert.equal(isBulkMail({ kind: "email_thread", lane: "low" }), true);
    assert.equal(isBulkMail({ kind: "email_thread", labels: ["CATEGORY_PROMOTIONS"] }), true);
    assert.equal(isBulkMail({ kind: "email_thread", facets: { lastFrom: "Acme News <news@acme.com>" } }), true);
    assert.equal(isBulkMail({ kind: "email_thread", lane: "needs_you", facets: { lastFrom: "Priya Shah <priya@globex.com>" } }), false);
    assert.equal(isBulkMail({ kind: "message", lane: "low" }), false);
  });
  it("a record with almost no text never wins by meaning unless very close", () => {
    const f = relevanceFloor([row("customer", { d: 0.4, textless: true }), row("mail", { d: 0.5 })]);
    assert.deepEqual([...f.keep], ["mail"]);
    assert.deepEqual([...relevanceFloor([row("twin", { d: 0.2, textless: true })]).keep], ["twin"]);
  });
  it("nothing close: the nearest few, said to be loose (nonsense words)", () => {
    const rows = Array.from({ length: 40 }, (_, i) => row(`r${i}`, { d: 0.7 + i / 1000, textless: i % 2 === 0 }));
    const f = relevanceFloor(rows);
    assert.equal(f.loose, true);
    assert.equal(f.matched, 0);
    assert.equal(f.keep.size, LOOSE_KEEP);
    assert.ok([...f.keep].every((id) => Number(id.slice(1)) % 2 === 1), "rows with text before text-less ones");
  });
  it("keyword only (meaning off): every candidate is a match", () => {
    const f = relevanceFloor([row("a", { kw: true }), row("b", { kw: true })]);
    assert.equal(f.keep.size, 2);
  });
});

describe("a recurring series shows its next meeting (B7, pure)", () => {
  const ev = (id: string, start: string) => ({ id, kind: "event" as const, occurred_at: start, facets: { start } as never, updated_at: null });
  const now = Date.parse("2026-12-03T11:05:00Z");
  const series = new Map([["far", "s"], ["next", "s"], ["past", "s"]]);
  it("the next one coming up, where the series first ranked", () => {
    const out = seriesFirst([ev("other", "2026-12-01T09:00:00Z"), ev("far", "2028-11-29T09:00:00Z"), ev("past", "2026-12-01T09:00:00Z"), ev("next", "2026-12-05T09:00:00Z")], series, now);
    assert.deepEqual(out.map((x) => x.id), ["other", "next", "far", "past"]);
  });
  it("else the most recent past one", () => {
    const s2 = new Map([["a", "s"], ["b", "s"]]);
    const out = seriesFirst([ev("a", "2026-10-01T09:00:00Z"), ev("b", "2026-11-30T09:00:00Z")], s2, now);
    assert.deepEqual(out.map((x) => x.id), ["b", "a"]);
  });
});

describe("time units: hours and minutes everywhere", () => {
  const now = new Date("2026-11-12T10:00:00Z");
  it("durations: m is minutes, mo months", () => {
    assert.equal(durationMs("1h"), 3_600_000);
    assert.equal(durationMs("90m"), 5_400_000);
    assert.equal(durationMs("2 hours ago"), 7_200_000);
    assert.equal(durationMs("last-30-minutes"), 1_800_000);
    assert.equal(durationMs("3mo"), 90 * 86_400_000);
    assert.equal(durationMs("blursday"), null);
  });
  it("a filter value and a since read them", () => {
    assert.equal(resolveDateValue("1h", now, "UTC")!.from, "2026-11-12T09:00:00.000Z");
    assert.equal(resolveDateValue("2-hours-ago", now, "UTC")!.from, "2026-11-12T08:00:00.000Z");
    assert.equal(parseQuery("after:90m", now, "UTC").errors.length, 0);
  });
  it("plain words read them", () => {
    assert.deepEqual(findDates("mail from the past 2 hours", now, "UTC").map((d) => d.insert), ["after:2026-11-12T08:00:00.000Z"]);
    assert.deepEqual(findDates("anything in the last hour", now, "UTC").map((d) => d.insert), ["after:2026-11-12T09:00:00.000Z"]);
  });
});

describe("small text fixes (B15)", () => {
  it("is: and has: errors list the valid values (item 9)", () => {
    const e = parseQuery("is:important", NOW, "UTC").errors[0]!.message;
    assert.match(e, /^is: unknown value "important" \(use one of: unread, vip, needs-you, waiting, mine, open, overdue, unanswered/);
  });
  it("an exact instant a tool sent is never the time phrase (item 11)", () => {
    const p = parseQuery("globex after:2026-11-07T05:00:00.000Z", NOW, "UTC");
    const f = timeFilterOf(p, [], "UTC")!;
    assert.equal(f.phrase, null);
    assert.equal(f.since, "2026-11-07T05:00:00+00:00");
    assert.equal(timeFilterOf(parseQuery("globex after:7d", NOW, "UTC"), [], "UTC")!.phrase, "after:7d");
  });
  it("the query cache key ignores case, spacing and a trailing question mark (improvement 11)", () => {
    assert.equal(queryCacheKey("m", "Globex  renewal?"), queryCacheKey("m", "globex renewal"));
    assert.equal(normalQuery(" Globex\tRenewal "), "globex renewal");
  });
  it("calendar answers sent as mail are known by their subject (improvement 6)", () => {
    assert.equal(isCalendarReply({ kind: "email_thread", title: "Accepted: Weekly sync @ Tue 8 Dec" }), true);
    assert.equal(isCalendarReply({ kind: "email_thread", title: "Updated invitation: Board prep" }), true);
    assert.equal(isCalendarReply({ kind: "email_thread", title: "Accepted terms for the renewal" }), false);
    assert.equal(isCalendarReply({ kind: "event", title: "Accepted: x" }), false);
  });
  it("a dropped filter comes out of what was run, never the same call (B12)", () => {
    assert.equal(dropOps("type:mail from:priya@x.com after:2026-11-30 before:2026-12-07", "from:priya@x.com"), "type:mail after:2026-11-30 before:2026-12-07");
  });
});

describe("plain sentences read as filters (B12)", () => {
  const vocab: Vocab = {
    entities: [
      { id: "p_dana", type: "person", name: "Dana Oyelaran", email: "dana@acme.com", isSelf: true, itemCount: 200 },
      { id: "p_priya", type: "person", name: "Priya Shah", email: "priya@globex.com", itemCount: 40 },
      { id: "p_mia", type: "person", name: "Mia Park", email: "mia@acme.com", itemCount: 20 },
      { id: "c_stripe", type: "company", name: "Stripe", domain: "stripe.com", itemCount: 30 },
    ],
    platforms: ["gmail", "linear", "stripe"],
    kinds: { gmail: ["email_thread"], linear: ["task"], stripe: ["person", "record"] },
  };
  const now = new Date("2026-11-12T10:00:00Z");
  const U = (q: string) => understandQuery(q, vocab, { now, tz: "UTC" });
  it("what did <name> send me in <month>: the name is the sender", () => {
    assert.deepEqual(U("what did Priya send me in October").understood.map((u) => u.filter), ["from:priya@globex.com", "after:2026-10-01 before:2026-11-01"]);
    assert.equal(U("what did priya send me").query, "from:priya@globex.com");
    assert.deepEqual(U("send Priya the deck").understood, [], "an order to send is not a sender");
  });
  it("mail from a tool that holds no mail is the company", () => {
    const r = U("unread mail from stripe since monday");
    assert.ok(r.understood.some((u) => u.filter === "with:stripe.com"), JSON.stringify(r.understood));
    assert.ok(!r.understood.some((u) => u.filter.startsWith("in:")));
    assert.equal(r.suggestions.length, 0);
  });
  it("issues assigned to a person in a state", () => {
    assert.deepEqual(U("linear issues assigned to mia in progress").understood.map((u) => u.filter), ["in:linear", "to:mia@acme.com", 'status:"in progress"']);
  });
  it("open, overdue and unanswered", () => {
    assert.deepEqual(U("open linear issues").understood.map((u) => u.filter), ["is:open", "in:linear"]);
    assert.deepEqual(U("overdue issues").understood.map((u) => u.filter), ["is:overdue", "type:issue"]);
    assert.deepEqual(U("emails awaiting my reply").understood.map((u) => u.filter), ["type:mail", "is:unanswered"]);
  });
});

describe("on the Acme sample", () => {
  let b: Awaited<ReturnType<typeof testDb>>;
  let ctx: EngineCtx;
  const S = (q: string, o: Record<string, unknown> = {}) => hybridSearch(ctx, DEMO_USER, { q, limit: 50, tz: "UTC", ...o });
  before(async () => {
    b = await testDb("mcprunb");
    ctx = { db: b.db, oneConnect: null, capability: b.capability, transport: null, settingsFor: async () => SAMPLE_SETTINGS, emit() {}, log() {}, now: () => NOW };
    const r = await runDemo({ db: b.db, capability: b.capability, root: ROOT, now: NOW, database: { kind: "embedded", version: b.serverVersion, port: b.port } }, () => {});
    assert.deepEqual(r.failures, []);
  });
  after(async () => { await b.done(); });

  it("punctuation alone is no search, never every item (B13)", async () => {
    const r = await S("((((");
    assert.equal(r.total, 0);
    assert.equal(r.suggestion?.kind, "no_words");
    assert.equal(r.counts.scope.all, 0);
  });

  it("status:open is the open group over every tool's words; closed the rest (improvement 3)", async () => {
    const open = await S("type:issue status:open");
    const isOpen = await S("type:issue is:open");
    assert.ok(open.total > 0);
    assert.equal(open.total, isOpen.total);
    const closed = await S("type:issue status:closed");
    const all = await S("type:issue");
    assert.equal(open.total + closed.total, all.total);
  });

  it("is:overdue lists open issues and deals due before today", async () => {
    const t = ((await b.db.execute(sql`select id from items where user_id = ${DEMO_USER} and kind = 'task' and deleted_at is null order by id limit 2`)).rows as { id: string }[]);
    await b.db.execute(sql`update items set due_at = '2026-11-20T00:00:00Z', status = 'In Progress', facets = facets - 'stateType' where id = ${t[0]!.id}`);
    await b.db.execute(sql`update items set due_at = '2026-11-20T00:00:00Z', status = 'Done', facets = facets - 'stateType' where id = ${t[1]!.id}`);
    const r = await S("is:overdue", { consolidate: false });
    const ids = r.results.map((x) => x.id);
    assert.ok(ids.includes(t[0]!.id), "open and due before today");
    assert.ok(!ids.includes(t[1]!.id), "done is never overdue");
    assert.ok(r.results.every((x) => x.kind === "task" || x.kind === "deal"));
  });

  it("is:unanswered: threads whose last message is not the person's own and not automated", async () => {
    const self = await ownerAddresses(ctx, DEMO_USER);
    assert.ok(self.size > 0);
    const r = await S("is:unanswered", { consolidate: false, limit: 200 });
    assert.ok(r.total > 0);
    const facts = (await b.db.execute(sql`select id, facets->>'lastFrom' as last from items where id in (${sql.join(r.results.map((x) => sql`${x.id}`), sql`, `)})`)).rows as { id: string; last: string }[];
    for (const f of facts) {
      const addr = (/<([^>]+)>/.exec(f.last)?.[1] ?? f.last).toLowerCase().trim();
      assert.ok(!self.has(addr), `${f.id} was last written by the person`);
      assert.ok(!/no-?reply|notification/.test(addr), `${f.id} is automated`);
    }
    // a thread the person answered last is left out
    const mine = (await b.db.execute(sql`select id from items where user_id = ${DEMO_USER} and kind = 'email_thread' and deleted_at is null order by id limit 1`)).rows as { id: string }[];
    await b.db.execute(sql`update items set facets = jsonb_set(facets, '{lastFrom}', ${JSON.stringify(`Dana <${[...self][0]}>`)}::jsonb) where id = ${mine[0]!.id}`);
    const again = await S("is:unanswered", { consolidate: false, limit: 200 });
    assert.ok(!again.results.some((x) => x.id === mine[0]!.id));
    // two is: filters are both true
    const both = await S("is:unanswered is:unread", { consolidate: false, limit: 200 });
    assert.ok(both.total <= again.total);
  });

  it("calendar answers sent as mail fold into one row and rank under the mail about the thing (improvement 6)", async () => {
    const mail = ((await b.db.execute(sql`select id, title from items where user_id = ${DEMO_USER} and kind = 'email_thread' and deleted_at is null and title ilike '%pilot data import%' limit 1`)).rows as { id: string; title: string }[])[0]!;
    const two = ((await b.db.execute(sql`select id from items where user_id = ${DEMO_USER} and kind = 'email_thread' and deleted_at is null and source_id = (select source_id from items where id = ${mail.id}) and id <> ${mail.id} order by id limit 2`)).rows as { id: string }[]);
    await b.db.execute(sql`update items set title = 'Accepted: Pilot data import review @ Tue 8 Dec', group_key = null where id = ${two[0]!.id}`);
    await b.db.execute(sql`update items set title = 'Declined: Pilot data import review @ Tue 8 Dec', group_key = null where id = ${two[1]!.id}`);
    const r = await S("pilot data import");
    const replies = r.results.filter((x) => /^(Accepted|Declined):/.test(x.title));
    assert.equal(replies.length, 1, r.results.map((x) => x.title).join(" | "));
    assert.equal(replies[0]!.grouped?.by, "calendar_replies");
    assert.equal(replies[0]!.grouped?.count, 2);
    assert.ok(r.results.findIndex((x) => x.title === mail.title) < r.results.indexOf(replies[0]!), "the real mail first");
    const asked = await S("accepted pilot data import");
    const acc = asked.results.find((x) => /^Accepted:/.test(x.title));
    assert.ok(acc && !acc.grouped, "words that ask for answers show them as they are");
    // round 2 (I6): newest first too, even when the answer is the newest mail
    await b.db.execute(sql`update items set occurred_at = now() - interval '1 minute' where id = ${two[0]!.id}`);
    const newest = await S("pilot data import", { sort: "newest" });
    const at = newest.results.findIndex((x) => /^(Accepted|Declined):/.test(x.title));
    assert.ok(at > 0 && newest.results.slice(at).every((x) => /^(Accepted|Declined):/.test(x.title)), newest.results.map((x) => x.title).join(" | "));
  });

  it("a recurring meeting is its next instance in a search (B7)", async () => {
    // three instances of one weekly meeting: last week, next week and two years out (the far one ranks first by id)
    const evs = ((await b.db.execute(sql`select id from items where user_id = ${DEMO_USER} and kind = 'event' and deleted_at is null and source_id = (select source_id from items where user_id = ${DEMO_USER} and kind = 'event' and deleted_at is null order by id limit 1) order by id limit 3`)).rows as { id: string }[]).map((x) => x.id);
    assert.equal(evs.length, 3);
    const starts = ["2028-11-29T09:00:00Z", "2026-11-26T09:00:00Z", "2026-12-10T09:00:00Z"];
    for (const [i, id] of evs.entries()) {
      await b.db.execute(sql`update items set title = 'Acme weekly forecast sync', occurred_at = ${starts[i]}::timestamptz, local_date = null,
        facets = jsonb_set(jsonb_set(facets, '{start}', ${JSON.stringify(starts[i])}::jsonb), '{end}', ${JSON.stringify(starts[i]!.replace("09:00", "09:30"))}::jsonb) where id = ${id}`);
      await b.db.execute(sql`delete from identity_keys where item_id = ${id} and key like 'series:%'`);
      await b.db.execute(sql`insert into identity_keys (user_id, key, item_id, strength) values (${DEMO_USER}, 'series:acme-weekly-forecast', ${id}, 'strong')`);
    }
    for (const sort of ["best", "newest", "oldest"]) {
      const r = await S("weekly forecast sync", { sort });
      const rows = r.results.filter((x) => x.title === "Acme weekly forecast sync");
      assert.equal(rows.length, 1, `${sort}: ${r.results.map((x) => x.title).join(" | ")}`);
      assert.equal(rows[0]!.best ?? rows[0]!.id, evs[2], `${sort}: the next meeting, never the one two years out`);
      assert.equal(rows[0]!.grouped?.by, "series");
    }
  });

  it("guidance: the time window is blamed before a filter, with the nearest real thing, and never the same call (B12, improvement 10)", async () => {
    const r = await S("from:priya@globex.com type:mail", { since: "2020-01-01", until: "2020-02-01" });
    assert.equal(r.total, 0);
    assert.equal(r.suggestion?.kind, "widen_time");
    assert.match(r.suggestion!.text, /^Nothing from priya@globex\.com in that time\. Without the time limit, \d+ match; the latest is /);
    const read = await S("emails from priya in 2020", { understand: true });
    assert.equal(read.total, 0);
    assert.equal(read.suggestion?.kind, "widen_time");
    assert.notEqual(read.suggestion?.query, "emails from priya in 2020");
    assert.ok(!/after:|before:/.test(read.suggestion!.query ?? ""), read.suggestion?.query ?? "");
    assert.ok(((await S(read.suggestion!.query!)).total) > 0, "the suggested query finds what it says");
  });

  it("guidance: a source with items outside the window is never said to have nothing (B12)", async () => {
    const r = await S("source:linear", { since: "2020-01-01", until: "2020-02-01" });
    assert.equal(r.total, 0);
    assert.equal(r.suggestion?.kind, "widen_time");
  });

  it("guidance: a name nobody has is said so (improvement 10)", async () => {
    const r = await S("from:nobody@nowhere.zz");
    assert.equal(r.total, 0);
    assert.equal(r.suggestion?.kind, "nearest");
    assert.match(r.suggestion!.text, /^nobody@nowhere\.zz is not a person or company Searchable knows/);
  });

  it("a timeline by words that name a company is that company's timeline (improvement 7)", async () => {
    for (const q of ["Globex", "globex.com", "Globex Ventures"]) {
      const t = await timeline(ctx, DEMO_USER, { q, tz: "UTC" });
      assert.equal(t.subject.kind, "entity", q);
      assert.equal(t.subject.title, "Globex");
      assert.equal(t.subject.readAs, q);
    }
    const words = await timeline(ctx, DEMO_USER, { q: "renewal pricing", tz: "UTC" });
    assert.equal(words.subject.kind, "query");
  });

  it("a timeline of a mail thread has what shares its subject, not only itself (improvement 7)", async () => {
    assert.equal(baseSubject("RE: Fwd: Accepted: Pilot data import @ Tue 8 Dec"), "pilot data import");
    const mail = ((await b.db.execute(sql`select id, title from items where user_id = ${DEMO_USER} and kind = 'email_thread' and deleted_at is null and title = 'Q3 update and board date' limit 1`)).rows as { id: string; title: string }[])[0]!;
    const other = ((await b.db.execute(sql`select id from items where user_id = ${DEMO_USER} and kind = 'email_thread' and deleted_at is null and id <> ${mail.id} and title not ilike '%pilot%' order by id desc limit 1`)).rows as { id: string }[])[0]!;
    await b.db.execute(sql`update items set title = ${`Fwd: ${mail.title}`}, group_key = null where id = ${other.id}`);
    const t = await timeline(ctx, DEMO_USER, { itemId: mail.id, tz: "UTC", limit: 20 });
    const ids = [...t.past, ...t.upcoming].map((x) => x.best ?? x.id);
    assert.ok(ids.includes(mail.id));
    assert.ok(ids.includes(other.id), "the forward is on the thread's timeline");
  });

  it("what each filter hides runs only when asked or when the page is empty (improvement 11)", async () => {
    const many = await S("type:mail globex");
    const always = await S("type:mail globex", { filterCounts: "always" });
    if (many.total >= 1) assert.equal(many.hiddenBy?.length ?? 0, 0);
    assert.ok((always.hiddenBy?.length ?? 0) > 0 || always.total === 0);
    const t = await S("globex renewal", { timings: true });
    assert.ok(t.timings && typeof t.timings.keyword === "number" && typeof t.timings.total === "number");
  });
});
