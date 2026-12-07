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

import { sql } from "drizzle-orm";
import type { EngineCtx } from "../ctx.js";
import type { ItemKind } from "../contract.js";
import type { ChangeRow, ChangesRequest, ChangesResponse, FieldHistory, ItemHistory } from "../api-types.js";
import { toResultRows } from "../search/hybrid.js";
import { freshnessLine, freshnessOf, sourceClocks, staleSourceIds } from "./freshness.js";
import { clockText, isoInZone, relativeText, zoneLabel } from "./format.js";
import { readerZone, resolveZone, zoneNote } from "./zone.js";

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
    const t = Date.parse(req.since);
    if (Number.isNaN(t)) throw Object.assign(new Error(`since: "${req.since}" is not a time.`), { code: "bad_request" });
    since = new Date(t).toISOString();
  } else since = new Date(nowMs - 86_400_000).toISOString();
  const afterChange = cur?.c ?? 0;
  const afterItem = cur?.i ?? "";
  // new items after the cursor (by first seen, then id), and changes after it (by id)
  const fresh = (await ctx.db.execute(sql`select i.id, i.first_seen_at as at from items i where i.user_id = ${userId} and i.directory = false and not i.first_seen_estimated
    and (i.first_seen_at, i.id) > (${since}::timestamptz, ${afterItem}::text)
    order by i.first_seen_at, i.id limit ${limit + 1}`)).rows as { id: string; at: Date | string }[];
  const moved = (await ctx.db.execute(sql`select c.id, c.item_id, c.field, c.old_value, c.new_value, c.changed_at, c.observed_at, c.basis from item_changes c
    where c.user_id = ${userId} and c.observed_at >= ${since}::timestamptz and c.id > ${afterChange} order by c.observed_at, c.id limit ${limit * 4 + 1}`)).rows as
    { id: number | string; item_id: string; field: string; old_value: unknown; new_value: unknown; changed_at: Date | string | null; observed_at: Date | string; basis: string }[];
  // one entry per item and moment: every field a sync saw move on it together
  type Ev = { at: number; key: string; itemId: string; kind: ChangeRow["change"]; fields: ChangeRow["fields"]; changedAt: number | null; lastChange: number; newId: string };
  const evs = new Map<string, Ev>();
  for (const f of fresh) {
    const at = new Date(f.at).getTime();
    evs.set(`n\u0000${f.id}`, { at, key: `n\u0000${f.id}`, itemId: f.id, kind: "new", fields: [], changedAt: null, lastChange: afterChange, newId: f.id });
  }
  for (const m of moved) {
    const at = new Date(m.observed_at).getTime();
    const key = `c\u0000${m.item_id}\u0000${at}`;
    const e = evs.get(key) ?? { at, key, itemId: m.item_id, kind: m.field === "deleted" ? "deleted" : "changed", fields: [], changedAt: null, lastChange: 0, newId: afterItem };
    if (m.field === "deleted") e.kind = "deleted";
    else e.fields.push({ field: m.field, label: FIELD_LABELS[m.field] ?? m.field, from: m.old_value ?? null, to: m.new_value ?? null, sentence: changeSentence(m.field, m.old_value, m.new_value) });
    if (m.changed_at) e.changedAt = new Date(m.changed_at).getTime();
    e.lastChange = Math.max(e.lastChange, Number(m.id));
    evs.set(key, e);
  }
  const ordered = [...evs.values()].sort((a, b) => a.at - b.at || a.key.localeCompare(b.key));
  const page = ordered.slice(0, limit);
  const more = ordered.length > limit || fresh.length > limit || moved.length > limit * 4;
  const last = page[page.length - 1];
  const nextCursor = last
    ? enc({ t: new Date(last.at).toISOString(), c: Math.max(afterChange, ...page.filter((p) => p.kind !== "new").map((p) => p.lastChange)), i: page.filter((p) => p.kind === "new").map((p) => p.newId).sort().pop() ?? afterItem })
    : enc({ t: cur?.t ?? since, c: afterChange, i: afterItem });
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
    sort: "oldest", tzFrom, freshness, freshnessLine: freshnessLine(freshness, nowMs, tz, zoneNote(tz, tzFrom)),
    changes: out, nextCursor, more,
  };
}

/** One item's tracked fields as intervals: what each was, from when to when, and how Searchable learned it. */
export async function history(ctx: EngineCtx, userId: string, itemId: string, tzIn?: string): Promise<ItemHistory> {
  const tz = await readerZone(ctx, userId, tzIn);
  const it = ((await ctx.db.execute(sql`select id, kind, title, status, facets, first_seen_at, deleted_at, coalesce(created_at_src, occurred_at) as created from items where id = ${itemId} and user_id = ${userId}`)).rows as
    { id: string; kind: ItemKind; title: string; status: string | null; facets: Record<string, unknown>; first_seen_at: Date | string | null; deleted_at: Date | string | null; created: Date | string }[])[0];
  if (!it) throw Object.assign(new Error("No such item."), { code: "not_found" });
  const ch = (await ctx.db.execute(sql`select field, old_value, new_value, changed_at, observed_at, basis from item_changes where item_id = ${itemId} order by coalesce(changed_at, observed_at), id`)).rows as
    { field: string; old_value: unknown; new_value: unknown; changed_at: Date | string | null; observed_at: Date | string; basis: string }[];
  const iso = (v: Date | string | null) => (v === null ? null : isoInZone(new Date(v).getTime(), tz));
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
      const when = c.changed_at ?? c.observed_at;
      spans.push({ value: value ?? null, validFrom: from, validTo: iso(when), learnedAt: from, basis: fromBasis });
      value = c.new_value; from = iso(when); fromBasis = c.changed_at ? "source" : "sync";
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
