// The one-time audit of past automatic person merges (audit C phase 2). Nothing is separated:
// a doubtful merge gets a pending "audit" link and shows in the review queue and on the person's
// page ("Merged automatically. Check: both were on the same email"), where a person keeps it
// or separates it. Idempotent: a merge already flagged or decided by a person is left alone.

import { and, eq, isNotNull, sql } from "drizzle-orm";
import type { EngineCtx } from "../ctx.js";
import { consolidationLinks, entities, entityKeys } from "../db/schema.js";
import { newId } from "../ids.js";
import { isFreeMail } from "../decode/address.js";
import { isRoleAddress } from "./people.js";

export interface AuditResult { checked: number; flagged: number }

async function root(ctx: EngineCtx, id: string): Promise<string> {
  let cur = id;
  for (let i = 0; i < 16; i++) {
    const [e] = await ctx.db.select({ m: entities.mergedIntoId }).from(entities).where(eq(entities.id, cur));
    if (!e?.m) return cur;
    cur = e.m;
  }
  return cur;
}

export async function auditPastMerges(ctx: EngineCtx, userId: string): Promise<AuditResult> {
  const gone = await ctx.db.select().from(entities).where(and(eq(entities.userId, userId), eq(entities.type, "person"), isNotNull(entities.mergedIntoId)));
  let flagged = 0;
  for (const g of gone) {
    const keepId = g.mergedIntoId!;
    // a person's own decision on this pair wins over any audit
    const decided = await ctx.db.select({ s: consolidationLinks.status, by: consolidationLinks.decidedBy, rule: consolidationLinks.rule }).from(consolidationLinks)
      .where(and(eq(consolidationLinks.userId, userId), eq(consolidationLinks.subject, "entity"), sql`((${consolidationLinks.aId} = ${g.id} and ${consolidationLinks.bId} = ${keepId}) or (${consolidationLinks.aId} = ${keepId} and ${consolidationLinks.bId} = ${g.id}))`));
    if (decided.some((d) => d.by === "user" || d.rule === "audit")) continue;
    const attrs = (g.attributes ?? {}) as { mergedKeys?: string[]; mergedLinks?: [string, string, string][] };
    const goneEmails = (attrs.mergedKeys ?? []).filter((k) => k.startsWith("email:")).map((k) => k.slice(6));
    const r = await root(ctx, keepId);
    const rootEmails = (await ctx.db.select({ k: entityKeys.key }).from(entityKeys).where(and(eq(entityKeys.entityId, r), sql`${entityKeys.key} like 'email:%'`)))
      .map((x) => x.k.slice(6)).filter((e) => !goneEmails.includes(e));
    let why: string | null = null;
    if (goneEmails.some(isRoleAddress) || rootEmails.some(isRoleAddress)) why = "a shared inbox joined them";
    if (!why && goneEmails.length && rootEmails.length) {
      // both addresses written on one email or invite: two people, whatever their names say
      const itemsOf = [...new Set((attrs.mergedLinks ?? []).map((l) => l[0]))].slice(0, 60);
      if (itemsOf.length) {
        const both = await ctx.db.execute(sql`select 1 from items i join raw_items w on w.id = i.raw_item_id where i.id in (${sql.join(itemsOf.map((x) => sql`${x}`), sql`, `)})
          and (${sql.join(goneEmails.slice(0, 5).map((e) => sql`position(${e} in lower(coalesce(w.item::text, '') || coalesce(w.detail::text, ''))) > 0`), sql` or `)})
          and (${sql.join(rootEmails.slice(0, 5).map((e) => sql`position(${e} in lower(coalesce(w.item::text, '') || coalesce(w.detail::text, ''))) > 0`), sql` or `)}) limit 1`);
        if (both.rows.length) why = "both were on the same email or meeting";
      }
    }
    if (!why && goneEmails.length && rootEmails.length) {
      const work = (es: string[]) => es.map((e) => e.split("@")[1] ?? "").filter((d) => d && !isFreeMail(d));
      const a = work(goneEmails), b = work(rootEmails);
      if (a.length && b.length && !a.some((d) => b.includes(d))) why = "their addresses are at two different companies";
    }
    if (!why) continue;
    const [x, y] = g.id < keepId ? [g.id, keepId] : [keepId, g.id];
    const ins = await ctx.db.insert(consolidationLinks).values({
      id: newId("lnk"), userId, subject: "entity", aId: x, bId: y, rule: "audit",
      reason: { detail: `Merged automatically. Check: ${why}`, merged: g.id, kept: keepId } as { detail: string },
      confidence: 0.5, status: "pending", decidedBy: "audit",
    }).onConflictDoNothing().returning({ id: consolidationLinks.id });
    if (ins.length) flagged++;
  }
  return { checked: gone.length, flagged };
}
