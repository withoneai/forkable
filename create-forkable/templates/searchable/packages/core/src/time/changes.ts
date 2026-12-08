// What changed, and what was true when (audit D, LAUNCH-CONTRACT `changes`, migration 0008).
//
// A sync compares each re-read record with what Searchable had and writes one row per tracked field
// that moved (a deal's stage, a task's state, an event's time, a reply on a thread) into
// item_changes; a record the source removed is a "deleted" row. Nothing is overwritten without a
// trace from then on. History before 0008 is not known: the first row of a field is its value
// when Searchable first stored the item (`first_seen_at`), or unknown when that is null.
//
// changes(): new items (by first_seen_at) and changed or removed ones (by item_changes), after a
// cursor, oldest first, so an agent can poll and never miss or repeat one.
// history(): one item's fields as intervals (valid from, valid to, learned when).
// valuesAt(): what an item's tracked fields were at a past time.

import { sql, type SQL } from "drizzle-orm";
import type { EngineCtx } from "../ctx.js";
import type { ItemKind } from "../contract.js";
import type { ChangeRow, ChangesRequest, ChangesResponse, FieldHistory, ItemHistory } from "../api-types.js";
import { toResultRows } from "../search/hybrid.js";
import { freshnessLine, freshnessOf, sourceClocks, staleSourceIds } from "./freshness.js";
import { clockText, isoInZone, relativeText, zoneLabel } from "./format.js";
import { readerZone, resolveZone, zoneNote } from "./zone.js";
import { resolveDateValue } from "../query/dates.js";

/** The fields whose changes are kept, per kind (facet names, plus title and status on every kind). */
export const TRACKED: Partial<Record<ItemKind, string[]>> = {
  deal: ["stage", "amount", "closeDate", "owner"],
  task: ["state", "assignee", "due", "priority"],
  event: ["start", "end", "location", "selfResponse"],
  meeting_note: ["start"],
  email_thread: ["messageCount", "lastFrom"],
  person: ["companyName", "companyDomain", "jobTitle", "email", "lifecycle", "owner"],
  company: ["domain", "owner", "size"],
  doc: ["parentTitle"],
  message: [],
  note: [],
};
const COMMON = ["title", "status"];

/** Plain names for tracked fields, for a sentence ("Stage: Proposal to Won"). */
export const FIELD_LABELS: Record<string, string> = {
  stage: "Stage", amount: "Amount", closeDate: "Close date", owner: "Owner", state: "Status", assignee: "Assignee", due: "Due",
  priority: "Priority", start: "Starts", end: "Ends", location: "Location", selfResponse: "Your answer", messageCount: "Messages",
  lastFrom: "Last from", companyName: "Company", companyDomain: "Company domain", jobTitle: "Job title", email: "Email",
  lifecycle: "Lifecycle", size: "Size", domain: "Domain", parentTitle: "In", title: "Title", status: "Status", deleted: "Removed",
};

export interface Tracked { title: string; status: string | null; facets: Record<string, unknown> }

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** The tracked fields that differ between what Searchable had and the record just read. */
export function diffTracked(kind: ItemKind, before: Tracked, after: Tracked): { field: string; from: unknown; to: unknown }[] {
  const out: { field: string; from: unknown; to: unknown }[] = [];
  if (!same(before.title, after.title)) out.push({ field: "title", from: before.title, to: after.title });
  if (!same(before.status, after.status)) out.push({ field: "status", from: before.status, to: after.status });
  for (const f of TRACKED[kind] ?? []) if (!same(before.facets[f], after.facets[f])) out.push({ field: f, from: before.facets[f] ?? null, to: after.facets[f] ?? null });
  return out;
}

