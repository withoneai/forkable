// The migration runner (E-15, D12). Drizzle's own `migrate()` applies only migrations newer than the
// last one recorded, so after a fork update an upstream migration merged with an older date than
// the fork's own was skipped for good. This runner applies every journal entry the database has not
// recorded, by hash or by its journal date, in journal order:
//
// - core migrations: `src/db/migrations`, recorded in `__drizzle_migrations` (the table drizzle
//   used, so existing databases keep their history);
// - a fork's own migrations: `src/db/migrations-local`, recorded in `__search_local_migrations`,
//   run after core. A fork never adds files to `migrations/`.
//
// Each migration runs in its own transaction under a session advisory lock (two processes booting
// one database wait for each other). A migration that fails leaves the database as it was and the
// error names it. A migration whose first line is `-- search:no-transaction` runs statement by
// statement outside a transaction (CREATE INDEX CONCURRENTLY); write those to be re-runnable
// (`if not exists`), since a failure part way keeps the statements before it.

import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import pg from "pg";
import { lockOnClient } from "./locks.js";

export interface MigrationFile { tag: string; when: number; hash: string; statements: string[]; transactional: boolean }

export interface MigrationSet { folder: string; table: string }

/** Reads a drizzle-kit folder (meta/_journal.json plus <tag>.sql). A missing journal is an empty set. */
export function readMigrations(folder: string): MigrationFile[] {
  const journal = resolve(folder, "meta", "_journal.json");
  if (!existsSync(journal)) return [];
  const entries = (JSON.parse(readFileSync(journal, "utf8")) as { entries: { tag: string; when: number }[] }).entries ?? [];
  return entries.map((e) => {
    const text = readFileSync(resolve(folder, `${e.tag}.sql`), "utf8");
    return {
      tag: e.tag, when: e.when,
      hash: createHash("sha256").update(text).digest("hex"),
      statements: text.split("--> statement-breakpoint").map((x) => x.trim()).filter(Boolean),
      transactional: !/^\s*--\s*search:no-transaction/.test(text),
    };
  });
}

/** Thrown when a migration does not apply. The database keeps what it had before that migration. */
export class MigrationError extends Error {
  constructor(public readonly tag: string, public readonly set: "core" | "local", public readonly cause: unknown) {
    const why = String((cause as Error)?.message ?? cause);
    super(
      `The database update "${tag}"${set === "local" ? " (one of this fork's own)" : ""} did not apply: ${why}\n` +
      `Nothing from it was kept, so your data is as it was before it. ` +
      (set === "local"
        ? `Fix that file in src/db/migrations-local, then start Searchable again.`
        : `Start the previous version of Searchable to keep working, and report this with the line above. Run "searchable doctor" for more.`),
    );
    this.name = "MigrationError";
  }
}

const ident = (s: string) => `"${s.replace(/"/g, '""')}"`;

/**
 * Applies what is missing from each set, in order. Returns the tags it applied.
 * `schema` is where the bookkeeping tables live ("drizzle" by default, the scratch schema in tests).
 */
export async function applyMigrations(pool: pg.Pool, sets: (MigrationSet & { kind: "core" | "local" })[], o: { schema?: string; log?: (l: string) => void } = {}): Promise<string[]> {
  const book = o.schema ?? "drizzle";
  // a pooled client keeps the pool's search_path (the scratch schema in tests and the demo)
  const client = await pool.connect();
  const applied: string[] = [];
  // Postgres: a session advisory lock on this client. PGlite: a lock in this process (db/locks.ts).
  let unlock: (() => Promise<void>) | null = null;
  try {
    unlock = await lockOnClient(pool, client, `search_migrations:${book}`);
    await client.query(`create schema if not exists ${ident(book)}`);
    for (const set of sets) {
      const files = readMigrations(set.folder);
      const table = `${ident(book)}.${ident(set.table)}`;
      await client.query(`create table if not exists ${table} (id serial primary key, hash text not null, created_at bigint)`);
      if (!files.length) continue;
      const rows = (await client.query<{ hash: string; created_at: string | null }>(`select hash, created_at from ${table}`)).rows;
      const hashes = new Set(rows.map((r) => r.hash));
      const dates = new Set(rows.map((r) => Number(r.created_at)));
      for (const m of files) {
        // recorded by its hash, or by its journal date (an applied file whose text was later touched)
        if (hashes.has(m.hash) || dates.has(m.when)) continue;
        try {
          if (m.transactional) await client.query("begin");
          for (const stmt of m.statements) await client.query(stmt);
          await client.query(`insert into ${table} (hash, created_at) values ($1, $2)`, [m.hash, m.when]);
          if (m.transactional) await client.query("commit");
        } catch (e) {
          if (m.transactional) await client.query("rollback").catch(() => {});
          throw new MigrationError(m.tag, set.kind, e);
        }
        applied.push(m.tag);
        o.log?.(`applied database update ${m.tag}`);
      }
    }
  } finally {
    // a client the lock statement failed on never got the lock: release what it may hold all the same
    if (unlock) await unlock(); else await client.query("select pg_advisory_unlock_all()").catch(() => {});
    client.release();
  }
  return applied;
}
