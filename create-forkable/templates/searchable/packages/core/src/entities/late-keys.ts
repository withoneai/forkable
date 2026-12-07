// Arrival order must not change who a record names (production builder's note, round 3).
// Two cases made the fold depend on which source ran first:
//  1. A record names someone only by a tool id (a Slack message's user id, an Attio deal's company
//     id) and the list that says who that is (Slack users, Attio companies) arrived later. The
//     record kept no link. When a run adds ext keys, the records of the same tool's sources
//     whose stored payload mentions those ids are marked to be read again from what is stored on
//     their next run (a re-map: zero calls out), and then they resolve like a fresh read.
//  2. The person's own domains are learned per account. A domain learned late had already made a
//     company out of the person's own workplace, with links a fresh read never writes. Those are
//     undone: a fresh read makes no company for your own domain (an `is` record of it stays).

import { and, eq, inArray, sql } from "drizzle-orm";
import type { Db, Tx } from "../db/client.js";
import { entities, entityKeys, entityLinks, sources } from "../db/schema.js";

/** Above this many new ids in one run, every record of the tool's other sources is read again. */
const MAX_IDS = 400;

/** The part of an ext key a stored payload carries ("ext:slack:u02mia" -> "u02mia"). */
export function needleOf(key: string): string | null {
  const id = key.slice(key.lastIndexOf(":") + 1);
  return id.length >= 3 ? id : null;
}

/**
 * Marks for a re-map the records of the tool's other sources that mention an id this run gave a
 * person or company for the first time. `since` is the database clock when the run started.
 * Returns how many records were marked.
 */
export async function markLateRefs(db: Db, userId: string, sourceId: string, platform: string, since: Date): Promise<number> {
  const fresh = ((await db.execute(sql`select key from entity_keys where user_id = ${userId} and source_id = ${sourceId}
    and key like 'ext:%' and created_at >= ${since}`)).rows as { key: string }[]).map((r) => r.key);
  if (!fresh.length) return 0;
  // the tool's sources, this one included: a record earlier in this run may name someone a later record introduced
  const sibs = (await db.select({ id: sources.id }).from(sources).where(and(eq(sources.userId, userId), eq(sources.platform, platform)))).map((s) => s.id);
  if (!sibs.length) return 0;
  const needles = [...new Set(fresh.map(needleOf).filter((x): x is string => !!x))];
  if (!needles.length) return 0;
  const inSibs = sql.join(sibs.map((x) => sql`${x}`), sql`, `);
  let n: number;
  if (needles.length > MAX_IDS) {
    n = (await db.execute(sql`update items set map_hash = 'stale' where source_id in (${inSibs}) and deleted_at is null and map_hash <> 'stale'`)).rowCount ?? 0;
  } else {
    const re = `\\m(${needles.map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})\\M`;
    n = (await db.execute(sql`update items i set map_hash = 'stale' from raw_items r
      where r.id = i.raw_item_id and i.source_id in (${inSibs}) and i.deleted_at is null and i.map_hash <> 'stale'
        and (r.item::text ~* ${re} or coalesce(r.detail::text, '') ~* ${re})`)).rowCount ?? 0;
  }
  // a source whose stored map no longer matches re-maps its records that do not carry the current map
  if (n) await db.execute(sql`update sources set map_hash = 'stale' where id in (${inSibs}) and map_hash is not null
    and exists (select 1 from items i where i.source_id = sources.id and i.map_hash = 'stale')`);
  return n;
}

/**
 * Undoes what a company made from the person's own domain carries: links other than `is`, and
 * people pointing at it. The company row stays; with no records it shows nowhere.
 * Returns true when anything changed.
 */
export async function retireSelfCompanies(tx: Tx | Db, userId: string, domains: Set<string>): Promise<boolean> {
  if (!domains.size) return false;
  const rows = (await tx.select({ id: entities.id }).from(entityKeys).innerJoin(entities, eq(entities.id, entityKeys.entityId))
    .where(and(eq(entityKeys.userId, userId), inArray(entityKeys.key, [...domains].map((d) => `domain:${d}`)), eq(entities.type, "company")))).map((r) => r.id);
  if (!rows.length) return false;
  let changed = false;
  for (const id of rows) {
    const del = await tx.delete(entityLinks).where(and(eq(entityLinks.entityId, id), sql`${entityLinks.role} <> 'is'`));
    const ppl = await tx.update(entities).set({ companyId: null }).where(and(eq(entities.userId, userId), eq(entities.companyId, id)));
    if ((del.rowCount ?? 0) || (ppl.rowCount ?? 0)) changed = true;
    // the row itself stays (its counts go to zero on the recount), so nothing that names it breaks
  }
  return changed;
}
