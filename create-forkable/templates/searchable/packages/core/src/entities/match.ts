// Entity match check (SPEC 8.2): candidate person pairs with the same normalized name (or one a
// prefix of the other, "Priya S." and "Priya Shah"); Jev noul "same person?" per pair, batched by 10.
// Phase 2 guard rails (audit C): auto-merge only at 0.92 or more WITH a strong signal (same company,
// or a personal address beside a work one) and no veto (both on one item, or both busy at two
// companies in one month); otherwise 0.5 and up waits for a person, below 0.5 is rejected.
// Every decision is a link row; Separate restores the snapshot and remembers "not the same".

import { and, eq, inArray, isNull, or, sql } from "drizzle-orm";
import type { CallCtx, EngineCtx } from "../ctx.js";
import type { Db, Tx } from "../db/client.js";
import { consolidationLinks, entities, entityKeys, entityLinks, entityMatches, users } from "../db/schema.js";
import { newId } from "../ids.js";
import { one } from "../one.js";
import { JEV_ACTION } from "../classify/jev.js";
import { lockEntityWrites, mergeInto, normName, recountEntities } from "./resolve.js";
import { activeApartSameMonth, coOccur, isRoleAddress, movedSignal, strongSignal } from "../consolidate/people.js";
import { addPersonVeto, decideEntityLinks, recordLink, strongKeys, vetoedKeys } from "../consolidate/links.js";
import { companyCandidates } from "../consolidate/companies.js";

/** Jev's answer needed to merge on its own (with a strong signal and no veto). */
export const AUTO_MERGE_AT = 0.92;
export const REVIEW_AT = 0.5;
/**
 * Only the name in common (no shared address, company or meeting): at most this sure (round 2, B16.3).
 * Two names that are not the same full name ("Priya S." and "Priya Shah") with nothing else in common
 * are never asked about.
 */
export const NAME_ONLY_MAX = 0.6;
/** The same full name, written the same way (case, accents and dots aside). */
export const sameFullName = (a: string, b: string): boolean => normName(a).replace(/\./g, "").trim() === normName(b).replace(/\./g, "").trim();

type Entity = typeof entities.$inferSelect;

/** "Priya S." vs "Priya Shah": same first name, and the last names are equal or one is a prefix (initials) of the other. */
export function namesMatch(a: string, b: string): boolean {
  const ta = normName(a).replace(/\./g, "").split(" ").filter(Boolean);
  const tb = normName(b).replace(/\./g, "").split(" ").filter(Boolean);
  if (!ta.length || !tb.length || ta[0] !== tb[0]) return false;
  if (ta.length === 1 || tb.length === 1) return ta.length === tb.length;
  const la = ta[ta.length - 1]!, lb = tb[tb.length - 1]!;
  // an initial stands for a name ("Priya S."); a longer start of another surname does not ("Lee" is not "Leeds")
  return la === lb || (lb.length === 1 && la.startsWith(lb)) || (la.length === 1 && lb.startsWith(la));
}

export interface Candidate { a: Entity; b: Entity; reason: "name_same_company" | "name_only" | "ext_id_name" }

/**
 * Candidate pairs. With `since`, only pairs where one side is new since then (blocking by first
 * name, never all pairs again): a sync of 200 new people asks about those 200, not all 30,000.
 */
export async function matchCandidates(db: Db, userId: string, o: { since?: Date | null } = {}): Promise<Candidate[]> {
  const people = await db.select().from(entities).where(and(eq(entities.userId, userId), eq(entities.type, "person"), isNull(entities.mergedIntoId), eq(entities.isSelf, false)));
  const fresh = o.since ? new Set(people.filter((p) => p.firstSeenAt >= o.since!).map((p) => p.id)) : null;
  if (fresh && !fresh.size) return [];
  const decided = fresh
    ? await db.select().from(entityMatches).where(and(eq(entityMatches.userId, userId), or(inArray(entityMatches.aId, [...fresh]), inArray(entityMatches.bId, [...fresh]))))
    : await db.select().from(entityMatches).where(eq(entityMatches.userId, userId));
  const seen = new Set(decided.map((m) => [m.aId, m.bId].sort().join("|")));
  const byFirst = new Map<string, Entity[]>();
  for (const p of people) {
    const first = normName(p.name).split(" ")[0];
    if (!first || p.name.includes("@")) continue;
    // a shared inbox is never one person, so never a name match
    if ((p.attributes as { mailbox?: boolean } | null)?.mailbox || (p.primaryEmail && isRoleAddress(p.primaryEmail))) continue;
    const a = byFirst.get(first) ?? [];
    a.push(p);
    byFirst.set(first, a);
  }
  const out: Candidate[] = [];
  for (const group of byFirst.values()) {
    for (let i = 0; i < group.length; i++) for (let j = i + 1; j < group.length; j++) {
      const a = group[i]!, b = group[j]!;
      if (fresh && !fresh.has(a.id) && !fresh.has(b.id)) continue;
      if (!namesMatch(a.name, b.name)) continue;
      if (a.primaryEmail && b.primaryEmail && a.primaryEmail === b.primaryEmail) continue;
      const k = [a.id, b.id].sort().join("|");
      if (seen.has(k)) continue;
      seen.add(k);
      if (await vetoedKeys(db, userId, await strongKeys(db, a.id), await strongKeys(db, b.id))) continue;
      const [x, y] = a.firstSeenAt <= b.firstSeenAt ? [a, b] : [b, a];
      out.push({ a: x, b: y, reason: a.companyId && a.companyId === b.companyId ? "name_same_company" : "name_only" });
    }
  }
  return out;
}

