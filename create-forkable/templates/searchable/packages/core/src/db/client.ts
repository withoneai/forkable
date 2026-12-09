import { sql } from "drizzle-orm";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { applyMigrations } from "./migrate.js";
import pg from "pg";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Capability } from "../contract.js";
import { schema } from "./schema.js";
import { VECTOR_DDL, VECTOR_DIMS } from "./schema-vector.js";
import { pgliteFor } from "./engine.js";

export type Db = NodePgDatabase<typeof schema> & { $client: pg.Pool };

const here = dirname(fileURLToPath(import.meta.url));
export const migrationsFolder = resolve(here, "migrations");

export interface DbOptions {
  max?: number;
  /** Run every connection inside this schema (first on search_path). Used by the demo and tests. */
  schema?: string;
  /** Extra schemas to append to search_path (Supabase keeps vector in `extensions`). */
  extraSearchPath?: string[];
}

function searchPath(o: DbOptions): string | null {
  const parts = [o.schema, ...(o.schema || o.extraSearchPath?.length ? ["public"] : []), ...(o.extraSearchPath ?? [])].filter(Boolean) as string[];
  return parts.length ? [...new Set(parts)].map((s) => `"${s.replace(/"/g, "")}"`).join(",") : null;
}

export function createDb(url: string, maxOrOpts: number | DbOptions = 10): Db {
  const o: DbOptions = typeof maxOrOpts === "number" ? { max: maxOrOpts } : maxOrOpts;
  // PGlite is one session whose search_path was set when it opened (db/pglite.ts); it ignores startup options
  const sp = pgliteFor(url) ? null : searchPath(o);
  const pool = new pg.Pool({ connectionString: url, max: o.max ?? 10, ...(sp ? { options: `-c search_path=${sp}` } : {}) });
  pool.on("error", () => { /* idle client dropped (restart, shutdown): never crash the process */ });
  return drizzle(pool, { schema }) as Db;
}

/** A fork's own migrations (E-15): its own folder and table, applied after core's. */
export const localMigrationsFolder = resolve(here, "migrations-local");

/**
 * Applies core migrations, then the fork's own, each one the database has not recorded (migrate.ts).
 * With a scratch schema, the bookkeeping tables live there too.
 */
export async function runMigrations(db: Db, opts: { schema?: string; log?: (l: string) => void; folders?: { core?: string; local?: string } } = {}): Promise<string[]> {
  if (opts.schema) await db.execute(sql.raw(`create schema if not exists "${opts.schema.replace(/"/g, "")}"`));
  const applied = await applyMigrations(db.$client, [
    { kind: "core", folder: opts.folders?.core ?? migrationsFolder, table: "__drizzle_migrations" },
    { kind: "local", folder: opts.folders?.local ?? localMigrationsFolder, table: "__search_local_migrations" },
  ], { schema: opts.schema, log: opts.log });
  await backfillFirstSeen(db);
  return applied;
}

/**
 * Rows a database kept from before 0006 have no first-seen time. Each gets an estimate, marked
 * `first_seen_estimated` so the change feed never lists it as new (audit D, merge rehearsal 2):
 *   - at most when Searchable stored it (the earlier of its indexed and fetch times; both move when a
 *     record is fetched again, so alone they made 2,606 old records on a real copy look new);
 *   - at most what the source allows: a record the source dates before the source's first good update
 *     was seen by the end of that update, and one dated later was seen around its own date;
 *   - never before the source existed.
 * 5,000 rows at a time, right after the migrations and before any sync. Idempotent.
 */
export async function backfillFirstSeen(db: Db): Promise<number> {
  let n = 0;
  for (;;) {
    const r = await db.execute(sql`with batch as (select i.id from items i where i.first_seen_at is null limit 5000),
      est as (
        select i.id, s.created_at as src_created,
          least(i.indexed_at, coalesce(r.fetched_at, i.indexed_at)) as stored,
          (select min(x.finished_at) from runs x where x.source_id = i.source_id and x.outcome in ('ok', 'partial') and x.finished_at is not null) as first_good,
          least(i.created_at_src, case when i.occurred_at <= now() then i.occurred_at end) as own
        from batch b join items i on i.id = b.id join sources s on s.id = i.source_id left join raw_items r on r.id = i.raw_item_id)
      update items i set first_seen_estimated = true,
        first_seen_at = greatest(e.src_created, least(e.stored, case when e.first_good is null or e.own is null then e.stored else greatest(e.first_good, e.own) end))
      from est e where i.id = e.id`);
    const c = r.rowCount ?? 0;
    n += c;
    if (c < 5000) return n;
  }
}

