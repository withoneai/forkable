// E-04: the embedder has no access. The worker pauses with backoff and logs once, keyword search
// keeps working, the state says what waits and when it asks again, and the backlog drains when
// access returns. A stubbed grant, no network.
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { eq } from "drizzle-orm";
import type { GrantedConnection, SearchProfile, SettingsData } from "../src/contract.js";
import type { EngineCtx, OneConnectKeyClient } from "../src/ctx.js";
import { pendingEmbeddings, sources, users } from "../src/db/schema.js";
import { embedHold, embedPending, resetSemanticHealth, semanticStatus } from "../src/embed/index.js";
import { resetBuckets } from "../src/engine/fetch.js";
import { runSource } from "../src/engine/run.js";
import { forgetGrant } from "../src/one.js";
import { resetBudgets } from "../src/one-budget.js";
import { createSource, upsertProfileVersion } from "../src/profile/builtins.js";
import { hybridSearch } from "../src/search/hybrid.js";
import { DEFAULT_SETTINGS } from "../src/settings.js";
import { testDb, ticketProfile } from "./helpers.js";

const LIST = "conn_mod_def::test::list";
const SETTINGS: SettingsData = { ...DEFAULT_SETTINGS, rerank: false };

describe("search by meaning without access (E-04)", () => {
  let b: Awaited<ReturnType<typeof testDb>>;
  let ctx: EngineCtx;
  const userId = "usr_embedhold";
  const conns: GrantedConnection[] = [{ key: "live::testco::a1", platform: "testco", title: "dana@acme.com", access: {} as never }];
  let embedCalls = 0;
  let clock = Date.now();
  const logs: string[] = [];
  const client = {
    isConnected: async () => true,
    // the read check (E-07) asks the catalog what an unknown action does
    getActionKnowledge: async () => ({ method: "GET", path: "/tickets", title: "List tickets" }),
    listConnections: async () => conns,
    runAction: async (_u: string, r: { connectionKey: string; body?: { input?: string[] } }) => {
      if (r.connectionKey.includes("openai")) {
        embedCalls++;
        const n = r.body?.input?.length ?? 0;
        return { status: 200, ok: true, data: { data: Array.from({ length: n }, (_, i) => ({ embedding: Array.from({ length: 1536 }, (_x, j) => ((i + j) % 7) / 7) })) }, blockedByGrant: false, refusal: null, rateLimit: null };
      }
      return { status: 200, ok: true, data: { tickets: [
        { id: "T1", subject: "Globex renewal terms", description: "The renewal is due in March.", created_at: "2026-11-30T10:00:00Z", updated_at: "2026-11-30T10:00:00Z", status: "open", requester: "priya@globex.example" },
        { id: "T2", subject: "Initech pilot kickoff", description: "Pilot starts Monday.", created_at: "2026-11-29T10:00:00Z", updated_at: "2026-11-29T10:00:00Z", status: "open", requester: "ravi@initech.example" },
      ] }, blockedByGrant: false, refusal: null, rateLimit: null };
    },
  } as unknown as OneConnectKeyClient;

  before(async () => {
    b = await testDb("embedhold");
    resetBuckets(); resetBudgets(); resetSemanticHealth(); forgetGrant(userId);
    await b.db.insert(users).values({ id: userId, name: "Dana Oyelaran", email: "dana@acme.com", isSample: false }).onConflictDoNothing();
    ctx = { db: b.db, oneConnect: client, capability: b.capability, transport: null, settingsFor: async () => SETTINGS, emit() {}, log: (l) => logs.push(l), now: () => new Date(clock), sleep: async () => {} };
    const profile: SearchProfile = ticketProfile({ sampleOnly: false, list: { ...ticketProfile().list, actionId: LIST } });
    const v = await upsertProfileVersion(b.db, null, profile, "builtin", "builtin");
    const id = await createSource(b.db, { userId, platform: "testco", connectionKey: "live::testco::a1", connectionLabel: "dana@acme.com", profileId: v.profileId, versionId: v.versionId, profile, mode: "connect" });
    assert.equal((await runSource(ctx, id, { trigger: "first" })).outcome, "ok");
    assert.ok((await b.db.select().from(sources).where(eq(sources.id, id)))[0]);
  });
  after(async () => { await b.done(); });

  it("skips when the database cannot compare meaning", { skip: false }, () => { assert.ok(b.capability.mode === "hybrid" || b.capability.mode === "keyword"); });

  it("no access: the worker pauses, logs once, and keeps the chunks in line", async (t) => {
    if (b.capability.mode !== "hybrid") return t.skip("keyword-only database");
    clock = Date.now() + 1_000;
    const pending = (await b.db.select().from(pendingEmbeddings).where(eq(pendingEmbeddings.userId, userId))).length;
    assert.ok(pending > 0);
    const r1 = await embedPending(ctx, userId);
    assert.ok(r1.failed > 0);
    const h = embedHold(userId);
    assert.ok(h && h.until.getTime() > clock, "paused");
    // the next passes inside the pause call nothing and log nothing
    for (let i = 0; i < 5; i++) assert.equal((await embedPending(ctx, userId)).held, true);
    // later failures back off further and still log once (the hour has not passed)
    clock = h!.until.getTime() + 1;
    await embedPending(ctx, userId);
    assert.ok(embedHold(userId)!.until.getTime() - clock >= 5 * 60_000 - 1_000);
    assert.equal(logs.filter((l) => /search by meaning is paused/.test(l)).length, 1, logs.join("\n"));
    // chunks were not pushed back for hours
    const rows = await b.db.select().from(pendingEmbeddings).where(eq(pendingEmbeddings.userId, userId));
    assert.ok(rows.every((r) => r.attempts === 0));
    const st = await semanticStatus(ctx, userId);
    assert.equal(st.semantic, false);
    assert.equal(st.reason, "not_in_grant");
    assert.match(st.message ?? "", /Connect OpenAI in One/);
    assert.equal(st.pending, pending);
    assert.ok(st.nextTryAt);
  });

  it("keyword search keeps working meanwhile", async () => {
    const res = await hybridSearch(ctx, userId, { q: "globex renewal", limit: 5 });
    assert.ok(res.results.some((r) => /Globex/.test(r.title)), JSON.stringify(res.results.map((r) => r.title)));
  });

  it("access returns: the backlog drains and meaning is back on", async (t) => {
    if (b.capability.mode !== "hybrid") return t.skip("keyword-only database");
    conns.push({ key: "live::openai::o1", platform: "openai", title: "OpenAI", access: {} as never });
    forgetGrant(userId);
    clock = embedHold(userId)!.until.getTime() + 1;
    const r = await embedPending(ctx, userId);
    assert.ok(r.embedded > 0 && embedCalls > 0);
    assert.equal(embedHold(userId), null);
    assert.equal((await b.db.select().from(pendingEmbeddings).where(eq(pendingEmbeddings.userId, userId))).length, 0);
    const st = await semanticStatus(ctx, userId);
    assert.equal(st.semantic, true);
    assert.equal(st.pending, 0);
  });
});

