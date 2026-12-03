import type { Context } from "hono";
import { and, asc, desc, eq, gt, inArray, isNull, ne, or, sql } from "drizzle-orm";
import {
  LANES, JEV_HOLD_MS, handedOffSql, rowHandoffs, moneyStillOpen, shortGoalTitle, excludedLabels, normalizeCategories, schema, unsubscribableThreads,
  type MailHealth,
  type ApiAttachment, type ApiDraft, type ApiMailbox, type Ctx, type Db, type InboxRow, type Lane, type Mail, type MailboxRow, type SettingsRow, type ThreadRecord, type UserRow, type VipTier,
} from "@remail/core";
import { ROOT } from "../config.js";
import { buildCtx, loadSettings } from "../ctx.js";
import type { AppEnv } from "../deps.js";
import { notFound } from "../errors.js";
import { currentUser } from "../session.js";

type MessageRow = typeof schema.messages.$inferSelect;
type ThreadRow = typeof schema.threads.$inferSelect;
type StateRow = typeof schema.threadState.$inferSelect;
type DraftRow = typeof schema.drafts.$inferSelect;

export const emptyCounts = (): Record<Lane, number> => ({ vip: 0, goals: 0, reply: 0, other: 0, screener: 0 });

/**
 * A thread shows when it has an inbound message in a tab the user reads, or
 * no inbound message at all (only your own). `off` is the labels of the tabs
 * that are off (excludedLabels); empty means every thread shows.
 */
export function inReadTabsSql(off: string[]) {
  if (off.length === 0) return undefined;
  const arr = sql`array[${sql.join(off.map((l) => sql`${l}`), sql`, `)}]::text[]`;
  return sql`(exists (select 1 from ${schema.messages} m where m.thread_id = ${schema.threadState.threadId} and m.is_from_me = false and not (m.label_ids ?| ${arr}))
    or not exists (select 1 from ${schema.messages} m where m.thread_id = ${schema.threadState.threadId} and m.is_from_me = false))`;
}

export async function laneCounts(db: Db, mailboxId: string, off: string[] = []): Promise<Record<Lane, number>> {
  const rows = await db
    .select({ lane: schema.threadState.lane, n: sql<number>`count(*)::int` })
    .from(schema.threadState)
    .where(and(
      eq(schema.threadState.mailboxId, mailboxId),
      eq(schema.threadState.done, false),
      or(isNull(schema.threadState.snoozedUntil), sql`${schema.threadState.snoozedUntil} <= now()`),
      inReadTabsSql(off),
      // Handed off to Remail and still being worked: in With Remail, in no lane.
      sql`not ${handedOffSql(schema.threadState.threadId)}`,
    ))
    .groupBy(schema.threadState.lane);
  const counts = emptyCounts();
  for (const r of rows) if ((LANES as readonly string[]).includes(r.lane)) counts[r.lane] = Number(r.n);
  return counts;
}

const STALE_MS = 2 * 3600_000;

/** Sync freshness, Jev's state and the last reconcile, for the inbox banner and Settings. */
export async function mailHealth(db: Db, mailbox: MailboxRow, settings: SettingsRow, judging: number): Promise<MailHealth> {
  const categories = normalizeCategories(settings.mailCategories);
  const off = excludedLabels(categories);
  const st = mailbox.syncState ?? {};
  const since = st.jevDownSince ? new Date(st.jevDownSince) : null;
  let hiddenByTabs = 0;
  if (off.length) {
    const [r] = await db
      .select({ n: sql<number>`count(*)::int` })
      .from(schema.threadState)
      .where(and(eq(schema.threadState.mailboxId, mailbox.id), eq(schema.threadState.done, false), sql`not ${inReadTabsSql(off)}`));
    hiddenByTabs = Number(r?.n ?? 0);
  }
  return {
    lastSyncAt: mailbox.lastSyncAt ? mailbox.lastSyncAt.toISOString() : null,
    stale: mailbox.source === "live" && mailbox.status === "active" && (!mailbox.lastSyncAt || Date.now() - mailbox.lastSyncAt.getTime() > STALE_MS),
    jevDownSince: since ? since.toISOString() : null,
    jevFallback: since !== null && Date.now() - since.getTime() >= JEV_HOLD_MS,
    held: since ? judging : 0,
    reconcile: st.reconcile ?? null,
    categories,
    hiddenByTabs,
    backfill: st.backfill ?? null,
  };
}

