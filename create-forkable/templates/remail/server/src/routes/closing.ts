import { Hono } from "hono";
import { and, eq, inArray, isNotNull, or, sql } from "drizzle-orm";
import {
  DONE_REASON, LANES, closing, excludedLabels, localDateOf, localDayWindowUTC, normalizeCategories, schema, sync,
  type Ctx, type Db, type FiledResponse, type FilingSuggestionsResponse, type Lane, type SenderLanesResponse, type SenderRule, type ThreadIdsInput, type ThreadIdsResponse,
} from "@remail/core";
import type { AppEnv } from "../deps.js";
import { badRequest } from "../errors.js";
import { inboxRows, loadMailboxCtx, loadThread, readJson } from "./lib.js";

// Closing the loop: what Remail would file, what it filed, undo for one or all,
// and clearing a lane in one go. Every route answers with the thread ids it
// changed, so the UI can offer Undo for exactly those.

export const closingRoutes = new Hono<AppEnv>();

/** Thread ids from a request body, resolved to db ids inside this mailbox. Unknown ids are a 404. */
async function resolveIds(db: Parameters<typeof loadThread>[0], mailboxId: string, ids: unknown): Promise<string[] | undefined> {
  if (ids === undefined) return undefined;
  if (!Array.isArray(ids) || ids.some((x) => typeof x !== "string")) throw badRequest("threadIds must be a list of thread ids");
  const out: string[] = [];
  for (const id of ids as string[]) out.push((await loadThread(db, mailboxId, id)).id);
  return out;
}

/**
 * "Never file mail from this sender", for the sender of each thread's latest inbound message. Used when an
 * undo (of a filing, or of a suggestion) says `always`. Returns the senders it was stored for. Each sender's
 * threads are re-decided, so their other suggestions go away at once.
 */
export async function neverFileSendersOf(ctx: Ctx, threadDbIds: string[]): Promise<string[]> {
  const senders = new Map<string, string | null>();
  for (const id of threadDbIds) {
    const [m] = await ctx.db.select({ email: schema.messages.fromEmail, name: schema.messages.fromName }).from(schema.messages).where(and(eq(schema.messages.threadId, id), eq(schema.messages.isFromMe, false))).orderBy(sql`${schema.messages.date} desc`).limit(1);
    if (m?.email) senders.set(m.email.toLowerCase(), m.name || null);
  }
  const now = new Date();
  for (const [email, name] of senders) {
    await ctx.db.insert(schema.senders).values({ mailboxId: ctx.mailbox.id, email, name, neverFile: true, neverFileAt: now })
      .onConflictDoUpdate({ target: [schema.senders.mailboxId, schema.senders.email], set: { neverFile: true, neverFileAt: sql`coalesce(${schema.senders.neverFileAt}, ${now})` } });
    await sync.redecide(ctx, { sender: email });
  }
  return [...senders.keys()];
}

closingRoutes.get("/mailboxes/:id/filing/suggestions", async (c) => {
  const { ctx, mailbox, db } = await loadMailboxCtx(c);
  const candidates = await closing.fileCandidates(ctx);
  const ids = candidates.map((x) => x.threadId);
  const body: FilingSuggestionsResponse = { mode: ctx.settings.autoFile, rows: await inboxRows(db, mailbox.id, { threadIds: ids, keepOrder: true }) };
  return c.json(body);
});

// File Remail's suggestions: all of them, or the ones named. Recorded as filed from a suggestion, with the reason.
closingRoutes.post("/mailboxes/:id/filing/file", async (c) => {
  const { ctx, mailbox, db } = await loadMailboxCtx(c);
  const input = await readJson<ThreadIdsInput>(c);
  const filed = await closing.fileSuggestions(ctx, await resolveIds(db, mailbox.id, input.threadIds));
  const body: ThreadIdsResponse = { threadIds: filed };
  return c.json(body);
});

closingRoutes.get("/mailboxes/:id/filed", async (c) => {
  const { ctx, mailbox, db } = await loadMailboxCtx(c);
  const sinceParam = c.req.query("since");
  const since = sinceParam ? new Date(sinceParam) : localDayWindowUTC(localDateOf(ctx.settings.timezone), ctx.settings.timezone).from;
  if (Number.isNaN(since.getTime())) throw badRequest("since must be an ISO date");
  const filed = await closing.filedSince(ctx, since);
  const rows = await inboxRows(db, mailbox.id, { includeDone: true, threadIds: filed.map((f) => f.threadId), keepOrder: true });
  const body: FiledResponse = { since: since.toISOString(), rows };
  return c.json(body);
});

