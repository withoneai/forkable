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
  // the person's own address domains: a company is theirs only by one of these (round 2, B16.1). A thread has
  // many senders, so a company that came in with someone else's address on the same item is not theirs
  const doms = ((await ctx.db.execute(sql`select distinct lower(split_part(substr(k.key, 7), '@', 2)) as d from entity_keys k where k.entity_id = ${personId} and k.key like 'email:%'`)).rows as { d: string }[]).map((r) => r.d).filter(Boolean);
  // a colleague (an address at one of the person's own domains) works where the person works: no company from anyone's record
  const own = doms.length ? ((await ctx.db.execute(sql`select 1 from self_addresses where user_id = ${userId} and kind = 'domain' and lower(value) in (${sql.join(doms.map((d) => sql`${d}`), sql`, `)}) and lower(value) not in ('gmail.com', 'googlemail.com', 'outlook.com', 'hotmail.com', 'yahoo.com', 'icloud.com', 'me.com', 'proton.me', 'protonmail.com') limit 1`)).rows.length > 0) : false;
  if (own) return [];
  // what they wrote: items where they are the sender or author and a company of their own address's domain came from the same role
  const wrote = (await ctx.db.execute(sql`
    select c.id, c.name, c.domain, min(i.occurred_at) as first_at, max(i.occurred_at) as last_at, count(distinct i.id)::int as n
    from entity_links lp
    join entity_links lc on lc.item_id = lp.item_id and lc.role = lp.role
    join entities c on c.id = lc.entity_id and c.type = 'company' and c.merged_into_id is null
    join items i on i.id = lp.item_id and i.deleted_at is null and i.directory = false
    where lp.entity_id = ${personId} and lp.role in ('from', 'author', 'organizer') and i.user_id = ${userId}
      and lower(coalesce(c.domain, '')) in (${doms.length ? sql.join(doms.map((d) => sql`${d}`), sql`, `) : sql`''`})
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
  // where they are now: the newest span by their own address when there is one (the address wins over a record's
  // company field), else the newest record
  const now = spans.find((x) => x.basis === "activity") ?? spans[0];
  if (now) now.current = true;
  return spans;
}
