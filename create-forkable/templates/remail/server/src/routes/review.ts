import { Hono } from "hono";
import { and, desc, eq, gt, isNotNull, sql } from "drizzle-orm";
import { DEFAULT_THRESHOLDS, LANES, injectionsResponse, schema, sync, type AccuracyResponse, type Db, type Lane, type ReviewInput, type ReviewResponse, type ReviewResult } from "@remail/core";
import type { AppEnv } from "../deps.js";
import { badRequest } from "../errors.js";
import { inboxRowFor, inboxRows, latestInbound, loadMailboxCtx, loadThread, readJson, threadMessages } from "./lib.js";

export const reviewRoutes = new Hono<AppEnv>();

const REVIEW_LIMIT = 50;
/** How far back the review list looks for threads nobody has checked. */
const REVIEW_WINDOW = 400;

// Check Remail's work. The list: recently sorted threads the user has not reviewed, Check rows first, then a
// spread across the lanes so one busy lane does not crowd out the rest. Threads the user already moved by hand,
// quarantined mail and threads Remail never sorted (found by a search) are left out.
reviewRoutes.get("/mailboxes/:id/review", async (c) => {
  const { mailbox, db } = await loadMailboxCtx(c);
  const rows = await db.execute<{ thread_id: string; lane: Lane; check: boolean }>(sql`
    select ts.thread_id, ts.lane, ts.check
    from ${schema.threadState} ts
    where ts.mailbox_id = ${mailbox.id} and ts.judged_by is not null and ts.manual_lane is null and ts.screen <> 'quarantine'
      and not exists (
        select 1 from ${schema.reviews} r
        where r.thread_id = ts.thread_id
          and r.message_id = (select m.id from ${schema.messages} m where m.thread_id = ts.thread_id and m.is_from_me = false order by m.date desc limit 1))
    order by ts.updated_at desc
    limit ${REVIEW_WINDOW}`).then((r) => r.rows);
  const picked: string[] = rows.filter((r) => r.check).slice(0, REVIEW_LIMIT).map((r) => r.thread_id);
  const byLane = new Map<Lane, string[]>(LANES.map((l) => [l, rows.filter((r) => !r.check && r.lane === l).map((r) => r.thread_id)]));
  while (picked.length < REVIEW_LIMIT) {
    let took = false;
    for (const lane of LANES) {
      const next = byLane.get(lane)!.shift();
      if (next && picked.length < REVIEW_LIMIT) {
        picked.push(next);
        took = true;
      }
    }
    if (!took) break;
  }
  const body: ReviewResponse = { rows: await inboxRows(db, mailbox.id, { includeDone: true, threadIds: picked, keepOrder: true }), remaining: Math.max(0, rows.length - picked.length) };
  return c.json(body);
});

reviewRoutes.post("/mailboxes/:id/review", async (c) => {
  const { ctx, mailbox, db } = await loadMailboxCtx(c);
  const input = await readJson<Partial<ReviewInput> & { lane?: unknown }>(c);
  if (!input.threadId || typeof input.threadId !== "string") throw badRequest("threadId is required");
  if (input.verdict !== "agree" && input.verdict !== "wrong") throw badRequest("verdict must be agree or wrong");
  const thread = await loadThread(db, mailbox.id, input.threadId);
  const [state] = await db.select().from(schema.threadState).where(eq(schema.threadState.threadId, thread.id)).limit(1);
  const latest = latestInbound(await threadMessages(db, thread.id));
  if (!state || !latest) throw badRequest("This thread has not been sorted yet");
  let corrected: Lane | null = null;
  if (input.verdict === "wrong") {
    const lane = input.lane as Lane;
    if (!(LANES as readonly string[]).includes(lane) || lane === "screener") throw badRequest("lane must be vip, goals, reply or other");
    if (lane === state.lane) throw badRequest("That is the lane Remail chose. Send agree instead.");
    corrected = lane;
  }
  const values = { mailboxId: mailbox.id, threadId: thread.id, messageId: latest.id, lane: state.lane, verdict: corrected ? ("corrected" as const) : ("agree" as const), correctedLane: corrected, check: state.check };
  await db.insert(schema.reviews).values(values).onConflictDoUpdate({ target: [schema.reviews.threadId, schema.reviews.messageId], set: { verdict: values.verdict, correctedLane: corrected, createdAt: new Date() } });
  if (corrected) {
    // A correction is also a sticky move: the thread goes to the right lane and the rules never move it back.
    await db.update(schema.threadState).set({ manualLane: corrected, updatedAt: new Date() }).where(eq(schema.threadState.threadId, thread.id));
    await sync.redecide(ctx, { threadIds: [thread.id] });
  }
  const body: ReviewResult = { row: await inboxRowFor(db, mailbox.id, thread.id), accuracy: await accuracy(db, mailbox.id, null) };
  return c.json(body);
});