export async function toApiMailbox(db: Db, m: MailboxRow, settings?: SettingsRow): Promise<ApiMailbox> {
  const s = settings ?? (await loadSettings({ db }, m.id));
  return {
    id: m.id,
    source: m.source,
    mode: m.mode,
    label: m.label,
    address: m.address,
    status: m.status,
    lastSyncAt: m.lastSyncAt ? m.lastSyncAt.toISOString() : null,
    onboarded: s.onboarded,
    counts: await laneCounts(db, m.id, excludedLabels(normalizeCategories(s.mailCategories))),
    mailProvider: m.mailProvider,
    calendarProvider: m.calendarProvider,
  };
}

/** The mailbox in the URL, owned by the current user, with a ready Ctx. 404 otherwise. */
export async function loadMailboxCtx(c: Context<AppEnv>): Promise<{ ctx: Ctx; mailbox: MailboxRow; user: UserRow; db: Db }> {
  const deps = c.get("deps");
  const user = await currentUser(c, { create: false });
  if (!user) throw notFound("Mailbox");
  const id = c.req.param("id");
  if (!id) throw notFound("Mailbox");
  const [mailbox] = await deps.db.select().from(schema.mailboxes).where(and(eq(schema.mailboxes.id, id), eq(schema.mailboxes.userId, user.id))).limit(1);
  if (!mailbox) throw notFound("Mailbox");
  const ctx = await buildCtx(deps, mailbox, user);
  return { ctx, mailbox, user, db: deps.db };
}

export function toMail(m: MessageRow): Mail {
  return {
    id: m.gmailId,
    threadId: m.threadId,
    from: { name: m.fromName, email: m.fromEmail },
    to: m.to,
    cc: m.cc,
    date: m.date.toISOString(),
    subject: m.subject,
    body: m.body,
    rawBody: m.rawBody ?? undefined,
    hiddenText: m.hiddenText,
    snippet: m.snippet,
    labelIds: m.labelIds,
    isFromMe: m.isFromMe,
    messageIdHeader: m.messageIdHeader ?? undefined,
    ...(m.attachments?.length ? { attachments: m.attachments } : {}),
  };
}

/** A stored attachment as the browser sees it: the provider's id stays on the server, the URL is the download route. */
export function toApiAttachments(m: Pick<MessageRow, "id" | "mailboxId" | "attachments">): ApiAttachment[] {
  return (m.attachments ?? []).map((a) => ({ id: a.id, filename: a.filename, mimeType: a.mimeType, size: a.size, url: `/api/v1/mailboxes/${m.mailboxId}/messages/${encodeURIComponent(m.id)}/attachments/${a.id}` }));
}

export function toThreadRecord(t: ThreadRow, msgs: MessageRow[]): ThreadRecord {
  return {
    id: t.gmailId,
    subject: t.subject,
    snippet: t.snippet,
    lastMessageAt: t.lastMessageAt.toISOString(),
    messageCount: t.messageCount,
    participants: t.participants,
    messages: msgs.map(toMail),
  };
}

export function toApiDraft(d: DraftRow): ApiDraft {
  return {
    id: d.id,
    to: d.to,
    subject: d.subject,
    body: d.body,
    engine: d.engine,
    model: d.model,
    status: d.status,
    validator: d.validator ?? null,
    updatedAt: d.updatedAt.toISOString(),
    stale: d.stale,
    staleMessageId: d.staleMessageId,
    briefAppearances: d.briefAppearances,
    options: d.options ?? null,
    shown: d.shown,
    cc: d.cc ?? [],
    bcc: d.bcc ?? [],
  };
}

/** Messages of a thread, oldest first. */
export async function threadMessages(db: Db, threadId: string): Promise<MessageRow[]> {
  return db.select().from(schema.messages).where(eq(schema.messages.threadId, threadId)).orderBy(schema.messages.date, schema.messages.id);
}

export function latestInbound(msgs: MessageRow[]): MessageRow | null {
  for (let i = msgs.length - 1; i >= 0; i--) if (!msgs[i]!.isFromMe) return msgs[i]!;
  return msgs[msgs.length - 1] ?? null;
}

export interface InboxFilter {
  lane?: Lane; includeDone?: boolean; threadIds?: string[]; limit?: number;
  /** excludedLabels() of the tabs that are off. */
  off?: string[];
  /** Keep the order of `threadIds` instead of sorting by priority (the Filed list is newest filed first). */
  keepOrder?: boolean;
}

