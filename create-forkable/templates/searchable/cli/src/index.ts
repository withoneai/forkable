// `search`, the CLI (SPEC 16.3). `start` and `demo` run in process; everything else
// talks to a running Searchable server's REST API with an OAuth token from `searchable login`.
//
// Exit codes: 0 ok, 1 error, 2 usage, 3 not signed in, 4 server not running.

import { homedir, tmpdir } from "node:os";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { assertHomeAllowed, defaultSearchHome, searchHome } from "@searchable/core/home";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";
import { login, logout, openBrowser } from "./login.js";
import { mcpConfig, MCP_CLIENTS, type McpClient } from "./mcp-config.js";
import { api, CliError, EXIT, fsProblem, home, readToken, serverUrl, setExplicitServer } from "./remote.js";
import { bridge } from "./bridge.js";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

// ---------- args ----------

interface Args { _: string[]; flags: Record<string, string | boolean> }
const VALUE_FLAGS = new Set(["limit", "source", "type", "server", "client", "sort", "query", "as", "offset", "max-chars", "home", "since", "until", "tz", "time", "entity", "item", "upcoming", "from", "with", "container", "status", "amount", "after", "before", "cursor", "as-of"]);
/** Flags that take no value. Anything else is a usage error (exit 2), never a word in the query (A-20). */
const BOOL_FLAGS = new Set(["no-vectors", "json", "exact", "literal", "full", "help", "version", "remove", "sample", "yes", "no-open", "raw", "fail-empty", "newest"]);
function parseArgs(argv: string[]): Args {
  const out: Args = { _: [], flags: {} };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "--") { out._.push(...argv.slice(i + 1)); break; }
    if (a.startsWith("--")) {
      const [k, v] = a.slice(2).split("=", 2) as [string, string | undefined];
      if (!VALUE_FLAGS.has(k) && !BOOL_FLAGS.has(k)) throw new CliError(`Unknown option --${k}. See search --help.`, EXIT.usage);
      if (v !== undefined) out.flags[k] = v;
      else if (VALUE_FLAGS.has(k)) out.flags[k] = argv[++i] ?? "";
      else out.flags[k] = true;
    } else if (a === "-h") out.flags.help = true;
    else out._.push(a);
  }
  return out;
}

// ---------- output ----------


const tty = process.stdout.isTTY && !process.env.NO_COLOR;
const dim = (s: string) => (tty ? `\x1b[2m${s}\x1b[22m` : s);
const bold = (s: string) => (tty ? `\x1b[1m${s}\x1b[22m` : s);
const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s).padEnd(n);
const when = (iso: string | null | undefined) => {
  if (!iso) return "";
  const d = new Date(iso);
  const sameYear = d.getFullYear() === new Date().getFullYear();
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric", ...(sameYear ? {} : { year: "numeric" }) });
};
const say = (s = "") => process.stdout.write(`${s}\n`);

// ---------- time (audit D) ----------

const VERB: Record<string, string> = { sent: "sent", received: "received", starts: "starts", due: "due", closes: "closes", created: "created", edited: "edited", happened: "held" };
/** "sent 12 hours ago", "starts in 5 days", "due in 3 weeks": the kind of time and how far it is. */
function whenCell(x: any): string {
  const w = x?.when;
  if (!w) return when(x?.occurredAt);
  // a record with no date of its own: "first seen 3 days ago", never "created date unknown"
  if (w.guessed) return String(w.human).split(", ")[1] ?? "first seen";
  const rel = String(w.human).split(", ")[0] ?? "";
  const verb = VERB[w.kind] ?? w.kind;
  return w.kind === "starts" && !x.upcoming ? `started ${rel}` : `${verb}${verb ? " " : ""}${rel}`;
}
/** The rest of `when.human` after the relative words: "Thu 3 Dec 02:30 GMT+3". */
const whenAbs = (x: any) => (x?.when ? String(x.when.human).split(", ").slice(x.when.guessed ? 2 : 1).join(", ") : "");
/** The first line of every list: as of when, and any tool that is not current. */
function asOfLine(r: any): void {
  if (!r?.freshnessLine) return;
  const allCurrent = (r.freshness ?? []).every((f: any) => f.state === "current");
  say(allCurrent ? dim(r.freshnessLine) : r.freshnessLine);
}
function timeParams(params: URLSearchParams, a: Args): void {
  for (const k of ["since", "until", "time", "sort"]) if (typeof a.flags[k] === "string") params.set(k, a.flags[k] as string);
  const tz = typeof a.flags.tz === "string" ? a.flags.tz : localZone();
  if (tz) params.set("tz", tz);
}
function rowLine(x: any, i: number): string {
  return `${dim(String(i + 1).padStart(2))}  ${cut(whenCell(x), 22)} ${cut(x.sourceName, 16)} ${cut(x.kind, 8)} ${bold(cut(x.title, 52))} ${dim(whenAbs(x))}${x.stale ? dim(" (may be out of date)") : ""}`;
}
const json = (v: unknown) => say(JSON.stringify(v, null, 2));