/** An opaque cursor: the time and the change id it stops after. */
interface Cursor { t: string; c: number; i: string }
const enc = (c: Cursor) => Buffer.from(JSON.stringify(c)).toString("base64url");
function dec(s: string): Cursor | null {
  // S2-4: every read below is the caller's own (user_id), so a made-up cursor can only skip their own rows;
  // its values still have to be what Searchable gives out, or Postgres would answer a 500 on a bad time
  try {
    const c = JSON.parse(Buffer.from(s, "base64url").toString()) as Cursor;
    if (!c || typeof c !== "object" || typeof c.t !== "string" || c.t.length > 40 || Number.isNaN(Date.parse(c.t))) return null;
    if (typeof c.c !== "number" || !Number.isSafeInteger(c.c) || c.c < 0) return null;
    if (c.i !== undefined && (typeof c.i !== "string" || c.i.length > 80)) return null;
    return { t: new Date(c.t).toISOString(), c: c.c, i: c.i ?? "" };
  } catch { return null; }
}

/** "Stage: Proposal to Won", "3 more messages", "removed at the source". */
/** Linear's priority numbers, as Linear names them. */
const PRIORITY = ["No priority", "Urgent", "High", "Medium", "Low"];

export function changeSentence(field: string, from: unknown, to: unknown): string {
  if (field === "deleted") return "Removed at the source";
  if (field === "priority" && [from, to].every((x) => x === null || x === undefined || (Number.isInteger(Number(x)) && PRIORITY[Number(x)]))) {
    const w = (x: unknown) => (x === null || x === undefined ? "none" : PRIORITY[Number(x)]!);
    return `Priority: ${w(from)} to ${w(to)}`;
  }
  if (field === "messageCount" && typeof from === "number" && typeof to === "number" && to > from) return `${to - from} new ${to - from === 1 ? "message" : "messages"}`;
  const v = (x: unknown) => (x === null || x === undefined || x === "" ? "none" : typeof x === "object" ? JSON.stringify(x) : String(x));
  return `${FIELD_LABELS[field] ?? field}: ${v(from)} to ${v(to)}`;
}

type ItemRow = Parameters<typeof toResultRows>[1][number] & { first_seen_at?: Date | string | null; deleted_at?: Date | string | null };

/** A source's own change time is kept only when it is not after Searchable saw the change (a calendar sends the event's start there). */
const SKEW_MS = 5 * 60_000;
export function plausibleChangedAt(changedAt: number | null, observedAt: number): number | null {
  return changedAt !== null && changedAt <= observedAt + SKEW_MS ? changedAt : null;
}

/** Kinds whose occurred_at is the record's creation (time/when.ts CREATED_KINDS). */
const CREATED_KINDS_SQL = sql`('task', 'deal', 'person', 'company', 'record', 'note')`;

/**
 * Whether a new-to-Searchable item happened inside the window: made (or, with no creation time, happened)
 * at or after since, or a thread, doc or issue that moved since. A future start with no creation time
 * cannot say it is new (it may have been on the calendar for weeks), so it is a first read.
 */
function happenedSince(since: string, now: Date): SQL {
  const created = sql`coalesce(i.created_at_src, case when i.kind in ${CREATED_KINDS_SQL} then i.occurred_at end)`;
  const happened = sql`(case when i.kind in ('event', 'meeting_note') and (i.facets->>'start') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}' then (i.facets->>'start')::timestamptz else i.occurred_at end)`;
  return sql`((case when ${created} is not null then ${created} >= ${since}::timestamptz
    else ${happened} <= ${now.toISOString()}::timestamptz and ${happened} >= ${since}::timestamptz end)
    or (i.kind in ('email_thread', 'doc', 'task') and i.updated_at >= ${since}::timestamptz))`;
}