async function keysOf(db: Db, id: string): Promise<string[]> {
  return (await db.select({ k: entityKeys.key }).from(entityKeys).where(eq(entityKeys.entityId, id))).map((r) => r.k);
}

async function sampleTitles(db: Db, id: string): Promise<string[]> {
  const r = await db.execute(sql`select i.title from entity_links l join items i on i.id = l.item_id where l.entity_id = ${id} and i.deleted_at is null order by i.occurred_at desc limit 3`);
  return (r.rows as { title: string }[]).map((x) => x.title);
}

export async function mergeEntities(db: Db, userId: string, keepId: string, mergeId: string, by: "jev" | "user" | "fixture", p: number | null = null, o: { recount?: boolean } = {}): Promise<void> {
  await db.transaction(async (tx) => {
    // a merge rewrites entity rows a run's page also writes: one writer at a time, or they deadlock
    await lockEntityWrites(tx, userId);
    await mergeInto(tx, userId, keepId, mergeId);
    await tx.update(entityMatches).set({ status: "merged", decidedBy: by, decidedAt: new Date() })
      .where(and(eq(entityMatches.userId, userId), sql`((${entityMatches.aId} = ${keepId} and ${entityMatches.bId} = ${mergeId}) or (${entityMatches.aId} = ${mergeId} and ${entityMatches.bId} = ${keepId}))`));
    // every merge is a link: a person's own Merge accepts the pair, Jev's is automatic
    if (by === "user") {
      await decideEntityLinks(tx, userId, keepId, mergeId, "accepted", "user");
      await recordLink(tx, { userId, subject: "entity", a: keepId, b: mergeId, rule: "user", detail: "You merged them", confidence: 1, status: "accepted", decidedBy: "user", extra: { merged: mergeId, kept: keepId } });
    } else {
      await recordLink(tx, { userId, subject: "entity", a: keepId, b: mergeId, rule: "name", detail: `Same name, and Searchable is ${Math.round((p ?? 0) * 100)}% sure they are one person`, confidence: p ?? 0.9, status: "auto", decidedBy: by, extra: { merged: mergeId, kept: keepId } });
    }
  });
  if (o.recount !== false) await recountEntities(db, userId);
}

/** The person a merged entity ended up in (follows a chain of merges). */
async function rootOf(tx: Tx, id: string): Promise<string> {
  let cur = id;
  for (let i = 0; i < 16; i++) {
    const [e] = await tx.select({ m: entities.mergedIntoId }).from(entities).where(eq(entities.id, cur));
    if (!e?.m) return cur;
    cur = e.m;
  }
  return cur;
}

/**
 * Restores a merged entity from the snapshot kept on its row, and remembers that the two are not
 * the same: a veto by their keys, so the next sync (a record listing both addresses) or the next
 * match check never puts them together again. Works through a chain of merges (A into B into C).
 */
