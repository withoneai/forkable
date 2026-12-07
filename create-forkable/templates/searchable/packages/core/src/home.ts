// Where Searchable keeps its data (SEARCHABLE_HOME, default ~/.searchable), and the guard that keeps tests
// and test-like runs out of the person's real one.
//
// The real home is found from the account (os.userInfo), not $HOME, so a run that points $HOME
// at a temp folder still knows which folder is the person's own.
//
// Refused, with an error that says what to set:
// - any run under SEARCHABLE_SMOKE=1 (every smoke and test imports test-guard, which sets it) that
//   resolves to the real ~/.searchable;
// - writing agent sign-ins or agents.json to the real ~/.searchable while SEARCHABLE_AGENT_HOME points the
//   agents at a test folder (2026-12-03: `searchable install --sample` with a temp agent home and no
//   SEARCHABLE_HOME left test sign-ins in the person's real home).

import { existsSync, readFileSync, renameSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { resolve } from "node:path";
import { adoptLegacyEnv } from "./legacy-env.js";
export { adoptLegacyEnv };

export class HomeRefused extends Error {
  code = "home_refused" as const;
}

function realUserHome(): string {
  try { return userInfo().homedir || homedir(); } catch { return homedir(); }
}

/**
 * The default data folder under `base`: ~/.searchable. A person who ran it as Search before the
 * rename has ~/.search; while there is no ~/.searchable that folder is used where it is until adoptOldHome moves it,
 * so their index is not read again.
 */
export function defaultHomeUnder(base: string): string {
  const next = resolve(base, ".searchable"), old = resolve(base, ".search");
  return !existsSync(next) && existsSync(old) ? old : next;
}

/** True when a live process holds this folder: its Postgres (db/postmaster.pid) or a server (server.json). */
function folderBusy(dir: string): number | null {
  const pids: number[] = [];
  try { pids.push(Number(readFileSync(resolve(dir, "db", "postmaster.pid"), "utf8").split("\n")[0])); } catch { /* none */ }
  try { pids.push(Number(JSON.parse(readFileSync(resolve(dir, "server.json"), "utf8")).pid)); } catch { /* none */ }
  for (const pid of pids) {
    if (!Number.isInteger(pid) || pid <= 0) continue;
    try { process.kill(pid, 0); return pid; } catch (e) { if ((e as NodeJS.ErrnoException).code === "EPERM") return pid; }
  }
  return null;
}

/**
 * The rename to Searchable (2026-12-07): on a default-home start, ~/.search becomes ~/.searchable once, when
 * there is no ~/.searchable yet and nothing holds the old folder. A held folder is used where it is and moves
 * on a later start. Never under a test (SEARCHABLE_SMOKE=1). Returns a line for the log, or null.
 */
export function adoptOldHome(base: string = homedir()): string | null {
  if (process.env.SEARCHABLE_SMOKE === "1") return null;
  const next = resolve(base, ".searchable"), old = resolve(base, ".search");
  if (existsSync(next) || !existsSync(old)) return null;
  const busy = folderBusy(old);
  if (busy) return `Kept ${old} where it is: process ${busy} is using it. It moves to ${next} on a start when nothing holds it.`;
  try {
    renameSync(old, next);
    return `Search is now Searchable: moved your data from ${old} to ${next}. Nothing was read again.`;
  } catch (e) {
    return `Could not move ${old} to ${next} (${(e as Error).message}). Using ${old} as it is.`;
  }
}

/**
 * A home asked for by its old default path (an AI app's settings say --home ~/.search, or SEARCH_HOME
 * does) after that folder moved: the new folder beside it. Any other path is returned as is.
 */
export function followMovedHome(dir: string): string {
  const d = resolve(dir);
  for (const base of new Set([homedir(), realUserHome()])) {
    if (d === resolve(base, ".search") && !existsSync(d) && existsSync(resolve(base, ".searchable"))) return resolve(base, ".searchable");
  }
  return d;
}

/** The default data folder for this account's $HOME. */
export function defaultSearchHome(): string {
  return defaultHomeUnder(homedir());
}

/** The person's own Searchable folder (~/.searchable, or ~/.search from before the rename), whatever $HOME says. */
export function realSearchHome(): string {
  return defaultHomeUnder(realUserHome());
}

/** Both names the person's own folder can have. */
export function realSearchHomes(): string[] {
  const u = realUserHome();
  return [resolve(u, ".searchable"), resolve(u, ".search")];
}

const expand = (v: string): string => (v === "~" ? homedir() : v.startsWith("~/") ? resolve(homedir(), v.slice(2)) : v);

/** True when `dir` is the person's real ~/.searchable, or the ~/.search it still uses from before the rename (or inside either). */
export function isRealSearchHome(dir: string): boolean {
  const d = resolve(expand(dir));
  return realSearchHomes().some((real) => d === real || d.startsWith(`${real}/`));
}

/** Throws HomeRefused when this run may not use `dir` (see the top of this file). */
export function assertHomeAllowed(dir: string, o: { agentWrite?: boolean } = {}): void {
  if (!isRealSearchHome(dir)) return;
  if (process.env.SEARCHABLE_SMOKE === "1") {
    throw new HomeRefused(`A test reached the real Searchable home (${realSearchHome()}). Set SEARCHABLE_HOME (or the server's HOME) to a temp folder.`);
  }
  if (o.agentWrite && process.env.SEARCHABLE_AGENT_HOME?.trim()) {
    throw new HomeRefused(`SEARCHABLE_AGENT_HOME points the agents at ${process.env.SEARCHABLE_AGENT_HOME}, but Searchable's own home is the real ${realSearchHome()}. Set SEARCHABLE_HOME or --home to a test folder too.`);
  }
}

/**
 * The Searchable home: the one asked for (an argument or SEARCHABLE_HOME), else the default folder. A home that was
 * asked for is used as is, never swapped for the default; the result passes assertHomeAllowed.
 */
export function searchHome(asked?: string | null): string {
  const raw = asked ?? process.env.SEARCHABLE_HOME;
  if (raw !== undefined && raw !== null && !raw.trim()) throw new HomeRefused("SEARCHABLE_HOME is set but empty. Give it a folder, or unset it to use ~/.searchable.");
  const home = raw ? followMovedHome(expand(raw.trim())) : defaultSearchHome();
  assertHomeAllowed(home);
  return home;
}
