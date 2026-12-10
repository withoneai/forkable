// A built-in that calls its tool differently waits for the person, unless the source never
// read anything: then there is nothing to keep, and the old call is often why it failed
// (One retired HubSpot's v3 search actions, 2026-12). Such a source moves and runs now.
import assert from "node:assert/strict";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, describe, it } from "node:test";
import { eq } from "drizzle-orm";
import type { SearchProfilePack } from "../src/contract.js";
import { profiles, profileVersions, sources, users } from "../src/db/schema.js";
import { createSource, loadBuiltinPacks, upsertBuiltins } from "../src/profile/builtins.js";
import { testDb } from "./helpers.js";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const current = loadBuiltinPacks(join(ROOT, "profiles"));
const RETIRED = "conn_mod_def::GJ3kSC2Sp7I::L6cYnwOfTUatg0cXeWjCBA";
/** Today's packs, with HubSpot contacts on the action One retired. */
const old: SearchProfilePack[] = current.map((pack) => pack.platform !== "hubspot" ? pack
  : { ...pack, profiles: pack.profiles.map((p) => p.id === "hubspot.contacts" ? { ...p, list: { ...p.list, actionId: RETIRED } } : p) });

describe("a built-in that calls the tool differently, on a source that never read", () => {
  let b: Awaited<ReturnType<typeof testDb>>;
  const userId = "usr_unread_upgrade";
  let unread = "", read = "";
  before(async () => {
    delete process.env.SEARCHABLE_AUTO_UPDATE_BUILTINS;
    b = await testDb("bupgrade_unread");
    await b.db.insert(users).values({ id: userId, name: "Dana Oyelaran", email: "dana@acme.com", isSample: false }).onConflictDoNothing();
    await upsertBuiltins(b.db, old);
    const [p] = await b.db.select().from(profiles).where(eq(profiles.slug, "hubspot.contacts"));
    const [v] = await b.db.select().from(profileVersions).where(eq(profileVersions.id, p!.currentVersionId!));
    const make = (key: string) => createSource(b.db, { userId, platform: "hubspot", connectionKey: key, connectionLabel: "HubSpot", profileId: p!.id, versionId: v!.id, profile: v!.json as never, mode: "connect" });
    unread = await make("live::hubspot::a");
    read = await make("live::hubspot::b");
    const later = new Date(Date.now() + 6 * 3_600_000);
    await b.db.update(sources).set({ status: "error", consecutiveFailures: 8, nextRunAt: later, lastError: { code: "upstream_error", message: "404" } as never }).where(eq(sources.id, unread));
    await b.db.update(sources).set({ itemCount: 40, lastSuccessAt: new Date() }).where(eq(sources.id, read));
  });
  after(async () => { await b.done(); });

  it("the source that never read moves and is due now; the one with records waits for the person", async () => {
    const up = await upsertBuiltins(b.db, current);
    assert.ok(up.moved.includes(unread), "moved");
    assert.ok(!up.moved.includes(read), "waits");
    const [s] = await b.db.select().from(sources).where(eq(sources.id, unread));
    const [p] = await b.db.select().from(profiles).where(eq(profiles.slug, "hubspot.contacts"));
    assert.equal(s!.profileVersionId, p!.currentVersionId);
    assert.equal(s!.status, "new");
    assert.equal(s!.consecutiveFailures, 0);
    assert.equal(s!.lastError, null);
    assert.ok(s!.nextRunAt && s!.nextRunAt.getTime() <= Date.now(), "due now");
    const [w] = await b.db.select().from(sources).where(eq(sources.id, read));
    assert.notEqual(w!.profileVersionId, p!.currentVersionId);
  });
});
