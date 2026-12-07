// The real upgrade (merge rehearsal 3): the Gmail, Calendar, Linear, Slack and Outlook built-ins an index
// runs today (copied from main at 9ad76a2 into fixtures/builtins-main) upgraded to this version with no flag.
//   - A change in delete-check cadence only (Gmail 14 to 7 days, calendars and Slack now reconciling) applies
//     on its own, re-maps from stored records and keeps the source's read (no full pass from page one).
//   - Linear issues now asks for each issue's history (new fields): it waits as "Update available".
//   - A re-read stopped partway (a kill) is picked up by the next start until nothing is behind, and the end
//     state equals an uninterrupted run.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, describe, it } from "node:test";
import { eq, inArray, sql } from "drizzle-orm";
import type { SearchProfile, SearchProfilePack } from "../src/contract.js";
import type { EngineCtx } from "../src/ctx.js";
import { profiles, profileVersions, sources } from "../src/db/schema.js";
import { remapSource, settingsFor, sourcesBehind } from "../src/engine/run.js";
import { loadBuiltinPacks, upsertBuiltins } from "../src/profile/builtins.js";
import { callHash, canonicalJson, effectiveFetchHash, hashProfile } from "../src/profile/hash.js";
import { builtinUpdateFor } from "../src/profile/upgrade.js";
import { DEMO_USER, runDemo } from "../src/sample/demo.js";
import { SAMPLE_SETTINGS } from "../src/settings.js";
import { testDb } from "./helpers.js";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const NOW = new Date("2026-12-03T11:05:00Z");
const PLATFORMS = ["gmail", "google-calendar", "linear", "slack", "outlook-mail", "outlook-calendar"];
const current = loadBuiltinPacks(join(ROOT, "profiles"));
const mainPack = (p: string) => JSON.parse(readFileSync(join(ROOT, "packages/core/test/fixtures/builtins-main", `${p}.json`), "utf8")) as SearchProfilePack;
/** Today's packs with the six platforms as main ships them. */
const old: SearchProfilePack[] = current.map((pack) => PLATFORMS.includes(pack.platform) ? mainPack(pack.platform) : pack);
const WAITS = new Set(["linear.issues"]); // new fields in its query
const mainOf = (slug: string) => PLATFORMS.flatMap((p) => mainPack(p).profiles).find((p) => p.id === slug);
const nowOf = (slug: string) => current.flatMap((p) => p.profiles).find((p) => p.id === slug);
const changed = (slug: string) => canonicalJson(mainOf(slug)) !== canonicalJson(nowOf(slug));
const mapChanged = (slug: string) => hashProfile(mainOf(slug)!).mapHash !== hashProfile(nowOf(slug)!).mapHash;

