// Opens PGlite (Postgres compiled to WASM, running inside this process) and serves it to
// node-postgres through db/pglite-wire.ts. See docs/PGLITE.md.
//
// One process per folder. PGlite itself does not refuse a second process on a folder that is open
// (scripts/pglite-spike/03-gate.ts), and two would corrupt it, so a lock file beside the folder
// (<dir>.lock: pid, when that process started, the port) says who has it. A lock whose process is
// gone, or whose pid now belongs to a process started at another time, is stale and replaced.

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, chmodSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { totalmem } from "node:os";
import { dirname } from "node:path";
import type { PGlite } from "@electric-sql/pglite";
import { PGLITE_MEMORY, registerPglite, unregisterPglite } from "./engine.js";
import { forgetLocalLocks } from "./locks.js";
import { startWireServer, type WireServer } from "./pglite-wire.js";

/** Thrown when PGlite cannot open: the folder is in use, or it will not start. Plain words, with what to do. */
export class PgliteStartError extends Error {
  constructor(message: string) { super(message); this.name = "PgliteStartError"; }
}

export interface OpenPglite {
  dir: string;                  // the folder, or PGLITE_MEMORY
  url: string;                  // postgres://search:search@127.0.0.1:<port>/search (loopback only)
  port: number;
  schema: string | null;
  /** True when this call created the instance (false: it joined one already open in this process). */
  first: boolean;
  /** Closes this user's hold; the last one stops the server, closes PGlite (which writes everything to disk) and removes the lock file. */
  close(): Promise<void>;
}

interface Instance { lite: PGlite; wire: WireServer; dir: string; schema: string | null; refs: number; closing: Promise<void> | null }
const open = new Map<string, Instance>();   // by folder; memory instances are never shared
const opening = new Map<string, Promise<Instance>>();

const quote = (s: string) => `"${s.replace(/"/g, "")}"`;

function pidRunning(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === "EPERM"; }
}
/** When a process started, as `ps` prints it; null when ps cannot say (Windows). */
function startedAt(pid: number): string | null {
  try { return execFileSync("ps", ["-o", "lstart=", "-p", String(pid)], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim() || null; }
  catch { return null; }
}

export const pgliteLockFile = (dir: string) => `${dir}.lock`;

export interface PgliteLock { pid: number; started: string | null; port: number | null; at: string }

/** The process that has this PGlite folder open right now, or null. Never removes anything. */
export function pgliteHolder(dir: string): PgliteLock | null {
  let l: PgliteLock;
  try { l = JSON.parse(readFileSync(pgliteLockFile(dir), "utf8")) as PgliteLock; } catch { return null; }
  if (!Number.isInteger(l.pid) || l.pid <= 0 || !pidRunning(l.pid)) return null;
  const now = startedAt(l.pid);
  // the pid was reused by another program since (a crash, then a reboot)
  if (l.started && now && l.started !== now) return null;
  return l;
}

function takeLock(dir: string): void {
  const file = pgliteLockFile(dir);
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      writeFileSync(file, JSON.stringify({ pid: process.pid, started: startedAt(process.pid), port: null, at: new Date().toISOString() } satisfies PgliteLock), { flag: "wx", mode: 0o600 });
      return;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw new PgliteStartError(`Searchable cannot write to ${dirname(file)}. Check that the folder belongs to you.`);
    }
    const holder = pgliteHolder(dir);
    if (holder && holder.pid !== process.pid) {
      throw new PgliteStartError(
        `Another Searchable (process ${holder.pid}) has the database in ${dir} open. PGlite lets one program use its folder at a time.\n` +
        `Use that Searchable (its app, API or MCP), or stop it and run this again.`);
    }
    rmSync(file, { force: true });   // stale: its process is gone
  }
  throw new PgliteStartError(`Searchable could not take the lock file ${file}. Delete it if no Searchable is running, then start again.`);
}

function dropLock(dir: string): void {
  try {
    const l = JSON.parse(readFileSync(pgliteLockFile(dir), "utf8")) as PgliteLock;
    if (l.pid === process.pid) rmSync(pgliteLockFile(dir), { force: true });
  } catch { /* gone */ }
}

// a process that exits without stop() (a crash, process.exit in a script) still leaves no lock behind
let exitHook = false;
function hookExit(): void {
  if (exitHook) return;
  exitHook = true;
  process.on("exit", () => { for (const dir of open.keys()) dropLock(dir); });
}

/**
 * Server settings given to PGlite on every open (its own defaults: maintenance_work_mem 64MB, work_mem 4MB,
 * TimeZone UTC). The embedded Postgres gets the same kind of thing from tunedFlags() in boot.ts.
 * - maintenance_work_mem: an HNSW rebuild of 20,000 vectors took 96 s at 64MB and 22 s at 1GB in the audit.
 *   PGlite is a 32-bit build, so it is 1GB at most, and 512MB on a computer with under 8 GB.
 * - work_mem 32MB, as tunedFlags(). shared_buffers is left alone: 512MB bought nothing and cost 500 MB of memory.
 * - timezone: the computer's zone, which is what the embedded Postgres takes by itself. One query buckets by
 *   month in the server's zone (consolidate/people.ts), so both engines now agree on it.
 * - max_wal_size 256MB: the write-ahead log otherwise keeps up to 1 GB on disk beside a much smaller database.
 */