/** The item conditions every read of the feed shares: the platforms asked for, and the person or company. */
async function itemConds(ctx: EngineCtx, userId: string, req: ChangesRequest): Promise<SQL> {
  const parts: SQL[] = [];
  if (req.platforms?.length) parts.push(sql`i.platform in (${sql.join(req.platforms.map((p) => sql`${p}`), sql`, `)})`);
  if (req.entityId) {
    const e = ((await ctx.db.execute(sql`select id, type, name, domain, primary_email from entities where id = ${req.entityId} and user_id = ${userId}`)).rows as
      { id: string; type: string; name: string; domain: string | null; primary_email: string | null }[])[0];
    if (!e) parts.push(sql`false`);
    else {
      // the entity and every record merged into it
      const ids = sql`(select ${e.id}::text union select id from entities where user_id = ${userId} and merged_into_id = ${e.id})`;
      const arms: SQL[] = [sql`exists (select 1 from entity_links l where l.item_id = i.id and i.user_id = ${userId} and l.entity_id in ${ids})`];
      // a company: anything with someone who works there
      if (e.type === "company") arms.push(sql`exists (select 1 from entity_links l join entities pe on pe.id = l.entity_id where pe.user_id = ${userId} and l.item_id = i.id and pe.company_id in ${ids})`);
      // an item that names it and links no person (a note, a doc)
      const name = e.name.trim();
      if (name.length > 1) arms.push(sql`(i.tsv @@ plainto_tsquery('english', search_unaccent(${name})))`);
      if (e.domain) arms.push(sql`(i.tsv @@ plainto_tsquery('english', ${e.domain}))`);
      parts.push(sql`(${sql.join(arms, sql` or `)})`);
    }
  }
  return parts.length ? sql` and ${sql.join(parts, sql` and `)}` : sql``;
}

/** Reads `since` the way every surface writes it: an instant, a date, or a time word (1h, 90m, 7d, yesterday). */
export function readSince(v: string, now: Date, tz: string): string | null {
  const s = v.trim();
  if (/^\d{4}-\d{2}-\d{2}T/i.test(s)) { const t = Date.parse(s); return Number.isNaN(t) ? null : new Date(t).toISOString(); }
  const r = resolveDateValue(s.toLowerCase().replace(/\s+/g, "-"), now, tz) ?? resolveDateValue(s, now, tz);
  return r ? r.from : null;
}

