import { and, desc, eq, gte, inArray, isNotNull, isNull, lte, or, sql } from "drizzle-orm";
import { FOLDER_INBOX_LABEL, excludedLabels, normalizeCategories } from "./categories.js";
import { BlockedByGrant, type Ctx } from "./contract.js";
import { drafts as draftsTable, mailboxes as mailboxesTable, messages as messagesTable, senders as sendersTable, threadState as threadStateTable, threads as threadsTable, vips as vipsTable } from "./db/schema.js";
import { EVENT_ENDED_REASON, STALE_PUBLIC_KEY, isStalePublicKey, matterCloseReason, matterHold, matterOf, sameMatter, sameSender, type MatterRole } from "./matters.js";
import { isOwnAutoReply } from "./autoreply.js";
import { isOwnMessage } from "./facts.js";
import { loadPolicy } from "./policy.js";
import { LANE_LABEL_PREFIX } from "./providers/gmail/mail.js";
import { getMailProvider } from "./providers/registry.js";
import { addDays, dbId, isTeamAddress, mapLimit, sync, upsertThread } from "./sync.js";
import { MAIL_PROVIDERS } from "./types.js";
import { liveHandoffSql } from "./handoff.js";

// Closing the loop in the mailbox. Done archives for real, a reply sent from
// anywhere closes the thread, a thread archived in the mail app closes here,
// and Remail may file what INBOX.md's Filing section allows. Nothing here is
// silent: every automatic close records who did it (`filed_by`) and why
// (`done_reason`, in words), every mailbox write is a ledger row that says
// the same, and Undo puts the thread back and keeps it from being filed again.

type StateRow = typeof threadStateTable.$inferSelect;

export const DONE_LABEL = `${LANE_LABEL_PREFIX}Done`;

/** Why a thread is done, in the words the UI shows. */
export const DONE_REASON = {
  you: "Marked done",
  sent: "Sent by you",
  replied: "You replied",
} as const;

/** "Archived in Gmail": the thread left the inbox in the mail app itself. */
export function mirrorReason(labels: string[], providerLabel: string): string {
  if (labels.includes("TRASH")) return `Deleted in ${providerLabel}`;
  if (labels.includes("SPAM")) return `Marked as spam in ${providerLabel}`;
  return `Archived in ${providerLabel}`;
}
/** The thread no longer exists in the mailbox at all: its read answers "not found". */
export const DELETED_FOR_GOOD_REASON = "Deleted in your mailbox";
const isMirrorReason = (reason: string | null) => Boolean(reason && /^(Archived|Deleted|Marked as spam) in /.test(reason));

const debug = (line: string) => {
  if (process.env.REMAIL_DEBUG) console.error(line);
};
const emit = (ctx: Ctx, ev: Parameters<Ctx["emit"]>[0]) => {
  try {
    ctx.emit(ev);
  } catch {
    // a closed stream never fails the work
  }
};

async function threadOf(ctx: Ctx, threadDbId: string): Promise<{ state: StateRow; gmailId: string } | null> {
  const [row] = await ctx.db
    .select({ state: threadStateTable, gmailId: threadsTable.gmailId })
    .from(threadStateTable)
    .innerJoin(threadsTable, eq(threadsTable.id, threadStateTable.threadId))
    .where(and(eq(threadStateTable.threadId, threadDbId), eq(threadStateTable.mailboxId, ctx.mailbox.id)))
    .limit(1);
  return row ?? null;
}

/** The newest message someone else wrote on the thread, as a db id. */
export async function latestInboundId(ctx: Ctx, threadDbId: string): Promise<string | null> {
  const [m] = await ctx.db
    .select({ id: messagesTable.id })
    .from(messagesTable)
    .where(and(eq(messagesTable.threadId, threadDbId), eq(messagesTable.isFromMe, false)))
    .orderBy(desc(messagesTable.date))
    .limit(1);
  return m?.id ?? null;
}

/** A provider move gives a message a new id (Outlook). Keep our rows pointing at the message. */
async function applyMoved(ctx: Ctx, moved: { from: string; to: string }[] | undefined): Promise<void> {
  for (const m of moved ?? []) {
    await ctx.db.update(messagesTable).set({ gmailId: m.to }).where(eq(messagesTable.id, dbId(ctx.mailbox.id, m.from)));
  }
}

/**
 * Takes a done thread out of the inbox, per settings. With `archiveOnDone`
 * (the default) the provider archives it: on Gmail one modify call removes
 * INBOX and UNREAD and adds the Remail/Done label when labels are on. Without
 * it, only the label is added, as before. A refusal is on the ledger and
 * never undoes the user's Done; only a lost grant is rethrown.
 */
async function archiveInMailbox(ctx: Ctx, threadDbId: string, gmailId: string, why: string): Promise<boolean> {
  const live = ctx.mailbox.source === "live";
  const labels = live && ctx.settings.applyLabels;
  if (!ctx.settings.archiveOnDone && !labels) return false;
  const mail = getMailProvider(ctx.mailbox.mailProvider);
  try {
    const add = labels ? [await mail.ensureLabel(ctx, DONE_LABEL)] : [];
    if (!ctx.settings.archiveOnDone) {
      await mail.modifyThreadLabels(ctx, gmailId, add, []);
      return false;
    }
    const res = await mail.archiveThread(ctx, gmailId, { add, why });
    // Nothing left the inbox (Outlook: nothing was in the Inbox folder, or the folders could not be learned):
    // the thread is closed in Remail only, and Undo has nothing to put back.
    if (res.archived === false) return false;
    await applyMoved(ctx, res.moved);
    // Our copy of the labels follows, so the row stops reading as unread and the mirror sees what the mailbox has.
    await ctx.db.execute(sql`
      update ${messagesTable} set label_ids = coalesce((select jsonb_agg(l) from jsonb_array_elements_text(label_ids) l where l not in ('INBOX', 'UNREAD', ${FOLDER_INBOX_LABEL})), '[]'::jsonb)
      where thread_id = ${threadDbId}`);
    // What Remail moved, by the ids the messages have now, so Undo moves back exactly these.
    await ctx.db.update(threadStateTable).set({ archivedAt: new Date(), archivedMessageIds: res.moved ? res.moved.map((m) => m.to) : null }).where(eq(threadStateTable.threadId, threadDbId));
    return true;
  } catch (e) {
    if ((e as { code?: string }).code === "reconnect_required") throw e;
    if (!(e instanceof BlockedByGrant)) debug(`archive ${gmailId}: ${String((e as Error).message ?? e)}`);
    return false;
  }
}

