// Backups of everything Scout keeps, as plain JSON lines (gzip), in ~/.scout/backups.
// The Postgres bundled with Scout has no pg_dump, and a plain-JSON copy also opens with any later
// Postgres, so this is Scout's own format: one line per row, tables in the order they can be put back.
//
//   daily   once a day while Scout runs (the first one of a week is kept as "weekly")
//   update  before a new version of Scout changes the database
//   restore before a restore replaces what is here
//   manual  "Back up now"

import { createReadStream, createWriteStream, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, copyFileSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { createGunzip, createGzip } from "node:zlib";
import { basename, resolve } from "node:path";
import type pg from "pg";
import { HOME, VERSION } from "./config.js";

export type Kind = "daily" | "weekly" | "update" | "restore" | "manual";
export const BACKUP_DIR = resolve(HOME, "backups");
const SETTINGS = resolve(HOME, "settings.json");
/** Tables in the order their rows can be put back (parents first). Anything not listed goes last. */
const ORDER = ["users", "sessions", "connect_users", "hunts", "runs", "companies", "people", "pages", "calls", "chats", "chat_messages",
  "cli_tokens", "cli_codes", "views", "notes", "deleted", "mail_threads", "mail_messages", "crm_links", "crm_settings"];
const KEEP: Record<Kind, number> = { daily: 7, weekly: 4, update: 5, restore: 5, manual: 10 };
type Q = Pick<pg.Pool, "query">;

export function settings(): { backupDir?: string | null } {
  try { return JSON.parse(readFileSync(SETTINGS, "utf8")); } catch { return {}; }
}
export function saveSettings(patch: Record<string, unknown>) {
  mkdirSync(HOME, { recursive: true });
  writeFileSync(SETTINGS, JSON.stringify({ ...settings(), ...patch }, null, 2));
}

async function tablesOf(db: Q): Promise<string[]> {
  const all = (await db.query<{ t: string }>("select table_name t from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE'")).rows.map((r) => r.t);
  return [...ORDER.filter((t) => all.includes(t)), ...all.filter((t) => !ORDER.includes(t)).sort()];
}

export interface BackupInfo { file: string; name: string; kind: Kind; at: string; bytes: number; version: string | null; rows: number | null }

/** Write a backup. The file appears only when it is complete, so a crash never leaves half a backup. */
export async function backup(db: Q, kind: Kind): Promise<BackupInfo> {
  mkdirSync(BACKUP_DIR, { recursive: true });
  const at = new Date();
  const stamp = at.toISOString().replace(/[-:]/g, "").replace(/\..+/, "").replace("T", "-");
  const name = `scout-${stamp}-${kind}.jsonl.gz`;
  const file = resolve(BACKUP_DIR, name), tmp = `${file}.part`;
  const tables = await tablesOf(db);
  const counts: Record<string, number> = {};
  const gz = createGzip();
  const out = createWriteStream(tmp);
  const done = new Promise<void>((ok, bad) => { out.on("finish", ok); out.on("error", bad); gz.on("error", bad); });
  gz.pipe(out);
  // JSON leaves U+2028 and U+2029 unescaped, and line readers split on them: escape both.
  const write = (line: string) => new Promise<void>((ok) => { if (gz.write(line.replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029") + "\n")) ok(); else gz.once("drain", ok); });
  await write(JSON.stringify({ scout: VERSION, kind, at: at.toISOString(), tables }));
  for (const t of tables) {
    counts[t] = 0;
    for (let offset = 0; ; offset += 500) {
      const rows = (await db.query<{ r: unknown }>(`select to_jsonb(x) r from "${t}" x order by ctid limit 500 offset ${offset}`)).rows;
      for (const row of rows) { await write(JSON.stringify({ t, r: row.r })); counts[t]++; }
      if (rows.length < 500) break;
    }
  }
  await write(JSON.stringify({ end: true, counts }));
  gz.end();
  await done;
  renameSync(tmp, file);
  const extra = settings().backupDir;
  if (extra) { try { mkdirSync(extra, { recursive: true }); copyFileSync(file, resolve(extra, name)); } catch (e) { console.error("[scout] could not copy the backup to", extra, (e as Error).message); } }
  prune();
  return info(file)!;
}

function parseName(name: string): { at: string; kind: Kind } | null {
  const m = name.match(/^scout-(\d{8})-(\d{6})-(daily|weekly|update|restore|manual)\.jsonl\.gz$/);
  if (!m) return null;
  const [d, t] = [m[1]!, m[2]!];
  return { at: `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6)}T${t.slice(0, 2)}:${t.slice(2, 4)}:${t.slice(4)}Z`, kind: m[3] as Kind };
}
function info(file: string): BackupInfo | null {
  const p = parseName(basename(file));
  if (!p || !existsSync(file)) return null;
  return { file, name: basename(file), kind: p.kind, at: p.at, bytes: statSync(file).size, version: null, rows: null };
}

export function listBackups(): BackupInfo[] {
  if (!existsSync(BACKUP_DIR)) return [];
  return readdirSync(BACKUP_DIR).map((n) => info(resolve(BACKUP_DIR, n))).filter((b): b is BackupInfo => !!b).sort((a, z) => z.at.localeCompare(a.at));
}

function prune() {
  const all = listBackups();
  for (const kind of Object.keys(KEEP) as Kind[]) for (const b of all.filter((x) => x.kind === kind).slice(KEEP[kind])) rmSync(b.file, { force: true });
}

/** A daily backup when the last one is older than 20 hours; the first of an ISO week is kept as weekly. */
export async function backupIfDue(db: Q): Promise<BackupInfo | null> {
  const last = listBackups().find((b) => b.kind === "daily" || b.kind === "weekly");
  if (last && Date.now() - new Date(last.at).getTime() < 20 * 3600_000) return null;
  const week = (d: Date) => { const t = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate())); const day = t.getUTCDay() || 7; t.setUTCDate(t.getUTCDate() + 4 - day); return `${t.getUTCFullYear()}-${Math.ceil(((t.getTime() - Date.UTC(t.getUTCFullYear(), 0, 1)) / 86400000 + 1) / 7)}`; };
  const lastWeekly = listBackups().find((b) => b.kind === "weekly");
  const kind: Kind = !lastWeekly || week(new Date(lastWeekly.at)) !== week(new Date()) ? "weekly" : "daily";
  return backup(db, kind);
}

/** Every line of a backup, in order. */
export async function* readBackup(file: string): AsyncGenerator<{ head?: { scout: string; kind: string; at: string; tables: string[] }; t?: string; r?: Record<string, unknown>; end?: boolean }> {
  const rl = createInterface({ input: createReadStream(file).pipe(createGunzip()), crlfDelay: Infinity });
  let first = true;
  for await (const line of rl) {
    if (!line.trim()) continue;
    const j = JSON.parse(line);
    if (first) { first = false; if (!j.scout) throw new Error("This file is not a Scout backup."); yield { head: j }; continue; }
    yield j;
  }
}

async function columnsOf(db: Q, t: string): Promise<Set<string>> {
  return new Set((await db.query<{ c: string }>("select column_name c from information_schema.columns where table_schema = 'public' and table_name = $1", [t])).rows.map((r) => r.c));
}

/**
 * Put rows into tables, 200 at a time. Only columns both sides know are copied, so a backup from
 * an older Scout fills newer columns with their defaults.
 */
export async function insertRows(db: Q, t: string, rows: Record<string, unknown>[], cols: Set<string>, onConflict = "") {
  if (!rows.length) return;
  const keys = Object.keys(rows[0]!).filter((k) => cols.has(k));
  if (!keys.length) return;
  const list = keys.map((k) => `"${k}"`).join(", ");
  for (let i = 0; i < rows.length; i += 200) {
    await db.query(`insert into "${t}" (${list}) select ${list} from jsonb_populate_recordset(null::"${t}", $1) ${onConflict}`, [JSON.stringify(rows.slice(i, i + 200))]);
  }
}

/**
 * Replace everything here with a backup. Takes a "restore" backup of what is here first, then puts
 * the backup back in one transaction: it all lands, or nothing changes. Call tidyOwners after.
 */
export async function restore(pool: pg.Pool, file: string): Promise<Record<string, number>> {
  // Read and check the whole file before touching anything.
  let head: { tables: string[] } | null = null; let complete = false;
  for await (const l of readBackup(file)) { if (l.head) head = l.head; if (l.end) complete = true; }
  if (!head || !complete) throw new Error("That backup is incomplete, so Scout did not use it.");
  await backup(pool, "restore");
  const c = await pool.connect();
  const counts: Record<string, number> = {};
  try {
    await c.query("begin");
    const here = await tablesOf(c);
    await c.query(`truncate ${here.map((t) => `"${t}"`).join(", ")} cascade`);
    // A backup from before 0.5 may hold two sign-ins of one One account. The caller joins them
    // (owners.tidyOwners), which puts this rule back.
    await c.query("drop index if exists users_one_user");
    const cols = new Map<string, Set<string>>();
    for (const t of here) cols.set(t, await columnsOf(c, t));
    let batch: Record<string, unknown>[] = []; let table = "";
    const flush = async () => { if (batch.length && cols.has(table)) { await insertRows(c, table, batch, cols.get(table)!); counts[table] = (counts[table] ?? 0) + batch.length; } batch = []; };
    for await (const l of readBackup(file)) {
      if (!l.t || !l.r) continue;
      if (l.t !== table) { await flush(); table = l.t; }
      batch.push(l.r);
      if (batch.length >= 200) await flush();
    }
    await flush();
    if (here.includes("calls")) await c.query("select setval(pg_get_serial_sequence('calls', 'id'), greatest((select max(id) from calls), 1))");
    await c.query("commit");
  } catch (e) {
    await c.query("rollback").catch(() => {});
    throw e;
  } finally { c.release(); }
  return counts;
}

/** The version of Scout that last opened this database, so an update can back up first. */
const VERSION_FILE = resolve(HOME, "version.json");
export function lastVersion(): string | null { try { return JSON.parse(readFileSync(VERSION_FILE, "utf8")).version ?? null; } catch { return null; } }
export function markVersion() { mkdirSync(HOME, { recursive: true }); writeFileSync(VERSION_FILE, JSON.stringify({ version: VERSION })); }