/** Creates `name` on the server behind `adminUrl` when it does not exist. */
export async function ensureDatabase(adminUrl: string, name: string): Promise<void> {
  const client = new pg.Client({ connectionString: adminUrl });
  await client.connect();
  try {
    const r = await client.query("select 1 from pg_database where datname = $1", [name]);
    if (r.rowCount === 0) await client.query(`create database "${name.replace(/"/g, "")}"`);
  } finally {
    await client.end();
  }
}

export async function dropSchema(db: Db, name: string): Promise<void> {
  await db.execute(sql.raw(`drop schema if exists "${name.replace(/"/g, "")}" cascade`));
}

async function rows<T>(db: Db, q: ReturnType<typeof sql>): Promise<T[]> {
  const r = await db.execute(q);
  return r.rows as T[];
}

/** Where the vector extension lives, if installed. */
export async function vectorSchemaOf(db: Db): Promise<string | null> {
  const r = await rows<{ s: string }>(db, sql`select n.nspname as s from pg_extension e join pg_namespace n on n.oid = e.extnamespace where e.extname = 'vector'`);
  return r[0]?.s ?? null;
}

/**
 * The capability check (pgvector-embedded.md, "Capability detection at boot").
 * Creates the extension when it is available and not installed.
 */
export async function detectCapability(db: Db, opts: { embedded: boolean; extDir: string | null; force?: "keyword" }): Promise<Capability> {
  // PGlite ships its own vector build, loaded when it opens: no build to resolve, no flags to check
  const lite = !!pgliteFor(db);
  const where = lite ? "pglite" : opts.embedded ? "embedded" : "external";
  if (opts.force === "keyword") return { mode: "keyword", reason: "forced", where };
  if (!lite && opts.embedded && !opts.extDir) return { mode: "keyword", reason: "no_build_for_platform", where };
  const [st] = await rows<{ available: boolean; installed: string | null }>(db, sql`select
      exists (select 1 from pg_available_extensions where name = 'vector') as available,
      (select extversion from pg_extension where extname = 'vector') as installed`);
  if (!st) return { mode: "keyword", reason: "extension_unavailable", where };
  if (st.installed && !st.available) return { mode: "keyword", reason: "flags_missing", where };
  if (!st.available) return { mode: "keyword", reason: "extension_unavailable", where };
  if (!st.installed) {
    try {
      const [ext] = await rows<{ ok: boolean }>(db, sql`select exists (select 1 from pg_namespace where nspname = 'extensions') as ok`);
      if (ext?.ok && !opts.embedded && !lite) await db.execute(sql`create extension if not exists vector with schema extensions`);
      else await db.execute(sql`create extension if not exists vector`);
    } catch {
      return { mode: "keyword", reason: "cannot_create_extension", where };
    }
  }
  // a newer pgvector shipped with this Searchable: move the installed extension up to it (E-14, D13)
  try {
    const [u] = await rows<{ installed: string | null; latest: string | null }>(db, sql`select
        (select extversion from pg_extension where extname = 'vector') as installed,
        (select default_version from pg_available_extensions where name = 'vector') as latest`);
    if (u?.installed && u.latest && u.installed !== u.latest && newerVersion(u.latest, u.installed)) await db.execute(sql`alter extension vector update`);
  } catch { /* an external database may not let us; the old version keeps working */ }
  try {
    await db.execute(sql`select '[1]'::vector <=> '[1]'::vector`);
  } catch {
    return { mode: "keyword", reason: "extension_unavailable", where };
  }
  const [v] = await rows<{ v: string }>(db, sql`select extversion as v from pg_extension where extname = 'vector'`);
  return { mode: "hybrid", pgvector: v?.v, where, vectorSchema: (await vectorSchemaOf(db)) ?? "public" };
}

/** "0.8.7" > "0.8.1". */
export function newerVersion(a: string, b: string): boolean {
  const pa = a.split(".").map((x) => parseInt(x, 10) || 0), pb = b.split(".").map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) { if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) > (pb[i] ?? 0); }
  return false;
}

/** Vector tables and the HNSW index. Idempotent; a no-op in keyword mode. */
export async function ensureVectorSchema(db: Db, cap: Capability): Promise<void> {
  if (cap.mode !== "hybrid") return;
  for (const stmt of VECTOR_DDL) await db.execute(sql.raw(stmt));
}

export { VECTOR_DIMS };

/** A Db or an open transaction: helpers that run inside a page transaction take this. */
export type Tx = Db | Parameters<Parameters<Db["transaction"]>[0]>[0];