/** Puts a thread Remail archived (or one archived in the mail app) back in the inbox. */
async function unarchiveInMailbox(ctx: Ctx, threadDbId: string, gmailId: string, why: string): Promise<void> {
  const labels = ctx.mailbox.source === "live" && ctx.settings.applyLabels;
  const mail = getMailProvider(ctx.mailbox.mailProvider);
  try {
    const remove = labels ? [await mail.ensureLabel(ctx, DONE_LABEL)] : [];
    // Only what Remail moved goes back (Outlook). Gmail's call is thread-wide and has no such list.
    const [st] = await ctx.db.select({ only: threadStateTable.archivedMessageIds }).from(threadStateTable).where(eq(threadStateTable.threadId, threadDbId)).limit(1);
    const res = await mail.unarchiveThread(ctx, gmailId, { remove, why, ...(st?.only ? { only: st.only } : {}) });
    await applyMoved(ctx, res.moved);
    if (res.moved) {
      // Outlook: the messages that went back are in the Inbox again; the rest of the conversation is where it was.
      if (res.moved.length) await ctx.db.execute(sql`
        update ${messagesTable} set label_ids = label_ids || ${JSON.stringify([FOLDER_INBOX_LABEL])}::jsonb
        where thread_id = ${threadDbId} and gmail_id in (${sql.join(res.moved.map((m) => sql`${m.to}`), sql`, `)}) and not (label_ids @> ${JSON.stringify([FOLDER_INBOX_LABEL])}::jsonb)`);
    }
    await ctx.db.execute(sql`
      update ${messagesTable} set label_ids = label_ids || '["INBOX"]'::jsonb
      where thread_id = ${threadDbId} and is_from_me = false and not (label_ids @> '["INBOX"]'::jsonb)`);
    await ctx.db.update(threadStateTable).set({ archivedAt: null, archivedMessageIds: null, mirrorCheckedAt: new Date() }).where(eq(threadStateTable.threadId, threadDbId));
  } catch (e) {
    if ((e as { code?: string }).code === "reconnect_required") throw e;
    if (!(e instanceof BlockedByGrant)) debug(`unarchive ${gmailId}: ${String((e as Error).message ?? e)}`);
  }
}

export interface DoneOptions {
  /** Why, in words. Shown on the row and in the Filed list. */
  reason: string;
  /** Who filed it, when it was not the user pressing Done: "remail" (auto-filing on) or "suggestion" (the user accepted Remail's suggestion). */
  filedBy?: "remail" | "suggestion" | null;
  /** False closes the thread in Remail only (a reply sent elsewhere, a thread already archived in the mail app). */
  archive?: boolean;
  /** The user cleared a lane: many rows at once, none of them looked at one by one. Checked for unseen mail like a filing. */
  sweep?: boolean;
  /** The user named this thread when accepting a suggestion: a close its matter suggests but Remail holds back (`matter_hold`) may be filed too. */
  named?: boolean;
}

/**
 * Reads the thread from the mailbox as it is now and stores what is there. Archiving is thread-wide (Gmail's
 * modify call takes every message out of the inbox), so a message that arrived after the last sync would be
 * archived without ever being seen. `changed`: something is on the thread that Remail had not stored.
 * Null when the thread could not be read.
 */
async function readBeforeArchive(ctx: Ctx, threadDbId: string, gmailId: string): Promise<{ changed: boolean; newInbound: number } | null> {
  let fresh;
  try {
    fresh = await getMailProvider(ctx.mailbox.mailProvider).getThread(ctx, gmailId);
  } catch (e) {
    if ((e as { code?: string }).code === "reconnect_required") throw e;
    if (!(e instanceof BlockedByGrant)) debug(`read ${gmailId} before archiving: ${String((e as Error).message ?? e)}`);
    return null;
  }
  if (!fresh || fresh.messages.length === 0) return null;
  const r = await upsertThread(ctx, fresh);
  // A reply the user sent from elsewhere that the sync had not seen: the thread closes on that, as it would at the next sync.
  if (r.newFromMe) await closeIfReplied(ctx, threadDbId);
  return { changed: r.newMessages > 0, newInbound: r.newInbound };
}

/** True when Done (or a filing) will take the thread out of the inbox in a real mailbox. */
const archivesForReal = (ctx: Ctx, o: DoneOptions) => o.archive !== false && ctx.mailbox.source === "live" && ctx.settings.archiveOnDone;

/**
 * Marks a thread done, records who and why, and archives it in the mailbox the way the settings say.
 *
 * Unseen mail is never archived away. Before an automatic archive (Remail's filing, a suggestion the user
 * accepted, a lane cleared in one go) the thread is read once; when it holds a message Remail had not stored,
 * the message is imported, nothing is filed, and the judge decides at the next pass. When the read fails the
 * thread is not filed either. The user's own Done on one thread is done as asked, and then the thread is
 * read once: an inbound message Remail had not stored is imported, the thread reopens and goes back in the
 * inbox, so that message is seen. One extra read per thread, and only when the mailbox is really written to.
 */
