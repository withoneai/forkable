// Consolidation (audit C phases 1 to 3): items that are one real thing become one `thing`.
// Incremental: an item whose content changed gets new identity keys, then only the small
// component around it (items that share a key or a link with it) is clustered again. Never a
// full re-cluster, never a tool call. Every union writes a link row with its rule and reason;
// a "Not the same" veto (by stable keys) always wins; two items of one source never join.

import { and, eq, inArray, sql } from "drizzle-orm";
import type { EngineCtx } from "../ctx.js";
import type { Tx } from "../db/client.js";
import { consolidationLinks, consolidationVetoes, identityKeys, items, rawItems, sources, profileVersions, thingMembers, things } from "../db/schema.js";
import { newId } from "../ids.js";
import { lockEntityWrites } from "../entities/resolve.js";
import { platformName } from "../platforms.js";
import { itemKeys, keySentence, MAX_FANOUT, ruleOfKey, type IdentitySpec } from "./keys.js";
import { matchMeetings } from "./meetings.js";
import { matchDeals } from "./deals.js";

/** How far a re-cluster may grow beyond its seeds (a safety bound; real things have a handful of members). */
const MAX_NODES = 300;
/** Link rules that come from shared keys; the others are stored decisions (meeting match, a person's merge). */
const KEY_RULES = new Set(["copy", "ical", "message_id", "url", "issue_key"]);

export interface ConsolidateResult { keyed: number; changed: number; things: number }

/** The stable key a veto names an item by: survives re-sync (new item ids), not a source removal. */
export function itemVetoKey(sourceId: string, externalId: string): string {
  return `item:${sourceId}:${externalId}`;
}