const HELP = `searchable, one search box for everything you connect
(search still works as another name for searchable)

In a fork of Searchable, run these from its folder as: pnpm run searchable <command>

Usage
  searchable                     start the app on http://localhost:52289 and open it
  searchable start               same
  searchable demo                the keyless Acme demo, in process (no server)
  searchable export [file] [--no-vectors]   everything Searchable keeps, as one .jsonl.gz file
  searchable import <file>       load an export into a new, empty SEARCHABLE_HOME
  searchable doctor [--json]     check this install and say what to fix
  searchable login [--server URL]    sign in (OAuth in your browser, Sign in with One)
  searchable logout | whoami
  searchable "<query>" [--json] [--limit N] [--offset N] [--exact] [--raw] [--fail-empty]
                     [--sort best|newest|oldest|upcoming] [--since T] [--until T] [--time happened|edited|due] [--tz Zone]
                     [--source gmail] [--type deal] [--from priya] [--with globex.com] [--container deals]
                     [--status contractsent] [--amount ">=50000"] [--group conversation]
                                 T is a date (2026-11-30), a time (ISO) or a word (yesterday, this-week)
                                 plain sentences are read as filters ("emails from priya last week");
                                 --exact searches the words as typed; --fail-empty exits 1 on no results
  searchable timeline "<person, company or words>" [--entity id | --item id] [--limit N] [--upcoming N] [--json]
                                 coming up, then earlier, newest first; --as-of T: what was known then
  searchable changes [--since 1d|2h|90m | --cursor C] [--newest] [--source gmail] [--limit N] [--json]
                                 new, changed and removed things, oldest first, with the cursor to poll with
  searchable story <meetingId|dealId> [--json]   a meeting's prep and follow-ups, or a deal's chain
  searchable history <itemId> [--json]   each tracked field now and before (stage, status, due, ...)
                                 --raw lists every record, not one row per thing
  searchable ask "<question>" [--json] [--query "<narrow to>"]
  searchable review [--json]      records Searchable is not sure are one person (decide in the app)
  searchable open <itemId>
  searchable fetch <itemId> [--json] [--offset N] [--max-chars N]   the full text of one item
  searchable sources [list | sync <id> | pause <id> | resume <id>] [--json]
  searchable profiles [list | export <id> [file] | import <file|url> [--yes] | validate <file>]
  searchable install [claude-code|codex|cursor|claude-desktop] [--sample] [--remove] [--server URL] [--json]
                                 --sample signs the agent in to the Acme sample, no browser
                                 add Searchable to a coding agent (no agent: list them)
  searchable mcp [--server URL] [--as <agent>]   stdio MCP bridge to the running Searchable
  searchable mcp-config [--client claude-code|codex|cursor|vscode|claude-desktop|json] [--server URL]

Queries take operators: source: type: from: to: with: after: before: on: is: lane: status: amount:
is: takes unanswered (mail awaiting your reply), open, overdue, unread, vip, needs-you, waiting, mine,
upcoming, past: searchable "is:unanswered" --since 7d, searchable "is:open type:issue"
Exit codes: 0 ok, 1 error, 2 usage, 3 not signed in, 4 server not running.`;

// ---------- in-process commands ----------

async function demo(): Promise<number> {
  const { bootDatabase, detectCapability, dropSchema, ensureVectorSchema, maskDatabaseUrl, runDemo, runMigrations } = await import("@searchable/core");
  // the demo never touches the person's own Searchable (E-30): its own throwaway folder and Postgres,
  // never ~/.searchable and never a Postgres already running on 55441 (SEARCHABLE_DEMO_HOME keeps one to reuse)
  const external = process.env.SEARCHABLE_DATABASE_URL || null;
  const tmpHome = !external && !process.env.SEARCHABLE_DEMO_HOME ? mkdtempSync(join(tmpdir(), "search-demo-")) : null;
  const home = tmpHome ?? process.env.SEARCHABLE_DEMO_HOME ?? defaultSearchHome();
  assertHomeAllowed(home);
  const schema = "search_demo";
  const quiet: string[] = [];
  let b;
  try {
    b = await bootDatabase({
      home, pgPort: Number(process.env.SEARCHABLE_DEMO_PG_PORT || 55741), databaseUrl: external,
      forceKeyword: process.env.SEARCHABLE_FORCE_KEYWORD === "1", schema, log: (l) => quiet.push(l),
    });
  } catch (e) {
    console.error(`Database: could not start (${(e as Error).message})`);
    for (const l of quiet) console.error(`  ${l}`);
    if (tmpHome) rmSync(tmpHome, { recursive: true, force: true });
    return 1;
  }
  let ok = false;
  try {
    // a fresh scratch schema every run (a crashed run may have left one)
    await dropSchema(b.db, schema);
    await runMigrations(b.db, { schema });
    const cap = await detectCapability(b.db, { embedded: b.kind === "embedded", extDir: b.kind === "embedded" ? b.extDir : null, force: process.env.SEARCHABLE_FORCE_KEYWORD === "1" ? "keyword" : undefined });
    await ensureVectorSchema(b.db, cap);
    b = { ...b, capability: cap };
    const r = await runDemo({
      db: b.db, capability: b.capability, root: ROOT,
      database: { kind: b.kind, version: b.serverVersion, port: b.port },
      forkable: !!process.env.FORKABLE_CREATE, log: (l) => quiet.push(l),
    }, (line) => console.log(line));
    ok = r.ok;
  } catch (e) {
    console.error(`Demo failed: ${(e as Error).stack ?? e}`);
    if (b.kind === "external") console.error(`  database ${maskDatabaseUrl(b.url)}`);
  } finally {
    await dropSchema(b.db, schema).catch(() => {});
    await b.stop();
    if (tmpHome) rmSync(tmpHome, { recursive: true, force: true });
  }
  return ok ? 0 : 1;
}

/** Boots the database of SEARCHABLE_HOME in process (reusing the running embedded Postgres if Searchable is up). */
async function bootHomeDb(quiet: string[]) {
  const { bootDatabase, dbEngineFromEnv } = await import("@searchable/core");
  const home = searchHome();
  // SEARCHABLE_DB=pglite: only one program can have that folder open, so with Searchable running this says so and stops
  const choice = dbEngineFromEnv();
  const b = await bootDatabase({
    engine: choice.engine, pgliteDir: choice.pgliteDir,
    home, pgPort: Number(process.env.SEARCHABLE_PG_PORT || 55441), databaseUrl: process.env.SEARCHABLE_DATABASE_URL || null,
    forceKeyword: process.env.SEARCHABLE_FORCE_KEYWORD === "1", log: (l) => quiet.push(l),
  });
  return { b, home };
}

