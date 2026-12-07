// The review queue (audit C phase 4): every doubtful pair in one place, ranked by how much the
// answer changes times how unsure Searchable is. Possible matches come from the match check (0.5 to
// 0.92, or held by a veto); merge checks come from the one-time audit. Agents read it (MCP
// review_matches); only a person decides. Also the entity lookup that never guesses.

import { and, desc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import type { EngineCtx } from "../ctx.js";
import type { EntityLookup, ReviewDecision, ReviewGroup, ReviewItem, ReviewResponse, ReviewSide } from "../api-types.js";
import { consolidationLinks, entities, entityKeys, entityMatches } from "../db/schema.js";
import { entityChips } from "../search/hybrid.js";
import { keepMerged, mergeEntities, rejectPair, unmergeEntity } from "../entities/match.js";
import { recountEntities } from "../entities/resolve.js";
import { recordLink } from "./links.js";

async function sides(ctx: EngineCtx, userId: string, ids: string[]): Promise<Map<string, ReviewSide>> {
  const out = new Map<string, ReviewSide>();
  if (!ids.length) return out;
  const chips = await entityChips(ctx, ids);
  const keys = await ctx.db.select({ id: entityKeys.entityId, k: entityKeys.key }).from(entityKeys).where(and(eq(entityKeys.userId, userId), inArray(entityKeys.entityId, ids), sql`${entityKeys.key} like 'email:%'`));
  const comp = (await ctx.db.execute(sql`select p.id, c.name from entities p join entities c on c.id = p.company_id where p.id in (${sql.join(ids.map((x) => sql`${x}`), sql`, `)})`)).rows as { id: string; name: string }[];
  const recent = (await ctx.db.execute(sql`
    select * from (select l.entity_id, i.id, i.title, i.platform, i.occurred_at, row_number() over (partition by l.entity_id order by i.occurred_at desc) as rn
      from entity_links l join items i on i.id = l.item_id where l.entity_id in (${sql.join(ids.map((x) => sql`${x}`), sql`, `)}) and i.deleted_at is null and i.directory = false) x where rn <= 3`)).rows as { entity_id: string; id: string; title: string; platform: string; occurred_at: Date | string }[];
  for (const c of chips) {
    out.set(c.id, {
      ...c, emails: keys.filter((k) => k.id === c.id).map((k) => k.k.slice(6)).sort(), company: comp.find((x) => x.id === c.id)?.name ?? null,
      recent: recent.filter((r) => r.entity_id === c.id).map((r) => ({ id: r.id, title: r.title, platform: r.platform, occurredAt: new Date(r.occurred_at).toISOString() })),
    });
  }
  return out;
}

type Raw = Omit<ReviewItem, "a" | "b"> & { aId: string; bId: string; sameCompany: boolean };

/** Every waiting pair, ranked, without its sides (the queue and the groups share it). */
async function allReviewItems(ctx: EngineCtx, userId: string): Promise<Raw[]> {
  // possible matches: both sides still live (a merge or a removed person closes the question)
  const matches = (await ctx.db.execute(sql`
    select m.id, m.a_id, m.b_id, m.probability, m.created_at, a.item_count + b.item_count as impact, (a.company_id is not null and a.company_id = b.company_id) as same_co,
      (select l.reason->>'detail' from consolidation_links l where l.user_id = m.user_id and l.subject = 'entity' and l.rule = 'name' and l.status = 'pending'
        and ((l.a_id = m.a_id and l.b_id = m.b_id) or (l.a_id = m.b_id and l.b_id = m.a_id)) limit 1) as detail
    from entity_matches m join entities a on a.id = m.a_id join entities b on b.id = m.b_id
    where m.user_id = ${userId} and m.status = 'pending' and a.merged_into_id is null and b.merged_into_id is null`)).rows as { id: string; a_id: string; b_id: string; probability: number | null; created_at: Date | string; impact: number; detail: string | null; same_co: boolean }[];
  // merge checks: still merged, flagged by the audit, not yet answered
  const checks = (await ctx.db.execute(sql`
    select l.id, l.reason->>'merged' as gone, l.reason->>'kept' as kept, l.reason->>'detail' as detail, l.created_at, l.confidence
    from consolidation_links l where l.user_id = ${userId} and l.subject = 'entity' and l.rule = 'audit' and l.status = 'pending'`)).rows as { id: string; gone: string; kept: string; detail: string; created_at: Date | string; confidence: number }[];
  const liveChecks: typeof checks = [];
  for (const c of checks) {
    const [g] = await ctx.db.select({ m: entities.mergedIntoId }).from(entities).where(eq(entities.id, c.gone));
    if (g?.m) liveChecks.push({ ...c, kept: g.m });
  }
  const doubt = (p: number) => 1 - Math.abs(p - 0.7);
  const all: Raw[] = [
    ...matches.map((m) => ({ id: m.id, kind: "possible_match" as const, aId: m.a_id, bId: m.b_id, reason: m.detail ?? `Same name, and Searchable is ${Math.round((m.probability ?? 0) * 100)}% sure`, confidence: m.probability ?? 0.5, impact: Number(m.impact), createdAt: new Date(m.created_at).toISOString(), sameCompany: !!m.same_co })),
    ...liveChecks.map((c) => ({ id: c.id, kind: "merge_check" as const, aId: c.kept, bId: c.gone, reason: c.detail, confidence: c.confidence, impact: 0, createdAt: new Date(c.created_at).toISOString(), sameCompany: false })),
  ];
  // a merge check's impact is the merged person's items (what Separate would move)
  if (liveChecks.length) {
    const r = (await ctx.db.execute(sql`select id, jsonb_array_length(coalesce(attributes->'mergedLinks', '[]'::jsonb)) as n from entities where id in (${sql.join(liveChecks.map((c) => sql`${c.gone}`), sql`, `)})`)).rows as { id: string; n: number }[];
    for (const x of all) if (x.kind === "merge_check") x.impact = Number(r.find((y) => y.id === x.bId)?.n ?? 0);
  }
  all.sort((a, b) => b.impact * doubt(b.confidence) - a.impact * doubt(a.confidence) || a.id.localeCompare(b.id));
  return all;
}

/** Every pair waiting for a person, most useful first. */
export async function reviewMatches(ctx: EngineCtx, userId: string, o: { limit?: number; offset?: number } = {}): Promise<ReviewResponse> {
  const limit = Math.max(1, Math.min(o.limit ?? 50, 200)), offset = Math.max(0, o.offset ?? 0);
  const all = await allReviewItems(ctx, userId);
  const page = all.slice(offset, offset + limit);
  const side = await sides(ctx, userId, [...new Set(page.flatMap((p) => [p.aId, p.bId]))]);
  return {
    total: all.length,
    groups: await groupsOf(ctx, userId, all),
    items: page.flatMap(({ aId, bId, sameCompany: _s, ...p }) => {
      const a = side.get(aId), b = side.get(bId);
      return a && b ? [{ ...p, a, b }] : [];
    }),
  };
}

// ---------- many at once (a queue of a thousand pairs is cleared in minutes, never blindly) ----------

const isCompany = (x: Raw) => x.reason.startsWith("Same company name");
const GROUPS: { id: ReviewGroup["id"]; label: string; detail: string; suggested: ReviewDecision | null; test: (x: Raw) => boolean }[] = [
  { id: "companies", label: "Companies with one name and two web addresses", detail: "One company with two domains, or two companies with one name.", suggested: null, test: (x) => x.kind === "possible_match" && isCompany(x) },
  { id: "likely_same", label: "Same name, same company, Searchable 80% sure or more", detail: "Most likely one person each.", suggested: "merge", test: (x) => x.kind === "possible_match" && x.sameCompany && x.confidence >= 0.8 },
  { id: "unsure", label: "Only the name matches, Searchable under 60% sure", detail: "Most likely different people with one name.", suggested: "not_same", test: (x) => x.kind === "possible_match" && !x.sameCompany && x.confidence < 0.6 },
  { id: "few_items", label: "Pairs with almost nothing behind them (2 items or fewer)", detail: "Answering changes little either way.", suggested: "not_same", test: (x) => x.kind === "possible_match" && x.impact <= 2 },
  { id: "merge_checks", label: "Merged automatically, please check", detail: "Kept merged unless you separate them.", suggested: "keep", test: (x) => x.kind === "merge_check" },
];

/** The groups a person can answer at once, each with its count and the first pairs as a preview. Every pair is in at most one group. */
async function groupsOf(ctx: EngineCtx, userId: string, all: Raw[]): Promise<ReviewGroup[]> {
  const taken = new Set<string>();
  const out: ReviewGroup[] = [];
  for (const g of GROUPS) {
    const mine = all.filter((x) => !taken.has(x.id) && g.test(x));
    for (const x of mine) taken.add(x.id);
    if (!mine.length) continue;
    const prev = mine.slice(0, 5);
    const side = await sides(ctx, userId, [...new Set(prev.flatMap((p) => [p.aId, p.bId]))]);
    out.push({ id: g.id, label: g.label, detail: g.detail, count: mine.length, suggested: g.suggested,
      preview: prev.flatMap(({ aId, bId, sameCompany: _s, ...p }) => { const a = side.get(aId), b = side.get(bId); return a && b ? [{ ...p, a, b }] : []; }) });
  }
  return out;
}

/** Answers every pair of a group the same way; the batch id undoes all of it. */
export async function decideGroup(ctx: EngineCtx, userId: string, groupId: ReviewGroup["id"], decision: ReviewDecision): Promise<{ batchId: string; done: number }> {
  const all = await allReviewItems(ctx, userId);
  const taken = new Set<string>();
  let mine: Raw[] = [];
  for (const g of GROUPS) { const m = all.filter((x) => !taken.has(x.id) && g.test(x)); for (const x of m) taken.add(x.id); if (g.id === groupId) mine = m; }
  const batchId = `bat_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  let done = 0;
  for (const x of mine) {
    // a pair whose side an earlier answer of this batch already merged stays in the queue (never a merge into a merged person)
    const live = (await ctx.db.execute(sql`select count(*)::int as n from entities where id in (${x.aId}, ${x.bId}) and merged_into_id is null`)).rows[0] as { n: number };
    if (x.kind === "possible_match" && Number(live.n) < 2) continue;
    if (!(await decideReview(ctx, userId, x.id, decision, { recount: false }))) continue;
    // one row per answered pair says which batch answered it, so Undo finds every pair (old pairs had no link row)
    await recordLink(ctx.db, { userId, subject: "entity", a: x.aId, b: x.bId, rule: "review", detail: "Answered with others in Review", confidence: 1,
      status: decision === "merge" || decision === "keep" ? "accepted" : "rejected", decidedBy: "user", extra: { batch: batchId, batchDecision: decision, batchItem: x.id, ...(decision === "merge" ? { mergedId: x.bId } : {}) } });
    done++;
  }
  // one recount for the whole batch (a recount per merge took half a second each on a real index)
  if (done) await recountEntities(ctx.db, userId);
  return { batchId, done };
}

/** Undoes a batch: merges are separated without remembering "not the same", "not the same" is forgotten, and every pair is back in the queue. */
export async function undoBatch(ctx: EngineCtx, userId: string, batchId: string): Promise<number> {
  const links = (await ctx.db.execute(sql`select distinct a_id, b_id, reason->>'batchDecision' as d, reason->>'batchItem' as item, reason->>'mergedId' as merged from consolidation_links where user_id = ${userId} and rule = 'review' and reason->>'batch' = ${batchId}`)).rows as { a_id: string; b_id: string; d: ReviewDecision; item: string; merged: string | null }[];
  const pairs = new Map(links.map((l) => [l.item, l]));
  for (const l of pairs.values()) {
    const [ea, eb] = [l.a_id, l.b_id];
    if (l.d === "merge") {
      // exactly the record this batch merged in
      if (l.merged) await unmergeEntity(ctx.db, userId, l.merged, { undo: true, recount: false });
    } else if (l.d === "not_same") {
      const ka = (await ctx.db.select({ k: entityKeys.key }).from(entityKeys).where(and(eq(entityKeys.entityId, ea), sql`${entityKeys.key} not like 'name:%'`))).map((r) => r.k);
      const kb = (await ctx.db.select({ k: entityKeys.key }).from(entityKeys).where(and(eq(entityKeys.entityId, eb), sql`${entityKeys.key} not like 'name:%'`))).map((r) => r.k);
      for (const x of ka) for (const y of kb) { const [p, q] = x < y ? [x, y] : [y, x]; await ctx.db.execute(sql`delete from consolidation_vetoes where user_id = ${userId} and kind = 'person' and a_key = ${p} and b_key = ${q}`); }
      await ctx.db.update(entityMatches).set({ status: "pending", decidedBy: null, decidedAt: null }).where(and(eq(entityMatches.userId, userId), sql`((${entityMatches.aId} = ${ea} and ${entityMatches.bId} = ${eb}) or (${entityMatches.aId} = ${eb} and ${entityMatches.bId} = ${ea}))`));
      await ctx.db.execute(sql`update consolidation_links set status = 'pending', decided_by = null, decided_at = null where user_id = ${userId} and subject = 'entity' and rule = 'name' and ((a_id = ${ea} and b_id = ${eb}) or (a_id = ${eb} and b_id = ${ea}))`);
    } else if (l.d === "keep") {
      await ctx.db.execute(sql`update consolidation_links set status = 'pending', decided_by = 'audit', decided_at = null where user_id = ${userId} and rule = 'audit' and ((a_id = ${ea} and b_id = ${eb}) or (a_id = ${eb} and b_id = ${ea}))`);
    } else if (l.d === "separate") {
      // a separated pair was merged before the batch: merge it back
      const [gone] = await ctx.db.select({ id: entities.id }).from(entities).where(and(eq(entities.userId, userId), sql`${entities.id} in (${ea}, ${eb})`));
      void gone;
      await mergeEntities(ctx.db, userId, ea, eb, "user", null, { recount: false });
      await ctx.db.execute(sql`update consolidation_links set status = 'pending', decided_by = 'audit', decided_at = null where user_id = ${userId} and rule = 'audit' and ((a_id = ${ea} and b_id = ${eb}) or (a_id = ${eb} and b_id = ${ea}))`);
      await ctx.db.execute(sql`delete from consolidation_vetoes where user_id = ${userId} and kind = 'person' and created_at > now() - interval '1 day' and (a_key in (select key from entity_keys where entity_id in (${ea}, ${eb})) or b_key in (select key from entity_keys where entity_id in (${ea}, ${eb})))`);
    }
  }
  await ctx.db.execute(sql`delete from consolidation_links where user_id = ${userId} and rule = 'review' and reason->>'batch' = ${batchId}`);
  if (pairs.size) await recountEntities(ctx.db, userId);
  return pairs.size;
}

/** Applies a person's answer to one review item. */
export async function decideReview(ctx: EngineCtx, userId: string, id: string, decision: ReviewDecision, o: { recount?: boolean } = {}): Promise<boolean> {
  const [m] = await ctx.db.select().from(entityMatches).where(and(eq(entityMatches.id, id), eq(entityMatches.userId, userId)));
  if (m) {
    if (decision === "merge") await mergeEntities(ctx.db, userId, m.aId, m.bId, "user", null, o);
    else if (decision === "not_same") await rejectPair(ctx.db, userId, m.aId, m.bId);
    else return false;
    return true;
  }
  const [l] = await ctx.db.select().from(consolidationLinks).where(and(eq(consolidationLinks.id, id), eq(consolidationLinks.userId, userId), eq(consolidationLinks.rule, "audit")));
  if (!l) return false;
  const gone = (l.reason as { merged?: string }).merged;
  if (!gone) return false;
  if (decision === "keep") return keepMerged(ctx.db, userId, gone);
  if (decision === "separate") { await unmergeEntity(ctx.db, userId, gone, { recount: o.recount }); return true; }
  return false;
}

/**
 * A person or company by an email, a domain, an id or a name. One clear answer, or the list of
 * candidates when several fit (get_entity's `ambiguous`): never a silent pick.
 */
export async function lookupEntity(ctx: EngineCtx, userId: string, query: string): Promise<EntityLookup> {
  const q = query.trim().toLowerCase();
  if (!q) return { entityId: null, ambiguous: [] };
  if (/^ent_/.test(q)) {
    const [e] = await ctx.db.select({ id: entities.id, m: entities.mergedIntoId }).from(entities).where(and(eq(entities.id, query.trim()), eq(entities.userId, userId)));
    if (e) return { entityId: e.m ?? e.id, ambiguous: null };
  }
  const keyed = (await ctx.db.execute(sql`select e.id from entity_keys k join entities e on e.id = k.entity_id where k.user_id = ${userId} and k.key in (${"email:" + q}, ${"domain:" + q}) and e.merged_into_id is null limit 1`)).rows as { id: string }[];
  if (keyed[0]) return { entityId: keyed[0].id, ambiguous: null };
  const exact = await ctx.db.select({ id: entities.id, n: entities.itemCount }).from(entities)
    .where(and(eq(entities.userId, userId), isNull(entities.mergedIntoId), sql`lower(${entities.name}) = ${q}`, or(sql`${entities.itemCount} > 0`, eq(entities.isSelf, true)))).orderBy(desc(entities.itemCount)).limit(10);
  let cands = exact;
  if (!cands.length) {
    cands = await ctx.db.select({ id: entities.id, n: entities.itemCount }).from(entities)
      .where(and(eq(entities.userId, userId), isNull(entities.mergedIntoId), sql`lower(${entities.name}) like ${`%${q.replace(/[%_]/g, "")}%`}`, sql`${entities.itemCount} > 0`)).orderBy(desc(entities.itemCount)).limit(10);
  }
  if (cands.length === 1) return { entityId: cands[0]!.id, ambiguous: null };
  if (!cands.length) return { entityId: null, ambiguous: [] };
  // one clearly the person meant (ten times the items of the next): answer it
  if (cands[0]!.n >= 10 * Math.max(1, cands[1]!.n) && exact.length <= 1) return { entityId: cands[0]!.id, ambiguous: null };
  const ids = cands.map((c) => c.id);
  const s = await sides(ctx, userId, ids);
  return { entityId: null, ambiguous: ids.flatMap((id) => { const x = s.get(id); return x ? [{ id, type: x.type, name: x.name, company: x.company, emails: x.emails, itemCount: x.itemCount }] : []; }) };
}