/** Rows for the inbox list: thread_state joined with its thread, latest message, goal, vip and draft flag. */
export async function inboxRows(db: Db, mailboxId: string, filter: InboxFilter = {}): Promise<InboxRow[]> {
  const conds = [eq(schema.threadState.mailboxId, mailboxId)];
  if (filter.lane) conds.push(eq(schema.threadState.lane, filter.lane));
  if (!filter.includeDone) {
    conds.push(eq(schema.threadState.done, false));
    conds.push(or(isNull(schema.threadState.snoozedUntil), sql`${schema.threadState.snoozedUntil} <= now()`)!);
    // A thread Remail is working on (handed off) is in With Remail, not in a lane.
    conds.push(sql`not ${handedOffSql(schema.threadState.threadId)}`);
  }
  if (filter.off?.length) conds.push(inReadTabsSql(filter.off)!);
  if (filter.threadIds) {
    if (filter.threadIds.length === 0) return [];
    conds.push(inArray(schema.threadState.threadId, filter.threadIds));
  }
  // Your order (core `compareRank`, docs/ORDER.md): a pinned thread first, then in the Goals lane your goal
  // order above any score, then priority, then your goal order as the tie-break, then the newest message.
  const goalPos = sql`coalesce(${schema.goals.position}, 2147483647)`;
  const order = filter.lane === "goals"
    ? [desc(schema.threadState.pinned), asc(goalPos), desc(schema.threadState.priority), desc(schema.threads.lastMessageAt)]
    : [desc(schema.threadState.pinned), desc(schema.threadState.priority), asc(goalPos), desc(schema.threads.lastMessageAt)];
  let q = db
    .select({ state: schema.threadState, thread: schema.threads })
    .from(schema.threadState)
    .innerJoin(schema.threads, eq(schema.threads.id, schema.threadState.threadId))
    .leftJoin(schema.goals, eq(schema.goals.id, schema.threadState.goalId))
    .where(and(...conds))
    .orderBy(...order)
    .$dynamic();
  if (filter.limit) q = q.limit(filter.limit);
  const rows = await q;
  if (rows.length === 0) return [];

  const threadIds = rows.map((r) => r.thread.id);
  // With auto-filing off Remail suggests nothing, so a row says nothing about what it would file.
  const [mode] = await db.select({ autoFile: schema.settings.autoFile, thresholds: schema.settings.thresholds }).from(schema.settings).where(eq(schema.settings.mailboxId, mailboxId)).limit(1);
  const filingOff = mode?.autoFile === "off";
  const [msgs, goalRows, vipRows, draftRows, inviteRows, handoffRows] = await Promise.all([
    db.select().from(schema.messages).where(inArray(schema.messages.threadId, threadIds)).orderBy(desc(schema.messages.date)),
    db.select().from(schema.goals).where(eq(schema.goals.mailboxId, mailboxId)),
    db.select().from(schema.vips).where(eq(schema.vips.mailboxId, mailboxId)),
    db.select({ threadId: schema.drafts.threadId, status: schema.drafts.status, stale: schema.drafts.stale }).from(schema.drafts)
      .where(and(inArray(schema.drafts.threadId, threadIds), ne(schema.drafts.status, "discarded"))),
    db.select({ threadId: schema.eventThreads.threadId, eventId: schema.eventThreads.eventId, status: schema.events.status, myResponse: schema.events.myResponse })
      .from(schema.eventThreads)
      .innerJoin(schema.events, eq(schema.events.id, schema.eventThreads.eventId))
      .where(inArray(schema.eventThreads.threadId, threadIds)),
    rowHandoffs(db, threadIds),
  ]);
  // The row shows the other party: the latest inbound message, or the latest one when Dana wrote every message.
  const latest = new Map<string, MessageRow>();
  const anyLatest = new Map<string, MessageRow>();
  for (const m of msgs) {
    if (!anyLatest.has(m.threadId)) anyLatest.set(m.threadId, m);
    if (!m.isFromMe && !latest.has(m.threadId)) latest.set(m.threadId, m);
  }
  for (const [id, m] of anyLatest) if (!latest.has(id)) latest.set(id, m);
  const goals = new Map(goalRows.map((g) => [g.id, g]));
  const vips = new Map(vipRows.map((v) => [v.id, v]));
  const withFiles = new Set(msgs.filter((m) => (m.attachments ?? []).length > 0).map((m) => m.threadId));
  const withDraft = new Set(draftRows.map((d) => d.threadId));
  const withStale = new Set(draftRows.filter((d) => d.stale && d.status !== "sent").map((d) => d.threadId));
  const invites = new Map(inviteRows.map((r) => [r.threadId, { eventId: r.eventId, state: (r.status === "cancelled" ? "cancelled" : r.myResponse === "needsAction" ? "pending" : "answered") as "pending" | "answered" | "moved" | "cancelled" }]));
  // Which rows the list can offer Unsubscribe on: the thread view's own rule, for the whole list in two queries.
  const canUnsubscribe = await unsubscribableThreads(db, mailboxId, ROOT, mode?.thresholds, rows.map(({ state, thread }) => ({ threadId: thread.id, kind: state.kind, screen: state.screen, latest: latest.get(thread.id) ?? null })));

  const out = rows.map(({ state, thread }) => toInboxRow(state, thread, latest.get(thread.id) ?? null, {
    goal: state.goalId ? goals.get(state.goalId) ?? null : null,
    vip: state.vipId ? vips.get(state.vipId) ?? null : null,
    hasDraft: withDraft.has(thread.id),
    draftStale: withStale.has(thread.id),
    invite: invites.get(thread.id) ?? null,
    filingOff,
    hasAttachments: withFiles.has(thread.id),
    canUnsubscribe: canUnsubscribe.has(thread.id),
    handoff: handoffRows.get(thread.id) ?? null,
  }));
  if (filter.keepOrder && filter.threadIds) {
    const at = new Map(filter.threadIds.map((id, i) => [id, i]));
    out.sort((a, b) => (at.get(a.threadId) ?? 0) - (at.get(b.threadId) ?? 0));
  }
  return out;
}