export function pgliteSettings(ramBytes = totalmem()): string[] {
  const zone = (() => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"; } catch { return "UTC"; } })();
  return [
    `maintenance_work_mem = ${ramBytes >= 8 * 1024 ** 3 ? "1GB" : "512MB"}`,
    "work_mem = 32MB",
    `timezone = '${zone.replace(/[^A-Za-z0-9_+\-/]/g, "")}'`,
    "max_wal_size = 256MB",
  ];
}

async function create(dir: string, schema: string | null, log: (l: string) => void): Promise<Instance> {
  const memory = dir === PGLITE_MEMORY;
  if (!memory) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    try { chmodSync(dir, 0o700); } catch { /* not ours to change */ }
    takeLock(dir);
    hookExit();
  }
  let lite: PGlite | null = null;
  try {
    const [{ PGlite }, { vector }, { pg_trgm }, { unaccent }] = await Promise.all([
      import("@electric-sql/pglite"), import("@electric-sql/pglite-pgvector"),
      import("@electric-sql/pglite/contrib/pg_trgm"), import("@electric-sql/pglite/contrib/unaccent"),
    ]);
    const fresh = memory || !existsSync(`${dir}/PG_VERSION`);
    if (fresh && !memory) log(`Initialising PGlite in ${dir}`);
    // all three extensions on EVERY open: they are part of the schema. A folder made without them has an
    // accent-sensitive index for good, and one made with them fails every insert when opened without.
    lite = await PGlite.create({ ...(memory ? {} : { dataDir: dir }), extensions: { vector, pg_trgm, unaccent }, postgresqlconf: pgliteSettings() });
    // one session for everyone: its search_path is set here, once (a connection's startup options are ignored)
    if (schema) await lite.exec(`create schema if not exists ${quote(schema)}; set search_path to ${quote(schema)}, public`);
    const stallFailMs = Number(process.env.SEARCHABLE_PGLITE_STALL_FAIL_MS ?? 0) || 0;
    const wire = await startWireServer(lite, { host: "127.0.0.1", port: 0, log, stallFailMs });
    if (!memory) {
      const l = JSON.parse(readFileSync(pgliteLockFile(dir), "utf8")) as PgliteLock;
      writeFileSync(pgliteLockFile(dir), JSON.stringify({ ...l, port: wire.port }), { mode: 0o600 });
    }
    registerPglite({ dir, host: wire.host, port: wire.port, schema });
    return { lite, wire, dir, schema, refs: 0, closing: null };
  } catch (e) {
    await lite?.close().catch(() => {});
    if (!memory) dropLock(dir);
    if (e instanceof PgliteStartError) throw e;
    throw new PgliteStartError(`PGlite did not start${memory ? "" : ` in ${dir}`}: ${String((e as Error)?.message ?? e)}`);
  }
}

export async function openPglite(o: { dir: string; schema?: string | null; log?: (l: string) => void }): Promise<OpenPglite> {
  const log = o.log ?? (() => {});
  const schema = o.schema ?? null;
  const memory = o.dir === PGLITE_MEMORY;
  let inst: Instance, first = false;
  const had = memory ? undefined : open.get(o.dir) ?? (await opening.get(o.dir));
  if (had?.closing) await had.closing;
  const shared = memory ? undefined : open.get(o.dir);
  if (shared) {
    if (shared.schema !== schema) {
      throw new PgliteStartError(`PGlite in ${o.dir} is already open in this process${shared.schema ? ` in schema "${shared.schema}"` : ""}. It has one session, so one process uses one schema at a time.`);
    }
    inst = shared;
  } else {
    const p = create(o.dir, schema, log);
    if (!memory) opening.set(o.dir, p);
    try { inst = await p; } finally { opening.delete(o.dir); }
    if (!memory) open.set(o.dir, inst);
    first = true;
  }
  inst.refs++;
  let closed = false;
  return {
    dir: inst.dir, port: inst.wire.port, schema, first,
    url: `postgres://search:search@127.0.0.1:${inst.wire.port}/search`,
    async close() {
      if (closed) return;
      closed = true;
      if (--inst.refs > 0) return;
      inst.closing = (async () => {
        if (!memory) open.delete(inst.dir);
        unregisterPglite(inst.wire.port);
        forgetLocalLocks(inst.wire.port);
        await inst.wire.stop().catch(() => {});
        await inst.lite.close().catch((e) => log(`PGlite did not close cleanly: ${String((e as Error)?.message ?? e)}`));
        if (!memory) dropLock(inst.dir);
      })();
      await inst.closing;
    },
  };
}
