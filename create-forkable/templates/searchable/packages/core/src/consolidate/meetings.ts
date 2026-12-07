// Meetings (audit C phase 3): a calendar event and the notes taken in it (Granola, Fathom, any
// meeting_note) are one meeting. Strong rule only, precision first: the note starts within 10
// minutes of the event AND either the titles say the same thing or most of the people match.
// More than one event fitting equally well means no link (never a guess). Writes item links
// (rule title_time) that the clusterer reads; a person's "Not the same" veto still wins.

import { and, eq, sql } from "drizzle-orm";
import type { Tx } from "../db/client.js";
import { consolidationLinks } from "../db/schema.js";
import { recordLink } from "./links.js";

export const MEETING_WINDOW_MIN = 10;
const STOP = new Set(["x", "and", "with", "w", "the", "a", "an", "of", "for", "on", "in", "to", "at", "meeting", "call", "re", "fwd", "invitation", "updated", "notes", "note", "sync", "chat"]);

export function titleTokens(t: string): string[] {
  return [...new Set(t.toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, " ").split(" ").filter((w) => w.length > 1 && !STOP.has(w)))];
}

/** Share of the shorter title's words found in the other one (1 when one title contains the other). */
export function titleOverlap(a: string, b: string): { score: number; shared: number } {
  const ta = titleTokens(a), tb = new Set(titleTokens(b));
  if (!ta.length || !tb.size) return { score: 0, shared: 0 };
  const shared = ta.filter((w) => tb.has(w)).length;
  return { score: shared / Math.min(ta.length, tb.size), shared };
}

interface M { id: string; kind: string; title: string; at: Date; sourceId: string }

