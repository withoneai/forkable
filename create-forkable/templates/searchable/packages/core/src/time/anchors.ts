// Time measured from a thing (audit D-21): "before the renewal", "after the kickoff", "since my
// last meeting with Priya". The phrase is found in the person's words, the thing it names is looked
// up among their meetings, deals and tasks, and its time becomes the filter, echoed back with the
// thing it was measured from. When the words could name more than one thing, nothing is applied
// and the answer says so, with each choice and the filter that would apply it.

import { likeEscape } from "../like.js";
import { sql } from "drizzle-orm";
import type { EngineCtx } from "../ctx.js";
import type { AnchorThing, ItemKind, TimeAnchor } from "../api-types.js";
import { findDates } from "../query/dates.js";
import { thingIdsOf } from "../consolidate/view.js";
import { clockText, dayText, dueDayOf, isoInZone, relativeText, zoneLabel } from "./format.js";

/** What the person typed, the anchor phrase blanked out (same length, so chip offsets hold), and the filter it became. */
export interface AnchorRead { masked: string; ops: string[]; anchor: TimeAnchor | null }

const STOP = new Set(["with", "from", "to", "in", "on", "about", "for", "and", "or", "that", "which", "where", "by", "at", "of", "emails", "email", "mail", "messages", "notes", "docs", "anything", "everything"]);
const MEETING_WORDS = "meeting|call|1:1|one on one|sync|chat|catch up|catch-up|standup";

interface Cand { id: string; kind: ItemKind; title: string; at: number; end: number | null; day: string; r: number }

/** The moment a thing stands for: a meeting's start, a deal's close, a task's due date, else when it happened. */
function momentOf(row: { kind: ItemKind; occurred_at: Date | string; facets: Record<string, unknown> }): { at: number; end: number | null } {
  const f = row.facets ?? {};
  const t = (v: unknown) => (typeof v === "string" && !Number.isNaN(Date.parse(v)) ? Date.parse(v) : null);
  if (row.kind === "deal") { const d = dueDayOf(f.closeDate); return { at: d ? Date.parse(`${d}T00:00:00Z`) : Date.parse(String(row.occurred_at)), end: null }; }
  if (row.kind === "task") { const d = dueDayOf(f.due); return { at: d ? Date.parse(`${d}T00:00:00Z`) : Date.parse(String(row.occurred_at)), end: null }; }
  return { at: t(f.start) ?? new Date(row.occurred_at).getTime(), end: t(f.end) };
}

function thingOf(c: Cand, tz: string, now: number): AnchorThing {
  const dateOnly = c.kind === "deal" || c.kind === "task";
  const human = dateOnly ? dayText(new Date(c.at).toISOString().slice(0, 10), tz, now) : `${clockText(c.at, tz, now)} ${zoneLabel(tz, c.at)}`;
  return { id: c.id, kind: c.kind, title: c.title, at: isoInZone(c.at, tz), human: `${human}, ${relativeText(c.at, now, tz)}` };
}

/** The filter for a direction measured from a thing: before its start, after its end (or start), since its start. */
function opsFor(dir: string, c: Cand): string[] {
  const iso = (t: number) => new Date(t).toISOString().toLowerCase();
  if (dir === "before" || dir === "until") return [`before:${iso(c.at)}`];
  if (dir === "after") return [`after:${iso(c.end ?? c.at)}`];
  return [`after:${iso(c.at)}`];
}

const blank = (q: string, a: number, b: number) => q.slice(0, a) + " ".repeat(b - a) + q.slice(b);