/** `searchable export [file] [--no-vectors]`: everything Searchable keeps, as one gzip JSON Lines file (E-16). */
async function exportCmd(a: Args): Promise<number> {
  const { exportToFile } = await import("@searchable/core");
  const file = resolve(a._[1] ?? `search-export-${new Date().toISOString().slice(0, 10)}.jsonl.gz`);
  if (existsSync(file) && !a.flags.yes) { console.error(`${file} exists. Pick another name, or add --yes to replace it.`); return EXIT.usage; }
  const quiet: string[] = [];
  let boot;
  try { boot = await bootHomeDb(quiet); } catch (e) { console.error(`Database: could not start.\n${(e as Error).message}`); return 1; }
  try {
    const h = await exportToFile(boot.b.db, file, { version: pkgVersion(), vectors: !a.flags["no-vectors"] });
    const rows = Object.values(h.tables).reduce((n, x) => n + x, 0);
    if (a.flags.json) json({ file, ...h });
    else { say(`Exported ${rows.toLocaleString()} rows from ${boot.home} to ${file}`); say(dim("It holds your indexed mail and messages in plain text. Keep it somewhere private.")); }
    return 0;
  } catch (e) { console.error(`Export failed: ${(e as Error).message}`); return 1; }
  finally { await boot.b.stop(); }
}

/** `searchable import <file>`: into a new, empty SEARCHABLE_HOME. */
async function importCmd(a: Args): Promise<number> {
  const { importData, readExportFile, NotEmpty } = await import("@searchable/core");
  const file = a._[1];
  if (!file) { console.error("Usage: search import <file>  (into an empty folder: set SEARCHABLE_HOME to a new one)"); return EXIT.usage; }
  if (!existsSync(resolve(file))) { console.error(`No file at ${resolve(file)}.`); return 1; }
  const quiet: string[] = [];
  let boot;
  try { boot = await bootHomeDb(quiet); } catch (e) { console.error(`Database: could not start.\n${(e as Error).message}`); return 1; }
  try {
    const r = await importData(boot.b.db, readExportFile(resolve(file)), { log: (l) => quiet.push(l) });
    const rows = Object.values(r.imported).reduce((n, x) => n + x, 0);
    if (a.flags.json) json(r);
    else say(`Imported ${rows.toLocaleString()} rows into ${boot.home}${r.skipped.length ? ` (skipped tables this version does not have: ${r.skipped.join(", ")})` : ""}. Start Searchable to use it.`);
    return 0;
  } catch (e) {
    console.error(e instanceof NotEmpty ? e.message : `Import failed: ${(e as Error).message}. Nothing was imported.`);
    return 1;
  } finally { await boot.b.stop(); }
}

/** `searchable doctor [--json]`: what is wrong with this install and what to do (E-29). Exit 1 when a check fails. */
async function doctorCmd(a: Args): Promise<number> {
  const core = await import("@searchable/core");
  const home = searchHome();
  // which engine this install is set to (SEARCHABLE_DB); a setting that cannot work is the first thing to say
  let choice: import("@searchable/core").DbEngineChoice = { engine: "postgres", pgliteDir: null };
  let badChoice: string | null = null;
  try { choice = core.dbEngineFromEnv(); } catch (e) { badChoice = (e as Error).message; }
  const checks: import("@searchable/core").DoctorCheck[] = [core.nodeCheck(), ...core.homeChecks(home, { engine: choice.engine })];
  if (badChoice) checks.push({ id: "database_setting", label: "Database setting", status: "fail", detail: badChoice, fix: "Fix it in .env or your shell, then start Searchable again." });
  let url: string | null = null;
  try { url = serverUrl(typeof a.flags.server === "string" ? a.flags.server : undefined); } catch { url = null; }
  let server: any = null;
  if (url) {
    try {
      const res = await fetch(`${url}/api/health?deep=1`, { signal: AbortSignal.timeout(8_000), headers: { host: `localhost:${new URL(url).port}` } });
      server = await res.json().catch(() => null);
    } catch { server = null; }
  }
  if (server?.checks) {
    const seen = new Set(checks.map((c) => c.id));
    for (const c of server.checks as import("@searchable/core").DoctorCheck[]) {
      const i = checks.findIndex((x) => x.id === c.id);
      if (i >= 0) checks[i] = c; else if (!seen.has(c.id)) checks.push(c);
    }
  } else {
    checks.push(choice.engine === "pglite" ? core.pgliteCheck(core.pgliteDirFor(home, choice.pgliteDir)) : core.embeddedPostgresCheck(home));
    checks.push({ id: "server", label: "Searchable", status: "info", detail: `Not running${url ? ` at ${url}` : ""}, so the database, sources and sign-in were not checked.`, fix: "Start it with pnpm dev (or search start), then run search doctor again." });
  }
  const r = core.doctorReport(checks);
  if (a.flags.json) { json({ ...r, home, server: url }); return r.ok ? 0 : 1; }
  const mark = { ok: "ok  ", warn: "warn", fail: "FAIL", info: "    " } as const;
  say(bold(`Searchable doctor, ${home}`));
  for (const c of r.checks) {
    say(`${mark[c.status]}  ${c.label}: ${c.detail}`);
    if (c.fix && c.status !== "ok") say(dim(`        ${c.fix}`));
  }
  say(r.ok ? "\nNothing is broken." : "\nSomething needs fixing: see the FAIL lines above.");
  return r.ok ? 0 : 1;
}

function pkgVersion(): string {
  try { return String((JSON.parse(readFileSync(resolve(ROOT, "package.json"), "utf8")) as { version?: string }).version ?? "0.0.0"); } catch { return "0.0.0"; }
}

/** `searchable` / `searchable start`: the server on 52289 (serving ui/dist when built), then the browser. */
async function start(): Promise<number> {
  const { startServer } = await import("@searchable/server");
  let started;
  try {
    started = await startServer();
  } catch (e) {
    console.error(`search: ${(e as Error).message}`);
    return 1;
  }
  const url = started.url;
  if (!process.env.CI && !process.env.SEARCHABLE_NO_OPEN) openBrowser(url);
  console.log(`Open ${url}. Ctrl+C stops Searchable.`);
  await new Promise<void>((done) => {
    const stop = () => { void started!.stop().finally(done); };
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
  });
  return 0;
}

