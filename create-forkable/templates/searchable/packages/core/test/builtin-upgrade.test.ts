// Built-in profiles on upgrade (merge rehearsal 2): a copy of a real index kept three Gmail sources on the old
// built-in, so threads stayed dated by their first message until a flag re-mapped them. Here an index on the
// old Gmail setup is upgraded with no flag: the sources move, re-map from stored records, and every thread is
// dated by its last message. A copy the person edited is kept and flagged with what changes.
import assert from "node:assert/strict";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, describe, it } from "node:test";
import { and, eq, isNull, sql } from "drizzle-orm";
import type { SearchProfile, SearchProfilePack } from "../src/contract.js";
import type { EngineCtx } from "../src/ctx.js";
import { profiles, profileVersions, sources } from "../src/db/schema.js";
import { remapSource } from "../src/engine/run.js";
import { loadBuiltinPacks, upsertBuiltins, upsertProfileVersion } from "../src/profile/builtins.js";
import { builtinUpdateFor, describeProfileChange } from "../src/profile/upgrade.js";
import { DEMO_USER, runDemo } from "../src/sample/demo.js";
import { SAMPLE_SETTINGS } from "../src/settings.js";
import { testDb } from "./helpers.js";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const NOW = new Date("2026-12-03T11:05:00Z");
const SLUG = "gmail.threads";
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
const current = loadBuiltinPacks(join(ROOT, "profiles"));
/** The packs as an older Searchable shipped them: Gmail threads dated by their first message. */
const old: SearchProfilePack[] = clone(current).map((pack) => ({ ...pack, profiles: pack.profiles.map((p) => p.id === SLUG ? { ...p, fields: { ...p.fields, occurredAt: { path: "detail.messages[0].internalDate", decode: "datetime" } } } as SearchProfile : p) }));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("a built-in that changed: upgrade with no flag", () => {
  let b: Awaited<ReturnType<typeof testDb>>;
  let ctx: EngineCtx;
  let want = new Map<string, string>();
  const dates = async () => new Map(((await b.db.execute(sql`select i.external_id, i.occurred_at from items i join sources s on s.id = i.source_id join profiles p on p.id = s.profile_id
    where s.user_id = ${DEMO_USER} and p.slug = ${SLUG} and i.deleted_at is null`)).rows as { external_id: string; occurred_at: Date | string }[]).map((r) => [r.external_id, new Date(r.occurred_at).toISOString()]));
  const gmailSources = async () => (await b.db.execute(sql`select s.id from sources s join profiles p on p.id = s.profile_id where s.user_id = ${DEMO_USER} and p.slug = ${SLUG}`)).rows as { id: string }[];
  let editedCopy = "", plainCopy = "", editedSource = "", plainSource = "";

  before(async () => {
    delete process.env.SEARCHABLE_AUTO_UPDATE_BUILTINS;
    b = await testDb("bupgrade");
    ctx = { db: b.db, oneConnect: null, capability: b.capability, transport: null, settingsFor: async () => SAMPLE_SETTINGS, emit() {}, log() {}, now: () => NOW };
    assert.equal((await runDemo({ db: b.db, capability: b.capability, root: ROOT, now: NOW, database: { kind: "embedded", version: b.serverVersion, port: b.port } }, () => {})).failures.length, 0);
    want = await dates();
    // the database an older Searchable left: the old built-in, every Gmail source mapped with it
    await sleep(5);
    await upsertBuiltins(b.db, old);
    for (const s of await gmailSources()) await remapSource(ctx, s.id);
    // one person's copy left as it came, one they edited, each with a source on it
    const [bi] = await b.db.select({ p: profiles, v: profileVersions }).from(profiles).innerJoin(profileVersions, eq(profileVersions.id, profiles.currentVersionId)).where(and(isNull(profiles.userId), eq(profiles.slug, SLUG)));
    const mk = async (userId: string, json: SearchProfile, connectionKey: string) => {
      await b.db.execute(sql`insert into users (id, name, email, is_sample) values (${userId}, 'Copy', ${`${userId}@acme.com`}, true) on conflict do nothing`);
      const v = await upsertProfileVersion(b.db, userId, { ...json, author: userId }, "user", userId, "Copied from the built-in");
      const [src] = await b.db.select().from(sources).where(eq(sources.profileId, bi!.p.id)).limit(1);
      const id = `src_${userId}`;
      await b.db.insert(sources).values({ ...src!, id, userId, connectionKey, profileId: v.profileId, profileVersionId: v.versionId });
      return { profileId: v.profileId, sourceId: id };
    };
    const plain = await mk("usr_plaincopy", bi!.v.json, "k-plain");
    const edited = await mk("usr_editcopy", { ...bi!.v.json, chunk: { ...(bi!.v.json.chunk ?? {}), maxTokens: 123 } } as SearchProfile, "k-edit");
    plainCopy = plain.profileId; plainSource = plain.sourceId; editedCopy = edited.profileId; editedSource = edited.sourceId;
    await sleep(5);
  });
  after(async () => { await b.done(); });

  it("the old setup dated threads by their first message (the state a real index was in)", async () => {
    const got = await dates();
    const off = [...want].filter(([id, at]) => got.get(id) !== at).length;
    assert.ok(off > 0, "some threads have a later last message than first");
  });

  it("upgrading moves every unedited Gmail source and the unedited copy, with no flag", async () => {
    const up = await upsertBuiltins(b.db, current);
    assert.equal(up.updated, 1);
    const ids = [...(await gmailSources()).map((s) => s.id), plainSource];
    assert.deepEqual([...up.moved].sort(), ids.sort());
    assert.equal(up.copiesUpdated, 1);
    for (const id of up.moved) await remapSource(ctx, id);
    const got = await dates();
    for (const [id, at] of want) assert.equal(got.get(id), at, `thread ${id} dated by its last message`);
    // a second start changes nothing
    const again = await upsertBuiltins(b.db, current);
    assert.equal(again.moved.length, 0);
    assert.equal(again.copiesUpdated, 0);
  });

  it("the unedited copy now equals the new built-in and has no update waiting", async () => {
    const [s] = await b.db.select().from(sources).where(eq(sources.id, plainSource));
    const [v] = await b.db.select().from(profileVersions).where(eq(profileVersions.id, s!.profileVersionId));
    assert.equal(s!.profileId, plainCopy, "still their copy");
    assert.equal(JSON.stringify((v!.json as SearchProfile).fields.occurredAt), JSON.stringify(current.flatMap((p) => p.profiles).find((p) => p.id === SLUG)!.fields.occurredAt));
    assert.equal(await builtinUpdateFor(b.db, s!), null);
  });

  it("an edited copy is kept and says plainly what the update changes", async () => {
    const [s] = await b.db.select().from(sources).where(eq(sources.id, editedSource));
    const [v] = await b.db.select().from(profileVersions).where(eq(profileVersions.id, s!.profileVersionId));
    assert.equal(s!.profileId, editedCopy);
    assert.equal((v!.json as SearchProfile).chunk?.maxTokens, 123, "their edit is kept");
    const u = await builtinUpdateFor(b.db, s!);
    assert.ok(u, "an update is waiting");
    assert.equal(u!.edited, true);
    assert.equal(u!.readsAgain, false);
    assert.deepEqual(u!.changes, ["Reads the date differently"]);
  });

  it("a newer built-in that reads the tool again waits for the person", async () => {
    const reads = clone(current).map((pack) => ({ ...pack, profiles: pack.profiles.map((p) => p.id === SLUG ? { ...p, list: { ...p.list, pageSize: { ...(p.list.pageSize ?? { param: "maxResults" }), value: 77 } } } as SearchProfile : p) }));
    const up = await upsertBuiltins(b.db, reads);
    assert.equal(up.moved.length, 0, "nothing moved on its own");
    const [s] = await b.db.select().from(sources).where(eq(sources.id, (await gmailSources()).find((x) => x.id !== editedSource && x.id !== plainSource)!.id));
    const u = await builtinUpdateFor(b.db, s!);
    assert.equal(u?.readsAgain, true);
    assert.ok(u!.changes[0]!.includes("reads everything again"));
  });

  it("a copy updated in place takes the next map-only built-in on its own too (it still counts as unedited)", async () => {
    const next = clone(current).map((pack) => ({ ...pack, profiles: pack.profiles.map((p) => p.id === SLUG ? { ...p, fields: { ...p.fields, status: "detail.messages[-1].labelIds[0]" } } as SearchProfile : p) }));
    await sleep(5);
    const up = await upsertBuiltins(b.db, next);
    assert.ok(up.moved.includes(plainSource), "the unedited copy moved again");
    assert.ok(!up.moved.includes(editedSource), "the edited copy did not");
  });

  it("describeProfileChange names each area in plain words", () => {
    const p = current.flatMap((x) => x.profiles).find((x) => x.id === SLUG)!;
    assert.deepEqual(describeProfileChange(p, p), []);
    assert.deepEqual(describeProfileChange(p, { ...p, title: "Mail threads" }), ["Changes its name or how often it updates"]);
  });
});
