// Freshness read from the database (audit D-01); the rules are in fresh.ts.

import { sql } from "drizzle-orm";
import type { EngineCtx } from "../ctx.js";
import type { SortOrder, TimeEnvelope, TimeFilter } from "../api-types.js";
import type { SourceStatus } from "../contract.js";
import { isoInZone } from "./format.js";
import { freshnessLine, freshnessOf, type SourceClock } from "./fresh.js";
import { isLocalInstall, zoneNote, type ZoneFrom } from "./zone.js";
import { zoneOr } from "../query/dates.js";

export * from "./fresh.js";

export async function sourceClocks(ctx: EngineCtx, userId: string): Promise<SourceClock[]> {
  // every source, a pending one (waiting for access in One) included, so list_sources can name it (B16)
  const r = (await ctx.db.execute(sql`select id, platform, connection_label as label, status, mode, schedule_every, last_success_at, last_attempt_at, last_error->>'code' as error_code
    from sources where user_id = ${userId} order by platform, connection_label`)).rows as {
    id: string; platform: string; label: string | null; status: SourceStatus; mode: string; schedule_every: number; last_success_at: Date | string | null; last_attempt_at: Date | string | null; error_code: string | null }[];
  const d = (v: Date | string | null) => (v === null ? null : v instanceof Date ? v : new Date(v));
  const act = await sourceActivity(ctx, userId);
  return r.map((x) => ({ id: x.id, platform: x.platform, label: x.label, status: x.status, mode: x.mode, scheduleEvery: Number(x.schedule_every), lastSuccessAt: d(x.last_success_at), lastAttemptAt: d(x.last_attempt_at), errorCode: x.error_code, ...(act.get(x.id) ?? {}) }));
}

type Activity = { newestItemAt: Date | null; typicalGapMs: number | null; recentItems: number };
const activityCache = new Map<string, { at: number; map: Map<string, Activity> }>();
const ACTIVITY_TTL = 10 * 60_000;

/**
 * Each source's newest dated item and the usual gap between its last 20 (B16), read at most every 10 minutes
 * per person: every answer's freshness reads it, and a source's rhythm does not change by the minute.
 * Items dated only by when Searchable first saw them, and future ones (a meeting next month), do not count.
 */
export async function sourceActivity(ctx: EngineCtx, userId: string): Promise<Map<string, Activity>> {
  const now = ctx.now().getTime();
  const hit = activityCache.get(userId);
  if (hit && now - hit.at < ACTIVITY_TTL && now >= hit.at) return hit.map;
  const at = new Date(now).toISOString();
  const rows = (await ctx.db.execute(sql`select s.id, x.newest, x.oldest, x.n from sources s cross join lateral (
      select max(o) as newest, min(o) as oldest, count(*)::int as n from (
        select i.occurred_at as o from items i where i.source_id = s.id and i.deleted_at is null and i.directory = false
          and i.occurred_at <= ${at}::timestamptz and i.date_kind is distinct from 'first_seen'
        order by i.occurred_at desc limit 20) t) x
    where s.user_id = ${userId}`)).rows as { id: string; newest: Date | string | null; oldest: Date | string | null; n: number }[];
  const map = new Map<string, Activity>();
  for (const r of rows) {
    const newest = r.newest === null ? null : new Date(r.newest);
    const oldest = r.oldest === null ? null : new Date(r.oldest);
    map.set(r.id, { newestItemAt: newest, recentItems: Number(r.n), typicalGapMs: newest && oldest && r.n > 1 ? (newest.getTime() - oldest.getTime()) / (r.n - 1) : null });
  }
  activityCache.set(userId, { at: now, map });
  return map;
}

/** Drops the cached rhythm (tests, and after a run that brought new items). */
export function forgetSourceActivity(userId?: string): void {
  if (userId) activityCache.delete(userId); else activityCache.clear();
}

/** The envelope fields for a response written for a reader in `tz` at `now`. */
export async function timeEnvelope(ctx: EngineCtx, userId: string, o: { tz: string; now: number; sort: SortOrder; timeFilter: TimeFilter | null; clocks?: SourceClock[]; tzFrom?: ZoneFrom }): Promise<TimeEnvelope> {
  const clocks = o.clocks ?? await sourceClocks(ctx, userId);
  const freshness = freshnessOf(clocks, o.now, o.tz);
  // which zone and why, when the caller resolved it already: the person's saved one, this computer's, or asked
  const saved = (await ctx.settingsFor(userId)).timeZone ?? null;
  const from: ZoneFrom = o.tzFrom ?? (o.tz === saved ? "saved" : o.tz === zoneOr(null) ? (isLocalInstall() ? "computer" : "server") : "request");
  return { asOf: isoInZone(o.now, o.tz), tz: o.tz, tzFrom: from, timeFilter: o.timeFilter, sort: o.sort, freshness, freshnessLine: freshnessLine(freshness, o.now, o.tz, zoneNote(o.tz, from)) };
}
