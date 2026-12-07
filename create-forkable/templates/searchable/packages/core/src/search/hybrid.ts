// Hybrid search (SPEC 9.2): Postgres full text + pgvector, fused with Reciprocal Rank
// Fusion, filtered by operators, boosted by importance, recency and named entities.

import { safeFacets, safeLink } from "../links.js";
import { sql, type SQL } from "drizzle-orm";
import type { EntityChip, ItemFacets, ItemKind, Lane, OpValue, ParsedQuery, ResultRow, SearchRequest, SearchResponse } from "../api-types.js";
import type { EntityRole } from "../contract.js";
import type { EngineCtx } from "../ctx.js";
import { pickEmbedder, embedQueryWithStatus, semanticStatus, vectorLiteral } from "../embed/index.js";
import { newId } from "../ids.js";
import { logoUrl, PLATFORM_NAMES, platformName } from "../platforms.js";
import { DATE_KEYS, formatQuery, parseQuery, TYPE_ALIASES } from "../query/parse.js";
import { proposeDates, zoneOr } from "../query/dates.js";
import { fold, isFiller, keepWords, understandQuery, withoutFiller } from "../query/understand.js";
import { vocabExtra, vocabFor } from "./vocab.js";
import { entityItemStats } from "./entity-items.js";
import { resolveDateValue } from "../query/dates.js";
import { resolveZone, zoneNote } from "../time/zone.js";
import { sourceClocks, freshnessOf, freshnessLine, staleSourceIds } from "../time/freshness.js";
import { catchingUp } from "../engine/upgrade.js";
import { timeFilterOf } from "../time/filter.js";
import { readAnchors } from "../time/anchors.js";
import { isoInZone, ymdInZone } from "../time/format.js";
import { sortMoment, timeOf } from "../time/when.js";
import type { SortOrder } from "../api-types.js";
import { survive, thingIdsOf, thingViews, type ThingView as ThingViewT } from "../consolidate/view.js";
import { guidanceFor } from "./guidance.js";

export const RRF_K = 60;
/** Cosine distance past which a vector neighbour is not a match (similarity under 0.25). */
export const VEC_MAX_DISTANCE = 0.75;

/** An exact title, or the whole query as a phrase inside the title, counts like one more rank-1 keyword hit (D42). */
export const EXACT_TITLE_BONUS = 1 / (RRF_K + 1);
/** A person or company record nothing else mentions (no mail, event, note, message) weighs this much (D43). */
export const LONE_RECORD_WEIGHT = 0.6;
/** pg_trgm similarity an entity name needs to be offered as "Did you mean" (D43). */
export const DID_YOU_MEAN_MIN = 0.4;

export interface FusedRank { id: string; kw: number | null; vec: number | null; title: number | null; rrf: number }

/** RRF: 1/(k + r_kw) + 1/(k + r_vec) + 0.5/(k + r_title); a missing rank contributes 0. */
export function fuseRanks(kw: string[], vec: string[], title: string[], k = RRF_K): FusedRank[] {
  const m = new Map<string, FusedRank>();
  const get = (id: string) => { let f = m.get(id); if (!f) { f = { id, kw: null, vec: null, title: null, rrf: 0 }; m.set(id, f); } return f; };
  kw.forEach((id, i) => { const f = get(id); f.kw = i + 1; f.rrf += 1 / (k + i + 1); });
  vec.forEach((id, i) => { const f = get(id); f.vec = i + 1; f.rrf += 1 / (k + i + 1); });
  title.forEach((id, i) => { const f = get(id); f.title = i + 1; f.rrf += 0.5 / (k + i + 1); });
  return [...m.values()].sort((a, b) => b.rrf - a.rrf || a.id.localeCompare(b.id));
}

/**
 * How fast being recent stops mattering, per kind (audit D-22), in days to half: a chat message or a
 * thread is stale in two weeks, a meeting matters around its day, a deal, a doc or a note keeps its
 * weight for months, and a person, a company or a contract never fades (`undefined`: no decay).
 */
export const RECENCY_HALF_LIFE: Partial<Record<ItemKind, number>> = {
  message: 14, email_thread: 14, event: 7, meeting_note: 45, task: 30, deal: 180, note: 120, doc: 120, record: 90,
};
/** Titles that name an agreement: it matters as long as it is in force, so it never fades. */
const LASTING = /\b(contract|agreement|msa|sow|nda|dpa|order form|terms|policy|lease|renewal)\b/i;

/** score = rrf * (1 + 0.15 * importance) * (0.85 + 0.15 * recency) * (1.2 when a named entity is linked); recency halves each half-life from now, either way. */
export function boostScore(rrf: number, importance: number | null, ageDays: number, entityHit: boolean, kind?: ItemKind, title?: string): number {
  const half = kind === undefined ? 62 : title && LASTING.test(title) && kind !== "message" && kind !== "email_thread" ? undefined : RECENCY_HALF_LIFE[kind];
  const recency = half === undefined ? 1 : Math.exp(-Math.max(0, ageDays) * Math.LN2 / half);
  return rrf * (1 + 0.15 * (importance ?? 0)) * (0.85 + 0.15 * recency) * (entityHit ? 1.2 : 1);
}

// ---------- entities named in the query ----------

async function rows<T>(ctx: EngineCtx, q: SQL): Promise<T[]> {
  return (await ctx.db.execute(q)).rows as T[];
}