export async function markDone(ctx: Ctx, threadDbId: string, o: DoneOptions): Promise<boolean> {
  const row = await threadOf(ctx, threadDbId);
  if (!row) return false;
  const automatic = Boolean(o.filedBy) || Boolean(o.sweep);
  if (automatic && archivesForReal(ctx, o)) {
    if (o.filedBy) {
      // No read for a thread that stopped being a candidate since the list was made.
      const [still] = await ctx.db.select({ id: threadStateTable.threadId }).from(threadStateTable).where(and(eq(threadStateTable.threadId, threadDbId), o.named ? or(candidateWhere(ctx), heldWhere(ctx)) : candidateWhere(ctx))).limit(1);
      if (!still) return false;
    }
    const seen = await readBeforeArchive(ctx, threadDbId, row.gmailId);
    if (!seen || seen.changed) return false;
  }
  const now = new Date();
  // A filing (Remail's, or a suggestion the user accepted) acts on a list made a moment ago. The write itself
  // checks that the thread is still a candidate, so a pin, a move, a snooze or an Undo that landed meanwhile holds it.
  const written = await ctx.db
    .update(threadStateTable)
    .set({ done: true, doneReason: o.reason, doneAt: now, filedBy: o.filedBy ?? null, filedAt: o.filedBy ? now : null, updatedAt: now })
    .where(o.filedBy ? and(eq(threadStateTable.threadId, threadDbId), o.named ? or(candidateWhere(ctx), heldWhere(ctx)) : candidateWhere(ctx)) : eq(threadStateTable.threadId, threadDbId))
    .returning({ id: threadStateTable.threadId });
  if (written.length === 0) return false;
  if (o.archive !== false) {
    const why = o.filedBy === "remail" ? `filed by Remail (${o.reason})` : o.filedBy === "suggestion" ? `you filed Remail's suggestion (${o.reason})` : "marked done by you";
    const archived = await archiveInMailbox(ctx, threadDbId, row.gmailId, why);
    if (archived && !automatic && archivesForReal(ctx, o)) {
      // Your own Done: archived as asked. Whatever arrived since the last sync went out of the inbox with it,
      // so it is imported now, and the thread comes back (here and in the inbox) so that you see it.
      const seen = await readBeforeArchive(ctx, threadDbId, row.gmailId).catch((e) => {
        if ((e as { code?: string }).code === "reconnect_required") throw e;
        return null;
      });
      if (seen && seen.newInbound > 0) {
        await ctx.db.update(threadStateTable).set({ done: false, doneReason: null, doneAt: null, filedBy: null, filedAt: null, updatedAt: new Date() }).where(eq(threadStateTable.threadId, threadDbId));
        await unarchiveInMailbox(ctx, threadDbId, row.gmailId, "a message arrived that you had not seen");
        emit(ctx, { type: "health" });
      }
    }
  }
  return true;
}

/**
 * Reopens a thread: not done, not snoozed, back in the inbox when Remail (or
 * the user, in the mail app) had archived it. The latest inbound message is
 * remembered, so neither auto-filing nor the archive mirror closes the thread
 * again until someone writes on it.
 */
export async function undo(ctx: Ctx, threadDbId: string): Promise<boolean> {
  const row = await threadOf(ctx, threadDbId);
  if (!row) return false;
  const st = row.state;
  const keep = await latestInboundId(ctx, threadDbId);
  await ctx.db
    .update(threadStateTable)
    .set({ done: false, doneReason: null, doneAt: null, snoozedUntil: null, filedBy: null, filedAt: null, autoFile: null, matterClose: null, matterHold: null, keepOpenMessageId: keep ?? st.keepOpenMessageId, updatedAt: new Date() })
    .where(eq(threadStateTable.threadId, threadDbId));
  const who = st.filedBy ? "you undid Remail's filing" : "you reopened it";
  if (st.archivedAt || (st.done && isMirrorReason(st.doneReason) && !/^(Deleted|Marked as spam)/.test(st.doneReason ?? ""))) {
    await unarchiveInMailbox(ctx, threadDbId, row.gmailId, who);
  } else if (st.done && !isMirrorReason(st.doneReason) && ctx.mailbox.source === "live" && ctx.settings.applyLabels && st.doneReason !== DONE_REASON.replied && st.doneReason !== DONE_REASON.sent) {
    // Done without archiving only added the label; take it off again.
    const mail = getMailProvider(ctx.mailbox.mailProvider);
    try {
      await mail.modifyThreadLabels(ctx, row.gmailId, [], [await mail.ensureLabel(ctx, DONE_LABEL)]);
    } catch (e) {
      if ((e as { code?: string }).code === "reconnect_required") throw e;
    }
  }
  return true;
}

/** Undo for many threads; returns the ids that were reopened. */
export async function undoMany(ctx: Ctx, threadDbIds: string[]): Promise<string[]> {
  const out: string[] = [];
  await mapLimit([...new Set(threadDbIds)], 3, async (id) => {
    if (await undo(ctx, id)) out.push(id);
  });
  return threadDbIds.filter((id) => out.includes(id));
}

/**
 * Done for many threads (a lane cleared in one go); returns the ids that were closed. The user did not look at
 * each row, so each thread is checked for unseen mail like a filing: one that changed is left open and is not
 * in the answer.
 */
export async function doneMany(ctx: Ctx, threadDbIds: string[], o: DoneOptions): Promise<string[]> {
  const out: string[] = [];
  await mapLimit([...new Set(threadDbIds)], 3, async (id) => {
    if (await markDone(ctx, id, { ...o, sweep: true })) out.push(id);
  });
  return threadDbIds.filter((id) => out.includes(id));
}

// ---- auto-filing -------------------------------------------------------------------

/** How many threads one filing pass (Remail's, or the user's "file" on suggestions) files. Each costs one read and one write; the rest wait for the next pass. */
export const FILE_PASS_LIMIT = 25;

/**
 * True for a thread the inbox shows: it has an inbound message in a tab the user reads (or none at all). A
 * thread whose tab was turned off is hidden, so Remail never files it either: that would archive mail the user
 * cannot see in Remail. The same rule as the inbox rows.
 */
function inTabsRead(ctx: Ctx) {
  const off = excludedLabels(normalizeCategories(ctx.settings.mailCategories));
  if (off.length === 0) return undefined;
  const arr = sql`array[${sql.join(off.map((l) => sql`${l}`), sql`, `)}]::text[]`;
  return sql`(exists (select 1 from ${messagesTable} m where m.thread_id = ${threadStateTable.threadId} and m.is_from_me = false and not (m.label_ids ?| ${arr}))
    or not exists (select 1 from ${messagesTable} m where m.thread_id = ${threadStateTable.threadId} and m.is_from_me = false))`;
}

/**
 * Open threads Remail may file: a filing rule matched and no guard holds it
 * back (`auto_file`), or its matter closed it (`matter_close`: a receipt
 * arrived, everyone signed, the event ended) and nothing holds that close
 * back (`matter_hold`). The user's own marks (a pin, a manual move, reply
 * later, snooze) keep a thread out of both.
 */
