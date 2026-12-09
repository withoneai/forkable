// Database boot shared by the server and the cli (ported from Rill's server/src/boot.ts):
// external Postgres when a URL is given, else the embedded Postgres in <home>/db with
// our pgvector loaded from <home>/pg-ext through two -c flags. Then migrations and the
// capability check (hybrid or keyword-only).
//
// A second engine, off unless asked for: PGlite (SEARCHABLE_DB=pglite, db/engine.ts, db/pglite.ts,
// docs/PGLITE.md). Nothing below the PGlite branch runs for it: no Postgres process, no pid file,
// no tuned flags, no ensureDatabase, no pgvector build to resolve.

import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { createRequire } from "node:module";
import { totalmem } from "node:os";
import net from "node:net";
import { dirname, relative, resolve } from "node:path";
import { sql } from "drizzle-orm";
import pg from "pg";
import { postgresFlags, resolvePgvector } from "@searchable/pgvector";
import type { Capability } from "../contract.js";
import { retireEmbeddingCache } from "../embed/retire.js";
import { dbEngineFromEnv, DbConfigError, pgliteDirFor, PGLITE_MEMORY, type DbEngine } from "./engine.js";
import { openPglite, PgliteStartError } from "./pglite.js";
import { assertHomeAllowed } from "../home.js";
import { createDb, detectCapability, ensureDatabase, ensureVectorSchema, runMigrations, vectorSchemaOf, type Db } from "./client.js";

type EmbeddedPostgresInstance = { initialise(): Promise<void>; start(): Promise<void>; stop(): Promise<void> };
type EmbeddedPostgresCtor = new (opts: {
  databaseDir: string; user: string; password: string; port: number; persistent: boolean;
  initdbFlags?: string[]; postgresFlags?: string[];
  onLog?: (message: string) => void; onError?: (message: unknown) => void;
}) => EmbeddedPostgresInstance;

export interface BootOptions {
  home: string;                 // ~/.searchable
  pgPort?: number;              // 55441
  databaseUrl?: string | null;  // SEARCHABLE_DATABASE_URL
  forceKeyword?: boolean;       // SEARCHABLE_FORCE_KEYWORD=1
  /** Run inside this scratch schema (demo, tests); created if missing. */
  schema?: string;
  dbName?: string;              // "search"
  log?: (line: string) => void;
  /** "postgres" or "pglite". Not given: SEARCHABLE_DB decides (postgres when unset). */
  engine?: DbEngine;
  /**
   * PGlite's folder, default <home>/pglite; PGLITE_MEMORY ("memory://") keeps nothing. Never read from the
   * environment here: the server and the CLI pass SEARCHABLE_PGLITE_DIR themselves, so a demo or a test
   * with a home of its own can never land in the person's real folder through a variable left in a shell.
   */
  pgliteDir?: string | null;
}

export interface BootedDatabase {
  db: Db;
  url: string;                  // contains the embedded password; mask before printing
  kind: "embedded" | "external" | "pglite";
  dataDir: string | null;
  port: number | null;
  capability: Capability;
  extDir: string | null;
  serverVersion: string;
  startedEmbedded: boolean;
  stop(): Promise<void>;
}

// E-53: the embedded Postgres keeps a fixed user and password, so it listens on 127.0.0.1
// only (never ::1 or the network) and its folder is the person's alone (0700, E-54). Another
// program run by the same person on this computer can still reach it: that is the line.
const PG_USER = "search";
const PG_PASSWORD = "search";

/** A folder only its owner can open (E-54): made 0700, and tightened if it already exists. */
export function ensurePrivateDir(dir: string): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  try { chmodSync(dir, 0o700); } catch { /* not ours to change (a shared folder): leave it */ }
}

function pidRunning(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch { return false; }
}

/**
 * Is `pid` our Postgres for this data dir? After a crash and a reboot the old pid can belong to any
 * program, so a live pid alone proves nothing (E-13, D9). True or false from `ps`; null when `ps`
 * cannot tell (Windows), then the caller asks the server itself.
 */
