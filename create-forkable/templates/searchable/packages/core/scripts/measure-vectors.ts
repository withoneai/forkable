// E-21 measurement: a synthetic index of N chunks (default 200,000) with every vector stored twice
// the old way (chunk_embeddings plus embedding_cache), a waiting backlog, then retireEmbeddingCache.
// Prints the space each copy takes, what the retire frees and how long it runs. Own Postgres in a
// tmp home; nothing else is touched.
//
//   SEARCHABLE_TEST_PG_PORT=55605 MEASURE_HOME=/tmp/x MEASURE_N=200000 npx tsx scripts/measure-vectors.ts

import { sql } from "drizzle-orm";
import { bootDatabase } from "../src/db/boot.js";
import { retireEmbeddingCache } from "../src/embed/retire.js";
import { LOCAL_MODEL } from "../src/embed/local-hash.js";

const N = Number(process.env.MEASURE_N ?? 200_000);
const PENDING = Math.round(N / 10);
const b = await bootDatabase({ home: process.env.MEASURE_HOME ?? "/tmp/search-measure", pgPort: Number(process.env.SEARCHABLE_TEST_PG_PORT ?? 55605), dbName: "search_measure" });
const db = b.db;
const mb = async (t: string) => Math.round(Number(((await db.execute(sql.raw(`select pg_total_relation_size('${t}') as n`))).rows[0] as { n: string }).n) / 1_048_576);
const t = Date.now();
const step = (l: string) => console.log(`[${((Date.now() - t) / 1000).toFixed(1)} s] ${l}`);
try {
  if (b.capability.mode !== "hybrid") throw new Error("needs pgvector");
  await db.execute(sql`insert into users (id, name, is_sample) values ('usr_m', 'Dana Oyelaran', true) on conflict do nothing`);
  await db.execute(sql`create table if not exists embedding_cache (text_hash text not null, model text not null, embedding vector(1536) not null, created_at timestamptz not null default now(), primary key (text_hash, model))`);
  const have = Number(((await db.execute(sql`select count(*) as n from chunks`)).rows[0] as { n: string }).n);
  if (have < N) {
    await db.execute(sql`truncate chunks, chunk_embeddings, embedding_cache, pending_embeddings`);
    for (let i = 0; i < N; i += 20_000) {
      await db.execute(sql`insert into chunks (id, item_id, user_id, ord, text, text_hash, tokens) select 'chk_' || g, 'itm_' || (g / 3), 'usr_m', g % 3, 'text ' || g, 'h_' || g, 2 from generate_series(${i}::int, ${Math.min(N, i + 20_000) - 1}::int) g`);
      await db.execute(sql`insert into embedding_cache (text_hash, model, embedding) select 'h_' || g, ${LOCAL_MODEL}, array(select random() + g * 0 from generate_series(1, 1536))::vector from generate_series(${i}::int, ${Math.min(N, i + 20_000) - 1}::int) g`);
      step(`${Math.min(N, i + 20_000)} chunks and cached vectors`);
    }
    // the embedded part has its vector on the chunk too (the old second copy); the rest waits
    await db.execute(sql`insert into chunk_embeddings (chunk_id, user_id, model, embedding) select c.id, c.user_id, ec.model, ec.embedding from chunks c join embedding_cache ec on ec.text_hash = c.text_hash where c.id not in (select 'chk_' || g from generate_series(0, ${PENDING - 1}::int) g)`);
    await db.execute(sql`insert into pending_embeddings (chunk_id, user_id, model) select 'chk_' || g, 'usr_m', ${LOCAL_MODEL} from generate_series(0, ${PENDING - 1}::int) g`);
    step("chunk_embeddings filled and HNSW maintained");
    await db.execute(sql`vacuum analyze chunk_embeddings`);
    await db.execute(sql`vacuum analyze embedding_cache`);
  }
  const before = { chunkEmbeddings: await mb("chunk_embeddings"), cache: await mb("embedding_cache"), db: Math.round(Number(((await db.execute(sql`select pg_database_size(current_database()) as n`)).rows[0] as { n: string }).n) / 1_048_576) };
  step(`before: chunk_embeddings ${before.chunkEmbeddings} MB, embedding_cache ${before.cache} MB, database ${before.db} MB, ${PENDING} chunks waiting`);
  const r = await retireEmbeddingCache(db, { log: (l) => step(l) });
  const after = { chunkEmbeddings: await mb("chunk_embeddings"), db: Math.round(Number(((await db.execute(sql`select pg_database_size(current_database()) as n`)).rows[0] as { n: string }).n) / 1_048_576) };
  step(`after: chunk_embeddings ${after.chunkEmbeddings} MB, database ${after.db} MB; moved ${r.moved}, freed ${Math.round(r.freedBytes / 1_048_576)} MB in ${r.ms} ms`);
  console.log(JSON.stringify({ n: N, pending: PENDING, before, after, moved: r.moved, freedMb: Math.round(r.freedBytes / 1_048_576), retireMs: r.ms }));
} finally {
  await b.stop();
}
