// Time (audit D, LAUNCH-CONTRACT): named times in the reader's zone, freshness said plainly,
// time filters that close, and newest meaning newest that happened. A pure part on fixed
// rows and a database part on the Acme sample frozen at Thu 3 Dec 2026 11:05 UTC (14:05 in Asia/Qatar).
import assert from "node:assert/strict";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, describe, it } from "node:test";
import type { EngineCtx } from "../src/ctx.js";
import { runDemo, DEMO_USER } from "../src/sample/demo.js";
import { boostScore, hybridSearch } from "../src/search/hybrid.js";
import { remapSource } from "../src/engine/run.js";
import { sql } from "drizzle-orm";
import { parseQuery } from "../src/query/parse.js";
import { SAMPLE_SETTINGS } from "../src/settings.js";
import { dateInZone, ianaZone, isoInZone, relativeText, zoneLabel } from "../src/time/format.js";
import { timeOf } from "../src/time/when.js";
import { freshnessLine, freshnessOf, sourceState, type SourceClock } from "../src/time/freshness.js";
import { testDb } from "./helpers.js";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const NOW = new Date("2026-12-03T11:05:00Z");
const now = NOW.getTime();
const DOHA = "Asia/Qatar", LA = "America/Los_Angeles";

describe("time: writing an instant for a reader", () => {
  it("ISO with the reader's offset, never Z", () => {
    assert.equal(isoInZone(NOW, DOHA), "2026-12-03T14:05:00+03:00");
    assert.equal(isoInZone(NOW, LA), "2026-12-03T03:05:00-08:00");
    assert.equal(isoInZone(NOW, "UTC"), "2026-12-03T11:05:00+00:00");
  });
  it("across the DST change in Los Angeles (1 Nov 2026)", () => {
    assert.equal(isoInZone("2026-11-01T08:30:00Z", LA), "2026-11-01T01:30:00-07:00");
    assert.equal(isoInZone("2026-11-01T09:30:00Z", LA), "2026-11-01T01:30:00-08:00");
    assert.equal(dateInZone("2026-11-01", LA), "2026-11-01T00:00:00-07:00");
    assert.equal(dateInZone("2026-11-02", LA), "2026-11-02T00:00:00-08:00");
  });
  it("zone labels", () => {
    assert.equal(zoneLabel(DOHA, now), "GMT+3");
    assert.equal(zoneLabel("Asia/Kolkata", now), "GMT+5:30");
    assert.equal(zoneLabel("UTC", now), "GMT");
  });
  it("relative words count calendar days in the reader's zone", () => {
    assert.equal(relativeText(now - 12 * 3_600_000, now, DOHA), "12 hours ago");
    assert.equal(relativeText(now - 30 * 60_000, now, DOHA), "30 minutes ago");
    assert.equal(relativeText(Date.parse("2026-12-01T10:00:00Z"), now, DOHA), "2 days ago");
    assert.equal(relativeText(Date.parse("2026-12-08T17:00:00Z"), now, DOHA), "in 5 days");
  });
});

