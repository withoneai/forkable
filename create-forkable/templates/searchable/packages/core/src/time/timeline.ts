// A timeline (audit D, LAUNCH-CONTRACT `timeline`): one person's, company's, search's or
// thread's items in time order, split at now into what is still ahead (soonest first) and
// what already happened (newest first), with copies of one thing shown once.

import { sql, type SQL } from "drizzle-orm";
import type { EngineCtx } from "../ctx.js";
import type { ResultRow, TimelineRequest, TimelineResponse } from "../api-types.js";
import { collapseSame, hybridSearch, MOMENT_SQL, toResultRows } from "../search/hybrid.js";
import { entityItemsSql } from "../search/entity-items.js";
import { freshnessOf, freshnessLine, sourceClocks, staleSourceIds } from "./freshness.js";
import { isoInZone } from "./format.js";
import { resolveZone, zoneNote } from "./zone.js";

type Row = Parameters<typeof toResultRows>[1][number];

/** The item ids on a timeline and what it is about. */
async function subjectOf(ctx: EngineCtx, userId: string, req: TimelineRequest, tz: string): Promise<{ ids: string[] | null; where: SQL | null; subject: TimelineResponse["subject"] }> {
  if (req.entityId) {
    const r = (await ctx.db.execute(sql`select id, name, merged_into_id from entities where id = ${req.entityId} and user_id = ${userId}`)).rows as { id: string; name: string; merged_into_id: string | null }[];
    let e = r[0];
    if (e?.merged_into_id) e = ((await ctx.db.execute(sql`select id, name, merged_into_id from entities where id = ${e.merged_into_id}`)).rows as typeof r)[0];
    if (!e) return { ids: [], where: null, subject: { kind: "entity", id: req.entityId, title: "" } };
    // its items as a subquery, never one bind parameter per item (audit E-20: over 65,535 links the page failed);
    // its own records (a contact) are the page itself, not things on its timeline
    const where = sql`i.id in (${entityItemsSql(e.id)}) and not exists (select 1 from entity_links o where o.entity_id = ${e.id} and o.role = 'is' and o.item_id = i.id)`;
    return { ids: null, where, subject: { kind: "entity", id: e.id, title: e.name } };
  }
  if (req.itemId) {
    const r = (await ctx.db.execute(sql`select id, title, kind, source_id, group_key from items where id = ${req.itemId} and user_id = ${userId}`)).rows as { id: string; title: string; kind: string; source_id: string; group_key: string | null }[];
    const it = r[0];
    if (!it) return { ids: [], where: null, subject: { kind: "item", id: req.itemId, title: "" } };
    const own = it.group_key ? sql`(i.source_id = ${it.source_id} and i.group_key = ${it.group_key})` : sql`i.id = ${it.id}`;
    // a mail thread is one item: its timeline also has what shares its subject (a forward, the reply in another
    // account, the meeting it set up and the answers to it), not only itself (improvement 7)
    const subj = baseSubject(it.title);
    const where = (it.kind === "email_thread" || it.kind === "event") && subj.length >= 6
      ? sql`(${own} or ${SUBJECT_SQL} = ${subj})`
      : own;
    return { ids: null, where, subject: { kind: "item", id: it.id, title: it.title } };
  }
  // words that name one person or company ("Globex", "priya@globex.com") are that entity's timeline, not a search
  // that also finds newsletters naming it (improvement 7)
  const named = req.q ? await namedEntity(ctx, userId, req.q) : null;
  if (named) {
    const r = await subjectOf(ctx, userId, { ...req, q: undefined, entityId: named.id }, tz);
    return { ...r, subject: { ...r.subject, readAs: req.q } };
  }
  const res = await hybridSearch(ctx, userId, { q: req.q ?? "", limit: 200, understand: req.understand, tz });
  const ids = res.results.map((x) => x.id);
  return { ids, where: null, subject: { kind: "query", id: null, title: req.q ?? "" } };
}