export async function readAnchors(ctx: EngineCtx, userId: string, q: string, tz: string, now: Date): Promise<AnchorRead> {
  const nowMs = now.getTime();
  const low = q.toLowerCase();
  const dates = findDates(q, now, tz);
  const inDate = (a: number, b: number) => dates.some((d) => a < d.end && b > d.start);
  const items = async (where: ReturnType<typeof sql>) => ((await ctx.db.execute(sql`select i.id, i.kind, i.title, i.occurred_at, i.facets, ${where} from items i
    where i.user_id = ${userId} and i.deleted_at is null and i.directory = false and i.kind in ('event', 'meeting_note', 'deal', 'task')`)).rows as unknown as { id: string; kind: ItemKind; title: string; occurred_at: Date | string; facets: Record<string, unknown>; r?: number }[]);

  // "since my last meeting with Priya", "since we last met with Owen", "before my next call with Hannah"
  const pm = new RegExp(`\\b(since|after|before|until) (?:my|our) (last|next) (?:${MEETING_WORDS}) with ([a-z][a-z.'-]*(?: [a-z][a-z.'-]*)?)\\b`, "i").exec(low);
  if (pm && !inDate(pm.index, pm.index + pm[0].length)) {
    const [, dir, which, name] = pm as unknown as [string, string, string, string];
    const phrase = q.slice(pm.index, pm.index + pm[0].length);
    const first = name.split(" ")[0]!;
    const ents = ((await ctx.db.execute(sql`select id, name from entities where user_id = ${userId} and merged_into_id is null and type = 'person' and not is_self
      and (lower(name) = ${name} or lower(name) like ${likeEscape(first) + " %"} or lower(coalesce(primary_email, '')) like ${likeEscape(first) + "%"}) order by item_count desc limit 3`)).rows as { id: string; name: string }[]);
    const fullMatch = ents.filter((e) => e.name.toLowerCase() === name || e.name.toLowerCase().startsWith(`${name} `));
    const people = fullMatch.length ? fullMatch : ents;
    if (people.length !== 1) {
      return { masked: q, ops: [], anchor: { phrase, state: people.length ? "ambiguous" : "not_found", thing: null, choices: [],
        note: people.length ? `"${name}" could be ${people.map((p) => p.name).join(" or ")}. Name the one you mean.` : `Searchable knows no one called "${name}", so "${phrase}" was not applied.` } };
    }
    const meets = await items(sql`0 as r`);
    const linked = new Set(((await ctx.db.execute(sql`select item_id from entity_links where entity_id = ${people[0]!.id}`)).rows as { item_id: string }[]).map((x) => x.item_id));
    const cands = meets.filter((m) => linked.has(m.id) && (m.kind === "event" || m.kind === "meeting_note"))
      .map((m) => ({ id: m.id, kind: m.kind, title: m.title, ...momentOf(m), day: "", r: 1 }))
      .filter((c) => (which === "last" ? c.at <= nowMs : c.at > nowMs)).sort((a, b) => (which === "last" ? b.at - a.at : a.at - b.at));
    const c = cands[0];
    if (!c) return { masked: q, ops: [], anchor: { phrase, state: "not_found", thing: null, choices: [], note: `Searchable found no ${which === "last" ? "earlier" : "coming"} meeting with ${people[0]!.name}, so "${phrase}" was not applied.` } };
    const thing = thingOf(c, tz, nowMs);
    return { masked: blank(q, pm.index, pm.index + pm[0].length), ops: opsFor(dir, c),
      anchor: { phrase, state: "resolved", thing, choices: [], note: `${dir.charAt(0).toUpperCase()}${dir.slice(1)} ${thing.title} (${thing.human}).` } };
  }

  // "before the renewal", "after the kickoff", "since the offsite", "until the board meeting"
  const re = /\b(before|after|since|until) (the|our|my|this|next|last) ([a-z0-9][a-z0-9'-]*(?: [a-z0-9][a-z0-9'-]*){0,3})/gi;
  for (let m = re.exec(low); m; m = re.exec(low)) {
    const words = m[3]!.split(" ");
    const keep: string[] = [];
    for (const w of words) { if (STOP.has(w)) break; keep.push(w); }
    if (!keep.length) continue;
    const start = m.index, end = m.index + m[1]!.length + 1 + m[2]!.length + 1 + keep.join(" ").length;
    if (inDate(start, end)) continue;
    const dir = m[1]!, det = m[2]!, text = keep.join(" ");
    const phrase = q.slice(start, end);
    // the thing is named in its title ("the kickoff" is "Initech pilot kickoff"), never only somewhere in a body
    const rows = (await items(sql`(case when to_tsvector('english', i.title) @@ plainto_tsquery('english', ${text}) then ts_rank(to_tsvector('english', i.title), plainto_tsquery('english', ${text})) else 0 end) as r`)).filter((x) => Number(x.r) > 0);
    const things = await thingIdsOf(ctx.db, userId, rows.map((x) => x.id));
    // copies of one thing (a meeting in two calendars, its notes) are one candidate: same title and day
    const by = new Map<string, Cand>();
    for (const x of rows) {
      const mo = momentOf(x);
      const day = new Date(mo.at).toISOString().slice(0, 10);
      // one thing kept in two tools (a deal in two CRMs) is one candidate even when their dates differ
      const key = things.get(x.id) ?? `${x.title.toLowerCase().replace(/\s+/g, " ").trim()}\u0000${x.kind === "deal" ? "" : day}`;
      const c: Cand = { id: x.id, kind: x.kind, title: x.title, ...mo, day, r: Number(x.r) };
      // a deal stands for its close date: a copy without one is not that deal's moment
      if (x.kind === "deal" && !dueDayOf(x.facets?.closeDate)) continue;
      const old = by.get(key);
      if (!old || (old.kind !== "event" && c.kind === "event")) by.set(key, c);
    }
    let cands = [...by.values()].sort((a, b) => b.r - a.r);
    if (!cands.length) return { masked: q, ops: [], anchor: { phrase, state: "not_found", thing: null, choices: [], note: `Searchable found no meeting, deal or task called "${text}", so "${phrase}" was not applied.` } };
    const top = cands[0]!.r;
    cands = cands.filter((c) => c.r >= top * 0.6);
    // "since" and "after" look back: a past thing when there is one
    if ((dir === "since" || dir === "after") && det !== "next" && cands.some((c) => c.at <= nowMs)) cands = cands.filter((c) => c.at <= nowMs);
    if (det === "last" || det === "next") {
      const pick = cands.filter((c) => (det === "last" ? c.at <= nowMs : c.at > nowMs)).sort((a, b) => (det === "last" ? b.at - a.at : a.at - b.at));
      cands = pick.slice(0, 1);
      if (!cands.length) return { masked: q, ops: [], anchor: { phrase, state: "not_found", thing: null, choices: [], note: `Searchable found no ${det === "last" ? "earlier" : "coming"} "${text}", so "${phrase}" was not applied.` } };
    }
    if (cands.length > 1) {
      const choices = cands.slice(0, 4).map((c) => ({ ...thingOf(c, tz, nowMs), filter: opsFor(dir, c).join(" ") }));
      return { masked: q, ops: [], anchor: { phrase, state: "ambiguous", thing: null, choices,
        note: `"${m[2]} ${text}" could be ${choices.map((c) => `${c.title} (${c.human})`).join(" or ")}, so it was not applied. Pick one.` } };
    }
    const c = cands[0]!;
    const thing = thingOf(c, tz, nowMs);
    return { masked: blank(q, start, end), ops: opsFor(dir, c),
      anchor: { phrase, state: "resolved", thing, choices: [], note: `${dir.charAt(0).toUpperCase()}${dir.slice(1)} ${thing.title} (${thing.human}).` } };
  }
  return { masked: q, ops: [], anchor: null };
}