describe("time: when, per kind of thing", () => {
  const event = { kind: "event" as const, occurred_at: "2026-12-08T17:00:00.000Z", facets: { kind: "event", start: "2026-12-08T17:00:00.000Z", end: "2026-12-08T17:30:00.000Z", timeZone: LA } };
  it("a meeting written in Asia/Qatar names its own zone too", () => {
    const t = timeOf(event, { tz: DOHA, now });
    assert.equal(t.when.kind, "starts");
    assert.equal(t.when.at, "2026-12-08T20:00:00+03:00");
    assert.equal(t.when.human, "in 5 days, Tue 8 Dec 20:00 to 20:30 GMT+3 (09:00 Los Angeles)");
    assert.equal(t.when.sourceTz, LA);
    assert.equal(t.times.end, "2026-12-08T20:30:00+03:00");
    assert.equal(t.upcoming, true);
  });
  it("in its own zone it does not repeat the zone", () => {
    const t = timeOf(event, { tz: LA, now });
    assert.equal(t.when.human, "in 5 days, Tue 8 Dec 09:00 to 09:30 GMT-8");
    assert.equal(t.when.sourceTz, null);
  });
  it("an all-day event is the same calendar date in every zone (D-04)", () => {
    const flight = { kind: "event" as const, occurred_at: "2026-12-22T00:00:00.000Z", facets: { kind: "event", start: "2026-12-22T00:00:00.000Z", end: "2026-12-23T00:00:00.000Z", allDay: true, timeZone: LA } };
    for (const tz of [DOHA, LA, "Pacific/Auckland"]) {
      const t = timeOf(flight, { tz, now });
      assert.equal(t.when.human, "in 3 weeks, Tue 22 Dec, all day", tz);
      assert.ok(t.when.at.startsWith("2026-12-22T00:00:00"), tz);
      assert.equal(t.when.dateOnly, true);
    }
    const offsite = { kind: "event" as const, occurred_at: "2026-12-09T00:00:00.000Z", facets: { kind: "event", start: "2026-12-09T00:00:00.000Z", end: "2026-12-11T00:00:00.000Z", allDay: true } };
    assert.equal(timeOf(offsite, { tz: LA, now }).when.human, "in 6 days, Wed 9 Dec to Thu 10 Dec, all day");
    // as the database hands it back after 0006: the end in the occurred_end column, a Date
    const fromDb = timeOf({ ...offsite, occurred_end: new Date("2026-12-11T00:00:00.000Z"), local_date: "2026-12-09" }, { tz: DOHA, now });
    assert.equal(fromDb.when.human, "in 6 days, Wed 9 Dec to Thu 10 Dec, all day");
    assert.equal(fromDb.when.lastDay, "2026-12-10");
    const fromRaw = timeOf({ ...offsite, occurred_end: "2026-12-10 19:00:00-05", local_date: "2026-12-09" }, { tz: DOHA, now });
    assert.equal(fromRaw.when.lastDay, "2026-12-10", "Postgres text from a raw query");
  });
  it("mail is when it was last sent", () => {
    const t = timeOf({ kind: "email_thread", occurred_at: "2026-12-02T23:05:00Z", updated_at: "2026-12-02T23:05:00Z", facets: { kind: "email_thread", messageCount: 5 } }, { tz: DOHA, now });
    assert.equal(t.when.kind, "sent");
    assert.equal(t.when.human, "12 hours ago, Thu 3 Dec 02:05 GMT+3");
    assert.equal(t.upcoming, false);
  });
  it("an open task with a due date is due then; a done one is when it was made", () => {
    const open = timeOf({ kind: "task", occurred_at: "2026-11-21T18:00:00Z", facets: { kind: "task", due: "2026-12-23T00:00:00.000Z", state: "In Progress", stateType: "started" } }, { tz: LA, now });
    assert.equal(open.when.kind, "due");
    assert.equal(open.when.human, "in 3 weeks, Wed 23 Dec");
    assert.equal(open.when.at, "2026-12-23T00:00:00-08:00");
    assert.equal(open.times.created, isoInZone("2026-11-21T18:00:00Z", LA));
    assert.equal(open.upcoming, true);
    const done = timeOf({ kind: "task", occurred_at: "2026-11-21T18:00:00Z", facets: { kind: "task", due: "2026-12-23", state: "Done", stateType: "completed" } }, { tz: LA, now });
    assert.equal(done.when.kind, "created");
    assert.equal(done.times.due, "2026-12-23T00:00:00-08:00");
  });
  it("a deal with a close date closes then", () => {
    const t = timeOf({ kind: "deal", occurred_at: "2026-10-18T16:00:00Z", facets: { kind: "deal", closeDate: "2026-12-18T00:00:00.000Z", stage: "Contract sent" } }, { tz: DOHA, now });
    assert.equal(t.when.kind, "closes");
    assert.equal(t.when.human, "in 2 weeks, Fri 18 Dec");
  });
  it("a record with no date of its own says so (D-16)", () => {
    const t = timeOf({ kind: "record", occurred_at: "2026-11-30T09:00:00Z", date_kind: "first_seen", facets: { kind: "record" } }, { tz: DOHA, now });
    assert.equal(t.when.kind, "created");
    assert.match(t.when.human, /^date unknown, first seen 3 days ago, Mon 30 Nov 12:00 GMT\+3$/);
  });
  it("a close date sent with a time of day is still that day, never the created date", () => {
    const t = timeOf({ kind: "deal", occurred_at: "2026-10-18T17:00:00Z", facets: { kind: "deal", closeDate: "2026-12-18T05:00:00.000Z" } }, { tz: DOHA, now }); // a UTC-5 portal's midnight
    assert.equal(t.when.kind, "closes");
    assert.equal(t.when.human, "in 2 weeks, Fri 18 Dec");
  });
  it("a close or due date reads as its day from every documented shape (round 3)", () => {
    const deal = (closeDate: unknown, extra: Record<string, unknown> = {}) => timeOf({ kind: "deal", occurred_at: "2026-10-18T16:00:00Z", facets: { kind: "deal", closeDate }, ...extra }, { tz: LA, now });
    // HubSpot: ISO at midnight UTC, a portal's midnight sent as an instant (Asia/Qatar and Los Angeles), epoch ms as a string (v1)
    for (const v of ["2026-12-18T00:00:00Z", "2026-12-18T00:00:00.000Z", "2026-12-17T21:00:00Z", "2026-12-18T08:00:00Z", "1797552000000", 1797552000000, "2026-12-18"]) {
      const t = deal(v);
      assert.equal(t.when.kind, "closes", String(v));
      assert.equal(t.when.at, "2026-12-18T00:00:00-08:00", String(v));
      assert.equal(t.times.due, "2026-12-18T00:00:00-08:00", String(v));
    }
    // Attio: a date attribute is a bare date; a task's due the same in every zone
    for (const tz of [DOHA, LA, "Pacific/Auckland"]) assert.ok(timeOf({ kind: "task", occurred_at: "2026-11-01T10:00:00Z", facets: { kind: "task", due: "2026-12-23", state: "Todo" } }, { tz, now }).when.at.startsWith("2026-12-23T00:00:00"));
    // Postgres text from a raw query
    assert.equal(deal("2026-12-17 21:00:00-03").when.at, "2026-12-18T00:00:00-08:00");
    // a folded row whose close date only its copy had: the due_at column
    assert.equal(deal(undefined, { due_at: "2026-12-18T00:00:00Z" }).when.kind, "closes");
    // never "closes" without a readable day
    const tbd = deal("TBD");
    assert.equal(tbd.when.kind, "created");
    assert.equal(tbd.when.at, isoInZone("2026-10-18T16:00:00Z", LA));
  });
  it("mail is sent when the person wrote the last message (any of their accounts), received when someone else did (last round)", () => {
    const self = new Set(["dana@acme.com", "dana@acme.eu"]);
    const thread = (lastFrom: string) => timeOf({ kind: "email_thread", occurred_at: "2026-12-02T23:05:00Z", facets: { kind: "email_thread", messageCount: 2, lastFrom } }, { tz: DOHA, now, self });
    // you started it, they answered: received
    assert.equal(thread("priya@globex.com").when.kind, "received");
    // they started it, you answered last, from your other account: sent
    assert.equal(thread("dana@acme.eu").when.kind, "sent");
    assert.equal(thread("Dana Oyelaran <Dana@Acme.com>").when.kind, "sent");
    assert.match(thread("priya@globex.com").when.human, /^12 hours ago/);
  });
  it("a doc is when it was last edited", () => {
    const t = timeOf({ kind: "doc", occurred_at: "2026-10-01T10:00:00Z", updated_at: "2026-12-03T10:05:00Z", facets: { kind: "doc" } }, { tz: DOHA, now });
    assert.equal(t.when.kind, "edited");
    assert.equal(t.when.human, "1 hour ago, Thu 3 Dec 13:05 GMT+3");
  });
});

