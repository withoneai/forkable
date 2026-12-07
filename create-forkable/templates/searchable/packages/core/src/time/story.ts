// A meeting's story in time (audit D, relations): the mail that prepared it, the meeting itself
// (one thing with its notes, from consolidation's meetings), and the mail that followed it up.
//
// Detection, ids first, then rules, then the doubtful band said as "probably":
//   - the notes taken in it are members of the meeting thing (consolidation), never rows here;
//   - prep: a mail thread started in the 72 hours before it, sharing a person who attended and a word of its title;
//   - follow-up: a thread started in the 48 hours after it ended, sharing a person and a title word;
//   - a thread in those windows that shares two or more of its people but no title word is "probably" (doubtful);
//   - one shared person and no shared word is not linked (a standup and an unrelated note).
// The doubtful band goes to Jev in the background (time/judge.ts); a deal's chain is dealStory() below.

import { sql } from "drizzle-orm";
import type { EngineCtx } from "../ctx.js";
import type { ResultRow, StoryResponse, StoryStep } from "../api-types.js";
import { titleTokens } from "../consolidate/meetings.js";
import { thingIdsOf, canonicalItemOf } from "../consolidate/view.js";
import { collapseSame, MOMENT_SQL, toResultRows } from "../search/hybrid.js";
import { history } from "./changes.js";
import { freshnessLine, freshnessOf, sourceClocks, staleSourceIds } from "./freshness.js";
import { clockText, dayText, dueDayOf, isoInZone, relativeDay, relativeText, zoneLabel } from "./format.js";
import { resolveZone, zoneNote } from "./zone.js";
import { cachedRelations, enqueueRelations, type RelationAsk } from "./judge.js";

export const PREP_HOURS = 72;
export const FOLLOW_UP_HOURS = 48;
/** Words two titles can share without being about the same thing ("review", "update", a weekday). */
const GENERIC = new Set(["review", "reviews", "update", "updates", "weekly", "daily", "monthly", "check", "follow", "up", "prep", "agenda", "numbers", "plan", "planning",
  "quick", "question", "questions", "next", "steps", "draft", "final", "monday", "tuesday", "wednesday", "thursday", "friday", "today", "tomorrow", "team"]);
/** Words of the meeting's title the mail's title also has, generic ones left out. */
function sharedWords(a: string, b: string, own: Set<string>): number {
  const skip = (w: string) => GENERIC.has(w) || own.has(w);
  const tb = new Set(titleTokens(b).filter((w) => !skip(w)));
  return titleTokens(a).filter((w) => !skip(w) && tb.has(w)).length;
}

type Row = Parameters<typeof toResultRows>[1][number];

