// E-21: storage does not grow for ever. Old run records beyond the newest 50 per source and items
// removed long ago are pruned; each vector is stored once (the old cache table is retired).
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { sql } from "drizzle-orm";
import { runs } from "../src/db/schema.js";
import { databaseUsage, KEEP, pruneStorage } from "../src/data/portable.js";
import { embedPending, vectorLiteral } from "../src/embed/index.js";
import { LOCAL_MODEL } from "../src/embed/local-hash.js";
import { retireEmbeddingCache } from "../src/embed/retire.js";
import { count, makeCtx, seedUser, testDb } from "./helpers.js";

describe("storage pruning (E-21)", () => {
  let b: Awaited<ReturnType<typeof testDb>>;
  before(async () => { b = await testDb("storage"); });
  after(async () => { await b.done(); });

  it("keeps the newest 50 runs per source and anything from the last 30 days", async () => {
    const now = new Date();
    const old = (i: number) => new Date(now.getTime() - (40 + i) * 86_400_000);
    await b.db.insert(runs).values(Array.from({ length: 70 }, (_, i) => ({ id: `run_old_${i}`, sourceId: "src_a", trigger: "schedule" as const, startedAt: old(i), finishedAt: old(i), outcome: "ok" as const })));
    await b.db.insert(runs).values(Array.from({ length: 10 }, (_, i) => ({ id: `run_new_${i}`, sourceId: "src_b", trigger: "schedule" as const, startedAt: now, finishedAt: now, outcome: "ok" as const })));
    const r = await pruneStorage(b.db, { now, vectors: false });
    assert.equal(r.runs, 70 - KEEP.runsPerSource);
    assert.equal(await count(b.db, sql`select count(*) as n from runs where source_id = 'src_a'`), KEEP.runsPerSource);
    assert.equal(await count(b.db, sql`select count(*) as n from runs where source_id = 'src_b'`), 10);
  });

  it("prunes items removed more than 90 days ago with their rows, keeps recent ones and merged ones", async () => {
    const now = new Date();
    const ago = (d: number) => new Date(now.getTime() - d * 86_400_000);
    const item = (id: string, deletedAt: Date | null) => sql`insert into items (id, user_id, source_id, raw_item_id, external_id, platform, kind, title, facets, occurred_at, deleted_at, map_hash, body_hash)
      values (${id}, 'usr_p', 'src_p', ${`raw_${id}`}, ${id}, 'gmail', 'message', 'Globex renewal', '{}'::jsonb, ${ago(200)}, ${deletedAt}, 'm', 'b')`;
    for (const [id, del] of [["itm_old", ago(100)], ["itm_recent", ago(10)], ["itm_live", null], ["itm_merged", ago(100)]] as const) {
      await b.db.execute(item(id, del));
      await b.db.execute(sql`insert into raw_items (id, source_id, external_id, item, fetch_hash, deleted_at) values (${`raw_${id}`}, 'src_p', ${id}, '{}'::jsonb, 'f', ${del})`);
      await b.db.execute(sql`insert into entity_links (item_id, entity_id, role, source_id) values (${id}, 'ent_p', 'from', 'src_p')`);
      await b.db.execute(sql`insert into item_changes (user_id, item_id, source_id, field, new_value, basis) values ('usr_p', ${id}, 'src_p', 'deleted', 'true'::jsonb, 'deleted')`);
    }
    await b.db.execute(sql`insert into things (id, user_id, kind, canonical_item_id, title, occurred_at) values ('thg_p', 'usr_p', 'message', 'itm_live', 'Globex renewal', now())`);
    await b.db.execute(sql`insert into thing_members (item_id, thing_id, user_id, source_id, role) values ('itm_merged', 'thg_p', 'usr_p', 'src_p', 'copy')`);
    const r = await pruneStorage(b.db, { now, vectors: b.capability.mode === "hybrid" });
    assert.equal(r.items, 1);
    const left = (await b.db.execute(sql`select id from items where user_id = 'usr_p' order by id`)).rows.map((x) => (x as { id: string }).id);
    assert.deepEqual(left, ["itm_live", "itm_merged", "itm_recent"]);
    for (const t of ["entity_links", "item_changes"]) assert.equal(await count(b.db, sql`select count(*) as n from ${sql.raw(t)} where item_id = 'itm_old'`), 0, t);
    assert.equal(await count(b.db, sql`select count(*) as n from raw_items where id = 'raw_itm_old'`), 0);
    assert.equal(await count(b.db, sql`select count(*) as n from raw_items where id = 'raw_itm_recent'`), 1);
    assert.equal((await pruneStorage(b.db, { now })).items, 0, "a second pass finds nothing");
  });

  it("stores each vector once: the same text again takes the person's own vector, no second copy", async (t) => {
    if (b.capability.mode !== "hybrid") return t.skip("keyword-only database");
    assert.equal(await count(b.db, sql`select count(*) as n from information_schema.tables where table_schema = current_schema() and table_name = 'embedding_cache'`), 0, "no cache table on a new database");
    const ctx = makeCtx(b, null);
    await seedUser(b.db, "usr_v");
    await seedUser(b.db, "usr_w");
    const chunk = async (id: string, user: string, text: string) => {
      await b.db.execute(sql`insert into chunks (id, item_id, user_id, ord, text, text_hash, tokens) values (${id}, ${`itm_${id}`}, ${user}, 0, ${text}, ${`h_${text}`}, 3)`);
      await b.db.execute(sql`insert into pending_embeddings (chunk_id, user_id, model, next_at) values (${id}, ${user}, 'm', ${new Date(Date.now() - 60_000).toISOString()}::timestamptz)`); // the engine's clock: the worker compares with ctx.now()
    };
    await chunk("chk_a", "usr_v", "renewal terms"); await chunk("chk_b", "usr_v", "renewal terms");
    let r = await embedPending(ctx, "usr_v");
    assert.deepEqual([r.embedded, r.cached], [1, 0], "two chunks with one text: one vector made");
    await chunk("chk_c", "usr_v", "renewal terms");
    r = await embedPending(ctx, "usr_v");
    assert.deepEqual([r.embedded, r.cached], [0, 1], "the same text later: copied from the person's own chunk");
    await chunk("chk_d", "usr_w", "renewal terms");
    r = await embedPending(ctx, "usr_w");
    assert.deepEqual([r.embedded, r.cached], [1, 0], "another person never takes this person's vectors");
    assert.equal(await count(b.db, sql`select count(*) as n from chunk_embeddings where chunk_id in ('chk_a', 'chk_b', 'chk_c', 'chk_d')`), 4);
    assert.equal(await count(b.db, sql`select count(distinct embedding::text) as n from chunk_embeddings where chunk_id in ('chk_a', 'chk_b', 'chk_c', 'chk_d')`), 1);
  });

  it("retires the old cache at boot: waiting chunks keep what was paid for, then the table goes", async (t) => {
    if (b.capability.mode !== "hybrid") return t.skip("keyword-only database");
    await b.db.execute(sql`create table embedding_cache (text_hash text not null, model text not null, embedding vector(1536) not null, created_at timestamptz not null default now(), primary key (text_hash, model))`);
    const v = vectorLiteral(Array.from({ length: 1536 }, (_, i) => (i === 3 ? 1 : 0)));
    await seedUser(b.db, "usr_r");
    await b.db.execute(sql`insert into embedding_cache (text_hash, model, embedding) values ('h_paid', ${LOCAL_MODEL}, ${v}::vector), ('h_other', 'openai:x@1536', ${v}::vector)`);
    for (const [id, h] of [["chk_paid", "h_paid"], ["chk_new", "h_new"]] as const) {
      await b.db.execute(sql`insert into chunks (id, item_id, user_id, ord, text, text_hash, tokens) values (${id}, ${`itm_${id}`}, 'usr_r', 0, 'x', ${h}, 1)`);
      await b.db.execute(sql`insert into pending_embeddings (chunk_id, user_id, model) values (${id}, 'usr_r', 'm')`);
    }
    const r = await retireEmbeddingCache(b.db, { batch: 1 });
    assert.equal(r.present, true);
    assert.equal(r.moved, 1);
    assert.ok(r.freedBytes > 0);
    assert.equal(await count(b.db, sql`select count(*) as n from chunk_embeddings where chunk_id = 'chk_paid' and embedding = ${v}::vector`), 1);
    assert.equal(await count(b.db, sql`select count(*) as n from pending_embeddings where user_id = 'usr_r'`), 1, "the text it never had still waits");
    assert.equal(await count(b.db, sql`select count(*) as n from information_schema.tables where table_schema = current_schema() and table_name = 'embedding_cache'`), 0);
    assert.equal((await retireEmbeddingCache(b.db)).present, false, "a second boot has nothing to do");
  });

  it("reports space used, biggest tables first", async () => {
    const u = await databaseUsage(b.db);
    assert.ok(u.bytes > 0 && u.tables.length > 0 && u.tables[0]!.bytes >= u.tables[u.tables.length - 1]!.bytes);
  });
});