async function validateFile(file: string): Promise<number> {
  const { parsePack, validateProfile, PackError } = await import("@searchable/core");
  let raw: unknown;
  try { raw = JSON.parse(readFileSync(file, "utf8")); } catch (e) { throw new CliError(`Could not read ${file}: ${(e as Error).message}`); }
  let profiles: unknown[];
  try {
    const looksLikePack = !!raw && typeof raw === "object" && "profiles" in (raw as object);
    profiles = looksLikePack ? parsePack(raw, file).profiles : [raw];
  } catch (e) {
    if (e instanceof PackError) { say(`${file}: invalid pack`); for (const i of e.issues) say(`  error  ${i}`); return EXIT.error; }
    throw e;
  }
  let bad = 0;
  for (const p of profiles) {
    const rep = validateProfile(p);
    const id = (p as { id?: string }).id ?? "(profile)";
    const errors = rep.issues.filter((i) => i.level === "error"), warns = rep.issues.filter((i) => i.level === "warn");
    say(`${rep.ok ? "ok   " : "FAIL "} ${id}${errors.length || warns.length ? `  ${errors.length} errors, ${warns.length} warnings` : ""}`);
    for (const i of [...errors, ...warns]) say(`  ${i.level.padEnd(5)}  ${i.check}: ${i.message}`);
    if (!rep.ok) bad++;
  }
  say(dim("Static checks only. Fixture runs are `pnpm --filter @searchable/core test:profiles` in the repo."));
  return bad ? EXIT.error : EXIT.ok;
}

// ---------- remote commands ----------

async function query(q: string, a: Args): Promise<number> {
  const parts = [q];
  const quote = (v: string) => (/\s/.test(v) ? `"${v}"` : v);
  // every filter the MCP search takes is a flag too (A-17): each one becomes its operator
  for (const [flag, op] of [["source", "source"], ["type", "type"], ["from", "from"], ["with", "with"], ["container", "container"], ["status", "status"], ["amount", "amount"], ["after", "after"], ["before", "before"]] as const) {
    const v = a.flags[flag];
    if (typeof v === "string" && v) parts.push(`${op}:${quote(op === "after" || op === "before" ? v.replace(/\s+/g, "-") : v)}`);
  }
  const limit = Math.max(1, Math.min(200, Number(a.flags.limit ?? 20) || 20));
  const params = new URLSearchParams({ q: parts.join(" ").trim(), limit: String(limit) });
  if (typeof a.flags.offset === "string") params.set("offset", a.flags.offset);
  timeParams(params, a);
  // A person typing reads naturally: plain phrases become filters, in this computer's time zone.
  // Bearer callers get understanding only when they ask; a person typing asks, unless --exact.
  const exact = !!(a.flags.exact || a.flags.literal);
  params.set("understand", exact ? "0" : "1");
  // one row per real thing; --raw lists every record (each with its thingId)
  if (a.flags.raw) params.set("consolidate", "0");
  if (a.flags.group === "conversation") params.set("group", "conversation");
  const r = await api("GET", `/search?${params}`);
  if (a.flags.json) { json(r); return 0; }
  asOfLine(r);
  if (r.timeFilter) say(dim(`Time: ${r.timeFilter.phrase ?? ""} read as ${r.timeFilter.since ? `from ${r.timeFilter.since}` : ""}${r.timeFilter.since && r.timeFilter.until ? " " : ""}${r.timeFilter.until ? `until ${r.timeFilter.until}` : ""} (${r.tz})`));
  if (r.timeAnchor) say(r.timeAnchor.state === "resolved" ? dim(r.timeAnchor.note) : `${r.timeAnchor.note}${r.timeAnchor.choices?.length ? ` Add one of: ${r.timeAnchor.choices.map((c: any) => `${c.filter} (${c.title})`).join(", ")}` : ""}`);
  if (r.sort && r.sort !== "best") say(dim(`Order: ${r.sort === "newest" ? "newest first" : r.sort === "oldest" ? "oldest first" : "coming up, soonest first"}`));
  if (r.understood?.length) say(dim(`Understood: ${r.understood.map((u: any) => u.label).join(", ")}. Searched as: ${r.searchedAs}  (--exact to search the words as typed)`));
  for (const sg of r.suggestions ?? []) say(dim(`"${sg.phrase}" could mean ${sg.choices.map((c: any) => `${c.label} (${c.filter})`).join(" or ")}. Add the one you mean to the search.`));
  for (const e of r.parsed?.errors ?? []) say(dim(`note: ${e.message}`));
  // --fail-empty: no results exit 1, so a script can tell (A-22)
  const nextStep = (sg: any) => sg ? say(`${sg.text}${sg.query ? dim(`  search "${sg.query}"`) : ""}`) : undefined;
  if (!r.results.length) { say(`No results for ${parts.join(" ").trim()}.`); nextStep(r.suggestion); return a.flags["fail-empty"] ? EXIT.error : 0; }
  r.results.forEach((x: any, i: number) => {
    say(`${rowLine(x, i)} ${dim(x.id)}`);
    if ((x.members?.length ?? 0) > 1) say(dim(`    also in ${alsoInLine(x)}`));
    else if (x.mergedBecause) say(dim(`    part of ${x.thingId}: ${x.mergedBecause.detail}`));
  });
  const next = Number(params.get("offset") ?? 0) + r.results.length;
  say(dim(`${r.total} match${r.total === 1 ? "" : "es"}, ${r.mode}${r.mode === "keyword" ? " (no pgvector)" : ""}, ${r.ms} ms. Open one: search fetch <id>.${next < r.total ? ` More: --offset ${next}.` : ""}`));
  if (r.embedder && !r.embedder.semantic && (r.embedder.reason === "not_in_grant" || r.embedder.reason === "error")) say(`Search by meaning is off: ${r.embedder.message ?? r.embedder.reason}. Results match your words.`);
  if (r.fallback === "or") say(dim("No item had every word, so these match any of them."));
  // what to try next (A-24); a person's close name is part of it
  if (r.suggestion) nextStep(r.suggestion);
  else if (r.didYouMean) say(dim(`Did you mean ${r.didYouMean.name}?`));
  return 0;
}