// Undo filing: the threads named, or everything filed since `since` (today by default).
closingRoutes.post("/mailboxes/:id/filed/undo", async (c) => {
  const { ctx, mailbox, db } = await loadMailboxCtx(c);
  const input = await readJson<ThreadIdsInput & { since?: string }>(c);
  let ids = await resolveIds(db, mailbox.id, input.threadIds);
  if (!ids) {
    const since = input.since ? new Date(input.since) : localDayWindowUTC(localDateOf(ctx.settings.timezone), ctx.settings.timezone).from;
    if (Number.isNaN(since.getTime())) throw badRequest("since must be an ISO date");
    ids = (await closing.filedSince(ctx, since)).map((f) => f.threadId);
  }
  const body: ThreadIdsResponse = { threadIds: await closing.undoMany(ctx, ids) };
  if (input.always) await neverFileSendersOf(ctx, body.threadIds);
  for (const id of body.threadIds) ctx.emit({ type: "judged", threadId: id, lane: "other", priority: 0 });
  return c.json(body);
});

// Clear a lane: every thread listed in it (or the listed ones named) is marked done, the same way Done does it.
closingRoutes.post("/mailboxes/:id/lanes/:lane/done", async (c) => {
  const { ctx, mailbox, db } = await loadMailboxCtx(c);
  const lane = c.req.param("lane") as Lane;
  if (!(LANES as readonly string[]).includes(lane)) throw badRequest(`Unknown lane "${lane}"`);
  const input = await readJson<ThreadIdsInput>(c);
  const only = await resolveIds(db, mailbox.id, input.threadIds);
  const off = excludedLabels(normalizeCategories(ctx.settings.mailCategories));
  const listed = await inboxRows(db, mailbox.id, { lane, off });
  // A pinned thread is never swept: it stays until you unpin it or mark it done by itself.
  const ids = listed.filter((r) => !r.pinned && (!only || only.includes(r.threadId))).map((r) => r.threadId);
  const body: ThreadIdsResponse = { threadIds: await closing.doneMany(ctx, ids, { reason: DONE_REASON.you }) };
  for (const id of body.threadIds) ctx.emit({ type: "judged", threadId: id, lane, priority: 0 });
  return c.json(body);
});

// Undo for many threads at once (after clearing a lane).
closingRoutes.post("/mailboxes/:id/threads/undo", async (c) => {
  const { ctx, mailbox, db } = await loadMailboxCtx(c);
  const input = await readJson<ThreadIdsInput>(c);
  const ids = await resolveIds(db, mailbox.id, input.threadIds);
  if (!ids) throw badRequest("threadIds is required");
  const body: ThreadIdsResponse = { threadIds: await closing.undoMany(ctx, ids) };
  if (input.always) await neverFileSendersOf(ctx, body.threadIds);
  for (const id of body.threadIds) ctx.emit({ type: "judged", threadId: id, lane: "other", priority: 0 });
  return c.json(body);
});

// ---- Sender rules: "always in <lane>" and "never file" for a sender ------------------
// One list. A sender can carry one rule of each kind. /sender-lanes is the older name for the same routes and
// still answers its lane list (`overrides`); /sender-rules is the same thing under the name it has grown into.

type SenderRow = typeof schema.senders.$inferSelect;

/** How many stored threads hold mail from each of these senders: how many threads a rule applies to. */
async function threadCounts(db: Db, mailboxId: string, emails: string[]): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  if (emails.length === 0) return out;
  const rows = await db
    .select({ email: sql<string>`lower(${schema.messages.fromEmail})`, n: sql<number>`count(distinct ${schema.messages.threadId})::int` })
    .from(schema.messages)
    .where(and(eq(schema.messages.mailboxId, mailboxId), inArray(sql`lower(${schema.messages.fromEmail})`, emails.map((e) => e.toLowerCase()))))
    .groupBy(sql`lower(${schema.messages.fromEmail})`);
  for (const r of rows) out.set(r.email, Number(r.n));
  return out;
}

function rulesOf(r: SenderRow, count: number): SenderRule[] {
  const out: SenderRule[] = [];
  if (r.laneOverride) out.push({ kind: "lane", email: r.email, name: r.name, lane: r.laneOverride, createdAt: r.laneOverrideAt ? r.laneOverrideAt.toISOString() : null, threadCount: count });
  if (r.neverFile) out.push({ kind: "neverFile", email: r.email, name: r.name, createdAt: r.neverFileAt ? r.neverFileAt.toISOString() : null, threadCount: count });
  // Unsubscribed through Remail, and still screened out because of it. Let in since, it is no rule any more.
  if (r.unsubscribedAt && r.status === "screened_out") out.push({ kind: "unsubscribed", email: r.email, name: r.name, createdAt: r.unsubscribedAt.toISOString(), threadCount: count });
  return out;
}

