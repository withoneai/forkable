// A person's data, theirs to take and to wipe (E-16, D14, E-27, D15).
//
// Export: one gzip JSON Lines file. Line 1 is a header (format, Searchable version, the migrations the
// database has, a count per table), then one line per row: {"t": "<table>", "r": {...}}. It is
// plain Postgres JSON (row_to_json), read with a server-side cursor so a large index streams in
// constant memory. embedded-postgres ships no pg_dump, so this is the portable path; with your own
// Postgres, pg_dump works too.
//
// Import: into an empty database only (a fresh SEARCHABLE_HOME), table by table, with the columns both
// sides know; serial sequences are moved past the imported ids.
//
// Delete everything: every table emptied in one statement (the schema stays, so Searchable restarts
// as new), then the built-in sources are put back by the caller.

import { createReadStream, createWriteStream } from "node:fs";
import { createInterface } from "node:readline";
import { createGunzip, createGzip } from "node:zlib";
import { finished } from "node:stream/promises";
import { sql } from "drizzle-orm";
import type pg from "pg";
import type { Db } from "../db/client.js";
import { waitLease } from "../db/locks.js";

export const EXPORT_FORMAT = "search-export-1";

export interface ExportHeader { format: string; version: string; exportedAt: string; migrations: string[]; tables: Record<string, number>; vectors: boolean }

const VECTOR_TABLES = new Set(["chunk_embeddings", "embedding_cache"]);
const q = (s: string) => `"${s.replace(/"/g, '""')}"`;

/** The tables Searchable keeps in the current schema (bookkeeping tables `__*` aside). */
export async function dataTables(db: Db): Promise<string[]> {
  const r = await db.execute(sql`select table_name as t from information_schema.tables where table_schema = current_schema() and table_type = 'BASE TABLE' and left(table_name, 2) <> '__' order by table_name`);
  return (r.rows as { t: string }[]).map((x) => x.t);
}

async function insertableColumns(c: pg.PoolClient | Db, table: string): Promise<Set<string>> {
  const text = `select column_name as c from information_schema.columns where table_schema = current_schema() and table_name = $1 and is_generated = 'NEVER' and coalesce(identity_generation, '') <> 'ALWAYS'`;
  const r = "query" in c ? await (c as pg.PoolClient).query<{ c: string }>(text, [table]) : await (c as Db).$client.query<{ c: string }>(text, [table]);
  return new Set(r.rows.map((x) => x.c));
}

async function allColumns(c: pg.PoolClient, table: string): Promise<Set<string>> {
  const r = await c.query<{ c: string }>(`select column_name as c from information_schema.columns where table_schema = current_schema() and table_name = $1`, [table]);
  return new Set(r.rows.map((x) => x.c));
}

async function appliedMigrations(db: Db): Promise<string[]> {
  try {
    const r = await db.$client.query<{ hash: string }>(`select hash from drizzle.__drizzle_migrations order by id`);
    return r.rows.map((x) => x.hash.slice(0, 12));
  } catch { return []; }
}

// ---------- the Acme sample stays apart from real people (E-43) ----------

/**
 * A real person's data on this install (E-43, audit 6.2 #3): a non-sample account with a One
 * identity, a grant (live or ended), or anything indexed. Judged by what is stored, never by
 * whether the sign-in still stands: a person whose grant One ended still owns their index.
 */
const REAL_PEOPLE = `select u.id from users u where not u.is_sample and (
  u.one_user_id is not null
  or exists (select 1 from connect_users c where c.user_id = u.id)
  or exists (select 1 from connect_tokens t where t.user_id = u.id)
  or exists (select 1 from sources s where s.user_id = u.id))`;

async function runQuery<T extends Record<string, unknown>>(db: Db | pg.PoolClient, text: string): Promise<T[]> {
  const r = "query" in db && !("$client" in db) ? await (db as pg.PoolClient).query<T>(text) : await (db as Db).$client.query<T>(text);
  return r.rows;
}