export async function story(ctx: EngineCtx, userId: string, idOrThing: string, tzIn?: string): Promise<StoryResponse | null> {
  const { tz, from: tzFrom } = await resolveZone(ctx, userId, tzIn);
  const nowMs = ctx.now().getTime();
  const id = (await canonicalItemOf(ctx.db, userId, idOrThing)) ?? idOrThing;
  // the meeting: the event itself, or the event a note belongs to (same thing)
  const it = ((await ctx.db.execute(sql`select i.* from items i where i.id = ${id} and i.user_id = ${userId} and i.deleted_at is null`)).rows as unknown as (Row & { facets: Record<string, unknown> })[])[0];
  if (!it) return null;
  if (it.kind === "deal") return dealStory(ctx, userId, it, tzIn);
  if (it.kind !== "event" && it.kind !== "meeting_note") return null;
  let event = it;
  if (it.kind === "meeting_note") {
    const th = (await thingIdsOf(ctx.db, userId, [it.id])).get(it.id);
    const sibling = th ? ((await ctx.db.execute(sql`select i.* from items i join thing_members m on m.item_id = i.id where m.thing_id = ${th} and i.kind = 'event' and i.deleted_at is null limit 1`)).rows as unknown as typeof it[])[0] : undefined;
    if (sibling) event = sibling;
  }
  const f = event.facets ?? {};
  const start = Date.parse(String(f.start ?? event.occurred_at));
  const end = Date.parse(String(f.end ?? f.start ?? event.occurred_at));
  // the people in it, not you
  const people = ((await ctx.db.execute(sql`select distinct l.entity_id from entity_links l join entities e on e.id = l.entity_id
    where l.item_id = ${event.id} and not e.is_self and e.type = 'person'`)).rows as { entity_id: string }[]).map((x) => x.entity_id);
  const clocks = await sourceClocks(ctx, userId);
  const freshness = freshnessOf(clocks, nowMs, tz);
  const opts = { tz, now: nowMs, stale: staleSourceIds(freshness) };
  const [meeting] = await collapseSame(ctx, userId, await toResultRows(ctx, [event], new Map(), [], opts));
  const envelope = { asOf: isoInZone(nowMs, tz), tz, timeFilter: null, sort: "oldest" as const, freshness, tzFrom, freshnessLine: freshnessLine(freshness, nowMs, tz, zoneNote(tz, tzFrom)) };
  if (!people.length) return { ...envelope, kind: "meeting", subject: meeting!, meeting: meeting!, before: [], after: [] };
  const H = 3_600_000;
  const cands = (await ctx.db.execute(sql`select i.*, coalesce(i.created_at_src, i.occurred_at) as began, count(distinct l.entity_id)::int as shared
    from items i join entity_links l on l.item_id = i.id
    where i.user_id = ${userId} and i.kind = 'email_thread' and i.deleted_at is null and l.entity_id in (${sql.join(people.map((p) => sql`${p}`), sql`, `)})
      and coalesce(i.created_at_src, i.occurred_at) >= ${new Date(start - PREP_HOURS * H).toISOString()}::timestamptz
      and coalesce(i.created_at_src, i.occurred_at) < ${new Date(end + FOLLOW_UP_HOURS * H).toISOString()}::timestamptz
    group by i.id`)).rows as unknown as (Row & { began: Date | string; shared: number })[];
  // the person's own company is in half their titles ("Globex x Acme"): it never makes two things about the same topic
  const own = new Set(((await ctx.db.execute(sql`select e.domain, c.name as company from entities e left join entities c on c.id = e.company_id
    where e.user_id = ${userId} and e.is_self`)).rows as { domain: string | null; company: string | null }[])
    .flatMap((x) => [...(x.domain ? [x.domain.split(".")[0]!] : []), ...(x.company ? titleTokens(x.company) : [])]));
  const pick: { row: Row; side: "before" | "after"; basis: "rule" | "probably" | "judged"; detail: string; began: number; shared: number }[] = [];
  for (const c of cands) {
    const began = new Date(c.began).getTime();
    const side = began < start ? "before" : began >= end ? "after" : null;
    if (!side) continue;
    const words = sharedWords(event.title, c.title, own);
    const shared = Number(c.shared);
    if (words >= 1 && shared >= 1) pick.push({ row: c, side, basis: "rule", began, shared, detail: `${side === "before" ? "Sent before it" : "Sent after it"} to people who were in it, about the same thing` });
    else if (shared >= 2) pick.push({ row: c, side, basis: "probably", began, shared, detail: `Probably ${side === "before" ? "prep for it" : "a follow-up"}: sent to ${shared} people who were in it` });
  }
  // the doubtful band: what Jev already said applies now; the rest waits for the background check, never this request
  const doubtful = pick.filter((p) => p.basis === "probably");
  if (doubtful.length) {
    const meetingPeople = ((await ctx.db.execute(sql`select name from entities where id in (${sql.join(people.map((x) => sql`${x}`), sql`, `)})`)).rows as { name: string }[]).map((x) => x.name);
    const asks: RelationAsk[] = doubtful.map((p) => ({ meetingId: event.id, mailId: p.row.id, side: p.side === "before" ? "prep" : "follow_up",
      meeting: { title: event.title, at: new Date(start).toISOString(), people: meetingPeople },
      mail: { title: p.row.title, at: new Date(p.began).toISOString(), snippet: (p.row.snippet ?? "").slice(0, 300), people: [] } }));
    const known = await cachedRelations(ctx, userId, asks);
    enqueueRelations(userId, asks.filter((a) => !known.has(a.mailId)));
    for (const p of doubtful) {
      const k = known.get(p.row.id);
      if (k === true) { p.basis = "judged"; p.detail = `${p.side === "before" ? "Prep for it" : "A follow-up"}, checked by an AI helper: sent to ${p.shared} people who were in it`; }
      else if (k === false) pick.splice(pick.indexOf(p), 1);
    }
  }
  pick.sort((a, b) => a.began - b.began);
  const rows = await collapseSame(ctx, userId, await toResultRows(ctx, pick.map((p) => p.row), new Map(), [], opts));
  const byItem = new Map(pick.map((p) => [p.row.id, p]));
  const annotate = (r: ResultRow): ResultRow => {
    const p = byItem.get(r.best ?? r.id) ?? byItem.get(r.id);
    return p ? { ...r, relation: { to: meeting!.id, kind: p.side === "before" ? "prep" : "follow_up", basis: p.basis, detail: p.detail } } : r;
  };
  const seen = new Set<string>([meeting!.id]);
  const keep = (r: ResultRow) => { if (seen.has(r.id)) return false; seen.add(r.id); return true; };
  return {
    ...envelope, kind: "meeting", subject: meeting!, meeting: meeting!,
    before: rows.filter((r) => byItem.get(r.best ?? r.id)?.side === "before").filter(keep).map(annotate),
    after: rows.filter((r) => byItem.get(r.best ?? r.id)?.side === "after").filter(keep).map(annotate),
  };
}

/**
 * A deal's chain (audit D round 3): created, each stage move (the source's own history from every copy of
 * the deal, see time/history.ts), the meetings and mail with its people while it was open, and its close.
 * Ties are people only (a meeting or thread with someone linked to the deal), inside the deal's life
 * (made to close, plus a week); a copy of one meeting or thread shows once.
 */