export function toInboxRow(
  state: StateRow,
  thread: ThreadRow,
  latest: MessageRow | null,
  extra: { goal: { id: string; title: string; shortTitle?: string | null; position?: number } | null; vip: { id: string; name: string; tier: VipTier } | null; hasDraft: boolean; draftStale?: boolean; invite?: InboxRow["invite"]; filingOff?: boolean; hasAttachments?: boolean; canUnsubscribe?: boolean; handoff?: InboxRow["handoff"] },
): InboxRow {
  const from = latest ? { name: latest.fromName, email: latest.fromEmail } : (thread.participants[0] ?? { name: "", email: "" });
  return {
    threadId: thread.id,
    lane: state.lane,
    subject: thread.subject,
    snippet: thread.snippet,
    from,
    lastMessageAt: thread.lastMessageAt.toISOString(),
    messageCount: thread.messageCount,
    priority: state.priority,
    confidence: state.confidence,
    check: state.check,
    checkReason: state.checkReason,
    goal: extra.goal ? { id: extra.goal.id, title: extra.goal.title, shortTitle: shortGoalTitle(extra.goal.title, extra.goal.shortTitle), ...(typeof extra.goal.position === "number" ? { position: extra.goal.position } : {}) } : null,
    vip: extra.vip ? { id: extra.vip.id, name: extra.vip.name, tier: extra.vip.tier } : null,
    kind: state.kind,
    needsReply: state.needsReply,
    urgency: state.urgency,
    summary: state.summary,
    hasDraft: extra.hasDraft,
    screen: state.screen,
    snoozedUntil: state.snoozedUntil ? state.snoozedUntil.toISOString() : null,
    replyLater: state.replyLater,
    unread: !!latest && latest.labelIds.includes("UNREAD"),
    invite: extra.invite ?? null,
    followUpDue: state.followUpAt !== null && state.followUpAt.getTime() <= Date.now(),
    money: state.money,
    moneyOpen: moneyStillOpen(state),
    threadPhase: state.threadPhase,
    done: state.done,
    doneReason: state.done ? state.doneReason : null,
    doneAt: state.done && state.doneAt ? state.doneAt.toISOString() : null,
    autoFile: state.done || extra.filingOff ? null : (state.matterClose ?? state.autoFile),
    fileHold: state.done || extra.filingOff || !state.matterClose ? null : state.matterHold,
    filedBy: state.done ? state.filedBy : null,
    filedAt: state.done && state.filedAt ? state.filedAt.toISOString() : null,
    keepOpen: Boolean(state.keepOpenMessageId && latest && !latest.isFromMe && state.keepOpenMessageId === latest.id),
    archived: state.archivedAt !== null,
    pinned: state.pinned,
    manualLane: state.manualLane,
    promised: state.promised && !state.done,
    draftStale: Boolean(extra.draftStale),
    hasAttachments: Boolean(extra.hasAttachments),
    canUnsubscribe: Boolean(extra.canUnsubscribe),
    handoff: extra.handoff ?? null,
  };
}

