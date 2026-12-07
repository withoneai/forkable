// E-21: each vector stored once. Until this release every vector was kept twice, on its chunk
// (chunk_embeddings, which search reads through the HNSW index) and in embedding_cache (keyed by
// text, so the same text was never paid for twice). The worker now copies a vector one of the
// person's own chunks already has, so the cache table goes. Runs at boot, before any worker:
//
// 1. Chunks still waiting to be read for meaning whose text the cache holds in the person's
//    current model get that vector now (no call), a batch at a time, so nothing paid for is lost.
// 2. Then the table is dropped (freeing its space at once; a DELETE would not).
//
// Resumable: each batch commits on its own and the drop comes last, so a stop halfway re-runs
// the rest next boot. No API calls. Short locks: the batches touch only waiting chunks.

import { sql } from "drizzle-orm";
import type { Db } from "../db/client.js";
import { getSettings } from "../settings.js";
import { pickEmbedder } from "./index.js";

export interface RetireResult { present: boolean; moved: number; freedBytes: number; ms: number }

export async function retireEmbeddingCache(db: Db, o: { log?: (l: string) => void; batch?: number } = {}): Promise<RetireResult> {
  const t0 = Date.now();
  const has = ((await db.execute(sql`select to_regclass('embedding_cache') is not null as y`)).rows[0] as { y: boolean }).y;
  if (!has) return { present: false, moved: 0, freedBytes: 0, ms: 0 };
  const freedBytes = Number(((await db.execute(sql`select pg_total_relation_size('embedding_cache') as n`)).rows[0] as { n: string }).n);
  const people = (await db.execute(sql`select distinct p.user_id as u, coalesce(us.is_sample, false) as s from pending_embeddings p left join users us on us.id = p.user_id`)).rows as { u: string; s: boolean }[];
  let moved = 0;
  for (const p of people) {
    const model = pickEmbedder(await getSettings(db, p.u), p.s ? "fixture" : "connect").id;
    for (;;) {
      const r = await db.execute(sql`
        with b as (
          select p.chunk_id, ec.embedding from pending_embeddings p
          join chunks c on c.id = p.chunk_id
          join embedding_cache ec on ec.text_hash = c.text_hash and ec.model = ${model}
          where p.user_id = ${p.u} limit ${o.batch ?? 2_000}),
        ins as (
          insert into chunk_embeddings (chunk_id, user_id, model, embedding)
          select b.chunk_id, ${p.u}, ${model}, b.embedding from b
          on conflict (chunk_id) do update set model = excluded.model, embedding = excluded.embedding
          returning chunk_id)
        delete from pending_embeddings where user_id = ${p.u} and chunk_id in (select chunk_id from ins)`);
      const n = r.rowCount ?? 0;
      moved += n;
      if (!n) break;
    }
  }
  await db.execute(sql`drop table if exists embedding_cache`);
  const ms = Date.now() - t0;
  o.log?.(`Searchable now keeps each vector once: ${moved} waiting chunks took a vector it already had, ${Math.round(freedBytes / 1_048_576)} MB freed (${ms} ms)`);
  return { present: true, moved, freedBytes, ms };
}
