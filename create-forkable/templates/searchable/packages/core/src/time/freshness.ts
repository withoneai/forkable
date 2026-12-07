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
  const r = (await ctx.db.execute(sql`select id, platform, connection_label as label, status, mode, schedule_every, last_success_at, last_attempt_at
    from sources where user_id = ${userId} and connection_key not like 'pending:%' order by platform, connection_label`)).rows as {
    id: string; platform: string; label: string | null; status: SourceStatus; mode: string; schedule_every: number; last_success_at: Date | string | null; last_attempt_at: Date | string | null }[];
  const d = (v: Date | string | null) => (v === null ? null : v instanceof Date ? v : new Date(v));
  return r.map((x) => ({ id: x.id, platform: x.platform, label: x.label, status: x.status, mode: x.mode, scheduleEvery: Number(x.schedule_every), lastSuccessAt: d(x.last_success_at), lastAttemptAt: d(x.last_attempt_at) }));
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