describe("a search's query embed is time-boxed (E-11)", () => {
  let b: Awaited<ReturnType<typeof testDb>>;
  const userId = "usr_slowembed";
  before(async () => {
    b = await testDb("slowembed");
    resetSemanticHealth(); forgetGrant(userId); resetBudgets();
    await b.db.insert(users).values({ id: userId, name: "Dana Oyelaran", email: "dana@acme.com", isSample: false }).onConflictDoNothing();
  });
  after(async () => { await b.done(); });

  it("an embedder that never answers: the search matches words within about 2.5 s and says why", async (t) => {
    if (b.capability.mode !== "hybrid") return t.skip("keyword-only database");
    const { embedQueryWithStatus } = await import("../src/embed/index.js");
    const client = {
      isConnected: async () => true,
      // the read check (E-07) asks the catalog what an unknown action does
      getActionKnowledge: async () => ({ method: "GET", path: "/tickets", title: "List tickets" }),
      listConnections: async () => [{ key: "live::openai::o1", platform: "openai", title: "OpenAI", access: {} }],
      runAction: () => new Promise(() => {}),
    } as unknown as OneConnectKeyClient;
    const ctx: EngineCtx = { db: b.db, oneConnect: client, capability: b.capability, transport: null, settingsFor: async () => SETTINGS, emit() {}, log() {}, now: () => new Date() };
    const t0 = Date.now();
    const r = await embedQueryWithStatus(ctx, userId, "globex renewal");
    const ms = Date.now() - t0;
    assert.ok(ms < 4_000, `took ${ms} ms`);
    assert.equal(r.vector, null);
    assert.equal(r.status.semantic, false);
    assert.match(r.status.message ?? "", /took too long/);
    // slow is not broken: the next search asks again
    assert.equal((await semanticStatus(ctx, userId)).semantic, true);
  });
});

describe("OpenAI removed in One shows without a call to it", () => {
  let b: Awaited<ReturnType<typeof testDb>>;
  const userId = "usr_grantgone";
  before(async () => {
    b = await testDb("grantgone");
    resetSemanticHealth(); forgetGrant(userId); resetBudgets();
    await b.db.insert(users).values({ id: userId, name: "Dana Oyelaran", email: "dana@acme.com", isSample: false }).onConflictDoNothing();
  });
  after(async () => { await b.done(); });

  it("gone from the connections: off and not_in_grant; back: on again", async (t) => {
    if (b.capability.mode !== "hybrid") return t.skip("keyword-only database");
    const gmail = { key: "live::gmail::g1", platform: "gmail", title: "dana@acme.com", access: {} };
    const openai = { key: "live::openai::o1", platform: "openai", title: "OpenAI", access: {} };
    let list = [gmail, openai];
    let calls = 0;
    const client = {
      isConnected: async () => true,
      listConnections: async () => list,
      runAction: async () => { calls++; throw new Error("no call expected"); },
    } as unknown as OneConnectKeyClient;
    const ctx: EngineCtx = { db: b.db, oneConnect: client, capability: b.capability, transport: null, settingsFor: async () => SETTINGS, emit() {}, log() {}, now: () => new Date() };
    assert.equal((await semanticStatus(ctx, userId)).semantic, true);
    list = [gmail];
    forgetGrant(userId);
    const off = await semanticStatus(ctx, userId);
    assert.equal(off.semantic, false);
    assert.equal(off.reason, "not_in_grant");
    assert.match(off.message ?? "", /Connect OpenAI in One/);
    list = [gmail, openai];
    forgetGrant(userId);
    assert.equal((await semanticStatus(ctx, userId)).semantic, true);
    // a failed or empty list says nothing
    list = [];
    forgetGrant(userId);
    assert.equal((await semanticStatus(ctx, userId)).semantic, true);
    assert.equal(calls, 0);
  });
});
