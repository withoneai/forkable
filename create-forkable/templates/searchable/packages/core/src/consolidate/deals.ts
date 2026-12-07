// Deals (audit C phase 5): the same deal kept in two CRMs is one thing. Strong rule only: two
// deals in different tools with the same title, the title naming a company Searchable knows, and
// (when both have one) amounts within 5%. More than one candidate in the other tool: no link.

import { and, eq, sql } from "drizzle-orm";
import type { Tx } from "../db/client.js";
import { consolidationLinks } from "../db/schema.js";
import { recordLink } from "./links.js";

export function normDealTitle(t: string): string {
  return t.toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, " ").trim();
}

function amountOf(f: unknown): number | null {
  const v = (f as { amount?: unknown } | null)?.amount;
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() ? Number(v) : NaN;
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** The company names a deal title holds, the longest first (ties by name, so the answer never depends on row order). */
function namedIn(title: string, names: string[]): string[] {
  return names.filter((n) => new RegExp(`(^| )${n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}( |$)`).test(title))
    .sort((a, b) => b.length - a.length || a.localeCompare(b));
}

/**
 * Links a deal to the company its title names, when it has no company of its own and exactly one
 * company fits. Judged again when companies arrive: a better fit that came later replaces it
 * ("Globex Labs" over "Globex"), so the answer does not depend on which arrived first.
 */
export const dealLinksAdded = { n: 0 };
async function linkDealCompany(tx: Tx, userId: string, itemId: string, title: string): Promise<void> {
  const have = (await tx.execute(sql`select l.entity_id, l.role, e.name from entity_links l join entities e on e.id = l.entity_id where l.item_id = ${itemId} and e.type = 'company'`)).rows as { entity_id: string; role: string; name: string }[];
  // a company of its own (the CRM's association), not one this rule read from the title: kept as it is
  if (have.some((h) => h.role !== "about" || !namedIn(title, [normDealTitle(h.name)]).length)) return;
  const cands = ((await tx.execute(sql`select id, name from entities where user_id = ${userId} and type = 'company' and merged_into_id is null and item_count > 0 and length(name) >= 3`)).rows as { id: string; name: string }[])
    .map((c) => ({ ...c, n: normDealTitle(c.name) })).filter((c) => namedIn(title, [c.n]).length)
    .sort((a, b) => b.n.length - a.n.length || a.n.localeCompare(b.n) || a.id.localeCompare(b.id));
  // the longest name wins; two of the same length is no guess
  const best = cands[0] && !(cands[1] && cands[1].n.length === cands[0].n.length) ? cands[0] : null;
  if (have.length === 1 && best && have[0]!.entity_id === best.id) return;
  if (have.length) await tx.execute(sql`delete from entity_links where item_id = ${itemId} and role = 'about' and entity_id in (${sql.join(have.map((h) => sql`${h.entity_id}`), sql`, `)})`);
  if (!best) return;
  const [src] = (await tx.execute(sql`select source_id from items where id = ${itemId}`)).rows as { source_id: string }[];
  if (!src) return;
  const r = await tx.execute(sql`insert into entity_links (item_id, entity_id, role, source_id) values (${itemId}, ${best.id}, 'about', ${src.source_id}) on conflict do nothing`);
  dealLinksAdded.n += Math.max(1, r.rowCount ?? 0);
}

/** Links the deals among `itemIds` to their copy in another CRM. Returns the deals it judged. */
export async function matchDeals(tx: Tx, userId: string, itemIds: string[]): Promise<string[]> {
  if (!itemIds.length) return [];
  // a company that arrives after its deals (a CRM's companies indexed later) brings those deals back to be judged
  const cos = (await tx.execute(sql`select distinct lower(e.name) as n from items i join entity_links l on l.item_id = i.id and l.role = 'is' join entities e on e.id = l.entity_id
    where i.user_id = ${userId} and i.kind = 'company' and i.id in (${sql.join(itemIds.map((x) => sql`${x}`), sql`, `)}) and length(e.name) >= 3`)).rows as { n: string }[];
  const extra = cos.length ? ((await tx.execute(sql`select id from items where user_id = ${userId} and kind = 'deal' and deleted_at is null and (${sql.join(cos.map((c) => sql`lower(title) like ${`%${c.n.replace(/[%_]/g, "")}%`}`), sql` or `)}) limit 200`)).rows as { id: string }[]).map((x) => x.id) : [];
  const ids = [...new Set([...itemIds, ...extra])];
  type Deal = { id: string; platform: string; title: string; facets: unknown; deleted_at: Date | null };
  const mine = (await tx.execute(sql`select id, platform, title, facets, deleted_at from items where user_id = ${userId} and kind = 'deal' and id in (${sql.join(ids.map((x) => sql`${x}`), sql`, `)})`)).rows as Deal[];
  if (!mine.length) return [];
  // every deal of the same name is judged again with it: a second same-named deal arriving later
  // takes back a link the first one made, exactly as if it had been there first
  const have = new Set(mine.map((d) => d.id));
  for (const t of [...new Set(mine.map((d) => normDealTitle(d.title)).filter((t) => t.split(" ").length >= 2))]) {
    const same = ((await tx.execute(sql`select id, platform, title, facets, deleted_at from items where user_id = ${userId} and kind = 'deal' and deleted_at is null
      and lower(regexp_replace(title, '[^a-zA-Z0-9]+', ' ', 'g')) like ${`%${t.split(" ")[0]}%`} limit 50`)).rows as Deal[]).filter((x) => normDealTitle(x.title) === t && !have.has(x.id));
    for (const x of same) { have.add(x.id); mine.push(x); }
  }
  mine.sort((a, b) => a.platform.localeCompare(b.platform) || normDealTitle(a.title).localeCompare(normDealTitle(b.title)) || a.id.localeCompare(b.id));
  const companies = ((await tx.execute(sql`select distinct lower(name) as n from entities where user_id = ${userId} and type = 'company' and merged_into_id is null and item_count > 0 and length(name) >= 3`)).rows as { n: string }[])
    .map((x) => normDealTitle(x.n)).filter((n) => n.length >= 3);
  const touched = new Set<string>();
  for (const d of mine) {
    touched.add(d.id);
    await tx.delete(consolidationLinks).where(and(eq(consolidationLinks.userId, userId), eq(consolidationLinks.subject, "item"), eq(consolidationLinks.rule, "deal_title"), eq(consolidationLinks.decidedBy, "rule"),
      sql`(${consolidationLinks.aId} = ${d.id} or ${consolidationLinks.bId} = ${d.id})`));
    if (d.deleted_at) continue;
    const t = normDealTitle(d.title);
    const company = namedIn(t, companies)[0];
    // a deal with no company of its own (HubSpot's list has no associations) is about the one company its title names
    await linkDealCompany(tx, userId, d.id, t);
    if (!company || t.split(" ").length < 2) continue;
    const cands = ((await tx.execute(sql`select id, platform, title, facets from items where user_id = ${userId} and kind = 'deal' and deleted_at is null and platform <> ${d.platform}
      and lower(regexp_replace(title, '[^a-zA-Z0-9]+', ' ', 'g')) like ${`%${t.split(" ")[0]}%`} limit 50`)).rows as { id: string; platform: string; title: string; facets: unknown }[])
      .filter((c) => normDealTitle(c.title) === t);
    // one candidate per other tool, or no guess
    const byPlatform = new Map<string, typeof cands>();
    for (const c of cands) byPlatform.set(c.platform, [...(byPlatform.get(c.platform) ?? []), c]);
    // and the same from the other side: one deal of that name in this deal's tool, or no guess
    // (judged from one side only, a second same-named deal arriving later decided which link stayed)
    const sameHere = ((await tx.execute(sql`select title from items where user_id = ${userId} and kind = 'deal' and deleted_at is null and platform = ${d.platform}
      and lower(regexp_replace(title, '[^a-zA-Z0-9]+', ' ', 'g')) like ${`%${t.split(" ")[0]}%`} limit 50`)).rows as { title: string }[]).filter((x) => normDealTitle(x.title) === t).length;
    for (const [, list] of [...byPlatform].sort((a, b) => a[0].localeCompare(b[0]))) {
      if (list.length !== 1 || sameHere !== 1) continue;
      const c = list[0]!;
      const a1 = amountOf(d.facets), a2 = amountOf(c.facets);
      if (a1 && a2 && Math.abs(a1 - a2) / Math.max(a1, a2) > 0.05) continue;
      await recordLink(tx, {
        userId, subject: "item", a: d.id, b: c.id, rule: "deal_title",
        detail: `Same deal in two tools: same name${a1 && a2 ? ", same amount" : ""}, about ${company.replace(/\b\w/g, (x) => x.toUpperCase())}`,
        confidence: a1 && a2 ? 0.95 : 0.9, status: "auto", decidedBy: "rule",
      });
      touched.add(c.id);
    }
  }
  return [...touched];
}