/** Links the notes among `itemIds`, and the notes near its events, to their meeting. Returns every note and event it judged. */
export async function matchMeetings(tx: Tx, userId: string, itemIds: string[]): Promise<string[]> {
  if (!itemIds.length) return [];
  const mine = (await tx.execute(sql`select id, kind, title, occurred_at as at, source_id from items where user_id = ${userId} and id in (${sql.join(itemIds.map((x) => sql`${x}`), sql`, `)}) and kind in ('event', 'meeting_note')`)).rows as { id: string; kind: string; title: string; at: Date | string; source_id: string }[];
  // a changed note or event is judged again: its automatic meeting links go first
  if (mine.length) await tx.delete(consolidationLinks).where(and(eq(consolidationLinks.userId, userId), eq(consolidationLinks.subject, "item"), eq(consolidationLinks.rule, "title_time"), eq(consolidationLinks.decidedBy, "rule"),
    sql`(${consolidationLinks.aId} in (${sql.join(mine.map((m) => sql`${m.id}`), sql`, `)}) or ${consolidationLinks.bId} in (${sql.join(mine.map((m) => sql`${m.id}`), sql`, `)}))`));
  const live = (await tx.execute(sql`select id from items where id in (${sql.join(mine.length ? mine.map((m) => sql`${m.id}`) : [sql`''`], sql`, `)}) and deleted_at is null and directory = false`)).rows as { id: string }[];
  const liveSet = new Set(live.map((x) => x.id));
  // every match is judged from the note's side, so a note that fits two events equally joins neither
  const notes = new Map<string, M>();
  for (const raw of mine) {
    if (!liveSet.has(raw.id)) continue;
    const me: M = { id: raw.id, kind: raw.kind, title: raw.title, at: new Date(raw.at), sourceId: raw.source_id };
    if (me.kind === "meeting_note") { notes.set(me.id, me); continue; }
    const lo = new Date(+me.at - MEETING_WINDOW_MIN * 60_000), hi = new Date(+me.at + MEETING_WINDOW_MIN * 60_000);
    const near = (await tx.execute(sql`select id, kind, title, occurred_at as at, source_id from items where user_id = ${userId} and kind = 'meeting_note' and deleted_at is null and directory = false
      and occurred_at between ${lo} and ${hi} limit 20`)).rows as { id: string; kind: string; title: string; at: Date | string; source_id: string }[];
    for (const n of near) notes.set(n.id, { id: n.id, kind: n.kind, title: n.title, at: new Date(n.at), sourceId: n.source_id });
  }
  const touched = new Set<string>();
  for (const me of notes.values()) {
    touched.add(me.id);
    // the note's automatic link is decided again here (an event in the batch may have changed)
    await tx.delete(consolidationLinks).where(and(eq(consolidationLinks.userId, userId), eq(consolidationLinks.subject, "item"), eq(consolidationLinks.rule, "title_time"), eq(consolidationLinks.decidedBy, "rule"),
      sql`(${consolidationLinks.aId} = ${me.id} or ${consolidationLinks.bId} = ${me.id})`));
    const lo = new Date(+me.at - MEETING_WINDOW_MIN * 60_000), hi = new Date(+me.at + MEETING_WINDOW_MIN * 60_000);
    const cands = ((await tx.execute(sql`select id, kind, title, occurred_at as at, source_id from items where user_id = ${userId} and kind = 'event' and deleted_at is null and directory = false
      and occurred_at between ${lo} and ${hi} limit 20`)).rows as { id: string; kind: string; title: string; at: Date | string; source_id: string }[])
      .map((c) => ({ id: c.id, kind: c.kind, title: c.title, at: new Date(c.at), sourceId: c.source_id }));
    if (!cands.length) continue;
    // one invite in two calendars is one event, not two that fit equally well (they fold by their ical key)
    const ical = cands.length > 1 ? (await tx.execute(sql`select item_id, key from identity_keys where user_id = ${userId} and key like 'ical:%'
      and item_id in (${sql.join(cands.map((c) => sql`${c.id}`), sql`, `)})`)).rows as { item_id: string; key: string }[] : [];
    if (ical.length) {
      const keyOf = new Map(ical.map((r) => [r.item_id, r.key]));
      const seen = new Set<string>();
      cands.sort((a, b) => a.id.localeCompare(b.id));
      const kept = cands.filter((c) => { const k = keyOf.get(c.id); if (!k) return true; if (seen.has(k)) return false; seen.add(k); return true; });
      cands.splice(0, cands.length, ...kept);
    }
    const people = await peopleOf(tx, [me.id, ...cands.map((c) => c.id)]);
    const scored = cands.map((c) => {
      const t = titleOverlap(me.title, c.title);
      const pa = people.get(me.id) ?? new Set<string>(), pb = people.get(c.id) ?? new Set<string>();
      const sharedPeople = [...pa].filter((p) => pb.has(p)).length;
      const peopleShare = Math.min(pa.size, pb.size) ? sharedPeople / Math.min(pa.size, pb.size) : 0;
      const byTitle = (t.score >= 0.8 && t.shared >= 2) || (t.score === 1 && t.shared >= 1 && titleTokens(me.title).length === titleTokens(c.title).length);
      const byPeople = sharedPeople >= 2 && peopleShare >= 0.5;
      const minutes = Math.round(Math.abs(+c.at - +me.at) / 60_000);
      const score = (byTitle ? t.score : 0) + (byPeople ? peopleShare : 0) - minutes / 100;
      return { c, byTitle, byPeople, sharedPeople, minutes, score };
    }).filter((x) => x.byTitle || x.byPeople).sort((a, b) => b.score - a.score);
    if (!scored.length) continue;
    // two events that fit as well as each other: no guess
    if (scored[1] && scored[1].score >= scored[0]!.score - 0.05) continue;
    const best = scored[0]!;
    const when = best.minutes === 0 ? "same start" : `started ${best.minutes} min apart`;
    const why = [best.byTitle ? "same title" : null, best.byPeople ? `same ${best.sharedPeople} people` : null].filter(Boolean).join(", ");
    await recordLink(tx, {
      userId, subject: "item", a: best.c.id, b: me.id, rule: "title_time", detail: `Same meeting: ${when}, ${why}`,
      confidence: best.byTitle && best.byPeople ? 0.97 : 0.9, status: "auto", decidedBy: "rule", extra: { role: "note" },
    });
    touched.add(best.c.id);
  }
  return [...touched];
}

/** The people on each item (attendees, organizer, owner, author), self left out. */
async function peopleOf(tx: Tx, ids: string[]): Promise<Map<string, Set<string>>> {
  const r = (await tx.execute(sql`
    with recursive up as (
      select l.item_id, e.id as start, e.id, e.merged_into_id from entity_links l join entities e on e.id = l.entity_id
      where l.item_id in (${sql.join(ids.map((x) => sql`${x}`), sql`, `)}) and e.type = 'person' and not e.is_self and l.role in ('attendee', 'organizer', 'owner', 'author', 'from', 'to', 'cc')
      union all select up.item_id, up.start, e.id, e.merged_into_id from entities e join up on e.id = up.merged_into_id)
    select item_id, id from up where merged_into_id is null`)).rows as { item_id: string; id: string }[];
  const m = new Map<string, Set<string>>();
  for (const x of r) m.set(x.item_id, (m.get(x.item_id) ?? new Set()).add(x.id));
  return m;
}