function candidateWhere(ctx: Ctx) {
  return and(
    eq(threadStateTable.mailboxId, ctx.mailbox.id),
    inTabsRead(ctx),
    or(isNotNull(threadStateTable.autoFile), and(isNotNull(threadStateTable.matterClose), isNull(threadStateTable.matterHold))),
    eq(threadStateTable.done, false),
    eq(threadStateTable.pinned, false),
    isNull(threadStateTable.manualLane),
    eq(threadStateTable.replyLater, false),
    eq(threadStateTable.screen, "pass"),
    or(isNull(threadStateTable.snoozedUntil), lte(threadStateTable.snoozedUntil, new Date())),
    // A thread handed off to Remail, or just back from one, is never filed (docs/HANDOFF.md).
    sql`not ${liveHandoffSql(threadStateTable.threadId)}`,
  );
}

/**
 * Open threads whose matter would close them, but a guard that always wins stands in the way (`matter_hold`).
 * Remail never files these. They are suggestions in every mode, and only the user naming one files it. A pin
 * and a manual move do not take a thread out of this list: they are why it is on it.
 */
function heldWhere(ctx: Ctx) {
  return and(
    eq(threadStateTable.mailboxId, ctx.mailbox.id),
    inTabsRead(ctx),
    isNotNull(threadStateTable.matterClose),
    isNotNull(threadStateTable.matterHold),
    eq(threadStateTable.done, false),
    eq(threadStateTable.replyLater, false),
    eq(threadStateTable.screen, "pass"),
    or(isNull(threadStateTable.snoozedUntil), lte(threadStateTable.snoozedUntil, new Date())),
    sql`not ${liveHandoffSql(threadStateTable.threadId)}`,
  );
}

/**
 * What Remail suggests filing right now, newest first: `{ threadId (db id), reason, hold }`. `hold` is null for a
 * thread Remail would file itself with auto-filing on, and says why not for one it only ever suggests. Empty when
 * auto-filing is off.
 */
export async function fileCandidates(ctx: Ctx): Promise<{ threadId: string; reason: string; hold: string | null }[]> {
  if (ctx.settings.autoFile === "off") return [];
  const rows = await ctx.db
    .select({ threadId: threadStateTable.threadId, reason: threadStateTable.autoFile, matter: threadStateTable.matterClose, hold: threadStateTable.matterHold })
    .from(threadStateTable)
    .innerJoin(threadsTable, eq(threadsTable.id, threadStateTable.threadId))
    .where(or(candidateWhere(ctx), heldWhere(ctx)))
    .orderBy(desc(threadsTable.lastMessageAt));
  // The matter's reason says more than a rule's ("Paid: the payment receipt for this arrived"), so it wins.
  // A filing rule that matched makes the thread a plain candidate whatever its matter's hold says.
  return rows.map((r) => ({ threadId: r.threadId, reason: (r.matter ?? r.reason)!, hold: r.matter && !r.reason ? r.hold : null }));
}

// ---- matters: related threads close together -----------------------------------------

/** A closer older than this closes nothing: the matter was settled long ago and whatever is open now is something new. */
const MATTER_CLOSER_DAYS = 90;

/**
 * Works out which open threads their matter has closed, and writes the
 * reason on `thread_state.matter_close` (clearing it where it no longer
 * holds). It files nothing itself: the threads become filing candidates, so
 * `suggest` lists them and `on` files them, recorded and undoable like any
 * other filing. Three cases:
 *
 * - payment received: a thread whose latest message is a receipt closes the
 *   open threads of the same matter that are older than it;
 * - document completed: a "completed" or "signed by all parties" notice
 *   closes the open request and reminder threads for that document;
 * - an invitation whose event has ended.
 *
 * This is the one way a money thread is closed without the user: by its own
 * matter's receipt or completed notice, sent by the thread's own sender. The
 * guards INBOX.md says always win still do (`matterHold`): a reply owed, a
 * team sender, urgent today or sooner, a pin, a manual move, a Check row, and
 * for a money thread a closer from any other sender. Such a thread gets the
 * reason on `matter_close` and why Remail will not act on `matter_hold`: a
 * suggestion in every mode, never an action. Reply later, snooze, quarantine
 * and a thread the user reopened keep a thread out altogether.
 */
