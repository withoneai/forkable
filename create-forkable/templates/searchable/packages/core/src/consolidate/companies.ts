// Companies (audit C phase 5): two company records with the same name but different web
// addresses may be one company (several domains, a rebrand) or two (a name collision). Searchable
// never merges them on its own: the pair goes to the review queue with the reason, and a
// person's "Not the same" is remembered by domain.

import { sql } from "drizzle-orm";
import type { Tx } from "../db/client.js";
import { entityMatches } from "../db/schema.js";
import { newId } from "../ids.js";
import { recordLink, strongKeys, vetoedKeys } from "./links.js";

/** Name as compared: letters and digits only, common company endings dropped ("Globex Inc." = "globex"). */
export function companyStem(name: string): string {
  return name.toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "")
    .replace(/\b(inc|llc|ltd|limited|gmbh|corp|corporation|co|company|plc|sa|ag|bv|srl|sas)\b\.?/g, "").replace(/[^a-z0-9]+/g, "");
}

export async function companyCandidates(tx: Tx, userId: string): Promise<number> {
  const rows = (await tx.execute(sql`select id, name, domain, item_count from entities where user_id = ${userId} and type = 'company' and merged_into_id is null and item_count > 0`)).rows as { id: string; name: string; domain: string | null; item_count: number }[];
  const groups = new Map<string, typeof rows>();
  for (const r of rows) { const k = companyStem(r.name); if (k.length >= 3) groups.set(k, [...(groups.get(k) ?? []), r]); }
  const decided = new Set(((await tx.execute(sql`select a_id, b_id from entity_matches m join entities a on a.id = m.a_id where m.user_id = ${userId} and a.type = 'company'`)).rows as { a_id: string; b_id: string }[]).map((m) => [m.a_id, m.b_id].sort().join("|")));
  let added = 0;
  for (const g of groups.values()) {
    // a name shared by many companies is a common word, not one company
    if (g.length < 2 || g.length > 4) continue;
    for (let i = 0; i < g.length; i++) for (let j = i + 1; j < g.length; j++) {
      const [a, b] = g[i]!.item_count >= g[j]!.item_count ? [g[i]!, g[j]!] : [g[j]!, g[i]!];
      if (a.domain && b.domain && a.domain === b.domain) continue;
      const k = [a.id, b.id].sort().join("|");
      if (decided.has(k)) continue;
      if (await vetoedKeys(tx, userId, await strongKeys(tx, a.id), await strongKeys(tx, b.id))) continue;
      decided.add(k);
      const where = [a.domain, b.domain].filter(Boolean).join(" and ");
      await tx.insert(entityMatches).values({ id: newId("mat"), userId, aId: a.id, bId: b.id, reason: "name_only", probability: 0.6, status: "pending" }).onConflictDoNothing();
      await recordLink(tx, { userId, subject: "entity", a: a.id, b: b.id, rule: "name", detail: `Same company name${where ? `, different web addresses (${where})` : ""}`, confidence: 0.6, status: "pending", decidedBy: null, extra: { reason: "company_name" } });
      added++;
    }
  }
  return added;
}
