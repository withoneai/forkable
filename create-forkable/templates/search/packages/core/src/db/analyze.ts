// Planner statistics for the big tables (perf audit, item 4). Autovacuum keeps them on a healthy server,
// but an embedded Postgres that was stopped uncleanly loses its activity counters, and then nothing ever
// analyzes again until enough new rows arrive: on one real 82k-item index the planner believed items held
// 1.8k rows, and a planner that thinks a table is tiny sorts every vector instead of reading the HNSW
// index. `analyzeStale` runs ANALYZE on the tables whose statistics are missing or far behind, and
// `maybeAnalyze` does that check at most every few minutes after a sync or an embedding batch writes rows.

import { sql } from "drizzle-orm";
import type { Tx } from "./client.js";

/** The tables the search path reads by plan; the rest are small or read by key. */
export const BIG_TABLES = ["items", "chunks", "chunk_embeddings", "entity_links", "entities", "raw_items", "thing_members"] as const;

/** Rows changed since the last ANALYZE, past which statistics count as behind: this share of the table plus MIN_CHANGES (autovacuum's own base, 50). */
export const STALE_SHARE = 0.2;
export const MIN_CHANGES = 50;

export interface TableStats { table: string; analyzed: boolean; rows: number; changed: number }

/** Statistics state of the big tables in the current schema (tables that do not exist, like chunk_embeddings in keyword-only mode, are left out). */
export async function tableStats(db: Tx): Promise<TableStats[]> {
  const r = await db.execute(sql`
    select c.relname as table, coalesce(s.last_analyze, s.last_autoanalyze) is not null as analyzed,
      greatest(c.reltuples, 0)::bigint as rows, coalesce(s.n_mod_since_analyze, 0)::bigint as changed
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
    left join pg_stat_user_tables s on s.relid = c.oid
    where n.nspname = current_schema() and c.relkind = 'r' and c.relname in (${sql.join(BIG_TABLES.map((t) => sql`${t}`), sql`, `)})`);
  return (r.rows as { table: string; analyzed: boolean; rows: string | number; changed: string | number }[]).map((x) => ({ table: x.table, analyzed: !!x.analyzed, rows: Number(x.rows), changed: Number(x.changed) }));
}

/** Whether a table's statistics are missing or behind: never analyzed (or counters lost), or many rows changed since. */
export function isStale(t: TableStats): boolean {
  return !t.analyzed || t.changed > MIN_CHANGES + STALE_SHARE * t.rows;
}

/** ANALYZE every big table whose statistics are missing or behind; returns the tables analyzed. Never throws. */
export async function analyzeStale(db: Tx, log: (line: string) => void = () => {}): Promise<string[]> {
  const done: string[] = [];
  try {
    for (const t of await tableStats(db)) {
      if (!isStale(t)) continue;
      const t0 = Date.now();
      await db.execute(sql.raw(`analyze "${t.table.replace(/"/g, "")}"`));
      done.push(t.table);
      log(`analyzed ${t.table} (${t.analyzed ? `${t.changed} rows changed` : "no statistics"}, ${Date.now() - t0} ms)`);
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
