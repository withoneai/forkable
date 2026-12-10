// Search, rerank, count, suggest, items, entities, saved and recent searches.

import { Hono } from "hono";
import { and, asc, desc, eq, inArray, isNull, notInArray, sql } from "drizzle-orm";
import { likeEscape,
  canonicalItemOf,
  changes, story, pendingRelations, countOnly, dbSchema, entityChips, history, hybridSearch, rememberZone, timeline, jevRerank, keepMerged, mergeEntities, reviewMatches, decideReview, decideGroup, undoBatch, lookupEntity, newId, rejectPair, suggest, unmergeEntity,
  type ItemKind, type ReviewDecision, type ReviewGroup, type SearchRequest,
} from "@searchable/core";
import type { AppEnv } from "../deps.js";
import { ApiError, badRequest, notFound } from "../errors.js";
import { requireUser } from "../session.js";
import { entityDetail, itemDetail, rowsFor } from "../views.js";
import { cookieOnly, int, need, readJson } from "./lib.js";

const { recentSearches, savedSearches, items, rawItems, entities, entityMatches } = dbSchema;

export const searchRoutes = new Hono<AppEnv>();

const SORTS = new Set(["best", "newest", "oldest", "upcoming"]);
const TIMES = new Set(["happened", "edited", "due"]);
/** since / until: an ISO time, a date (2026-11-30) or a date word (yesterday, this-week); kept short. */
const timeArg = (v: string | undefined) => (v && v.length <= 40 ? v.trim() : undefined);

/**
 * Plain sentences (D48): read by default for the web app (a browser session), so the box
 * understands people. A bearer caller (a script, an agent, the CLI) sends exactly what it
 * means and gets its text searched as written unless it asks with `understand=1`.
 * `understand=0` (also false, off, no) turns it off for anyone.
 */
const understandParam = (v: string | undefined, browser: boolean) => {
  const t = v?.trim();
  if (!t) return browser;
  if (/^(0|false|off|no)$/i.test(t)) return false;
  return /^(1|true|on|yes)$/i.test(t) ? true : browser;
};
const isBrowser = (c: { get: (k: "scopes") => unknown }) => !c.get("scopes");
/** An IANA zone name from the browser, else none (the server's own zone). */
const tzParam = (v: string | undefined) => (v && /^[A-Za-z_]+(?:\/[A-Za-z0-9_+-]+){0,2}$/.test(v) && v.length <= 64 ? v : undefined);

/** Recently opened items (CONTRACT gap 12): kept in memory per user until core adds a table. */
const opened = new Map<string, string[]>();

searchRoutes.get("/search", async (c) => {
  need(c, "search:read");
  const u = await requireUser(c);
  const deps = c.get("deps");
  const q = c.req.query("q") ?? "";
  // no sort asked: the query's own words decide (sort:newest, "latest"), else best first
  const sort = SORTS.has(c.req.query("sort") ?? "") ? (c.req.query("sort") as SearchRequest["sort"]) : undefined;
  const tz = tzParam(c.req.query("tz"));
  // the browser's zone is the person's: agents and the CLI without a zone answer in it (audit D-05)
  if (tz && isBrowser(c)) await rememberZone(deps.ctx, u.id, tz).catch(() => {});
  const scope = (c.req.query("scope") || "all") as ItemKind | "all";
  const offset = int(c.req.query("offset"), 0, 0, 10_000);
  const fresh = c.req.query("fresh") === "1";
  const time = TIMES.has(c.req.query("time") ?? "") ? (c.req.query("time") as SearchRequest["time"]) : undefined;
  const res = await hybridSearch(deps.ctx, u.id, { q, limit: int(c.req.query("limit"), 30, 1, 200), offset, sort, scope, fresh, understand: understandParam(c.req.query("understand"), isBrowser(c)), tz, since: timeArg(c.req.query("since")), until: timeArg(c.req.query("until")), time, consolidate: !/^(0|false|no)$/i.test(c.req.query("consolidate") ?? ""), group: c.req.query("group") === "conversation" ? "conversation" : c.req.query("group") === "message" ? "message" : undefined,
    // the web app shows what each filter hides on every search; an agent or script gets them when the page is short
    filterCounts: isBrowser(c) || c.req.query("filterCounts") === "always" ? "always" : "when_few" });
  // recent=0: a search the app runs for her (home Coming up), not one she typed, stays out of Recent
  if (q.trim() && offset === 0 && !c.get("scopes") && c.req.query("recent") !== "0") {
    await deps.db.delete(recentSearches).where(and(eq(recentSearches.userId, u.id), eq(recentSearches.query, q.trim())));
    await deps.db.insert(recentSearches).values({ id: newId("rec"), userId: u.id, query: q.trim(), resultCount: res.total });
    const keep = await deps.db.select({ id: recentSearches.id }).from(recentSearches).where(eq(recentSearches.userId, u.id)).orderBy(desc(recentSearches.at)).limit(50);
    await deps.db.delete(recentSearches).where(and(eq(recentSearches.userId, u.id), notInArray(recentSearches.id, keep.map((k) => k.id).concat("_"))));
  }
  return c.json(res);
});