export async function matterPass(ctx: Ctx): Promise<{ marked: string[] }> {
  const mailboxId = ctx.mailbox.id;
  if (ctx.settings.autoFile === "off") {
    await ctx.db.update(threadStateTable).set({ matterClose: null, matterHold: null }).where(and(eq(threadStateTable.mailboxId, mailboxId), isNotNull(threadStateTable.matterClose)));
    return { marked: [] };
  }
  await backfillMatters(ctx);
  const targets = new Map<string, { reason: string; hold: string | null }>();
  const closers = await ctx.db
    .select({ threadId: threadStateTable.threadId, key: threadStateTable.matterKey, stem: threadStateTable.matterStem, doc: threadStateTable.matterDoc, role: threadStateTable.matterRole, subject: threadsTable.subject, lastMessageAt: threadsTable.lastMessageAt })
    .from(threadStateTable)
    .innerJoin(threadsTable, eq(threadsTable.id, threadStateTable.threadId))
    .where(and(
      eq(threadStateTable.mailboxId, mailboxId),
      inArray(threadStateTable.matterRole, ["paid", "completed"]),
      eq(threadStateTable.screen, "pass"),
      isNotNull(threadStateTable.matterKey),
      gte(threadsTable.lastMessageAt, new Date(Date.now() - MATTER_CLOSER_DAYS * 864e5)),
    ))
    .orderBy(desc(threadsTable.lastMessageAt));
  // What takes a thread out altogether. The guards that only hold it (a pin, a move, Check, a reply owed, …) are read below.
  const open = and(
    eq(threadStateTable.mailboxId, mailboxId),
    eq(threadStateTable.done, false),
    eq(threadStateTable.replyLater, false),
    eq(threadStateTable.screen, "pass"),
    or(isNull(threadStateTable.snoozedUntil), lte(threadStateTable.snoozedUntil, new Date())),
  );
  /** The user reopened this thread and nobody has written since: it stays open. */
  const kept = async (threadId: string, keepOpen: string | null) => keepOpen !== null && keepOpen === (await latestInboundId(ctx, threadId));
  /** Who wrote the newest message from someone else on a thread. */
  const senderOf = async (threadId: string): Promise<{ email: string; name: string }> => {
    const [m] = await ctx.db.select({ email: messagesTable.fromEmail, name: messagesTable.fromName }).from(messagesTable).where(and(eq(messagesTable.threadId, threadId), eq(messagesTable.isFromMe, false))).orderBy(desc(messagesTable.date)).limit(1);
    return m ?? { email: "", name: "" };
  };
  /** Senders the user asked Remail never to file. */
  const keepers = new Set((await ctx.db.select({ email: sendersTable.email }).from(sendersTable).where(and(eq(sendersTable.mailboxId, mailboxId), eq(sendersTable.neverFile, true)))).map((r) => r.email.toLowerCase()));
  const guardCols = { needsReply: threadStateTable.needsReply, urgency: threadStateTable.urgency, pinned: threadStateTable.pinned, manualLane: threadStateTable.manualLane, check: threadStateTable.check, money: threadStateTable.money };
  for (const c of closers) {
    if (isStalePublicKey(c.key!)) continue; // keyed by a public mail host, not a sender: re-keyed by the backfill first
    const siblings = await ctx.db
      .select({ threadId: threadStateTable.threadId, key: threadStateTable.matterKey, stem: threadStateTable.matterStem, doc: threadStateTable.matterDoc, keepOpen: threadStateTable.keepOpenMessageId, ...guardCols })
      .from(threadStateTable)
      .innerJoin(threadsTable, eq(threadsTable.id, threadStateTable.threadId))
      .where(and(
        open,
        sql`${threadStateTable.threadId} <> ${c.threadId}`,
        // Another receipt or completed notice is not something to close.
        sql`${threadStateTable.matterRole} is distinct from 'paid' and ${threadStateTable.matterRole} is distinct from 'completed'`,
        sql`${threadsTable.lastMessageAt} < ${c.lastMessageAt}`,
        c.stem ? or(eq(threadStateTable.matterKey, c.key!), eq(threadStateTable.matterStem, c.stem)) : eq(threadStateTable.matterKey, c.key!),
      ));
    if (siblings.length === 0) continue;
    const closerFrom = await senderOf(c.threadId);
    for (const s of siblings) {
      if (targets.has(s.threadId)) continue;
      if (!sameMatter({ key: c.key!, stem: c.stem, doc: c.doc }, { key: s.key ?? "", stem: s.stem, doc: s.doc })) continue;
      if (await kept(s.threadId, s.keepOpen)) continue;
      const from = await senderOf(s.threadId);
      const role = c.role as "paid" | "completed";
      const hold = matterHold({ needsReply: s.needsReply, team: isTeamAddress(ctx, from.email), urgency: s.urgency, pinned: s.pinned, manualLane: s.manualLane !== null, check: s.check, money: s.money, sameSender: sameSender(closerFrom, from), senderNeverFile: keepers.has(from.email.toLowerCase()), role });
      targets.set(s.threadId, { reason: matterCloseReason(role, c.subject), hold });
    }
  }
  // An invitation whose event is over. An invite is never about money; one that is flagged stays for the user.
  const ended = await ctx.db
    .select({ threadId: threadStateTable.threadId, keepOpen: threadStateTable.keepOpenMessageId, ...guardCols })
    .from(threadStateTable)
    .where(and(
      open,
      eq(threadStateTable.money, false),
      sql`exists (select 1 from event_threads et where et.thread_id = ${threadStateTable.threadId})`,
      sql`not exists (select 1 from event_threads et join events e on e.id = et.event_id where et.thread_id = ${threadStateTable.threadId} and e."end" >= now())`,
    ));
  for (const e of ended) {
    if (targets.has(e.threadId) || (await kept(e.threadId, e.keepOpen))) continue;
    const from = await senderOf(e.threadId);
    const hold = matterHold({ needsReply: e.needsReply, team: isTeamAddress(ctx, from.email), urgency: e.urgency, pinned: e.pinned, manualLane: e.manualLane !== null, check: e.check, money: false, sameSender: true, senderNeverFile: keepers.has(from.email.toLowerCase()), role: "ended" });
    targets.set(e.threadId, { reason: EVENT_ENDED_REASON, hold });
  }

  const current = await ctx.db.select({ threadId: threadStateTable.threadId, reason: threadStateTable.matterClose, hold: threadStateTable.matterHold }).from(threadStateTable).where(and(eq(threadStateTable.mailboxId, mailboxId), isNotNull(threadStateTable.matterClose), eq(threadStateTable.done, false)));
  for (const cur of current) {
    const t = targets.get(cur.threadId);
    if (t?.reason !== cur.reason || (t?.hold ?? null) !== cur.hold) await ctx.db.update(threadStateTable).set({ matterClose: t?.reason ?? null, matterHold: t?.hold ?? null }).where(eq(threadStateTable.threadId, cur.threadId));
  }
  const had = new Set(current.map((c) => c.threadId));
  for (const [threadId, t] of targets) {
    if (!had.has(threadId)) await ctx.db.update(threadStateTable).set({ matterClose: t.reason, matterHold: t.hold }).where(eq(threadStateTable.threadId, threadId));
  }
  return { marked: [...targets.keys()] };
}

/**
 * Threads judged before matters existed get their key from stored mail, a few hundred a pass. No platform call.
 * So do threads keyed by a public mail host alone (before two gmail.com senders were told apart).
 */
async function backfillMatters(ctx: Ctx): Promise<void> {
  const rows = await ctx.db.execute<{ thread_id: string; subject: string; from_email: string | null; body: string | null }>(sql`
    select ts.thread_id, t.subject, m.from_email, m.body
    from ${threadStateTable} ts
    join ${threadsTable} t on t.id = ts.thread_id
    left join lateral (select from_email, body from ${messagesTable} where thread_id = ts.thread_id and is_from_me = false order by date desc limit 1) m on true
    where ts.mailbox_id = ${ctx.mailbox.id} and (ts.matter_key is null or ts.matter_key ~ ${STALE_PUBLIC_KEY})
    limit 300`).then((r) => r.rows);
  for (const r of rows) {
    const m = matterOf({ fromEmail: r.from_email ?? "", subject: r.subject, body: r.body ?? "" });
    await ctx.db.update(threadStateTable).set({ matterKey: m.key, matterStem: m.stem, matterDoc: m.doc, matterRole: m.role }).where(eq(threadStateTable.threadId, r.thread_id));
  }
}