/** A subject without reply, forward and calendar-answer prefixes, or an invitation's " @ when" tail, in lower case. */
export function baseSubject(title: string): string {
  return title.toLowerCase()
    .replace(/^\s*((re|fwd?|fw|aw|wg|sv|accepted|declined|tentative|tentatively accepted|invitation|updated invitation|canceled event|cancelled event)\s*(\([^)]*\))?\s*:\s*)+/i, "")
    .replace(/\s+@\s.*$/, "").trim();
}
const SUBJECT_RE = "^[[:space:]]*((re|fwd?|fw|aw|wg|sv|accepted|declined|tentative|tentatively accepted|invitation|updated invitation|canceled event|cancelled event)[[:space:]]*([(][^)]*[)])?[[:space:]]*:[[:space:]]*)+";
const SUBJECT_SQL = sql`trim(regexp_replace(regexp_replace(lower(i.title), ${SUBJECT_RE}, '', 'i'), '[[:space:]]+@[[:space:]].*$', ''))`;

/** Suffixes a company is often written with that its record may leave out ("Globex Ventures" is Globex). */
const SUFFIXES = "inc|inc\\.|llc|ltd|ltd\\.|gmbh|ventures|capital|partners|labs|group|co|co\\.|corp|corporation|company|hq|ai";
const COMPANY_SUFFIX = new RegExp(`\\s+(${SUFFIXES})$`, "i");
const COMPANY_SUFFIX_RE = `[[:space:]]+(${SUFFIXES})$`;

/**
 * The one person or company the words name: an address, a domain, or a whole name (with or without a company
 * suffix). Several of that name: the one with five times the items of the next (at least 20), else none.
 */