/** "Granola, Google Calendar · dana@acme.dev (same calendar invite)": the other records behind a folded row. */
function alsoInLine(x: any): string {
  return (x.members as any[]).filter((m) => m.id !== x.best).map((m) => `${m.sourceName}${m.mergedBecause ? ` (${String(m.mergedBecause.detail).toLowerCase()})` : ""}`).join(", ");
}

/** The review queue, read only: a person decides in the app (G R), never the CLI or an agent. */
async function review(a: Args): Promise<number> {
  const r = await api("GET", "/review?limit=50");
  if (a.flags.json) { json(r); return 0; }
  if (!r.total) { say("Nothing to check. Searchable asks here when it is not sure two records are one person."); return 0; }
  for (const [i, x] of (r.items as any[]).entries()) {
    say(`${dim(String(i + 1).padStart(2))}  ${bold(x.kind === "merge_check" ? "Merged automatically, please check" : `Maybe the same ${x.a.type === "company" ? "company" : "person"}`)}  ${dim(x.reason)}`);
    say(`    ${x.a.name} ${dim(x.a.emails.join(", "))}`);
    say(`    ${x.b.name} ${dim(x.b.emails.join(", "))}`);
  }
  say(dim(`${r.total} waiting. Decide in the app: Review (G R).`));
  return 0;
}

async function ask(question: string, a: Args): Promise<number> {
  const r = await api("POST", "/answer", { q: typeof a.flags.query === "string" ? `${question} ${a.flags.query}` : question });
  if (a.flags.json) { json(r); return 0; }
  say(r.text);
  if (r.citations?.length) {
    say();
    for (const c of r.citations) say(`${dim(`[${c.n}]`)} ${c.title} ${dim(`${c.platform}, ${when(c.occurredAt)}${c.url ? `  ${c.url}` : ""}`)}`);
  }
  if (!r.grounded) say(dim("Not grounded in your items."));
  return 0;
}

async function sources(a: Args): Promise<number> {
  const [, sub = "list", id] = a._;
  if (sub === "list") {
    const tzq = typeof a.flags.tz === "string" ? a.flags.tz : localZone();
    const r = await api("GET", `/sources${tzq ? `?tz=${encodeURIComponent(tzq)}` : ""}`);
    if (a.flags.json) { json(r); return 0; }
    if (!r.sources.length) { say("No sources yet. Open Searchable and connect a tool."); return 0; }
    asOfLine(r);
    const state = new Map<string, string>();
    for (const f of r.freshness ?? []) for (const id of f.sourceIds ?? []) state.set(id, f.state === "current" ? "current" : `${f.state.replace(/_/g, " ")}${f.note ? `: ${f.note}` : ""}`);
    for (const s of r.sources) {
      const h = s.health;
      say(`${cut(`${s.name} ${s.profile.title}`, 34)} ${cut(h.status, 13)} ${String(h.itemCount).padStart(6)} items  ${cut(state.get(s.id) ?? "", 40)} ${dim(s.id)}`);
    }
    if (r.banner) say(`\n${r.banner.text}`);
    else if (r.semantic && !r.semantic.semantic && r.semantic.reason !== "sample" && r.semantic.message) say(`\nSearch by meaning is off: ${r.semantic.message}. Results match your words.`);
    return 0;
  }
  if (!id) throw new CliError(`Usage: search sources ${sub} <sourceId>`, EXIT.usage);
  if (sub === "sync") { const r = await api("POST", `/sources/${encodeURIComponent(id)}/sync`, { full: !!a.flags.full }); say(`Sync started (${r.runId}).`); return 0; }
  if (sub === "pause" || sub === "resume") { await api("PATCH", `/sources/${encodeURIComponent(id)}`, { paused: sub === "pause" }); say(sub === "pause" ? "Paused." : "Resumed."); return 0; }
  throw new CliError(`Unknown: search sources ${sub}`, EXIT.usage);
}

async function profiles(a: Args): Promise<number> {
  const [, sub = "list", arg, file] = a._;
  if (sub === "validate") {
    if (!arg) throw new CliError("Usage: search profiles validate <file>", EXIT.usage);
    return validateFile(arg);
  }
  if (sub === "list") {
    const r = await api("GET", "/profiles");
    if (a.flags.json) { json(r.map(({ json: _j, ...p }: any) => p)); return 0; }
    for (const p of r) say(`${cut(p.slug, 30)} ${cut(p.title, 30)} ${cut(p.origin, 8)} v${String(p.currentVersion).padEnd(3)} ${dim(`${p.verified}  ${p.id}`)}`);
    return 0;
  }
  if (sub === "export") {
    if (!arg) throw new CliError("Usage: search profiles export <profileId> [file]", EXIT.usage);
    const pack = await api("GET", `/profiles/${encodeURIComponent(arg)}/export`);
    const text = `${JSON.stringify(pack, null, 2)}\n`;
    if (file) { writeFileSync(file, text); say(`Wrote ${file}.`); } else process.stdout.write(text);
    return 0;
  }
  if (sub === "import") {
    if (!arg) throw new CliError("Usage: search profiles import <file|url> [--yes]", EXIT.usage);
    const body = /^https:\/\//.test(arg) ? { url: arg } : existsSync(arg) ? { pack: JSON.parse(readFileSync(arg, "utf8")) } : null;
    if (!body) throw new CliError(`${arg} is not a file or an https URL.`, EXIT.usage);
    const prev = await api("POST", "/profiles/import", body);
    say(`${prev.pack.platform}: ${prev.diff.map((d: any) => `${d.profileId} ${d.status}${d.changedSections.length ? ` (${d.changedSections.join(", ")})` : ""}`).join("; ")}`);
    for (const i of prev.report.issues.filter((x: any) => x.level !== "ok")) say(`  ${i.level}  ${i.message}`);
    if (!prev.report.ok) { say("Not imported: fix the errors first."); return EXIT.error; }
    let yes = !!a.flags.yes;
    if (!yes && process.stdin.isTTY) {
      const rl = createInterface({ input: process.stdin, output: process.stdout });
      yes = /^y/i.test(await rl.question("Import? [y/N] "));
      rl.close();
    }
    if (!yes) { say("Not imported (pass --yes to accept)."); return 0; }
    const saved = await api("POST", `/profiles/import/${encodeURIComponent(prev.importId)}/accept`);
    say(`Imported ${saved.map((p: any) => p.slug).join(", ")}.`);
    return 0;
  }
  throw new CliError(`Unknown: search profiles ${sub}`, EXIT.usage);
}

