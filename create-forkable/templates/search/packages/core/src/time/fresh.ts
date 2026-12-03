// How fresh each source is, said plainly (audit D-01). Pure and browser-safe; the database
// read is in freshness.ts. A source is behind when it has not finished an update for three of
// its own intervals (at least an hour); a source that needs the person (sign in again, access)
// or keeps failing says so. The sample's sources never go behind: their data is fixed.

import type { Freshness, FreshnessState } from "../api-types.js";
import type { SourceStatus } from "../contract.js";
import { platformName } from "../platforms.js";
import { clockText, isoInZone, relativeText, zoneLabel } from "./format.js";

export interface SourceClock {
  id: string; platform: string; label: string | null; status: SourceStatus; mode: string;
  scheduleEvery: number; lastSuccessAt: Date | null; lastAttemptAt: Date | null;
}

const RANK: Record<FreshnessState, number> = { current: 0, behind: 1, failing: 2, needs_sign_in: 3, never_synced: 4 };
const HOUR = 3_600_000;

/** The state of one source at `now`, and the note a person reads. */
export function sourceState(s: SourceClock, now: number, tz: string): { state: FreshnessState; note: string | null } {
  const last = s.lastSuccessAt ? s.lastSuccessAt.getTime() : null;
  const ago = last !== null ? `updated ${relativeText(last, now, tz)}` : "never finished an update";
  if (s.status === "auth_needed") return { state: "needs_sign_in", note: `${ago}, needs you to sign in again` };
  if (s.status === "grant_blocked") return { state: "needs_sign_in", note: `${ago}, One no longer allows it` };
  if (s.status === "awaiting_grant") return { state: "never_synced", note: "waiting for access in One" };
  if (s.mode === "fixture") return { state: "current", note: null };
  if (last === null) return { state: "never_synced", note: s.status === "error" ? "never finished an update, it keeps failing" : s.status === "paused" ? "paused before its first update" : "getting ready, first update not finished" };
  if (s.status === "error") return { state: "failing", note: `${ago}, its updates keep failing` };
  if (s.status === "paused") return { state: "behind", note: `${ago}, paused` };
  const limit = Math.max(3 * s.scheduleEvery, HOUR);
  if (now - last > limit) return { state: "behind", note: ago };
  return { state: "current", note: null };
}


/** One entry per tool and account ("Gmail, dana@acme.com"), the worst of its sources. */
export function freshnessOf(clocks: SourceClock[], now: number, tz: string): Freshness[] {
  const groups = new Map<string, Freshness & { lastMs: number | null }>();
  for (const s of clocks) {
    const key = `${s.platform}\u0000${s.label ?? ""}`;
    const st = sourceState(s, now, tz);
    const last = s.lastSuccessAt?.getTime() ?? null;
    const g = groups.get(key);
    if (!g) {
      groups.set(key, { source: s.label ? `${platformName(s.platform)}, ${s.label}` : platformName(s.platform), platform: s.platform, account: s.label, state: st.state, note: st.note, lastSyncedAt: null, lastMs: last, sourceIds: [s.id] });
      continue;
    }
    g.sourceIds.push(s.id);
    if (RANK[st.state] > RANK[g.state]) { g.state = st.state; g.note = st.note; g.lastMs = last; }
    else if (st.state === g.state && last !== null && (g.lastMs === null || last < g.lastMs)) g.lastMs = last;
  }
  return [...groups.values()].map(({ lastMs, ...g }) => ({ ...g, lastSyncedAt: lastMs === null ? null : isoInZone(lastMs, tz) }))
    .sort((a, b) => RANK[b.state] - RANK[a.state] || a.source.localeCompare(b.source));
}

/** Source ids whose rows are stale (their tool and account is not current). */
export function staleSourceIds(f: Freshness[]): Set<string> {
  return new Set(f.filter((x) => x.state !== "current").flatMap((x) => x.sourceIds));
}

/**
 * The sentence every answer starts with, for a person or an agent to repeat:
 * "As of Thu 3 Dec 14:05 GMT+3. Gmail, dana@acme.com updated 4 days ago, needs you to sign in again. Everything else is current."
 */
export function freshnessLine(f: Freshness[], asOfMs: number, tz: string, zoneNote = ""): string {
  const head = `As of ${clockText(asOfMs, tz, asOfMs)} ${zoneLabel(tz, asOfMs)}${zoneNote}.`;
  if (!f.length) return `${head} Nothing is connected yet.`;
  const bad = f.filter((x) => x.state !== "current");
  if (!bad.length) return `${head} Every source is current.`;
  const shown = bad.slice(0, 3).map((x) => `${x.source} ${x.note ?? "is behind"}.`);
  const more = bad.length > 3 ? ` ${bad.length - 3} more ${bad.length - 3 === 1 ? "is" : "are"} not current.` : "";
  const rest = bad.length < f.length ? " Everything else is current." : "";
  return `${head} ${shown.join(" ")}${more}${rest}`;
}