describe("time: recency by kind (D-22)", () => {
  const same = 1 / 61;
  it("an old contract beats yesterday's newsletter for the same words", () => {
    const contract = boostScore(same, 0, 3 * 365, false, "doc", "Globex master services agreement");
    const newsletter = boostScore(same, 0, 1, false, "email_thread", "The Field Notes digest");
    assert.ok(contract > newsletter, `${contract} > ${newsletter}`);
  });
  it("a chat message fades in weeks, a deal keeps its weight for months, a person never fades", () => {
    assert.ok(boostScore(same, 0, 30, false, "message") < boostScore(same, 0, 30, false, "deal"));
    assert.equal(boostScore(same, 0, 3000, false, "person"), boostScore(same, 0, 0, false, "person"));
    // a meeting next week is as near as one last week
    assert.equal(boostScore(same, 0, Math.abs(-7), false, "event"), boostScore(same, 0, 7, false, "event"));
  });
});

describe("time: zones from the source", () => {
  it("Outlook's Windows zone names read as IANA", () => {
    assert.equal(ianaZone("Pacific Standard Time"), LA);
    assert.equal(ianaZone("Arab Standard Time"), "Asia/Riyadh");
    assert.equal(ianaZone("Asia/Qatar"), DOHA);
    assert.equal(ianaZone("Nowhere Standard Time"), null);
  });
});

describe("time: freshness", () => {
  const H = 3_600_000;
  const clock = (o: Partial<SourceClock>): SourceClock => ({ id: "s1", platform: "gmail", label: "dana@acme.com", status: "healthy", mode: "connect", scheduleEvery: 6 * H, lastSuccessAt: new Date(now - H), lastAttemptAt: null, ...o });
  it("current, behind, sign in, failing, never", () => {
    assert.equal(sourceState(clock({}), now, DOHA).state, "current");
    assert.deepEqual(sourceState(clock({ lastSuccessAt: new Date(now - 4 * 24 * H) }), now, DOHA), { state: "behind", note: "updated 4 days ago" });
    assert.deepEqual(sourceState(clock({ status: "auth_needed", lastSuccessAt: new Date(now - 4 * 24 * H) }), now, DOHA), { state: "needs_sign_in", note: "updated 4 days ago, needs you to sign in again" });
    assert.equal(sourceState(clock({ status: "error" }), now, DOHA).state, "failing");
    assert.equal(sourceState(clock({ lastSuccessAt: null, status: "new" }), now, DOHA).state, "never_synced");
    // the sample's data is fixed: never behind
    assert.equal(sourceState(clock({ mode: "fixture", lastSuccessAt: new Date(now - 90 * 24 * H) }), now, DOHA).state, "current");
    // a weekly source is not behind after a day
    assert.equal(sourceState(clock({ scheduleEvery: 7 * 24 * H, lastSuccessAt: new Date(now - 2 * 24 * H) }), now, DOHA).state, "current");
  });
  it("one line per tool and account, the worst of its sources, and one sentence to repeat", () => {
    const f = freshnessOf([
      clock({ id: "a" }), clock({ id: "b", status: "auth_needed", lastSuccessAt: new Date(now - 4 * 24 * H) }),
      clock({ id: "c", platform: "hubspot", label: null, scheduleEvery: H, lastSuccessAt: new Date(now - 2 * 24 * H) }),
      clock({ id: "d", platform: "linear", label: null }),
    ], now, DOHA);
    assert.equal(f.length, 3);
    assert.equal(f[0]!.source, "Gmail, dana@acme.com");
    assert.equal(f[0]!.state, "needs_sign_in");
    assert.deepEqual(f[0]!.sourceIds, ["a", "b"]);
    assert.equal(f[0]!.lastSyncedAt, isoInZone(now - 4 * 24 * H, DOHA));
    assert.equal(freshnessLine(f, now, DOHA), "As of Thu 3 Dec 14:05 GMT+3. Gmail, dana@acme.com updated 4 days ago, needs you to sign in again. HubSpot updated 2 days ago. Everything else is current.");
  });
  it("a label that only repeats the tool's name is no account: never \"Notion, Notion\" (B15.10)", () => {
    const f = freshnessOf([clock({ id: "n1", platform: "notion", label: "Notion" }), clock({ id: "n2", platform: "notion", label: "notion" }), clock({ id: "g", platform: "granola", label: "Granola" })], now, DOHA);
    assert.deepEqual(f.map((x) => x.source).sort(), ["Granola", "Notion"]);
    assert.ok(f.every((x) => x.account === null));
  });
});

describe("time: filters", () => {
  it("on:<= a day keeps that day (D-19)", () => {
    const p = parseQuery("on:<=2026-11-05", NOW, "UTC");
    const v = (p.clauses[0] as { values: { resolved?: string }[] }).values[0]!;
    assert.equal(v.resolved, "2026-11-06T00:00:00.000Z");
  });
  it("sort:newest is read and never filters", () => {
    const p = parseQuery("globex sort:newest", NOW, "UTC");
    assert.equal(p.errors.length, 0);
    assert.equal(parseQuery("sort:sideways", NOW, "UTC").errors.length, 1);
  });
});

