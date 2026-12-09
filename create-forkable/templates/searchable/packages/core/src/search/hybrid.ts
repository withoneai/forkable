// Hybrid search (SPEC 9.2): Postgres full text + pgvector, fused with Reciprocal Rank
// Fusion, filtered by operators, boosted by importance, recency and named entities.

import { likeEscape } from "../like.js";
import { safeFacets, safeLink } from "../links.js";
import { sql, type SQL } from "drizzle-orm";
import type { EntityChip, ItemFacets, ItemKind, Lane, OpValue, ParsedQuery, ResultRow, SearchRequest, SearchResponse } from "../api-types.js";
import type { EntityRole } from "../contract.js";
import type { EngineCtx } from "../ctx.js";
import { pgliteFor } from "../db/engine.js";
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
import { guidanceFor, unknownWords } from "./guidance.js";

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

// ---------- the relevance floor (MCP test run 2026-12-07, B5, B11, B13; round 2) ----------

/**
 * Every cut-off of the relevance floor, in one place (round 2, B13). Distances are cosine distances of a
 * meaning model (0 the same, 1 unrelated); `titleClose` is pg_trgm similarity of the title to the words.
 * Tests and a debugging session may change them; the search reads them on every call.
 */
export const RELEVANCE = {
  /** A meaning match this close stands on its own (similarity 0.45 and up). */
  vecClose: 0.55,
  /** A meaning match this near the best one also counts, up to `floorMax`, only when the best is itself close (`nearBestUnder`). */
  nearBest: 0.05,
  floorMax: 0.65,
  nearBestUnder: 0.55,
  /** A record with almost no text (a payment customer, a chat profile) counts as a meaning match only this close. */
  textlessClose: 0.3,
  /** A title alone (no word of the query in the item) counts when it is at least this like the words: "globx" for Globex, never "the" for "the-praxs". */
  titleClose: 0.5,
  /**
   * In a time sort (newest first) a meaning-only match joins the items that have the words only this close
   * (similarity 0.65 and up): a near miss dated today would otherwise lead the list ahead of the thing asked
   * for (round 3, N2). With no item holding the words, `vecClose` decides as usual.
   */
  timeVecClose: 0.35,
  /** When nothing matches well, this many of the nearest are shown, said to be loosely related. */
  looseKeep: 10,
  /** Bulk mail (newsletters, promotions, automated senders) found by meaning only weighs this much against mail a person wrote. */
  bulkWeight: 0.6,
};
/** Kept for readers of the old names; the values live in RELEVANCE. */
export const VEC_CLOSE = RELEVANCE.vecClose;
export const VEC_NEAR_BEST = RELEVANCE.nearBest;
export const VEC_FLOOR_MAX = RELEVANCE.floorMax;
export const VEC_TEXTLESS_CLOSE = RELEVANCE.textlessClose;
export const LOOSE_KEEP = RELEVANCE.looseKeep;
/** Bodies shorter than this on a person, company or record are "almost no text". */
export const TEXTLESS_BODY = 80;

/** `titleSim`: how like the words the title is (pg_trgm similarity), when the title arm found it. */
export interface FloorRow { id: string; kw: boolean; title: boolean; exact: boolean; d: number | null; textless: boolean; titleSim?: number | null }
/** Why a row was kept: its words, a close title, an exact id or address, a close meaning, or only loosely (nothing better). */
export type KeptBy = "words" | "title" | "exact" | "meaning" | "loose";

/**
 * Which candidates really match the words. A keyword hit or an exact hit always does; a title alone when it
 * is close to the words (`titleClose`); a meaning-only match when it is close (`vecClose`), or near the best
 * meaning match (`nearBest`, under `floorMax`) when the best is itself close (`nearBestUnder`); a record with
 * almost no text only when very close. `meaning` false (no meaning model, or words-only sample vectors):
 * distances say nothing, so a meaning-only row stays as it was. `phrase`: a quoted phrase only matches its
 * words, nothing near and nothing loose. When nothing matches, the `looseKeep` nearest (by meaning, else by
 * title) are kept and `loose` says so.
 */
export function relevanceFloor(rows: FloorRow[], opts: { meaning?: boolean; phrase?: boolean } = {}): { keep: Set<string>; loose: boolean; matched: number; why: Map<string, KeptBy> } {
  const R = RELEVANCE;
  const meaning = opts.meaning ?? true;
  const ds = rows.filter((r) => r.d !== null && !r.textless).map((r) => r.d!);
  const best = ds.length ? Math.min(...ds) : Infinity;
  const why = new Map<string, KeptBy>();
  const reason = (r: FloorRow): KeptBy | null => {
    if (r.kw) return "words";
    if (r.exact) return "exact";
    if (opts.phrase) return null;
    if (r.title && (r.titleSim ?? 0) >= R.titleClose) return "title";
    if (r.d === null) return null;
    if (!meaning) return "meaning";
    if (r.textless) return r.d <= R.textlessClose ? "meaning" : null;
    if (r.d <= R.vecClose) return "meaning";
    if (best <= R.nearBestUnder && r.d <= best + R.nearBest && r.d <= R.floorMax) return "meaning";
    return null;
  };
  for (const r of rows) { const w = reason(r); if (w) why.set(r.id, w); }
  if (why.size) return { keep: new Set(why.keys()), loose: false, matched: why.size, why };
  if (opts.phrase) return { keep: new Set(), loose: false, matched: 0, why };
  const near = rows.filter((r) => r.d !== null).sort((a, b) => Number(a.textless) - Number(b.textless) || a.d! - b.d! || a.id.localeCompare(b.id));
  const titled = rows.filter((r) => r.d === null && r.title).sort((a, b) => (b.titleSim ?? 0) - (a.titleSim ?? 0) || a.id.localeCompare(b.id));
  const kept = [...near, ...titled].slice(0, R.looseKeep);
  for (const r of kept) why.set(r.id, "loose");
  return { keep: new Set(kept.map((r) => r.id)), loose: kept.length > 0, matched: 0, why };
}

/**
 * The meaning matches a time sort keeps (N2, round 3): none from a words-only model (sample vectors measure the
 * words); beside items that have the words, only the very close (`timeVecClose`); alone, the close (`vecClose`).
 * With nothing close and nothing with the words, the meaning matches stay as they are for the relevance floor.
 */
export function timeSortMeaning<T extends { d: number }>(vec: T[], kwCount: number, semantic: boolean): T[] {
  const cut = kwCount > 0 ? RELEVANCE.timeVecClose : RELEVANCE.vecClose;
  const strong = vec.filter((v) => semantic && v.d <= cut);
  return strong.length || kwCount ? strong : vec;
}

