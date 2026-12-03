// Every merge is a link (audit C phase 2): email-key merges in a run, Jev's name merges, a
// person's own Merge, and the pairs waiting for review. Separate reads these, and "Not the
// same" becomes a veto by stable keys that a later sync can never undo.

import { and, eq, inArray, or, sql } from "drizzle-orm";
import type { Tx } from "../db/client.js";
import { consolidationLinks, consolidationVetoes, entityKeys } from "../db/schema.js";
import { newId } from "../ids.js";

export type LinkStatus = "auto" | "pending" | "accepted" | "rejected" | "undone";
export type LinkBy = "rule" | "jev" | "user" | "fixture" | "audit";

export async function recordLink(tx: Tx, o: {
  userId: string; subject: "item" | "entity"; a: string; b: string; rule: string; detail: string; key?: string; evidence?: string[];
  confidence: number; status: LinkStatus; decidedBy: LinkBy | null; extra?: Record<string, unknown>;
}): Promise<void> {
  const [a, b] = o.a < o.b ? [o.a, o.b] : [o.b, o.a];
  const reason = { detail: o.detail, ...(o.key ? { key: o.key } : {}), ...(o.evidence?.length ? { evidence: o.evidence } : {}), ...(o.extra ?? {}) };
  const decidedAt = o.status === "pending" ? null : new Date();
  await tx.insert(consolidationLinks).values({ id: newId("lnk"), userId: o.userId, subject: o.subject, aId: a, bId: b, rule: o.rule, reason, confidence: o.confidence, status: o.status, decidedBy: o.decidedBy, decidedAt })
    .onConflictDoUpdate({
      target: [consolidationLinks.userId, consolidationLinks.subject, consolidationLinks.aId, consolidationLinks.bId, consolidationLinks.rule],
      set: { status: o.status, decidedBy: o.decidedBy, decidedAt, confidence: o.confidence, reason },
    });
}

/** Sets the status of every link between two entities (a person's Merge, Not the same, Separate). */
export async function decideEntityLinks(tx: Tx, userId: string, a: string, b: string, status: LinkStatus, by: LinkBy): Promise<number> {
  const r = await tx.update(consolidationLinks).set({ status, decidedBy: by, decidedAt: new Date() }).where(and(eq(consolidationLinks.userId, userId), eq(consolidationLinks.subject, "entity"),
    or(and(eq(consolidationLinks.aId, a), eq(consolidationLinks.bId, b)), and(eq(consolidationLinks.aId, b), eq(consolidationLinks.bId, a)))));
  return r.rowCount ?? 0;
}

/** The strong keys of an entity (email:, ext:, mailbox:), never name keys. */
export async function strongKeys(tx: Tx, entityId: string): Promise<string[]> {
  return (await tx.select({ k: entityKeys.key }).from(entityKeys).where(and(eq(entityKeys.entityId, entityId), sql`${entityKeys.key} not like 'name:%'`))).map((r) => r.k);
}

/** Remembers "these two are not the same" by their keys (at most 50 pairs), so re-synced or new ids stay apart. */
export async function addPersonVeto(tx: Tx, userId: string, keysA: string[], keysB: string[]): Promise<void> {
  const rows: { userId: string; kind: string; aKey: string; bKey: string }[] = [];
  for (const x of keysA.slice(0, 10)) for (const y of keysB.slice(0, 5)) if (x !== y) { const [a, b] = x < y ? [x, y] : [y, x]; rows.push({ userId, kind: "person", aKey: a, bKey: b }); }
  if (rows.length) await tx.insert(consolidationVetoes).values(rows).onConflictDoNothing();
}

/** Whether a person said two sets of keys are not the same human. */
export async function vetoedKeys(tx: Tx, userId: string, keysA: string[], keysB: string[]): Promise<boolean> {
  if (!keysA.length || !keysB.length) return false;
  const r = await tx.select({ a: consolidationVetoes.aKey }).from(consolidationVetoes).where(and(eq(consolidationVetoes.userId, userId), eq(consolidationVetoes.kind, "person"),
    or(and(inArray(consolidationVetoes.aKey, keysA), inArray(consolidationVetoes.bKey, keysB)), and(inArray(consolidationVetoes.aKey, keysB), inArray(consolidationVetoes.bKey, keysA))))).limit(1);
  return r.length > 0;
}