export async function unmergeEntity(db: Db, userId: string, entityId: string, o: { undo?: boolean; recount?: boolean } = {}): Promise<void> {
  await db.transaction(async (tx) => {
    await lockEntityWrites(tx, userId);
    const [e] = await tx.select().from(entities).where(and(eq(entities.id, entityId), eq(entities.userId, userId)));
    if (!e?.mergedIntoId) return;
    const keep = e.mergedIntoId;
    const root = await rootOf(tx, keep);
    const attrs = (e.attributes ?? {}) as { mergedKeys?: string[]; mergedLinks?: [string, string, string][]; mergedPeople?: string[] };
    const keys = (attrs.mergedKeys ?? []).filter((k) => !k.startsWith("name:"));
    // keys are unique per user: move them back from wherever the chain put them
    if (keys.length) await tx.update(entityKeys).set({ entityId }).where(and(eq(entityKeys.userId, userId), inArray(entityKeys.key, keys)));
    const holders = [...new Set([keep, root])];
    for (const [itemId, role, sourceId] of attrs.mergedLinks ?? []) {
      await tx.insert(entityLinks).values({ itemId, entityId, role, sourceId }).onConflictDoNothing();
      await tx.delete(entityLinks).where(and(eq(entityLinks.itemId, itemId), inArray(entityLinks.entityId, holders), eq(entityLinks.role, role)));
    }
    if (attrs.mergedPeople?.length) await tx.update(entities).set({ companyId: entityId }).where(and(eq(entities.userId, userId), inArray(entities.id, attrs.mergedPeople), inArray(entities.companyId, holders)));
    const { mergedKeys: _k, mergedLinks: _l, mergedPeople: _p, keptName: _n, ...rest } = attrs as Record<string, unknown>;
    await tx.update(entities).set({ mergedIntoId: null, attributes: rest }).where(eq(entities.id, entityId));
    const pair = sql`((${entityMatches.aId} = ${keep} and ${entityMatches.bId} = ${entityId}) or (${entityMatches.aId} = ${entityId} and ${entityMatches.bId} = ${keep}))`;
    if (o.undo) {
      // Undo of a Merge just made: the question comes back, nothing is remembered
      await tx.update(entityMatches).set({ status: "pending", decidedBy: null, decidedAt: null }).where(and(eq(entityMatches.userId, userId), pair));
      await tx.update(consolidationLinks).set({ status: "undone", decidedBy: "user", decidedAt: new Date() }).where(and(eq(consolidationLinks.userId, userId), eq(consolidationLinks.subject, "entity"), eq(consolidationLinks.rule, "user"),
        sql`((${consolidationLinks.aId} = ${keep} and ${consolidationLinks.bId} = ${entityId}) or (${consolidationLinks.aId} = ${entityId} and ${consolidationLinks.bId} = ${keep}))`));
      await tx.update(consolidationLinks).set({ status: "pending", decidedBy: null, decidedAt: null }).where(and(eq(consolidationLinks.userId, userId), eq(consolidationLinks.subject, "entity"), eq(consolidationLinks.rule, "name"),
        sql`((${consolidationLinks.aId} = ${keep} and ${consolidationLinks.bId} = ${entityId}) or (${consolidationLinks.aId} = ${entityId} and ${consolidationLinks.bId} = ${keep}))`));
      return;
    }
    await tx.update(entityMatches).set({ status: "rejected", decidedBy: "user", decidedAt: new Date() }).where(and(eq(entityMatches.userId, userId), pair));
    await decideEntityLinks(tx, userId, keep, entityId, "undone", "user");
    await addPersonVeto(tx, userId, keys.length ? keys : await strongKeys(tx, entityId), await strongKeys(tx, root));
  });
  if (o.recount !== false) await recountEntities(db, userId);
}

/** "Keep merged" on a merge the audit asked about: the person's answer, so it is never asked again. */
export async function keepMerged(db: Db, userId: string, mergedId: string): Promise<boolean> {
  const [e] = await db.select({ m: entities.mergedIntoId }).from(entities).where(and(eq(entities.id, mergedId), eq(entities.userId, userId)));
  if (!e?.m) return false;
  await db.transaction(async (tx) => {
    await tx.update(consolidationLinks).set({ status: "accepted", decidedBy: "user", decidedAt: new Date() }).where(and(eq(consolidationLinks.userId, userId), eq(consolidationLinks.subject, "entity"), eq(consolidationLinks.status, "pending"),
      sql`((${consolidationLinks.aId} = ${mergedId} and ${consolidationLinks.bId} = ${e.m}) or (${consolidationLinks.aId} = ${e.m} and ${consolidationLinks.bId} = ${mergedId}))`));
  });
  return true;
}

/** "Not the same" on a pair that was never merged: remembered by keys, so it is never asked again. */
export async function rejectPair(db: Db, userId: string, aId: string, bId: string): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.update(entityMatches).set({ status: "rejected", decidedBy: "user", decidedAt: new Date() })
      .where(and(eq(entityMatches.userId, userId), sql`((${entityMatches.aId} = ${aId} and ${entityMatches.bId} = ${bId}) or (${entityMatches.aId} = ${bId} and ${entityMatches.bId} = ${aId}))`));
    await decideEntityLinks(tx, userId, aId, bId, "rejected", "user");
    await addPersonVeto(tx, userId, await strongKeys(tx, aId), await strongKeys(tx, bId));
  });
}