/** The other threads of a thread's matter, newest first, open or closed. */
export async function matterSiblings(ctx: Ctx, threadDbId: string): Promise<{ key: string; role: MatterRole | null; threadIds: string[] } | null> {
  const [st] = await ctx.db.select({ key: threadStateTable.matterKey, stem: threadStateTable.matterStem, doc: threadStateTable.matterDoc, role: threadStateTable.matterRole }).from(threadStateTable).where(and(eq(threadStateTable.threadId, threadDbId), eq(threadStateTable.mailboxId, ctx.mailbox.id))).limit(1);
  if (!st?.key) return null;
  const rows = await ctx.db
    .select({ threadId: threadStateTable.threadId, key: threadStateTable.matterKey, stem: threadStateTable.matterStem, doc: threadStateTable.matterDoc })
    .from(threadStateTable)
    .innerJoin(threadsTable, eq(threadsTable.id, threadStateTable.threadId))
    .where(and(eq(threadStateTable.mailboxId, ctx.mailbox.id), sql`${threadStateTable.threadId} <> ${threadDbId}`, st.stem ? or(eq(threadStateTable.matterKey, st.key), eq(threadStateTable.matterStem, st.stem)) : eq(threadStateTable.matterKey, st.key)))
    .orderBy(desc(threadsTable.lastMessageAt))
    .limit(50);
  const mine = { key: st.key, stem: st.stem, doc: st.doc };
  return { key: st.key, role: st.role, threadIds: rows.filter((r) => sameMatter(mine, { key: r.key ?? "", stem: r.stem, doc: r.doc })).map((r) => r.threadId).slice(0, 20) };
}

/**
 * An invitation gets answered after its email was judged. Re-decide the open
 * invite threads whose event is now answered, so the "already on my calendar"
 * rule can see it. A few per pass, the ones decided longest ago first.
 */
async function refreshAnsweredInvites(ctx: Ctx): Promise<void> {
  const rows = await ctx.db.execute<{ thread_id: string }>(sql`
    select ts.thread_id from ${threadStateTable} ts
    where ts.mailbox_id = ${ctx.mailbox.id} and ts.done = false and ts.auto_file is null and ts.check = false and ts.money = false
      and ts.needs_reply = false and ts.screen = 'pass' and ts.keep_open_message_id is null
      and exists (select 1 from event_threads et join events e on e.id = et.event_id
                  where et.thread_id = ts.thread_id and e.status <> 'cancelled' and e.my_response <> 'needsAction')
    order by ts.updated_at asc limit 10`).then((r) => r.rows);
  if (rows.length) await sync.redecide(ctx, { threadIds: rows.map((r) => r.thread_id) });
}

/**
 * Files what the rules allow, when auto-filing is on. Each thread is marked
 * done with `filed_by = remail` and the reason in words, archived the way Done
 * archives, and listed under "Filed by Remail" until the user says otherwise.
 * In `suggest` and `off` this files nothing.
 */
export async function autoFilePass(ctx: Ctx): Promise<{ filed: string[] }> {
  // Matters first, in suggest mode too: what a receipt or a completed notice closed becomes a candidate.
  await matterPass(ctx).catch((e) => debug(`matters: ${String((e as Error).message ?? e)}`));
  if (ctx.settings.autoFile !== "on") return { filed: [] };
  await refreshAnsweredInvites(ctx).catch((e) => debug(`invite refresh: ${String((e as Error).message ?? e)}`));
  // Never a held suggestion: a guard that always wins stands in its way, and only the user can file it.
  const candidates = (await fileCandidates(ctx)).filter((c) => c.hold === null).slice(0, FILE_PASS_LIMIT);
  const filed: string[] = [];
  await mapLimit(candidates, 3, async (c) => {
    if (await markDone(ctx, c.threadId, { reason: c.reason, filedBy: "remail" })) filed.push(c.threadId);
  });
  if (filed.length) emit(ctx, { type: "filed", threadIds: filed, by: "remail" });
  return { filed };
}

/**
 * Files Remail's suggestions because the user said so: the ones named, or, with no ids, all of them except the
 * held ones (a suggestion Remail would never act on is filed only when the user names it). Only current
 * suggestions are filed.
 */
export async function fileSuggestions(ctx: Ctx, threadDbIds?: string[]): Promise<string[]> {
  const candidates = await fileCandidates(ctx);
  const want = (threadDbIds ? candidates.filter((c) => threadDbIds.includes(c.threadId)) : candidates.filter((c) => c.hold === null)).slice(0, FILE_PASS_LIMIT);
  const filed: string[] = [];
  await mapLimit(want, 3, async (c) => {
    if (await markDone(ctx, c.threadId, { reason: c.reason, filedBy: "suggestion", named: Boolean(threadDbIds) })) filed.push(c.threadId);
  });
  if (filed.length) emit(ctx, { type: "filed", threadIds: filed, by: "suggestion" });
  return want.map((c) => c.threadId).filter((id) => filed.includes(id));
}

/** Threads filed since `since` and still filed, newest first. */
export async function filedSince(ctx: Ctx, since: Date): Promise<{ threadId: string; reason: string; filedBy: "remail" | "suggestion"; filedAt: Date }[]> {
  const rows = await ctx.db
    .select({ threadId: threadStateTable.threadId, reason: threadStateTable.doneReason, filedBy: threadStateTable.filedBy, filedAt: threadStateTable.filedAt })
    .from(threadStateTable)
    .where(and(eq(threadStateTable.mailboxId, ctx.mailbox.id), eq(threadStateTable.done, true), isNotNull(threadStateTable.filedBy), gte(threadStateTable.filedAt, since)))
    .orderBy(desc(threadStateTable.filedAt));
  return rows.map((r) => ({ threadId: r.threadId, reason: r.reason ?? "", filedBy: r.filedBy!, filedAt: r.filedAt! }));
}

// ---- follow-ups a first import brings in ---------------------------------------------

/** A follow-up that was already overdue by more than this many days when the first import ran is recorded as shown, not brought back. */
export const FOLLOW_UP_IMPORT_GRACE_DAYS = 7;

