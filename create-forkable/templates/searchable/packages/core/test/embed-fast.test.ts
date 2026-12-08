// Improvement 11 (MCP test run 2026-12-07): a search with a good keyword answer does not wait on a slow
// query embedding past a short grace, its next pages stay on the same footing (no repeats), the embedding
// still lands in the cache, and the cache reads a query whatever its case and spacing. A stubbed grant.
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import type { GrantedConnection, SearchProfile, SettingsData } from "../src/contract.js";
import type { EngineCtx, OneConnectKeyClient } from "../src/ctx.js";
import { users } from "../src/db/schema.js";
import { embedQueryWithStatus, resetSemanticHealth } from "../src/embed/index.js";
import { resetBuckets } from "../src/engine/fetch.js";
import { runSource } from "../src/engine/run.js";
import { forgetGrant } from "../src/one.js";
import { resetBudgets } from "../src/one-budget.js";
import { createSource, upsertProfileVersion } from "../src/profile/builtins.js";
import { hybridSearch, KW_GOOD } from "../src/search/hybrid.js";
import { DEFAULT_SETTINGS } from "../src/settings.js";
import { testDb, ticketProfile } from "./helpers.js";

const LIST = "conn_mod_def::test::list";
const SETTINGS: SettingsData = { ...DEFAULT_SETTINGS, rerank: false };

describe("a good keyword answer does not wait on a slow embedding (improvement 11)", () => {
  let b: Awaited<ReturnType<typeof testDb>>;
  let ctx: EngineCtx;
  const userId = "usr_embedfast";
  const conns: GrantedConnection[] = [{ key: "live::testco::a1", platform: "testco", title: "dana@acme.com", access: {} as never }, { key: "live::openai::o1", platform: "openai", title: "OpenAI", access: {} as never }];
  let embedCalls = 0;
  let delay = 1_200;
  const tickets = Array.from({ length: 14 }, (_, i) => ({ id: `T${i}`, subject: `Globex renewal note ${i}`, description: `Renewal detail number ${i}.`, created_at: `2026-11-${String(10 + i).padStart(2, "0")}T10:00:00Z`, updated_at: `2026-11-${String(10 + i).padStart(2, "0")}T10:00:00Z`, status: "open", requester: "priya@globex.example" }));
  const client = {
    isConnected: async () => true,
    getActionKnowledge: async () => ({ method: "GET", path: "/tickets", title: "List tickets" }),
    listConnections: async () => conns,
    runAction: async (_u: string, r: { connectionKey: string; body?: { input?: string[] } }) => {
      if (r.connectionKey.includes("openai")) {
        embedCalls++;
        const n = r.body?.input?.length ?? 0;
        await new Promise((done) => setTimeout(done, delay));
        return { status: 200, ok: true, data: { data: Array.from({ length: n }, (_, i) => ({ embedding: Array.from({ length: 1536 }, (_x, j) => ((i + j) % 7) / 7) })) }, blockedByGrant: false, refusal: null, rateLimit: null };
      }
      return { status: 200, ok: true, data: { tickets }, blockedByGrant: false, refusal: null, rateLimit: null };
    },
  } as unknown as OneConnectKeyClient;

  before(async () => {
    b = await testDb("embedfast");
    resetBuckets(); resetBudgets(); resetSemanticHealth(); forgetGrant(userId);
    await b.db.insert(users).values({ id: userId, name: "Dana Oyelaran", email: "dana@acme.com", isSample: false }).onConflictDoNothing();
    ctx = { db: b.db, oneConnect: client, capability: b.capability, transport: null, settingsFor: async () => SETTINGS, emit() {}, log() {}, now: () => new Date(), sleep: async () => {} };
    const profile: SearchProfile = ticketProfile({ sampleOnly: false, list: { ...ticketProfile().list, actionId: LIST } });
    const v = await upsertProfileVersion(b.db, null, profile, "builtin", "builtin");
    const id = await createSource(b.db, { userId, platform: "testco", connectionKey: "live::testco::a1", connectionLabel: "dana@acme.com", profileId: v.profileId, versionId: v.versionId, profile, mode: "connect" });
    assert.equal((await runSource(ctx, id, { trigger: "first" })).outcome, "ok");
  });
  after(async () => { await b.done(); });

  it("answers from the words within the grace, pages the same way, and caches the embedding", async (t) => {
    if (b.capability.mode !== "hybrid") return t.skip("keyword-only database");
    assert.ok(tickets.length >= KW_GOOD);
    const t0 = Date.now();
    const p1 = await hybridSearch(ctx, userId, { q: "globex renewal", limit: 5, timings: true });
    const ms = Date.now() - t0;
    assert.ok(ms < 1_000, `waited ${ms} ms on a slow embedding`);
    assert.equal(p1.timings?.embedSkipped, 1);
    assert.equal(p1.total, tickets.length);
    const p2 = await hybridSearch(ctx, userId, { q: "globex renewal", limit: 5, offset: 5 });
    const p3 = await hybridSearch(ctx, userId, { q: "globex renewal", limit: 5, offset: 10 });
    const ids = [...p1.results, ...p2.results, ...p3.results].map((r) => r.id);
    assert.equal(ids.length, tickets.length);
    assert.equal(new Set(ids).size, ids.length, "no repeats across pages");
    assert.equal(p2.total, p1.total);
    // the embedding finished in the background: the same words in another case and spacing are a cache hit
    await new Promise((done) => setTimeout(done, delay + 300));
    const calls = embedCalls;
    delay = 5_000;
    const t1 = Date.now();
    const hit = await embedQueryWithStatus(ctx, userId, "  Globex   RENEWAL ");
    assert.ok(hit.vector && Date.now() - t1 < 500);
    assert.equal(embedCalls, calls, "no second call for the same words");
  });
});