export async function hasRealPerson(db: Db | pg.PoolClient): Promise<boolean> {
  return !!(await runQuery<{ y: boolean }>(db, `select exists (${REAL_PEOPLE}) as y`))[0]?.y;
}

/** Every real person with data here (audit 6.2 #3), for "delete everything", which is install-wide. */
export async function realPeople(db: Db | pg.PoolClient): Promise<string[]> {
  return (await runQuery<{ id: string }>(db, REAL_PEOPLE)).map((r) => r.id);
}

/**
 * Tables that hold sign-in material: sessions, the OAuth server's clients (secret hashes), codes,
 * pending requests and tokens, and the sealed One token pairs. Never in an ordinary export (audit 6.2 #3);
 * after an import, people sign in again.
 */
export const CREDENTIAL_TABLES = new Set(["sessions", "oauth_clients", "oauth_pending", "oauth_codes", "oauth_tokens", "connect_tokens", "connect_users", "connect_retirements"]);
// connect_users (audit 2): a sign-in marker. In own mode its reference plus the app's Connect key is enough
// to call One, so a restored row would resume reads before the person signs in again. The account's stable
// identity (users.one_user_id) stays in the export; the person signs in again after an import.
/**
 * Tables with no owner that are not personal. None today: catalog_cache (One's action lists and docs) is filled
 * through one person's grant and keyed only by platform or action, so another owner's archive would show which
 * platforms and docs were fetched (audit 3 Medium 4). It is regenerated on demand, so a person's export leaves
 * it out. Every owner-less table not listed here is left out of a person's export.
 */
const SHARED_TABLES = new Set<string>();

/**
 * The rows of `table` that belong to `owner`, as a WHERE clause; undefined when the table is not
 * that person's to take (no owner column and not shared). `owner` must be an id Searchable made.
 */
export function ownerWhere(table: string, columns: Set<string>, owner: string): string | null | undefined {
  const o = `'${owner.replace(/'/g, "''")}'`;
  if (table === "users") return `id = ${o}`;
  if (columns.has("user_id")) return `(user_id is null or user_id = ${o})`;
  if (columns.has("source_id")) return `(source_id is null or source_id in (select id from sources where user_id = ${o}))`;
  if (columns.has("chat_id")) return `(chat_id in (select id from chats where user_id = ${o}))`;
  if (columns.has("profile_id")) return `(profile_id in (select id from profiles where user_id is null or user_id = ${o}))`;
  return SHARED_TABLES.has(table) ? null : undefined;
}

const SAMPLE_USERS = `(select id from users where is_sample)`;
/**
 * The rows of `table` that belong to no sample user, as a WHERE clause (null: every row).
 * Keyed by the first owner column the table has: user_id, then source_id, chat_id, profile_id.
 */
export function notSampleWhere(table: string, columns: Set<string>): string | null {
  if (table === "users") return `not is_sample`;
  if (columns.has("user_id")) return `(user_id is null or user_id not in ${SAMPLE_USERS})`;
  if (columns.has("source_id")) return `(source_id is null or source_id not in (select id from sources where user_id in ${SAMPLE_USERS}))`;
  if (columns.has("chat_id")) return `(chat_id not in (select id from chats where user_id in ${SAMPLE_USERS}))`;
  if (columns.has("profile_id")) return `(profile_id not in (select id from profiles where user_id in ${SAMPLE_USERS}))`;
  return null;
}

/**
 * Streams every row to `write`. Returns the header it wrote.
 * The Acme sample's rows are left out whenever a real person uses this Searchable (`sample: "auto"`,
 * the default), so a backup never carries demo mail into a real index; an install that only ever
 * opened the sample exports the sample.
 */