export function pidIsOurPostgres(pid: number, dataDir: string): boolean | null {
  let cmd: string;
  try { cmd = execFileSync("ps", ["-o", "command=", "-p", String(pid)], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim(); }
  catch (e) { return (e as { status?: number }).status === 1 ? false : null; }
  if (!cmd || !/postgres/.test(cmd)) return false;
  const dirs = new Set([dataDir, resolve(dataDir)]);
  try { dirs.add(realpathSync(dataDir)); } catch { /* gone */ }
  return [...dirs].some((d) => cmd.includes(d));
}

/** postmaster.pid: line 1 pid, line 4 port. A file whose pid is not our Postgres is stale and removed, never signalled. */
export function liveEmbedded(dataDir: string, log: (line: string) => void = () => {}): { pid: number; port: number; verified: boolean } | null {
  const pidFile = resolve(dataDir, "postmaster.pid");
  if (!existsSync(pidFile)) return null;
  const lines = readFileSync(pidFile, "utf8").split("\n").map((l) => l.trim());
  const pid = Number(lines[0]);
  const port = Number(lines[3]);
  if (Number.isInteger(pid) && pid > 0 && pidRunning(pid)) {
    const ours = pidIsOurPostgres(pid, dataDir);
    if (ours !== false) return { pid, port: Number.isInteger(port) && port > 0 ? port : 0, verified: ours === true };
    log(`The embedded Postgres lock file names pid ${pid}, which is now another program. Leaving that program alone and starting fresh.`);
  }
  rmSync(pidFile, { force: true });
  return null;
}

/** The Postgres major this install ships (embedded-postgres "18.4.0-beta.17" is Postgres 18.4). */
export function bundledPgMajor(): number | null {
  try {
    const req = createRequire(import.meta.url);
    // its exports hide package.json: walk up from the entry
    let dir = dirname(req.resolve("embedded-postgres"));
    while (!existsSync(resolve(dir, "package.json")) && dirname(dir) !== dir) dir = dirname(dir);
    const pkg = JSON.parse(readFileSync(resolve(dir, "package.json"), "utf8")) as { name?: string; version?: string };
    if (pkg.name !== "embedded-postgres") return null;
    const m = /^(\d+)\./.exec(pkg.version ?? "");
    return m ? Number(m[1]) : null;
  } catch { return null; }
}

/** The major a data folder was made by (its PG_VERSION file), or null for a new folder. */
export function dataDirPgMajor(dataDir: string): number | null {
  try { const v = Number(readFileSync(resolve(dataDir, "PG_VERSION"), "utf8").trim().split(".")[0]); return Number.isFinite(v) && v > 0 ? v : null; } catch { return null; }
}

/** A plain error about the embedded Postgres, with what to do and its last log lines. */
export class PostgresStartError extends Error {
  constructor(public readonly what: string, public readonly logTail: string[] = []) {
    super(logTail.length ? `${what}\n\nThe last lines Postgres wrote:\n${logTail.map((l) => `  ${l}`).join("\n")}` : what);
    this.name = "PostgresStartError";
  }
}

/** Settings for the embedded Postgres scaled to this computer's memory (E-22). Only for the instance Searchable starts. */
export function tunedFlags(ramBytes = totalmem()): string[] {
  const mb = Math.floor(ramBytes / 1024 / 1024);
  const shared = Math.max(128, Math.min(1024, Math.floor(mb / 8)));
  const maint = mb >= 8192 ? 1024 : 512;
  return ["-c", `shared_buffers=${shared}MB`, "-c", "work_mem=32MB", "-c", `maintenance_work_mem=${maint}MB`, "-c", `effective_cache_size=${Math.max(512, Math.floor(mb / 2))}MB`];
}

/** Words for what the Postgres log says, when we know the cause. */
function explainStartFailure(lines: string[], dataDir: string, port: number): string {
  const all = lines.join("\n");
  if (/lock file .* already exists|another server might be running/i.test(all)) {
    return `Another Postgres is already using ${dataDir}. Is a second copy of Searchable running on this folder? Stop it (or restart the computer), then start Searchable again.`;
  }
  if (/database files are incompatible with server|was initialized by PG_VERSION/i.test(all)) {
    return `The data folder ${dataDir} was made by a different Postgres version than this Searchable ships. See "Your data" in the README to export it or move it aside.`;
  }
  if (/could not bind|Address already in use/i.test(all)) return `Port ${port} is taken by another program. Set SEARCHABLE_PG_PORT to a free port, or stop that program.`;
  if (/No space left on device/i.test(all)) return `The disk is full. Free some space, then start Searchable again.`;
  if (/Permission denied/i.test(all)) return `Searchable cannot write to ${dataDir}. Check that the folder belongs to you.`;
  return `The embedded Postgres in ${dataDir} did not start.`;
}

function portFree(port: number, host = "127.0.0.1"): Promise<boolean> {
  return new Promise((done) => {
    const srv = net.createServer();
    srv.once("error", () => done(false));
    srv.listen(port, host, () => srv.close(() => done(true)));
  });
}

export async function detectFreePort(start: number, host = "127.0.0.1"): Promise<number> {
  for (let p = start; p < start + 200; p++) if (await portFree(p, host)) return p;
  throw new Error(`No free port between ${start} and ${start + 200}`);
}

/** Recreates the dylib links pnpm 10 never made (its postinstall is gated). */
function hydrateEmbeddedSymlinks(log: (line: string) => void): void {
  try {
    const req = createRequire(import.meta.url);
    const platformReq = createRequire(req.resolve("embedded-postgres"));
    const entry = platformReq.resolve(`@embedded-postgres/${process.platform}-${process.arch}`);
    const root = resolve(dirname(entry), "..");
    const listFile = resolve(root, "native", "pg-symlinks.json");
    if (!existsSync(listFile)) return;
    const links = JSON.parse(readFileSync(listFile, "utf8")) as { source: string; target: string }[];
    let made = 0;
    for (const { source, target } of links) {
      const linkAbs = resolve(root, target);
      try { lstatSync(linkAbs); continue; } catch { /* missing */ }
      try { symlinkSync(relative(dirname(linkAbs), resolve(root, source)), linkAbs); made++; } catch { /* read-only */ }
    }
    if (made > 0) log(`Restored ${made} embedded Postgres library links`);
  } catch { /* not an embedded install */ }
}

async function waitGone(pid: number, ms: number): Promise<void> {
  const until = Date.now() + ms;
  while (pidRunning(pid) && Date.now() < until) await new Promise((r) => setTimeout(r, 100));
}

async function serverVersion(db: Db): Promise<string> {
  const r = await db.execute(sql`show server_version`);
  return String((r.rows[0] as { server_version?: string })?.server_version ?? "").split(" ")[0] ?? "";
}

export async function bootDatabase(o: BootOptions): Promise<BootedDatabase> {
  const log = o.log ?? (() => {});
  const dbName = o.dbName ?? "search";

  // an explicit engine wins; else the environment. PGlite with an external database is refused either way.
  const engine: DbEngine = o.engine ?? dbEngineFromEnv(process.env, { databaseUrl: o.databaseUrl ?? null }).engine;
  if (engine === "pglite") {
    if (o.databaseUrl) throw new DbConfigError("SEARCHABLE_DB=pglite and SEARCHABLE_DATABASE_URL are both set. PGlite keeps its data in a folder on this computer, so it cannot use another database. Remove one of the two.");
    return bootPglite(o, pgliteDirFor(o.home, o.pgliteDir), log);
  }

  if (o.databaseUrl) {
    const u = new URL(o.databaseUrl);
    if (u.port === "6543") throw new Error("SEARCHABLE_DATABASE_URL points at a transaction pooler (port 6543). Use the session pooler or a direct connection (port 5432): Searchable needs session settings and advisory locks.");
    let db = createDb(o.databaseUrl, { schema: o.schema });
    await runMigrations(db, { schema: o.schema });
    const capability = await detectCapability(db, { embedded: false, extDir: null, force: o.forceKeyword ? "keyword" : undefined });
    if (capability.mode === "hybrid") {
      const vs = await vectorSchemaOf(db);
      if (vs && vs !== "public" && vs !== o.schema) {
        await db.$client.end();
        db = createDb(o.databaseUrl, { schema: o.schema, extraSearchPath: [vs] });
      }
      await ensureVectorSchema(db, capability);
      await retireEmbeddingCache(db, { log });
    }
    return {
      db, url: o.databaseUrl, kind: "external", dataDir: null, port: null, capability, extDir: null,
      serverVersion: await serverVersion(db), startedEmbedded: false,
      async stop() { await db.$client.end().catch(() => {}); },
    };
  }

  const extDir = o.forceKeyword ? null : resolvePgvector(o.home, log);
  const flags = [...postgresFlags(extDir), "-c", "listen_addresses=127.0.0.1"];
  ensurePrivateDir(o.home);
  const dataDir = resolve(o.home, "db");
  ensurePrivateDir(dataDir);
  const initialised = existsSync(resolve(dataDir, "PG_VERSION"));
  const basePort = o.pgPort ?? 55441;

  // a data folder from another Postgres major cannot open with this one: say so before Postgres does (E-12, E-14)
  const want = bundledPgMajor();
  const have = initialised ? dataDirPgMajor(dataDir) : null;
  if (want && have && want !== have) {
    throw new PostgresStartError(
      `The data folder ${dataDir} was made by Postgres ${have}, and this Searchable ships Postgres ${want}. It cannot open that folder.\n` +
      `Two ways forward:\n` +
      `  1. Keep it: start the Searchable version that made it, run "searchable export" (your sources, settings and people), then come back and import.\n` +
      `  2. Start over: move the folder aside (mv "${dataDir}" "${dataDir}-pg${have}") and start Searchable again. It reads everything again from your connected tools.\n` +
      `See "Your data" in the README.`);
  }

  let port = basePort;
  let instance: EmbeddedPostgresInstance | null = null;
  // a Postgres a crashed Searchable left running, ours by its data folder: this process stops it on a clean exit (E-46)
  let adoptedPid: number | null = null;
  let live = liveEmbedded(dataDir, log);
  if (live && extDir) {
    // A reused server must have been started with our flags, else vector cannot load.
    const probe = createDb(`postgres://${PG_USER}:${PG_PASSWORD}@127.0.0.1:${live.port}/postgres`, 1);
    let ok = false;
    try {
      const r = await probe.execute(sql`show dynamic_library_path`);
      ok = String((r.rows[0] as Record<string, string>).dynamic_library_path ?? "").includes(extDir);
    } catch { /* not ours or not reachable */ }
    await probe.$client.end().catch(() => {});
    if (!ok && !live.verified) {
      // ps could not tell, and the server did not answer as ours: never signal a process we cannot vouch for
      log(`The embedded Postgres lock file names pid ${live.pid}, which does not answer as Searchable's Postgres. Leaving it alone.`);
      throw new PostgresStartError(`The data folder ${dataDir} is locked by process ${live.pid}, and Searchable cannot tell whether it is its own Postgres. Stop that process if it is an old Searchable, or delete ${resolve(dataDir, "postmaster.pid")} if it is not, then start Searchable again.`);
    }
    if (ok || live.verified) adoptedPid = live.pid;
    if (!ok) {
      adoptedPid = null;
      log(`Restarting the embedded Postgres (pid ${live.pid}) so it loads pgvector`);
      try { process.kill(live.pid, "SIGINT"); } catch { /* gone */ }
      await waitGone(live.pid, 15000);
      live = null;
    }
  }
  if (live) {
    if (!extDir && live.verified) adoptedPid = live.pid;
    port = live.port || port;
    log(`Reusing the embedded Postgres already running (pid ${live.pid}, port ${port})`);
  } else {
    port = await detectFreePort(basePort);
    instance = await startEmbedded();
  }

  async function startEmbedded(attempt = 0): Promise<EmbeddedPostgresInstance> {
    hydrateEmbeddedSymlinks(log);
    const EmbeddedPostgres = ((await import("embedded-postgres")) as { default: EmbeddedPostgresCtor }).default;
    // the last lines Postgres wrote, printed when it will not start (E-12: it used to say only "undefined")
    const tail: string[] = [];
    const keep = (m: unknown) => { for (const l of String(m ?? "").split("\n")) { const t = l.trim(); if (t) { tail.push(t); if (tail.length > 40) tail.shift(); } } };
    instance = new EmbeddedPostgres({
      databaseDir: dataDir, user: PG_USER, password: PG_PASSWORD, port, persistent: true,
      initdbFlags: ["--encoding=UTF8", "--locale=C"],
      postgresFlags: [...flags, ...(process.env.SEARCHABLE_PG_TUNE === "0" ? [] : tunedFlags())],
      onLog: keep,
      onError: (m) => { keep(m); const t = String(m); if (/FATAL|PANIC/.test(t)) log(`embedded postgres: ${t.trim()}`); },
    });
    const pg = instance;
    try {
      if (!initialised && attempt === 0) {
        log(`Initialising the embedded Postgres in ${dataDir}`);
        await pg.initialise();
      }
      await pg.start();
      return pg;
    } catch (err) {
      if (err instanceof Error && err.message) keep(err.message);
      const last = tail.slice(-20);
      // another process took the free port between the check and the start: take the next one
      if (attempt < 3 && /could not bind|Address already in use|could not create any TCP\/IP sockets/i.test(last.join("\n"))) {
        await pg.stop().catch(() => {});
        rmSync(resolve(dataDir, "postmaster.pid"), { force: true });
        port = await detectFreePort(port + 1);
        log(`Port taken while starting; trying ${port}`);
        return startEmbedded(attempt + 1);
      }
      throw new PostgresStartError(explainStartFailure(last, dataDir, port), last);
    }
  }

  await ensureDatabase(`postgres://${PG_USER}:${PG_PASSWORD}@127.0.0.1:${port}/postgres`, dbName);
  const url = `postgres://${PG_USER}:${PG_PASSWORD}@127.0.0.1:${port}/${dbName}`;
  const db = createDb(url, { schema: o.schema });
  await runMigrations(db, { schema: o.schema });
  const capability = await detectCapability(db, { embedded: true, extDir, force: o.forceKeyword ? "keyword" : undefined });
  await ensureVectorSchema(db, capability);
  if (capability.mode === "hybrid") await retireEmbeddingCache(db, { log });
  const presence = await holdPresence(url);
  if (adoptedPid) log(`Searchable will stop that Postgres (pid ${adoptedPid}) when it shuts down`);

  return {
    db, url, kind: "embedded", dataDir, port, capability, extDir, serverVersion: await serverVersion(db),
    startedEmbedded: instance !== null,
    async stop() {
      await db.$client.end().catch(() => {});
      await presence?.end().catch(() => {});
      if (!instance && !adoptedPid) return;
      // E-45/E-46: another Searchable on this data still holds its presence lock: leave Postgres running for it
      if (await otherSearchLive(url)) { log("Another Searchable process still uses the embedded Postgres; leaving it running."); return; }
      if (instance) { await instance.stop().catch((err) => log(`Could not stop the embedded Postgres: ${String(err)}`)); return; }
      const still = liveEmbedded(dataDir);
      if (!still || still.pid !== adoptedPid) return;
      try { process.kill(still.pid, "SIGINT"); } catch { return; }
      await waitGone(still.pid, 15000);
    },
  };
}

/**
 * On PGlite the extensions are part of the build that opened the folder, and a missing one fails without
 * a word: migration 0000 makes accent folding a no-op for good and 0010 skips the trigram index. So a start
 * that lacks one stops here, in plain words, instead of running as a lesser Searchable.
 */
export async function assertPgliteSchema(db: Db, capability: Capability, forcedKeyword = false): Promise<void> {
  const [r] = (await db.execute(sql`select
      (select array_agg(extname::text) from pg_extension where extname in ('vector', 'pg_trgm', 'unaccent')) as ext,
      (select prosrc from pg_proc where proname = 'search_unaccent' and pronamespace = current_schema()::regnamespace limit 1) as fold,
      exists (select 1 from pg_indexes where schemaname = current_schema() and indexname = 'items_title_trgm_idx') as trgm_index`)).rows as { ext: string[] | null; fold: string | null; trgm_index: boolean }[];
  const have = new Set(r?.ext ?? []);
  const problems: string[] = [];
  for (const e of ["pg_trgm", "unaccent"]) if (!have.has(e)) problems.push(`the ${e} extension is not installed`);
  if (!forcedKeyword && (!have.has("vector") || capability.mode !== "hybrid")) problems.push("the vector extension did not load, so search by meaning cannot work");
  if (!/unaccent\s*\(/i.test(r?.fold ?? "")) problems.push("accents are not folded (search_unaccent was created without the unaccent extension)");
  if (!r?.trgm_index) problems.push("the title index for near matches (items_title_trgm_idx) is missing");
  if (!problems.length) return;
  throw new PgliteStartError(
    `This PGlite database is not complete: ${problems.join("; ")}.\n` +
    `It was probably first opened by a program that did not load PGlite's vector, pg_trgm and unaccent extensions. ` +
    `Searchable will not run on it as it is, because search would quietly give worse results. ` +
    `Move the folder aside and start again (Searchable reads everything again from your tools), or import an export into a new folder.`);
}

/** PGlite: open the folder (or memory), serve it on loopback, then the same migrations and capability check. */
async function bootPglite(o: BootOptions, dir: string, log: (line: string) => void): Promise<BootedDatabase> {
  const memory = dir === PGLITE_MEMORY;
  if (!memory) {
    // a test must never open the person's own data, whichever variable pointed there
    assertHomeAllowed(dir);
    ensurePrivateDir(o.home);
  }
  const lite = await openPglite({ dir, schema: o.schema ?? null, log });
  let db: Db | null = null;
  try {
    db = createDb(lite.url, { schema: o.schema });
    await runMigrations(db, { schema: o.schema, log: o.schema ? undefined : log });
    const capability = await detectCapability(db, { embedded: false, extDir: null, force: o.forceKeyword ? "keyword" : undefined });
    await assertPgliteSchema(db, capability, !!o.forceKeyword);
    await ensureVectorSchema(db, capability);
    if (capability.mode === "hybrid") await retireEmbeddingCache(db, { log });
    const pool = db;
    return {
      db, url: lite.url, kind: "pglite", dataDir: memory ? null : dir, port: lite.port, capability, extDir: null,
      serverVersion: await serverVersion(db), startedEmbedded: false,
      // closing PGlite is what writes the last of its data to disk: always stop() before the process ends
      async stop() { await pool.$client.end().catch(() => {}); await lite.close(); },
    };
  } catch (e) {
    await db?.$client.end().catch(() => {});
    await lite.close();
    throw e;
  }
}

const PRESENCE_KEY = "search_server_presence";

/** Each Searchable process on an embedded Postgres holds a shared lock for its lifetime, so a stop can tell whether another is still live. */
async function holdPresence(url: string): Promise<pg.Client | null> {
  const c = new pg.Client({ connectionString: url });
  c.on("error", () => { /* Postgres stopped under us */ });
  try {
    await c.connect();
    await c.query("select pg_advisory_lock_shared(hashtext($1))", [PRESENCE_KEY]);
    return c;
  } catch {
    await c.end().catch(() => {});
    return null;
  }
}

/** True when another process still holds the presence lock (this one has let its own go). */
export async function otherSearchLive(url: string): Promise<boolean> {
  const c = new pg.Client({ connectionString: url });
  c.on("error", () => {});
  try {
    await c.connect();
    const r = await c.query("select pg_try_advisory_lock(hashtext($1)) as ok", [PRESENCE_KEY]);
    return !r.rows[0]?.ok;
  } catch {
    return false;
  } finally {
    await c.end().catch(() => {});
  }
}

/** The connection string with its password hidden. */
export function maskDatabaseUrl(url: string): string {
  try {
    const u = new URL(url);
    if (u.password) u.password = "****";
    return u.toString();
  } catch {
    return url.replace(/:\/\/([^:@/]+):([^@/]+)@/, "://$1:****@");
  }
}