/**
 * True when a follow-up due at `dueAt` was already overdue by more than a
 * week at the moment of the first import (`backfillAt`). A month of old mail
 * holds dozens of threads where the user wrote last long ago; bringing them
 * all back at once would bury the inbox, so they stay closed and count as
 * shown. Follow-ups that come due later are untouched.
 */
export function overdueAtImport(dueAt: Date, backfillAt: string | null | undefined): boolean {
  if (!backfillAt) return false;
  const at = new Date(backfillAt).getTime();
  return Number.isFinite(at) && dueAt.getTime() < at - FOLLOW_UP_IMPORT_GRACE_DAYS * 864e5;
}

/** When the mailbox's first import ran, read fresh (the sync writes it while a run holds an older copy of the row). */
export async function backfillAtOf(ctx: Ctx): Promise<string | null> {
  const [row] = await ctx.db.select({ syncState: mailboxesTable.syncState }).from(mailboxesTable).where(eq(mailboxesTable.id, ctx.mailbox.id)).limit(1);
  return row?.syncState?.backfill?.at ?? null;
}

// ---- reply sent elsewhere ----------------------------------------------------------

/**
 * The user wrote the newest message on a thread (in Remail, in Gmail, on a
 * phone). Nothing is owed any more: an AI draft nobody touched is discarded,
 * a draft the user edited is kept and marked out of date, and the thread
 * closes as "You replied". The follow-up timer brings it back if nobody
 * answers. A pinned thread stays open, and so does one whose follow-up is
 * already due (it is about to be shown with its chip). An automatic reply
 * (a vacation or out-of-office responder) is not a reply: it is skipped, so
 * a thread whose only answer is one stays open with its reply owed.
 */
export async function closeIfReplied(ctx: Ctx, threadDbId: string): Promise<"closed" | "open" | "none"> {
  const recent = await ctx.db
    .select({ id: messagesTable.id, date: messagesTable.date, isFromMe: messagesTable.isFromMe, fromEmail: messagesTable.fromEmail, labelIds: messagesTable.labelIds, subject: messagesTable.subject })
    .from(messagesTable)
    .where(eq(messagesTable.threadId, threadDbId))
    .orderBy(desc(messagesTable.date))
    .limit(8);
  // A vacation responder answers from your account. That is not you replying: the newest message that counts is the one before it.
  const newest = recent.find((m) => !isOwnAutoReply(m));
  // Your address in From is not enough: a message the mailbox received (a spoof, a web form) is not your reply.
  if (!newest || !isOwnMessage(newest, ctx.mailbox)) return "none";
  const row = await threadOf(ctx, threadDbId);
  if (!row) return "none";
  const st = row.state;

  const open = await ctx.db.select().from(draftsTable).where(and(eq(draftsTable.threadId, threadDbId), inArray(draftsTable.status, ["proposed", "edited", "saved"])));
  for (const d of open) {
    if (d.createdAt > newest.date) continue; // written after the reply: it answers something newer
    if (d.status === "proposed") await ctx.db.update(draftsTable).set({ status: "discarded", updatedAt: new Date() }).where(eq(draftsTable.id, d.id));
    else if (!d.stale) await ctx.db.update(draftsTable).set({ stale: true, staleMessageId: newest.id }).where(eq(draftsTable.id, d.id));
  }

  const policy = loadPolicy(ctx.env.ROOT);
  const [vip] = st.vipId ? await ctx.db.select().from(vipsTable).where(eq(vipsTable.id, st.vipId)).limit(1) : [];
  const days = policy.followUp.vipCanOverride && typeof vip?.rules.followUpDays === "number" ? vip.rules.followUpDays : policy.followUp.days;
  const followUpAt = addDays(newest.date, days, policy.followUp.businessDays);
  const due = followUpAt.getTime() <= Date.now();
  // Already overdue by more than a week when the first import ran: closed like any answered thread and
  // recorded as shown, so a month of old mail does not come back as dozens of follow-ups.
  const longOverdue = due && overdueAtImport(followUpAt, await backfillAtOf(ctx));
  // You reopened it after this very exchange: it stays open until someone writes again.
  const kept = st.keepOpenMessageId !== null && st.keepOpenMessageId === (await latestInboundId(ctx, threadDbId));
  const close = !st.done && !st.pinned && (!due || longOverdue) && !kept;
  await ctx.db
    .update(threadStateTable)
    .set({ needsReply: false, autoFile: null, followUpAt, ...(longOverdue ? { followUpShownAt: new Date() } : {}), ...(close ? { done: true, doneReason: DONE_REASON.replied, doneAt: new Date() } : {}) })
    .where(eq(threadStateTable.threadId, threadDbId));
  return close ? "closed" : "open";
}

// ---- archive mirror ----------------------------------------------------------------

/** How many open threads one sync may read from the provider to see whether they left the inbox. */
export const MIRROR_LIMIT = 25;
/** The incremental sync window: an open thread this recent that the inbox query did not list is the strongest sign. */
const MIRROR_WINDOW_MS = 2 * 864e5;
const RECHECK_RECENT_MS = 30 * 60_000;
const RECHECK_OLD_MS = 12 * 3600_000;

/**
 * A thread archived in the mail app is done here too. The inbox query only
 * lists threads still in the inbox, so an open thread it did not list is
 * read once from the provider; when no message carries INBOX any more it is
 * closed as "Archived in Gmail" (in Remail only: the mailbox already agrees).
 * At most `limit` reads a run, recent threads first, each thread at most
 * every 30 minutes (12 hours once it is older than the sync window). A
 * pinned thread, a thread the user reopened, and a thread whose read failed
 * are never closed. One exception to the last: a read that answers "not
 * found" means the thread was deleted for good, and it is closed as
 * "Deleted in your mailbox" so it does not sit open, and get read, for ever.
 */