async function whoami(a: Args): Promise<number> {
  const t = readToken();
  if (!t) throw new CliError("Not signed in. Run `pnpm run searchable login` in the Searchable folder.", EXIT.notSignedIn);
  const me = await api("GET", "/me");
  if (a.flags.json) { json({ server: t.server, scopes: t.scopes, user: me.user }); return 0; }
  say(`${me.user?.name ?? "Signed in"}${me.user?.email ? ` <${me.user.email}>` : ""}${me.user?.isSample ? " (Acme sample)" : ""}`);
  say(dim(`${t.server}  ${t.scopes.join(" ")}`));
  return 0;
}

/** `searchable changes --since 1d`: what is new, changed or removed, oldest first, and the cursor to poll with (audit D). */
async function changesCmd(a: Args): Promise<number> {
  const params = new URLSearchParams();
  const tz = typeof a.flags.tz === "string" ? a.flags.tz : localZone();
  if (tz) params.set("tz", tz);
  if (typeof a.flags.cursor === "string") params.set("cursor", a.flags.cursor);
  else if (typeof a.flags.since === "string") params.set("since", sinceArg(a.flags.since));
  if (typeof a.flags.limit === "string") params.set("limit", a.flags.limit);
  if (a.flags.newest && typeof a.flags.cursor !== "string") params.set("order", "newest");
  if (typeof a.flags.source === "string") params.set("source", a.flags.source);
  const r = await api("GET", `/changes?${params}`);
  if (a.flags.json) { json(r); return 0; }
  asOfLine(r);
  if (!r.changes.length) say(dim(`Nothing new since ${r.timeFilter?.since ?? "then"}.`));
  for (const c of r.changes) say(`${cut(c.change === "new" ? "new" : c.change === "deleted" ? "removed" : "changed", 8)} ${cut(String(c.human).split(", ")[0] ?? "", 16)} ${cut(c.item.sourceName, 16)} ${bold(cut(c.summary, 80))}`);
  if (r.total !== undefined) say(dim(`${r.changes.length} of ${r.total}, newest first${r.nextOffset != null ? " (raise --limit for more)" : ""}`));
  say(dim(`Next: searchable changes --cursor ${r.nextCursor}${r.more && r.total === undefined ? "  (more are waiting)" : ""}`));
  return 0;
}
/** "1d", "2h", "30m" to an ISO time; anything else is passed as written. */
function sinceArg(v: string): string {
  const m = /^(\d+)([mhdw])$/.exec(v.trim());
  if (!m) return v;
  const ms = Number(m[1]) * ({ m: 60_000, h: 3_600_000, d: 86_400_000, w: 604_800_000 } as Record<string, number>)[m[2]!]!;
  return new Date(Date.now() - ms).toISOString();
}
/** `searchable history <itemId>`: each tracked field now and before, with when it held. */
async function historyCmd(id: string, a: Args): Promise<number> {
  const tz = typeof a.flags.tz === "string" ? a.flags.tz : localZone();
  const r = await api("GET", `/items/${encodeURIComponent(id)}/history${tz ? `?tz=${encodeURIComponent(tz)}` : ""}`);
  if (a.flags.json) { json(r); return 0; }
  say(bold(r.title));
  if (r.removedAt) say(`Removed at the source ${r.removedAt}`);
  const v = (x: unknown) => (x === null || x === undefined || x === "" ? "none" : typeof x === "object" ? JSON.stringify(x) : String(x));
  for (const f of r.fields) {
    say(`${cut(f.label, 14)} ${v(f.current)}${f.since ? dim(`  since ${f.since}`) : ""}`);
    for (const e of f.values.slice(0, -1).reverse()) say(dim(`${"".padEnd(14)} earlier ${v(e.value)}  ${e.validFrom ?? "?"} to ${e.validTo ?? "?"}`));
  }
  return 0;
}

/** `searchable timeline <person, company or words>`: Coming up, then Earlier (audit D). */
async function timelineCmd(a: Args): Promise<number> {
  const what = a._.slice(1).join(" ").trim();
  const params = new URLSearchParams();
  timeParams(params, a);
  params.delete("sort");
  if (typeof a.flags.limit === "string") params.set("limit", a.flags.limit);
  if (typeof a.flags.upcoming === "string") params.set("upcoming", a.flags.upcoming);
  if (typeof a.flags["as-of"] === "string") params.set("asOf", a.flags["as-of"] as string);
  if (typeof a.flags.entity === "string") params.set("entity", a.flags.entity);
  else if (typeof a.flags.item === "string") params.set("item", a.flags.item);
  else if (what) {
    // a name first: a person or company named so is their timeline, else the words are a search
    const ents = await api("GET", `/entities?${new URLSearchParams({ q: what, limit: "2" })}`);
    const exact = (ents as any[]).find((e) => e.name.toLowerCase() === what.toLowerCase() || e.email?.toLowerCase() === what.toLowerCase()) ?? ((ents as any[]).length === 1 ? (ents as any[])[0] : null);
    if (exact) params.set("entity", exact.id); else { params.set("q", what); params.set("understand", "1"); }
  } else throw new CliError('Usage: search timeline "<person, company or words>" [--entity id | --item id] [--limit N] [--upcoming N] [--json]', EXIT.usage);
  const r = await api("GET", `/timeline?${params}`);
  if (a.flags.json) { json(r); return 0; }
  asOfLine(r);
  say(bold(r.subject.title || what));
  if (r.upcoming.length) {
    say(dim(`Coming up (${r.upcomingTotal})`));
    r.upcoming.forEach((x: any, i: number) => say(rowLine(x, i)));
  }
  say(dim(`Earlier (${r.pastTotal})`));
  if (!r.past.length) say(dim("  nothing yet"));
  r.past.forEach((x: any, i: number) => say(rowLine(x, i)));
  if (r.pastTotal > r.past.length) say(dim(`Newest ${r.past.length} of ${r.pastTotal}. --limit N for more.`));
  return 0;
}

