// E-03: a source One refused tries again by itself (backoff, the 10-minute check, a new sign-in),
// and follows its account to a new connection key. A stubbed grant, no network.
import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";
import { eq } from "drizzle-orm";
import type { GrantedConnection, SearchProfile } from "../src/contract.js";
import type { EngineCtx, OneConnectKeyClient } from "../src/ctx.js";
import { items, sources } from "../src/db/schema.js";
import { runSource } from "../src/engine/run.js";
import { matchConnection, recheckRefused, refusedDelay } from "../src/engine/recover.js";
import { resetBuckets } from "../src/engine/fetch.js";
import { forgetGrant } from "../src/one.js";
import { resetBudgets } from "../src/one-budget.js";
import { ensureSources, upsertProfileVersion, createSource } from "../src/profile/builtins.js";
import { SAMPLE_SETTINGS } from "../src/settings.js";
import { seedUser, testDb, ticketProfile } from "./helpers.js";

const LIST = "conn_mod_def::test::list";
const HOUR = 3_600_000;

class Grant {
  conns: GrantedConnection[] = [{ key: "live::testco::a1", platform: "testco", title: "dana@acme.com", access: { level: "read" } as never }];
  refuse: "grant" | "auth" | null = "grant";
  calls = 0;
  client(): OneConnectKeyClient {
    return {
      isConnected: async () => true,
      // the read check (E-07) asks the catalog what an unknown action does
      getActionKnowledge: async () => ({ method: "GET", path: "/tickets", title: "List tickets" }),
      listConnections: async () => this.conns,
      runAction: async (_u: string, r: { connectionKey: string }) => {
        this.calls++;
        if (!this.conns.some((c) => c.key === r.connectionKey)) return { status: 403, ok: false, data: { error: "not in grant" }, blockedByGrant: true, refusal: "grant", rateLimit: null };
        if (this.refuse === "grant") return { status: 403, ok: false, data: { error: "not in grant" }, blockedByGrant: true, refusal: "grant", rateLimit: null };
        if (this.refuse === "auth") return { status: 401, ok: false, data: { error: "expired" }, blockedByGrant: false, refusal: null, rateLimit: null };
        return { status: 200, ok: true, data: { tickets: [{ id: "T1", subject: "Globex renewal", description: "terms", created_at: "2026-11-30T10:00:00Z", updated_at: "2026-11-30T10:00:00Z", status: "open", requester: "priya@globex.example" }] }, blockedByGrant: false, refusal: null, rateLimit: null };
      },
    } as unknown as OneConnectKeyClient;
  }
}