const rate = (agreed: number, reviewed: number) => (reviewed ? Math.round((agreed / reviewed) * 1000) / 1000 : null);

/** Agreement overall and per lane, and the manual moves since `since` (default: the latest review). */
export async function accuracy(db: Db, mailboxId: string, since: Date | null): Promise<AccuracyResponse> {
  const rows = await db
    .select({ lane: schema.reviews.lane, verdict: schema.reviews.verdict, n: sql<number>`count(*)::int` })
    .from(schema.reviews)
    .where(eq(schema.reviews.mailboxId, mailboxId))
    .groupBy(schema.reviews.lane, schema.reviews.verdict);
  const lanes = Object.fromEntries(LANES.map((l) => [l, { reviewed: 0, agreed: 0, agreement: null as number | null }])) as AccuracyResponse["lanes"];
  for (const r of rows) {
    const lane = lanes[r.lane];
    if (!lane) continue;
    lane.reviewed += Number(r.n);
    if (r.verdict === "agree") lane.agreed += Number(r.n);
  }
  for (const l of LANES) lanes[l].agreement = rate(lanes[l].agreed, lanes[l].reviewed);
  const reviewed = LANES.reduce((n, l) => n + lanes[l].reviewed, 0);
  const agreed = LANES.reduce((n, l) => n + lanes[l].agreed, 0);
  let from = since;
  if (!from) {
    const [last] = await db.select({ at: schema.reviews.createdAt }).from(schema.reviews).where(eq(schema.reviews.mailboxId, mailboxId)).orderBy(desc(schema.reviews.createdAt)).limit(1);
    from = last?.at ?? null;
  }
  const [moves] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(schema.threadState)
    .where(and(eq(schema.threadState.mailboxId, mailboxId), isNotNull(schema.threadState.manualLane), isNotNull(schema.threadState.manualLaneAt), from ? gt(schema.threadState.manualLaneAt, from) : undefined));
  return { reviewed, agreed, agreement: rate(agreed, reviewed), lanes, manualMoves: Number(moves?.n ?? 0), since: from ? from.toISOString() : null };
}

reviewRoutes.get("/mailboxes/:id/accuracy", async (c) => {
  const { mailbox, db } = await loadMailboxCtx(c);
  const q = c.req.query("since");
  const since = q ? new Date(q) : null;
  if (since && !Number.isFinite(since.getTime())) throw badRequest("since must be a date");
  return c.json(await accuracy(db, mailbox.id, since));
});

// The recorded injection suite, replayed through today's screen with this mailbox's lines. No recording, no numbers.
reviewRoutes.get("/mailboxes/:id/accuracy/injections", async (c) => {
  const { ctx } = await loadMailboxCtx(c);
  return c.json(injectionsResponse(ctx.env.ROOT, { ...DEFAULT_THRESHOLDS, ...(ctx.settings.thresholds ?? {}) }));
});
