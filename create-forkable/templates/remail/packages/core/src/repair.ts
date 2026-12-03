import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { AUTO_REPLY_LABEL, isAutoReplySubject, isOwnAutoReply } from "./autoreply.js";
import { DONE_REASON } from "./closing.js";
import type { Ctx } from "./contract.js";
import { mailboxes as mailboxesTable, messages as messagesTable, threadState as threadStateTable } from "./db/schema.js";
import { isOwnMessage } from "./facts.js";
import { getMailProvider } from "./providers/registry.js";

// Rows stored before the fixes. A mailbox that ran an older Remail holds mail the mappers no longer store, or
// store differently, and threads that mail closed. This puts them right once per mailbox: at the mailbox's
// first run after the upgrade (the scheduler's first tick at boot). No platform call. Idempotent: run again
// it finds nothing, because what it looks for is gone.

/** Bump when a new repair is added, so mailboxes repaired at an older version run again. */
export const REPAIR_VERSION = 1;

export interface RepairResult {
  /** False when this mailbox was already repaired at this version (nothing was looked at). */
  ran: boolean;
  /** Gmail drafts that were stored as messages of their thread, now removed. */
  drafts: number;
  /** Received mail that was stored as the user's own (their address in From, in the inbox, not sent), now inbound and back in the judging queue. */
  received: number;
  /** The user's stored vacation and out-of-office replies, now marked as automatic. */
  autoReplies: number;
  /** Threads closed as "You replied" by one of the above, now open, with their newest inbound message back in the judging queue. */
  reopened: number;
}

const NOTHING: Omit<RepairResult, "ran"> = { drafts: 0, received: 0, autoReplies: 0, reopened: 0 };

/**
 * 1. A Gmail draft stored as a message (label DRAFT). It was never sent; the mappers leave it out now.
 * 2. Gmail mail the labels show was received (INBOX, no SENT) but stored as the user's own because their
 *    address was in From: a spoof, a form on their own site. It becomes inbound and is judged and screened.
 * 3. The user's own vacation replies stored without the automatic-reply mark: marked by their subject.
 * 4. Every thread still closed as "You replied" whose newest message that counts is not the user's (because
 *    1, 2 or 3 was what closed it) is reopened: not done, no follow-up timer, and its newest inbound message
 *    goes back in the judging queue, so the next pass gives it its lane, its "reply owed" and a draft again.
 * A thread the user really replied to, marked done or filed is not touched.
 */
export async function repairStoredRows(ctx: Ctx): Promise<RepairResult> {
  const mailboxId = ctx.mailbox.id;
  if (ctx.mailbox.source !== "live") return { ran: false, ...NOTHING };
  const [fresh] = await ctx.db.select({ syncState: mailboxesTable.syncState }).from(mailboxesTable).where(eq(mailboxesTable.id, mailboxId)).limit(1);
  if ((fresh?.syncState?.repair?.version ?? 0) >= REPAIR_VERSION) return { ran: false, ...NOTHING };
  const gmail = getMailProvider(ctx.mailbox.mailProvider).readsInboxLabel;
  const out = { ...NOTHING };

  if (gmail) {
    const drafts = await ctx.db.delete(messagesTable).where(and(eq(messagesTable.mailboxId, mailboxId), sql`${messagesTable.labelIds} @> '["DRAFT"]'::jsonb`)).returning({ id: messagesTable.id });
    out.drafts = drafts.length;
    const received = await ctx.db
      .update(messagesTable)
      .set({ isFromMe: false, judgedAt: null })
      .where(and(eq(messagesTable.mailboxId, mailboxId), eq(messagesTable.isFromMe, true), sql`${messagesTable.labelIds} @> '["INBOX"]'::jsonb`, sql`not (${messagesTable.labelIds} @> '["SENT"]'::jsonb)`))
      .returning({ id: messagesTable.id });
    out.received = received.length;
  }

  const own = await ctx.db
    .select({ id: messagesTable.id, subject: messagesTable.subject })
    .from(messagesTable)
    .where(and(eq(messagesTable.mailboxId, mailboxId), eq(messagesTable.isFromMe, true), sql`not (${messagesTable.labelIds} @> ${JSON.stringify([AUTO_REPLY_LABEL])}::jsonb)`));
  const auto = own.filter((m) => isAutoReplySubject(m.subject)).map((m) => m.id);
  for (let i = 0; i < auto.length; i += 500) {
    await ctx.db.update(messagesTable).set({ labelIds: sql`${messagesTable.labelIds} || ${JSON.stringify([AUTO_REPLY_LABEL])}::jsonb` }).where(inArray(messagesTable.id, auto.slice(i, i + 500)));
  }
  out.autoReplies = auto.length;

  const closed = await ctx.db.select({ threadId: threadStateTable.threadId }).from(threadStateTable).where(and(eq(threadStateTable.mailboxId, mailboxId), eq(threadStateTable.done, true), eq(threadStateTable.doneReason, DONE_REASON.replied)));
  for (const t of closed) {
    const recent = await ctx.db
      .select({ id: messagesTable.id, isFromMe: messagesTable.isFromMe, fromEmail: messagesTable.fromEmail, labelIds: messagesTable.labelIds, subject: messagesTable.subject })
      .from(messagesTable)
      .where(eq(messagesTable.threadId, t.threadId))
      .orderBy(desc(messagesTable.date))
      .limit(8);
    const newest = recent.find((m) => !isOwnAutoReply(m));
    // Still the user's reply (or nothing left to go by): "You replied" stands.
    if (!newest || isOwnMessage(newest, ctx.mailbox)) continue;
    await ctx.db
      .update(threadStateTable)
      .set({ done: false, doneReason: null, doneAt: null, followUpAt: null, followUpShownAt: null, updatedAt: new Date() })
      .where(eq(threadStateTable.threadId, t.threadId));
    const inbound = recent.find((m) => !m.isFromMe);
    if (inbound) await ctx.db.update(messagesTable).set({ judgedAt: null }).where(eq(messagesTable.id, inbound.id));
    out.reopened++;
  }

  const repair = { version: REPAIR_VERSION, at: new Date().toISOString(), ...out };
  await ctx.db.update(mailboxesTable).set({ syncState: sql`${mailboxesTable.syncState} || jsonb_build_object('repair', ${JSON.stringify(repair)}::jsonb)` }).where(eq(mailboxesTable.id, mailboxId));
  // The sync writes the state back from this copy; keep the record in it.
  ctx.mailbox.syncState = { ...(ctx.mailbox.syncState ?? {}), repair };
  return { ran: true, ...out };
}
