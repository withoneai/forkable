// A person's company history (audit C phase 7, C-12): one person who moved is one person with a
// history, not two people. Spans come from event time, never sync time: when the person wrote
// from an address at that company (their own emails, invites, documents), and what their CRM
// record said, with its dates from the change log (history(), audit D). The current company
// is the one with the newest activity.

import { sql } from "drizzle-orm";
import type { EngineCtx } from "../ctx.js";
import type { CompanySpan } from "../api-types.js";
import { history } from "../time/changes.js";
import { platformName } from "../platforms.js";

export async function companyHistory(ctx: EngineCtx, userId: string, personId: string): Promise<CompanySpan[]> {
  // what they wrote: items where they are the sender or author and a company came from the same role (their address's domain)
  const wrote = (await ctx.db.execute(sql`
    select c.id, c.name, c.domain, min(i.occurred_at) as first_at, max(i.occurred_at) as last_at, count(distinct i.id)::int as n
    from entity_links lp
    join entity_links lc on lc.item_id = lp.item_id and lc.role = lp.role
    join entities c on c.id = lc.entity_id and c.type = 'company' and c.merged_into_id is null
    join items i on i.id = lp.item_id and i.deleted_at is null and i.directory = false
    where lp.entity_id = ${personId} and lp.role in ('from', 'author', 'organizer') and i.user_id = ${userId}
    group by c.id, c.name, c.domain`)).rows as { id: string; name: string; domain: string | null; first_at: Date | string; last_at: Date | string; n: number }[];
  const spans: CompanySpan[] = wrote.map((w) => ({
    companyId: w.id, name: w.name, domain: w.domain, from: new Date(w.first_at).toISOString(), to: new Date(w.last_at).toISOString(),
    evidence: `${w.n} ${w.n === 1 ? "item" : "items"} they sent`, basis: "activity", current: false,
  }));
  // what a CRM record said, with the dates its company field changed
  const recs = (await ctx.db.execute(sql`select i.id, i.platform from entity_links l join items i on i.id = l.item_id where l.entity_id = ${personId} and l.role = 'is' and i.deleted_at is null and i.kind = 'person' limit 10`)).rows as { id: string; platform: string }[];
  for (const r of recs) {
    const h = await history(ctx, userId, r.id).catch(() => null);
    const f = h?.fields.find((x) => x.field === "companyName");
    if (!f) continue;
    for (const v of f.values) {
      if (typeof v.value !== "string" || !v.value.trim()) continue;
      const match = ((await ctx.db.execute(sql`select id, name, domain from entities where user_id = ${userId} and type = 'company' and merged_into_id is null and lower(name) = ${v.value.trim().toLowerCase()} order by item_count desc limit 1`)).rows as { id: string; name: string; domain: string | null }[])[0];
      const known = spans.find((s) => s.companyId && s.companyId === match?.id);
      if (known) { known.evidence += `, and their ${platformName(r.platform)} record`; continue; }
      spans.push({ companyId: match?.id ?? null, name: match?.name ?? v.value.trim(), domain: match?.domain ?? null, from: v.validFrom, to: v.validTo, evidence: `their ${platformName(r.platform)} record`, basis: v.basis === "source" ? "record_change" : "record", current: false });
    }
  }
  // newest activity first; the first one is where they are now
  spans.sort((a, b) => (b.to === null ? Infinity : Date.parse(b.to)) - (a.to === null ? Infinity : Date.parse(a.to)) || (Date.parse(b.from ?? "") || 0) - (Date.parse(a.from ?? "") || 0));
  if (spans[0]) spans[0].current = true;
  return spans;
}
