// What a folded row shows (LAUNCH-CONTRACT, Thing): `sources` with counts, `members` with
// their account, role and `mergedBecause`, `confidence`, `best`. Shared by REST, the CLI and
// (through the agents builder) the MCP server, so the field names never drift.

import { and, eq, inArray, sql } from "drizzle-orm";
import type { MergedBecause, ThingMember, ThingSource } from "../api-types.js";
import type { Tx } from "../db/client.js";
import { consolidationLinks, thingMembers, things } from "../db/schema.js";
import { platformName } from "../platforms.js";
import { keySentence, type KeyRule } from "./keys.js";

export interface ThingView {
  id: string; kind: string; title: string; best: string; memberIds: string[];
  sources: ThingSource[]; members: ThingMember[]; confidence: number; conflicts: unknown[];
  /** Each member's facets, for the fields only a copy has and the fields they disagree on. */
  facetsOf: Map<string, Record<string, unknown>>;
  /** When each member's value of a field last changed, by event time (the source's edit time), else when Searchable saw it. */
  sinceOf: Map<string, Map<string, { at: string; basis: "source" | "sync" | "record" }>>;
}

export interface FieldConflict { field: string; values: { platform: string; account: string | null; value: unknown; since: string | null; basis: "source" | "sync" | "record" | null }[]; current: unknown }

/**
 * Field survivorship (audit C phase 7): for each shared field, the value whose last change is the
 * newest by event time wins (the source's own edit time when the change log has it, else the
 * record's edit time, never the sync order). The other values stay visible as a conflict, each
 * with its tool, account and date. A field only one record has is simply filled in.
 */
export function survive(members: { id: string; platform: string; account: string | null }[], facetsOf: Map<string, Record<string, unknown>>, sinceOf: ThingView["sinceOf"], fields = SHARED_FIELDS): { facets: Record<string, unknown>; conflicts: FieldConflict[] } {
  const norm = (x: unknown) => (typeof x === "number" ? String(x) : JSON.stringify(x ?? null)).toLowerCase().replace(/[^a-z0-9.]/g, "").replace(/^"|"$/g, "");
  const out: Record<string, unknown> = {};
  const conflicts: FieldConflict[] = [];
  for (const k of fields) {
    const vals = members.flatMap((m) => {
      const v = facetsOf.get(m.id)?.[k];
      if (v === undefined || v === null || v === "") return [];
      const s = sinceOf.get(m.id)?.get(k) ?? null;
      return [{ platform: m.platform, account: m.account, value: v, since: s?.at ?? null, basis: s?.basis ?? null }];
    });
    if (!vals.length) continue;
    const newest = [...vals].sort((a, b) => (b.since ? Date.parse(b.since) : 0) - (a.since ? Date.parse(a.since) : 0))[0]!;
    out[k] = newest.value;
    if (new Set(vals.map((x) => norm(x.value))).size > 1) conflicts.push({ field: k, values: vals, current: newest.value });
  }
  return { facets: out, conflicts };
}

/** Fields a folded row takes from a copy when its own record lacks them, and shows as a conflict when two disagree. */
export const SHARED_FIELDS = ["amount", "currency", "stage", "closeDate", "pipeline", "status", "jobTitle", "companyName", "phone", "due", "priority", "location", "joinUrl"];

/** The contract's rule names (LAUNCH-CONTRACT): a deal found in two tools is a copy of one record. */
function outRule(rule: string): MergedBecause["rule"] {
  return (rule === "deal_title" || rule === "url" || rule === "issue_key" ? "copy" : rule) as MergedBecause["rule"];
}

/** item id -> thing id, for the items that belong to a thing of two or more. */
export async function thingIdsOf(db: Tx, userId: string, itemIds: string[]): Promise<Map<string, string>> {
  if (!itemIds.length) return new Map();
  const out = new Map<string, string>();
  for (let i = 0; i < itemIds.length; i += 2000) {
    const part = itemIds.slice(i, i + 2000);
    const r = await db.select({ itemId: thingMembers.itemId, thingId: thingMembers.thingId }).from(thingMembers)
      .where(and(eq(thingMembers.userId, userId), inArray(thingMembers.itemId, part)));
    for (const x of r) out.set(x.itemId, x.thingId);
  }
  return out;
}

/** The thing a `thg_` id names, as its shown item; null when it is gone. */
export async function canonicalItemOf(db: Tx, userId: string, id: string): Promise<string | null> {
  if (!id.startsWith("thg_")) return id;
  const [t] = await db.select({ c: things.canonicalItemId }).from(things).where(and(eq(things.id, id), eq(things.userId, userId)));
  return t?.c ?? null;
}

