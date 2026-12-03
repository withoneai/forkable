// Where Search keeps its data (SEARCH_HOME, default ~/.search), and the guard that keeps tests
// and test-like runs out of the person's real one.
//
// The real home is found from the account (os.userInfo), not $HOME, so a run that points $HOME
// at a temp folder still knows which folder is the person's own.
//
// Refused, with an error that says what to set:
// - any run under SEARCH_SMOKE=1 (every smoke and test imports test-guard, which sets it) that
//   resolves to the real ~/.search;
// - writing agent sign-ins or agents.json to the real ~/.search while SEARCH_AGENT_HOME points the
//   agents at a test folder (2026-12-03: `search install --sample` with a temp agent home and no
//   SEARCH_HOME left test sign-ins in the person's real home).

import { homedir, userInfo } from "node:os";
import { resolve } from "node:path";

export class HomeRefused extends Error {
  code = "home_refused" as const;
}

function realUserHome(): string {
  try { return userInfo().homedir || homedir(); } catch { return homedir(); }
}

/** The person's own Search folder: <their home>/.search, whatever $HOME says. */
export function realSearchHome(): string {
  return resolve(realUserHome(), ".search");
}

const expand = (v: string): string => (v === "~" ? homedir() : v.startsWith("~/") ? resolve(homedir(), v.slice(2)) : v);

/** True when `dir` is the person's real ~/.search (or inside it). */
export function isRealSearchHome(dir: string): boolean {
  const real = realSearchHome();
  const d = resolve(expand(dir));
  return d === real || d.startsWith(`${real}/`);
}

/** Throws HomeRefused when this run may not use `dir` (see the top of this file). */
export function assertHomeAllowed(dir: string, o: { agentWrite?: boolean } = {}): void {
  if (!isRealSearchHome(dir)) return;
  if (process.env.SEARCH_SMOKE === "1") {
    throw new HomeRefused(`A test reached the real Search home (${realSearchHome()}). Set SEARCH_HOME (or the server's HOME) to a temp folder.`);
  }
  if (o.agentWrite && process.env.SEARCH_AGENT_HOME?.trim()) {
    throw new HomeRefused(`SEARCH_AGENT_HOME points the agents at ${process.env.SEARCH_AGENT_HOME}, but Search's own home is the real ${realSearchHome()}. Set SEARCH_HOME or --home to a test folder too.`);
  }
}

/**
 * The Search home: the one asked for (an argument or SEARCH_HOME), else ~/.search. A home that was
 * asked for is used as is, never swapped for the default; the result passes assertHomeAllowed.
 */
export function searchHome(asked?: string | null): string {
  const raw = asked ?? process.env.SEARCH_HOME;
  if (raw !== undefined && raw !== null && !raw.trim()) throw new HomeRefused("SEARCH_HOME is set but empty. Give it a folder, or unset it to use ~/.search.");
  const home = raw ? resolve(expand(raw.trim())) : resolve(homedir(), ".search");
  assertHomeAllowed(home);
  return home;
}
