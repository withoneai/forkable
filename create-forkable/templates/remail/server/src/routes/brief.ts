import { Hono } from "hono";
import { and, desc, eq, gt, or, isNull, sql } from "drizzle-orm";
import {
  BRIEF_RESPONSE_DEFAULTS, BriefEmailRefused, askInbox, brief, briefSections, briefTimesOf, emailBriefToSelf, briefSectionCount, nextBriefAt, schema, sortingProgress, storeBrief, todaysMeetings, writer,
  type BriefEmailInput, type BriefEmailResponse, type BriefResponse, type Ctx,
} from "@remail/core";
import type { AppEnv, Deps } from "../deps.js";
import { badRequest, HttpError } from "../errors.js";
import { detectedEngines } from "./engines.js";
import { loadMailboxCtx, readJson } from "./lib.js";

export const briefRoutes = new Hono<AppEnv>();

/** YYYY-MM-DD in the mailbox's timezone (or the server's). */
export function localDate(timezone: string | null, now = new Date()): string {
  try {
    return new Intl.DateTimeFormat("en-CA", { timeZone: timezone ?? undefined, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
  } catch {
    return now.toISOString().slice(0, 10);
  }
}

type BriefRow = typeof schema.briefs.$inferSelect;
async function toApi(ctx: Ctx, b: BriefRow): Promise<BriefResponse> {
  const today = await todaysMeetings(ctx, b.forDate);
  return {
    forDate: b.forDate, generatedAt: b.createdAt.toISOString(), kpis: b.kpis,
    lines: b.lines as BriefResponse["lines"], text: b.text, engine: b.engine, model: b.model,
    today: { meetings: today, invitesWaiting: today.filter((m) => m.needsRsvp).length, conflicts: [] },
    sections: await briefSections(ctx, b.forDate),
    ...BRIEF_RESPONSE_DEFAULTS,
    slot: b.slots[b.slots.length - 1] ?? null,
  };
}

/** "next at 2:00 PM" for the first meeting still ahead, in the user's zone. */
function nextAt(today: { start: string; end: string }[], tz: string | null): string {
  const next = today.find((m) => new Date(m.end).getTime() > Date.now());
  if (!next) return today.length ? "all done for today" : "nothing on the calendar";
  return `next at ${new Date(next.start).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: tz ?? undefined })}`;
}

/** Without a writer the brief is still useful: counts and lines from stored judgments. */
export async function codeOnlyBrief(ctx: Ctx, forDate: string): Promise<BriefResponse> {
  const { db, mailbox } = ctx;
  const open = and(eq(schema.threadState.mailboxId, mailbox.id), eq(schema.threadState.done, false),
    or(isNull(schema.threadState.snoozedUntil), sql`${schema.threadState.snoozedUntil} <= now()`));
  const rows = await db
    .select({ state: schema.threadState, subject: schema.threads.subject, lastMessageAt: schema.threads.lastMessageAt, participants: schema.threads.participants })
    .from(schema.threadState)
    .innerJoin(schema.threads, eq(schema.threads.id, schema.threadState.threadId))
    .where(open)
    .orderBy(desc(schema.threadState.priority), desc(schema.threads.lastMessageAt));
  const since = new Date(Date.now() - 24 * 3600 * 1000);
  const [screened] = await db.select({ n: sql<number>`count(*)::int` }).from(schema.threadState)
    .where(and(eq(schema.threadState.mailboxId, mailbox.id), eq(schema.threadState.lane, "screener"), gt(schema.threadState.updatedAt, since)));
  const goals = await db.select().from(schema.goals).where(eq(schema.goals.mailboxId, mailbox.id));
  const goalTitle = new Map(goals.map((g) => [g.id, g.title]));

  // Money and signatures, and anything pinned, are always in the brief, whatever lane they sit in.
  const sections = await briefSections(ctx, forDate);
  const vips = rows.filter((r) => r.state.lane === "vip");
  const goalMoves = rows.filter((r) => r.state.goalId && r.state.lane === "goals");
  const replies = rows.filter((r) => r.state.needsReply && r.state.ball === "me");
  const followUps = rows.filter((r) => r.state.followUpAt && r.state.followUpAt <= new Date());

  const lines: BriefResponse["lines"] = [];
  for (const p of sections.pinned.slice(0, 5)) lines.push({ when: "Pinned", title: p.subject, detail: p.detail ?? "You pinned this.", tone: "neutral", threadId: p.threadId });
  for (const r of vips.slice(0, 5)) lines.push({ when: "VIP", title: r.subject, detail: r.state.summary ?? r.participants[0]?.name ?? "", tone: "warning", threadId: r.state.threadId });
  for (const r of goalMoves.slice(0, 5)) lines.push({ when: goalTitle.get(r.state.goalId!) ?? "Goal", title: r.subject, detail: r.state.summary ?? "", tone: "positive", threadId: r.state.threadId });
  for (const r of replies.slice(0, 5)) lines.push({ when: "Reply owed", title: r.subject, detail: r.state.ask ?? r.state.summary ?? "", tone: "neutral", threadId: r.state.threadId });
  for (const r of followUps.slice(0, 3)) lines.push({ when: "Follow up", title: r.subject, detail: "You wrote last and nobody answered.", tone: "neutral", threadId: r.state.threadId });
  for (const p of sections.promised.slice(0, 3)) lines.push({ when: "You promised", title: p.subject, detail: p.detail ?? "You said you would come back on this.", tone: "neutral", threadId: p.threadId });
  for (const d of sections.drafts.filter((x) => x.escalated).slice(0, 3)) lines.push({ when: "Draft waiting", title: d.subject, detail: `This draft has waited through ${d.briefAppearances} briefs. Send it, edit it or drop it.`, tone: "warning", threadId: d.threadId });
  const listed = new Set(lines.map((l) => l.threadId));
  for (const m of sections.money.filter((x) => !listed.has(x.threadId))) lines.push({ when: "Money", title: m.subject, detail: m.detail ?? "Money or a signature is involved.", tone: "warning", threadId: m.threadId });

  const today = await todaysMeetings(ctx, forDate);
  return {
    forDate,
    generatedAt: new Date().toISOString(),
    kpis: [
      { label: "Meetings today", value: today.length, hint: nextAt(today, ctx.settings.timezone) },
      { label: "VIPs waiting", value: vips.length, hint: "Threads in the VIP lane" },
      { label: "Goal moves", value: goalMoves.length, hint: "Threads that move a goal" },
      { label: "Replies owed", value: replies.length, hint: "The ball is with you" },
      // A section's count is what it lists plus what it holds beyond its five (briefSectionCount).
      { label: "Money or signature", value: briefSectionCount(sections, "money"), hint: "Still owed, unsigned or waiting on you" },
      { label: "Pinned", value: briefSectionCount(sections, "pinned"), hint: "Kept until you unpin or finish them" },
      { label: "You promised", value: briefSectionCount(sections, "promised"), hint: "Still open" },
      { label: "Drafts ready", value: sections.draftsReady, hint: `${briefSectionCount(sections, "drafts")} waiting more than a day` },
      { label: "Screened out", value: Number(screened?.n ?? 0), hint: "First-time senders held back in the last day" },
    ],
    lines,
    text: "",
    engine: "none",
    model: "none",
    today: { meetings: today, invitesWaiting: today.filter((m) => m.needsRsvp).length, conflicts: [] },
    sections,
    ...BRIEF_RESPONSE_DEFAULTS,
  };
}

/** A brief with nothing written in it: the shell every status that is not "ready" answers with, plus the live sections and calendar. */
async function unwritten(ctx: Ctx, forDate: string): Promise<BriefResponse> {
  const today = await todaysMeetings(ctx, forDate);
  return {
    forDate, generatedAt: new Date().toISOString(), kpis: [], lines: [], text: "", engine: "none", model: "none",
    today: { meetings: today, invitesWaiting: today.filter((m) => m.needsRsvp).length, conflicts: [] },
    sections: await briefSections(ctx, forDate),
    ...BRIEF_RESPONSE_DEFAULTS,
  };
}

/**
 * Writes the brief for a day now and stores it: with the writer when there is
 * one, from counts alone otherwise. `slots` are the brief times this run
 * covers, recorded so none of them runs twice. Called by the scheduler at the
 * brief time and by GET /brief?refresh=1.
 */
export async function writeBrief(deps: Pick<Deps, "env" | "oneConnect">, ctx: Ctx, forDate: string, slot: string, slots: string[] = [slot]): Promise<BriefResponse> {
  const w = await writer.pickWriter(ctx, await detectedEngines(deps, ctx.user.id)).catch(() => null);
  let res: BriefResponse;
  if (w) res = await brief.build(ctx, w, forDate, { force: true, slot, slots });
  else {
    res = { ...(await codeOnlyBrief(ctx, forDate)), slot };
    await storeBrief(ctx, res, slots);
  }
  return res;
}

/** True while the first import or the first judging pass is still running: a brief written now would count nothing. */
async function sorting(ctx: Ctx): Promise<{ on: boolean; progress: { judged: number; total: number } }> {
  const p = await sortingProgress(ctx);
  const importing = ctx.mailbox.source === "live" ? !ctx.mailbox.syncState?.initialImportDone : ctx.mailbox.lastSyncAt === null;
  return { on: p.pending > 0 || importing, progress: { judged: p.judged, total: p.total } };
}

briefRoutes.get("/mailboxes/:id/brief", async (c) => {
  const { ctx, mailbox, db } = await loadMailboxCtx(c);
  const dateParam = c.req.query("date");
  if (dateParam && !/^\d{4}-\d{2}-\d{2}$/.test(dateParam)) throw badRequest("date must be YYYY-MM-DD");
  const today = localDate(ctx.settings.timezone);
  const forDate = dateParam ?? today;
  const refresh = c.req.query("refresh") === "1";
  const nextAt = forDate >= today ? nextBriefAt(briefTimesOf(ctx.settings), ctx.settings.timezone).toISOString() : null;

  const [cached] = await db.select().from(schema.briefs).where(and(eq(schema.briefs.mailboxId, mailbox.id), eq(schema.briefs.forDate, forDate))).limit(1);
  const state = forDate === today ? await sorting(ctx) : { on: false, progress: { judged: 0, total: 0 } };

  // A brief waits until nothing is waiting to be judged: written earlier, it would show zeros.
  if (state.on && (!cached || refresh)) {
    const shell = cached ? await toApi(ctx, cached) : await unwritten(ctx, forDate);
    return c.json({ ...shell, status: "sorting", progress: state.progress, nextAt } satisfies BriefResponse);
  }
  if (cached && !refresh) return c.json({ ...(await toApi(ctx, cached)), nextAt } satisfies BriefResponse);
  // The user asked for a fresh one, and nothing is waiting: write it now.
  if (refresh) return c.json({ ...(await writeBrief(c.get("deps"), ctx, forDate, "manual")), nextAt } satisfies BriefResponse);
  // Nothing written for the day yet. The scheduler writes it at the brief time, not the first reader.
  return c.json({ ...(await unwritten(ctx, forDate)), status: "scheduled", nextAt } satisfies BriefResponse);
});

// The brief by email: to the mailbox's own address, and nowhere else. The scheduler sends it when
// settings.notify.emailBrief is on; this route sends the day's brief once more because the user asked.
briefRoutes.post("/mailboxes/:id/brief/email", async (c) => {
  const { ctx, mailbox, db } = await loadMailboxCtx(c);
  const input = await readJson<BriefEmailInput>(c);
  if (input.date !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(input.date)) throw badRequest("date must be YYYY-MM-DD");
  const forDate = input.date ?? localDate(ctx.settings.timezone);
  const [cached] = await db.select().from(schema.briefs).where(and(eq(schema.briefs.mailboxId, mailbox.id), eq(schema.briefs.forDate, forDate))).limit(1);
  if (!cached) throw new HttpError(409, "no_brief", "There is no brief for that day yet.");
  try {
    const sent = await emailBriefToSelf(ctx, await toApi(ctx, cached), input.to);
    return c.json({ sent: true, to: sent.to, forDate, messageId: sent.messageId } satisfies BriefEmailResponse);
  } catch (e) {
    if (e instanceof BriefEmailRefused) throw new HttpError(403, e.code, e.message);
    throw e;
  }
});

briefRoutes.post("/mailboxes/:id/ask", async (c) => {
  const { ctx } = await loadMailboxCtx(c);
  const { q } = await readJson<{ q?: string }>(c);
  if (!q || !q.trim()) throw badRequest("Ask something");
  const w = await writer.pickWriter(ctx, await detectedEngines(c.get("deps"), ctx.user.id)).catch(() => null);
  if (!w) throw new HttpError(503, "no_writer", "No writer is available. Pick an engine in Settings.");
  return c.json(await askInbox(ctx, w, q.trim()));
});