searchRoutes.post("/search/rerank", async (c) => {
  need(c, "search:read");
  const u = await requireUser(c);
  const b = await readJson<{ queryId?: string; fresh?: boolean }>(c);
  if (!b.queryId) throw badRequest("queryId is required.");
  return c.json(await jevRerank(c.get("deps").ctx, u.id, { queryId: b.queryId, fresh: b.fresh === true }));
});

searchRoutes.get("/search/count", async (c) => {
  need(c, "search:read");
  const u = await requireUser(c);
  return c.json({ count: await countOnly(c.get("deps").ctx, u.id, c.req.query("q") ?? "", { understand: understandParam(c.req.query("understand"), isBrowser(c)), tz: tzParam(c.req.query("tz")) }) });
});

searchRoutes.get("/suggest", async (c) => {
  need(c, "search:read");
  const u = await requireUser(c);
  return c.json(await suggest(c.get("deps").ctx, u.id, c.req.query("prefix") ?? ""));
});

searchRoutes.get("/items/:id", async (c) => {
  need(c, "search:read");
  const u = await requireUser(c);
  const d = await itemDetail(c.get("deps"), u.id, c.req.param("id"), tzParam(c.req.query("tz")));
  const list = [d.row.id, ...(opened.get(u.id) ?? []).filter((x) => x !== d.row.id)].slice(0, 20);
  opened.set(u.id, list);
  return c.json(d);
});

searchRoutes.get("/items/:id/raw", async (c) => {
  need(c, "account:read");
  const u = await requireUser(c);
  const id = (await canonicalItemOf(c.get("deps").db, u.id, c.req.param("id"))) ?? c.req.param("id");
  const [it] = await c.get("deps").db.select({ rawId: items.rawItemId }).from(items).where(and(eq(items.id, id), eq(items.userId, u.id)));
  if (!it) throw notFound("Item");
  const [r] = await c.get("deps").db.select().from(rawItems).where(eq(rawItems.id, it.rawId));
  if (!r) throw notFound("Raw payload");
  return c.json({ item: r.item, detail: r.detail ?? null, children: r.children ?? null });
});

searchRoutes.get("/recent-items", async (c) => {
  need(c, "search:read");
  const u = await requireUser(c);
  const opened_ = (opened.get(u.id) ?? []).slice(0, int(c.req.query("limit"), 8, 1, 20));
  if (!opened_.length) return c.json([]);
  // an opened thing ("thg_...") lists as the record it shows, under the id that was opened
  const asItem = new Map<string, string>();
  for (const o of opened_) { const it = await canonicalItemOf(c.get("deps").db, u.id, o); if (it) asItem.set(o, it); }
  const rows = await c.get("deps").db.select().from(items).where(and(inArray(items.id, [...new Set(asItem.values())].length ? [...new Set(asItem.values())] : ["-"]), isNull(items.deletedAt)));
  const byId = new Map(rows.map((r) => [r.id, r]));
  const list = opened_.filter((o) => byId.has(asItem.get(o) ?? ""));
  const out = await rowsFor(c.get("deps"), list.map((o) => byId.get(asItem.get(o)!)!));
  return c.json(out.map((r, i) => ({ ...r, id: list[i]! })));
});

