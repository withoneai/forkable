// The doubtful band of a meeting's story, checked by Jev (audit D round 3): mail that shares two or
// more of a meeting's people but no word of its title is "probably" prep or a follow-up. A rule cannot
// decide it, so Jev is asked once per pair, in the background (the scheduler's workers), never on a
// request; the answer is kept and reused while the two titles read the same. Until it answers, the
// story says "probably"; a yes reads "checked", a no leaves the mail out.
//
// Answers are kept in rerank_scores under the query "relation:<meetingId>" (score 1 yes, 0 no), the
// same per-user, per-item, hash-checked store the reranker uses, so no new table is needed.

import { and, eq, inArray } from "drizzle-orm";
import type { CallCtx, EngineCtx } from "../ctx.js";
import { rerankScores, users } from "../db/schema.js";
import { JEV_ACTION } from "../classify/jev.js";
import { one } from "../one.js";
import { canonicalJson, sha16 } from "../profile/hash.js";

export interface RelationAsk {
  meetingId: string; mailId: string; side: "prep" | "follow_up";
  meeting: { title: string; at: string; people: string[] };
  mail: { title: string; at: string; snippet: string; people: string[] };
}

const queue = new Map<string, Map<string, RelationAsk>>();
const queryOf = (meetingId: string) => `relation:${meetingId}`;
export const relationHash = (a: RelationAsk) => sha16(canonicalJson({ m: a.meeting.title, t: a.mail.title, s: a.side }));

/** What Jev already said about these pairs (true yes, false no), while the titles still read the same. */
export async function cachedRelations(ctx: EngineCtx, userId: string, asks: RelationAsk[]): Promise<Map<string, boolean>> {
  const out = new Map<string, boolean>();
  const byMeeting = new Map<string, RelationAsk[]>();
  for (const a of asks) byMeeting.set(a.meetingId, [...(byMeeting.get(a.meetingId) ?? []), a]);
  for (const [m, list] of byMeeting) {
    const rows = await ctx.db.select({ itemId: rerankScores.itemId, hash: rerankScores.contentHash, score: rerankScores.score }).from(rerankScores)
      .where(and(eq(rerankScores.userId, userId), eq(rerankScores.query, queryOf(m)), inArray(rerankScores.itemId, list.map((a) => a.mailId))));
    for (const r of rows) { const a = list.find((x) => x.mailId === r.itemId); if (a && relationHash(a) === r.hash) out.set(r.itemId, r.score > 0); }
  }
  return out;
}

/** Asks to answer later (the story request never waits on Jev). */
export function enqueueRelations(userId: string, asks: RelationAsk[]): void {
  if (!asks.length) return;
  const q = queue.get(userId) ?? new Map<string, RelationAsk>();
  for (const a of asks) q.set(`${a.meetingId}\u0000${a.mailId}`, a);
  queue.set(userId, q);
}

export function pendingRelations(userId: string): number { return queue.get(userId)?.size ?? 0; }

/** The scheduler's workers: ask Jev about up to `limit` waiting pairs in one call, and keep the answers. */
export async function judgeRelations(ctx: EngineCtx, userId: string, limit = 12): Promise<{ asked: number; yes: number }> {
  const q = queue.get(userId);
  if (!q?.size) return { asked: 0, yes: 0 };
  const batch = [...q.values()].slice(0, limit);
  const [u] = await ctx.db.select({ name: users.name, email: users.email, isSample: users.isSample }).from(users).where(eq(users.id, userId));
  const sample = !!u?.isSample;
  const call: CallCtx = { db: ctx.db, userId, actor: "classifier", mode: sample ? "fixture" : "connect", oneConnect: ctx.oneConnect, transport: ctx.transport };
  const pairs = batch.map((a, n) => ({ n, side: a.side === "prep" ? "before the meeting" : "after the meeting", meeting: a.meeting, mail: a.mail }));
  const questions = Object.fromEntries(batch.map((a, n) => [`rel_${n}`, {
    type: "boolean",
    instructions: a.side === "prep" ? `Was \`pairs[${n}].mail\` written to prepare for \`pairs[${n}].meeting\` (the same topic, for that meeting)?` : `Is \`pairs[${n}].mail\` a follow-up to \`pairs[${n}].meeting\` (it continues what was discussed there)?`,
  }]));
  let answers: Record<string, unknown> | undefined;
  try {
    const res = await one.call<{ answers?: Record<string, unknown> }>(call, { ...JEV_ACTION, action: "relate", level: "read", summary: "Check which mail belongs to a meeting", body: { model: (await ctx.settingsFor(userId)).jevModel, state: { me: { name: u?.name, email: u?.email }, pairs }, questions } });
    answers = res.answers;
  } catch {
    // Jev missing from the grant, or down: the pairs stay "probably" and are asked again next time
    return { asked: 0, yes: 0 };
  }
  let yes = 0;
  for (const [n, a] of batch.entries()) {
    const v = answers?.[`rel_${n}`];
    const b = typeof v === "boolean" ? v : v && typeof v === "object" ? (v as Record<string, unknown>).answer === true || (v as Record<string, unknown>).value === true : null;
    q.delete(`${a.meetingId}\u0000${a.mailId}`);
    if (b === null) continue;
    if (b) yes++;
    await ctx.db.insert(rerankScores).values({ userId, query: queryOf(a.meetingId), itemId: a.mailId, contentHash: relationHash(a), score: b ? 1 : 0 })
      .onConflictDoUpdate({ target: [rerankScores.userId, rerankScores.query, rerankScores.itemId], set: { contentHash: relationHash(a), score: b ? 1 : 0, at: new Date() } });
  }
  if (!q.size) queue.delete(userId);
  return { asked: batch.length, yes };
}
