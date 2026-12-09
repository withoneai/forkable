// Planner statistics for the big tables (perf audit, item 4). Autovacuum keeps them on a healthy server,
// but an embedded Postgres that was stopped uncleanly loses its activity counters, and then nothing ever
// analyzes again until enough new rows arrive: on one real 82k-item index the planner believed items held
// 1.8k rows, and a planner that thinks a table is tiny sorts every vector instead of reading the HNSW
// index. `analyzeStale` runs ANALYZE on the tables whose statistics are missing or far behind, and
// `maybeAnalyze` does that check at most every few minutes after a sync or an embedding batch writes rows.
//
// PGlite has no autovacuum at all (docs/PGLITE.md): nothing reclaims dead rows, nothing sets the visibility
// map the lane counts need for an index-only read, and every counter is lost when it closes. So on PGlite the
// same two functions run VACUUM (ANALYZE) instead of ANALYZE, and a table also counts as behind when a fifth
// of it is dead rows. That gives: every big table once at each start (its counters are gone, so it reads as
// never analyzed), and again after syncs and embedding batches once enough has changed, at most every 5 minutes.

import { sql } from "drizzle-orm";
import type { Tx } from "./client.js";
import { pgliteFor } from "./engine.js";

/** The tables the search path reads by plan; the rest are small or read by key. */
export const BIG_TABLES = ["items", "chunks", "chunk_embeddings", "entity_links", "entities", "raw_items", "thing_members"] as const;

/** Rows changed since the last ANALYZE, past which statistics count as behind: this share of the table plus MIN_CHANGES (autovacuum's own base, 50). */
export const STALE_SHARE = 0.2;
export const MIN_CHANGES = 50;

export interface TableStats { table: string; analyzed: boolean; rows: number; changed: number; dead?: number }

/** Statistics state of the big tables in the current schema (tables that do not exist, like chunk_embeddings in keyword-only mode, are left out). */
export async function tableStats(db: Tx): Promise<TableStats[]> {
  const r = await db.execute(sql`
    select c.relname as table, coalesce(s.last_analyze, s.last_autoanalyze) is not null as analyzed,
      greatest(c.reltuples, 0)::bigint as rows, coalesce(s.n_mod_since_analyze, 0)::bigint as changed, coalesce(s.n_dead_tup, 0)::bigint as dead
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
    left join pg_stat_user_tables s on s.relid = c.oid
    where n.nspname = current_schema() and c.relkind = 'r' and c.relname in (${sql.join(BIG_TABLES.map((t) => sql`${t}`), sql`, `)})`);
  return (r.rows as { table: string; analyzed: boolean; rows: string | number; changed: string | number; dead: string | number }[]).map((x) => ({ table: x.table, analyzed: !!x.analyzed, rows: Number(x.rows), changed: Number(x.changed), dead: Number(x.dead) }));
}

/** Whether a table's statistics are missing or behind: never analyzed (or counters lost), or many rows changed since. */
export function isStale(t: TableStats): boolean {
  return !t.analyzed || t.changed > MIN_CHANGES + STALE_SHARE * t.rows;
}

/** PGlite only: dead rows nobody else will ever reclaim, past the same share. */
export function needsVacuum(t: TableStats): boolean {
  return (t.dead ?? 0) > MIN_CHANGES + STALE_SHARE * t.rows;
}

/** ANALYZE (on PGlite, VACUUM (ANALYZE)) every big table whose statistics are missing or behind; returns the tables done. Never throws. */
export async function analyzeStale(db: Tx, log: (line: string) => void = () => {}): Promise<string[]> {
  const done: string[] = [];
  try {
    // a pool on PGlite; a transaction handle has no $client and VACUUM cannot run inside one anyway
    const vacuum = !!pgliteFor(db);
    for (const t of await tableStats(db)) {
      if (!isStale(t) && !(vacuum && needsVacuum(t))) continue;
      const t0 = Date.now();
      await db.execute(sql.raw(`${vacuum ? "vacuum (analyze)" : "analyze"} "${t.table.replace(/"/g, "")}"`));
      done.push(t.table);
      log(`${vacuum ? "vacuumed and analyzed" : "analyzed"} ${t.table} (${t.analyzed ? `${t.changed} rows changed` : "no statistics"}, ${Date.now() - t0} ms)`);
    }
  } catch (e) {
    log(`analyze skipped: ${(e as Error).message}`);
  }
  return done;
}

const lastCheck = new WeakMap<object, number>();
/** At most every this many ms per database handle. */
export const ANALYZE_EVERY_MS = 5 * 60_000;

/** analyzeStale, throttled per database handle; for the write paths (a sync run, an embedding batch). */
export async function maybeAnalyze(db: Tx, log?: (line: string) => void, now = Date.now()): Promise<string[]> {
  const key = db as object;
  const at = lastCheck.get(key);
  if (at !== undefined && now - at < ANALYZE_EVERY_MS) return [];
  lastCheck.set(key, now);
  return analyzeStale(db, log);
}