export async function mirrorArchived(ctx: Ctx, listedGmailIds: string[], opts: { limit?: number } = {}): Promise<{ checked: number; closed: string[] }> {
  const mail = getMailProvider(ctx.mailbox.mailProvider);
  if (ctx.mailbox.source !== "live" || !mail.readsInboxLabel) return { checked: 0, closed: [] };
  const limit = opts.limit ?? MIRROR_LIMIT;
  const off = excludedLabels(normalizeCategories(ctx.settings.mailCategories));
  const listed = new Set(listedGmailIds);
  const now = Date.now();
  const open = await ctx.db
    .select({ threadId: threadStateTable.threadId, gmailId: threadsTable.gmailId, lastMessageAt: threadsTable.lastMessageAt, checkedAt: threadStateTable.mirrorCheckedAt, keepOpen: threadStateTable.keepOpenMessageId })
    .from(threadStateTable)
    .innerJoin(threadsTable, eq(threadsTable.id, threadStateTable.threadId))
    .where(and(
      eq(threadStateTable.mailboxId, ctx.mailbox.id),
      eq(threadStateTable.done, false),
      eq(threadStateTable.pinned, false),
      // Remail still believes it is in the inbox, in a tab the user reads (a thread from a tab that is off is
      // never listed by the query, and never shown either).
      sql`exists (select 1 from ${messagesTable} m where m.thread_id = ${threadStateTable.threadId} and m.is_from_me = false and m.label_ids @> '["INBOX"]'::jsonb${off.length ? sql` and not (m.label_ids ?| array[${sql.join(off.map((l) => sql`${l}`), sql`, `)}]::text[])` : sql``})`,
    ));
  const due = open
    .filter((t) => !listed.has(t.gmailId))
    .map((t) => ({ ...t, recent: now - t.lastMessageAt.getTime() < MIRROR_WINDOW_MS }))
    .filter((t) => !t.checkedAt || now - t.checkedAt.getTime() > (t.recent ? RECHECK_RECENT_MS : RECHECK_OLD_MS))
    .sort((a, b) => Number(b.recent) - Number(a.recent) || (a.checkedAt?.getTime() ?? 0) - (b.checkedAt?.getTime() ?? 0))
    .slice(0, limit);

  const closed: string[] = [];
  let checked = 0;
  for (const t of due) {
    let fresh;
    try {
      fresh = await mail.getThread(ctx, t.gmailId);
    } catch (e) {
      if ((e as { code?: string }).code === "reconnect_required") throw e;
      if (e instanceof BlockedByGrant) break; // reading a thread is outside the grant: the mirror cannot run
      const kept = t.keepOpen !== null && t.keepOpen === (await latestInboundId(ctx, t.threadId));
      if ((e as { status?: number }).status === 404 && !kept) {
        // Not found: the thread was deleted for good in the mailbox. It can never be read again, so it is closed
        // (in Remail only) with the reason in words, and being done it is never read again.
        await ctx.db
          .update(threadStateTable)
          .set({ mirrorCheckedAt: new Date(), done: true, doneReason: DELETED_FOR_GOOD_REASON, doneAt: new Date(), filedBy: null, filedAt: null, updatedAt: new Date() })
          .where(and(eq(threadStateTable.threadId, t.threadId), eq(threadStateTable.done, false), eq(threadStateTable.pinned, false)));
        closed.push(t.threadId);
        continue;
      }
      // Could not verify: leave it open and try again at the usual interval. Without the stamp a thread whose
      // read keeps failing is read on every sync and sorts ahead of everything else.
      await ctx.db.update(threadStateTable).set({ mirrorCheckedAt: new Date() }).where(eq(threadStateTable.threadId, t.threadId));
      continue;
    }
    checked++;
    const stamp = { mirrorCheckedAt: new Date() };
    if (!fresh || fresh.messages.length === 0) {
      await ctx.db.update(threadStateTable).set(stamp).where(eq(threadStateTable.threadId, t.threadId));
      continue;
    }
    await upsertThread(ctx, fresh);
    const inbound = fresh.messages.filter((m) => !m.isFromMe);
    const inInbox = fresh.messages.some((m) => m.labelIds.includes("INBOX"));
    const kept = t.keepOpen !== null && t.keepOpen === (await latestInboundId(ctx, t.threadId));
    if (inbound.length === 0 || inInbox || kept) {
      await ctx.db.update(threadStateTable).set(stamp).where(eq(threadStateTable.threadId, t.threadId));
      continue;
    }
    const reason = mirrorReason(inbound.flatMap((m) => m.labelIds), MAIL_PROVIDERS[ctx.mailbox.mailProvider].label);
    await ctx.db
      .update(threadStateTable)
      .set({ ...stamp, done: true, doneReason: reason, doneAt: new Date(), filedBy: null, filedAt: null, updatedAt: new Date() })
      .where(and(eq(threadStateTable.threadId, t.threadId), eq(threadStateTable.done, false), eq(threadStateTable.pinned, false)));
    closed.push(t.threadId);
  }
  if (closed.length) emit(ctx, { type: "health" });
  return { checked, closed };
}

/**
 * The other direction of the mirror. A thread closed as "Archived in Gmail" (or deleted, or marked as spam) that
 * the inbox query lists again was moved back by hand, or was snoozed in the mail app and came back. No new
 * message arrives with it, so nothing else reopens it. `listed` are the threads this sync's inbox query returned;
 * only a thread that really carries INBOX on an inbound message counts. A thread the user closed in Remail is not
 * touched: their Done stands.
 */
export async function reopenListed(ctx: Ctx, listed: { id: string; inInbox: boolean }[]): Promise<string[]> {
  if (ctx.mailbox.source !== "live" || !getMailProvider(ctx.mailbox.mailProvider).readsInboxLabel) return [];
  const ids = [...new Set(listed.filter((t) => t.inInbox).map((t) => dbId(ctx.mailbox.id, t.id)))];
  if (ids.length === 0) return [];
  const reopened = await ctx.db
    .update(threadStateTable)
    .set({ done: false, doneReason: null, doneAt: null, archivedAt: null, mirrorCheckedAt: new Date(), updatedAt: new Date() })
    .where(and(eq(threadStateTable.mailboxId, ctx.mailbox.id), inArray(threadStateTable.threadId, ids), eq(threadStateTable.done, true), sql`${threadStateTable.doneReason} ~ '^(Archived|Deleted|Marked as spam) in '`, sql`${threadStateTable.doneReason} <> ${DELETED_FOR_GOOD_REASON}`))
    .returning({ id: threadStateTable.threadId });
  if (reopened.length) emit(ctx, { type: "health" });
  return reopened.map((r) => r.id);
}

export const closing = { markDone, undo, undoMany, doneMany, fileCandidates, autoFilePass, fileSuggestions, filedSince, closeIfReplied, mirrorArchived, reopenListed, latestInboundId, matterPass, matterSiblings };