/**
 * A waiting "same person?" whose names no longer match (one side was renamed by a merge or a later record
 * since it was asked): it would read as two differently named people "84% sure, same name only" (B16).
 * Retired as decided by rule, with its review link; never merges or separates anyone. Returns how many.
 */
export async function retireStaleMatches(db: Db, userId: string): Promise<number> {
  const rows = (await db.execute(sql`select m.id, m.a_id, m.b_id, a.name as an, b.name as bn from entity_matches m join entities a on a.id = m.a_id join entities b on b.id = m.b_id
    where m.user_id = ${userId} and m.status = 'pending' and m.reason <> 'ext_id_name'`)).rows as { id: string; a_id: string; b_id: string; an: string; bn: string }[];
  // and a waiting pair with only the name in common whose names are not the same full name (round 2, B16.3)
  const reasons = new Map(((await db.execute(sql`select id, reason from entity_matches where user_id = ${userId} and status = 'pending'`)).rows as { id: string; reason: string }[]).map((r) => [r.id, r.reason]));
  const stale = rows.filter((r) => !namesMatch(r.an, r.bn));
  // a waiting same-full-name pair with only the name in common keeps its place, at most NAME_ONLY_MAX sure
  await db.execute(sql`update entity_matches set probability = ${NAME_ONLY_MAX} where user_id = ${userId} and status = 'pending' and reason = 'name_only' and probability > ${NAME_ONLY_MAX}`);
  await db.execute(sql`update consolidation_links set confidence = ${NAME_ONLY_MAX} where user_id = ${userId} and subject = 'entity' and status = 'pending' and rule = 'name' and confidence > ${NAME_ONLY_MAX}
    and (reason->>'reason') = 'name_only'`);
  for (const r of stale) {
    await db.update(entityMatches).set({ status: "rejected", decidedBy: "rule", decidedAt: new Date() }).where(eq(entityMatches.id, r.id));
    await db.update(consolidationLinks).set({ status: "rejected", decidedBy: "rule", decidedAt: new Date() }).where(and(eq(consolidationLinks.userId, userId), eq(consolidationLinks.subject, "entity"), eq(consolidationLinks.status, "pending"), eq(consolidationLinks.rule, "name"),
      sql`((${consolidationLinks.aId} = ${r.a_id} and ${consolidationLinks.bId} = ${r.b_id}) or (${consolidationLinks.aId} = ${r.b_id} and ${consolidationLinks.bId} = ${r.a_id}))`));
  }
  return stale.length;
}

const lastMatch = new Map<string, Date>();