export async function changes(ctx: EngineCtx, userId: string, req: ChangesRequest): Promise<ChangesResponse> {
  const { tz, from: tzFrom } = await resolveZone(ctx, userId, req.tz);
  const now = ctx.now();
  const nowMs = now.getTime();
  const limit = Math.max(1, Math.min(req.limit ?? 50, 500));
  const cur = req.cursor ? dec(req.cursor) : null;
  if (req.cursor && !cur) throw Object.assign(new Error("That cursor is not one Searchable gave out. Start again with since."), { code: "bad_request" });
  let since: string;
  if (cur) since = cur.t;
  else if (req.since) {
    const t = readSince(req.since, now, tz);
    if (t === null) throw Object.assign(new Error(`since: "${req.since}" is not a time. Use 2026-12-01, 7d, 1h, 90m, yesterday or monday.`), { code: "bad_request" });
    since = t;
  } else since = new Date(nowMs - 86_400_000).toISOString();
  const newest = !cur && req.order === "newest";
  const conds = await itemConds(ctx, userId, req);
  const keepNew = req.leaveOutFirstRead && !cur ? happenedSince(since, now) : null;
  type Ev = { at: number; key: string; itemId: string; kind: ChangeRow["change"]; fields: ChangeRow["fields"]; changedAt: number | null; lastChange: number; newId: string };
  type Moved = { id: number | string; item_id: string; field: string; old_value: unknown; new_value: unknown; changed_at: Date | string | null; observed_at: Date | string; basis: string };
  const evs = new Map<string, Ev>();
  const addMoved = (m: Moved, newIdDefault: string) => {
    const at = new Date(m.observed_at).getTime();
    const key = `c\u0000${m.item_id}\u0000${at}`;
    const e = evs.get(key) ?? { at, key, itemId: m.item_id, kind: m.field === "deleted" ? "deleted" : "changed", fields: [], changedAt: null, lastChange: 0, newId: newIdDefault };
    if (m.field === "deleted") e.kind = "deleted";
    else e.fields.push({ field: m.field, label: FIELD_LABELS[m.field] ?? m.field, from: m.old_value ?? null, to: m.new_value ?? null, sentence: changeSentence(m.field, m.old_value, m.new_value) });
    // the source's own time only when it is a time of change, never an event's start (B9)
    const ca = plausibleChangedAt(m.changed_at ? new Date(m.changed_at).getTime() : null, at);
    if (ca !== null) e.changedAt = Math.max(e.changedAt ?? 0, ca);
    e.lastChange = Math.max(e.lastChange, Number(m.id));
    evs.set(key, e);
  };
  let page: Ev[];
  let more: boolean;
  let nextCursor: string;
  let total: number | undefined;
  let nextOffset: number | null | undefined;
  let firstReadLeftOut: number | undefined;
  let breakdown: ChangesResponse["breakdown"];
  if (newest) {
    // the whole window, newest first by when Searchable saw each change: one row per new item, and one per
    // item and moment a sync saw fields move together; counted whole, so the total is the window's
    const offset = Math.max(0, req.offset ?? 0);
    const until = now.toISOString();
    const ev = sql`
      (select 'n'::text as k, i.id as item_id, i.first_seen_at as at from items i
        where i.user_id = ${userId} and i.directory = false and not i.first_seen_estimated
          and i.first_seen_at >= ${since}::timestamptz and i.first_seen_at <= ${until}::timestamptz ${conds}${keepNew ? sql` and ${keepNew}` : sql``})
      union all
      (select 'c'::text as k, c.item_id, c.observed_at as at from item_changes c join items i on i.id = c.item_id
        where c.user_id = ${userId} and c.observed_at >= ${since}::timestamptz and c.observed_at <= ${until}::timestamptz ${conds}
        group by c.item_id, c.observed_at)`;
    const got = (await ctx.db.execute(sql`select k, item_id, at, count(*) over ()::int as n from (${ev}) e order by at desc, k, item_id limit ${limit} offset ${offset}`)).rows as { k: string; item_id: string; at: Date | string; n: number }[];
    total = got[0]?.n ?? (offset > 0 ? Number(((await ctx.db.execute(sql`select count(*)::int as n from (${ev}) e`)).rows[0] as { n: number }).n) : 0);
    if (keepNew) {
      firstReadLeftOut = Number(((await ctx.db.execute(sql`select count(*)::int as n from items i where i.user_id = ${userId} and i.directory = false and not i.first_seen_estimated
        and i.first_seen_at >= ${since}::timestamptz and i.first_seen_at <= ${until}::timestamptz ${conds} and not ${keepNew}`)).rows[0] as { n: number }).n);
    }
    // the whole window by tool and kind, so one answer says what is in it (round 3, A9)
    if (req.breakdown) {
      breakdown = ((await ctx.db.execute(sql`select i.platform, i.kind, e.k, count(*)::int as n from (${ev}) e join items i on i.id = e.item_id and i.user_id = ${userId} group by 1, 2, 3 order by 4 desc`)).rows as { platform: string; kind: string; k: string; n: number }[])
        .map((r) => ({ platform: r.platform, kind: r.kind, change: r.k === "n" ? "new" as const : "changed" as const, n: r.n }));
    }
    const changed = got.filter((g) => g.k === "c");
    if (changed.length) {
      const rows = (await ctx.db.execute(sql`select c.id, c.item_id, c.field, c.old_value, c.new_value, c.changed_at, c.observed_at, c.basis from item_changes c
        where c.user_id = ${userId} and (c.item_id, c.observed_at) in (${sql.join(changed.map((g) => sql`(${g.item_id}, ${new Date(g.at).toISOString()}::timestamptz)`), sql`, `)}) order by c.id`)).rows as Moved[];
      for (const m of rows) addMoved(m, "");
    }
    page = got.map((g) => {
      const at = new Date(g.at).getTime();
      if (g.k === "n") return { at, key: `n\u0000${g.item_id}`, itemId: g.item_id, kind: "new" as const, fields: [], changedAt: null, lastChange: 0, newId: g.item_id };
      return evs.get(`c\u0000${g.item_id}\u0000${at}`)!;
    }).filter(Boolean);
    nextOffset = offset + got.length < total ? offset + got.length : null;
    more = nextOffset !== null;
    // a cursor from here polls forward from now, for what comes after this answer
    nextCursor = enc({ t: until, c: Number(((await ctx.db.execute(sql`select coalesce(max(id), 0) as m from item_changes where user_id = ${userId}`)).rows[0] as { m: number | string }).m), i: "" });
  } else {
    const afterChange = cur?.c ?? 0;
    const afterItem = cur?.i ?? "";
    // new items after the cursor (by first seen, then id), and changes after it (by id)
    const fresh = (await ctx.db.execute(sql`select i.id, i.first_seen_at as at from items i where i.user_id = ${userId} and i.directory = false and not i.first_seen_estimated
      and (i.first_seen_at, i.id) > (${since}::timestamptz, ${afterItem}::text) ${conds}${keepNew ? sql` and ${keepNew}` : sql``}
      order by i.first_seen_at, i.id limit ${limit + 1}`)).rows as { id: string; at: Date | string }[];
    const moved = (await ctx.db.execute(sql`select c.id, c.item_id, c.field, c.old_value, c.new_value, c.changed_at, c.observed_at, c.basis from item_changes c join items i on i.id = c.item_id
      where c.user_id = ${userId} and c.observed_at >= ${since}::timestamptz and c.id > ${afterChange} ${conds} order by c.observed_at, c.id limit ${limit * 4 + 1}`)).rows as Moved[];
    // one entry per item and moment: every field a sync saw move on it together
    for (const f of fresh) {
      const at = new Date(f.at).getTime();
      evs.set(`n\u0000${f.id}`, { at, key: `n\u0000${f.id}`, itemId: f.id, kind: "new", fields: [], changedAt: null, lastChange: afterChange, newId: f.id });
    }
    for (const m of moved) addMoved(m, afterItem);
    const ordered = [...evs.values()].sort((a, b) => a.at - b.at || a.key.localeCompare(b.key));
    page = ordered.slice(0, limit);
    more = ordered.length > limit || fresh.length > limit || moved.length > limit * 4;
    const last = page[page.length - 1];
    nextCursor = last
      ? enc({ t: new Date(last.at).toISOString(), c: Math.max(afterChange, ...page.filter((p) => p.kind !== "new").map((p) => p.lastChange)), i: page.filter((p) => p.kind === "new").map((p) => p.newId).sort().pop() ?? afterItem })
      : enc({ t: cur?.t ?? since, c: afterChange, i: afterItem });
  }
  const ids = [...new Set(page.map((p) => p.itemId))];
  const list = ids.length ? (await ctx.db.execute(sql`select i.* from items i where i.id in (${sql.join(ids.map((x) => sql`${x}`), sql`, `)})`)).rows as unknown as ItemRow[] : [];
  const clocks = await sourceClocks(ctx, userId);
  const freshness = freshnessOf(clocks, nowMs, tz);
  const rows = await toResultRows(ctx, list, new Map(), [], { tz, now: nowMs, stale: staleSourceIds(freshness) });
  const byId = new Map(rows.map((r) => [r.id, r]));
  const out: ChangeRow[] = [];
  for (const p of page) {
    const item = byId.get(p.itemId);
    if (!item) continue;
    const what = p.kind === "new" ? "New" : p.kind === "deleted" ? "Removed at the source" : p.fields.map((f) => f.sentence).join("; ");
    out.push({
      at: isoInZone(p.at, tz), changedAt: p.changedAt === null ? null : isoInZone(p.changedAt, tz),
      human: `${relativeText(p.at, nowMs, tz)}, ${clockText(p.at, tz, nowMs)} ${zoneLabel(tz, p.at)}`,
      change: p.kind, summary: `${item.title}: ${what}`, fields: p.fields, item,
    });
  }
  return {
    asOf: isoInZone(nowMs, tz), tz, timeFilter: { phrase: req.cursor ? "since the cursor" : req.since ?? "last 24 hours", since: isoInZone(Date.parse(since), tz), until: null, field: "happened" },
    sort: newest ? "newest" : "oldest", tzFrom, freshness, freshnessLine: freshnessLine(freshness, nowMs, tz, zoneNote(tz, tzFrom)),
    changes: out, nextCursor, more,
    ...(total !== undefined ? { total, nextOffset: nextOffset ?? null } : {}),
    ...(firstReadLeftOut !== undefined ? { firstReadLeftOut } : {}),
    ...(breakdown ? { breakdown } : {}),
  };
}