describe("refused sources recover by themselves (E-03)", () => {
  let b: Awaited<ReturnType<typeof testDb>>;
  let ctx: EngineCtx;
  let grant: Grant;
  let sourceId: string;
  const userId = "usr_recover";
  const profile: SearchProfile = ticketProfile({ sampleOnly: false, list: { ...ticketProfile().list, actionId: LIST, path: "/tickets", method: "GET" } as SearchProfile["list"] });

  before(async () => {
    b = await testDb("recover");
    await seedUser(b.db, userId);
  });
  after(async () => { await b.done(); });
  beforeEach(async () => {
    resetBuckets(); resetBudgets(); forgetGrant(userId);
    grant = new Grant();
    ctx = { db: b.db, oneConnect: grant.client(), capability: b.capability, transport: null, settingsFor: async () => SAMPLE_SETTINGS, emit() {}, log() {}, now: () => new Date(), sleep: async () => {} };
    await b.db.delete(sources).where(eq(sources.userId, userId));
    const v = await upsertProfileVersion(b.db, null, profile, "builtin", "builtin");
    sourceId = await createSource(b.db, { userId, platform: "testco", connectionKey: "live::testco::a1", connectionLabel: "dana@acme.com", profileId: v.profileId, versionId: v.versionId, profile, mode: "connect" });
  });

  it("backs off 1 h, 6 h, 24 h, then daily", () => {
    assert.deepEqual([1, 2, 3, 4, 9].map(refusedDelay), [HOUR, 6 * HOUR, 24 * HOUR, 24 * HOUR, 24 * HOUR]);
  });

  it("a refusal is scheduled to try again, never parked", async () => {
    const t0 = Date.now();
    const sum = await runSource(ctx, sourceId, { trigger: "first" });
    assert.equal(sum.outcome, "grant_blocked");
    const [s] = await b.db.select().from(sources).where(eq(sources.id, sourceId));
    assert.equal(s!.status, "grant_blocked");
    assert.ok(s!.nextRunAt && s!.nextRunAt.getTime() - t0 >= HOUR - 5_000 && s!.nextRunAt.getTime() - t0 <= HOUR + 60_000, String(s!.nextRunAt));
    assert.equal(s!.retryAt?.getTime(), s!.nextRunAt.getTime());
    assert.ok(s!.lastError?.grantSig, "the refusal remembers what One said");
  });

  it("refused once, then allowed in One: the 10-minute check retries and it recovers without a sign-in", async () => {
    await runSource(ctx, sourceId, { trigger: "first" });
    // nothing changed in One yet: the check leaves it on its backoff
    assert.deepEqual(await recheckRefused(ctx, userId), []);
    // the person allows it in One: access changes
    grant.refuse = null;
    grant.conns = [{ ...grant.conns[0]!, access: { level: "read", actions: ["all"] } as never }];
    const again = await recheckRefused(ctx, userId);
    assert.deepEqual(again, [sourceId]);
    const sum = await runSource(ctx, sourceId, { trigger: "schedule" });
    assert.equal(sum.outcome, "ok", JSON.stringify(sum.error));
    const [s] = await b.db.select().from(sources).where(eq(sources.id, sourceId));
    assert.equal(s!.status, "healthy");
    assert.equal(s!.consecutiveFailures, 0);
    assert.equal((await b.db.select().from(items).where(eq(items.sourceId, sourceId))).length, 1);
  });

  it("a reconnect in One that gives the account a new key: the source follows its account", async () => {
    grant.refuse = "auth";
    assert.equal((await runSource(ctx, sourceId, { trigger: "first" })).outcome, "auth_needed");
    grant.refuse = null;
    grant.conns = [{ key: "live::testco::b2", platform: "testco", title: "dana@acme.com", access: { level: "read" } as never }];
    assert.deepEqual(await recheckRefused(ctx, userId), [sourceId]);
    const [s] = await b.db.select().from(sources).where(eq(sources.id, sourceId));
    assert.equal(s!.connectionKey, "live::testco::b2");
    assert.equal((await runSource(ctx, sourceId, { trigger: "schedule" })).outcome, "ok");
  });

  it("after a new sign-in it recovers at once", async () => {
    await runSource(ctx, sourceId, { trigger: "first" });
    grant.refuse = null;
    const ids = await ensureSources(ctx, userId);
    assert.ok(ids.includes(sourceId));
    const [s] = await b.db.select().from(sources).where(eq(sources.id, sourceId));
    assert.equal(s!.status, "new");
    assert.ok(s!.nextRunAt!.getTime() <= Date.now());
    assert.equal((await runSource(ctx, sourceId, { trigger: "schedule" })).outcome, "ok");
    // only one source for the account
    assert.equal((await b.db.select().from(sources).where(eq(sources.userId, userId))).length, 1);
  });

  it("matches by account, not by a lone key, when two accounts share a platform", () => {
    const conns: GrantedConnection[] = [
      { key: "k1", platform: "gmail", title: "dana@acme.com", access: {} as never },
      { key: "k2", platform: "gmail", title: "dana@acme.dev", access: {} as never },
    ];
    assert.equal(matchConnection({ platform: "gmail", connectionKey: "old", connectionLabel: "dana@acme.dev", accountVars: null }, conns)?.key, "k2");
    assert.equal(matchConnection({ platform: "gmail", connectionKey: "old", connectionLabel: "someone@else.com", accountVars: null }, conns), null);
  });
});
