import { sql } from "drizzle-orm";
/** Fresh planner statistics after a bulk load, as the server's maybeAnalyze keeps them on a real index. */
export async function analyzeNow(db: { execute(s: ReturnType<typeof sql>): Promise<unknown> }): Promise<void> {
  for (const t of ["items", "entity_links", "entities", "entity_keys", "entity_matches", "consolidation_links", "raw_items"]) await db.execute(sql.raw(`analyze ${t}`));
}