describe("time: the Acme sample at Thu 3 Dec 2026 14:05 in Asia/Qatar", () => {
  let b: Awaited<ReturnType<typeof testDb>>;
  let ctx: EngineCtx;
  before(async () => {
    b = await testDb("time");
    ctx = { db: b.db, oneConnect: null, capability: b.capability, transport: null, settingsFor: async () => SAMPLE_SETTINGS, emit() {}, log() {}, now: () => NOW };
    const r = await runDemo({ db: b.db, capability: b.capability, root: ROOT, now: NOW, database: { kind: "embedded", version: b.serverVersion, port: b.port } }, () => {});
    assert.equal(r.failures.length, 0, r.failures.join("\n"));
  });
  after(async () => { await b.done(); });
  const S = (q: string, o: Record<string, unknown> = {}) => hybridSearch(ctx, DEMO_USER, { q, understand: true, tz: DOHA, limit: 50, ...o });

  it("every response says as of when, in which zone, and how fresh", async () => {
    const r = await S("globex renewal");
    assert.equal(r.asOf, "2026-12-03T14:05:00+03:00");
    assert.equal(r.tz, DOHA);
    assert.equal(r.sort, "best");
    assert.equal(r.timeFilter, null);
    assert.ok(r.freshness.length >= 5);
    assert.ok(r.freshness.every((f) => f.state === "current"));
    assert.equal(r.freshnessLine, "As of Thu 3 Dec 14:05 GMT+3 (Asia/Qatar, as asked). Every source is current.");
    assert.equal(r.tzFrom, "request");
    for (const row of r.results) {
      assert.match(row.when.at, /\+03:00$/);
      assert.equal(row.when.tz, DOHA);
      assert.equal(row.stale, false);
      assert.ok(row.when.human.length > 5);
    }
  });
  it("a thread is dated by its last message (D-02)", async () => {
    const r = await S("Globex renewal terms", { understand: false });
    const row = r.results.find((x) => x.title === "Globex renewal terms")!;
    assert.ok(row, "the thread is found");
    assert.equal(row.when.kind, "received", "Priya wrote the last message");
    assert.equal(row.occurredAt, row.updatedAt);
    assert.ok(Date.parse(row.occurredAt) > Date.parse("2026-12-02T00:00:00Z"));
  });
  it("latest means newest first, with nothing still ahead above the past (D-09, D-03)", async () => {
    const r = await S("latest from Initech");
    assert.equal(r.sort, "newest");
    assert.ok(r.understood.some((u) => u.filter === "sort:newest"));
    assert.ok(r.results.length > 1);
    const firstAhead = r.results.findIndex((x) => x.upcoming);
    if (firstAhead >= 0) assert.ok(r.results.slice(firstAhead).every((x) => x.upcoming), "upcoming rows come after every past row");
    // a plan (due, closes) sorts by when it happened, not by its due date
    const past = r.results.filter((x) => !x.upcoming && x.when.kind !== "due" && x.when.kind !== "closes").map((x) => Date.parse(x.when.at));
    assert.deepEqual(past, [...past].sort((a, b) => b - a));
  });
  it("a list of filters only puts the past first, newest first, and what is ahead after it (D-03)", async () => {
    const r = await S("type:event", { understand: false });
    assert.equal(r.results[0]!.upcoming, false);
    const firstAhead = r.results.findIndex((x) => x.upcoming);
    assert.ok(firstAhead > 0);
    assert.ok(r.results.slice(firstAhead).every((x) => x.upcoming));
  });
  it("sort upcoming lists only what is ahead, soonest first", async () => {
    for (const q of ["type:event", "globex"]) {
      const r = await S(q, { understand: false, sort: "upcoming" });
      assert.ok(r.results.length > 0, q);
      assert.ok(r.results.every((x) => x.upcoming), q);
      const at = r.results.map((x) => Date.parse(x.when.at));
      assert.deepEqual(at, [...at].sort((a, b) => a - b), q);
    }
  });
  it("meetings this week stop at Sunday night in Asia/Qatar (D-08)", async () => {
    const r = await S("meetings this week");
    assert.ok(r.timeFilter);
    assert.equal(r.timeFilter!.since, "2026-11-30T00:00:00+03:00");
    assert.equal(r.timeFilter!.until, "2026-12-07T00:00:00+03:00");
    assert.equal(r.timeFilter!.phrase, "this week");
    assert.ok(r.results.length > 0);
    for (const x of r.results) assert.ok(Date.parse(x.when.at) < Date.parse("2026-12-07T00:00:00+03:00"), x.title);
  });
  it("tasks due this month find the task due on the 23rd (D-07)", async () => {
    const r = await S("tasks due this month");
    assert.ok(r.results.some((x) => x.title.includes("ACME-311") || x.title.includes("SSO for Globex")), r.results.map((x) => x.title).join(", "));
    assert.equal(r.timeFilter!.field, "due");
  });
  it("since and until on the request read in the reader's zone", async () => {
    const r = await S("type:mail", { understand: false, since: "2026-12-01", until: "2026-12-01" });
    assert.ok(r.results.length > 0);
    for (const x of r.results) assert.ok(x.when.at.startsWith("2026-12-01"), `${x.title} ${x.when.at}`);
    assert.equal(r.timeFilter!.since, "2026-12-01T00:00:00+03:00");
    assert.equal(r.timeFilter!.until, "2026-12-02T00:00:00+03:00");
  });
  it("an agent that sends no zone gets this computer's zone on a local install, saved as the person's, and the line says so (round 3)", async () => {
    const { resolveZone, zoneNote } = await import("../src/time/zone.js");
    const { getSettings } = await import("../src/settings.js");
    const { zoneOr } = await import("../src/query/dates.js");
    const uid = "usr_zone_first";
    await b.db.execute(sql`insert into users (id, name, email, is_sample) values (${uid}, 'Zone', 'zone@acme.com', false) on conflict do nothing`);
    const real: EngineCtx = { ...ctx, settingsFor: (u) => getSettings(b.db, u) };
    const z = await resolveZone(real, uid, undefined);
    assert.deepEqual(z, { tz: zoneOr(null), from: "computer" });
    assert.equal((await getSettings(b.db, uid)).timeZone, zoneOr(null), "kept as the person's zone");
    assert.deepEqual(await resolveZone(real, uid, undefined), { tz: zoneOr(null), from: "saved" });
    assert.deepEqual(await resolveZone(real, uid, "Asia/Qatar"), { tz: "Asia/Qatar", from: "request" });
    const hosted = process.env.SEARCHABLE_HOSTED;
    process.env.SEARCHABLE_HOSTED = "1";
    try {
      const u2 = "usr_zone_hosted";
      await b.db.execute(sql`insert into users (id, name, email, is_sample) values (${u2}, 'Z2', 'z2@acme.com', false) on conflict do nothing`);
      assert.equal((await resolveZone(real, u2, undefined)).from, "server");
      assert.equal((await getSettings(b.db, u2)).timeZone ?? null, null, "a hosted server never takes its own zone for the person's");
    } finally { if (hosted === undefined) delete process.env.SEARCHABLE_HOSTED; else process.env.SEARCHABLE_HOSTED = hosted; }
    assert.equal(zoneNote("UTC", "server"), " (UTC, the server's zone, send tz for yours)");
  });
  it("a request with no zone falls back to the person's saved zone", async () => {
    const saved: EngineCtx = { ...ctx, settingsFor: async () => ({ ...SAMPLE_SETTINGS, timeZone: LA }) };
    const r = await hybridSearch(saved, DEMO_USER, { q: "globex renewal", limit: 5 });
    assert.equal(r.tz, LA);
    assert.match(r.asOf, /-08:00$/);
  });

  it("a thread knows when it started and when Searchable last read it (named times, 0006)", async () => {
    const r = await S("Globex renewal terms", { understand: false });
    const row = r.results.find((x) => x.title === "Globex renewal terms")!;
    assert.ok(row.times.created, "first message");
    assert.ok(Date.parse(row.times.created!) < Date.parse(row.when.at), "started before its last message");
    assert.ok(row.times.lastSynced);
    assert.ok(row.times.firstSeen);
    assert.match(row.times.created!, /\+03:00$/);
  });
  it("an all-day event is found on its own date in Los Angeles and in Asia/Qatar (D-04)", async () => {
    for (const tz of [LA, DOHA]) {
      const r = await S("on:2026-12-23 type:event", { understand: false, tz });
      assert.ok(r.results.some((x) => x.title === "Flight to Lisbon"), `${tz}: ${r.results.map((x) => x.title).join(", ")}`);
      const before = await S("on:2026-12-22 type:event", { understand: false, tz });
      assert.ok(!before.results.some((x) => x.title === "Flight to Lisbon"), tz);
    }
  });
  it("an all-day event's end is the day after its last day (D-04)", async () => {
    const on = await S("during:2026-12-10", { understand: false });
    assert.ok(on.results.some((x) => x.title === "Q4 planning offsite"));
    const after = await S("during:2026-12-11", { understand: false });
    assert.ok(!after.results.some((x) => x.title === "Q4 planning offsite"));
  });

  it("rows from before 0006 get their named times back from a re-map of stored records, no calls", async () => {
    const src = ((await b.db.execute(sql`select source_id as id from items where user_id = ${DEMO_USER} and title = 'Flight to Lisbon' limit 1`)).rows as { id: string }[])[0]!.id;
    await b.db.execute(sql`update items set local_date = null, occurred_end = null, src_tz = null, content_hash = null, map_hash = 'old' where source_id = ${src}`);
    const r = await remapSource(ctx, src);
    assert.ok(r.remapped > 0);
    const row = ((await b.db.execute(sql`select local_date, occurred_end, src_tz from items where source_id = ${src} and title = 'Flight to Lisbon'`)).rows as { local_date: string | null; occurred_end: unknown; src_tz: string | null }[])[0]!;
    assert.equal(row.local_date, "2026-12-23");
    assert.ok(row.occurred_end);
    assert.equal(row.src_tz, LA);
  });

  it("a timeline as of a past time splits at that time and leaves out what was removed later or not made yet", async () => {
    const pr = ((await b.db.execute(sql`select id from entities where user_id = ${DEMO_USER} and name = 'Priya Shah' and merged_into_id is null`)).rows as { id: string }[])[0]!.id;
    const { timeline } = await import("../src/time/timeline.js");
    const now = await timeline(ctx, DEMO_USER, { entityId: pr, tz: DOHA, limit: 50, upcomingLimit: 10 });
    const then = await timeline(ctx, DEMO_USER, { entityId: pr, tz: DOHA, limit: 50, upcomingLimit: 10, asOf: "2026-12-01T12:00:00Z" });
    assert.equal(then.asOf, "2026-12-01T15:00:00+03:00");
    // the meeting may be one thing with its notes (consolidation): look at the members too
    const isReview = (x: { title: string; members?: { title: string }[] }) => x.title === "Globex x Acme contract review" || !!x.members?.some((m) => m.title === "Globex x Acme contract review");
    assert.ok(then.upcoming.some(isReview), "ahead as of then");
    assert.ok(now.past.some(isReview), `past now: ${now.past.map((x) => x.title).join(", ")}`);
    assert.ok(!then.past.some((x) => Date.parse(x.times.created ?? x.when.at) > Date.parse("2026-12-01T12:00:00Z") && x.kind === "email_thread"), "no thread started after then");
  });

  it("a row knows its place in its thread (n of N, before and after)", async () => {
    const r = await S("Globex legal redline", { understand: false });
    const threaded = r.results.filter((x) => x.position && x.position.of > 1);
    assert.ok(threaded.length > 0, r.results.map((x) => `${x.title} ${JSON.stringify(x.position)}`).join("; "));
    for (const x of threaded) {
      assert.equal(x.position!.in, "thread");
      assert.ok(x.position!.n >= 1 && x.position!.n <= x.position!.of);
      if (x.position!.n > 1 && x.kind !== "email_thread") assert.ok(x.position!.prev, JSON.stringify(x.position) + x.title);
    }
    const mail = (await S("Globex renewal terms", { understand: false })).results.find((x) => x.title === "Globex renewal terms")!;
    assert.deepEqual(mail.position, { in: "thread", n: 5, of: 5, prev: null, next: null });
  });
  it("a mail thread reads as messages with sender and exact time (D-12)", async () => {
    const { messageUnits } = await import("../src/engine/chunk.js");
    const row = ((await b.db.execute(sql`select i.*, r.item as raw_item, r.detail as raw_detail, r.fetched_at as raw_fetched, v.json as profile from items i join raw_items r on r.id = i.raw_item_id join sources s on s.id = i.source_id join profile_versions v on v.id = s.profile_version_id where i.user_id = ${DEMO_USER} and i.title = 'Globex renewal terms'`)).rows as Record<string, any>[])[0]!;
    const units = messageUnits({ externalId: row.external_id, kind: row.kind, title: row.title, body: row.body, snippet: row.snippet, occurredAt: new Date(row.occurred_at).toISOString(), updatedAt: null, url: null, container: null, groupKey: null, status: null, labels: [], facets: row.facets, refs: [], is: null, deleted: false },
      row.profile, { item: row.raw_item, detail: row.raw_detail, fetchedAt: new Date(row.raw_fetched).toISOString() }, { account: {}, settings: {}, now: NOW, selfAddresses: [] });
    assert.equal(units.length, 5);
    assert.ok(units.every((u) => u.at && u.from && u.text));
    const at = units.map((u) => Date.parse(u.at!));
    assert.deepEqual(at, [...at].sort((a, b) => a - b), "in order");
    assert.equal(new Date(at[at.length - 1]!).toISOString(), new Date(row.occurred_at).toISOString(), "the last message is the thread's time");
  });

  it("a part of a day reads as hours in the reader's zone (D-21)", async () => {
    const r = await S("emails yesterday afternoon");
    assert.equal(r.timeFilter!.since, "2026-12-02T12:00:00+03:00");
    assert.equal(r.timeFilter!.until, "2026-12-02T17:00:00+03:00");
    assert.ok(r.understood.some((u) => u.label.startsWith("Yesterday afternoon")));
    for (const x of r.results) assert.ok(x.when.at >= "2026-12-02T12:00:00+03:00" && x.when.at < "2026-12-02T17:00:00+03:00", `${x.title} ${x.when.at}`);
  });

  it("latest from Initech puts the newest thing that happened first", async () => {
    const r = await S("latest from Initech");
    const first = r.results[0]!;
    assert.equal(first.upcoming, false);
    const newest = Math.max(...r.results.filter((x) => !x.upcoming && x.when.kind !== "due" && x.when.kind !== "closes").map((x) => Date.parse(x.when.at)));
    assert.equal(Date.parse(first.when.at), newest, `${first.title} ${first.when.at}`);
  });
  it("globex renewal puts the deal first before and after rerank", async () => {
    const r = await S("globex renewal", { understand: false });
    assert.match(r.results[0]!.title, /Globex renewal 2027/);
  });

  it("after the kickoff is measured from the kickoff meeting, and says so (D-21)", async () => {
    const r = await S("notes after the kickoff");
    assert.equal(r.timeAnchor?.state, "resolved");
    assert.equal(r.timeAnchor?.thing?.title, "Initech pilot kickoff");
    assert.equal(r.timeFilter?.phrase, "after the kickoff");
    assert.equal(r.timeFilter?.anchor?.title, "Initech pilot kickoff");
    assert.equal(r.timeFilter?.since, "2026-11-25T22:00:00+03:00", "after it ended");
    assert.match(r.timeAnchor!.note, /^After Initech pilot kickoff \(Wed 25 Nov 21:00 GMT\+3/);
    for (const x of r.results) assert.ok(Date.parse(x.when.at) >= Date.parse("2026-11-25T22:00:00+03:00") || x.when.kind === "due", x.title);
  });
  it("since my last meeting with Priya finds that meeting and lists what came after (D-21)", async () => {
    const r = await S("anything since my last meeting with Priya");
    assert.equal(r.timeAnchor?.state, "resolved");
    assert.ok(r.timeAnchor?.thing && Date.parse(r.timeAnchor.thing.at) <= NOW.getTime());
    assert.ok(r.results.length > 0, r.searchedAs);
    assert.ok(!/\banything\b/.test(r.searchedAs), r.searchedAs);
  });
  it("an anchor that could be two things is not applied, and the answer says which (D-21)", async () => {
    const r = await S("emails before the renewal");
    assert.equal(r.timeAnchor?.state, "ambiguous");
    assert.equal(r.timeFilter, null);
    assert.ok(r.timeAnchor!.choices.length >= 2);
    assert.equal(new Set(r.timeAnchor!.choices.map((c) => c.title)).size, r.timeAnchor!.choices.length, "one choice per thing");
    for (const c of r.timeAnchor!.choices) assert.match(c.filter, /^before:\d{4}-/);
    // the deal is measured by its close date, never by when a copy without one was made
    const deal = r.timeAnchor!.choices.find((c) => c.kind === "deal");
    if (deal) assert.ok(Date.parse(deal.at) > NOW.getTime(), `${deal.title} ${deal.at}`);
    assert.match(r.timeAnchor!.note, /could be .* so it was not applied\. Pick one\./);
  });
  it("an anchor that names nothing says so (D-21)", async () => {
    const r = await S("emails before the board meeting");
    assert.equal(r.timeAnchor?.state, "not_found");
    assert.match(r.timeAnchor!.note, /no meeting, deal or task called "board meeting"/);
  });

  it("a HubSpot deal's own stage history fills the change log before Searchable existed (fixture only)", async () => {
    const { history } = await import("../src/time/changes.js");
    const id = ((await b.db.execute(sql`select id from items where user_id = ${DEMO_USER} and platform = 'hubspot' and external_id = '401'`)).rows as { id: string }[])[0]!.id;
    const h = await history(ctx, DEMO_USER, id, "UTC");
    const stage = h.fields.find((f) => f.field === "stage")!;
    assert.deepEqual(stage.values.map((v) => v.value), ["Appointment Scheduled", "Qualified to Buy", "Contract Sent"]);
    assert.ok(stage.values.every((v) => v.basis === "source"));
    assert.equal(stage.values[0]!.validFrom, isoInZone(Date.parse("2026-10-19T10:00:00Z"), "UTC").slice(0, 10) + stage.values[0]!.validFrom!.slice(10));
    assert.deepEqual(h.fields.find((f) => f.field === "amount")!.values.map((v) => v.value), [80000, 84000]);
  });
  it("a Linear issue's own history gives its state, assignee and due date moves (fixture only)", async () => {
    const { history } = await import("../src/time/changes.js");
    const id = ((await b.db.execute(sql`select id from items where user_id = ${DEMO_USER} and platform = 'linear' and title like 'ACME-311%'`)).rows as { id: string }[])[0]!.id;
    const h = await history(ctx, DEMO_USER, id, "UTC");
    assert.deepEqual(h.fields.find((f) => f.field === "state")!.values.map((v) => v.value), ["Todo", "In Progress"]);
    assert.deepEqual(h.fields.find((f) => f.field === "assignee")!.values.map((v) => v.value), [null, "Mia Park"]);
    assert.equal(h.fields.find((f) => f.field === "priority")!.current, 1);
  });
  it("history from the source never floods the change feed and is not written twice", async () => {
    const { changes } = await import("../src/time/changes.js");
    const feed = await changes(ctx, DEMO_USER, { since: new Date(NOW.getTime() - 3_600_000).toISOString(), limit: 500 });
    assert.ok(!feed.changes.some((c) => c.change === "changed" && c.fields.some((f) => f.field === "stage")), "old moves are dated in the past");
    const n = async () => Number(((await b.db.execute(sql`select count(*)::int as n from item_changes where basis = 'source_history' and user_id = ${DEMO_USER}`)).rows[0] as { n: number }).n);
    const before = await n();
    const src = ((await b.db.execute(sql`select source_id as id from items where user_id = ${DEMO_USER} and platform = 'linear' and title like 'ACME-311%'`)).rows as { id: string }[])[0]!.id;
    await b.db.execute(sql`update sources set map_hash = 'old' where id = ${src}`);
    await b.db.execute(sql`update items set map_hash = 'old' where source_id = ${src}`);
    await remapSource(ctx, src);
    assert.equal(await n(), before);
  });

  it("an Attio record's last change is its newest value (D-15, fixture only)", async () => {
    const r = ((await b.db.execute(sql`select updated_at, occurred_at from items where user_id = ${DEMO_USER} and platform = 'attio' and kind in ('person', 'company', 'deal')`)).rows as { updated_at: Date | null; occurred_at: Date }[]);
    assert.ok(r.length > 0);
    assert.ok(r.every((x) => x.updated_at !== null), "every Attio record knows when it last changed");
    assert.ok(r.every((x) => new Date(x.updated_at!).getTime() >= new Date(x.occurred_at).getTime()));
  });

  it("a meeting's story: the mail before and after it, its notes never shown again (relations)", async () => {
    const { story } = await import("../src/time/story.js");
    const ev = ((await b.db.execute(sql`select id from items where user_id = ${DEMO_USER} and title = 'Globex x Acme contract review' and kind = 'event'`)).rows as { id: string }[])[0]!.id;
    const s = await story(ctx, DEMO_USER, ev, DOHA);
    assert.ok(s);
    const before = s!.before.map((r) => r.title);
    assert.ok(before.includes("Globex legal redline, final"), before.join(", "));
    assert.ok(!before.includes("Pipeline review numbers for Thursday") && !s!.after.some((r) => r.title === "Pipeline review numbers for Thursday"), "one shared person and no shared word is not linked");
    for (const r of [...s!.before, ...s!.after]) { assert.ok(r.relation); assert.equal(r.relation!.to, s!.subject.id); }
    const at = s!.before.map((r) => Date.parse(r.times.created ?? r.when.at));
    assert.deepEqual(at, [...at].sort((a, c) => a - c), "oldest first");
    // opening the story from its notes gives the same meeting, and the notes are not a row
    const note = ((await b.db.execute(sql`select id from items where user_id = ${DEMO_USER} and kind = 'meeting_note' and title = 'Globex contract review'`)).rows as { id: string }[])[0];
    if (note) {
      const s2 = await story(ctx, DEMO_USER, note.id, DOHA);
      assert.equal(s2!.subject.id, s!.subject.id);
      assert.ok(![...s2!.before, ...s2!.after].some((r) => r.kind === "meeting_note"));
    }
    const kick = ((await b.db.execute(sql`select id from items where user_id = ${DEMO_USER} and title = 'Initech pilot kickoff' and kind = 'event'`)).rows as { id: string }[])[0]!.id;
    const k = await story(ctx, DEMO_USER, kick, DOHA);
    assert.ok(k!.before.some((r) => r.title === "Initech pilot kickoff agenda" && r.relation!.kind === "prep" && r.relation!.basis === "rule"));
  });

  it("a re-map cut short picks up where it stopped: records already on the current map are skipped", async () => {
    const src = ((await b.db.execute(sql`select source_id as id from items where user_id = ${DEMO_USER} and platform = 'gmail' limit 1`)).rows as { id: string }[])[0]!.id;
    const all = ((await b.db.execute(sql`select id from items where source_id = ${src} and deleted_at is null order by id`)).rows as { id: string }[]).map((x) => x.id);
    const half = all.slice(0, Math.floor(all.length / 2));
    // as a new map would: a different map hash, so a different content hash
    await b.db.execute(sql`update items set map_hash = 'old', content_hash = null where id in (${sql.join(half.map((x) => sql`${x}`), sql`, `)})`);
    await b.db.execute(sql`update sources set map_hash = 'old' where id = ${src}`);
    const r = await remapSource(ctx, src);
    assert.equal(r.remapped, half.length, "only the half an interrupted pass had not reached");
    const left = ((await b.db.execute(sql`select count(*)::int as n from items where source_id = ${src} and map_hash = 'old'`)).rows[0] as { n: number }).n;
    assert.equal(left, 0);
  });

  it("HubSpot stages read as their pipeline labels in rows, history and the change feed (round 3, fixture only)", async () => {
    const row = ((await b.db.execute(sql`select facets->>'stage' as stage, status from items where user_id = ${DEMO_USER} and platform = 'hubspot' and external_id = '401'`)).rows as { stage: string; status: string }[])[0]!;
    assert.equal(row.stage, "Contract Sent");
    assert.equal(row.status, "Contract Sent");
    const { changes } = await import("../src/time/changes.js");
    const feed = await changes(ctx, DEMO_USER, { since: "2026-10-01T00:00:00Z", limit: 500 });
    const moves = feed.changes.flatMap((c) => c.fields.filter((f) => f.field === "stage").map((f) => f.sentence));
    assert.ok(moves.includes("Stage: Qualified to Buy to Contract Sent"), moves.join("; "));
    assert.ok(!moves.some((m) => /contractsent|qualifiedtobuy/.test(m)));
  });
  it("a code with no list still reads in words", async () => {
    const { readCode } = await import("../src/engine/normalize.js");
    const p = { codes: [{ fields: ["stage"], fallback: { contractsent: "Contract Sent" } }] } as never;
    const env = { account: {}, settings: {}, now: NOW, selfAddresses: [] };
    assert.equal(readCode(p, env, "stage", "contractsent"), "Contract Sent");
    assert.equal(readCode(p, env, "stage", "closed_won"), "Closed won");
    assert.equal(readCode(p, env, "stage", "inReview"), "In review");
    assert.equal(readCode(p, env, "stage", "Already a label"), "Already a label");
    assert.equal(readCode(p, env, "owner", "contractsent"), "contractsent", "only the coded fields");
  });

  it("a deal's chain: created, its stage moves, its meetings and mail while open, its close, oldest first, nothing twice (round 3)", async () => {
    const { story } = await import("../src/time/story.js");
    const id = ((await b.db.execute(sql`select id from items where user_id = ${DEMO_USER} and platform = 'hubspot' and external_id = '401'`)).rows as { id: string }[])[0]!.id;
    const s = await story(ctx, DEMO_USER, id, DOHA);
    assert.equal(s!.kind, "deal");
    const steps = s!.steps!;
    assert.equal(steps[0]!.kind, "created");
    assert.equal(steps.at(-1)!.kind, "closes");
    const texts = steps.map((x) => x.text);
    assert.ok(texts.includes("Stage: Appointment Scheduled to Qualified to Buy"), texts.join(" | "));
    assert.ok(texts.includes("Stage: Qualified to Buy to Contract Sent"));
    assert.ok(steps.some((x) => x.kind === "meeting" && /contract review/i.test(x.text)), texts.join(" | "));
    const at = steps.map((x) => Date.parse(x.at));
    assert.deepEqual(at, [...at].sort((a, c) => a - c));
    const rows = steps.filter((x) => x.row).map((x) => x.row!.id);
    assert.equal(new Set(rows).size, rows.length, "a meeting and its notes, or two copies, show once");
  });
  it("mail only people tie to a meeting is checked by Jev in the background, cached, and never asked on the request (round 3)", async () => {
    const { story } = await import("../src/time/story.js");
    const { judgeRelations, pendingRelations } = await import("../src/time/judge.js");
    const ev = ((await b.db.execute(sql`select i.id, i.source_id, (i.facets->>'end') as e from items i where i.user_id = ${DEMO_USER} and i.title = 'Umbrella procurement call' and i.kind = 'event'`)).rows as { id: string; source_id: string; e: string }[])[0]!;
    const att = ((await b.db.execute(sql`select l.entity_id from entity_links l join entities e on e.id = l.entity_id where l.item_id = ${ev.id} and not e.is_self and e.type = 'person' limit 2`)).rows as { entity_id: string }[]).map((x) => x.entity_id);
    assert.equal(att.length, 2);
    const at = new Date(Date.parse(ev.e) + 3 * 3_600_000).toISOString();
    await b.db.execute(sql`insert into items (id, user_id, source_id, raw_item_id, external_id, platform, kind, title, body, facets, occurred_at, created_at_src, map_hash, body_hash)
      values ('itm_probably', ${DEMO_USER}, ${ev.source_id}, 'raw_probably', 'x_probably', 'gmail', 'email_thread', 'Quick numbers', 'see attached', '{"kind":"email_thread","messageCount":1}'::jsonb, ${at}::timestamptz, ${at}::timestamptz, 'm', 'b')`);
    for (const e of att) await b.db.execute(sql`insert into entity_links (item_id, entity_id, role, source_id) values ('itm_probably', ${e}, 'to', ${ev.source_id}) on conflict do nothing`);
    let calls = 0;
    const jev: EngineCtx = { ...ctx, transport: { answer: async (req) => { calls++; return req.actionId.includes("GNh4bXcHPaU") ? { status: 200, data: { answers: { rel_0: true } } } : { status: 404, data: {} }; } } };
    const first = await story(jev, DEMO_USER, ev.id, DOHA);
    const row = first!.after.find((r) => r.title === "Quick numbers")!;
    assert.equal(row.relation!.basis, "probably");
    assert.equal(calls, 0, "never asked on the request");
    assert.ok(pendingRelations(DEMO_USER) >= 1);
    const r = await judgeRelations(jev, DEMO_USER);
    assert.equal(r.yes, 1);
    assert.equal(calls, 1);
    const second = await story(jev, DEMO_USER, ev.id, DOHA);
    assert.equal(second!.after.find((x) => x.title === "Quick numbers")!.relation!.basis, "judged");
    assert.equal(pendingRelations(DEMO_USER), 0, "a cached answer is not asked again");
    await b.db.execute(sql`delete from entity_links where item_id = 'itm_probably'`);
    await b.db.execute(sql`delete from items where id = 'itm_probably'`);
  });

  it("search rows say received or sent from who wrote last, with the person's addresses from every account", async () => {
    const r = await S("globex", { understand: false, limit: 50 });
    const mail = r.results.filter((x) => x.kind === "email_thread");
    assert.ok(mail.length > 2);
    for (const x of mail) {
      const last = String((x.facets as { lastFrom?: string }).lastFrom ?? "").toLowerCase();
      if (!last) continue;
      assert.equal(x.when.kind, /dana@acme\.(com|eu|dev)/.test(last) ? "sent" : "received", `${x.title}: ${last}`);
    }
    assert.ok(mail.some((x) => x.when.kind === "received"));
  });

  it("HubSpot owners read as names from the owner list, an unknown id as Owner <id> (last round, fixture only)", async () => {
    const owners = ((await b.db.execute(sql`select distinct facets->>'owner' as o from items where user_id = ${DEMO_USER} and platform = 'hubspot' and facets ? 'owner'`)).rows as { o: string }[]).map((x) => x.o).sort();
    assert.ok(owners.length > 0);
    for (const o of owners) assert.ok(["Dana Oyelaran", "Sam Okafor"].includes(o) || /^Owner \d+$/.test(o), o);
    assert.ok(!owners.some((o) => /^\d+$/.test(o)), "never a bare id");
    const { readCode } = await import("../src/engine/normalize.js");
    const p = { codes: [{ fields: ["owner"], unknown: "Owner {code}" }] } as never;
    assert.equal(readCode(p, { account: {}, settings: {}, now: NOW, selfAddresses: [] }, "owner", "99999"), "Owner 99999");
  });
});
