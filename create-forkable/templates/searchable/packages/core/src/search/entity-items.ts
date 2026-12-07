// One source of truth for "how many items" a person or company has (polish 2026-11-12): the card
// in the results strip and the page it opens both read entityItemStats, so they cannot disagree.
// The set is every item linked to the entity, and for a company to the people who work there.
// The page's timeline is a view of that set: its own records left out (Priya's contact is the
// page itself), two tools' copies of one thing shown once, the newest 50; the page says so.

import { sql, type SQL } from "drizzle-orm";
import type { EngineCtx } from "../ctx.js";

export const TIMELINE_LIMIT = 50;

const linked = (ids: string[]) => sql`
  select l.entity_id as owner, l.item_id from entity_links l where l.entity_id in (${sql.join(ids.map((x) => sql`${x}`), sql`, `)})
  union
  select p.company_id as owner, l.item_id from entity_links l join entities p on p.id = l.entity_id
    where p.company_id in (${sql.join(ids.map((x) => sql`${x}`), sql`, `)}) and p.merged_into_id is null`;

/**
 * The same set as a subquery of item ids, for `i.id in (...)`: a page joins it in SQL instead of sending
 * one bind parameter per item (Postgres takes at most 65,535; a busy person passes that, audit E-20).
 */
export function entityItemsSql(entityId: string): SQL {
  return sql`select x.item_id from (${linked([entityId])}) x where x.owner = ${entityId}`;
}

/** Every item linked to the entity, and for a company to the people who work there. */
export async function entityItemIds(ctx: EngineCtx, entityId: string): Promise<string[]> {
  const r = (await ctx.db.execute(sql`select distinct item_id from (${linked([entityId])}) x where owner = ${entityId}`)).rows as { item_id: string }[];
  return r.map((x) => x.item_id);
}

/** The count and tools every card and page show for a person or company: the live items in entityItemIds. */
export async function entityItemStats(ctx: EngineCtx, ids: string[]): Promise<Map<string, { count: number; platforms: string[] }>> {
  const out = new Map<string, { count: number; platforms: string[] }>();
  if (!ids.length) return out;
  // each linked record looked up by its key, one scalar read per link (Postgres never flattens those): as a
  // join, even a lateral one, the planner hashed the whole items table for a person with a few hundred
  // records (20 ms at 200k items, growing with the index)
  const r = (await ctx.db.execute(sql`
    select y.owner, count(y.p)::int as n, array_agg(distinct y.p) filter (where y.p is not null) as platforms
    from (select x.owner, (select i.platform from items i where i.id = x.item_id and i.deleted_at is null) as p from (${linked(ids)}) x) y
    group by y.owner`)).rows as { owner: string; n: number; platforms: string[] | null }[];
  for (const x of r) out.set(x.owner, { count: Number(x.n), platforms: (x.platforms ?? []).sort() });
  return out;
}