searchRoutes.get("/entities", async (c) => {
  need(c, "search:read");
  const u = await requireUser(c);
  const deps = c.get("deps");
  const q = (c.req.query("q") ?? "").trim().toLowerCase();
  const type = c.req.query("type");
  const limit = int(c.req.query("limit"), 10, 1, 200);
  const r = await deps.db.execute(sql`select id from entities where user_id = ${u.id} and merged_into_id is null and (item_count > 0 or is_self)
    ${type === "person" || type === "company" ? sql`and type = ${type}` : sql``}
    ${q ? sql`and (lower(name) like ${`%${likeEscape(q)}%`} or lower(coalesce(primary_email, '')) like ${`${likeEscape(q)}%`} or lower(coalesce(domain, '')) like ${`${likeEscape(q)}%`})` : sql``}
    order by is_self desc, item_count desc, name limit ${limit}`);
  return c.json(await entityChips(deps.ctx, (r.rows as { id: string }[]).map((x) => x.id)));
});

// a person or company by name, email or domain: one answer, or the candidates (never a guess)
searchRoutes.get("/entities/lookup", async (c) => {
  need(c, "search:read");
  const u = await requireUser(c);
  const q = c.req.query("q") ?? "";
  if (!q.trim()) throw badRequest("q is required.");
  return c.json(await lookupEntity(c.get("deps").ctx, u.id, q));
});

searchRoutes.get("/entities/:id", async (c) => {
  need(c, "search:read");
  const u = await requireUser(c);
  const platform = c.req.query("source");
  return c.json(await entityDetail(c.get("deps"), u.id, c.req.param("id"), tzParam(c.req.query("tz")), platform && /^[a-z0-9-]{1,64}$/.test(platform) ? platform : null));
});

/** One person's, company's, search's or thread's items in time order, split at now (audit D, LAUNCH-CONTRACT). */
searchRoutes.get("/timeline", async (c) => {
  need(c, "search:read");
  const u = await requireUser(c);
  const entityId = c.req.query("entity") || undefined, q = c.req.query("q") || undefined;
  let itemId = c.req.query("item") || undefined;
  if (!entityId && !itemId && !q) throw badRequest("Name what the timeline is for: entity, item or q.");
  // S2-11: a person, company or item that is not this account's is not found (never an empty timeline)
  if (entityId) await ownEntity(c, u.id, entityId);
  else if (itemId) {
    itemId = (await canonicalItemOf(c.get("deps").db, u.id, itemId)) ?? itemId;
    const [it] = await c.get("deps").db.select({ id: items.id }).from(items).where(and(eq(items.id, itemId), eq(items.userId, u.id)));
    if (!it) throw notFound("Item");
  }
  return c.json(await timeline(c.get("deps").ctx, u.id, {
    entityId, itemId, q, tz: tzParam(c.req.query("tz")), understand: understandParam(c.req.query("understand"), isBrowser(c)),
    limit: int(c.req.query("limit"), 50, 1, 200), upcomingLimit: int(c.req.query("upcoming"), 3, 0, 50), asOf: timeArg(c.req.query("asOf")),
  }));
});