/** Every sender rule of the mailbox, newest first (a rule with no date last). */
async function senderRules(db: Db, mailboxId: string): Promise<SenderRule[]> {
  const rows = await db.select().from(schema.senders).where(and(eq(schema.senders.mailboxId, mailboxId), or(isNotNull(schema.senders.laneOverride), eq(schema.senders.neverFile, true), and(isNotNull(schema.senders.unsubscribedAt), eq(schema.senders.status, "screened_out"))))).orderBy(schema.senders.email);
  const counts = await threadCounts(db, mailboxId, rows.map((r) => r.email));
  return rows.flatMap((r) => rulesOf(r, counts.get(r.email.toLowerCase()) ?? 0)).sort((a, b) => (b.createdAt ?? "").localeCompare(a.createdAt ?? "") || a.email.localeCompare(b.email));
}

const senderEmail = (raw: string): string => {
  const email = decodeURIComponent(raw).trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+$/.test(email)) throw badRequest("That is not an email address");
  return email;
};

for (const base of ["sender-lanes", "sender-rules"] as const) {
  closingRoutes.get(`/mailboxes/:id/${base}`, async (c) => {
    const { mailbox, db } = await loadMailboxCtx(c);
    const rules = await senderRules(db, mailbox.id);
    const body: SenderLanesResponse = { overrides: rules.filter((r) => r.kind === "lane").map((r) => ({ email: r.email, name: r.name, lane: (r as Extract<SenderRule, { kind: "lane" }>).lane })).sort((a, b) => a.email.localeCompare(b.email)), rules };
    return c.json(body);
  });

  // Add or change one rule. `{ lane }` alone is the older lane body and still works.
  closingRoutes.put(`/mailboxes/:id/${base}/:email`, async (c) => {
    const { ctx, mailbox, db } = await loadMailboxCtx(c);
    const email = senderEmail(c.req.param("email"));
    const input = await readJson<{ kind?: string; lane?: Lane }>(c);
    const kind = input.kind ?? (input.lane ? "lane" : undefined);
    const now = new Date();
    if (kind === "lane") {
      const lane = input.lane;
      if (!lane || !(LANES as readonly string[]).includes(lane) || lane === "screener") throw badRequest("lane must be vip, goals, reply or other");
      await db.insert(schema.senders).values({ mailboxId: mailbox.id, email, laneOverride: lane, laneOverrideAt: now })
        .onConflictDoUpdate({ target: [schema.senders.mailboxId, schema.senders.email], set: { laneOverride: lane, laneOverrideAt: now } });
    } else if (kind === "neverFile") {
      await db.insert(schema.senders).values({ mailboxId: mailbox.id, email, neverFile: true, neverFileAt: now })
        .onConflictDoUpdate({ target: [schema.senders.mailboxId, schema.senders.email], set: { neverFile: true, neverFileAt: sql`coalesce(${schema.senders.neverFileAt}, ${now})` } });
    } else if (kind === "unsubscribed") {
      throw badRequest("An unsubscribed rule is made by unsubscribing from one of the sender's threads, not here");
    } else {
      throw badRequest('kind must be "lane" (with a lane) or "neverFile"');
    }
    // Only this sender's threads can land or be filed differently.
    await sync.redecide(ctx, { sender: email });
    const rule = (await senderRules(db, mailbox.id)).find((r) => r.email === email && r.kind === kind)!;
    // The older route answers the older shape too: { email, name, lane } is a subset of a lane rule.
    return c.json(rule);
  });

  // Remove one rule. /sender-lanes removes the lane rule, as it always did; /sender-rules needs ?kind=.
  closingRoutes.delete(`/mailboxes/:id/${base}/:email`, async (c) => {
    const { ctx, mailbox, db } = await loadMailboxCtx(c);
    const email = senderEmail(c.req.param("email"));
    const kind = c.req.query("kind") ?? (base === "sender-lanes" ? "lane" : undefined);
    if (kind !== "lane" && kind !== "neverFile" && kind !== "unsubscribed") throw badRequest('kind must be "lane", "neverFile" or "unsubscribed"');
    // Removing "unsubscribed" lets the sender back in: no longer screened out, their threads sorted as before.
    // It only undoes Remail's side; it does not subscribe the user again with the sender.
    const cleared = kind === "lane" ? { laneOverride: null, laneOverrideAt: null } : kind === "neverFile" ? { neverFile: false, neverFileAt: null } : { unsubscribedAt: null, status: "let_in" as const };
    await db.update(schema.senders).set(cleared).where(and(eq(schema.senders.mailboxId, mailbox.id), eq(schema.senders.email, email), ...(kind === "unsubscribed" ? [isNotNull(schema.senders.unsubscribedAt)] : [])));
    // The sender's threads go back to what the rules say.
    await sync.redecide(ctx, { sender: email });
    return c.body(null, 204);
  });
}
