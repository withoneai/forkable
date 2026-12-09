// `searchable doctor` and `GET /api/health?deep=1` (E-29, D22, E-60): one list of checks, each with
// what is wrong and what to do. Pure helpers here; the server adds what only it knows (Connect,
// sources, the embedder) and the CLI adds what it can see without a server.

import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { sql } from "drizzle-orm";
import type { Db } from "./db/client.js";
import { localMigrationsFolder, migrationsFolder } from "./db/client.js";
import { bundledPgMajor, dataDirPgMajor, liveEmbedded } from "./db/boot.js";
import { readMigrations } from "./db/migrate.js";
import { pgliteFor, type DbEngine } from "./db/engine.js";
import { pgliteHolder } from "./db/pglite.js";

export type CheckStatus = "ok" | "warn" | "fail" | "info";
export interface DoctorCheck { id: string; label: string; status: CheckStatus; detail: string; fix?: string }
export interface DoctorReport { ok: boolean; at: string; checks: DoctorCheck[] }

export function report(checks: DoctorCheck[]): DoctorReport {
  return { ok: !checks.some((c) => c.status === "fail"), at: new Date().toISOString(), checks };
}

// ---------- Node ----------

/** Searchable itself runs on Node 22.12 or newer; the One CLI (`pnpm connect`) needs ^22.23.4, ^24.22.1 or >=26.12.1 (E-60). */
export const NODE_FOR_SEARCH = "22.12.0";
export const NODE_FOR_ONE_CLI = "^22.23.4 || ^24.22.1 || >=26.12.1";

const parse = (v: string) => v.replace(/^v/, "").split(".").map((x) => parseInt(x, 10) || 0) as [number, number, number];
const gte = (a: number[], b: number[]) => { for (let i = 0; i < 3; i++) { if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0); } return true; };

export function oneCliNodeOk(version: string): boolean {
  const v = parse(version);
  if (v[0] === 22) return gte(v, [22, 23, 4]);
  if (v[0] === 24) return gte(v, [24, 22, 1]);
  if (v[0] === 25) return false;
  return v[0] >= 26 ? gte(v, [26, 12, 1]) : false;
}

export function nodeCheck(version = process.version): DoctorCheck {
  const v = parse(version);
  if (!gte(v, parse(NODE_FOR_SEARCH))) return { id: "node", label: "Node", status: "fail", detail: `Node ${version} is older than Searchable needs (${NODE_FOR_SEARCH} or newer).`, fix: "Install Node 22.23.4 or newer (nodejs.org, or nvm install 22)." };
  if (!oneCliNodeOk(version)) return { id: "node", label: "Node", status: "warn", detail: `Node ${version} runs Searchable, but the One CLI that pnpm connect uses needs ${NODE_FOR_ONE_CLI}.`, fix: "Install Node 22.23.4 or newer before running pnpm connect." };
  return { id: "node", label: "Node", status: "ok", detail: `Node ${version}` };
}

// ---------- the data folder ----------

/** Bytes under `dir` (du when present, else a walk). */
export function diskUse(dir: string): number | null {
  if (!existsSync(dir)) return null;
  try { return Number(execFileSync("du", ["-sk", dir], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).split(/\s+/)[0]) * 1024; }
  catch {
    let n = 0;
    const walk = (d: string) => { for (const e of readdirSync(d, { withFileTypes: true })) { const p = join(d, e.name); try { if (e.isDirectory()) walk(p); else n += statSync(p).size; } catch { /* gone */ } } };
    try { walk(dir); return n; } catch { return null; }
  }
}

export function fmtBytes(n: number | null): string {
  if (n === null) return "unknown";
  const u = ["bytes", "KB", "MB", "GB", "TB"];
  let i = 0, x = n;
  while (x >= 1024 && i < u.length - 1) { x /= 1024; i++; }
  return `${x >= 10 || i === 0 ? Math.round(x) : x.toFixed(1)} ${u[i]}`;
}

export function homeChecks(home: string, o: { engine?: DbEngine } = {}): DoctorCheck[] {
  const out: DoctorCheck[] = [];
  const dataDir = resolve(home, "db");
  const used = diskUse(home);
  out.push({ id: "disk", label: "Data folder", status: "info", detail: `${home} uses ${fmtBytes(used)}.` });
  // the Postgres folder is not in use on PGlite: an old one beside it is no problem
  if (o.engine === "pglite") return out;
  const have = dataDirPgMajor(dataDir), want = bundledPgMajor();
  if (have && want && have !== want) out.push({ id: "pg_major", label: "Database version", status: "fail", detail: `The data folder was made by Postgres ${have}; this Searchable ships Postgres ${want}.`, fix: `Export with the Searchable version that made it, or move ${dataDir} aside and start again (README, Your data).` });
  return out;
}