export async function exportData(db: Db, write: (line: string) => Promise<void> | void, o: { version?: string; vectors?: boolean; sample?: "auto" | "include" | "exclude"; owner?: string } = {}): Promise<ExportHeader> {
  // sign-in material never leaves in an export (audit 6.2 #3)
  let tables = (await dataTables(db)).filter((t) => (o.vectors !== false || !VECTOR_TABLES.has(t)) && !CREDENTIAL_TABLES.has(t));
  // read on the pool BEFORE the transaction below opens on its own client. PGlite is one session: a pool
  // query made while that transaction is open would wait for it to end, and it would be waiting for us.
  const migrations = await appliedMigrations(db);
  const client = await db.$client.connect();
  try {
    // one snapshot for the whole export: counts and rows agree even while Searchable keeps updating
    await client.query("begin isolation level repeatable read read only");
    const mode = o.sample ?? "auto";
    const dropSample = mode === "exclude" || (mode === "auto" && (await hasRealPerson(client)));
    const filter = new Map<string, string>();
    if (o.owner) {
      // one person's export: their own rows only (audit 6.2 #3)
      const keep: string[] = [];
      for (const t of tables) {
        const w = ownerWhere(t, await allColumns(client, t), o.owner);
        if (w === undefined) continue;
        keep.push(t);
        if (w) filter.set(t, w);
      }
      tables = keep;
    } else if (dropSample) for (const t of tables) { const w = notSampleWhere(t, await allColumns(client, t)); if (w) filter.set(t, w); }
    const from = (t: string) => `${q(t)}${filter.has(t) ? ` where ${filter.get(t)}` : ""}`;
    const counts: Record<string, number> = {};
    for (const t of tables) counts[t] = Number((await client.query<{ n: string }>(`select count(*) as n from ${from(t)}`)).rows[0]!.n);
    const header: ExportHeader = { format: EXPORT_FORMAT, version: o.version ?? "0.0.0", exportedAt: new Date().toISOString(), migrations, tables: counts, vectors: o.vectors !== false };
    await write(JSON.stringify(header));
    for (const t of tables) {
      const cols = [...(await insertableColumns(client, t))].map(q).join(", ");
      await client.query(`declare search_export_cur no scroll cursor for select row_to_json(x)::text as j from (select ${cols} from ${from(t)}) x`);
      for (;;) {
        const r = await client.query<{ j: string }>("fetch 1000 from search_export_cur");
        for (const row of r.rows) await write(`{"t":${JSON.stringify(t)},"r":${row.j}}`);
        if (r.rows.length < 1000) break;
      }
      await client.query("close search_export_cur");
    }
    await client.query("commit");
    return header;
  } catch (e) {
    await client.query("rollback").catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

/** Writes a .jsonl.gz export to `path`. */
export async function exportToFile(db: Db, path: string, o: { version?: string; vectors?: boolean; sample?: "auto" | "include" | "exclude"; owner?: string } = {}): Promise<ExportHeader> {
  const gz = createGzip();
  const out = createWriteStream(path, { mode: 0o600 });
  gz.pipe(out);
  const header = await exportData(db, (line) => new Promise<void>((ok) => { if (gz.write(`${line}\n`)) ok(); else gz.once("drain", ok); }), o);
  gz.end();
  await finished(out);
  return header;
}

/** Thrown when the target database already holds someone's data. */
export class NotEmpty extends Error {
  constructor(public readonly items: number) { super(`This Searchable already holds data (${items} rows). Import into a new, empty folder: set SEARCHABLE_HOME to one and start Searchable there.`); }
}

/** Imports an export into an empty database. Returns rows imported per table. */
export async function importData(db: Db, lines: AsyncIterable<string>, o: { force?: boolean; log?: (l: string) => void } = {}): Promise<{ header: ExportHeader; imported: Record<string, number>; skipped: string[] }> {
  const have = new Set(await dataTables(db));
  if (!o.force) {
    const [u] = (await db.execute(sql`select (select count(*) from users) + (select count(*) from items) as n`)).rows as { n: string }[];
    if (Number(u?.n ?? 0) > 0) throw new NotEmpty(Number(u!.n));
  }
  let header: ExportHeader | null = null;
  const imported: Record<string, number> = {};
  const skipped = new Set<string>();
  const ignored = new Set<string>();
  const cols = new Map<string, Set<string>>();
  let batch: { t: string; rows: Record<string, unknown>[] } | null = null;
  const client = await db.$client.connect();
  const flush = async () => {
    if (!batch?.rows.length) return;
    const { t, rows } = batch;
    const known = cols.get(t)!;
    const use = [...new Set(rows.flatMap((r) => Object.keys(r)))].filter((c) => known.has(c)).map(q).join(", ");
    await client.query(`insert into ${q(t)} (${use}) select ${use} from json_populate_recordset(null::${q(t)}, $1::json) on conflict do nothing`, [JSON.stringify(rows)]);
    imported[t] = (imported[t] ?? 0) + rows.length;
    batch.rows = [];
  };
  try {
    await client.query("begin");
    for await (const raw of lines) {
      const line = raw.trim();
      if (!line) continue;
      if (!header) {
        header = JSON.parse(line) as ExportHeader;
        if (header.format !== EXPORT_FORMAT) throw new Error(`This file is not a Searchable export (format ${String(header.format)}).`);
        continue;
      }
      const { t, r } = JSON.parse(line) as { t: string; r: Record<string, unknown> };
      if (!have.has(t)) { skipped.add(t); continue; }
      // sign-in material in an archive (older ones carried connect_users) is never restored (audit 2)
      if (CREDENTIAL_TABLES.has(t)) { ignored.add(t); continue; }
      if (!cols.has(t)) cols.set(t, await insertableColumns(client, t));
      if (batch && batch.t !== t) await flush();
      if (!batch || batch.t !== t) batch = { t, rows: [] };
      batch.rows.push(r);
      if (batch.rows.length >= 500) await flush();
    }
    await flush();
    if (!header) throw new Error("The file is empty.");
    // serial ids continue after the imported ones
    const seqs = await client.query<{ t: string; c: string }>(`select table_name as t, column_name as c from information_schema.columns where table_schema = current_schema() and column_default like 'nextval(%'`);
    for (const s of seqs.rows) await client.query(`select setval(pg_get_serial_sequence($1, $2), greatest(1, coalesce((select max(${q(s.c)}) from ${q(s.t)}), 0)))`, [s.t, s.c]);
    await client.query("commit");
  } catch (e) {
    await client.query("rollback").catch(() => {});
    throw e;
  } finally {
    client.release();
  }
  if (skipped.size) o.log?.(`skipped tables this Searchable does not have: ${[...skipped].join(", ")}`);
  if (ignored.size) o.log?.(`left out sign-in material in the file (${[...ignored].join(", ")}); people sign in again`);
  return { header: header!, imported, skipped: [...skipped] };
}

/** Lines of a .jsonl.gz (or plain .jsonl) file. */
export async function* readExportFile(path: string): AsyncIterable<string> {
  // opened only when iterated: readline drops lines emitted before anyone listens
  const input = createReadStream(path);
  const gz = path.endsWith(".gz") ? input.pipe(createGunzip()) : input;
  yield* createInterface({ input: gz, crlfDelay: Infinity });
}

/**
 * Audit 2 H3: the install-wide lock that making an account (Sign in with One's promotion) and
 * "delete everything" share, so no new person's data can arrive between the check and the wipe.
 */
export const ACCOUNTS_LOCK = "searchable:accounts";

export class AccountsBusy extends Error {
  constructor() { super("Another Searchable process is signing someone in. Try again in a minute."); }
}

/** Runs `run` holding the accounts lock (taken before any per-person lock, never after). */
export async function withAccountsLock<T>(db: Db, run: () => Promise<T>, timeoutMs = 90_000): Promise<T> {
  const lease = await waitLease(db, ACCOUNTS_LOCK, timeoutMs);
  if (!lease) throw new AccountsBusy();
  try { return await run(); } finally { await lease.release(); }
}

/** Someone other than the person asking keeps data here (found inside the wiping transaction). */
export class OthersHere extends Error {
  constructor(public readonly owners: string[]) { super("Someone else also keeps their data in this Searchable."); }
}

/**
 * Empties every table Searchable keeps (the schema stays). Callers stop sync first, hold the accounts
 * lock, and re-seed built-ins after. With `onlyOwner`, the wipe rechecks inside its own transaction that
 * no other real person's data is here and changes nothing if there is (audit 2 H3).
 */
export async function deleteEverything(db: Db, o: { onlyOwner?: string } = {}): Promise<{ tables: number; rows: number }> {
  const tables = await dataTables(db);
  const client = await db.$client.connect();
  try {
    await client.query("begin");
    if (o.onlyOwner !== undefined) {
      // every table this wipe empties, locked before the recheck: nothing commits into them until it ends
      if (tables.length) await client.query(`lock table ${tables.map(q).join(", ")} in access exclusive mode`);
      const others = (await realPeople(client)).filter((id) => id !== o.onlyOwner);
      if (others.length) throw new OthersHere(others);
    }
    let rows = 0;
    for (const t of tables) rows += Number(((await client.query<{ n: string }>(`select count(*) as n from ${q(t)}`)).rows[0]!.n));
    if (tables.length) await client.query(`truncate table ${tables.map(q).join(", ")} restart identity`);
    await client.query("commit");
    return { tables: tables.length, rows };
  } catch (e) {
    await client.query("rollback").catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

/**
 * After a source's items are gone (E-27): people and companies seen only there, their keys and
 * match rows, the addresses that source taught, and cached vectors no chunk uses any more.
 * `entityIds` are the ones its items linked to; `textHashes` its chunks' hashes.
 */
export async function pruneAfterSourceDelete(tx: Db | Parameters<Parameters<Db["transaction"]>[0]>[0], o: { userId: string; sourceId: string; entityIds: string[]; textHashes: string[]; vectors: boolean }): Promise<{ entities: number; cache: number }> {
  let entities = 0;
  const cache = 0;
  await tx.execute(sql`delete from self_addresses where user_id = ${o.userId} and source_id = ${o.sourceId}`);
  for (let i = 0; i < o.entityIds.length; i += 500) {
    const part = o.entityIds.slice(i, i + 500);
    const ids = sql.join(part.map((x) => sql`${x}`), sql`, `);
    // an entity with no item left, not you, and no person merged into it that still has items
    const gone = (await tx.execute(sql`
      select e.id from entities e
      where e.user_id = ${o.userId} and e.id in (${ids}) and e.is_self = false
        and not exists (select 1 from entity_links l where l.entity_id = e.id)
        and not exists (select 1 from entities m join entity_links l2 on l2.entity_id = m.id where m.merged_into_id = e.id)`)).rows as { id: string }[];
    if (!gone.length) continue;
    const g = sql.join(gone.map((r) => sql`${r.id}`), sql`, `);
    await tx.execute(sql`delete from entity_keys where entity_id in (${g}) or entity_id in (select id from entities where merged_into_id in (${g}))`);
    await tx.execute(sql`delete from entity_matches where a_id in (${g}) or b_id in (${g})`);
    await tx.execute(sql`delete from entities where merged_into_id in (${g})`);
    await tx.execute(sql`update entities set company_id = null where company_id in (${g})`);
    const d = await tx.execute(sql`delete from entities where id in (${g})`);
    entities += d.rowCount ?? gone.length;
  }
  // vectors live only on chunks (E-21): a removed chunk took its vector with it, nothing else to prune
  void o.textHashes; void o.vectors;
  return { entities, cache };
}

// ---------- storage (E-21) ----------

export const KEEP = { runsDays: 30, runsPerSource: 50, deletedItemDays: 90, itemBatch: 2_000 } as const;

/**
 * Hourly: runs older than 30 days beyond the newest 50 per source, and items their tool removed
 * more than 90 days ago (with the rows that only describe them: links, keys, judgments, scores,
 * change history, the raw record). An item still part of a merged thing or a merge record stays,
 * so consolidation's history never points at nothing. A batch at a time: never a long lock.
 */
export async function pruneStorage(db: Db, o: { now?: Date; vectors?: boolean; maxBatches?: number }): Promise<{ runs: number; items: number }> {
  const now = o.now ?? new Date();
  const cut = new Date(now.getTime() - KEEP.runsDays * 86_400_000);
  const r = await db.execute(sql`
    delete from runs where id in (
      select id from (select id, started_at, finished_at, row_number() over (partition by source_id order by started_at desc) as rn from runs) x
      where x.rn > ${KEEP.runsPerSource} and x.started_at < ${cut} and x.finished_at is not null)`);
  const gone = new Date(now.getTime() - KEEP.deletedItemDays * 86_400_000);
  let items = 0;
  for (let b = 0; b < (o.maxBatches ?? 50); b++) {
    const n = await db.transaction(async (tx) => {
      const ids = ((await tx.execute(sql`
        select i.id, i.raw_item_id from items i
        where i.deleted_at is not null and i.deleted_at < ${gone}
          and not exists (select 1 from thing_members m where m.item_id = i.id)
          and not exists (select 1 from things t where t.canonical_item_id = i.id)
          and not exists (select 1 from consolidation_links l where l.subject = 'item' and l.user_id = i.user_id and (l.a_id = i.id or l.b_id = i.id))
        limit ${KEEP.itemBatch} for update skip locked`)).rows as { id: string; raw_item_id: string | null }[]);
      if (!ids.length) return 0;
      const list = sql.join(ids.map((x) => sql`${x.id}`), sql`, `);
      // a removed item's chunks went with it when its tool removed it; these catch any left behind
      await tx.execute(sql`delete from pending_embeddings where chunk_id in (select id from chunks where item_id in (${list}))`);
      if (o.vectors) await tx.execute(sql`delete from chunk_embeddings where chunk_id in (select id from chunks where item_id in (${list}))`);
      for (const t of ["chunks", "entity_links", "identity_keys", "classifications", "rerank_scores", "item_changes"] as const) await tx.execute(sql`delete from ${sql.raw(t)} where item_id in (${list})`);
      const raws = ids.map((x) => x.raw_item_id).filter((x): x is string => !!x);
      if (raws.length) await tx.execute(sql`delete from raw_items where deleted_at is not null and id in (${sql.join(raws.map((x) => sql`${x}`), sql`, `)})`);
      await tx.execute(sql`delete from items where id in (${list})`);
      return ids.length;
    });
    items += n;
    if (n < KEEP.itemBatch) break;
  }
  return { runs: r.rowCount ?? 0, items };
}

/** How much room Searchable's database takes, biggest tables first. */
export async function databaseUsage(db: Db): Promise<{ bytes: number; tables: { table: string; bytes: number; rows: number }[] }> {
  const total = Number(((await db.execute(sql`select pg_database_size(current_database()) as n`)).rows[0] as { n: string }).n);
  const rows = (await db.execute(sql`
    select c.relname as t, pg_total_relation_size(c.oid) as b, greatest(c.reltuples, 0)::bigint as r
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = current_schema() and c.relkind = 'r' and left(c.relname, 2) <> '__'
    order by pg_total_relation_size(c.oid) desc limit 12`)).rows as { t: string; b: string; r: string }[];
  return { bytes: total, tables: rows.map((x) => ({ table: x.t, bytes: Number(x.b), rows: Number(x.r) })) };
}