export async function namedEntity(ctx: EngineCtx, userId: string, q: string): Promise<{ id: string; name: string } | null> {
  const t = q.trim().toLowerCase();
  if (!t || t.length > 120 || /[:"]/.test(t)) return null;
  const names = [...new Set([t, t.replace(COMPANY_SUFFIX, "").trim()])].filter((x) => x.length >= 2);
  const r = (await ctx.db.execute(sql`select id, name, item_count from entities where user_id = ${userId} and merged_into_id is null and not is_self and item_count > 0
    and (lower(name) in (${sql.join(names.map((n) => sql`${n}`), sql`, `)}) or (type = 'company' and regexp_replace(lower(name), ${COMPANY_SUFFIX_RE}, '') in (${sql.join(names.map((n) => sql`${n}`), sql`, `)}))
      or lower(coalesce(primary_email, '')) = ${t} or lower(coalesce(domain, '')) = ${t})
    order by item_count desc limit 3`)).rows as { id: string; name: string; item_count: number }[];
  if (!r.length) return null;
  if (r.length === 1 || (r[0]!.item_count >= 20 && r[0]!.item_count >= 5 * r[1]!.item_count)) return { id: r[0]!.id, name: r[0]!.name };
  return null;
}

export async function timeline(ctx: EngineCtx, userId: string, req: TimelineRequest): Promise<TimelineResponse> {
  const { tz, from: tzFrom } = await resolveZone(ctx, userId, req.tz);
  // as of a past time: what existed at the source then (made by then, not yet removed; a plan or a meeting counts
  // whenever it is, since it shows as ahead or past of that time), split at that time
  const asOfMs = req.asOf ? Date.parse(req.asOf) : NaN;
  const now = !Number.isNaN(asOfMs) && asOfMs < ctx.now().getTime() ? new Date(asOfMs) : ctx.now();
  const nowMs = now.getTime();
  const past = now.getTime() < ctx.now().getTime();
  const limit = Math.max(1, Math.min(req.limit ?? 50, 200));
  const upLimit = Math.max(0, Math.min(req.upcomingLimit ?? 3, 50));
  const { ids, where, subject } = await subjectOf(ctx, userId, req, tz);
  const clocks = await sourceClocks(ctx, userId);
  const freshness = freshnessOf(clocks, nowMs, tz);
  const envelope = { asOf: isoInZone(nowMs, tz), tz, timeFilter: null, sort: "newest" as const, freshness, tzFrom, freshnessLine: freshnessLine(freshness, nowMs, tz, zoneNote(tz, tzFrom)) };
  if (ids && !ids.length) return { ...envelope, subject, upcoming: [], past: [], upcomingTotal: 0, pastTotal: 0 };
  const set0 = where ?? sql`i.id in (${sql.join(ids!.map((x) => sql`${x}`), sql`, `)})`;
  const set = req.platform ? sql`${set0} and i.platform = ${req.platform}` : set0;
  const base = past
    ? sql`i.user_id = ${userId} and (i.deleted_at is null or i.deleted_at > ${now.toISOString()}::timestamptz) and i.directory = false and ${set}
        and (i.kind in ('event', 'task', 'deal') or coalesce(i.created_at_src, i.occurred_at) <= ${now.toISOString()}::timestamptz)`
    : sql`i.user_id = ${userId} and i.deleted_at is null and i.directory = false and ${set}`;
  const at = sql`${now.toISOString()}::timestamptz`;
  // as of a past time, a doc or contact edited after it is placed by when it was made: its later edit had not happened yet
  const MOMENT = past ? sql`(case when i.kind in ('doc', 'person', 'company', 'record') and i.updated_at > ${at} then i.occurred_at else ${MOMENT_SQL} end)` : MOMENT_SQL;
  const q = async (s: SQL) => (await ctx.db.execute(s)).rows as unknown as Row[];
  // a few more than asked: copies of one thing fold into one row below
  let before: Row[], ahead: Row[], counts: { up: number; past: number }[];
  if (req.entityId) {
    // a person's or company's set is read once, not three times (past, coming up, totals): each read of a
    // 10k-record person's set costs about 30 ms at 200k items (consolidation round 4, the person page)
    const all = await q(sql`with s as materialized (select i.*, ${MOMENT} as m__ from items i where ${base}),
        c as (select count(*) filter (where m__ > ${at})::int as up__, count(*) filter (where m__ <= ${at})::int as past__ from s)
      (select 'b' as part__, s.*, c.up__, c.past__ from s, c where m__ <= ${at} order by m__ desc limit ${limit * 2})
      union all (select 'a' as part__, s.*, c.up__, c.past__ from s, c where m__ > ${at} order by m__ asc limit ${Math.max(1, upLimit * 2)})
      union all (select 'c' as part__, s.*, c.up__, c.past__ from c left join s on false)`);
    const strip = (r: Row) => { const { part__: _p, m__: _m, up__: _u, past__: _c, ...rest } = r as Row & Record<string, unknown>; return rest as Row; };
    const at_ = (r: Row) => +new Date((r as unknown as { m__: Date | string }).m__);
    before = all.filter((r) => (r as unknown as { part__: string }).part__ === "b").sort((a, b) => at_(b) - at_(a)).map(strip);
    ahead = upLimit ? all.filter((r) => (r as unknown as { part__: string }).part__ === "a").sort((a, b) => at_(a) - at_(b)).map(strip) : [];
    const c0 = all.find((r) => (r as unknown as { part__: string }).part__ === "c") as unknown as { up__: number; past__: number } | undefined;
    counts = [{ up: Number(c0?.up__ ?? 0), past: Number(c0?.past__ ?? 0) }];
  } else {
    before = await q(sql`select i.* from items i where ${base} and ${MOMENT} <= ${at} order by ${MOMENT} desc limit ${limit * 2}`);
    ahead = upLimit ? await q(sql`select i.* from items i where ${base} and ${MOMENT} > ${at} order by ${MOMENT} asc limit ${upLimit * 2}`) : [];
    counts = (await ctx.db.execute(sql`select count(*) filter (where ${MOMENT} > ${at})::int as up, count(*) filter (where ${MOMENT} <= ${at})::int as past from items i where ${base}`)).rows as { up: number; past: number }[];
  }
  const opts = { tz, now: nowMs, stale: staleSourceIds(freshness) };
  const rows = async (list: Row[], n: number): Promise<ResultRow[]> => (await collapseSame(ctx, userId, await toResultRows(ctx, list, new Map(), [], opts))).slice(0, n);
  return {
    ...envelope, subject,
    upcoming: await rows(ahead, upLimit), past: await rows(before, limit),
    upcomingTotal: Number(counts[0]?.up ?? 0), pastTotal: Number(counts[0]?.past ?? 0),
  };
}