/** The query's plain words (three letters or more, no digits) include one that no item holds: the nearest rows are noise (round 3, B13). */
export async function looseIsNoise(ctx: EngineCtx, userId: string, text: string): Promise<boolean> {
  const words = [...new Set((text.match(/[\p{L}][\p{L}\p{N}'-]{2,}/gu) ?? []).map((w) => w.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase()).filter((w) => !/\d/.test(w)))].slice(0, 8);
  return words.length > 0 && (await unknownWords(ctx, userId, words)).length > 0;
}

/** Mail nobody wrote to the person: a newsletter, a promotion, an automated sender (B13: under person-written mail by meaning). */
export function isBulkMail(it: { kind: string; lane?: string | null; labels?: string[] | null; facets?: unknown }): boolean {
  if (it.kind !== "email_thread") return false;
  if (it.lane === "low") return true;
  if ((it.labels ?? []).some((l) => ["CATEGORY_PROMOTIONS", "CATEGORY_UPDATES", "CATEGORY_SOCIAL", "CATEGORY_FORUMS"].includes(l))) return true;
  const f = (it.facets ?? {}) as Record<string, unknown>;
  if (f.listUnsubscribe || f.bulk === true) return true;
  const from = String(f.lastFrom ?? f.from ?? "").toLowerCase();
  const addr = /<([^>]+)>/.exec(from)?.[1] ?? from.trim();
  return new RegExp(NO_REPLY_RE).test(addr);
}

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
  const words = v.split(/\s+/).filter(Boolean).map((w) => w.replace(/[^\p{L}\p{N}.'-]/gu, "")).filter(Boolean);
  if (!words.length) return [];
  const conds = words.map((w) => sql`(lower(e.name) like ${likeEscape(w) + "%"} or lower(e.name) like ${"% " + likeEscape(w) + "%"})`);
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

/** The words for finished work in any tool, as whole words of a status or stage ("Released to Customers", "Closed Won"). */
export const DONE_WORDS = ["done", "closed", "closedlost", "closedwon", "lost", "won", "completed", "complete", "canceled", "cancelled", "archived", "resolved", "duplicate", "merged", "declined", "released", "shipped", "published", "finished", "rejected", "wontfix"];
const DONE_RE = `(^|[^a-z])(${DONE_WORDS.join("|")})([^a-z]|$)`;
/** A tool's own type for a state, when its profile keeps one (Linear: completed, canceled, duplicate are finished). */
const DONE_TYPES = ["completed", "canceled", "cancelled", "duplicate", "done", "closed"];
/** The status a person sees: the tool's own word, a deal's stage, a task's state. */
const STATUS_SQL = sql`lower(coalesce(nullif(i.status, ''), i.facets->>'stage', i.facets->>'state', ''))`;
/** Finished: the tool's own state type says so (Linear's stateType completed, canceled, duplicate), or the words of its status do. */
const FINISHED_SQL = sql`(lower(coalesce(i.facets->>'stateType', '')) in (${sql.join(DONE_TYPES.map((d) => sql`${d}`), sql`, `)}) or ${STATUS_SQL} ~ ${DONE_RE})`;
/**
 * Open (is:open, status:open; round 2, N4): only work that has a status (a task or an issue, a deal) and is
 * not finished. Mail, notes and anything with no status is never "open".
 */
const OPEN_COND = sql`(i.kind in ('task', 'deal') and ${STATUS_SQL} <> '' and not ${FINISHED_SQL})`;
/** Closed (status:closed): work with a status that is finished, by the same rules. */
const CLOSED_COND = sql`(i.kind in ('task', 'deal') and ${STATUS_SQL} <> '' and ${FINISHED_SQL})`;
/** A due or close day before today, on something still open (is:overdue). The date column first, else the facet when it reads as a date. */
const DUE_SQL = sql`coalesce(i.due_at, case when (coalesce(i.facets->>'due', i.facets->>'closeDate')) ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}' then (coalesce(i.facets->>'due', i.facets->>'closeDate'))::timestamptz end)`;
/** Calendar answers and invitations sent as mail ("Accepted: Weekly sync @ Tue", "Invitation: ..."): the event says it better. */
export const CALENDAR_REPLY_RE = "^(accepted|declined|tentative|tentatively accepted|invitation|updated invitation|new time proposed|proposed new time|new event|canceled event|cancelled event|event canceled|invitation from google calendar)( \\([^)]*\\))?:\\s";
const CALENDAR_REPLY = new RegExp(CALENDAR_REPLY_RE, "i");
export const isCalendarReply = (r: { kind: string; title: string }): boolean => r.kind === "email_thread" && CALENDAR_REPLY.test(r.title);
/** A calendar reply's score when the words do not ask for one: under the mail that is about the thing (improvement 6). */
export const CALENDAR_REPLY_WEIGHT = 0.3;

/** Senders that never wait on a reply: automated mail is not "awaiting my reply" (nor mail sorted as low, or a mail tool's promotions, updates, social and forums tabs). */
const NO_REPLY_RE = "(^|[^a-z])(no-?reply|do-?not-?reply|notifications?|mailer-daemon|bounce|newsletter|news|updates?|alerts?|billing|receipts?|invoice)[^@]*@";
/** The address in a From line ("Priya Shah <priya@globex.com>" or the address alone), lower case. */
const LAST_FROM_ADDR = sql`lower(coalesce(substring(i.facets->>'lastFrom' from '<([^>]+)>'), trim(i.facets->>'lastFrom')))`;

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
/** `listRows`: full rows a filter listing reads at least (more for a deeper page), up to `listingRead`. */
export const PLAN_OPTS = { dateBounds: true, listing: true, listingRead: 2000, listRows: 500 };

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
  /** from:, to:, with:, about: values that match no person or company (they match nothing). */
  unknown?: string[];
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
  const unknown: string[] = [];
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
          for (const ch of chans) parts.push(sql`(lower(coalesce(i.container, '')) like ${"%" + likeEscape(ch) + "%"})`);
          break;
        }
        case "type": { const ks = texts(vals).flatMap((t) => TYPE_ALIASES[t.toLowerCase()] ?? []); parts.push(ks.length ? sql`i.kind in (${sql.join(ks.map((k) => sql`${k}`), sql`, `)})` : sql`false`); break; }
        case "is": for (const t of texts(vals).map((x) => x.toLowerCase())) {
          if (t === "unread") parts.push(sql`(i.facets->>'unread') = 'true'`);
          else if (t === "vip") parts.push(sql`i.lane = 'vip'`);
          else if (t === "needs-you" || t === "needs_you") parts.push(sql`i.lane = 'needs_you'`);
          else if (t === "waiting") parts.push(sql`i.lane = 'waiting'`);
          else if (t === "mine") parts.push(sql`exists (select 1 from entity_links l join entities e on e.id = l.entity_id where l.item_id = i.id and e.is_self and l.role in ('owner','assignee','organizer','author','from'))`);
          else if (t === "open") parts.push(OPEN_COND);
          // a task due or a deal closing before today, still open
          else if (t === "overdue") parts.push(sql`(i.kind in ('task', 'deal') and ${OPEN_COND} and ${DUE_SQL} < ${ymdInZone(ctx.now().getTime(), tz)}::date)`);
          // a mail thread whose last message is not the person's own and not automated: waiting on their reply
          else if (t === "unanswered" || t === "awaiting-reply") {
            const self = [...(await ownerAddresses(ctx, userId))];
            if (!self.length) { errors.push("is:unanswered needs the person's own address, and no connected mail account gives one yet."); parts.push(sql`false`); }
            else parts.push(sql`(i.kind = 'email_thread' and coalesce(i.facets->>'lastFrom', '') <> '' and ${LAST_FROM_ADDR} not in (${sql.join(self.map((a) => sql`${a}`), sql`, `)})
              and ${LAST_FROM_ADDR} !~ ${NO_REPLY_RE} and i.title !~* ${CALENDAR_REPLY_RE}
              and coalesce(i.lane, '') <> 'low' and not (i.labels && array['CATEGORY_PROMOTIONS', 'CATEGORY_UPDATES', 'CATEGORY_SOCIAL', 'CATEGORY_FORUMS']::text[]))`);
          }
          // the engine's clock, never the database's: both agree in production, and the aged-sample
          // checks move only the engine's (scripts/aged)
          else if (t === "upcoming") parts.push(sql`(i.kind = 'event' and coalesce((i.facets->>'start')::timestamptz, i.occurred_at) > ${ctx.now()})`);
          else if (t === "past") parts.push(sql`i.occurred_at < ${ctx.now()}`);
        } break;
        case "from": case "to": case "with": case "about": {
          const each = await Promise.all(texts(vals).map(async (t) => ({ t, ids: await resolveEntityValue(ctx, userId, t) })));
          const ids = each.flatMap((x) => x.ids);
          entityIds.push(...ids);
          for (const x of each) if (!x.ids.length && x.t.toLowerCase() !== "me") unknown.push(x.t);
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
        // status:open and status:closed are the groups over every tool's own words (is:open); any other value is the tool's word
        case "status": for (const t of texts(vals)) {
          const v = t.toLowerCase();
          if (v === "open") parts.push(OPEN_COND);
          else if (v === "closed") parts.push(CLOSED_COND);
          else parts.push(sql`lower(coalesce(i.status, '')) like ${likeEscape(v) + "%"}`);
        } break;
        case "stage": for (const t of texts(vals)) parts.push(sql`(lower(coalesce(i.facets->>'stage', i.status, '')) like ${likeEscape(t.toLowerCase()) + "%"})`); break;
        case "lane": for (const t of texts(vals)) parts.push(sql`i.lane = ${t.toLowerCase().replace("-", "_")}`); break;
        // which account of a platform (two Gmails): account:dana@acme.dev, or any part of it (account:acme.dev)
        case "account": { const ts = texts(vals).map((t) => `%${likeEscape(t.toLowerCase())}%`); if (ts.length) parts.push(sql`i.source_id in (select s.id from sources s where ${sql.join(ts.map((t) => sql`lower(s.connection_label) like ${t}`), sql` or `)})`); break; }
        case "label": for (const t of texts(vals)) parts.push(sql`exists (select 1 from unnest(i.labels) lb where lower(lb) = ${t.toLowerCase()})`); break;
        case "container": for (const t of texts(vals)) parts.push(sql`(lower(coalesce(i.container, '')) like ${"%" + likeEscape(t.toLowerCase()) + "%"})`); break;
        case "amount": for (const v of vals) if (v.t === "cmp" && typeof v.v === "number") parts.push(sql`((i.facets->>'amount') ~ '^-?[0-9.]+$' and (i.facets->>'amount')::numeric ${sql.raw(v.op)} ${v.v})`); break;
        case "id": for (const t of texts(vals)) parts.push(sql`(i.id = ${t} or i.external_id = ${t} or lower(i.facets->>'key') = ${t.toLowerCase()})`); break;
      }
      return parts.length ? sql`(${sql.join(parts, sql` or `)})` : null;
    };
    // two is: filters are both true (is:unread is:unanswered); a comma list inside one is any of them
    const posGroups = groups.filter((g) => !g.negate);
    let p = !pos.length ? null : key === "is" && posGroups.length > 1
      ? await (async () => { const each = (await Promise.all(posGroups.map((g) => build(g.values)))).filter((x): x is SQL => !!x); return each.length ? sql`(${sql.join(each, sql` and `)})` : null; })()
      : await build(pos);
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
  return { where: sql.join(conds, sql` and `), entityIds: [...new Set(entityIds)], errors, extra: conds.length > 3, ...(unknown.length ? { unknown } : {}), ...(soft ? { soft } : {}) };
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
function partialNote(countsExact: boolean, shown: number): NonNullable<SearchResponse["partial"]> {
  const n = PLAN_OPTS.listingRead.toLocaleString("en-US");
  // the rows here are a part of what matches: said so, so "102 matches" never reads as all of them (B15 item 12)
  return {
    reason: "newest", read: PLAN_OPTS.listingRead, countsExact,
    text: `More than ${n} items match these filters; the ${shown.toLocaleString("en-US")} listed are the newest of them, not all${countsExact ? "" : ", and the counts are of the newest too"}. Add a word, a person or a date to narrow it.`,
  };
}

/**
 * PGlite cannot give up on a statement: `statement_timeout` never fires there and a cancel is ignored, so
 * a count would run to its end with every other query waiting behind it (docs/PGLITE.md). There the two
 * helpers below stop counting after this many matching rows instead and answer null ("gave up") past it:
 * 500 rows for each millisecond of the budget (a count ran at about 700 matches a millisecond on PGlite in
 * the audit), never under 20,000. It bounds the usual slow case, a filter that matches a great many rows.
 * It does not bound a filter that matches few rows but has to read many to find them.
 */
export const pgliteCountCap = (ms: number): number => Math.max(20_000, Math.round(ms) * 500);

/** Counts by kind and tool for a where, given `ms` before it gives up (null) so a page never waits on a count. */
async function countsWithin(ctx: EngineCtx, where: SQL, ms: number): Promise<{ kind: ItemKind; platform: string; n: number }[] | null> {
  if (pgliteFor(ctx.db)) {
    const cap = pgliteCountCap(ms);
    const r = (await ctx.db.execute(sql`select x.kind, x.platform, count(*)::int as n from (select i.kind, i.platform from items i where ${where} limit ${cap + 1}) x group by 1, 2`)).rows as { kind: ItemKind; platform: string; n: number }[];
    return r.reduce((n, x) => n + x.n, 0) > cap ? null : r;
  }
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
  lane: Lane | null; importance: number | null; labels?: string[] | null;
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

/** Under this many rows, a search says what each filter hides even when not asked to (filterCounts "when_few"): an empty page, where guidance needs it. */
export const FILTER_COUNT_FEW = 1;
/** Keyword hits that make a good answer on their own: the query's meaning is not waited for past KW_GOOD_GRACE_MS. */
export const KW_GOOD = 10;
export const KW_GOOD_GRACE_MS = 250;
/** A search that went without meaning keeps doing so for its next pages, so paging never repeats or skips a row. */
const wordsOnlyPaths = new Map<string, number>();
const WORDS_ONLY_TTL_MS = 10 * 60_000;

/** At most this many items with a read sentence's leftover words, against many more under its filters alone: the filters' items follow them. */
export const FEW_WORD_HITS = 2;

/** Words too small to name as "the words no result had". */
const SMALL_WORDS = new Set(["a", "an", "the", "of", "to", "in", "on", "at", "by", "for", "from", "with", "about", "and", "or", "is", "are", "was", "it", "my", "me", "i", "this", "that"]);

export function terms(text: string): string[] {
  return text.toLowerCase().replace(/"/g, " ").split(/\s+/).filter((w) => w && w !== "or" && !w.startsWith("-")).map((w) => w.replace(/[^\p{L}\p{N}@.'-]/gu, "")).filter((w) => w.length >= 2 || CJK.test(w));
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
      if (j === 0 || !/[\p{L}\p{N}]/u.test(low[j - 1]!) || CJK.test(t)) {
        let e = j + stem.length;
        while (!CJK.test(t) && e < low.length && /[\p{L}\p{N}]/u.test(low[e]!)) e++;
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

/**
 * The owner's own addresses, the one place search reads them (is:unanswered, from:me): today every address
 * selfAddressesOf knows. Swap the body when the owner is identified better; callers stay the same.
 */
export async function ownerAddresses(ctx: EngineCtx, userId: string): Promise<Set<string>> {
  return selfAddressesOf(ctx, userId);
}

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
  return new RegExp(`(^|[^\\p{L}\\p{N}])${esc}($|[^\\p{L}\\p{N}])`, "u").test(t) ? EXACT_TITLE_BONUS / 2 : 0;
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

/**
 * A recurring meeting's instances fold into one row: the next one coming up, else the most recent one,
 * put where the first instance ranked (the rest follow and fold into it). Never an arbitrary instance a
 * year or two out because it ranked first (B7).
 */
export function seriesFirst<T extends { id: string; kind: ItemKind; occurred_at: Date | string; facets: ItemFacets; updated_at: Date | string | null }>(list: T[], seriesOf: Map<string, string>, now: number): T[] {
  const rep = new Map<string, T>();
  const better = (a: T, b: T) => {
    const ma = sortMoment(a), mb = sortMoment(b);
    if (ma > now && mb > now) return mb < ma ? b : a;
    if (ma > now) return a;
    if (mb > now) return b;
    return mb > ma ? b : a;
  };
  for (const x of list) { const k = seriesOf.get(x.id); if (k) { const c = rep.get(k); rep.set(k, c ? better(c, x) : x); } }
  const placed = new Set<string>();
  return list.flatMap((x) => {
    const k = seriesOf.get(x.id);
    if (!k) return [x];
    const r = rep.get(k)!;
    if (placed.has(k)) return x.id === r.id ? [] : [x];
    placed.add(k);
    return r.id === x.id ? [x] : [r, x];
  });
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
  const tq = tsq(q);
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
    limit ${WORD_CAPS.ranked}`);
}

/**
 * `ranked`: best first ranks the best this many keyword matches; past it the page says how many have the words.
 * `timeRead`: a time sort with words reads at least this many matches in time order (more for a deeper page),
 * up to `timeReadMax`. Tests lower them to reach the caps on the sample.
 */
export const WORD_CAPS = { ranked: 100, timeRead: 1000, timeReadMax: 5000 };
/** How long an exact count of everything with the words gets before the page says it is a lower bound. */
export const MATCH_COUNT_MS = 400;

/** Chinese, Japanese and Korean letters: written without spaces, so a word is a prefix of the run it sits in. */
export const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;

/** A letter in a script other than Latin (Arabic, Hebrew, Cyrillic, Chinese, ...). */
const NON_LATIN = /(?=\p{L})\P{Script=Latin}/u;

/**
 * The words as a tsquery (N7). Latin words go through websearch_to_tsquery as typed (English stems).
 * A word in another script has no stemmer and, in the index's C locale, keeps punctuation of its script
 * ("الدوحة،"); Chinese, Japanese and Korean have no spaces, so a whole run is one token ("中文测试"). There
 * each word is a prefix match ("الدوحة:*", "中文:*"). A Chinese word inside a run, not at its start, is not
 * found this way.
 */
export function tsq(q: string): SQL {
  if (!NON_LATIN.test(q)) return sql`websearch_to_tsquery('english', ${q})`;
  const parts = q.replace(/"/g, " ").split(/\s+/).filter((w) => w && w.toLowerCase() !== "or" && !w.startsWith("-"))
    .map((w) => w.replace(/[^\p{L}\p{N}]+/gu, "")).filter(Boolean)
    .map((w) => (NON_LATIN.test(w) ? `'${w}':*` : `'${w.toLowerCase()}'`));
  return sql`to_tsquery('english', ${parts.join(/\bOR\b/.test(q) ? " | " : " & ") || "''"})`;
}

/** An item has the words: its own text (with its chunks) or its title, every word unless the query says OR (N2). */
export function wordMatchSql(q: string): SQL {
  const tq = tsq(q);
  return sql`(i.tsv @@ ${tq} or to_tsvector('english', search_unaccent(coalesce(i.title, ''))) @@ ${tq})`;
}

/**
 * The keyword arm of a time sort (N2): every item with the words under `where`, in the page's time order
 * in SQL (the same order and tie on the id as a listing), at most `cap`; `more` when there are more.
 * Each word reads its GIN index; the sort is over the matches only.
 */
export async function keywordTimeIds(ctx: EngineCtx, where: SQL, q: string, sort: Exclude<SortOrder, "best">, at: Date, cap: number): Promise<{ ids: string[]; more: boolean }> {
  const r = await rows<{ id: string }>(ctx, sql`select i.id from items i where ${wordMatchSql(q)} and ${where} ${timeOrderSql(sort, at)} limit ${cap + 1}`);
  return { ids: r.slice(0, cap).map((x) => x.id), more: r.length > cap };
}

/** How many items match `where` (`from items i where ...`), given `ms` before it gives up (null), so a page never waits long on a number. */
export async function countWithin(ctx: EngineCtx, where: SQL, ms: number): Promise<number | null> {
  if (pgliteFor(ctx.db)) {
    // no timeout can fire on PGlite: stop after a cap of matches instead (pgliteCountCap)
    const cap = pgliteCountCap(ms);
    const n = Number(((await ctx.db.execute(sql`select count(*)::int as n from (select 1 from items i where ${where} limit ${cap + 1}) x`)).rows[0] as { n: number | string } | undefined)?.n ?? 0);
    return n > cap ? null : n;
  }
  const q = sql`select count(*)::int as n from items i where ${where}`;
  try {
    return await ctx.db.transaction(async (tx) => {
      await tx.execute(sql.raw(`set local statement_timeout = ${Math.max(1, Math.round(ms))}`));
      return Number(((await tx.execute(q)).rows[0] as { n: number | string } | undefined)?.n ?? 0);
    });
  } catch (e) {
    if ((e as { code?: string }).code === "57014" || (e as { cause?: { code?: string } }).cause?.code === "57014") return null;
    throw e;
  }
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
export async function titleIds(ctx: EngineCtx, where: SQL, q: string, strongMin = TITLE_STRONG): Promise<{ id: string; s: number }[]> {
  if (strongMin > 0) {
    const hits = await rows<{ id: string }>(ctx, sql`
      select i.id from items i where to_tsvector('english', search_unaccent(coalesce(i.title, ''))) @@ to_tsquery('english', ${anyWord(q)}) and ${where}
      order by i.occurred_at desc nulls last limit ${TITLE_STRONG_READ}`);
    if (hits.length >= strongMin) {
      return rows<{ id: string; s: number }>(ctx, sql`
        select i.id, similarity(lower(i.title), ${q})::float8 as s from items i where i.id in (${sql.join(hits.map((h) => sql`${h.id}`), sql`, `)}) and similarity(lower(i.title), ${q}) > 0.3
        order by similarity(lower(i.title), ${q}) desc, i.id limit 20`);
    }
  }
  // `%` reads the trigram index (items_title_trgm_idx, migration 0010) at pg_trgm's default threshold, 0.3;
  // the similarity test after it keeps the answer exactly "more than 0.3" (E-06)
  return rows<{ id: string; s: number }>(ctx, sql`
    select i.id, similarity(lower(i.title), ${q})::float8 as s from items i where ${where} and lower(i.title) % ${q} and similarity(lower(i.title), ${q}) > 0.3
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
export async function vectorIds(ctx: EngineCtx, userId: string, model: string, vector: number[], where: SQL, extra: boolean, first = VEC_NEIGHBOURS): Promise<{ id: string; d: number }[]> {
  // a query with no features (only stop words: "the") has no direction; its distance to everything is NaN, so it never matched
  if (!vector.some((x) => x !== 0)) return [];
  const v = vectorLiteral(vector);
  return ctx.db.transaction(async (tx) => {
    let ids: { id: string; d: number }[] = [];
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
        select coalesce((select json_agg(json_build_object('id', item_id, 'd', d) order by d, item_id) from (select item_id, d from f where d < ${VEC_MAX_DISTANCE} order by d, item_id limit 100) x), '[]'::json) as ids`)).rows[0] as { ids: { id: string; d: number }[] } : { ids: [] };
      ids = r.ids.map((x) => ({ id: x.id, d: Number(x.d) }));
      const far = nn.reduce((m, x) => Math.max(m, Number(x.d)), 0);
      // complete: every neighbour was read, the farthest read is already past the cut, or 100 items were kept
      if (nn.length < n || far >= VEC_MAX_DISTANCE || ids.length >= 100) return ids;
    }
    if (!extra) return ids;
    const few = ((await tx.execute(sql`select count(*)::int as n from (select 1 from items i where ${where} limit ${VEC_EXACT_MAX + 1}) t`)).rows[0] as { n: number }).n <= VEC_EXACT_MAX;
    if (!few) return ids;
    const r = await tx.execute(sql`
      select item_id as id, d from (
        select ch.item_id, min(e.embedding <=> ${v}::vector) as d
        from items i join chunks ch on ch.item_id = i.id join chunk_embeddings e on e.chunk_id = ch.id
        where e.user_id = ${userId} and e.model = ${model} and ${where}
        group by ch.item_id having min(e.embedding <=> ${v}::vector) < ${VEC_MAX_DISTANCE} order by d, ch.item_id limit 100) t`);
    return (r.rows as { id: string; d: number | string }[]).map((x) => ({ id: x.id, d: Number(x.d) }));
  });
}

export async function hybridSearch(ctx: EngineCtx, userId: string, req: SearchRequest, inner = false): Promise<SearchResponse> {
  const t0 = Date.now();
  // where the time goes, per step (improvement 11): on the response when asked, in the log with SEARCHABLE_SEARCH_TIMING=1
  const spans: Record<string, number> = {};
  let lap = t0;
  const mark = (name: string) => { const n = Date.now(); spans[name] = (spans[name] ?? 0) + (n - lap); lap = n; };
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
  mark("understand");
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
  // letters in any script (Arabic, Chinese, ...), not only a to z (round 2, N7)
  let hasText = /[\p{L}\p{N}]/u.test(text.replace(/\bOR\b/g, ""));
  const hadText = hasText;
  // "((((" or "--": something typed, nothing to search for and no filter: no rows, never every item (B13)
  const noWords0 = !hadText && !!(req.q ?? "").trim() && !parsed.clauses.some((c) => c.kind === "op") && !req.since && !req.until;
  // what a read sentence leaves can be only small words ("where are we" of "where are we with
  // Globex"): nothing to match, so the filters list on their own instead of finding nothing (D48)
  // only common words ("the", "of the"): nothing to match. With a filter the filters list on their own;
  // without one the page says the words are too common to search for (B13)
  let stopWords = false;
  if (hasText) {
    const r = await rows<{ empty: boolean }>(ctx, sql`select ${tsq(text)}::text = '' as empty`);
    if (r[0]?.empty) {
      hasText = false;
      if (!understanding?.understood.length && !parsed.clauses.some((c) => c.kind === "op") && !req.since && !req.until) stopWords = true;
    }
  }
  const noWords = noWords0 || stopWords;
  mark("filters");
  const settings = await ctx.settingsFor(userId);
  const sample = (await rows<{ s: boolean }>(ctx, sql`select is_sample as s from users where id = ${userId}`))[0]?.s ?? false;
  const embedder = pickEmbedder(settings, sample ? "fixture" : "connect");
  const ts = terms(text);
  /** Only quoted words: those words in that order, or nothing (B13). */
  const phraseOnly = parsed.clauses.some((c) => c.kind === "phrase" && !c.negate) && !parsed.clauses.some((c) => c.kind === "word" && !c.negate);

  let fused: FusedRank[] = [];
  let candidateWhere: SQL = filters.where;
  let status = { model: embedder.id, semantic: false, reason: null, platform: null, message: null } as SearchResponse["embedder"];
  let fallback: SearchResponse["fallback"] = null;
  let kwText = text;
  let exact: ExactHit = { itemIds: [], entityIds: [], why: null };
  let didYouMean: string | null = null;
  let andEmpty = false;
  /** Each meaning match's distance, for the relevance floor. */
  const vecD = new Map<string, number>();
  /** Each title-arm row's likeness to the words, for the relevance floor's title rule. */
  const titleSim = new Map<string, number>();
  /** Why each row was kept (debug). */
  let keptBy = new Map<string, KeptBy>();
  const pools = { keyword: 0, meaning: 0, title: 0 };
  let loose = false;
  let matched: number | null = null;
  // a time sort with words lists every item with the words in time order, never a re-sort of the best 100 (N2)
  const timeSort = sort !== "best";
  const timeCap = Math.min(WORD_CAPS.timeReadMax, Math.max(WORD_CAPS.timeRead, offset + limit + Math.min(200, WORD_CAPS.timeRead)));
  let kwMore = false;
  if (hasText) {
    const kwFor = async (q: string): Promise<{ id: string }[]> => {
      if (!timeSort) return keywordIds(ctx, userId, filters.where, q);
      const r = await keywordTimeIds(ctx, filters.where, q, sort as Exclude<SortOrder, "best">, ctx.now(), timeCap);
      kwMore = r.more;
      return r.ids.map((id) => ({ id }));
    };
    // meaning reads the whole sentence when names were read from it ("contract review with Globex"
    // keeps Globex in the meaning while the filter keeps it in the links), else what is left.
    // It is asked for at once and the keyword arm runs while it comes (improvement 11)
    const pathKey = `${userId}\u0000${normalQuery(req.q)}\u0000${req.since ?? ""}\u0000${req.until ?? ""}\u0000${req.time ?? ""}\u0000${req.scope ?? ""}`;
    const wordsOnly = (req.offset ?? 0) > 0 && (wordsOnlyPaths.get(pathKey) ?? 0) > Date.now() - WORDS_ONLY_TTL_MS;
    const embedding = wordsOnly ? null : embedQueryWithStatus(ctx, userId, soft.size ? req.q : text, { fresh: req.fresh });
    let kw = await kwFor(text);
    andEmpty = kw.length === 0;
    mark("keyword");
    // a good keyword answer does not wait on the remote embedding past a short grace; the embedding still
    // finishes and is cached for the next search. Its next pages go without meaning too, so paging is stable.
    let qv: Awaited<ReturnType<typeof embedQueryWithStatus>>;
    if (!embedding) qv = { vector: null, status: await semanticStatus(ctx, userId) };
    else if ((req.offset ?? 0) === 0 && kw.length >= Math.max(KW_GOOD, req.limit ?? 30) && !req.fresh) {
      const late = Symbol("late");
      const got = await Promise.race([embedding, new Promise<typeof late>((done) => setTimeout(() => done(late), KW_GOOD_GRACE_MS))]);
      if (got === late) {
        embedding.catch(() => {});
        wordsOnlyPaths.set(pathKey, Date.now());
        if (wordsOnlyPaths.size > 2000) { const k = wordsOnlyPaths.keys().next().value; if (k) wordsOnlyPaths.delete(k); }
        qv = { vector: null, status: await semanticStatus(ctx, userId) };
        spans.embedSkipped = 1;
      } else qv = got;
    } else qv = await embedding;
    if (qv.vector) wordsOnlyPaths.delete(pathKey);
    mark("embed");
    status = qv.status;
    let vec: { id: string; d: number }[] = [];
    if (qv.vector) vec = await vectorIds(ctx, userId, embedder.id, qv.vector, filters.where, filters.extra);
    // in time order a meaning match counts only when it is close on its own: a near miss dated today would
    // otherwise come first (N2). Words-only sample vectors measure the words, so there the words decide.
    if (timeSort && vec.length) vec = timeSortMeaning(vec, kw.length, status.semantic && !embedder.local);
    for (const v of vec) vecD.set(v.id, v.d);
    mark("vector");
    // every word together found nothing and no semantic arm can stand in: any of the words (D44).
    // A read sentence tries it even with meaning on, since its filters already narrow the page.
    // never for a quoted phrase: its words in that order or nothing (B13)
    if (!kw.length && ts.length >= 2 && (!status.semantic || read) && !phraseOnly) {
      const orText = ts.join(" or ");
      const kw2 = await kwFor(orText);
      if (kw2.length) { kw = kw2; kwText = orText; fallback = "or"; }
    }
    let title: { id: string; s: number }[] = [];
    // a title only like the words (a typo, a near name) joins a time sort only when nothing has the words (N2)
    if (ts.length >= 1 && ts.length <= 3 && (!timeSort || !kw.length) && (await hasTrgm(ctx))) {
      title = await titleIds(ctx, filters.where, ts.join(" "));
    }
    for (const t of title) titleSim.set(t.id, Number(t.s));
    const target = exactTarget(parsed);
    if (target) exact = await exactLane(ctx, userId, target, filters.where);
    mark("title");
    pools.keyword = kw.length; pools.meaning = vec.length; pools.title = title.length;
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

  let LIST_ROWS = Infinity;
  // raw lists every record as it is (consolidate: false), in plain time order
  const consolidateList = req.consolidate !== false;
  // items for the candidates (text) or the newest N (filters only)
  let ordered = hasText
    ? fused.length ? await rows<ItemRowLite>(ctx, sql`select i.* from items i where ${candidateWhere}`) : []
    : noWords ? [] : await (async () => {
      const { where } = await listed(filters);
      // the rows a page needs and more, so a deep page is never empty while the total says there are more
      // a listing by time puts calendar answers sent as mail after the rest, as a search with words does (round 3, I6)
      return rows<ItemRowLite>(ctx, sql`select i.* from items i where ${where} ${timeOrderSql(sort, ctx.now(), consolidateList)} limit ${LIST_ROWS = Math.min(PLAN_OPTS.listingRead, Math.max(PLAN_OPTS.listRows, offset + limit + Math.min(100, PLAN_OPTS.listRows)))}`);
    })();

  mark("rows");
  // a filter listing read at most LIST_ROWS full rows; past that the total is the exact count (below), not the rows read
  const listCut = !hasText && !noWords && ordered.length >= LIST_ROWS;
  // the relevance floor: only what really matches the words is ranked, counted and time-ordered (B5, B11, B13).
  // Meaning distances count only from a meaning model (the sample's words-only hash vectors are not on that
  // scale); the title and phrase rules hold everywhere
  if (hasText && ordered.length) {
    const ft = new Map(fused.map((f) => [f.id, f]));
    const fl = relevanceFloor(ordered.map((it) => {
      const f = ft.get(it.id);
      return { id: it.id, kw: f?.kw != null, title: f?.title != null, titleSim: titleSim.get(it.id) ?? null, exact: exact.itemIds.includes(it.id), d: vecD.get(it.id) ?? null,
        textless: ["person", "company", "record"].includes(it.kind) && (it.body ?? "").trim().length < TEXTLESS_BODY };
    }), { meaning: status.semantic && !embedder.local, phrase: phraseOnly });
    // nothing matched, and a word of the query is in no item at all ("xyzzy plugh"): the nearest few are not
    // loosely related, they are noise; gibberish finds nothing (round 3, B13)
    if (fl.loose && await looseIsNoise(ctx, userId, text)) { fl.keep.clear(); fl.why.clear(); fl.loose = false; }
    keptBy = fl.why;
    if (fl.keep.size < ordered.length) {
      ordered = ordered.filter((it) => fl.keep.has(it.id));
      fused = fused.filter((f) => fl.keep.has(f.id));
      candidateWhere = fused.length ? sql`i.id in (${sql.join(fused.map((f) => sql`${f.id}`), sql`, `)})` : sql`false`;
    }
    loose = fl.loose;
    matched = fl.matched;
  }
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
  const askedReplies = /\b(accept(ed)?|declin(e|ed)|tentative|invit(e|es|ation|ations)|rsvp)\b/i.test(text);
  const now = ctx.now().getTime();
  const fusedById = new Map(fused.map((f) => [f.id, f]));
  const fusedMap = new Map<string, FusedEntry>();
  for (const it of ordered) {
    const f = fusedById.get(it.id) ?? { id: it.id, kw: null, vec: null, title: null, rrf: 0 };
    // a meeting next week is as near as one last week: distance from now, either way (audit D-03)
    const age = Math.abs(now - sortMoment(it)) / 86_400_000;
    let score = hasText ? boostScore(f.rrf + titleBonus(it.title, phrase), it.importance, age, linked.has(it.id), it.kind, it.title) : 0;
    if (hasText && people.get(it.id)?.lone) score *= LONE_RECORD_WEIGHT;
    // a calendar answer sent as mail ranks under the mail about the thing, unless the words ask for one
    if (hasText && !askedReplies && isCalendarReply(it)) score *= CALENDAR_REPLY_WEIGHT;
    // found by meaning only, bulk mail ranks under mail a person wrote (B13)
    if (hasText && f.kw == null && f.vec != null && isBulkMail(it)) score *= RELEVANCE.bulkWeight;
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
    if (sort !== "best") {
      list.sort(timeOrder(sort, now));
      // calendar answers and invitations sent as mail come after the rest in time order too, unless the
      // words ask for them: the meeting and the mail about it say more (round 2, I6)
      if (!askedReplies) list = [...list.filter((x) => !isCalendarReply(x)), ...list.filter((x) => isCalendarReply(x))];
    }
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
  // the row a series folds into is its next meeting (else the last one), where the series first ranks (B7)
  if (seriesOf.size) list = seriesFirst(list, seriesOf, now);
  const seenFold = new Map<string, string>();
  const foldBy = new Map<string, { by: "series" | "channel_day" | "calendar_replies"; count: number }>();
  for (const it of list) {
    const th = consolidate ? thingOf.get(it.id) : undefined;
    if (th) {
      const best = seenThing.get(th);
      if (best) { fold2(best, it); continue; }
      seenThing.set(th, it.id);
    }
    const day = consolidate && !req.group && it.kind === "message" && it.container ? `day\u0000${it.source_id}\u0000${it.container}\u0000${new Date(it.occurred_at).toISOString().slice(0, 10)}` : null;
    // calendar answers and invitations about one meeting ("Accepted: Weekly sync", "Declined: Weekly sync") are one row (improvement 6)
    const reply = consolidate && !askedReplies && isCalendarReply(it) ? `calreply\u0000${it.source_id}\u0000${it.title.replace(new RegExp(CALENDAR_REPLY_RE, "i"), "").replace(/\s*@.*$/, "").trim().toLowerCase()}` : null;
    const fk = seriesOf.has(it.id) ? `series\u0000${seriesOf.get(it.id)}` : day ?? reply;
    if (fk) {
      const best = seenFold.get(fk);
      if (best) {
        fusedMap.get(best)!.group++; collapsed.push({ kind: it.kind, platform: it.platform });
        const f = foldBy.get(best)!; f.count++;
        continue;
      }
      seenFold.set(fk, it.id);
      foldBy.set(it.id, { by: seriesOf.has(it.id) ? "series" : day ? "channel_day" : "calendar_replies", count: 1 });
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

  mark("rank_group");
  // counts over the unscoped candidate set
  // a listing past its read cap: the exact counts when they come quickly, else the counts of the items read
  let partial: SearchResponse["partial"] = null;
  let countWhere = hasText ? sql`${unscoped.where} and ${candidateWhere}` : noWords ? sql`false` : unscoped.where;
  let cr: { kind: ItemKind; platform: string; n: number }[] | null = noWords ? [] : null;
  if (!hasText && !noWords) {
    const [page, all] = [await listed(filters), await listed(unscoped)];
    if (page.partial || all.partial) {
      // a read "with" past its cap has no index-friendly exact count (every item naming it), so it is not tried
      cr = all.wide ? null : await countsWithin(ctx, unscoped.where, LISTING_COUNT_MS);
      partial = partialNote(cr !== null, grouped.length);
    }
    countWhere = all.where;
  }
  // words with more matches than the page read (a time sort past its read, best first past the ranked 100):
  // the true number with the words, counted in SQL, and the page says what it shows of them (N2, B5)
  let total = grouped.length;
  if (hasText && !fallback && !unmatched) {
    const vecOnly = [...vecD.keys()].filter((id) => fusedById.get(id)?.kw == null && fusedMap.has(id));
    const allWhere = sql`(${wordMatchSql(kwText)}${vecOnly.length ? sql` or i.id in (${sql.join(vecOnly.map((x) => sql`${x}`), sql`, `)})` : sql``})`;
    const ranked = !timeSort && fused.filter((f) => f.kw != null).length >= WORD_CAPS.ranked;
    if (kwMore || ranked) {
      const n = await countWithin(ctx, sql`${filters.where} and ${allWhere}${sort === "upcoming" ? sql` and ${MOMENT_SQL} > ${ctx.now().toISOString()}::timestamptz` : sql``}`, MATCH_COUNT_MS);
      const all = n === null ? null : Math.max(grouped.length, n - collapsed.length);
      if (kwMore) {
        if (all !== null) total = all;
        const tabs = await countsWithin(ctx, sql`${unscoped.where} and ${allWhere}`, MATCH_COUNT_MS);
        if (tabs) cr = tabs;
        partial = {
          reason: "newest", read: timeCap, countsExact: tabs !== null, matches: all,
          text: all !== null
            ? `${all.toLocaleString("en-US")} items have these words; this list reads the ${timeCap.toLocaleString("en-US")} ${sort === "newest" ? "newest" : sort === "oldest" ? "oldest" : "soonest"} of them, so a page past that is empty. Add a date or a filter to reach the rest.`
            : `More than ${timeCap.toLocaleString("en-US")} items have these words; the list reads the ${timeCap.toLocaleString("en-US")} ${sort === "newest" ? "newest" : sort === "oldest" ? "oldest" : "soonest"} of them. Add a date or a filter to reach the rest.`,
        };
      } else if (all === null || all > grouped.length) {
        partial = {
          reason: "ranked", read: WORD_CAPS.ranked, countsExact: false, matches: all,
          text: `${all === null ? "More than " + WORD_CAPS.ranked : all.toLocaleString("en-US")} items have these words; best first ranks the best ${WORD_CAPS.ranked} of them. Sort by newest (or add a date) to go through all of them.`,
        };
      }
    }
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
  // a listing past the rows it read: the total is its count (in the page's tab), never the rows read (round 2, N2)
  if (listCut) total = Math.max(grouped.length, req.scope && req.scope !== "all" ? scope[req.scope] ?? 0 : scope.all ?? 0);
  if (partial && partial.reason === "newest" && partial.countsExact && !hasText) partial = { ...partial, matches: total };
  // what each filter hides is what dropping it adds, measured by running the very search the Drop
  // button runs (the same scope, the same reading), so the number on the page never disagrees with
  // the page it opens, in any mode: plain, any of the words, or the filters fallback
  mark("counts");
  let hiddenByFilters = 0;
  let hiddenBy: NonNullable<SearchResponse["hiddenBy"]> = [];
  const groups = inner ? [] : filterGroups(parsed, understanding?.understood ?? []);
  if (groups.length && (hadText || !grouped.length) && groups.length <= 6 && (req.filterCounts === "always" || grouped.length < FILTER_COUNT_FEW)) {
    const totalOf = async (q: string) => (await hybridSearch(ctx, userId, { ...req, q, limit: 1, offset: 0 }, true)).total;
    for (const g of groups) {
      const n = (await totalOf(dropFilterText(req.q, g))) - total;
      if (n > 0) hiddenBy.push({ ...g, n });
    }
    hiddenBy.sort((a, b) => b.n - a.n);
    // every filter at once: one number for "Clear all", and with one filter it is that filter's own
    if (groups.length === 1) hiddenByFilters = hiddenBy[0]?.n ?? 0;
    else if (hadText) hiddenByFilters = Math.max(0, (await totalOf(wordsOnlyText(req.q, understanding?.understood ?? []))) - total);
  }

  mark("hidden_by");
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
  mark("undated_fresh");
  const results0 = await withThings(ctx, userId, await toResultRows(ctx, page, fusedMap, fallback ? terms(text) : ts, { tz, now: nowMs, stale: staleSourceIds(freshness) }), thingOf, consolidate);
  // what a row stands for beyond itself, and the records that link to it (C-13, C-14, mentions)
  const mentions = await mentionedIn(ctx, userId, page.map((p) => p.id));
  const results = results0.map((r) => {
    const src = r.best ?? r.id;
    const f = foldBy.get(src);
    const m = mentions.get(src);
    const dbg = req.debug ? (() => {
      const fe = fusedMap.get(src);
      const it = page.find((p) => p.id === src);
      return { debug: {
        matchedBy: (keptBy.get(src) ?? (hasText ? (fe?.kw != null ? "words" : fe?.vec != null ? "meaning" : fe?.title != null ? "title" : "exact") : "filters")) as NonNullable<ResultRow["debug"]>["matchedBy"],
        distance: vecD.get(src) ?? null, titleSimilarity: titleSim.get(src) ?? null,
        ranks: { kw: fe?.kw ?? null, vec: fe?.vec ?? null, title: fe?.title ?? null }, rrf: fe?.rrf ?? 0, score: fe?.score ?? 0,
        bulk: !!it && hasText && fe?.kw == null && fe?.vec != null && isBulkMail(it),
      } };
    })() : {};
    return { ...r, ...(f && f.count > 1 ? { grouped: f } : {}), ...(m ? { mentionedIn: m } : {}), ...dbg };
  });
  const queryId = newId("q");
  // rerank asks Jev about the person's own words (the whole sentence reads better than what is left of it)
  if (!inner) queries.set(queryId, { userId, q: req.q, at: Date.now(), ids: grouped.slice(0, 100).map((g) => g.id), alias: new Map(results.filter((r) => r.best && r.best !== r.id).map((r) => [r.best!, r.id])), rows: results, understand: !!req.understand, tz });
  if (queries.size > 500) { const first = queries.keys().next().value; if (first) queries.delete(first); }
  mark("rows_out");
  const dated = parsed.clauses.some((c) => c.kind === "op" && DATE_KEYS.has(c.key));
  // what to try next (A-24): only for the person's own search, never for the counts it runs itself
  const nearPerson = didYouMean ? (await entityChips(ctx, [didYouMean]))[0] ?? null : null;
  const suggestion = inner ? null : await guidanceFor(ctx, userId, {
    q: req.q, total, fallback, hiddenBy, freshness, nearPerson: nearPerson?.name ?? null, loose, noWords, stopWords,
    searchedAs, unknownNames: filters.unknown,
    what: whatAsked(parsed, understanding?.understood ?? []),
    nearest: async (q, o) => {
      const r = await hybridSearch(ctx, userId, { ...req, q, limit: 5, offset: 0, understand: false, sort: "newest", ...(o?.noTime ? { since: undefined, until: undefined } : {}) }, true);
      // the latest real thing: a calendar answer sent as mail says less than the mail or the meeting
      const x = r.results.find((y) => !isCalendarReply(y)) ?? r.results[0];
      return x ? { title: x.title ? x.title.slice(0, 80) : null, human: x.when?.human ?? x.occurredAt } : null;
    },
    text: parsed.clauses.flatMap((c) => ((c.kind === "word" || c.kind === "phrase") && !c.negate ? [c.value] : [])).join(" "),
    timeAsked: !!(req.since || req.until),
    platforms: parsed.clauses.flatMap((c) => (c.kind === "op" && c.key === "source" && !c.negate ? c.values.flatMap((v) => (v.t === "text" ? [String(v.v).toLowerCase()] : [])) : [])),
    count: async (q, o) => (await hybridSearch(ctx, userId, { ...req, q, limit: 1, offset: 0, understand: false, ...(o?.noTime ? { since: undefined, until: undefined } : {}) }, true)).total,
  }).catch(() => null);
  mark("guidance");
  if (!inner && process.env.SEARCHABLE_SEARCH_TIMING === "1") ctx.log(`search timing ${Date.now() - t0} ms: ${Object.entries(spans).map(([k, v]) => `${k} ${v}`).join(", ")}`);
  return {
    ...(req.timings ? { timings: { ...spans, total: Date.now() - t0 } } : {}),
    ...(req.debug ? { debug: { pools: { ...pools, kept: hasText ? ordered.length : 0 }, relevance: { ...RELEVANCE } } } : {}),
    queryId, parsed, total, ...(loose ? { loose } : {}), partial, hiddenByFilters, hiddenBy, unmatched, ...(wordHits.length ? { matchedWords: wordHits.length } : {}),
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

/** What the filters ask for in words ("from Priya Shah", "in Granola"), for guidance: read labels first, else the typed filter. */
export function whatAsked(parsed: ParsedQuery, understood: { kind: string; label: string; filter: string }[]): string {
  const lower = (l: string) => l.charAt(0).toLowerCase() + l.slice(1);
  const read = understood.filter((u) => u.kind === "person" || u.kind === "company" || u.kind === "source");
  const taken = new Set(read.flatMap((u) => u.filter.split(" ")));
  const typed = parsed.clauses.flatMap((c) => (c.kind === "op" && !c.negate && ["from", "to", "with", "source"].includes(c.key) && !taken.has(c.raw)
    ? [`${c.key === "source" ? "in" : c.key} ${c.values.map((v) => (v.t === "text" ? v.v : "")).filter(Boolean).join(" or ")}`] : []));
  return [...read.map((u) => lower(u.label)), ...typed].join(" ");
}

/** The query as a cache key: case and spacing do not make a different search. */
export function normalQuery(q: string | undefined): string {
  return (q ?? "").normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();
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
function timeOrderSql(sort: SortOrder, at: Date, repliesLast = false): SQL {
  const now = sql`${at.toISOString()}::timestamptz`;
  // calendar answers and invitations sent as mail after the rest (round 3, I6): in SQL, so every page agrees
  const first = repliesLast ? sql`(i.kind = 'email_thread' and i.title ~* ${CALENDAR_REPLY_RE}) asc, ` : sql``;
  // ties end on the id, so a page is the same whichever plan read it (perf round 3)
  if (sort === "oldest") return sql`order by ${first}${MOMENT_SQL} asc, i.id`;
  if (sort === "upcoming") return sql`and ${MOMENT_SQL} > ${now} order by ${first}${MOMENT_SQL} asc, i.id`;
  return sql`order by ${first}(${MOMENT_SQL} > ${now}) asc, case when ${MOMENT_SQL} <= ${now} then ${MOMENT_SQL} end desc, ${MOMENT_SQL} asc, i.id`;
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