function localZone(): string | undefined {
  try { return Intl.DateTimeFormat().resolvedOptions().timeZone || undefined; } catch { return undefined; }
}

function nonNegative(v: string | boolean | undefined, name: string, d: number): number {
  if (v === undefined) return d;
  const n = Number(v);
  if (typeof v !== "string" || !Number.isInteger(n) || n < 0) throw new CliError(`--${name} takes a whole number, like 0 or 2000.`, EXIT.usage);
  return n;
}

async function fetchItem(id: string, a: Args): Promise<number> {
  const offset = nonNegative(a.flags.offset, "offset", 0);
  const maxChars = a.flags["max-chars"] === undefined ? null : nonNegative(a.flags["max-chars"], "max-chars", 0) || null;
  const d = await api("GET", `/items/${encodeURIComponent(id)}`);
  const full: string = d.body || (d.parts ?? []).map((p: any) => [p.author && `${p.author}${p.at ? `, ${String(p.at).slice(0, 10)}` : ""}:`, p.title, p.text].filter(Boolean).join("\n")).join("\n\n");
  const start = Math.min(offset, full.length);
  const text = maxChars ? full.slice(start, start + maxChars) : full.slice(start);
  const end = start + text.length;
  const truncated = end < full.length;
  if (a.flags.json) {
    json({ id: d.row.id, title: d.row.title, url: d.row.url, text, truncated, offset: start, totalChars: full.length, nextOffset: truncated ? end : null, metadata: { source: d.row.sourceName, kind: d.row.kind, date: d.row.occurredAt, people: (d.row.people ?? []).map((p: any) => p.name), facets: d.row.facets }, properties: d.properties ?? [] });
    return 0;
  }
  say(bold(d.row.title));
  say(dim(`${d.row.sourceName} ${d.row.kind}, ${when(d.row.occurredAt)}${d.row.url ? `  ${d.row.url}` : ""}`));
  for (const p of d.properties ?? []) say(dim(`${p.label}: ${p.value}`));
  say();
  say(text || dim("(no text)"));
  if (start > 0 || truncated) say(dim(`\n[Characters ${start} to ${end} of ${full.length}.${truncated ? ` More: --offset ${end}` : ""}]`));
  return 0;
}

async function install(a: Args): Promise<number> {
  const { AGENT_IDS, agentRows, connectAgent, disconnectAgent } = await import("@searchable/server/agents");
  const ctx = { searchHome: home(), base: serverUrl(typeof a.flags.server === "string" ? a.flags.server : undefined), root: ROOT, waitForLogin: true };
  const id = a._[1];
  if (!id) {
    const rows = agentRows(ctx);
    if (a.flags.json) { json(rows); return 0; }
    for (const r of rows) say(`${cut(r.name, 16)} ${cut(r.found ? "found" : "not found", 10)} ${cut(r.added ? "Searchable added" : "", 13)} ${dim(r.configPath)}`);
    say(dim("Add one: pnpm run searchable install <claude-code|codex|cursor|claude-desktop>"));
    return 0;
  }
  if (!(AGENT_IDS as string[]).includes(id)) throw new CliError(`Pick one of ${AGENT_IDS.join(", ")}.`, EXIT.usage);
  const sample = !!a.flags.sample;
  if (sample && !a.flags.remove) {
    // A-03: signed in to the Acme sample at once, no browser
    (ctx as Record<string, unknown>).issueSignIn = async () => {
      const res = await fetch(`${ctx.base}/api/v1/agents/${id}/sample-sign-in`, { method: "POST" }).catch(() => null);
      if (!res) throw new CliError(`Searchable is not running at ${ctx.base}. Start it with pnpm dev, then try again.`, EXIT.notRunning);
      const body = await res.json() as Record<string, unknown>;
      if (!res.ok) throw new CliError(String((body.error as { message?: string } | undefined)?.message ?? `HTTP ${res.status}`));
      return body;
    };
  }
  let r;
  try {
    r = a.flags.remove ? await disconnectAgent(id as never, ctx) : await connectAgent(id as never, ctx);
  } catch (e) {
    const code = (e as { code?: string }).code;
    throw new CliError((e as Error).message, code === "not_found" || code === "home_refused" ? EXIT.usage : EXIT.error);
  }
  if (a.flags.json) { json(r); return 0; }
  say(r.message);
  if (sample && !a.flags.remove) say("Signed in to the Acme sample (made-up data). Sign in with your own account later from Searchable, Agents.");
  if (r.backup) say(dim(`Backup of the old file: ${r.backup}`));
  return 0;
}

// ---------- main ----------

