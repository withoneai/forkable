// After an update (upgrade path): how much of a person's index is still being brought up to the new
// version, read from the database alone so it survives a restart and needs no process state.
//
// - re-read: records stored under an older map (a newer normalize, or a changed source setup). Each
//   source re-maps them from its stored records on its next run, no tool calls.
// - grouping: live items whose identity keys are not computed for their current content (the
//   consolidation backfill after migration 0005). Counted only while the person has a `catch_up` row
//   (migration 0017), so the ordinary lag of a long first read never shows as catching up; the row is
//   dropped once nothing is left.
//
// Sources One refuses (signed out, access removed) or that are paused cannot run, so they are left out:
// they would keep the line up for ever.

import { and, eq, notInArray, sql } from "drizzle-orm";
import type { EngineCtx } from "../ctx.js";
import type { SourceStatus } from "../contract.js";
import { catchUp, profileVersions, sources } from "../db/schema.js";
import { hashProfile } from "../profile/hash.js";

export interface CatchingUp {
  /** Stored records still to re-read under the new version, and all of them in those sources. */
  reread: { left: number; total: number };
  /** Live items still to group into one row per thing, and all live items. */
  grouping: { left: number; total: number };
  /** Sources whose stored records still wait for the new map (each re-maps on its next run). */
  staleSourceIds: string[];
  /** 0 to 100, over both. */
  percent: number;
  /** One plain sentence for a person or an agent. */
  line: string;
}

const STUCK: SourceStatus[] = ["auth_needed", "grant_blocked", "awaiting_grant", "paused"];
const cache = new Map<string, { at: number; v: CatchingUp | null }>();

/** What is left after an update, or null when the index is up to date. Cached 5 seconds per person. */
export async function catchingUp(ctx: EngineCtx, userId: string, o: { fresh?: boolean } = {}): Promise<CatchingUp | null> {
  const hit = cache.get(userId);
  if (!o.fresh && hit && Date.now() - hit.at < 5_000) return hit.v;
  const v = await compute(ctx, userId);
  cache.set(userId, { at: Date.now(), v });
  return v;
}

async function compute(ctx: EngineCtx, userId: string): Promise<CatchingUp | null> {
  const rows = await ctx.db.select({ id: sources.id, mapHash: sources.mapHash, json: profileVersions.json }).from(sources)
    .innerJoin(profileVersions, eq(profileVersions.id, sources.profileVersionId))
    .where(and(eq(sources.userId, userId), notInArray(sources.status, STUCK)));
  // a source whose stored map differs from what this engine computes re-maps on its next run
  const stale = rows.filter((r) => r.mapHash && r.mapHash !== hashProfile(r.json).mapHash);
  // left: records of stale sources not yet under their new map; total: every stored record of the sources that
  // can run, so the share only grows as sources finish
  const want = new Map(stale.map((r) => [r.id, hashProfile(r.json).mapHash]));
  const all = rows.map((r) => r.id);
  const pairs = sql.join(all.map((id) => sql`(${id}, ${want.get(id) ?? null})`), sql`, `);
  const per = all.length && stale.length ? (await ctx.db.execute(sql`
    select count(*)::int as total,
      count(*) filter (where h.map_hash is not null and not exists (select 1 from items i where i.source_id = r.source_id and i.external_id = r.external_id and i.map_hash = h.map_hash))::int as left
    from raw_items r
    join (values ${pairs}) as h(source_id, map_hash) on h.source_id = r.source_id
    where r.deleted_at is null`)).rows as { total: number; left: number }[] : [];
  const reread = { left: per[0]?.left ?? 0, total: per[0]?.total ?? 0 };
  const [marked] = await ctx.db.select({ userId: catchUp.userId }).from(catchUp).where(eq(catchUp.userId, userId));
  let grouping = { left: 0, total: 0 };
  if (marked && all.length) {
    const [g] = (await ctx.db.execute(sql`
      select count(*) filter (where keyed_hash is distinct from content_hash)::int as left, count(*)::int as total
      from items where user_id = ${userId} and deleted_at is null and directory = false and source_id in (${sql.join(all.map((x) => sql`${x}`), sql`, `)})`)).rows as { left: number; total: number }[];
    grouping = { left: g?.left ?? 0, total: g?.total ?? 0 };
    // a re-map changes what each record says, so its items wait to be grouped again: keep the row until both are done
    if (!grouping.left && !stale.length) await ctx.db.delete(catchUp).where(eq(catchUp.userId, userId));
  }
  if (!reread.left && !grouping.left) return null;
  const total = reread.total + grouping.total, left = reread.left + grouping.left;
  const percent = total ? Math.min(99, Math.floor(((total - left) / total) * 100)) : 0;
  const n = (x: number) => x.toLocaleString("en-US");
  const parts = [
    reread.left ? `re-reading ${n(reread.left)} stored records` : "",
    grouping.left ? `grouping ${n(grouping.left)} items into one row per thing` : "",
  ].filter(Boolean).join(" and ");
  const line = `Searchable is bringing your index up to date (${percent}%): ${parts}. Searching works meanwhile; some times and grouped rows fill in as it goes.`;
  return { reread, grouping, staleSourceIds: stale.map((r) => r.id), percent, line };
}

/** For tests: forget cached answers. */
export function resetCatchingUp(): void { cache.clear(); }
