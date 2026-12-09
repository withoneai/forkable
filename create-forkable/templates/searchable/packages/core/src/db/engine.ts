// Which database engine this process runs on, and how to tell from a Db, a pool or a URL.
//
//   SEARCHABLE_DB=postgres  (default) the embedded Postgres in <home>/db, or SEARCHABLE_DATABASE_URL
//   SEARCHABLE_DB=pglite    PGlite (Postgres compiled to WASM) in this process, data in <home>/pglite
//
// docs/PGLITE.md has what differs. Nothing here loads PGlite: the Postgres path never pays for it.

import { resolve } from "node:path";
import type pg from "pg";

export type DbEngine = "postgres" | "pglite";

/** The value of SEARCHABLE_PGLITE_DIR (or `pgliteDir`) that keeps everything in memory: gone when the process ends. */
export const PGLITE_MEMORY = "memory://";

export class DbConfigError extends Error {
  constructor(message: string) { super(message); this.name = "DbConfigError"; }
}

export interface DbEngineChoice { engine: DbEngine; pgliteDir: string | null }

/**
 * Reads SEARCHABLE_DB, SEARCHABLE_PGLITE_DIR and SEARCHABLE_DATABASE_URL. Throws DbConfigError, in plain words,
 * for a value it does not know and for PGlite together with an external database.
 */
export function dbEngineFromEnv(env: NodeJS.ProcessEnv = process.env, o: { databaseUrl?: string | null } = {}): DbEngineChoice {
  const raw = (env.SEARCHABLE_DB ?? "").trim().toLowerCase();
  const dir = (env.SEARCHABLE_PGLITE_DIR ?? "").trim() || null;
  if (raw && raw !== "postgres" && raw !== "pglite") {
    throw new DbConfigError(`SEARCHABLE_DB is "${env.SEARCHABLE_DB}". Use "postgres" (the default) or "pglite".`);
  }
  const engine: DbEngine = raw === "pglite" ? "pglite" : "postgres";
  const url = o.databaseUrl === undefined ? (env.SEARCHABLE_DATABASE_URL ?? "").trim() : (o.databaseUrl ?? "");
  if (engine === "pglite" && url) {
    throw new DbConfigError("SEARCHABLE_DB=pglite and SEARCHABLE_DATABASE_URL are both set. PGlite keeps its data in a folder on this computer, so it cannot use another database. Remove one of the two.");
  }
  return { engine, pgliteDir: engine === "pglite" ? dir : null };
}

/** Where PGlite keeps its data: the folder asked for, else <home>/pglite. PGLITE_MEMORY stays as is. */
export function pgliteDirFor(home: string, asked?: string | null): string {
  if (asked === PGLITE_MEMORY) return PGLITE_MEMORY;
  return asked ? resolve(asked) : resolve(home, "pglite");
}

// ---------- the PGlite instances open in this process ----------

export interface LivePglite {
  /** The folder, or PGLITE_MEMORY. */
  dir: string;
  host: string;
  port: number;
  /** The scratch schema the one session runs in, if any. */
  schema: string | null;
}

const live = new Map<number, LivePglite>();

export function registerPglite(p: LivePglite): void { live.set(p.port, p); }
export function unregisterPglite(port: number): void { live.delete(port); }

function portOf(target: unknown): { host: string; port: number } | null {
  let conn: string | undefined, host: string | undefined, port: number | undefined;
  if (typeof target === "string") conn = target;
  else if (target && typeof target === "object") {
    const t = target as { $client?: unknown; options?: { connectionString?: string; host?: string; port?: number }; connectionString?: string; host?: string; port?: number };
    const o = (t.$client ? (t.$client as { options?: typeof t.options }).options : t.options) ?? t;
    conn = o.connectionString; host = o.host; port = o.port;
  }
  if (conn) {
    try { const u = new URL(conn); host = u.hostname; port = Number(u.port); } catch { return null; }
  }
  return host && port ? { host, port } : null;
}

/** The in-process PGlite behind a Db, a pg.Pool, pool options or a connection string; null on Postgres. */
export function pgliteFor(target: unknown): LivePglite | null {
  if (!live.size) return null;
  const at = portOf(target);
  if (!at) return null;
  const p = live.get(at.port);
  return p && (at.host === p.host || at.host === "localhost") ? p : null;
}

export function engineOf(target: { $client: pg.Pool } | pg.Pool | string): DbEngine {
  return pgliteFor(target) ? "pglite" : "postgres";
}
