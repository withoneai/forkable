// The person's real Searchable home (~/.searchable) must come out of every test run as it went in.
// Plain Node, no dependencies, so the TypeScript test guard (test-guard.ts) and the UI's .mjs
// smokes share it. watchRealHome() sets SEARCHABLE_SMOKE=1 (children inherit it, and core's
// assertHomeAllowed then refuses the real home), notes what is in ~/.searchable, and on exit fails
// the run loudly, naming each path that appeared or changed. It never deletes anything there:
// that folder holds the person's own data, so a person decides.
//
// Watched: every top-level name, and the files Searchable's own runs write outside the database
// (agents.json, agents/, cli-token.json, backups/, connect.*). The database (db/), its logs and
// the running server's server.json change on their own while the person's Searchable runs, so only
// their presence is compared.

import { existsSync, readdirSync, statSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { join, resolve } from "node:path";

/** <the account's home>/.search, whatever $HOME says. */
export function realSearchHome() {
  let h;
  try { h = userInfo().homedir; } catch { h = ""; }
  const base = h || homedir();
  const next = resolve(base, ".searchable"), old = resolve(base, ".search");
  return !existsSync(next) && existsSync(old) ? old : next;
}

const LIVE = new Set(["db", "pglite", "pglite.lock", "logs", "pg-ext", "server.json"]);

function walk(dir, rel, out) {
  let names;
  try { names = readdirSync(dir); } catch { return; }
  for (const n of names) {
    const p = join(dir, n), r = rel ? `${rel}/${n}` : n;
    let st;
    try { st = statSync(p); } catch { continue; }
    if (!rel && LIVE.has(n)) { out.set(r, "present"); continue; }
    if (st.isDirectory()) { out.set(`${r}/`, "dir"); walk(p, r, out); }
    else out.set(r, `${st.size}:${st.mtimeMs}`);
  }
}

/** What is in the real home now: path -> size and time (or "present" for the live parts). */
export function snapshotRealHome(home = realSearchHome()) {
  const out = new Map();
  if (existsSync(home)) walk(home, "", out);
  return out;
}

/** Paths that appeared, changed or went away between two snapshots. */
export function diffRealHome(before, after) {
  const changed = [];
  for (const [k, v] of after) if (before.get(k) !== v) changed.push(before.has(k) ? `changed ${k}` : `new ${k}`);
  for (const k of before.keys()) if (!after.has(k)) changed.push(`gone ${k}`);
  return changed;
}

let watching = false;

/** Start watching for this process. Safe to call twice. Returns a check() that lists what changed so far. */
export function watchRealHome(label = "this run") {
  process.env.SEARCHABLE_SMOKE = "1";
  const home = realSearchHome();
  const before = snapshotRealHome(home);
  const check = () => diffRealHome(before, snapshotRealHome(home));
  if (watching) return check;
  watching = true;
  let reported = false;
  const report = () => {
    if (reported) return true;
    const changed = check();
    if (!changed.length) return false;
    reported = true;
    console.log(`FAIL ${label} touched the real Searchable home ${home} (left as is for a person to check):`);
    for (const c of changed) console.log(`     ${c}`);
    console.log("     Tests set SEARCHABLE_HOME and SEARCHABLE_AGENT_HOME to temp folders. If you were using your own Searchable during the run, these may be yours.");
    return true;
  };
  const realExit = process.exit.bind(process);
  process.exit = ((code) => realExit(report() ? 1 : code ?? undefined));
  process.on("exit", () => { if (report()) process.exitCode = 1; });
  return check;
}