/** What is new, changed or removed since a time (1h, 7d, 2026-12-01) or a cursor, oldest first; poll with nextCursor. order=newest: the whole window newest first with total and nextOffset (audit D, LAUNCH-CONTRACT `changes`). */
searchRoutes.get("/changes", async (c) => {
  need(c, "search:read");
  const u = await requireUser(c);
  try {
    return c.json(await changes(c.get("deps").ctx, u.id, { since: timeArg(c.req.query("since")), cursor: c.req.query("cursor") || undefined, limit: int(c.req.query("limit"), 50, 1, 500), tz: tzParam(c.req.query("tz")),
      order: c.req.query("order") === "newest" ? "newest" : "oldest", offset: int(c.req.query("offset"), 0, 0, 100_000),
      platforms: c.req.query("source") ? c.req.query("source")!.split(",").map((x) => x.trim().toLowerCase()).filter(Boolean) : undefined }));
  } catch (e) {
    if ((e as { code?: string }).code === "bad_request") throw badRequest((e as Error).message);
    throw e;
  }
});

/** A meeting with the mail that prepared it and the mail that followed it up (audit D, relations). */
searchRoutes.get("/items/:id/story", async (c) => {
  need(c, "search:read");
  const u = await requireUser(c);
  const r = await story(c.get("deps").ctx, u.id, c.req.param("id"), tzParam(c.req.query("tz")));
  if (!r) throw notFound("Meeting or deal");
  // doubtful mail waits for the background check: wake the workers
  if (pendingRelations(u.id)) c.get("deps").scheduler.markDirty(u.id);
  return c.json(r);
});

/** One item's tracked fields, current and earlier, with when each held (audit D). */
searchRoutes.get("/items/:id/history", async (c) => {
  need(c, "search:read");
  const u = await requireUser(c);
  try {
    return c.json(await history(c.get("deps").ctx, u.id, (await canonicalItemOf(c.get("deps").db, u.id, c.req.param("id"))) ?? c.req.param("id"), tzParam(c.req.query("tz"))));
  } catch (e) {
    if ((e as { code?: string }).code === "not_found") throw notFound("Item");
    throw e;
  }
});

/**
 * S2-1: who is the same person is the person's call (LAUNCH-CONTRACT: agents stay read only).
 * Merge, separate, keep, the review queue and its undo answer only the browser session on
 * this computer's own page (requestGuard checks Host, Origin and the JSON body), never a
 * bearer token, whatever scopes it holds.
 */
function identityByPerson(c: Parameters<typeof cookieOnly>[0]): void {
  if (c.get("scopes")) throw new ApiError(403, "forbidden", "Only the person decides who is the same, in Searchable itself. A token can read the review queue (GET /review) but never merge or separate.");
}

async function ownEntity(c: Parameters<typeof requireUser>[0], userId: string, id: string): Promise<void> {
  const [e] = await c.get("deps").db.select({ id: entities.id }).from(entities).where(and(eq(entities.id, id), eq(entities.userId, userId)));
  if (!e) throw notFound("Person or company");
}

searchRoutes.post("/entities/:id/merge", async (c) => {
  identityByPerson(c);
  const u = await requireUser(c);
  const deps = c.get("deps");
  const b = await readJson<{ otherId?: string }>(c);
  if (!b.otherId) throw badRequest("otherId is required.");
  await ownEntity(c, u.id, c.req.param("id"));
  await ownEntity(c, u.id, b.otherId);
  await mergeEntities(deps.db, u.id, c.req.param("id"), b.otherId, "user");
  deps.hub.emit(u.id, { type: "entity", entityId: c.req.param("id"), change: "merged" });
  return c.json(await entityDetail(deps, u.id, c.req.param("id")));
});

searchRoutes.post("/entities/:id/unmerge", async (c) => {
  identityByPerson(c);
  const u = await requireUser(c);
  const deps = c.get("deps");
  await ownEntity(c, u.id, c.req.param("id"));
  // ?undo=1: the Undo right after a Merge puts the question back instead of remembering "not the same"
  await unmergeEntity(deps.db, u.id, c.req.param("id"), { undo: /^(1|true)$/.test(c.req.query("undo") ?? "") });
  deps.hub.emit(u.id, { type: "entity", entityId: c.req.param("id"), change: "unmerged" });
  return c.json(await entityDetail(deps, u.id, c.req.param("id")));
});