export async function runEntityMatch(ctx: EngineCtx, userId: string): Promise<{ merged: number; pending: number; rejected: number }> {
  const [u] = await ctx.db.select().from(users).where(eq(users.id, userId));
  if (!u) return { merged: 0, pending: 0, rejected: 0 };
  const mode: "fixture" | "connect" = u.isSample ? "fixture" : "connect";
  const callCtx: CallCtx = { db: ctx.db, userId, actor: "classifier", mode, oneConnect: ctx.oneConnect, transport: ctx.transport };
  // same-name companies with different web addresses: to the review queue, never merged by Searchable
  await retireStaleMatches(ctx.db, userId).catch((e) => ctx.log(`stale match check failed: ${(e as Error).message}`));
  const companyPairs = await companyCandidates(ctx.db, userId).catch((e) => { ctx.log(`company check failed: ${(e as Error).message}`); return 0; });
  const settings = await ctx.settingsFor(userId);
  // the first check in a process looks at everyone; later ones only at people new since the last
  const started = ctx.now();
  const since = lastMatch.get(userId) ?? null;
  const cands = await matchCandidates(ctx.db, userId, { since: since ? new Date(+since - 60_000) : null });
  let merged = 0, pending = companyPairs, rejected = 0;
  const decide = async (c: Candidate, p0: number | null, by: "jev" | "fixture") => {
    if (p0 === null) return;
    let p = p0;
    // the guard rails: a strong signal beside Jev's answer, and no veto
    let held: string | null = null;
    if (p >= AUTO_MERGE_AT) {
      const side = async (e: Entity) => ({ id: e.id, emails: (await strongKeys(ctx.db, e.id)).filter((k) => k.startsWith("email:")).map((k) => k.slice(6)) });
      const [sa, sb] = [await side(c.a), await side(c.b)];
      if (await coOccur(ctx.db, c.a.id, c.b.id)) held = "Both were on the same email or meeting";
      else if (await activeApartSameMonth(ctx.db, sa, sb)) held = "Both addresses were busy in the same month at two companies";
      else if (!strongSignal({ sameCompany: c.reason === "name_same_company", a: sa, b: sb }) && !(await movedSignal(ctx.db, { ...sa, name: c.a.name }, { ...sb, name: c.b.name }))) held = "Only the name matches";
    }
    // only the name (nothing merged it; "Ravi M." and "Ravi Menon" still count as one name): never asked when the names differ, never more than NAME_ONLY_MAX sure (B16.3)
    if (c.reason === "name_only" && !(p >= AUTO_MERGE_AT && !held)) p = namesMatch(c.a.name, c.b.name) ? Math.min(p, NAME_ONLY_MAX) : Math.min(p, REVIEW_AT - 0.01);
    const status = p >= AUTO_MERGE_AT && !held ? "merged" : p >= REVIEW_AT ? "pending" : "rejected";
    await ctx.db.insert(entityMatches).values({ id: newId("mat"), userId, aId: c.a.id, bId: c.b.id, reason: c.reason, probability: p, status: status === "merged" ? "pending" : status, decidedBy: status === "pending" ? null : by, decidedAt: status === "pending" ? null : ctx.now() }).onConflictDoNothing();
    if (status === "merged") { await mergeEntities(ctx.db, userId, c.a.id, c.b.id, by, p); merged++; ctx.emit(userId, { type: "entity", entityId: c.a.id, change: "merged" }); return; }
    await recordLink(ctx.db, { userId, subject: "entity", a: c.a.id, b: c.b.id, rule: "name",
      detail: status === "pending" ? `Same name, and Searchable is ${Math.round(p * 100)}% sure${held ? `. Held for you: ${held.toLowerCase()}` : ""}` : `Same name, but Searchable thinks they are different people`,
      confidence: p, status: status === "pending" ? "pending" : "rejected", decidedBy: status === "pending" ? null : by, extra: { reason: c.reason, ...(held ? { held } : {}) } });
    if (status === "pending") { pending++; ctx.emit(userId, { type: "entity", entityId: c.a.id, change: "match_pending" }); }
    else rejected++;
  };

  if (mode === "fixture") {
    for (const c of cands) {
      const ka = await keysOf(ctx.db, c.a.id), kb = await keysOf(ctx.db, c.b.id);
      let p: number | null = null;
      // ask only about a pair the sample knows (a transport without has() keeps the old probing)
      const pairs = ka.flatMap((x) => kb.map((y) => `match:${x}|${y}`));
      const ask = ctx.transport?.has ? pairs.filter((k) => ctx.transport!.has!(k)).slice(0, 1) : pairs;
      for (const fixtureKey of ask) {
        if (p !== null) break;
        const r = await one.raw(callCtx, { ...JEV_ACTION, action: "systemone", level: "read", summary: "Check whether two people are the same", fixtureKey, body: {} });
        if (r.ok) p = Number((r.data as { same?: number }).same ?? 0);
      }
      await decide(c, p, "fixture");
    }
    return { merged, pending, rejected };
  }

  for (let i = 0; i < cands.length; i += 10) {
    const batch = cands.slice(i, i + 10);
    const pairs: Record<string, unknown> = {};
    const questions: Record<string, unknown> = {};
    for (const [n, c] of batch.entries()) {
      const side = async (e: Entity) => ({ name: e.name, emails: (await keysOf(ctx.db, e.id)).filter((k) => k.startsWith("email:")).map((k) => k.slice(6)), title: e.title, sample_items: await sampleTitles(ctx.db, e.id) });
      pairs[`pair_${n}`] = { a: await side(c.a), b: await side(c.b) };
      questions[`same_${n}`] = { type: "noul", instructions: `In pair_${n}, are a and b the same real person? Judge from names, companies, email domains and what they wrote. Different people can share a name.`, criteria: { true: "same person", false: "different people or not enough evidence" } };
    }
    try {
      const res = await one.call<{ answers?: Record<string, { noul?: number }> }>(callCtx, { ...JEV_ACTION, action: "systemone", level: "read", summary: "Check whether two people are the same", body: { model: settings.jevModel, state: pairs, questions } });
      for (const [n, c] of batch.entries()) { const v = res.answers?.[`same_${n}`]?.noul; await decide(c, typeof v === "number" ? v : null, "jev"); }
    } catch (e) {
      ctx.log(`entity match failed: ${(e as Error).message}`);
      break;
    }
  }
  lastMatch.set(userId, started);
  return { merged, pending, rejected };
}
