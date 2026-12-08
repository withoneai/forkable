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
  /** The code of the source's last error, when it has one ("blocked_by_grant": One refuses some or all of what it reads). */
  errorCode?: string | null;
  /** The newest dated item, not in the future (B16); with the usual gap between its last 20, how quiet is normal. */
  newestItemAt?: Date | null; typicalGapMs?: number | null; recentItems?: number;
}

/** The note on a source the grant blocks, and on one that waits for access: what to tell the person. */
export const BLOCKED_NOTE = "One no longer allows it; allow it again in One, then it catches up";
/** A source that still syncs, but One refuses part of what it reads (round 2, B16.6). */
export const PART_BLOCKED_NOTE = "One does not allow part of what it reads, so some of it is missing; allow it in One";
export const AWAITING_NOTE = "waiting for access in One; allow it in One and it starts";
const DAY = 86_400_000;

/**
 * Updating without bringing anything new for far longer than usual (B16): "current" must not mean only that
 * the last run did not fail. Quiet when its newest item is older than a week and than five of its usual gaps.
 */
export function quietSince(s: SourceClock, now: number): number | null {
  const newest = s.newestItemAt?.getTime();
  if (!newest || !s.typicalGapMs || (s.recentItems ?? 0) < 10) return null;
  return now - newest > Math.max(7 * DAY, 5 * s.typicalGapMs) ? newest : null;
}

const RANK: Record<FreshnessState, number> = { current: 0, behind: 1, failing: 2, needs_sign_in: 3, never_synced: 4 };
const HOUR = 3_600_000;

/** The state of one source at `now`, and the note a person reads. */
export function sourceState(s: SourceClock, now: number, tz: string): { state: FreshnessState; note: string | null } {
  const last = s.lastSuccessAt ? s.lastSuccessAt.getTime() : null;
  const ago = last !== null ? `updated ${relativeText(last, now, tz)}` : "never finished an update";
  if (s.status === "auth_needed") return { state: "needs_sign_in", note: `${ago}, needs you to sign in again` };
  if (s.status === "grant_blocked") return { state: "needs_sign_in", note: `${ago}, ${BLOCKED_NOTE}` };
  if (s.status === "awaiting_grant") return { state: "never_synced", note: AWAITING_NOTE };
  // refused by the grant on its last run, whatever its status says now (a part refused, a retry under way): never "current" (B16.6)
  if (s.errorCode === "blocked_by_grant" && s.mode !== "fixture") return { state: "needs_sign_in", note: `${ago}, ${s.status === "healthy" || s.status === "degraded" ? PART_BLOCKED_NOTE : BLOCKED_NOTE}` };
  if (s.mode === "fixture") return { state: "current", note: null };
  if (last === null) return { state: "never_synced", note: s.status === "error" ? "never finished an update, it keeps failing" : s.status === "paused" ? "paused before its first update" : "getting ready, first update not finished" };
  if (s.status === "error") return { state: "failing", note: `${ago}, its updates keep failing` };
  if (s.status === "paused") return { state: "behind", note: `${ago}, paused` };
  const limit = Math.max(3 * s.scheduleEvery, HOUR);
  if (now - last > limit) return { state: "behind", note: ago };
  const quiet = quietSince(s, now);
  if (quiet !== null) {
    const every = Math.max(1, Math.round((s.typicalGapMs ?? DAY) / DAY));
    return { state: "behind", note: `${ago}, but nothing new since ${relativeText(quiet, now, tz)}; it usually brings something ${every <= 1 ? "every day" : `every ${every} days`}` };
  }
  return { state: "current", note: null };
}


/** One entry per tool and account ("Gmail, dana@acme.com"), the worst of its sources. */
export function freshnessOf(clocks: SourceClock[], now: number, tz: string): Freshness[] {
  const groups = new Map<string, Freshness & { lastMs: number | null; newestMs: number | null }>();
  for (const s of clocks) {
    // a label that only repeats the tool's name ("Granola" on Granola) is no account: never "Granola, Granola" (B15.10)
    const label = s.label && ![platformName(s.platform).toLowerCase(), s.platform.toLowerCase()].includes(s.label.trim().toLowerCase()) ? s.label : null;
    const key = `${s.platform}\u0000${label ?? ""}`;
    const st = sourceState(s, now, tz);
    const last = s.lastSuccessAt?.getTime() ?? null;
    const g = groups.get(key);
    if (!g) {
      groups.set(key, { source: label ? `${platformName(s.platform)}, ${label}` : platformName(s.platform), platform: s.platform, account: label, state: st.state, note: st.note, lastSyncedAt: null, lastMs: last, sourceIds: [s.id], newestMs: s.newestItemAt?.getTime() ?? null });
      continue;
    }
    g.sourceIds.push(s.id);
    const nm = s.newestItemAt?.getTime() ?? null;
    if (nm !== null && (g.newestMs === null || nm > g.newestMs)) g.newestMs = nm;
    if (RANK[st.state] > RANK[g.state]) { g.state = st.state; g.note = st.note; g.lastMs = last; }
    else if (st.state === g.state && last !== null && (g.lastMs === null || last < g.lastMs)) g.lastMs = last;
  }
  return [...groups.values()].map(({ lastMs, newestMs, ...g }) => ({ ...g, lastSyncedAt: lastMs === null ? null : isoInZone(lastMs, tz), newestItemAt: newestMs === null ? null : isoInZone(newestMs, tz) }))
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
  // a source that waits for access holds nothing yet: list_sources names it, every answer's first line does not
  const shownAll = f.filter((x) => x.note !== AWAITING_NOTE);
  if (!shownAll.length) return `${head} Nothing is connected yet.`;
  const bad = shownAll.filter((x) => x.state !== "current");
  if (!bad.length) return `${head} Every source is current.`;
  const shown = bad.slice(0, 3).map((x) => `${x.source} ${x.note ?? "is behind"}.`);
  const more = bad.length > 3 ? ` ${bad.length - 3} more ${bad.length - 3 === 1 ? "is" : "are"} not current.` : "";
  const rest = bad.length < shownAll.length ? " Everything else is current." : "";
  return `${head} ${shown.join(" ")}${more}${rest}`;
}