// the review queue (consolidation phase 4): doubtful pairs, read by anyone signed in, decided only by a person
searchRoutes.get("/review", async (c) => {
  need(c, "search:read");
  const u = await requireUser(c);
  return c.json(await reviewMatches(c.get("deps").ctx, u.id, { limit: int(c.req.query("limit"), 50, 1, 200), offset: int(c.req.query("offset"), 0, 0, 100000) }));
});

// many at once: a group's pairs answered the same way, and the batch undone in one press
searchRoutes.post("/review/groups/:id", async (c) => {
  identityByPerson(c);
  const u = await requireUser(c);
  const deps = c.get("deps");
  const b = await readJson<{ decision?: string }>(c);
  const d = b.decision as ReviewDecision | undefined;
  const g = c.req.param("id") as ReviewGroup["id"];
  if (!["likely_same", "unsure", "few_items", "companies", "merge_checks"].includes(g)) throw notFound("Review group");
  const ok = g === "merge_checks" ? ["keep", "separate"] : ["merge", "not_same"];
  if (!d || !ok.includes(d)) throw badRequest(`decision is ${ok.map((x) => `"${x}"`).join(" or ")}.`);
  const r = await decideGroup(deps.ctx, u.id, g, d);
  deps.hub.emit(u.id, { type: "entity", entityId: r.batchId, change: d === "merge" || d === "keep" ? "merged" : "unmerged" });
  return c.json(r);
});

searchRoutes.post("/review/batches/:id/undo", async (c) => {
  identityByPerson(c);
  const u = await requireUser(c);
  const deps = c.get("deps");
  const n = await undoBatch(deps.ctx, u.id, c.req.param("id"));
  if (!n) throw notFound("Batch");
  deps.hub.emit(u.id, { type: "entity", entityId: c.req.param("id"), change: "unmerged" });
  return c.json({ undone: n });
});

searchRoutes.post("/review/:id", async (c) => {
  identityByPerson(c);
  const u = await requireUser(c);
  const deps = c.get("deps");
  const b = await readJson<{ decision?: string }>(c);
  const d = b.decision as ReviewDecision | undefined;
  if (!d || !["merge", "not_same", "keep", "separate"].includes(d)) throw badRequest('decision is "merge", "not_same", "keep" or "separate".');
  if (!(await decideReview(deps.ctx, u.id, c.req.param("id"), d))) throw notFound("Review item");
  deps.hub.emit(u.id, { type: "entity", entityId: c.req.param("id"), change: d === "merge" || d === "keep" ? "merged" : "unmerged" });
  return c.body(null, 204);
});

// "Keep merged" on a merge Searchable asked you to check (the merge audit): never asked again
searchRoutes.post("/entities/:id/keep-merged", async (c) => {
  identityByPerson(c);
  const u = await requireUser(c);
  const deps = c.get("deps");
  await ownEntity(c, u.id, c.req.param("id"));
  if (!(await keepMerged(deps.db, u.id, c.req.param("id")))) throw badRequest("That person is not merged into anyone.");
  deps.hub.emit(u.id, { type: "entity", entityId: c.req.param("id"), change: "merged" });
  return c.body(null, 204);
});

searchRoutes.post("/entity-matches/:id", async (c) => {
  identityByPerson(c);
  const u = await requireUser(c);
  const deps = c.get("deps");
  const b = await readJson<{ decision?: "merge" | "reject" }>(c);
  const [m] = await deps.db.select().from(entityMatches).where(and(eq(entityMatches.id, c.req.param("id")), eq(entityMatches.userId, u.id)));
  if (!m) throw notFound("Match");
  if (b.decision === "merge") {
    await mergeEntities(deps.db, u.id, m.aId, m.bId, "user");
    await deps.db.update(entityMatches).set({ status: "merged", decidedBy: "user", decidedAt: new Date() }).where(eq(entityMatches.id, m.id));
    deps.hub.emit(u.id, { type: "entity", entityId: m.aId, change: "merged" });
  } else if (b.decision === "reject") {
    // "Not the same" is remembered by their addresses: a later sync never merges them again
    await rejectPair(deps.db, u.id, m.aId, m.bId);
  } else throw badRequest('decision is "merge" or "reject".');
  return c.body(null, 204);
});