async function lockUser(tx: Tx, userId: string): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${"consol:" + userId}))`);
}

/**
 * Computes identity keys for items whose content changed (or the given ids) and re-clusters
 * around them. Resumable: each call takes the next `limit` unkeyed items (items_unkeyed_idx).
 */
export async function consolidatePending(ctx: EngineCtx, userId: string, o: { limit?: number; itemIds?: string[] } = {}): Promise<ConsolidateResult> {
  const limit = o.limit ?? 500;
  const where = o.itemIds
    ? (o.itemIds.length ? sql`i.id in (${sql.join(o.itemIds.map((x) => sql`${x}`), sql`, `)})` : sql`false`)
    : sql`i.keyed_hash is distinct from i.content_hash`;
  const batch = (await ctx.db.execute(sql`
    select i.id, i.source_id, i.platform, i.kind, i.external_id, i.content_hash, i.deleted_at, i.directory, i.raw_item_id, i.url, i.facets->>'key' as issue_key, left(i.body, 50000) as body,
      coalesce(i.facets->>'start', to_char(i.occurred_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')) as start
    from items i where i.user_id = ${userId} and ${where} limit ${limit}`)).rows as {
      id: string; source_id: string; platform: string; kind: string; external_id: string; content_hash: string | null;
      deleted_at: Date | null; directory: boolean; raw_item_id: string; start: string | null; url: string | null; issue_key: string | null; body: string | null;
    }[];
  if (!batch.length) return { keyed: 0, changed: 0, things: 0 };
  const rawIds = [...new Set(batch.map((b) => b.raw_item_id))];
  const raws = new Map((await ctx.db.select({ id: rawItems.id, item: rawItems.item, detail: rawItems.detail, partition: rawItems.partition })
    .from(rawItems).where(inArray(rawItems.id, rawIds))).map((r) => [r.id, r]));
  const srcIds = [...new Set(batch.map((b) => b.source_id))];
  const specs = new Map((await ctx.db.select({ id: sources.id, json: profileVersions.json }).from(sources)
    .innerJoin(profileVersions, eq(profileVersions.id, sources.profileVersionId)).where(inArray(sources.id, srcIds)))
    .map((r) => [r.id, ((r.json as { identity?: { keys?: IdentitySpec[] } }).identity?.keys ?? null)] as const));

  const rows: { userId: string; key: string; itemId: string; strength: "exact" | "strong" | "weak" }[] = [];
  for (const b of batch) {
    if (b.deleted_at || b.directory) continue;
    const r = raws.get(b.raw_item_id);
    for (const k of itemKeys({ platform: b.platform, externalId: b.external_id, kind: b.kind, start: b.start, raw: r ?? null, identity: specs.get(b.source_id) ?? null, url: b.url, issueKey: b.platform === "linear" ? b.issue_key : null, body: b.body })) {
      rows.push({ userId, key: k.key, itemId: b.id, strength: k.strength });
    }
  }
  const ids = batch.map((b) => b.id);
  let res = { changed: 0, things: 0 };
  await ctx.db.transaction(async (tx) => {
    // runs and re-maps write the same items and people: one writer at a time, else they deadlock (upgrade path)
    await lockEntityWrites(tx, userId);
    await lockUser(tx, userId);
    await tx.delete(identityKeys).where(inArray(identityKeys.itemId, ids));
    for (let i = 0; i < rows.length; i += 1000) await tx.insert(identityKeys).values(rows.slice(i, i + 1000)).onConflictDoNothing();
    await tx.execute(sql`update items set keyed_hash = content_hash where id in (${sql.join(ids.map((x) => sql`${x}`), sql`, `)})`);
    // a calendar event and the notes taken in it are one meeting (phase 3)
    const touched = [...await matchMeetings(tx, userId, ids), ...await matchDeals(tx, userId, ids)];
    res = await reclusterAround(tx, userId, [...new Set([...ids, ...touched])]);
  });
  return { keyed: batch.length, ...res };
}

/** Keys every unkeyed item of a user, a batch at a time (the backfill after migration 0005). */
export async function consolidateAll(ctx: EngineCtx, userId: string, o: { batch?: number; maxBatches?: number } = {}): Promise<ConsolidateResult> {
  const total = { keyed: 0, changed: 0, things: 0 };
  for (let n = 0; n < (o.maxBatches ?? Infinity); n++) {
    const r = await consolidatePending(ctx, userId, { limit: o.batch ?? 500 });
    total.keyed += r.keyed; total.changed += r.changed; total.things += r.things;
    if (r.keyed < (o.batch ?? 500)) break;
  }
  return total;
}

interface Node { id: string; sourceId: string; platform: string; kind: string; externalId: string; title: string; occurredAt: Date; updatedAt: Date | null; live: boolean }
interface Edge { a: string; b: string; rule: string; key?: string; detail: string; confidence: number; linkId?: string; role?: string }

/** Re-clusters the component around `seeds` (inside a transaction holding the user's lock). */
export async function reclusterAround(tx: Tx, userId: string, seeds: string[]): Promise<{ changed: number; things: number }> {
  const nodes = new Set<string>(seeds);
  // the items already in a thing with a seed: a seed that leaves may split the rest
  const mates = (await tx.execute(sql`select m2.item_id from thing_members m1 join thing_members m2 on m2.thing_id = m1.thing_id
    where m1.item_id in (${sql.join(seeds.map((x) => sql`${x}`), sql`, `)})`)).rows as { item_id: string }[];
  for (const m of mates) nodes.add(m.item_id);
  const keyRows: { key: string; item_id: string }[] = [];
  const seenKeys = new Set<string>();
  const linkRows: (typeof consolidationLinks.$inferSelect)[] = [];
  const seenLinks = new Set<string>();
  let frontier = [...nodes];
  // the bound is on growth beyond the seeds (a batch of 500 seeds still looks at every shared key)
  const cap = nodes.size + MAX_NODES;
  while (frontier.length && nodes.size < cap) {
    const fr = sql.join(frontier.map((x) => sql`${x}`), sql`, `);
    const ks = (await tx.execute(sql`
      with mine as (select distinct key from identity_keys where user_id = ${userId} and item_id in (${fr}) and strength = 'exact')
      select k.key, k.item_id from identity_keys k join mine using (key)
      where k.user_id = ${userId} and k.strength = 'exact' and k.key in (select key from identity_keys where user_id = ${userId} and strength = 'exact' and key in (select key from mine) group by key having count(*) <= ${MAX_FANOUT})`)).rows as { key: string; item_id: string }[];
    const ls = await tx.select().from(consolidationLinks).where(and(eq(consolidationLinks.userId, userId), eq(consolidationLinks.subject, "item"),
      inArray(consolidationLinks.status, ["auto", "accepted"]), sql`(${consolidationLinks.aId} in (${fr}) or ${consolidationLinks.bId} in (${fr}))`));
    const next: string[] = [];
    for (const k of ks) {
      if (!seenKeys.has(`${k.key}\u0000${k.item_id}`)) { seenKeys.add(`${k.key}\u0000${k.item_id}`); keyRows.push(k); }
      if (!nodes.has(k.item_id)) { nodes.add(k.item_id); next.push(k.item_id); }
    }
    for (const l of ls) {
      if (!KEY_RULES.has(l.rule) && !seenLinks.has(l.id)) { seenLinks.add(l.id); linkRows.push(l); }
      for (const x of [l.aId, l.bId]) if (!nodes.has(x)) { nodes.add(x); next.push(x); }
    }
    frontier = next.slice(0, Math.max(0, cap - (nodes.size - next.length)));
  }
  const all = [...nodes];
  const info = new Map<string, Node>((await tx.select({ id: items.id, sourceId: items.sourceId, platform: items.platform, kind: items.kind, externalId: items.externalId, title: items.title, occurredAt: items.occurredAt, updatedAt: items.updatedAt, deletedAt: items.deletedAt, directory: items.directory })
    .from(items).where(and(eq(items.userId, userId), inArray(items.id, all)))).map((r) => [r.id, { ...r, live: !r.deletedAt && !r.directory }]));

  // vetoes between any two nodes (stable keys)
  const vkeyOf = new Map<string, string>();
  for (const n of info.values()) vkeyOf.set(n.id, itemVetoKey(n.sourceId, n.externalId));
  const vks = [...vkeyOf.values()];
  const vetoes = vks.length ? await tx.select({ a: consolidationVetoes.aKey, b: consolidationVetoes.bKey }).from(consolidationVetoes)
    .where(and(eq(consolidationVetoes.userId, userId), eq(consolidationVetoes.kind, "item"), inArray(consolidationVetoes.aKey, vks), inArray(consolidationVetoes.bKey, vks))) : [];
  const vetoed = new Set(vetoes.map((v) => `${v.a}\u0000${v.b}`));
  const isVetoed = (x: string, y: string) => { const a = vkeyOf.get(x)!, b = vkeyOf.get(y)!; return vetoed.has(a < b ? `${a}\u0000${b}` : `${b}\u0000${a}`); };

  // edges: shared exact keys first, then stored links (meeting matches, accepted pairs)
  const edges: Edge[] = [];
  const byKey = new Map<string, string[]>();
  for (const k of keyRows) { const n = info.get(k.item_id); if (n?.live) byKey.set(k.key, [...(byKey.get(k.key) ?? []), k.item_id]); }
  for (const [key, ids] of [...byKey].sort((a, b) => a[0].localeCompare(b[0]))) {
    if (ids.length < 2) continue;
    ids.sort();
    const rule = ruleOfKey(key);
    for (let i = 1; i < ids.length; i++) edges.push({ a: ids[0]!, b: ids[i]!, rule, key, detail: keySentence(rule, platformName(info.get(ids[0]!)!.platform)), confidence: 1 });
  }
  for (const l of linkRows.sort((a, b) => b.confidence - a.confidence || a.id.localeCompare(b.id))) {
    if (info.get(l.aId)?.live && info.get(l.bId)?.live) edges.push({ a: l.aId, b: l.bId, rule: l.rule, detail: l.reason.detail, confidence: l.confidence, linkId: l.id, role: (l.reason as { role?: string }).role });
  }

  // union-find: never two items of one source, never across a veto
  const parent = new Map<string, string>();
  const members = new Map<string, Set<string>>();
  for (const n of info.values()) if (n.live) { parent.set(n.id, n.id); members.set(n.id, new Set([n.id])); }
  const find = (x: string): string => { let r = x; while (parent.get(r) !== r) r = parent.get(r)!; parent.set(x, r); return r; };
  const used: Edge[] = [];
  for (const e of edges) {
    const ra = find(e.a), rb = find(e.b);
    if (ra === rb) { used.push(e); continue; }
    const A = members.get(ra)!, B = members.get(rb)!;
    const srcA = new Set([...A].map((x) => info.get(x)!.sourceId));
    if ([...B].some((x) => srcA.has(info.get(x)!.sourceId))) continue;
    if ([...A].some((x) => [...B].some((y) => isVetoed(x, y)))) continue;
    const [big, small] = A.size >= B.size ? [ra, rb] : [rb, ra];
    parent.set(small, big);
    for (const x of members.get(small)!) members.get(big)!.add(x);
    members.delete(small);
    used.push(e);
  }
  const comps = [...members.values()].filter((s) => s.size >= 2).map((s) => [...s].sort());

  // reuse thing ids: each old thing goes to the component holding most of its members
  const old = all.length ? await tx.select({ itemId: thingMembers.itemId, thingId: thingMembers.thingId }).from(thingMembers).where(inArray(thingMembers.itemId, all)) : [];
  const oldOf = new Map(old.map((o) => [o.itemId, o.thingId]));
  const oldThings = new Set(old.map((o) => o.thingId));
  const taken = new Set<string>();
  const assign: { id: string; comp: string[] }[] = [];
  for (const comp of [...comps].sort((a, b) => b.length - a.length)) {
    const votes = new Map<string, number>();
    for (const x of comp) { const t = oldOf.get(x); if (t && !taken.has(t)) votes.set(t, (votes.get(t) ?? 0) + 1); }
    const pick = [...votes].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]?.[0];
    const id = pick ?? newId("thg");
    taken.add(id);
    assign.push({ id, comp });
  }
  let changed = 0;
  const before = new Map<string, string>(oldOf);
  if (all.length) await tx.delete(thingMembers).where(inArray(thingMembers.itemId, all));
  const gone = [...oldThings].filter((t) => !taken.has(t));
  // a component cut at MAX_NODES can leave members of an old thing outside `all`: that thing stays with them
  // (its count fixed) instead of leaving member rows that point at no thing (seen on a 65k-item upgrade backfill)
  if (gone.length) {
    const kept = (await tx.execute(sql`select thing_id, count(*)::int as n from thing_members where thing_id in (${sql.join(gone.map((x) => sql`${x}`), sql`, `)}) group by thing_id`)).rows as { thing_id: string; n: number }[];
    const still = new Map(kept.map((k) => [k.thing_id, k.n]));
    const empty = gone.filter((t) => !still.has(t));
    if (empty.length) await tx.delete(things).where(inArray(things.id, empty));
    for (const [t, n] of still) {
      if (n >= 2) await tx.update(things).set({ memberCount: n, updatedAt: new Date() }).where(eq(things.id, t));
      else { await tx.delete(thingMembers).where(eq(thingMembers.thingId, t)); await tx.delete(things).where(eq(things.id, t)); }
    }
  }

  const edgeOf = (x: string) => used.find((e) => e.b === x || e.a === x);
  for (const { id, comp } of assign) {
    const ns = comp.map((x) => info.get(x)!);
    const canon = canonicalOf(ns);
    const kind = thingKind(canon.kind);
    await tx.insert(things).values({
      id, userId, kind, canonicalItemId: canon.id, title: canon.title, occurredAt: canon.occurredAt,
      memberCount: ns.length, platforms: [...new Set(ns.map((n) => n.platform))].sort(), updatedAt: new Date(),
    }).onConflictDoUpdate({ target: things.id, set: { kind, canonicalItemId: canon.id, title: canon.title, occurredAt: canon.occurredAt, memberCount: ns.length, platforms: [...new Set(ns.map((n) => n.platform))].sort(), updatedAt: new Date() } });
    for (const n of ns) {
      const e = edgeOf(n.id);
      const role = n.id === canon.id ? "record" : (e?.role as typeof thingMembers.$inferInsert.role | undefined) ?? (n.kind === "meeting_note" ? "note" : "copy");
      await tx.insert(thingMembers).values({ itemId: n.id, thingId: id, userId, sourceId: n.sourceId, role, linkId: e?.linkId ?? null });
      if (before.get(n.id) !== id) changed++;
    }
  }
  for (const x of all) if (before.has(x) && !assign.some((a) => a.comp.includes(x))) changed++;

  // every key union is a link row (the reason a person reads); key links no longer used are undone
  const usedKeyPairs = new Set<string>();
  for (const e of used) {
    if (!e.key) continue;
    const [a, b] = e.a < e.b ? [e.a, e.b] : [e.b, e.a];
    usedKeyPairs.add(`${a}\u0000${b}\u0000${e.rule}`);
    await tx.insert(consolidationLinks).values({ id: newId("lnk"), userId, subject: "item", aId: a, bId: b, rule: e.rule, reason: { key: e.key, detail: e.detail }, confidence: 1, status: "auto", decidedBy: "rule", decidedAt: new Date() })
      .onConflictDoUpdate({ target: [consolidationLinks.userId, consolidationLinks.subject, consolidationLinks.aId, consolidationLinks.bId, consolidationLinks.rule], set: { status: "auto", reason: { key: e.key, detail: e.detail } }, where: sql`${consolidationLinks.status} = 'undone' and ${consolidationLinks.decidedBy} = 'rule'` });
  }
  if (all.length) {
    const stale = await tx.select({ id: consolidationLinks.id, a: consolidationLinks.aId, b: consolidationLinks.bId, rule: consolidationLinks.rule }).from(consolidationLinks)
      .where(and(eq(consolidationLinks.userId, userId), eq(consolidationLinks.subject, "item"), eq(consolidationLinks.status, "auto"), eq(consolidationLinks.decidedBy, "rule"), inArray(consolidationLinks.aId, all)));
    const drop = stale.filter((l) => KEY_RULES.has(l.rule) && !usedKeyPairs.has(`${l.a}\u0000${l.b}\u0000${l.rule}`)).map((l) => l.id);
    if (drop.length) await tx.update(consolidationLinks).set({ status: "undone", decidedAt: new Date() }).where(inArray(consolidationLinks.id, drop));
  }
  return { changed, things: assign.length };
}

/** The member a thing shows by default: the calendar event of a meeting, else the newest record. */
export function canonicalOf<T extends { id: string; kind: string; occurredAt: Date; updatedAt: Date | null; platform: string }>(ns: T[]): T {
  const rank = (k: string) => (k === "event" ? 0 : k === "email_thread" ? 1 : k === "meeting_note" ? 3 : 2);
  return [...ns].sort((a, b) => rank(a.kind) - rank(b.kind)
    || +(b.updatedAt ?? b.occurredAt) - +(a.updatedAt ?? a.occurredAt) || a.id.localeCompare(b.id))[0]!;
}

export function thingKind(itemKind: string): string {
  return itemKind === "event" ? "meeting" : itemKind === "email_thread" || itemKind === "message" ? "conversation" : itemKind;
}