export async function resolveEntityValue(ctx: EngineCtx, userId: string, value: string): Promise<string[]> {
  const v = value.trim().toLowerCase();
  if (!v) return [];
  if (v === "me") return (await rows<{ id: string }>(ctx, sql`select id from entities where user_id = ${userId} and is_self and merged_into_id is null`)).map((r) => r.id);
  if (v.includes("@")) {
    return (await rows<{ id: string }>(ctx, sql`select e.id from entity_keys k join entities e on e.id = k.entity_id where k.user_id = ${userId} and k.key = ${"email:" + v} and e.merged_into_id is null`)).map((r) => r.id);
  }
  if (/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(v)) {
    const r = await rows<{ id: string }>(ctx, sql`select e.id from entity_keys k join entities e on e.id = k.entity_id where k.user_id = ${userId} and k.key = ${"domain:" + v} and e.merged_into_id is null`);
    if (r.length) return r.map((x) => x.id);
  }
  // name: every word must prefix-match a word of the name
  const words = v.split(/\s+/).filter(Boolean).map((w) => w.replace(/[^a-z0-9.'-]/g, "")).filter(Boolean);
  if (!words.length) return [];
  const conds = words.map((w) => sql`(lower(e.name) like ${w + "%"} or lower(e.name) like ${"% " + w + "%"})`);
  return (await rows<{ id: string }>(ctx, sql`select e.id from entities e where e.user_id = ${userId} and e.merged_into_id is null and ${sql.join(conds, sql` and `)} order by e.item_count desc limit 10`)).map((r) => r.id);
}

const ROLES: Record<string, EntityRole[] | null> = {
  from: ["from", "author", "organizer", "owner"],
  to: ["to", "cc", "attendee", "assignee"],
  with: null,
  about: ["about", "is", "mentioned"],
};

// ---------- filters ----------

function platformsFor(v: string): string[] {
  const s = v.toLowerCase().replace(/^#/, "");
  const out = new Set<string>();
  for (const [slug, name] of Object.entries(PLATFORM_NAMES)) {
    const n = name.toLowerCase();
    if (slug === s || n === s || n.replace(/\s+/g, "") === s || n.replace(/\s+/g, "-") === s) out.add(slug);
  }
  if (!out.size) {
    if (s === "outlook") { out.add("outlook-mail"); out.add("outlook-calendar"); }
    else if (s === "google" || s === "calendar") { out.add("google-calendar"); if (s === "calendar") out.add("outlook-calendar"); }
    else out.add(s);
  }
  return [...out];
}

const DONE = ["done", "closed", "closedlost", "closed lost", "lost", "completed", "canceled", "cancelled", "archived", "resolved", "won", "closedwon"];

function texts(vals: OpValue[]): string[] {
  return vals.flatMap((v) => (v.t === "text" ? [v.v] : v.t === "date" ? [v.v] : v.t === "cmp" ? [String(v.v)] : []));
}

/** The same date filter on a calendar date column ("2026-12-22"), its bounds read as dates in the reader's zone. */
function dayCond(col: SQL, v: OpValue, key: string, tz: string): SQL | null {
  const d = (iso: string) => ymdInZone(Date.parse(iso), tz);
  if (v.t === "date") {
    if (key === "before") return sql`${col} < ${d(v.resolved.from)}`;
    if (key === "after") return sql`${col} >= ${d(v.resolved.from)}`;
    return sql`(${col} >= ${d(v.resolved.from)} and ${col} < ${d(v.resolved.to)})`;
  }
  if (v.t === "range" && v.from && v.to) return sql`(${col} >= ${d(v.from)} and ${col} < ${d(v.to)})`;
  if (v.t === "cmp" && v.resolved) return sql`${col} ${sql.raw(v.op === "<=" ? "<" : v.op === ">" ? ">=" : v.op)} ${d(v.resolved)}`;
  return null;
}

function dateCond(col: SQL, v: OpValue, key: string): SQL | null {
  if (v.t === "date") {
    if (key === "before") return sql`${col} < ${v.resolved.from}::timestamptz`;
    if (key === "after") return sql`${col} >= ${v.resolved.from}::timestamptz`;
    return sql`(${col} >= ${v.resolved.from}::timestamptz and ${col} < ${v.resolved.to}::timestamptz)`;
  }
  if (v.t === "range" && v.from && v.to) return sql`(${col} >= ${v.from}::timestamptz and ${col} < ${v.to}::timestamptz)`;
  if (v.t === "cmp" && v.resolved) {
    // "<=" and ">" resolved to the day's end (exclusive), so they become "<" and ">=" (D-19)
    const op = sql.raw(v.op === "<=" ? "<" : v.op === ">" ? ">=" : v.op);
    return sql`${col} ${op} ${v.resolved}::timestamptz`;
  }
  return null;
}

/** Plan helpers that change no answer; tests turn one off to compare. */
export const PLAN_OPTS = { dateBounds: true, listing: true, listingRead: 2000 };

/** A date filter as a plain occurred_at range two days wider on each side, or null when it has no bound. */
function roughRange(v: OpValue, key: string): SQL | null {
  let lo: string | null = null, hi: string | null = null;
  if (v.t === "date") { if (key === "before") hi = v.resolved.from; else if (key === "after") lo = v.resolved.from; else { lo = v.resolved.from; hi = v.resolved.to; } }
  else if (v.t === "range") { lo = v.from ?? null; hi = v.to ?? null; }
  else if (v.t === "cmp" && v.resolved) { if (v.op === "<" || v.op === "<=") hi = v.resolved; else if (v.op === ">" || v.op === ">=") lo = v.resolved; }
  const parts: SQL[] = [];
  if (lo) parts.push(sql`i.occurred_at >= ${lo}::timestamptz - interval '2 days'`);
  if (hi) parts.push(sql`i.occurred_at < ${hi}::timestamptz + interval '2 days'`);
  return parts.length ? sql.join(parts, sql` and `) : null;
}

const DURING_START = sql`(case when i.kind = 'deal' then (i.facets->>'closeDate')::timestamptz when i.kind = 'task' then (i.facets->>'due')::timestamptz else coalesce((i.facets->>'start')::timestamptz, i.occurred_at) end)`;
const DURING_END = sql`(case when i.kind = 'deal' then (i.facets->>'closeDate')::timestamptz when i.kind = 'task' then (i.facets->>'due')::timestamptz else coalesce((i.facets->>'end')::timestamptz, i.occurred_at) end)`;

/** `extra`: a condition beyond the person, not deleted and not a directory record (a filter or a scope). */
export interface BuiltFilters {
  where: SQL; entityIds: string[]; errors: string[]; extra: boolean;
  /**
   * A "with" read from a sentence, kept apart so a listing can read it index first (perf round 3):
   * `base` is every other condition, `arms` the three ways an item can be "with" the name (linked to it,
   * linked to someone at the company, or naming it with no person linked). `where` is `base and (arms or'd)`.
   */
  soft?: { base: SQL; arms: SQL[] };
}

/**
 * `soft`: filters the box read from a sentence (D48), by their text ("with:globex.com").
 * A "with" read from words reaches a little further than a typed filter: "with Globex"
 * also finds items with someone who works at Globex, and "with Hannah" also finds an
 * item that names them but links no person at all (a note, a doc). "from" keeps the
 * sender's role: "from Priya" never lists a note that only mentions her.
 */
export async function buildFilters(ctx: EngineCtx, userId: string, parsed: ParsedQuery, opts: { scope?: ItemKind | "all"; soft?: Set<string>; tz?: string } = {}): Promise<BuiltFilters> {
  const tz = opts.tz ?? zoneOr(null);
  const conds: SQL[] = [sql`i.user_id = ${userId}`, sql`i.deleted_at is null`, sql`i.directory = false`];
  const entityIds: string[] = [];
  const errors: string[] = [];
  let softAt = -1;
  let softArms: SQL[] = [];
  if (opts.scope && opts.scope !== "all") conds.push(sql`i.kind = ${opts.scope}`);
  const byKey = new Map<string, { values: OpValue[]; negate: boolean; raw: string }[]>();
  for (const c of parsed.clauses) if (c.kind === "op") { const a = byKey.get(c.key) ?? []; a.push({ values: c.values, negate: c.negate, raw: c.raw }); byKey.set(c.key, a); }

  for (const [key, groups] of byKey) {
    // same key ORs (positives), negated clauses each AND NOT
    const pos = groups.filter((g) => !g.negate).flatMap((g) => g.values);
    const neg = groups.filter((g) => g.negate).flatMap((g) => g.values);
    const build = async (vals: OpValue[]): Promise<SQL | null> => {
      const parts: SQL[] = [];
      switch (key) {
        case "source": {
          // in:#deals is the deals channel, the same as container:deals, on every surface (web, REST, MCP)
          const vs = texts(vals);
          const chans = vs.filter((v) => v.startsWith("#")).map((v) => v.slice(1).toLowerCase()).filter(Boolean);
          const ps = vs.filter((v) => !v.startsWith("#")).flatMap(platformsFor);
          if (ps.length) parts.push(sql`i.platform in (${sql.join(ps.map((p) => sql`${p}`), sql`, `)})`);
          for (const ch of chans) parts.push(sql`(lower(coalesce(i.container, '')) like ${"%" + ch + "%"})`);
          break;
        }
        case "type": { const ks = texts(vals).flatMap((t) => TYPE_ALIASES[t.toLowerCase()] ?? []); parts.push(ks.length ? sql`i.kind in (${sql.join(ks.map((k) => sql`${k}`), sql`, `)})` : sql`false`); break; }
        case "is": for (const t of texts(vals).map((x) => x.toLowerCase())) {
          if (t === "unread") parts.push(sql`(i.facets->>'unread') = 'true'`);
          else if (t === "vip") parts.push(sql`i.lane = 'vip'`);
          else if (t === "needs-you" || t === "needs_you") parts.push(sql`i.lane = 'needs_you'`);
          else if (t === "waiting") parts.push(sql`i.lane = 'waiting'`);
          else if (t === "mine") parts.push(sql`exists (select 1 from entity_links l join entities e on e.id = l.entity_id where l.item_id = i.id and e.is_self and l.role in ('owner','assignee','organizer','author','from'))`);
          else if (t === "open") parts.push(sql`(i.status is null or lower(i.status) not in (${sql.join(DONE.map((d) => sql`${d}`), sql`, `)}))`);
          // the engine's clock, never the database's: both agree in production, and the aged-sample
          // checks move only the engine's (scripts/aged)
          else if (t === "upcoming") parts.push(sql`(i.kind = 'event' and coalesce((i.facets->>'start')::timestamptz, i.occurred_at) > ${ctx.now()})`);
          else if (t === "past") parts.push(sql`i.occurred_at < ${ctx.now()}`);
        } break;
        case "from": case "to": case "with": case "about": {
          const ids = (await Promise.all(texts(vals).map((t) => resolveEntityValue(ctx, userId, t)))).flat();
          entityIds.push(...ids);
          if (!ids.length) { parts.push(sql`false`); break; }
          const roles = ROLES[key];
          parts.push(roles
            ? sql`exists (select 1 from entity_links l where l.item_id = i.id and l.entity_id in (${sql.join(ids.map((x) => sql`${x}`), sql`, `)}) and l.role in (${sql.join(roles.map((r) => sql`${r}`), sql`, `)}))`
            : sql`exists (select 1 from entity_links l where l.item_id = i.id and l.entity_id in (${sql.join(ids.map((x) => sql`${x}`), sql`, `)}))`);
          break;
        }
        // an all-day event is a calendar date: compared as one in the reader's zone, never as UTC midnight (audit D-04)
        case "before": case "after": case "on": for (const v of vals) {
          const c = dateCond(sql`i.occurred_at`, v, key); const d = dayCond(sql`i.local_date`, v, key, tz);
          // the same range two days wider on occurred_at as well (an all-day date is within a day of its instant):
          // it changes no answer, and lets the planner estimate the range and read it from the time index (E-01)
          const wide = c && d && PLAN_OPTS.dateBounds ? roughRange(v, key) : null;
          if (c && d) parts.push(sql`(case when i.kind = 'event' and i.local_date is not null then ${d} else ${c} end)${wide ? sql` and ${wide}` : sql``}`); else if (c) parts.push(c);
        } break;
        case "updated": for (const v of vals) { const c = dateCond(sql`coalesce(i.updated_at, i.occurred_at)`, v, v.t === "cmp" ? "cmp" : "on"); if (c) parts.push(c); } break;
        case "during": for (const v of vals) {
          const r = v.t === "date" ? v.resolved : v.t === "range" ? { from: v.from, to: v.to } : null;
          // an event by its start and end; a deal by its close date and a task by its due date when it has one
          // a deal with no close date or a task with no due date is not "closing" or "due" in any range (polish item 6)
          // an end is exclusive (a Google all-day event ends the next midnight); a single moment (a close date) counts from its start (D-04)
          if (r) {
            const a = ymdInZone(Date.parse(r.from), tz), b = ymdInZone(Date.parse(r.to), tz);
            // a date with no time of day (a due or close date, an all-day event) by its calendar dates in the reader's zone;
            // an all-day event's end is the day after its last day (audit D-04)
            parts.push(sql`(case when i.local_date is not null then (i.local_date < ${b} and (case when i.kind = 'event' and i.occurred_end is not null then to_char(i.occurred_end at time zone 'UTC', 'YYYY-MM-DD') > ${a} else i.local_date >= ${a} end))
              else (${DURING_START} < ${r.to}::timestamptz and (${DURING_END} > ${r.from}::timestamptz or (${DURING_END} = ${DURING_START} and ${DURING_START} >= ${r.from}::timestamptz))) end)`);
          }
        } break;
        case "has": for (const t of texts(vals).map((x) => x.toLowerCase())) {
          if (t === "attachment") parts.push(sql`(i.facets->>'hasAttachment') = 'true'`);
          else if (t === "link") parts.push(sql`i.body ~ 'https?://'`);
          else if (t === "joinurl") parts.push(sql`(i.facets ? 'joinUrl')`);
          else if (t === "transcript") parts.push(sql`(i.facets->>'hasTranscript') = 'true'`);
        } break;
        case "status": for (const t of texts(vals)) parts.push(sql`lower(coalesce(i.status, '')) like ${t.toLowerCase() + "%"}`); break;
        case "stage": for (const t of texts(vals)) parts.push(sql`(lower(coalesce(i.facets->>'stage', i.status, '')) like ${t.toLowerCase() + "%"})`); break;
        case "lane": for (const t of texts(vals)) parts.push(sql`i.lane = ${t.toLowerCase().replace("-", "_")}`); break;
        // which account of a platform (two Gmails): account:dana@acme.dev, or any part of it (account:acme.dev)
        case "account": { const ts = texts(vals).map((t) => `%${t.toLowerCase()}%`); if (ts.length) parts.push(sql`i.source_id in (select s.id from sources s where ${sql.join(ts.map((t) => sql`lower(s.connection_label) like ${t}`), sql` or `)})`); break; }
        case "label": for (const t of texts(vals)) parts.push(sql`exists (select 1 from unnest(i.labels) lb where lower(lb) = ${t.toLowerCase()})`); break;
        case "container": for (const t of texts(vals)) parts.push(sql`(lower(coalesce(i.container, '')) like ${"%" + t.toLowerCase() + "%"})`); break;
        case "amount": for (const v of vals) if (v.t === "cmp" && typeof v.v === "number") parts.push(sql`((i.facets->>'amount') ~ '^-?[0-9.]+$' and (i.facets->>'amount')::numeric ${sql.raw(v.op)} ${v.v})`); break;
        case "id": for (const t of texts(vals)) parts.push(sql`(i.id = ${t} or i.external_id = ${t} or lower(i.facets->>'key') = ${t.toLowerCase()})`); break;
      }
      return parts.length ? sql`(${sql.join(parts, sql` or `)})` : null;
    };
    let p = pos.length ? await build(pos) : null;
    const soft = groups.filter((g) => !g.negate && opts.soft?.has(g.raw)).flatMap((g) => g.values);
    // "from" honours the sender's role even when read from words ("from Priya" is never a note that
    // only mentions her); only "with" and "about" reach further (D48, final review 2026-11-12)
    if (p && soft.length && key === "with") {
      const more = await softReach(ctx, userId, texts(soft), ROLES[key]);
      if (more.length) { softAt = conds.length; softArms = [p, ...more]; p = sql`(${sql.join([p, ...more], sql` or `)})`; }
    }
    if (p) conds.push(p);
    if (neg.length) { const n = await build(neg); if (n) conds.push(sql`not ${n}`); }
  }
  const soft = softAt >= 0 ? { base: sql.join(conds.filter((_, i) => i !== softAt), sql` and `), arms: softArms } : undefined;
  return { where: sql.join(conds, sql` and `), entityIds: [...new Set(entityIds)], errors, extra: conds.length > 3, ...(soft ? { soft } : {}) };
}

/** The extra reach of a name read from a sentence (see buildFilters). */
async function softReach(ctx: EngineCtx, userId: string, values: string[], roles: EntityRole[] | null): Promise<SQL[]> {
  const ids = (await Promise.all(values.map((t) => resolveEntityValue(ctx, userId, t)))).flat();
  if (!ids.length) return [];
  const ents = await rows<{ id: string; type: "person" | "company"; name: string }>(ctx, sql`select id, type, name from entities where id in (${sql.join(ids.map((x) => sql`${x}`), sql`, `)}) and not is_self`);
  const parts: SQL[] = [];
  const companies = ents.filter((e) => e.type === "company").map((e) => e.id);
  if (companies.length) {
    const roleCond = roles ? sql` and l.role in (${sql.join(roles.map((r) => sql`${r}`), sql`, `)})` : sql``;
    parts.push(sql`exists (select 1 from entity_links l join entities pe on pe.id = l.entity_id where l.item_id = i.id and pe.company_id in (${sql.join(companies.map((x) => sql`${x}`), sql`, `)})${roleCond})`);
  }
  // a person by first name, a company by its name, in an item that links no person
  const names = [...new Set(ents.map((e) => (e.type === "person" ? e.name.split(/\s+/)[0]! : e.name)).filter((n) => n.length > 1))];
  if (names.length) {
    const mention = sql.join(names.map((n) => sql`i.tsv @@ plainto_tsquery('english', ${n})`), sql` or `);
    parts.push(sql`(not exists (select 1 from entity_links lx join entities ex on ex.id = lx.entity_id where lx.item_id = i.id and ex.type = 'person') and (${mention}))`);
  }
  return parts;
}

/** Exact tab and tool counts over a larger listing get this long before they fall back to the items read. */
export const LISTING_COUNT_MS = 250;

/**
 * The items a filter-only listing orders and counts, read index first and bounded (perf round 3).
 * A "with" read from a sentence runs as its arms, each newest first and capped; any other filter
 * is read newest first by date, capped. Under the caps the set is exactly the filters' set, so the
 * page and the counts are unchanged; past them `partial` is true and the set is the newest items
 * (`wide` when a read "with" arm was past its cap).
 */
export async function listingSet(ctx: EngineCtx, f: BuiltFilters, cap = PLAN_OPTS.listingRead): Promise<{ where: SQL; partial: boolean; n: number; wide: boolean }> {
  let where = f.where;
  let partial = false;
  let wide = false;
  if (f.soft) {
    const base = f.soft.base;
    const arms = await Promise.all(f.soft.arms.map((a) => rows<{ id: string }>(ctx, sql`
      select i.id from items i where ${base} and ${a} order by i.occurred_at desc nulls last limit ${cap + 1}`)));
    if (arms.some((a) => a.length > cap)) partial = wide = true;
    const ids = [...new Set(arms.flatMap((a) => a.slice(0, cap).map((r) => r.id)))];
    where = ids.length ? sql`i.id in (${sql.join(ids.map((x) => sql`${x}`), sql`, `)})` : sql`false`;
  }
  const r = await rows<{ id: string }>(ctx, sql`select i.id from items i where ${where} order by i.occurred_at desc nulls last limit ${cap + 1}`);
  if (r.length > cap) partial = true;
  const ids = r.slice(0, cap).map((x) => x.id);
  return { where: ids.length ? sql`i.id in (${sql.join(ids.map((x) => sql`${x}`), sql`, `)})` : sql`false`, partial, n: ids.length, wide };
}

/** What a person reads when a listing was read from its newest items only. */
function partialNote(countsExact: boolean): NonNullable<SearchResponse["partial"]> {
  const n = PLAN_OPTS.listingRead.toLocaleString("en-US");
  return {
    reason: "newest", read: PLAN_OPTS.listingRead, countsExact,
    text: `More than ${n} items match, so this list comes from the newest ${n} by date${countsExact ? "" : ", and so do the counts"}. Add a word, a person or a date to narrow it.`,
  };
}

/** Counts by kind and tool for a where, given `ms` before it gives up (null) so a page never waits on a count. */
async function countsWithin(ctx: EngineCtx, where: SQL, ms: number): Promise<{ kind: ItemKind; platform: string; n: number }[] | null> {
  try {
    return await ctx.db.transaction(async (tx) => {
      await tx.execute(sql.raw(`set local statement_timeout = ${Math.max(1, Math.round(ms))}`));
      return (await tx.execute(sql`select i.kind, i.platform, count(*)::int as n from items i where ${where} group by 1, 2`)).rows as { kind: ItemKind; platform: string; n: number }[];
    });
  } catch (e) {
    if ((e as { code?: string; cause?: { code?: string } }).code === "57014" || (e as { cause?: { code?: string } }).cause?.code === "57014") return null;
    throw e;
  }
}

// ---------- the search ----------

interface ItemRowLite {
  id: string; kind: ItemKind; platform: string; source_id: string; title: string; snippet: string | null; body: string; url: string | null;
  container: string | null; group_key: string | null; status: string | null; facets: ItemFacets; occurred_at: Date | string; updated_at: Date | string | null;
  lane: Lane | null; importance: number | null;
  /** Named times (migration 0006) and the raw record, when the row came from the items table. */
  raw_item_id?: string; created_at_src?: Date | string | null; occurred_end?: Date | string | null; due_at?: Date | string | null;
  src_tz?: string | null; date_kind?: string | null; local_date?: string | null; first_seen_at?: Date | string | null;
}

const queries = new Map<string, { userId: string; q: string; at: number; ids: string[]; alias?: Map<string, string>; rows: ResultRow[]; understand: boolean; tz: string | null }>();

export function rememberedQuery(queryId: string): { userId: string; q: string; ids: string[]; alias?: Map<string, string>; rows: ResultRow[]; understand: boolean; tz: string | null } | null {
  const hit = queries.get(queryId);
  if (!hit || Date.now() - hit.at > 600_000) return null;
  return hit;
}

let trgm: boolean | null = null;
async function hasTrgm(ctx: EngineCtx): Promise<boolean> {
  if (trgm !== null) return trgm;
  const r = await rows<{ ok: boolean }>(ctx, sql`select exists (select 1 from pg_extension where extname = 'pg_trgm') as ok`);
  trgm = !!r[0]?.ok;
  return trgm;
}

/** At most this many items with a read sentence's leftover words, against many more under its filters alone: the filters' items follow them. */
export const FEW_WORD_HITS = 2;

/** Words too small to name as "the words no result had". */
const SMALL_WORDS = new Set(["a", "an", "the", "of", "to", "in", "on", "at", "by", "for", "from", "with", "about", "and", "or", "is", "are", "was", "it", "my", "me", "i", "this", "that"]);

export function terms(text: string): string[] {
  return text.toLowerCase().replace(/"/g, " ").split(/\s+/).filter((w) => w && w !== "or" && !w.startsWith("-")).map((w) => w.replace(/[^a-z0-9@.'-]/g, "")).filter((w) => w.length >= 2);
}

export function highlights(s: string | null, ts: string[]): [number, number][] {
  if (!s || !ts.length) return [];
  const out: [number, number][] = [];
  const low = s.toLowerCase();
  for (const t of ts) {
    const stem = t.length > 4 ? t.slice(0, Math.max(4, t.length - 2)) : t;
    let i = 0;
    for (;;) {
      const j = low.indexOf(stem, i);
      if (j < 0) break;
      if (j === 0 || !/[a-z0-9]/.test(low[j - 1]!)) {
        let e = j + stem.length;
        while (e < low.length && /[a-z0-9]/.test(low[e]!)) e++;
        out.push([j, e]);
      }
      i = j + stem.length;
    }
  }
  out.sort((a, b) => a[0] - b[0]);
  const merged: [number, number][] = [];
  for (const h of out) { const last = merged[merged.length - 1]; if (last && h[0] <= last[1]) last[1] = Math.max(last[1], h[1]); else merged.push([...h]); }
  return merged;
}

function iso(d: Date | string | null): string | null {
  if (!d) return null;
  return d instanceof Date ? d.toISOString() : new Date(d).toISOString();
}

export function contextFor(r: { kind: ItemKind; facets: ItemFacets; container: string | null; status: string | null }, people: string[]): string | null {
  const f = r.facets as Record<string, unknown>;
  switch (r.kind) {
    case "email_thread": return [people[0], f.messageCount && Number(f.messageCount) > 1 ? `(${f.messageCount})` : null].filter(Boolean).join(" ") || null;
    case "deal": return [f.stage ?? r.status, typeof f.amount === "number" || typeof f.amount === "string" ? `${f.currency && f.currency !== "USD" ? f.currency + " " : "$"}${Number(f.amount).toLocaleString("en-US")}` : null].filter(Boolean).join(" · ") || null;
    case "message": return [r.container, people[0]].filter(Boolean).join(" · ") || null;
    case "task": return [f.key, f.state ?? r.status].filter(Boolean).join(" · ") || null;
    case "person": return [f.jobTitle, f.companyName].filter(Boolean).join(" at ") || null;
    case "event": return (f.location as string | undefined) ?? null;
    default: return r.container ?? r.status ?? null;
  }
}

async function peopleFor(ctx: EngineCtx, ids: string[]): Promise<Map<string, ResultRow["people"]>> {
  const m = new Map<string, ResultRow["people"]>();
  if (!ids.length) return m;
  const r = await rows<{ item_id: string; entity_id: string; name: string; role: EntityRole; avatar_url: string | null }>(ctx, sql`
    select l.item_id, e.id as entity_id, e.name, l.role, e.avatar_url
    from entity_links l join entities e on e.id = l.entity_id
    where l.item_id in (${sql.join(ids.map((x) => sql`${x}`), sql`, `)}) and e.type = 'person' and e.merged_into_id is null
    order by case l.role when 'from' then 0 when 'author' then 1 when 'organizer' then 2 when 'is' then 3 else 4 end, e.is_self, e.name`);
  for (const x of r) {
    const a = m.get(x.item_id) ?? [];
    if (!a.some((p) => p.entityId === x.entity_id) && a.length < 6) a.push({ entityId: x.entity_id, name: x.name, role: x.role, avatarUrl: x.avatar_url });
    m.set(x.item_id, a);
  }
  return m;
}

type FusedEntry = FusedRank & { score: number; group: number; rerank?: number | null; alsoIn?: string[]; exact?: ResultRow["exact"] };

/**
 * Each row's place in its thread (audit D, LAUNCH-CONTRACT `position`): the other items of the same
 * conversation in one source (its group key: a Slack thread, an Outlook conversation, Linear comments
 * on one issue), in time order, with the ids before and after it. A mail thread kept as one item is
 * its last message: n of its message count.
 */
async function threadPositions(ctx: EngineCtx, items: ItemRowLite[]): Promise<Map<string, ResultRow["position"]>> {
  const out = new Map<string, ResultRow["position"]>();
  const keyed = items.filter((i) => i.group_key && i.group_key !== (i as { external_id?: string }).external_id);
  if (keyed.length) {
    const pairs = [...new Map(keyed.map((i) => [`${i.source_id}\u0000${i.group_key}`, i])).values()];
    const r = await rows<{ id: string; source_id: string; group_key: string }>(ctx, sql`select i.id, i.source_id, i.group_key from items i
      where i.deleted_at is null and (i.source_id, i.group_key) in (${sql.join(pairs.map((p) => sql`(${p.source_id}, ${p.group_key})`), sql`, `)})
      order by ${MOMENT_SQL}, i.id`);
    const groups = new Map<string, string[]>();
    for (const x of r) { const k = `${x.source_id}\u0000${x.group_key}`; groups.set(k, [...(groups.get(k) ?? []), x.id]); }
    for (const i of keyed) {
      const g = groups.get(`${i.source_id}\u0000${i.group_key}`) ?? [];
      const n = g.indexOf(i.id);
      if (g.length > 1 && n >= 0) out.set(i.id, { in: "thread", n: n + 1, of: g.length, prev: g[n - 1] ?? null, next: g[n + 1] ?? null });
    }
  }
  for (const i of items) {
    const c = Number((i.facets as { messageCount?: unknown }).messageCount ?? 0);
    if (!out.has(i.id) && i.kind === "email_thread" && c > 1) out.set(i.id, { in: "thread", n: c, of: c, prev: null, next: null });
  }
  return out;
}

/** How rows are written for their reader: the zone, now, which sources are not current, and the person's own addresses. */
export interface RowTimeOpts { tz?: string; now?: number; stale?: Set<string>; self?: Set<string> }

/** Every address the person writes from: each connected account's own, and every address on their own person record. */
export async function selfAddressesOf(ctx: EngineCtx, userId: string | null): Promise<Set<string>> {
  if (!userId) return new Set();
  const r = await rows<{ v: string }>(ctx, sql`select lower(value) as v from self_addresses where user_id = ${userId} and kind = 'email'
    union select lower(substr(k.key, 7)) from entity_keys k join entities e on e.id = k.entity_id where e.user_id = ${userId} and e.is_self and k.key like 'email:%'`);
  return new Set(r.map((x) => x.v));
}

export async function toResultRows(ctx: EngineCtx, items: ItemRowLite[], fused: Map<string, FusedEntry>, ts: string[], time: RowTimeOpts = {}): Promise<ResultRow[]> {
  const tz = time.tz ?? zoneOr(null);
  const nowMs = time.now ?? ctx.now().getTime();
  let stale = time.stale;
  if (!stale && items.length) {
    const ids = [...new Set(items.map((i) => i.source_id))];
    const r = (await ctx.db.execute(sql`select user_id from sources where id = ${ids[0]!}`)).rows as { user_id: string }[];
    stale = r[0] ? staleSourceIds(freshnessOf(await sourceClocks(ctx, r[0].user_id), nowMs, tz)) : new Set();
  }
  const ppl = await peopleFor(ctx, items.map((i) => i.id));
  // a platform with two accounts (two Gmails) names the account: "Gmail · dana@acme.dev"
  const srcIds = [...new Set(items.map((i) => i.source_id))];
  const srcNames = new Map<string, string>();
  if (srcIds.length) {
    const src = await rows<{ id: string; platform: string; label: string | null; accounts: number }>(ctx, sql`
      select s.id, s.platform, s.connection_label as label,
        (select count(distinct o.connection_key)::int from sources o where o.user_id = s.user_id and o.platform = s.platform and o.connection_key not like 'pending:%') as accounts
      from sources s where s.id in (${sql.join(srcIds.map((x) => sql`${x}`), sql`, `)})`);
    for (const s of src) if (s.accounts > 1 && s.label) srcNames.set(s.id, `${platformName(s.platform)} · ${s.label}`);
  }
  // when a sync last read each one (the raw record's fetch time): times.lastSynced
  const rawIds = items.map((i) => (i as { raw_item_id?: string }).raw_item_id).filter((x): x is string => !!x);
  const fetched = new Map(rawIds.length ? (await rows<{ id: string; fetched_at: Date | string }>(ctx, sql`select id, fetched_at from raw_items where id in (${sql.join(rawIds.map((x) => sql`${x}`), sql`, `)})`)).map((x) => [x.id, x.fetched_at]) : []);
  const positions = await threadPositions(ctx, items);
  const self = time.self ?? await selfAddressesOf(ctx, items.length ? (await rows<{ user_id: string }>(ctx, sql`select user_id from sources where id = ${items[0]!.source_id}`))[0]?.user_id ?? null : null);
  return items.map((i) => {
    const f = fused.get(i.id);
    const people = ppl.get(i.id) ?? [];
    const sourceName = srcNames.get(i.source_id) ?? platformName(i.platform);
    const t = timeOf({ ...i, last_synced_at: fetched.get((i as { raw_item_id?: string }).raw_item_id ?? "") ?? null }, { tz, now: nowMs, self });
    return {
      id: i.id, kind: i.kind, platform: i.platform, sourceId: i.source_id, sourceName, logoUrl: logoUrl(i.platform),
      title: i.title, titleHighlights: highlights(i.title, ts),
      context: contextFor(i, people.filter((p) => p.role === "from" || p.role === "author" || p.role === "organizer").map((p) => p.name)),
      snippet: i.snippet, snippetHighlights: highlights(i.snippet, ts),
      occurredAt: iso(i.occurred_at)!, updatedAt: iso(i.updated_at), url: safeLink(i.url), people, facets: safeFacets(i.facets), lane: i.lane, importance: i.importance,
      groupCount: f?.group ?? 1, ...(f?.alsoIn?.length ? { alsoIn: f.alsoIn } : {}), ...(f?.exact ? { exact: f.exact } : {}), score: f?.score ?? 0, ranks: { kw: f?.kw ?? null, vec: f?.vec ?? null, title: f?.title ?? null, rerank: f?.rerank ?? null },
      when: t.when, times: t.times, position: positions.get(i.id) ?? null, stale: stale?.has(i.source_id) ?? false, upcoming: t.upcoming,
    };
  });
}

async function entityStrip(ctx: EngineCtx, userId: string, text: string, named: string[]): Promise<EntityChip[]> {
  const ids = new Set(named.filter(Boolean));
  // "who is Priya Shah" names Priya Shah: the question words are not part of the name
  const nameText = withoutFiller(text);
  if (nameText.trim()) {
    const r = await rows<{ id: string }>(ctx, sql`
      select id from entities where user_id = ${userId} and merged_into_id is null and item_count > 0
        and tsv @@ plainto_tsquery('simple', search_unaccent(${nameText}))
      order by item_count desc limit 3`);
    for (const x of r) ids.add(x.id);
  }
  if (!ids.size) return [];
  return entityChips(ctx, [...ids].slice(0, 3));
}

export async function entityChips(ctx: EngineCtx, ids: string[]): Promise<EntityChip[]> {
  if (!ids.length) return [];
  const r = await rows<{ id: string; type: "person" | "company"; name: string; title: string | null; domain: string | null; avatar_url: string | null; company: string | null; is_self: boolean; primary_email: string | null }>(ctx, sql`
    select e.id, e.type, e.name, e.title, e.domain, e.avatar_url, e.is_self, e.primary_email, c.name as company
    from entities e left join entities c on c.id = e.company_id
    where e.id in (${sql.join(ids.map((x) => sql`${x}`), sql`, `)})`);
  const order = new Map(ids.map((x, i) => [x, i]));
  // the card says what the page it opens says: one count, one place (entity-items.ts)
  const stats = await entityItemStats(ctx, r.map((e) => e.id));
  return r.sort((a, b) => order.get(a.id)! - order.get(b.id)!).map((e) => ({
    id: e.id, type: e.type, name: e.name, subtitle: e.type === "person" ? [e.title, e.company].filter(Boolean).join(", ") || null : e.domain,
    avatarUrl: e.avatar_url, logoUrl: null, itemCount: stats.get(e.id)?.count ?? 0, sources: stats.get(e.id)?.platforms ?? [], isSelf: !!e.is_self, email: e.primary_email,
  }));
}

// ---------- exact matches, people, typos (D42, D43) ----------

const EMAIL_RE = /^[^\s@"]+@[^\s@"]+\.[a-z]{2,}$/i;
const DOMAIN_RE = /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/i;
/** An external id looks like a key: one token with a digit in it (ACME-311, ENG-1210, INV-0042). */
const ID_RE = /^[a-z0-9][\w.:#/-]*\d[\w.:#/-]*$/i;

export interface ExactHit { itemIds: string[]; entityIds: string[]; why: NonNullable<ResultRow["exact"]> | null }

/** The text the exact lane reads: one quoted phrase, or the free words when there are 1 to 5. */
export function exactTarget(parsed: ParsedQuery): string | null {
  const free = parsed.clauses.filter((c) => c.kind === "word" || c.kind === "phrase");
  if (!free.length || free.some((c) => (c as { negate: boolean }).negate) || parsed.clauses.some((c) => c.kind === "or")) return null;
  const phrases = free.filter((c) => c.kind === "phrase");
  if (phrases.length === 1 && free.length === 1) return (phrases[0] as { value: string }).value.trim() || null;
  if (phrases.length) return null;
  // "who is Priya Shah" looks for Priya Shah
  const t = withoutFiller(free.map((c) => (c as { value: string }).value).join(" ").trim());
  return t && t.split(/\s+/).length <= 5 ? t : null;
}

/** Items to put ahead of fusion: the record of the person or company an email, domain or whole name names, or an item by its external id. */
export async function exactLane(ctx: EngineCtx, userId: string, target: string, where: SQL): Promise<ExactHit> {
  const v = target.trim().toLowerCase();
  const none: ExactHit = { itemIds: [], entityIds: [], why: null };
  if (!v) return none;
  const keyed = async (key: string) => (await rows<{ id: string }>(ctx, sql`select e.id from entity_keys k join entities e on e.id = k.entity_id where k.user_id = ${userId} and k.key = ${key} and e.merged_into_id is null`)).map((r) => r.id);
  let entityIds: string[] = [];
  let why: ExactHit["why"] = null;
  if (EMAIL_RE.test(v)) { entityIds = await keyed(`email:${v}`); why = "email"; }
  else if (DOMAIN_RE.test(v) && !/\s/.test(v)) { entityIds = await keyed(`domain:${v.replace(/^www\./, "")}`); why = "domain"; }
  let itemIds: string[] = [];
  if (!entityIds.length && ID_RE.test(v) && !EMAIL_RE.test(v)) {
    itemIds = (await rows<{ id: string }>(ctx, sql`select i.id from items i where ${where} and (lower(i.external_id) = ${v} or lower(i.facets->>'key') = ${v}) order by i.occurred_at desc limit 5`)).map((r) => r.id);
    if (itemIds.length) return { itemIds, entityIds: [], why: "id" };
  }
  if (!entityIds.length && /[a-z]/.test(v) && v.split(/\s+/).length >= 2 && !EMAIL_RE.test(v)) {
    entityIds = (await rows<{ id: string }>(ctx, sql`select id from entities where user_id = ${userId} and merged_into_id is null and item_count > 0 and lower(name) = ${v} order by item_count desc limit 3`)).map((r) => r.id);
    why = entityIds.length ? "name" : null;
  }
  if (!entityIds.length) return none;
  // the person's or company's own records (role is), the busiest platform first
  itemIds = (await rows<{ id: string }>(ctx, sql`
    select i.id from entity_links l join items i on i.id = l.item_id
    where l.entity_id in (${sql.join(entityIds.map((x) => sql`${x}`), sql`, `)}) and l.role = 'is' and ${where}
    order by case ${sql.join(entityIds.map((x, n) => sql`when l.entity_id = ${x} then ${n}`), sql` `)} else ${entityIds.length} end, i.updated_at desc nulls last limit 10`)).map((r) => r.id);
  return { itemIds, entityIds, why };
}

/** Did you mean: the entity whose name is closest to a 1 to 3 word text (pg_trgm), when nothing named one. */
export async function nearestEntity(ctx: EngineCtx, userId: string, text: string): Promise<string | null> {
  const v = text.trim().toLowerCase().replace(/"/g, "");
  const n = v.split(/\s+/).filter(Boolean).length;
  if (n < 1 || n > 3 || v.length < 4 || !/[a-z]/.test(v) || !(await hasTrgm(ctx))) return null;
  const r = await rows<{ id: string; lname: string }>(ctx, sql`
    select id, lower(name) as lname from entities where user_id = ${userId} and merged_into_id is null and item_count > 0
      and similarity(lower(name), ${v}) >= ${DID_YOU_MEAN_MIN}
    order by similarity(lower(name), ${v}) desc, item_count desc limit 1`);
  return r[0] && r[0].lname !== v ? r[0].id : null;
}

/** Edit distance with one swap of two neighbours counting as one edit (Damerau, optimal string alignment). */
export function editDistance(a: string, b: string): number {
  const d: number[][] = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array<number>(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0]![j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) {
    const c = a[i - 1] === b[j - 1] ? 0 : 1;
    d[i]![j] = Math.min(d[i - 1]![j]! + 1, d[i]![j - 1]! + 1, d[i - 1]![j - 1]! + c);
    if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i]![j] = Math.min(d[i]![j]!, d[i - 2]![j - 2]! + 1);
  }
  return d[a.length]![b.length]!;
}

/**
 * Did you mean, by spelling: a one-word text one or two edits from a person's first name
 * or a company name ("Prya" is Priya Shah), the busiest first. Trigrams miss short names.
 */
export function nearestByName(entities: { id: string; type: string; name: string; itemCount?: number; isSelf?: boolean }[], text: string): string | null {
  const v = fold(text.trim().replace(/"/g, ""));
  if (!/^[\p{L}'-]{4,}$/u.test(v)) return null;
  const max = v.length >= 7 ? 2 : 1;
  let best: { id: string; n: number } | null = null;
  for (const e of entities) {
    if (e.isSelf) continue;
    const words = fold(e.name).split(/\s+/);
    const key = e.type === "person" ? words[0]! : fold(e.name);
    if (key === v || words.includes(v)) return null; // the text is a name already
    if (Math.abs(key.length - v.length) > max || editDistance(key, v) > max) continue;
    if (!best || (e.itemCount ?? 0) > best.n) best = { id: e.id, n: e.itemCount ?? 0 };
  }
  return best?.id ?? null;
}

/** Companies' names, folded, for telling that two deals with one title name the same company. */
async function companyNames(ctx: EngineCtx, userId: string): Promise<string[]> {
  return (await vocabFor(ctx, userId)).entities.filter((e) => e.type === "company").map((e) => normTitle(e.name)).filter((n) => n.length > 2);
}

const normTitle = (t: string) => fold(t).replace(/[^\p{L}\p{N}]+/gu, " ").trim();

/**
 * Two records that are clearly one thing kept in two tools: a deal (or a doc page) with the
 * same title that names one of the person's companies ("Hooli design partner" in Attio and
 * in HubSpot). Null when there is nothing safe to fold by. Only folded across platforms.
 */
export function sameRecordKey(it: { kind: string; title: string }, companies: string[]): string | null {
  if (it.kind !== "deal") return null;
  const t = normTitle(it.title);
  if (!t || !companies.some((c) => new RegExp(`(^| )${c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}( |$)`).test(t))) return null;
  return `${it.kind}\u0000${t}`;
}

/**
 * One row per person or company and per record kept in two tools, the first row kept and
 * the others as its "also in" badges: for lists that do not come from a search (a person's
 * or company's own timeline).
 */
export async function collapseSame(ctx: EngineCtx, userId: string, rows: ResultRow[]): Promise<ResultRow[]> {
  const ents = await recordEntities(ctx, rows.filter((r) => r.kind === "person" || r.kind === "company").map((r) => r.id));
  const companies = await companyNames(ctx, userId);
  const thingOf = await thingIdsOf(ctx.db, userId, rows.map((r) => r.id));
  const seen = new Map<string, ResultRow>();
  const out: ResultRow[] = [];
  for (const r of rows) {
    const e = ents.get(r.id);
    const th = thingOf.get(r.id);
    const key = th ? `t\u0000${th}` : e ? `e\u0000${e.entityId}` : sameRecordKey(r, companies);
    const best = key ? seen.get(key) : undefined;
    if (best && (th || e || best.platform !== r.platform)) {
      if (r.platform !== best.platform && !(best.alsoIn ?? []).includes(r.platform)) best.alsoIn = [...(best.alsoIn ?? []), r.platform];
      best.groupCount = (best.groupCount ?? 1) + 1;
      continue;
    }
    const copy = { ...r };
    if (key && !best) seen.set(key, copy);
    out.push(copy);
  }
  return withThings(ctx, userId, out, thingOf);
}

/** For person and company items: which entity each one is, and whether anything but records mentions it. */
async function recordEntities(ctx: EngineCtx, ids: string[]): Promise<Map<string, { entityId: string; lone: boolean }>> {
  const m = new Map<string, { entityId: string; lone: boolean }>();
  if (!ids.length) return m;
  const r = await rows<{ item_id: string; entity_id: string; lone: boolean }>(ctx, sql`
    select distinct on (l.item_id) l.item_id, l.entity_id,
      not exists (select 1 from entity_links l2 join items j on j.id = l2.item_id where l2.entity_id = l.entity_id and j.kind not in ('person', 'company') and j.deleted_at is null and j.directory = false) as lone
    from entity_links l join entities e on e.id = l.entity_id
    where l.item_id in (${sql.join(ids.map((x) => sql`${x}`), sql`, `)}) and l.role = 'is' and e.merged_into_id is null
    order by l.item_id, e.item_count desc`);
  for (const x of r) m.set(x.item_id, { entityId: x.entity_id, lone: !!x.lone });
  return m;
}

/** The whole text as words, lowercased, for the exact title test. */
function phraseOf(parsed: ParsedQuery): string | null {
  const ph = parsed.clauses.find((c) => c.kind === "phrase" && !c.negate) as { value: string } | undefined;
  if (ph) return ph.value.toLowerCase().replace(/\s+/g, " ").trim() || null;
  const words = parsed.clauses.filter((c) => c.kind === "word" && !c.negate).map((c) => (c as { value: string }).value.toLowerCase());
  return words.length >= 2 && !parsed.clauses.some((c) => c.kind === "or") ? words.join(" ") : null;
}

export function titleBonus(title: string, phrase: string | null): number {
  if (!phrase) return 0;
  const t = title.toLowerCase().replace(/\s+/g, " ").trim();
  if (t === phrase) return EXACT_TITLE_BONUS;
  const esc = phrase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(^|[^a-z0-9])${esc}($|[^a-z0-9])`).test(t) ? EXACT_TITLE_BONUS / 2 : 0;
}

/**
 * Gives every row its Thing fields (LAUNCH-CONTRACT): a folded row takes its thing's id, sources
 * and members; a lone item is a thing of one. Unconsolidated rows keep their item id and carry
 * `thingId` and their own `mergedBecause`.
 */
export async function withThings(ctx: EngineCtx, userId: string, list: ResultRow[], thingOf: Map<string, string>, consolidate = true): Promise<ResultRow[]> {
  if (!list.length) return list;
  const views = await thingViews(ctx.db, userId, [...new Set(list.map((r) => thingOf.get(r.id)).filter((x): x is string => !!x))],
    consolidate ? new Map(list.filter((r) => thingOf.has(r.id)).map((r) => [thingOf.get(r.id)!, r.id])) : new Map());
  const srcIds = [...new Set(list.map((r) => r.sourceId))];
  const acc = new Map((await rows<{ id: string; label: string | null }>(ctx, sql`select id, connection_label as label from sources where id in (${sql.join(srcIds.map((x) => sql`${x}`), sql`, `)})`)).map((x) => [x.id, x.label]));
  // the people and companies each row is about, its copies' included (a deal is about its company)
  const memberIds = [...new Set(list.flatMap((r) => [r.id, ...(views.get(thingOf.get(r.id) ?? "")?.memberIds ?? [])]))];
  const ents = await rows<{ item_id: string; entity_id: string }>(ctx, sql`select distinct l.item_id, coalesce(e.merged_into_id, e.id) as entity_id from entity_links l join entities e on e.id = l.entity_id
    where l.item_id in (${sql.join(memberIds.map((x) => sql`${x}`), sql`, `)})`);
  const entsOf = (ids: string[]) => [...new Set(ents.filter((x) => ids.includes(x.item_id)).map((x) => x.entity_id))];
  return list.map((r) => {
    const v0 = views.get(thingOf.get(r.id) ?? "");
    const entityIds = entsOf(v0 && consolidate ? v0.memberIds : [r.id]);
    return withEnts(entityIds, r, v0);
  });
  function withEnts(entityIds: string[], r: ResultRow, v: ThingViewT | undefined): ResultRow {
    return { ...one(r, v), entityIds };
  }
  function one(r: ResultRow, v: ThingViewT | undefined): ResultRow {
    const self = { id: r.id, platform: r.platform, account: acc.get(r.sourceId) ?? null, sourceName: r.sourceName, role: "record" as const, kind: r.kind, title: r.title, occurredAt: r.occurredAt, mergedBecause: null };
    if (!v) return { ...r, thingId: r.id, best: r.id, sources: [{ platform: r.platform, account: self.account, count: 1 }], members: [self], mergedBecause: null, confidence: 1, conflicts: [] };
    if (!consolidate) {
      const me = v.members.find((m) => m.id === r.id);
      return { ...r, thingId: v.id, best: r.id, sources: [{ platform: r.platform, account: self.account, count: 1 }], members: [self], mergedBecause: me?.mergedBecause ?? null, confidence: me?.mergedBecause?.confidence ?? 1, conflicts: [] };
    }
    const others = [...new Set(v.sources.map((x) => x.platform).filter((p) => p !== r.platform))];
    const alsoIn = [...new Set([...(r.alsoIn ?? []), ...others])];
    // field survivorship by event time (phase 7): the newest value of each shared field wins, the others are conflicts with their dates
    const sv = survive(v.members, v.facetsOf, v.sinceOf);
    const facets = { ...(r.facets as Record<string, unknown>), ...sv.facets };
    const conflicts = sv.conflicts;
    // a filled date (a close or due date only the copy has) moves the row's time: timeOf reads it from the facets in any shape
    // only a plan (a deal or task) takes its time from a close or due date; an event keeps its own times (end, all-day span)
    const filledDate = (r.kind === "deal" || r.kind === "task") && ["closeDate", "due"].some((k) => JSON.stringify((r.facets as Record<string, unknown>)[k] ?? null) !== JSON.stringify(facets[k] ?? null));
    const retimed = filledDate && r.when ? timeOf({ kind: r.kind, occurred_at: r.occurredAt, updated_at: r.updatedAt, status: (r as { status?: string | null }).status ?? null, facets }, { tz: r.when.tz, now: Date.now() }) : null;
    return { ...r, ...(retimed ? { when: retimed.when, times: retimed.times, upcoming: retimed.upcoming } : {}), facets: facets as typeof r.facets, id: v.id, thingId: v.id, best: r.id, sources: v.sources, members: v.members, mergedBecause: null, confidence: v.confidence, conflicts: [...(v.conflicts as unknown[]), ...conflicts],
      groupCount: Math.max(r.groupCount, v.members.length), ...(alsoIn.length ? { alsoIn } : {}) };
  }
}

/** item id -> its recurring series key, for the events among `ids`. */
async function seriesKeys(ctx: EngineCtx, ids: string[]): Promise<Map<string, string>> {
  const m = new Map<string, string>();
  if (!ids.length) return m;
  const r = await rows<{ item_id: string; key: string }>(ctx, sql`select item_id, key from identity_keys where item_id in (${sql.join(ids.map((x) => sql`${x}`), sql`, `)}) and key like 'series:%'`);
  for (const x of r) m.set(x.item_id, x.key);
  return m;
}

/** The records that link to or name each item (a Slack message linking a Drive doc, a mail naming ACME-311), newest first. */
export async function mentionedIn(ctx: EngineCtx, userId: string, ids: string[]): Promise<Map<string, NonNullable<ResultRow["mentionedIn"]>>> {
  const out = new Map<string, NonNullable<ResultRow["mentionedIn"]>>();
  if (!ids.length) return out;
  const r = await rows<{ target: string; id: string; platform: string; title: string; occurred_at: Date | string; n: number }>(ctx, sql`
    with own as (select item_id, key from identity_keys where item_id in (${sql.join(ids.map((x) => sql`${x}`), sql`, `)}) and strength = 'exact' and (key like 'url:%' or key like 'issue:%')),
    hits as (select o.item_id as target, i.id, i.platform, i.title, i.occurred_at, count(*) over (partition by o.item_id) as n,
        row_number() over (partition by o.item_id order by i.occurred_at desc) as rn
      from own o join identity_keys k on k.user_id = ${userId} and k.key = 'mention:' || case when o.key like 'url:%' then substr(o.key, 5) else o.key end
      join items i on i.id = k.item_id and i.deleted_at is null and i.id <> o.item_id)
    select target, id, platform, title, occurred_at, n::int as n from hits where rn <= 5`);
  for (const x of r) {
    const e = out.get(x.target) ?? { count: Number(x.n), items: [] };
    e.items.push({ id: x.id, platform: x.platform, title: x.title, occurredAt: new Date(x.occurred_at).toISOString() });
    out.set(x.target, e);
  }
  return out;
}

// ---------- the two arms (audit E-01, E-02) ----------

/**
 * Keyword candidates per source before ranking (E-01). Each arm reads its GIN index (items.tsv, the title's
 * own tsvector) and keeps at most this many, the newest first, so a word in a quarter of the index costs a
 * bounded read; chunks.tsv adds up to a quarter as many (an item's own tsv already holds its chunks' words,
 * except past 100,000 characters). Under the caps the set is every match, so the ranking is the full one.
 */
export const KW_CANDIDATES = 1000;

/**
 * The keyword arm: the 100 best items for a websearch query under `where`, ranked by the better of the
 * item's own rank (title weighted) and its best chunk's. Candidates come from the indexes, never a scan of
 * everything the person owns; the chunk rank runs only for the candidates.
 */
export async function keywordIds(ctx: EngineCtx, userId: string, where: SQL, q: string, cap = KW_CANDIDATES): Promise<{ id: string }[]> {
  // the query inline in each arm (not a CTE): the planner sees the words and estimates how many items hold them,
  // so a rare word reads the GIN index and a very common one walks the newest items (items_user_occurred_idx)
  const tq = sql`websearch_to_tsquery('english', ${q})`;
  // A quoted phrase: the planner prices "a b" in quotes like a and b, so at 1M items it expected 13,522 matches,
  // walked the newest items for them and read all 1M to find 117 (3.7 s). Its GIN read plus recheck is 0.16 s,
  // so for a phrase the order key hides the occurred index (same order, same rows).
  const newest = isPhrase(q) ? sql`(i.occurred_at + interval '0 s') desc nulls last` : sql`i.occurred_at desc nulls last`;
  return rows<{ id: string }>(ctx, sql`
    with cand as (
      (select i.id from items i where i.tsv @@ ${tq} and ${where} order by ${newest} limit ${cap})
      union
      (select i.id from items i where to_tsvector('english', search_unaccent(coalesce(i.title, ''))) @@ ${tq} and ${where} order by ${newest} limit ${cap})
      union
      (select ch.item_id from chunks ch where ch.tsv @@ ${tq} and ch.user_id = ${userId} limit ${Math.ceil(cap / 4)})
    ), q as (select ${tq} as tq)
    select i.id from cand join items i on i.id = cand.id cross join q
    left join lateral (select max(ts_rank_cd(ch.tsv, q.tq)) as r from chunks ch where ch.item_id = i.id and ch.tsv @@ q.tq) c on true
    where ${where} and (i.tsv @@ q.tq or c.r is not null)
    order by greatest(ts_rank_cd(i.tsv, q.tq, 1), coalesce(c.r, 0)) desc, i.occurred_at desc
    limit 100`);
}

/** The words as a tsquery that any of them matches ("globex | renewal"), each quoted for to_tsquery. */
function anyWord(q: string): string {
  return q.split(/\s+/).map((w) => w.replace(/[^\p{L}\p{N}]+/gu, "")).filter(Boolean).map((w) => `'${w}'`).join(" | ") || "''";
}

/** Titles holding any of the words: at least this many and the title arm ranks among them instead of every title (perf round 3). */
export const TITLE_STRONG = 20;
/** The newest this many titles holding any of the words are the ones the title arm ranks. */
export const TITLE_STRONG_READ = 2000;

/**
 * The title arm: the 20 titles most like the query by trigram similarity, above 0.3 (E-06). At 1M items the
 * trigram index reads most of itself for any query (170 to 265 ms, GiST or GIN alike), so when at least
 * TITLE_STRONG titles hold one of the words (title GIN index, the newest TITLE_STRONG_READ) the arm ranks
 * those instead: a title that holds none of the words whole is a near miss (a typo, "initech.com") and only
 * matters when few titles have the words.
 * `strongMin` 0 (tests only) is the reference: every title through the trigram index.
 */
export async function titleIds(ctx: EngineCtx, where: SQL, q: string, strongMin = TITLE_STRONG): Promise<{ id: string }[]> {
  if (strongMin > 0) {
    const hits = await rows<{ id: string }>(ctx, sql`
      select i.id from items i where to_tsvector('english', search_unaccent(coalesce(i.title, ''))) @@ to_tsquery('english', ${anyWord(q)}) and ${where}
      order by i.occurred_at desc nulls last limit ${TITLE_STRONG_READ}`);
    if (hits.length >= strongMin) {
      return rows<{ id: string }>(ctx, sql`
        select i.id from items i where i.id in (${sql.join(hits.map((h) => sql`${h.id}`), sql`, `)}) and similarity(lower(i.title), ${q}) > 0.3
        order by similarity(lower(i.title), ${q}) desc, i.id limit 20`);
    }
  }
  // `%` reads the trigram index (items_title_trgm_idx, migration 0010) at pg_trgm's default threshold, 0.3;
  // the similarity test after it keeps the answer exactly "more than 0.3" (E-06)
  return rows<{ id: string }>(ctx, sql`
    select i.id from items i where ${where} and lower(i.title) % ${q} and similarity(lower(i.title), ${q}) > 0.3
    order by similarity(lower(i.title), ${q}) desc, i.id limit 20`);
}

/** A websearch query with a quoted run of two or more words (a phrase the planner overestimates). */
export function isPhrase(q: string): boolean {
  return /"[^"]*\S\s+\S[^"]*"/.test(q);
}

/** Nearest chunks read from the HNSW index per pass (E-02); a second pass reads ten times more when filters keep too few. */
export const VEC_NEIGHBOURS = 400;
/** Filters that leave at most this many items take the exact path (every distance among them, by their own index). */
export const VEC_EXACT_MAX = 5000;

/**
 * The meaning arm: the 100 items whose nearest chunk is closest to the query vector, under `where`, within
 * VEC_MAX_DISTANCE (E-02). The nearest chunks come first from the HNSW index (`order by embedding <=> v
 * limit n`, iterative scan), then join, filter and fold by item outside it. When filters keep fewer than
 * 100 items and nearer matches may lie further out, it reads more neighbours, then, if the filters leave few
 * items (`extra` and at most VEC_EXACT_MAX), computes the exact distances over those items only.
 */
export async function vectorIds(ctx: EngineCtx, userId: string, model: string, vector: number[], where: SQL, extra: boolean, first = VEC_NEIGHBOURS): Promise<{ id: string }[]> {
  // a query with no features (only stop words: "the") has no direction; its distance to everything is NaN, so it never matched
  if (!vector.some((x) => x !== 0)) return [];
  const v = vectorLiteral(vector);
  return ctx.db.transaction(async (tx) => {
    let ids: string[] = [];
    for (const n of [first, first * 10]) {
      // the neighbours alone, on the HNSW index: with the person and model btree available the planner would
      // rather sort every vector for a large limit (0.36 to 0.49 s at 200k), so the other paths are priced out
      // for this one statement, then put back
      for (const k of ["enable_seqscan", "enable_bitmapscan", "enable_sort"]) await tx.execute(sql.raw(`set local ${k} = off`));
      await tx.execute(sql.raw(`set local hnsw.iterative_scan = relaxed_order; set local hnsw.ef_search = ${Math.min(1000, n)}`));
      const nn = (await tx.execute(sql`
        select e.chunk_id, e.embedding <=> ${v}::vector as d from chunk_embeddings e
        where e.user_id = ${userId} and e.model = ${model}
        order by e.embedding <=> ${v}::vector limit ${n}`)).rows as { chunk_id: string; d: number }[];
      for (const k of ["enable_seqscan", "enable_bitmapscan", "enable_sort"]) await tx.execute(sql.raw(`set local ${k} = on`));
      // filters and the fold by item outside the index read, the neighbours passed as one JSON value
      const r = nn.length ? (await tx.execute(sql`
        with nn as (select x.chunk_id, x.d from jsonb_to_recordset(${JSON.stringify(nn)}::jsonb) as x(chunk_id text, d float8)),
        f as (select ch.item_id, min(nn.d) as d from nn join chunks ch on ch.id = nn.chunk_id join items i on i.id = ch.item_id where ${where} group by ch.item_id)
        select coalesce((select json_agg(item_id order by d, item_id) from (select item_id, d from f where d < ${VEC_MAX_DISTANCE} order by d, item_id limit 100) x), '[]'::json) as ids`)).rows[0] as { ids: string[] } : { ids: [] };
      ids = r.ids;
      const far = nn.reduce((m, x) => Math.max(m, Number(x.d)), 0);
      // complete: every neighbour was read, the farthest read is already past the cut, or 100 items were kept
      if (nn.length < n || far >= VEC_MAX_DISTANCE || ids.length >= 100) return ids.map((id) => ({ id }));
    }
    if (!extra) return ids.map((id) => ({ id }));
    const few = ((await tx.execute(sql`select count(*)::int as n from (select 1 from items i where ${where} limit ${VEC_EXACT_MAX + 1}) t`)).rows[0] as { n: number }).n <= VEC_EXACT_MAX;
    if (!few) return ids.map((id) => ({ id }));
    const r = await tx.execute(sql`
      select item_id as id from (
        select ch.item_id, min(e.embedding <=> ${v}::vector) as d
        from items i join chunks ch on ch.item_id = i.id join chunk_embeddings e on e.chunk_id = ch.id
        where e.user_id = ${userId} and e.model = ${model} and ${where}
        group by ch.item_id having min(e.embedding <=> ${v}::vector) < ${VEC_MAX_DISTANCE} order by d, ch.item_id limit 100) t`);
    return r.rows as { id: string }[];
  });
}

export async function hybridSearch(ctx: EngineCtx, userId: string, req: SearchRequest, inner = false): Promise<SearchResponse> {
  const t0 = Date.now();
  // the reader's zone: the request's, else the person's saved one, else this process's (audit D-05)
  const { tz, from: tzFrom } = await resolveZone(ctx, userId, req.tz);
  // plain phrases to filters (D48): only the searched query changes, never the box text
  let understanding: ReturnType<typeof understandQuery> | null = null;
  // time measured from a thing ("before the renewal"): read first, its words blanked so the sentence reads the rest (audit D-21)
  const anchors = req.understand && (req.q ?? "").trim() && !inner ? await readAnchors(ctx, userId, req.q, tz, ctx.now()) : null;
  const sentence = anchors?.masked ?? req.q ?? "";
  if (req.understand && sentence.trim()) {
    const vocab = await vocabFor(ctx, userId);
    understanding = understandQuery(sentence, vocab, { now: ctx.now(), tz, extra: await vocabExtra(ctx, userId, sentence, vocab) });
  }
  // once an anchor was read, question words left around it ("anything since ...") are not words to match
  const readQ = understanding ? understanding.query : sentence.trim();
  const rest = anchors?.ops.length ? readQ.split(/\s+/).filter((w) => w.includes(":") || !isFiller(w)).join(" ") : readQ;
  const searchedAs = [rest, ...(anchors?.ops ?? [])].filter(Boolean).join(" ");
  const parsed = withRange(parseQuery(searchedAs, ctx.now(), tz), req, ctx.now(), tz);
  // the page's order: asked for, else said ("latest", sort:newest), else best first (audit D-09)
  const sortSaid = parsed.clauses.flatMap((c) => (c.kind === "op" && c.key === "sort" && !c.negate ? c.values : [])).map((v) => (v.t === "text" ? v.v.toLowerCase() : "")).find((v) => ["best", "newest", "oldest", "upcoming"].includes(v)) as SortOrder | undefined;
  const sort: SortOrder = req.sort && ["best", "newest", "oldest", "upcoming"].includes(req.sort) ? req.sort : sortSaid ?? "best";
  const limit = Math.max(1, Math.min(req.limit ?? 30, 200));
  const offset = Math.max(0, req.offset ?? 0);
  const soft = new Set((understanding?.understood ?? []).filter((u) => u.kind === "person" || u.kind === "company").map((u) => u.filter));
  const read = !!understanding?.understood.length;
  const filters = await buildFilters(ctx, userId, parsed, { scope: req.scope, soft, tz });
  const unscoped = req.scope && req.scope !== "all" ? await buildFilters(ctx, userId, parsed, { soft, tz }) : filters;
  const text = parsed.text;
  let hasText = /[a-z0-9]/i.test(text.replace(/\bOR\b/g, ""));
  const hadText = hasText;
  // what a read sentence leaves can be only small words ("where are we" of "where are we with
  // Globex"): nothing to match, so the filters list on their own instead of finding nothing (D48)
  if (hasText && understanding?.understood.length) {
    const r = await rows<{ empty: boolean }>(ctx, sql`select websearch_to_tsquery('english', ${text})::text = '' as empty`);
    if (r[0]?.empty) hasText = false;
  }
  const settings = await ctx.settingsFor(userId);
  const sample = (await rows<{ s: boolean }>(ctx, sql`select is_sample as s from users where id = ${userId}`))[0]?.s ?? false;
  const embedder = pickEmbedder(settings, sample ? "fixture" : "connect");
  const ts = terms(text);

  let fused: FusedRank[] = [];
  let candidateWhere: SQL = filters.where;
  let status = { model: embedder.id, semantic: false, reason: null, platform: null, message: null } as SearchResponse["embedder"];
  let fallback: SearchResponse["fallback"] = null;
  let kwText = text;
  let exact: ExactHit = { itemIds: [], entityIds: [], why: null };
  let didYouMean: string | null = null;
  let andEmpty = false;
  if (hasText) {
    const kwFor = (q: string) => keywordIds(ctx, userId, filters.where, q);
    let kw = await kwFor(text);
    andEmpty = kw.length === 0;
    // meaning reads the whole sentence when names were read from it ("contract review with Globex"
    // keeps Globex in the meaning while the filter keeps it in the links), else what is left
    const qv = await embedQueryWithStatus(ctx, userId, soft.size ? req.q : text, { fresh: req.fresh });
    status = qv.status;
    let vec: { id: string }[] = [];
    if (qv.vector) vec = await vectorIds(ctx, userId, embedder.id, qv.vector, filters.where, filters.extra);
    // every word together found nothing and no semantic arm can stand in: any of the words (D44).
    // A read sentence tries it even with meaning on, since its filters already narrow the page.
    if (!kw.length && ts.length >= 2 && (!status.semantic || read)) {
      const orText = ts.join(" or ");
      const kw2 = await kwFor(orText);
      if (kw2.length) { kw = kw2; kwText = orText; fallback = "or"; }
    }
    let title: { id: string }[] = [];
    if (ts.length >= 1 && ts.length <= 3 && (await hasTrgm(ctx))) {
      title = await titleIds(ctx, filters.where, ts.join(" "));
    }
    const target = exactTarget(parsed);
    if (target) exact = await exactLane(ctx, userId, target, filters.where);
    fused = fuseRanks(kw.map((r) => r.id), vec.map((r) => r.id), title.map((r) => r.id));
    for (const id of exact.itemIds) if (!fused.some((f) => f.id === id)) fused.push({ id, kw: null, vec: null, title: null, rrf: 0 });
    candidateWhere = sql`i.id in (${fused.length ? sql.join(fused.map((f) => sql`${f.id}`), sql`, `) : sql`null`})`;
  }
  // a read sentence whose leftover words matched nothing under its filters: list what the filters
  // match and say so, rather than an empty page the same words never gave without the filters (D48)
  let unmatched: string | null = null;
  // one or two items had the words while the filters alone hold many more ("lunch with Anika"
  // finds only her record): those come first, then everything else the filters match
  let wordHits: string[] = [];
  // a filter-only listing reads its set index first and bounded (perf round 3); each set once per search
  const listings = new Map<BuiltFilters, Promise<Awaited<ReturnType<typeof listingSet>>>>();
  const listed = (f: BuiltFilters) => {
    let p = listings.get(f);
    // PLAN_OPTS.listing off (tests only): the filters as they are, the reference the bounded read is checked against
    if (!p) { p = PLAN_OPTS.listing ? listingSet(ctx, f) : Promise.resolve({ where: f.where, partial: false, n: 0, wide: false }); listings.set(f, p); }
    return p;
  };
  if (hasText && read && fused.length > 0 && fused.length <= FEW_WORD_HITS) {
    const n = filters.soft && PLAN_OPTS.listing ? (await listed(filters)).n : (await rows<{ n: number }>(ctx, sql`select count(*)::int as n from (select 1 from items i where ${filters.where} limit 60) t`))[0]?.n ?? 0;
    if (n >= Math.max(6, fused.length * 3)) wordHits = fused.map((f) => f.id);
  }
  if (hasText && read && (!fused.length || wordHits.length)) {
    unmatched = ts.filter((w) => !SMALL_WORDS.has(w)).join(" ") || text.trim();
    hasText = false;
    fused = [];
    kwText = text;
  }
  if (!hasText) {
    candidateWhere = filters.where;
    if (!unmatched) status = await semanticStatus(ctx, userId);
  }

  // items for the candidates (text) or the newest N (filters only)
  let ordered = hasText
    ? fused.length ? await rows<ItemRowLite>(ctx, sql`select i.* from items i where ${candidateWhere}`) : []
    : await (async () => {
      const { where } = await listed(filters);
      return rows<ItemRowLite>(ctx, sql`select i.* from items i where ${where} ${timeOrderSql(sort, ctx.now())} limit 500`);
    })();

  if (unmatched && ordered.length) fallback = "filters";
  else if (unmatched) unmatched = null;

  // named-entity boost
  const named = new Set(filters.entityIds);
  const textEntityIds = hasText ? (await rows<{ id: string }>(ctx, sql`select id from entities where user_id = ${userId} and merged_into_id is null and tsv @@ plainto_tsquery('simple', search_unaccent(${text})) limit 20`)).map((r) => r.id) : [];
  for (const id of textEntityIds) named.add(id);
  for (const id of exact.entityIds) named.add(id);
  // a misspelt name: offer the closest entity and bring its own records in (D43)
  // only when every word together found nothing: a misspelt name, never a name plus a topic ("globex renewal")
  if (hasText && andEmpty && !named.size && !filters.entityIds.length && !exact.why && !/\d/.test(text)) {
    didYouMean = await nearestEntity(ctx, userId, text) ?? nearestByName((await vocabFor(ctx, userId)).entities, text);
    if (didYouMean) {
      named.add(didYouMean);
      const own = await rows<ItemRowLite>(ctx, sql`select i.* from items i join entity_links l on l.item_id = i.id where l.entity_id = ${didYouMean} and l.role = 'is' and ${filters.where} limit 5`);
      for (const it of own) if (!ordered.some((o) => o.id === it.id)) { ordered.push(it); fused.push({ id: it.id, kw: null, vec: null, title: 1, rrf: 0.5 / (RRF_K + 1) }); }
      if (own.length) candidateWhere = sql`i.id in (${sql.join(fused.map((f) => sql`${f.id}`), sql`, `)})`;
    }
  }
  const linked = new Set<string>();
  if (named.size && ordered.length) {
    const r = await rows<{ item_id: string }>(ctx, sql`select distinct item_id from entity_links where entity_id in (${sql.join([...named].map((x) => sql`${x}`), sql`, `)}) and item_id in (${sql.join(ordered.map((o) => sql`${o.id}`), sql`, `)})`);
    for (const x of r) linked.add(x.item_id);
  }
  // text queries: every record of one person or company is one row; a filter listing (type:person,
  // a lane) keeps one row per record, matching the counts its tools show
  // one row per person or company in every list, a filter-only one included ("type:person": 15 people, not 22 records)
  const people = await recordEntities(ctx, ordered.filter((o) => o.kind === "person" || o.kind === "company").map((o) => o.id));
  const companies = await companyNames(ctx, userId);
  const phrase = hasText ? phraseOf(parsed) : null;
  const pinned = new Map(exact.itemIds.map((id, i) => [id, i]));
  const now = ctx.now().getTime();
  const fusedById = new Map(fused.map((f) => [f.id, f]));
  const fusedMap = new Map<string, FusedEntry>();
  for (const it of ordered) {
    const f = fusedById.get(it.id) ?? { id: it.id, kw: null, vec: null, title: null, rrf: 0 };
    // a meeting next week is as near as one last week: distance from now, either way (audit D-03)
    const age = Math.abs(now - sortMoment(it)) / 86_400_000;
    let score = hasText ? boostScore(f.rrf + titleBonus(it.title, phrase), it.importance, age, linked.has(it.id), it.kind, it.title) : 0;
    if (hasText && people.get(it.id)?.lone) score *= LONE_RECORD_WEIGHT;
    fusedMap.set(it.id, { ...f, score, group: 1, ...(pinned.has(it.id) ? { exact: exact.why } : {}) });
  }
  let list = [...ordered];
  // how many of the words each row has (question words left out): in a fallback, rows with more of them come first
  const covTerms = [...new Set(terms(withoutFiller(text)).filter((w) => !SMALL_WORDS.has(w)))].slice(0, 8);
  const coverage = new Map<string, number>();
  if ((unmatched || fallback === "or") && covTerms.length && ordered.length) {
    const r = await rows<{ id: string; c: number }>(ctx, sql`select i.id, (${sql.join(covTerms.map((t) => sql`(i.tsv @@ plainto_tsquery('english', ${t}))::int`), sql` + `)}) as c from items i where i.id in (${sql.join(ordered.map((o) => sql`${o.id}`), sql`, `)})`);
    for (const x of r) coverage.set(x.id, Number(x.c));
  }
  const cov = (id: string) => coverage.get(id) ?? 0;
  if (wordHits.length) {
    const first = wordHits.map((id) => list.find((x) => x.id === id)).filter((x): x is ItemRowLite => !!x);
    list = [...first, ...list.filter((x) => !wordHits.includes(x.id))];
    for (const it of first) { const f = fusedMap.get(it.id); if (f) f.score = 1; }
  }
  // the filters fallback: after the rows with every word, the rows with more of the words, then the newest
  if (unmatched && coverage.size) {
    const head = list.slice(0, wordHits.length);
    const rest = list.slice(wordHits.length).sort((a, b) => cov(b.id) - cov(a.id) || +new Date(b.occurred_at) - +new Date(a.occurred_at));
    list = [...head, ...rest];
  }
  if (sort === "upcoming") list = list.filter((it) => sortMoment(it) > now);
  if (hasText) {
    if (sort !== "best") list.sort(timeOrder(sort, now));
    else list.sort((a, b) => {
      const pa = pinned.get(a.id), pb = pinned.get(b.id);
      if (pa !== undefined || pb !== undefined) return (pa ?? Infinity) - (pb ?? Infinity);
      // any of the words: a row with more of them first ("Felix wants ..." before "Owen wants ...")
      if (fallback === "or" && cov(a.id) !== cov(b.id)) return cov(b.id) - cov(a.id);
      // the id last: two copies of one thing (a deal in two CRMs) tie on score and date, and the row must show
      // the same copy every time, or its stored rerank score and the agent's ids change between searches
      return fusedMap.get(b.id)!.score - fusedMap.get(a.id)!.score || +new Date(b.occurred_at) - +new Date(a.occurred_at) || a.id.localeCompare(b.id);
    });
  }
  // group: items sharing group_key within a source collapse to the best one,
  // and every record of one person or company collapses to its best row (D43)
  // and one record kept in two tools (the same deal in two CRMs) is one row with the other as a badge
  const seenGroups = new Map<string, string>();
  const seenEntity = new Map<string, string>();
  const seenRecord = new Map<string, string>();
  const collapsed: { kind: ItemKind; platform: string }[] = [];
  const grouped: ItemRowLite[] = [];
  const fold2 = (best: string, it: ItemRowLite) => {
    const b = fusedMap.get(best)!;
    const bestRow = grouped.find((g) => g.id === best);
    if (it.platform !== bestRow?.platform && !(b.alsoIn ?? []).includes(it.platform)) b.alsoIn = [...(b.alsoIn ?? []), it.platform];
    b.group++;
    collapsed.push({ kind: it.kind, platform: it.platform });
  };
  // one real thing kept as several items (a copy through two connections, one invite in two calendars) is one row
  const consolidate = req.consolidate !== false;
  const thingOf = await thingIdsOf(ctx.db, userId, list.map((x) => x.id));
  const seenThing = new Map<string, string>();
  // a recurring meeting's instances are one row (C-13), and a channel's threads of one day are one row (C-14);
  // each stays its own record, the row says how many it stands for
  const seriesOf = consolidate ? await seriesKeys(ctx, list.filter((x) => x.kind === "event").map((x) => x.id)) : new Map<string, string>();
  const seenFold = new Map<string, string>();
  const foldBy = new Map<string, { by: "series" | "channel_day"; count: number }>();
  for (const it of list) {
    const th = consolidate ? thingOf.get(it.id) : undefined;
    if (th) {
      const best = seenThing.get(th);
      if (best) { fold2(best, it); continue; }
      seenThing.set(th, it.id);
    }
    const day = consolidate && !req.group && it.kind === "message" && it.container ? `day\u0000${it.source_id}\u0000${it.container}\u0000${new Date(it.occurred_at).toISOString().slice(0, 10)}` : null;
    const fk = seriesOf.has(it.id) ? `series\u0000${seriesOf.get(it.id)}` : day;
    if (fk) {
      const best = seenFold.get(fk);
      if (best) {
        fusedMap.get(best)!.group++; collapsed.push({ kind: it.kind, platform: it.platform });
        const f = foldBy.get(best)!; f.count++;
        continue;
      }
      seenFold.set(fk, it.id);
      foldBy.set(it.id, { by: seriesOf.has(it.id) ? "series" : "channel_day", count: 1 });
    }
    // group: "conversation" (A-07): chat messages of one channel or chat are one row, the best or newest
    // shown, groupCount the messages folded in; the other kinds keep their own grouping
    const convKey = req.group === "conversation" && it.kind === "message" && it.container ? `conv\u0000${it.container}` : null;
    // raw (consolidate: false) lists every record: no thread, person or same-title fold, only an explicit group
    if (!consolidate && !convKey) { grouped.push(it); continue; }
    if (it.group_key || convKey) {
      const g = `${it.source_id}\u0000${convKey ?? it.group_key}`;
      const best = seenGroups.get(g);
      // folded into its group's best row: the counts drop it too, so a tab or lane count never says one more than the list
      if (best) { fusedMap.get(best)!.group++; collapsed.push({ kind: it.kind, platform: it.platform }); continue; }
      seenGroups.set(g, it.id);
    }
    const ent = people.get(it.id);
    if (ent) {
      const best = seenEntity.get(ent.entityId);
      if (best) { fold2(best, it); continue; }
      seenEntity.set(ent.entityId, it.id);
    }
    const rk = sameRecordKey(it, companies);
    if (rk) {
      const best = seenRecord.get(rk);
      const bestRow = best ? grouped.find((g) => g.id === best) : undefined;
      if (best && bestRow && bestRow.platform !== it.platform && !(fusedMap.get(best)!.alsoIn ?? []).includes(it.platform)) { fold2(best, it); continue; }
      if (!best) seenRecord.set(rk, it.id);
    }
    grouped.push(it);
  }

  // counts over the unscoped candidate set
  // a listing past its read cap: the exact counts when they come quickly, else the counts of the items read
  let partial: SearchResponse["partial"] = null;
  let countWhere = hasText ? sql`${unscoped.where} and ${candidateWhere}` : unscoped.where;
  let cr: { kind: ItemKind; platform: string; n: number }[] | null = null;
  if (!hasText) {
    const [page, all] = [await listed(filters), await listed(unscoped)];
    if (page.partial || all.partial) {
      // a read "with" past its cap has no index-friendly exact count (every item naming it), so it is not tried
      cr = all.wide ? null : await countsWithin(ctx, unscoped.where, LISTING_COUNT_MS);
      partial = partialNote(cr !== null);
    }
    countWhere = all.where;
  }
  cr ??= await rows<{ kind: ItemKind; platform: string; n: number }>(ctx, sql`select i.kind, i.platform, count(*)::int as n from items i where ${countWhere} group by 1, 2`);
  const scope: Record<string, number> = { all: 0 };
  const source: Record<string, number> = {};
  for (const r of cr) { scope[r.kind] = (scope[r.kind] ?? 0) + r.n; scope.all! += r.n; source[r.platform] = (source[r.platform] ?? 0) + r.n; }
  // the counts match the rows: a record folded into another one is not counted twice
  for (const c of collapsed) {
    if ((scope[c.kind] ?? 0) > 0) { scope[c.kind]!--; scope.all!--; }
    if ((source[c.platform] ?? 0) > 0) source[c.platform]!--;
  }
  // what each filter hides is what dropping it adds, measured by running the very search the Drop
  // button runs (the same scope, the same reading), so the number on the page never disagrees with
  // the page it opens, in any mode: plain, any of the words, or the filters fallback
  let hiddenByFilters = 0;
  let hiddenBy: NonNullable<SearchResponse["hiddenBy"]> = [];
  const groups = inner ? [] : filterGroups(parsed, understanding?.understood ?? []);
  if (groups.length && (hadText || !grouped.length) && groups.length <= 6) {
    const totalOf = async (q: string) => (await hybridSearch(ctx, userId, { ...req, q, limit: 1, offset: 0 }, true)).total;
    for (const g of groups) {
      const n = (await totalOf(dropFilterText(req.q, g))) - grouped.length;
      if (n > 0) hiddenBy.push({ ...g, n });
    }
    hiddenBy.sort((a, b) => b.n - a.n);
    // every filter at once: one number for "Clear all", and with one filter it is that filter's own
    if (groups.length === 1) hiddenByFilters = hiddenBy[0]?.n ?? 0;
    else if (hadText) hiddenByFilters = Math.max(0, (await totalOf(wordsOnlyText(req.q, understanding?.understood ?? []))) - grouped.length);
  }

  // "deals closing this quarter": the deals with no close date are not in any range, and the page says how many
  let undated: SearchResponse["undated"] = undefined;
  if (!inner && parsed.clauses.some((c) => c.kind === "op" && c.key === "during" && !c.negate)) {
    const others = await buildFilters(ctx, userId, { ...parsed, clauses: parsed.clauses.filter((c) => !(c.kind === "op" && c.key === "during")) }, { scope: req.scope, soft, tz });
    const r = await rows<{ kind: string; title: string }>(ctx, sql`select i.kind, i.title from items i where ${others.where} and ((i.kind = 'deal' and (i.facets->>'closeDate') is null) or (i.kind = 'task' and (i.facets->>'due') is null)) limit 500`);
    // a copy of a listed deal kept in another tool (no close date there) is that deal, not one more without a date
    const dated = await rows<{ kind: string; title: string }>(ctx, sql`select i.kind, i.title from items i where ${others.where} and i.kind = 'deal' and (i.facets->>'closeDate') is not null limit 500`);
    const listed = new Set(dated.map((g) => sameRecordKey(g, companies)).filter(Boolean));
    const left = r.filter((x) => { const k = sameRecordKey(x, companies); return !k || !listed.has(k); });
    const deals = left.filter((x) => x.kind === "deal").length, tasks = left.filter((x) => x.kind === "task").length;
    if (deals || tasks) undated = { deals, tasks };
  }

  // the rows the words match best, then a divider before the rest (collapsed in the web app)
  let topRows = 0;
  let restLabel: string | undefined;
  if (wordHits.length) topRows = grouped.filter((g) => wordHits.includes(g.id)).length;
  else if (fallback === "or" && coverage.size && covTerms.length >= 2) {
    const best = Math.max(...grouped.map((g) => cov(g.id)));
    if (best >= 2) { let n = 0; while (n < grouped.length && cov(grouped[n]!.id) === best) n++; topRows = n; }
  }
  if (topRows > 0 && topRows < grouped.length) restLabel = fallback === "or" ? "Results with fewer of your words" : restLabelOf(understanding?.understood ?? []);
  else topRows = 0;

  const page = grouped.slice(offset, offset + limit);
  const nowMs = ctx.now().getTime();
  const clocks = inner ? [] : await sourceClocks(ctx, userId);
  const freshness = freshnessOf(clocks, nowMs, tz);
  // after an update: how far the re-read and grouping are (cached 5 s, never on the counts a search runs itself)
  const behind = inner ? null : await catchingUp(ctx, userId).catch(() => null);
  const results0 = await withThings(ctx, userId, await toResultRows(ctx, page, fusedMap, fallback ? terms(text) : ts, { tz, now: nowMs, stale: staleSourceIds(freshness) }), thingOf, consolidate);
  // what a row stands for beyond itself, and the records that link to it (C-13, C-14, mentions)
  const mentions = await mentionedIn(ctx, userId, page.map((p) => p.id));
  const results = results0.map((r) => {
    const src = r.best ?? r.id;
    const f = foldBy.get(src);
    const m = mentions.get(src);
    return { ...r, ...(f && f.count > 1 ? { grouped: f } : {}), ...(m ? { mentionedIn: m } : {}) };
  });
  const queryId = newId("q");
  // rerank asks Jev about the person's own words (the whole sentence reads better than what is left of it)
  if (!inner) queries.set(queryId, { userId, q: req.q, at: Date.now(), ids: grouped.slice(0, 100).map((g) => g.id), alias: new Map(results.filter((r) => r.best && r.best !== r.id).map((r) => [r.best!, r.id])), rows: results, understand: !!req.understand, tz });
  if (queries.size > 500) { const first = queries.keys().next().value; if (first) queries.delete(first); }
  const dated = parsed.clauses.some((c) => c.kind === "op" && DATE_KEYS.has(c.key));
  // what to try next (A-24): only for the person's own search, never for the counts it runs itself
  const nearPerson = didYouMean ? (await entityChips(ctx, [didYouMean]))[0] ?? null : null;
  const suggestion = inner ? null : await guidanceFor(ctx, userId, {
    q: req.q, total: grouped.length, fallback, hiddenBy, freshness, nearPerson: nearPerson?.name ?? null,
    text: parsed.clauses.flatMap((c) => ((c.kind === "word" || c.kind === "phrase") && !c.negate ? [c.value] : [])).join(" "),
    timeAsked: !!(req.since || req.until),
    platforms: parsed.clauses.flatMap((c) => (c.kind === "op" && c.key === "source" && !c.negate ? c.values.flatMap((v) => (v.t === "text" ? [String(v.v).toLowerCase()] : [])) : [])),
    count: async (q, o) => (await hybridSearch(ctx, userId, { ...req, q, limit: 1, offset: 0, understand: false, ...(o?.noTime ? { since: undefined, until: undefined } : {}) }, true)).total,
  }).catch(() => null);
  return {
    queryId, parsed, total: grouped.length, partial, hiddenByFilters, hiddenBy, unmatched, ...(wordHits.length ? { matchedWords: wordHits.length } : {}),
    ...(topRows && offset === 0 ? { topRows, restLabel } : {}), ...(undated ? { undated } : {}),
    understanding: !!req.understand, understood: understanding?.understood ?? [], suggestions: understanding?.suggestions ?? [], searchedAs,
    counts: { scope: scope as SearchResponse["counts"]["scope"], source },
    entities: await entityStrip(ctx, userId, hasText ? text : "", [...exact.entityIds, ...filters.entityIds, ...(didYouMean ? [didYouMean] : [])]),
    results, mode: ctx.capability.mode, embedder: status,
    fallback, dateProposals: hasText && !dated && !req.understand ? proposeDates(text, ctx.now(), tz) : [],
    didYouMean: nearPerson, suggestion,
    ms: Date.now() - t0,
    asOf: isoInZone(nowMs, tz), tz, tzFrom, sort, freshness,
    freshnessLine: [behind?.line, freshnessLine(freshness, nowMs, tz, zoneNote(tz, tzFrom))].filter(Boolean).join(" "),
    catchingUp: behind ? { percent: behind.percent, line: behind.line } : null,
    timeFilter: (() => {
      const f = timeFilterOf(parsed, understanding?.understood ?? [], tz);
      return f && anchors?.anchor?.state === "resolved" ? { ...f, phrase: anchors.anchor.phrase, anchor: anchors.anchor.thing } : f;
    })(),
    ...(anchors?.anchor ? { timeAnchor: anchors.anchor } : {}),
  };
}

/** Time order for a page (audit D-03): newest means newest that has happened, with what is still ahead after it, soonest first. */
export function timeOrder(sort: Exclude<SortOrder, "best">, now: number): (a: ItemRowLite, b: ItemRowLite) => number {
  return (a, b) => {
    const ta = sortMoment(a), tb = sortMoment(b);
    const tie = a.id.localeCompare(b.id); // same moment: always the same order
    if (sort === "oldest" || sort === "upcoming") return ta - tb || tie;
    const fa = ta > now, fb = tb > now;
    if (fa !== fb) return fa ? 1 : -1;
    return (fa ? ta - tb : tb - ta) || tie;
  };
}

/** The same order in SQL, for a page of filters only. */
export const MOMENT_SQL = sql`coalesce(case when i.kind in ('event', 'meeting_note') then (i.facets->>'start')::timestamptz when i.kind in ('doc', 'person', 'company', 'record') then i.updated_at end, i.occurred_at)`;
function timeOrderSql(sort: SortOrder, at: Date): SQL {
  const now = sql`${at.toISOString()}::timestamptz`;
  // ties end on the id, so a page is the same whichever plan read it (perf round 3)
  if (sort === "oldest") return sql`order by ${MOMENT_SQL} asc, i.id`;
  if (sort === "upcoming") return sql`and ${MOMENT_SQL} > ${now} order by ${MOMENT_SQL} asc, i.id`;
  return sql`order by (${MOMENT_SQL} > ${now}) asc, case when ${MOMENT_SQL} <= ${now} then ${MOMENT_SQL} end desc, ${MOMENT_SQL} asc, i.id`;
}

/** since / until / time on the request (REST, MCP, CLI): the same range a typed filter would make, in the reader's zone. */
function withRange(parsed: ParsedQuery, req: SearchRequest, now: Date, tz: string): ParsedQuery {
  if (!req.since && !req.until) return parsed;
  const at = (v: string, end: boolean): string | null => {
    const s = v.trim();
    if (/^\d{4}-\d{2}-\d{2}T/.test(s)) { const t = Date.parse(s); return Number.isNaN(t) ? null : new Date(t).toISOString(); }
    const r = resolveDateValue(s, now, tz);
    return r ? (end ? r.to : r.from) : null;
  };
  const since = req.since ? at(req.since, false) : null;
  const until = req.until ? at(req.until, true) : null;
  const errors = [...parsed.errors];
  if (req.since && !since) errors.push({ at: 0, message: `since: "${req.since}" is not a date` });
  if (req.until && !until) errors.push({ at: 0, message: `until: "${req.until}" is not a date` });
  const clauses = [...parsed.clauses];
  const field = req.time ?? "happened";
  if (field === "due") {
    clauses.push({ kind: "op", key: "during", negate: false, raw: `during:${req.since ?? ""}..${req.until ?? ""}`, values: [{ t: "range", from: since ?? "1970-01-01T00:00:00.000Z", to: until ?? "9999-01-01T00:00:00.000Z" }] });
  } else {
    const key = field === "edited" ? "updated" : null;
    if (since) clauses.push(key ? { kind: "op", key, negate: false, raw: `updated:>=${req.since}`, values: [{ t: "cmp", op: ">=", v: req.since!, resolved: since }] }
      : { kind: "op", key: "after", negate: false, raw: `after:${req.since}`, values: [{ t: "date", v: req.since!, resolved: { from: since, to: since } }] });
    if (until) clauses.push(key ? { kind: "op", key, negate: false, raw: `updated:<${req.until}`, values: [{ t: "cmp", op: "<", v: req.until!, resolved: until }] }
      : { kind: "op", key: "before", negate: false, raw: `before:${req.until}`, values: [{ t: "date", v: req.until!, resolved: { from: until, to: until } }] });
  }
  return { ...parsed, clauses, errors };
}

/** "Other messages in Slack", "Other results from Owen Price": the divider before the rows the words did not match. */
export function restLabelOf(understood: { kind: string; label: string }[]): string {
  const lower = (l: string) => l.charAt(0).toLowerCase() + l.slice(1);
  const type = understood.find((u) => u.kind === "type");
  const noun = type ? lower(type.label) : "results";
  const quals = understood.filter((u) => u.kind === "source" || u.kind === "person" || u.kind === "company" || u.kind === "state").map((u) => u.kind === "state" ? `(${lower(u.label)})` : lower(u.label));
  const dates = understood.filter((u) => u.kind === "date").map((u) => `(${u.label})`);
  return ["Other", noun, ...quals, ...dates].join(" ");
}

type FilterGroup = { label: string; filter: string; phrase: string | null; start: number | null; end: number | null };

/** The filters of a search as the page names them: a read phrase is one ("last week" is after: and before:), a typed one its own text. */
export function filterGroups(parsed: ParsedQuery, understood: { phrase: string; start: number; end: number; filter: string; label: string }[]): FilterGroup[] {
  const ops = parsed.clauses.filter((c) => c.kind === "op" && !c.negate) as Extract<ParsedQuery["clauses"][number], { kind: "op" }>[];
  const groups: FilterGroup[] = [];
  const taken = new Set<string>();
  for (const u of understood) {
    const raws = u.filter.split(" ").filter((r) => ops.some((o) => o.raw === r));
    if (!raws.length) continue;
    for (const r of raws) taken.add(r);
    groups.push({ label: u.label, filter: u.filter, phrase: u.phrase, start: u.start, end: u.end });
  }
  for (const o of ops) if (!taken.has(o.raw)) { taken.add(o.raw); groups.push({ label: o.raw, filter: o.raw, phrase: null, start: null, end: null }); }
  return groups;
}

/** The box without one filter, exactly as the page's Drop button writes it: a read phrase stays as its words, a typed filter comes out. */
export function dropFilterText(q: string, g: FilterGroup): string {
  if (g.phrase !== null && g.start !== null && g.end !== null) return keepWords(q, [{ phrase: g.phrase, start: g.start, end: g.end }]);
  return q.split(/(\s+)/).filter((w) => w.trim() !== g.filter).join("").replace(/\s+/g, " ").trim();
}

/** The box with every filter gone, as "Clear all" writes it: typed ones dropped, read ones kept as their words. */
export function wordsOnlyText(q: string, understood: { phrase: string; start: number; end: number }[]): string {
  const p = parseQuery(keepWords(q, understood));
  return formatQuery({ ...p, clauses: p.clauses.filter((c) => c.kind === "word" || c.kind === "phrase") });
}

/** Filters-only count for a query (refinement chips). */
export async function countOnly(ctx: EngineCtx, userId: string, query: string, opts: { understand?: boolean; tz?: string } = {}): Promise<number> {
  const r = await hybridSearch(ctx, userId, { q: query, limit: 1, ...opts });
  return r.total;
}