/** One inbox row by thread id (done and snoozed included), or 404. */
export async function inboxRowFor(db: Db, mailboxId: string, threadId: string): Promise<InboxRow> {
  const [row] = await inboxRows(db, mailboxId, { includeDone: true, threadIds: [threadId] });
  if (!row) throw notFound("Thread");
  return row;
}

/** The thread in the URL, scoped to the mailbox. */
export async function loadThread(db: Db, mailboxId: string, threadId: string): Promise<ThreadRow> {
  // Accept the db key (`${mailboxId}:${gmailId}`) or the bare Gmail-side id.
  const [t] = await db
    .select()
    .from(schema.threads)
    .where(and(eq(schema.threads.mailboxId, mailboxId), or(eq(schema.threads.id, threadId), eq(schema.threads.id, `${mailboxId}:${threadId}`), eq(schema.threads.gmailId, threadId))))
    .limit(1);
  if (!t) throw notFound("Thread");
  return t;
}

export const sevenDaysAgo = () => new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);

/** thread_state rows per goal or vip whose thread moved in the last 7 days. */
export async function matched7d(db: Db, mailboxId: string, column: "goalId" | "vipId"): Promise<Map<string, number>> {
  const col = column === "goalId" ? schema.threadState.goalId : schema.threadState.vipId;
  const rows = await db
    .select({ id: col, n: sql<number>`count(*)::int` })
    .from(schema.threadState)
    .innerJoin(schema.threads, eq(schema.threads.id, schema.threadState.threadId))
    .where(and(eq(schema.threadState.mailboxId, mailboxId), gt(schema.threads.lastMessageAt, sevenDaysAgo())))
    .groupBy(col);
  const m = new Map<string, number>();
  for (const r of rows) if (r.id) m.set(r.id, Number(r.n));
  return m;
}

export async function readJson<T>(c: Context<AppEnv>): Promise<T> {
  const text = await c.req.text();
  if (!text.trim()) return {} as T;
  return JSON.parse(text) as T;
}

/**
 * Who each thread is with: the last sender who is not the user (their name, else their address), falling back
 * to another participant when the user wrote every message. Keyed by thread id.
 */
export async function otherPartyOf(db: Db, mailboxId: string, threadIds: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (threadIds.length === 0) return out;
  const [mailbox] = await db.select({ address: schema.mailboxes.address }).from(schema.mailboxes).where(eq(schema.mailboxes.id, mailboxId)).limit(1);
  const me = (mailbox?.address ?? "").toLowerCase();
  const msgs = await db
    .select({ threadId: schema.messages.threadId, fromName: schema.messages.fromName, fromEmail: schema.messages.fromEmail, isFromMe: schema.messages.isFromMe })
    .from(schema.messages)
    .where(inArray(schema.messages.threadId, threadIds))
    .orderBy(desc(schema.messages.date));
  for (const m of msgs) {
    if (out.has(m.threadId) || m.isFromMe || (me !== "" && m.fromEmail.toLowerCase() === me)) continue;
    out.set(m.threadId, m.fromName || m.fromEmail);
  }
  const missing = threadIds.filter((id) => !out.has(id));
  if (missing.length) {
    const rows = await db.select({ id: schema.threads.id, participants: schema.threads.participants }).from(schema.threads).where(inArray(schema.threads.id, missing));
    for (const r of rows) {
      const p = r.participants.find((x) => x.email && x.email.toLowerCase() !== me);
      out.set(r.id, p ? p.name || p.email : "");
    }
  }
  return out;
}

/** The most of a message's HTML Remail keeps (messages.html). The reader is handed exactly the kept string. */
export const MAIL_HTML_MAX = 400_000;
export const keptHtml = (h: string) => (h.length > MAIL_HTML_MAX ? h.slice(0, MAIL_HTML_MAX) : h);

/**
 * The HTML the reader shows for a stored message: its kept text/html part, or for the sample a raw body that is HTML.
 * The thread HTML route and the image route both read through this, so they number pictures in the same document.
 */
export function storedHtml(mailbox: { source: string }, m: { html: string | null; rawBody: string | null }): string | null {
  if (m.html) return m.html;
  if (mailbox.source === "sample" && m.rawBody && /^\s*<(html|!doctype|body|div|p)/i.test(m.rawBody)) return m.rawBody;
  return null;
}