// ---------- saved and recent searches ----------

const savedRow = (r: typeof savedSearches.$inferSelect) => ({ id: r.id, name: r.name, query: r.query, position: r.position });

searchRoutes.get("/saved-searches", async (c) => {
  need(c, "search:read");
  const u = await requireUser(c);
  const rows = await c.get("deps").db.select().from(savedSearches).where(eq(savedSearches.userId, u.id)).orderBy(asc(savedSearches.position), asc(savedSearches.createdAt));
  return c.json(rows.map(savedRow));
});

searchRoutes.post("/saved-searches", async (c) => {
  cookieOnly(c);
  const u = await requireUser(c);
  const b = await readJson<{ name?: string; query?: string }>(c);
  if (!b.query?.trim()) throw badRequest("query is required.");
  const db = c.get("deps").db;
  const [{ n } = { n: 0 }] = await db.select({ n: sql<number>`count(*)::int` }).from(savedSearches).where(eq(savedSearches.userId, u.id));
  const [row] = await db.insert(savedSearches).values({ id: newId("sav"), userId: u.id, name: (b.name?.trim() || b.query.trim()).slice(0, 120), query: b.query.trim(), position: n }).returning();
  return c.json(savedRow(row!));
});

searchRoutes.patch("/saved-searches/:id", async (c) => {
  cookieOnly(c);
  const u = await requireUser(c);
  const b = await readJson<{ name?: string; query?: string; position?: number }>(c);
  const db = c.get("deps").db;
  const patch = { ...(b.name?.trim() ? { name: b.name.trim().slice(0, 120) } : {}), ...(b.query?.trim() ? { query: b.query.trim() } : {}), ...(typeof b.position === "number" ? { position: Math.trunc(b.position) } : {}) };
  const [row] = Object.keys(patch).length
    ? await db.update(savedSearches).set(patch).where(and(eq(savedSearches.id, c.req.param("id")), eq(savedSearches.userId, u.id))).returning()
    : await db.select().from(savedSearches).where(and(eq(savedSearches.id, c.req.param("id")), eq(savedSearches.userId, u.id)));
  if (!row) throw notFound("Saved search");
  return c.json(savedRow(row));
});

searchRoutes.delete("/saved-searches/:id", async (c) => {
  cookieOnly(c);
  const u = await requireUser(c);
  await c.get("deps").db.delete(savedSearches).where(and(eq(savedSearches.id, c.req.param("id")), eq(savedSearches.userId, u.id)));
  return c.body(null, 204);
});

searchRoutes.get("/recent-searches", async (c) => {
  need(c, "search:read");
  const u = await requireUser(c);
  const limit = int(c.req.query("limit"), 20, 1, 50);
  const all = await c.get("deps").db.select().from(recentSearches).where(eq(recentSearches.userId, u.id)).orderBy(desc(recentSearches.at)).limit(50);
  // Two searches for the same words at once (a recheck beside the first read) can both
  // insert before either deletes; show each query once, newest first.
  const seen = new Set<string>();
  const rows = all.filter((r) => !seen.has(r.query) && !!seen.add(r.query)).slice(0, limit);
  return c.json(rows.map((r) => ({ query: r.query, at: r.at.toISOString(), resultCount: r.resultCount })));
});

searchRoutes.delete("/recent-searches", async (c) => {
  cookieOnly(c);
  const u = await requireUser(c);
  await c.get("deps").db.delete(recentSearches).where(eq(recentSearches.userId, u.id));
  opened.delete(u.id);
  return c.body(null, 204);
});