const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };

/** Another live Searchable server process on this home (E-29, E-45). */
export function otherServerOnHome(home: string): { pid: number; url: string | null } | null {
  try {
    const s = JSON.parse(readFileSync(resolve(home, "server.json"), "utf8")) as { pid?: number; url?: string };
    if (!s.pid || s.pid === process.pid || !alive(s.pid)) return null;
    let cmd = "";
    try { cmd = execFileSync("ps", ["-o", "command=", "-p", String(s.pid)], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }); } catch { return null; }
    return /node|tsx|search/.test(cmd) ? { pid: s.pid, url: s.url ?? null } : null;
  } catch { return null; }
}

export function embeddedPostgresCheck(home: string): DoctorCheck {
  const live = liveEmbedded(resolve(home, "db"));
  return live ? { id: "postgres", label: "Embedded Postgres", status: "ok", detail: `running (pid ${live.pid}, port ${live.port})` } : { id: "postgres", label: "Embedded Postgres", status: "info", detail: "not running; Searchable starts it" };
}

/** PGlite's folder: open in which process, or closed. `dir` null is the in-memory mode. */
export function pgliteCheck(dir: string | null): DoctorCheck {
  if (!dir) return { id: "postgres", label: "PGlite", status: "info", detail: "in memory; nothing is kept when Searchable stops" };
  const h = pgliteHolder(dir);
  return h
    ? { id: "postgres", label: "PGlite", status: "ok", detail: `open in ${h.pid === process.pid ? "this Searchable" : `Searchable (pid ${h.pid})`}, ${dir}` }
    : { id: "postgres", label: "PGlite", status: "info", detail: `not open (${dir}); Searchable opens it when it starts` };
}

// ---------- the database ----------

export async function databaseChecks(db: Db, o: { schema?: string } = {}): Promise<DoctorCheck[]> {
  const out: DoctorCheck[] = [];
  try {
    const r = await db.execute(sql`select current_setting('server_version') as v`);
    out.push({ id: "database", label: "Database", status: "ok", detail: `${pgliteFor(db) ? "PGlite, Postgres" : "Postgres"} ${String((r.rows[0] as { v: string }).v).split(" ")[0]} answers.` });
  } catch (e) {
    out.push({ id: "database", label: "Database", status: "fail", detail: `The database does not answer: ${(e as Error).message}`, fix: "Restart Searchable. If it keeps failing, run search doctor and read the Postgres lines it prints." });
    return out;
  }
  try {
    const [v] = (await db.execute(sql`select (select extversion from pg_extension where extname = 'vector') as installed, (select default_version from pg_available_extensions where name = 'vector') as available`)).rows as { installed: string | null; available: string | null }[];
    out.push(v?.installed
      ? { id: "pgvector", label: "Search by meaning in the database", status: "ok", detail: `pgvector ${v.installed}${v.available && v.available !== v.installed ? ` (${v.available} is shipped; it updates on the next start)` : ""}` }
      : { id: "pgvector", label: "Search by meaning in the database", status: "warn", detail: "pgvector is not installed, so Searchable matches words only.", fix: v?.available ? "Restart Searchable; it creates the extension." : "Use the embedded database, or run create extension vector on yours." });
  } catch { /* keyword */ }
  const book = o.schema ?? "drizzle";
  for (const [kind, folder, table] of [["core", migrationsFolder, "__drizzle_migrations"], ["local", localMigrationsFolder, "__search_local_migrations"]] as const) {
    const files = readMigrations(folder);
    if (!files.length) continue;
    let rows: { hash: string; created_at: string | null }[] = [];
    try { rows = (await db.$client.query<{ hash: string; created_at: string | null }>(`select hash, created_at from "${book}"."${table}"`)).rows; } catch { /* none yet */ }
    const hashes = new Set(rows.map((x) => x.hash)), dates = new Set(rows.map((x) => Number(x.created_at)));
    const pending = files.filter((m) => !hashes.has(m.hash) && !dates.has(m.when)).map((m) => m.tag);
    out.push(pending.length
      ? { id: `migrations_${kind}`, label: kind === "core" ? "Database updates" : "This fork's database updates", status: "fail", detail: `Not applied: ${pending.join(", ")}.`, fix: "Restart Searchable; it applies them at start and says which one fails, if any." }
      : { id: `migrations_${kind}`, label: kind === "core" ? "Database updates" : "This fork's database updates", status: "ok", detail: `${files.length} applied` });
  }
  return out;
}