async function main(argv: string[]): Promise<number> {
  const a = parseArgs(argv);
  const cmd = a._[0];
  if (a.flags.help || cmd === "help") { say(HELP); return 0; }
  // --home works on every command (install, mcp, export, ...); before, install ignored it and wrote to ~/.searchable
  if (a.flags.home !== undefined) {
    if (typeof a.flags.home !== "string" || !a.flags.home) throw new CliError("--home needs a folder: search <command> --home /path/to/search-home", EXIT.usage);
    process.env.SEARCHABLE_HOME = resolve(a.flags.home);
  }
  // --server is checked up front for every command, so a typo never falls back to another server.
  if (a.flags.server !== undefined) setExplicitServer(serverUrl(typeof a.flags.server === "string" ? a.flags.server : ""));
  if (a.flags.version) { say(JSON.parse(readFileSync(resolve(ROOT, "cli", "package.json"), "utf8")).version); return 0; }
  if (cmd === undefined || cmd === "start") return start();
  if (cmd === "demo") return demo();
  if (cmd === "export") return exportCmd(a);
  if (cmd === "import") return importCmd(a);
  if (cmd === "doctor") return doctorCmd(a);
  if (cmd === "login") {
    const server = serverUrl(typeof a.flags.server === "string" ? a.flags.server : undefined);
    const t = await login({ server, open: !a.flags["no-open"], log: (l) => say(l) });
    const me = await api("GET", "/me");
    say(`Signed in as ${me.user?.name ?? me.user?.email ?? "you"}${me.user?.isSample ? " (Acme sample)" : ""} on ${t.server}.`);
    return 0;
  }
  if (cmd === "logout") { say(await logout()); return 0; }
  if (cmd === "whoami") return whoami(a);
  if (cmd === "mcp-config") {
    const client = (typeof a.flags.client === "string" ? a.flags.client : "claude-code") as McpClient;
    if (!MCP_CLIENTS.includes(client)) throw new CliError(`--client is one of ${MCP_CLIENTS.join(", ")}`, EXIT.usage);
    say(mcpConfig(client, serverUrl(typeof a.flags.server === "string" ? a.flags.server : undefined), { node: process.execPath, bin: resolve(ROOT, "cli", "bin", "searchable.mjs") }));
    return 0;
  }
  if (cmd === "mcp") {
    const as = typeof a.flags.as === "string" ? a.flags.as : null;
    const names: Record<string, string> = { "claude-code": "Searchable for Claude Code", cursor: "Searchable for Cursor", "claude-desktop": "Searchable for Claude Desktop", codex: "Searchable for Codex" };
    if (typeof a.flags.home === "string") process.env.SEARCHABLE_HOME = a.flags.home;
    return bridge({ server: serverUrl(typeof a.flags.server === "string" ? a.flags.server : undefined), as, clientName: as ? names[as] ?? `Searchable for ${as}` : undefined, home: typeof a.flags.home === "string" ? a.flags.home : null });
  }
  if (cmd === "install") return install(a);
  if (cmd === "fetch") {
    const id = a._[1];
    if (!id) throw new CliError("Usage: search fetch <itemId> [--json]", EXIT.usage);
    return fetchItem(id, a);
  }
  if (cmd === "review") return review(a);
  if (cmd === "ask") {
    const q = a._.slice(1).join(" ").trim();
    if (!q) throw new CliError('Usage: search ask "<question>"', EXIT.usage);
    return ask(q, a);
  }
  if (cmd === "open") {
    const id = a._[1];
    if (!id) throw new CliError("Usage: search open <itemId>", EXIT.usage);
    const d = await api("GET", `/items/${encodeURIComponent(id)}`);
    if (!d.row.url) throw new CliError("That item has no link.");
    openBrowser(d.row.url);
    say(d.row.url);
    return 0;
  }
  if (cmd === "sources") return sources(a);
  if (cmd === "timeline") return timelineCmd(a);
  if (cmd === "changes") return changesCmd(a);
  if (cmd === "story") {
    const id = a._[1];
    if (!id) throw new CliError("Usage: search story <meetingId> [--json]", EXIT.usage);
    const tz = typeof a.flags.tz === "string" ? a.flags.tz : localZone();
    const r = await api("GET", `/items/${encodeURIComponent(id)}/story${tz ? `?tz=${encodeURIComponent(tz)}` : ""}`);
    if (a.flags.json) { json(r); return 0; }
    asOfLine(r);
    const line = (x: any, i: number) => say(`${rowLine(x, i)}${x.relation?.basis === "probably" ? dim("  (probably)") : x.relation?.basis === "judged" ? dim("  (checked)") : ""}`);
    if (r.kind === "deal") {
      say(bold(`Deal  ${r.subject.title}  ${r.subject.when.human}`));
      for (const st of r.steps ?? []) say(`${cut(String(st.human).split(", ")[0] ?? "", 18)} ${st.text}${st.row ? dim(`  ${st.row.sourceName}`) : ""}`);
      return 0;
    }
    say(dim(`Before (${r.before.length})`)); r.before.forEach(line);
    say(bold(`Meeting  ${r.subject.title}  ${r.subject.when.human}`));
    say(dim(`After (${r.after.length})`)); r.after.forEach(line);
    return 0;
  }
  if (cmd === "history") {
    const id = a._[1];
    if (!id) throw new CliError("Usage: search history <itemId> [--json]", EXIT.usage);
    return historyCmd(id, a);
  }
  if (cmd === "profiles") return profiles(a);
  const q = (cmd === "query" ? a._.slice(1) : a._).join(" ").trim();
  // filters alone are a query too (search "" --type deal --amount ">=50000")
  const filtered = ["source", "type", "from", "with", "container", "status", "amount", "after", "before", "since", "until"].some((k) => typeof a.flags[k] === "string");
  if (!q && !filtered) throw new CliError('Usage: search "<query>" (or filters alone, like --type deal)', EXIT.usage);
  return query(q, a);
}

try {
  process.exitCode = await main(process.argv.slice(2));
} catch (e) {
  if (e instanceof CliError) {
    console.error(`search: ${e.message}`);
    process.exitCode = e.exit;
  } else if ((e as { code?: string }).code === "home_refused") {
    // a test, or a run with a test agent home, reached the person's real ~/.searchable: refused, nothing written
    console.error(`search: ${(e as Error).message}`);
    process.exitCode = EXIT.usage;
  } else {
    // a file Searchable could not write (a read-only or someone else's folder): plain words, no stack
    const plain = fsProblem(e, (e as NodeJS.ErrnoException).path ?? home());
    console.error(`search: ${plain ? plain.message : (e as Error).stack ?? e}`);
    process.exitCode = EXIT.error;
  }
}
// Every command is finished here (start returns after Ctrl+C), so leftover handles never keep the process up.
process.exit(process.exitCode ?? 0);
