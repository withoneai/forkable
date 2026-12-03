// The consolidation gate (audit C): run a labeled pair set against what the index decided.
// A pair counts as merged when both sides are one person (entities) or one thing (items).
// The wrong-merge rate is the gate; recall is reported per phase.

import { sql } from "drizzle-orm";
import type { Tx } from "../db/client.js";

export type PairRef = { email: string } | { entityDomain: string } | { platform: string; teamsGuest: string } | { platform: string; ext: string } | { platform: string; title: string; account?: string } | { itemId: string } | { entityId: string };
export interface LabeledPair { kind: "person" | "item"; a: PairRef; b: PairRef; same: boolean; phase?: number; why?: string; /** Settled by a person in Review, never automatically. */ byPerson?: boolean }
export interface PairOutcome { pair: LabeledPair; merged: boolean; resolved: boolean }
export interface PairReport { pairs: number; resolved: number; merged: number; truePositives: number; wrongMerges: number; missed: number; precision: number; recall: number; wrong: PairOutcome[]; outcomes: PairOutcome[] }

async function one<T>(db: Tx, q: ReturnType<typeof sql>): Promise<T | undefined> { return (await db.execute(q)).rows[0] as T | undefined; }

async function personOf(db: Tx, userId: string, r: PairRef): Promise<string | null> {
  if ("entityId" in r) return (await one<{ id: string }>(db, sql`with recursive up(id, m) as (select id, merged_into_id from entities where id = ${r.entityId} and user_id = ${userId} union all select e.id, e.merged_into_id from entities e join up on e.id = up.m) select id from up where m is null limit 1`))?.id ?? null;
  if ("teamsGuest" in r) return (await one<{ id: string }>(db, sql`with recursive up(id, m) as (select e.id, e.merged_into_id from entity_keys k join entities e on e.id = k.entity_id where k.user_id = ${userId} and k.key = ${"ext:teams:" + r.teamsGuest.toLowerCase()} union all select e.id, e.merged_into_id from entities e join up on e.id = up.m) select id from up where m is null limit 1`))?.id ?? null;
  if ("entityDomain" in r) return (await one<{ id: string }>(db, sql`with recursive up(id, m) as (select e.id, e.merged_into_id from entity_keys k join entities e on e.id = k.entity_id where k.user_id = ${userId} and k.key = ${"domain:" + r.entityDomain.toLowerCase()} union all select e.id, e.merged_into_id from entities e join up on e.id = up.m) select id from up where m is null limit 1`))?.id ?? null;
  if ("email" in r) return (await one<{ id: string }>(db, sql`select e.id from entity_keys k join entities e on e.id = k.entity_id where k.user_id = ${userId} and k.key = ${"email:" + r.email.toLowerCase()} and e.merged_into_id is null limit 1`))?.id ?? null;
  const it = await itemOf(db, userId, r);
  if (!it) return null;
  return (await one<{ id: string }>(db, sql`select e.id from entity_links l join entities e on e.id = l.entity_id where l.item_id = ${it} and l.role = 'is' and e.type = 'person' and e.merged_into_id is null limit 1`))?.id ?? null;
}

async function itemOf(db: Tx, userId: string, r: PairRef): Promise<string | null> {
  if ("itemId" in r) return r.itemId;
  if ("ext" in r) return (await one<{ id: string }>(db, sql`select id from items where user_id = ${userId} and platform = ${r.platform} and external_id = ${r.ext} and deleted_at is null order by indexed_at limit 1`))?.id ?? null;
  if ("title" in r && "platform" in r) {
    const acct = r.account ? sql`and source_id in (select id from sources where user_id = ${userId} and connection_label = ${r.account})` : sql``;
    return (await one<{ id: string }>(db, sql`select id from items where user_id = ${userId} and platform = ${r.platform} and title = ${r.title} and deleted_at is null ${acct} order by indexed_at limit 1`))?.id ?? null;
  }
  return null;
}

async function sameThing(db: Tx, a: string, b: string): Promise<boolean> {
  const r = await one<{ n: number }>(db, sql`select count(distinct thing_id)::int as n from thing_members where item_id in (${a}, ${b}) having count(*) = 2`);
  return r?.n === 1;
}

export async function evaluatePairs(db: Tx, userId: string, pairs: LabeledPair[], o: { upToPhase?: number } = {}): Promise<PairReport> {
  const outcomes: PairOutcome[] = [];
  for (const p of pairs) {
    if (o.upToPhase !== undefined && (p.phase ?? 0) > o.upToPhase && !p.same) { /* negatives always count */ }
    let merged = false, resolved = false;
    if (p.kind === "person") {
      const [a, b] = [await personOf(db, userId, p.a), await personOf(db, userId, p.b)];
      resolved = !!a && !!b;
      merged = resolved && a === b;
    } else {
      const [a, b] = [await itemOf(db, userId, p.a), await itemOf(db, userId, p.b)];
      resolved = !!a && !!b;
      merged = resolved && (a === b || (await sameThing(db, a!, b!)));
    }
    outcomes.push({ pair: p, merged, resolved });
  }
  const counted = outcomes.filter((x) => x.resolved && (o.upToPhase === undefined || !x.pair.same || (x.pair.phase ?? 0) <= o.upToPhase));
  const merged = counted.filter((x) => x.merged);
  const tp = merged.filter((x) => x.pair.same).length;
  const wrong = merged.filter((x) => !x.pair.same);
  const positives = counted.filter((x) => x.pair.same).length;
  return {
    pairs: pairs.length, resolved: outcomes.filter((x) => x.resolved).length, merged: merged.length, truePositives: tp, wrongMerges: wrong.length,
    missed: positives - tp, precision: merged.length ? tp / merged.length : 1, recall: positives ? tp / positives : 1, wrong, outcomes,
  };
}