/** The full view of each thing, members newest first after the shown one. */
export async function thingViews(db: Tx, userId: string, thingIds: string[], shown: Map<string, string> = new Map()): Promise<Map<string, ThingView>> {
  const out = new Map<string, ThingView>();
  if (!thingIds.length) return out;
  const ts = await db.select().from(things).where(and(eq(things.userId, userId), inArray(things.id, thingIds)));
  const ms = (await db.execute(sql`
    select m.thing_id, m.item_id, m.role, m.link_id, i.platform, i.title, i.occurred_at, i.updated_at, i.kind, i.facets, s.connection_label as account, s.id as source_id,
      (select count(distinct o.connection_key)::int from sources o where o.user_id = s.user_id and o.platform = s.platform and o.connection_key not like 'pending:%') as accounts
    from thing_members m join items i on i.id = m.item_id join sources s on s.id = m.source_id
    where m.user_id = ${userId} and m.thing_id in (${sql.join(thingIds.map((x) => sql`${x}`), sql`, `)}) and i.deleted_at is null`)).rows as {
      thing_id: string; item_id: string; role: ThingMember["role"]; link_id: string | null; platform: string; title: string; occurred_at: Date | string; updated_at: Date | string | null; kind: string; facets: Record<string, unknown> | null; account: string | null; source_id: string; accounts: number;
    }[];
  const itemIds = ms.map((m) => m.item_id);
  // the newest change of each shared field per member (the time builder's change log, audit D)
  const sinceOf: ThingView["sinceOf"] = new Map();
  if (itemIds.length) {
    const ch = (await db.execute(sql`select distinct on (item_id, field) item_id, field, changed_at, observed_at from item_changes
      where item_id in (${sql.join(itemIds.map((x) => sql`${x}`), sql`, `)}) and field in (${sql.join(SHARED_FIELDS.map((x) => sql`${x}`), sql`, `)})
      order by item_id, field, id desc`).catch(() => ({ rows: [] }))).rows as { item_id: string; field: string; changed_at: Date | string | null; observed_at: Date | string }[];
    for (const m of ms) {
      const per = new Map<string, { at: string; basis: "source" | "sync" | "record" }>();
      const rec = new Date(m.updated_at ?? m.occurred_at).toISOString();
      for (const k of SHARED_FIELDS) per.set(k, { at: rec, basis: "record" });
      for (const c of ch.filter((x) => x.item_id === m.item_id)) per.set(c.field, c.changed_at ? { at: new Date(c.changed_at).toISOString(), basis: "source" } : { at: new Date(c.observed_at).toISOString(), basis: "sync" });
      sinceOf.set(m.item_id, per);
    }
  }
  const links = itemIds.length ? await db.select().from(consolidationLinks).where(and(eq(consolidationLinks.userId, userId), eq(consolidationLinks.subject, "item"),
    inArray(consolidationLinks.status, ["auto", "accepted"]), sql`(${consolidationLinks.aId} in (${sql.join(itemIds.map((x) => sql`${x}`), sql`, `)}))`)) : [];
  for (const t of ts) {
    const mine = ms.filter((m) => m.thing_id === t.id);
    if (mine.length < 2) continue;
    const best = shown.get(t.id) && mine.some((m) => m.item_id === shown.get(t.id)) ? shown.get(t.id)! : t.canonicalItemId;
    const inThing = new Set(mine.map((m) => m.item_id));
    const why = (id: string): MergedBecause | null => {
      if (id === best) return null;
      const cands = links.filter((l) => (l.aId === id || l.bId === id) && inThing.has(l.aId) && inThing.has(l.bId));
      // the clearest reason first: a shared invite or message says more than "the same id"
      const order = (r: string) => ["ical", "message_id", "title_time", "copy"].indexOf(r) + 1 || 9;
      cands.sort((a, b) => Number(!(a.aId === best || a.bId === best)) - Number(!(b.aId === best || b.bId === best)) || order(a.rule) - order(b.rule) || b.confidence - a.confidence);
      const pick = cands[0];
      if (!pick) return null;
      // key rules read from today's wording; stored decisions keep the sentence they were made with
      const keyRule = ["copy", "ical", "message_id", "url", "issue_key"].includes(pick.rule);
      const plat = mine.find((m) => m.item_id === id)?.platform ?? "";
      return { rule: outRule(pick.rule), detail: keyRule ? keySentence(pick.rule as KeyRule, platformName(plat)) : pick.reason.detail, confidence: pick.confidence };
    };
    const members: ThingMember[] = mine
      .sort((a, b) => (a.item_id === best ? -1 : b.item_id === best ? 1 : +new Date(b.occurred_at) - +new Date(a.occurred_at)))
      .map((m) => ({ id: m.item_id, platform: m.platform, account: m.account, sourceName: m.accounts > 1 && m.account ? `${platformName(m.platform)} · ${m.account}` : platformName(m.platform), role: m.item_id === best ? "record" : m.role === "record" ? "copy" : m.role, kind: m.kind, title: m.title, occurredAt: new Date(m.occurred_at).toISOString(), mergedBecause: why(m.item_id) }));
    const srcMap = new Map<string, ThingSource>();
    for (const m of mine) {
      const k = `${m.platform}\u0000${m.account ?? ""}`;
      const s = srcMap.get(k) ?? { platform: m.platform, account: m.account, count: 0 };
      s.count++;
      srcMap.set(k, s);
    }
    const conf = Math.min(1, ...members.map((m) => m.mergedBecause?.confidence ?? 1));
    out.set(t.id, { id: t.id, kind: t.kind, title: t.title, best, memberIds: mine.map((m) => m.item_id), sources: [...srcMap.values()], members, confidence: conf, conflicts: t.conflicts, facetsOf: new Map(mine.map((m) => [m.item_id, m.facets ?? {}])), sinceOf });
  }
  return out;
}

/** A single item is still a thing: one source, one member (LAUNCH-CONTRACT). */
export function singleSources(platform: string, account: string | null): ThingSource[] {
  return [{ platform, account, count: 1 }];
}