async function dealStory(ctx: EngineCtx, userId: string, deal: Row & { facets: Record<string, unknown> }, tzIn?: string): Promise<StoryResponse> {
  const { tz, from: tzFrom } = await resolveZone(ctx, userId, tzIn);
  const nowMs = ctx.now().getTime();
  const freshness = freshnessOf(await sourceClocks(ctx, userId), nowMs, tz);
  const opts = { tz, now: nowMs, stale: staleSourceIds(freshness) };
  const [subject] = await collapseSame(ctx, userId, await toResultRows(ctx, [deal], new Map(), [], opts));
  const steps: StoryStep[] = [];
  const at = (t: number, dateOnly = false) => ({ at: isoInZone(t, tz), human: dateOnly ? `${relativeDay(new Date(t).toISOString().slice(0, 10), nowMs, tz)}, ${dayText(new Date(t).toISOString().slice(0, 10), tz, nowMs)}` : `${relativeText(t, nowMs, tz)}, ${clockText(t, tz, nowMs)} ${zoneLabel(tz, t)}` });
  const made = Date.parse(String(deal.created_at_src ?? deal.occurred_at));
  steps.push({ ...at(made), kind: "created", text: `Created: ${deal.title}`, row: null });
  // stage moves from every copy of the deal (the copy in another CRM may be the one that keeps history)
  const thing = (await thingIdsOf(ctx.db, userId, [deal.id])).get(deal.id);
  const copies = thing ? ((await ctx.db.execute(sql`select item_id from thing_members where thing_id = ${thing}`)).rows as { item_id: string }[]).map((x) => x.item_id) : [deal.id];
  const seenMove = new Set<string>();
  for (const id of copies) {
    const h = await history(ctx, userId, id, tz).catch(() => null);
    for (const f of h?.fields ?? []) {
      if (f.field !== "stage") continue;
      for (let i = 1; i < f.values.length; i++) {
        const v = f.values[i]!, prev = f.values[i - 1]!;
        if (!v.validFrom) continue;
        const key = `${String(prev.value)}>${String(v.value)}`;
        if (seenMove.has(key)) continue;
        seenMove.add(key);
        steps.push({ at: v.validFrom, human: at(Date.parse(v.validFrom)).human, kind: "stage", text: `Stage: ${prev.value ?? "none"} to ${v.value}`, row: null });
      }
    }
  }
  const closeDay = dueDayOf(deal.facets?.closeDate) ?? (deal.due_at ? dueDayOf(deal.due_at) : null);
  const closeMs = closeDay ? Date.parse(`${closeDay}T00:00:00Z`) : null;
  const until = Math.min(nowMs, (closeMs ?? nowMs) + 7 * 86_400_000);
  // its people: the deal's own links and every copy's (a company's people too)
  const people = ((await ctx.db.execute(sql`select distinct l.entity_id from entity_links l join entities e on e.id = l.entity_id
    where l.item_id in (${sql.join(copies.map((x) => sql`${x}`), sql`, `)}) and not e.is_self and e.merged_into_id is null
    union select distinct p.id from entity_links l join entities c on c.id = l.entity_id and c.type = 'company' join entities p on p.company_id = c.id and not p.is_self and p.merged_into_id is null
    where l.item_id in (${sql.join(copies.map((x) => sql`${x}`), sql`, `)})`)).rows as { entity_id?: string; id?: string }[]).map((x) => (x.entity_id ?? x.id)!);
  if (people.length) {
    const rows = (await ctx.db.execute(sql`select distinct i.* from items i join entity_links l on l.item_id = i.id
      where i.user_id = ${userId} and i.deleted_at is null and i.kind in ('event', 'meeting_note', 'email_thread')
        and l.entity_id in (${sql.join(people.map((p) => sql`${p}`), sql`, `)})
        and ${MOMENT_SQL} >= ${new Date(made).toISOString()}::timestamptz and ${MOMENT_SQL} <= ${new Date(until).toISOString()}::timestamptz
      order by i.occurred_at limit 40`)).rows as unknown as Row[];
    const shown = await collapseSame(ctx, userId, await toResultRows(ctx, rows, new Map(), [], opts));
    for (const r of shown) steps.push({ at: r.when.at, human: r.when.human, kind: r.kind === "email_thread" ? "mail" : "meeting", text: `${r.kind === "email_thread" ? "Mail" : "Meeting"}: ${r.title}`, row: r, why: "With someone on the deal, while it was open" });
  }
  if (closeMs !== null) steps.push({ ...at(closeMs, true), kind: "closes", text: closeMs > nowMs ? "Closes" : "Close date", row: null });
  steps.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  return { asOf: isoInZone(nowMs, tz), tz, tzFrom, timeFilter: null, sort: "oldest", freshness, freshnessLine: freshnessLine(freshness, nowMs, tz, zoneNote(tz, tzFrom)),
    kind: "deal", subject: subject!, steps, before: [], after: [] };
}