describe("upgrading main's built-ins with no flag", () => {
  let b: Awaited<ReturnType<typeof testDb>>;
  let ctx: EngineCtx;
  type Row = { source_id: string; external_id: string; occurred_at: string; title: string; map_hash: string; content_hash: string | null; deleted: boolean };
  const snapshot = async (): Promise<Map<string, Row>> => new Map(((await b.db.execute(sql`select i.source_id, i.external_id, i.occurred_at::text, i.title, i.map_hash, i.content_hash, i.deleted_at is not null as deleted
    from items i join sources s on s.id = i.source_id where s.user_id = ${DEMO_USER} and s.platform in (${sql.join(PLATFORMS.map((p) => sql`${p}`), sql`, `)})`)).rows as Row[]).map((r) => [`${r.source_id}/${r.external_id}`, r]));
  const ours = async () => (await b.db.select({ s: sources, slug: profiles.slug }).from(sources).innerJoin(profiles, eq(profiles.id, sources.profileId)).where(inArray(sources.platform, PLATFORMS))).filter((r) => r.s.userId === DEMO_USER);
  let want = new Map<string, Row>();
  let movers: string[] = [];

  before(async () => {
    delete process.env.SEARCHABLE_AUTO_UPDATE_BUILTINS;
    b = await testDb("bupgrade_main");
    ctx = { db: b.db, oneConnect: null, capability: b.capability, transport: null, settingsFor: async () => SAMPLE_SETTINGS, emit() {}, log() {}, now: () => NOW };
    assert.equal((await runDemo({ db: b.db, capability: b.capability, root: ROOT, now: NOW, database: { kind: "embedded", version: b.serverVersion, port: b.port } }, () => {})).failures.length, 0);
    want = await snapshot();
    // the index an older Searchable left: every source of the six platforms on main's built-in, read and mapped with it
    await upsertBuiltins(b.db, old);
    for (const r of await ours()) {
      const [p] = await b.db.select().from(profiles).where(eq(profiles.id, r.s.profileId));
      const [v] = await b.db.select().from(profileVersions).where(eq(profileVersions.id, p!.currentVersionId!));
      const json = v!.json as SearchProfile;
      await b.db.update(sources).set({ profileVersionId: v!.id, fetchHash: effectiveFetchHash(v!.fetchHash, json, settingsFor(json, r.s.settings as Record<string, unknown>)) }).where(eq(sources.id, r.s.id));
      await remapSource(ctx, r.s.id);
    }
    assert.deepEqual(await sourcesBehind(b.db), [], "the old index is settled");
  });
  after(async () => { await b.done(); });

  it("main's Gmail dated some threads by their first message", async () => {
    const got = await snapshot();
    const gmail = [...want].filter(([, r]) => (r as Row).source_id && got.get(`${r.source_id}/${r.external_id}`)?.occurred_at !== r.occurred_at);
    assert.ok(gmail.length > 0);
  });

  it("everything but Linear issues moves on its own and keeps its read", async () => {
    const before = new Map((await ours()).map((r) => [r.s.id, r]));
    const up = await upsertBuiltins(b.db, current);
    movers = up.moved.filter((id) => before.has(id));
    // every source whose built-in changed between main and now, but Linear issues (slack.users did not change)
    const expected = [...before.values()].filter((r) => changed(r.slug) && !WAITS.has(r.slug)).map((r) => r.s.id).sort();
    assert.ok(expected.length >= 8, `most of the six platforms' sources changed (${expected.length})`);
    assert.deepEqual([...movers].sort(), expected, "moved: every changed source of the six but Linear issues");
    for (const r of await ours()) {
      const [v] = await b.db.select().from(profileVersions).where(eq(profileVersions.id, r.s.profileVersionId));
      const json = v!.json as SearchProfile;
      if (WAITS.has(r.slug)) {
        const u = await builtinUpdateFor(b.db, r.s);
        assert.equal(u?.readsAgain, true, "Linear issues waits: it asks for new fields");
        assert.ok(u!.changes[0]!.includes("reads everything again"));
        continue;
      }
      // the stored fetch fingerprint moved with it: the next update carries on, no full pass from page one
      assert.equal(r.s.fetchHash, effectiveFetchHash(v!.fetchHash, json, settingsFor(json, r.s.settings as Record<string, unknown>)), `${r.slug} keeps its read`);
      assert.equal(await builtinUpdateFor(b.db, r.s), null, `${r.slug} has nothing waiting`);
    }
  });

  it("the cadence-only change is named in plain words", async () => {
    const g = mainPack("gmail").profiles.find((p) => p.id === "gmail.threads")!;
    const n = current.flatMap((p) => p.profiles).find((p) => p.id === "gmail.threads")!;
    assert.equal(callHash(g), callHash(n), "Gmail calls the tool the same way");
    const { describeProfileChange } = await import("../src/profile/upgrade.js");
    assert.ok(describeProfileChange(g, n).includes("Checks for deleted records on a new schedule"));
  });

  it("a re-read stopped partway is picked up on the next start, and ends where an uninterrupted run ends", async () => {
    // behind: the moved sources whose map changed (Gmail threads by their last message, ...); a cadence-only move has nothing to re-read
    const slugOf = new Map((await ours()).map((r) => [r.s.id, r.slug]));
    const remaps = movers.filter((id) => mapChanged(slugOf.get(id)!)).sort();
    assert.ok(remaps.some((id) => slugOf.get(id) === "gmail.threads"), "Gmail threads re-read");
    assert.deepEqual([...(await sourcesBehind(b.db))].sort(), remaps, "every moved source with a new map is behind until re-read");
    // the first start: Gmail threads re-reads 3 records, then the process is killed
    // the larger Gmail (the sample has two accounts, 24 and 3 threads): 3 records is a real cut there
    const sizes = new Map(((await b.db.execute(sql`select source_id, count(*)::int as n from raw_items group by 1`)).rows as { source_id: string; n: number }[]).map((r) => [r.source_id, r.n]));
    const gmail = remaps.filter((id) => slugOf.get(id) === "gmail.threads").sort((x, y) => (sizes.get(y) ?? 0) - (sizes.get(x) ?? 0))[0]!;
    assert.ok((sizes.get(gmail) ?? 0) > 3, "a source with more than 3 records to cut");
    await remapSource(ctx, gmail, { limit: 3 });
    assert.ok((await sourcesBehind(b.db)).includes(gmail), "cut off: still behind");
    // the next start re-reads whatever is behind
    for (const id of await sourcesBehind(b.db)) await remapSource(ctx, id);
    assert.deepEqual(await sourcesBehind(b.db), [], "nothing left behind");
    const got = await snapshot();
    const issues = new Set((await ours()).filter((r) => WAITS.has(r.slug)).map((r) => r.s.id));
    const diffs = [...want].filter(([k, r]) => !issues.has(r.source_id) && JSON.stringify(got.get(k)) !== JSON.stringify(r)).map(([k]) => k);
    assert.deepEqual(diffs, [], "every moved record equals an uninterrupted run (dates, titles, map, content)");
  });
});