/** One item's tracked fields as intervals: what each was, from when to when, and how Searchable learned it. */
export async function history(ctx: EngineCtx, userId: string, itemId: string, tzIn?: string): Promise<ItemHistory> {
  const tz = await readerZone(ctx, userId, tzIn);
  const it = ((await ctx.db.execute(sql`select id, kind, title, status, facets, first_seen_at, deleted_at, coalesce(created_at_src, occurred_at) as created from items where id = ${itemId} and user_id = ${userId}`)).rows as
    { id: string; kind: ItemKind; title: string; status: string | null; facets: Record<string, unknown>; first_seen_at: Date | string | null; deleted_at: Date | string | null; created: Date | string }[])[0];
  if (!it) throw Object.assign(new Error("No such item."), { code: "not_found" });
  const ch = (await ctx.db.execute(sql`select field, old_value, new_value, changed_at, observed_at, basis from item_changes where item_id = ${itemId} order by (case when changed_at <= observed_at + interval '5 minutes' then changed_at else observed_at end), id`)).rows as
    { field: string; old_value: unknown; new_value: unknown; changed_at: Date | string | null; observed_at: Date | string; basis: string }[];
  const iso = (v: Date | string | number | null) => (v === null ? null : isoInZone(new Date(v).getTime(), tz));
  const fields: FieldHistory[] = [];
  for (const field of [...COMMON, ...(TRACKED[it.kind] ?? [])]) {
    const own = ch.filter((c) => c.field === field);
    const current = field === "title" ? it.title : field === "status" ? it.status : it.facets[field] ?? null;
    if (!own.length && (current === null || current === undefined)) continue;
    const spans: FieldHistory["values"] = [];
    // the first value: what the first change moved away from, held since Searchable first saw the item
    // the first value holds since Searchable first saw the item, or since the source made it when its own history goes back further
    const fromSource = own[0]?.basis === "source_history";
    let from: string | null = fromSource ? iso(it.created) : iso(it.first_seen_at);
    let fromBasis: FieldHistory["values"][number]["basis"] = fromSource ? "source" : it.first_seen_at ? "first_seen" : "unknown";
    let value: unknown = own.length ? own[0]!.old_value : current;
    for (const c of own) {
      // when it changed: the source's own time when it is one (never after Searchable saw it: a calendar sends the
      // event's start there), else when a sync saw it (B9)
      const seen = new Date(c.observed_at).getTime();
      const src = plausibleChangedAt(c.changed_at ? new Date(c.changed_at).getTime() : null, seen);
      const when = src ?? seen;
      spans.push({ value: value ?? null, validFrom: from, validTo: iso(when), learnedAt: from, basis: fromBasis });
      value = c.new_value; from = iso(when); fromBasis = src !== null ? "source" : "sync";
    }
    spans.push({ value: value ?? null, validFrom: from, validTo: null, learnedAt: from, basis: fromBasis });
    fields.push({ field, label: FIELD_LABELS[field] ?? field, current: spans[spans.length - 1]!.value, since: from, values: spans });
  }
  return { itemId, kind: it.kind, title: it.title, removedAt: iso(it.deleted_at), fields, tz, asOf: isoInZone(ctx.now().getTime(), tz) };
}

/** What an item's tracked fields were at `at` (an instant): the values history says held then. Unknown fields are left out. */
export function valueAt(h: ItemHistory, at: number): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const f of h.fields) {
    const v = f.values.find((s) => (s.validFrom === null || Date.parse(s.validFrom) <= at) && (s.validTo === null || Date.parse(s.validTo) > at));
    if (v && v.basis !== "unknown") out[f.field] = v.value;
  }
  return out;
}
