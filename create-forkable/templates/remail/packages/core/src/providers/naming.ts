import { eq } from "drizzle-orm";
import type { LedgerRefs } from "../api-types.js";
import type { Ctx } from "../contract.js";
import { calendars as calendarsTable, events as eventsTable, messages as messagesTable, threads as threadsTable } from "../db/schema.js";

// Names for the activity record. A provider call is made with the provider's
// own id; the sentence on the ledger names the thing by what Remail has stored
// for it (a subject, a title, a calendar's name), and the id goes in `refs`.
// One primary-key read per call, and never a reason for the call to fail:
// when the thing is not stored yet (or there is no database to ask, as in a
// provider test), the name is null and the sentence says "a conversation".

/** Remail's own id for a provider id: the key the rows are stored under, and the id the API answers with. */
const own = (ctx: Ctx, providerId: string) => `${ctx.mailbox.id}:${providerId}`;

async function quietly<T>(read: () => Promise<T | null | undefined>): Promise<T | null> {
  try {
    return (await read()) ?? null;
  } catch {
    return null;
  }
}

/** The stored subject of a thread, by the provider's thread id (Gmail thread id, Graph conversationId). */
export async function threadName(ctx: Ctx, providerThreadId: string): Promise<{ subject: string | null; refs: LedgerRefs }> {
  const threadId = own(ctx, providerThreadId);
  const subject = await quietly(async () => (await ctx.db.select({ subject: threadsTable.subject }).from(threadsTable).where(eq(threadsTable.id, threadId)).limit(1))[0]?.subject);
  return { subject, refs: { threadId } };
}

/** The stored subject of the thread a message is on, by the provider's message id. */
export async function messageName(ctx: Ctx, providerMessageId: string): Promise<{ subject: string | null; refs: LedgerRefs }> {
  const messageId = own(ctx, providerMessageId);
  const row = await quietly(async () => (await ctx.db
    .select({ subject: threadsTable.subject, threadId: threadsTable.id })
    .from(messagesTable)
    .innerJoin(threadsTable, eq(threadsTable.id, messagesTable.threadId))
    .where(eq(messagesTable.id, messageId))
    .limit(1))[0]);
  return { subject: row?.subject ?? null, refs: { messageId, ...(row ? { threadId: row.threadId } : {}) } };
}

/** The stored name of a calendar, by the provider's calendar id. */
export async function calendarName(ctx: Ctx, providerCalendarId: string): Promise<{ name: string | null; refs: LedgerRefs }> {
  const calendarId = own(ctx, providerCalendarId);
  const name = await quietly(async () => (await ctx.db.select({ name: calendarsTable.name }).from(calendarsTable).where(eq(calendarsTable.id, calendarId)).limit(1))[0]?.name);
  return { name, refs: { calendarId } };
}

/** The stored title of an event, by the provider's calendar and event ids. */
export async function eventName(ctx: Ctx, providerCalendarId: string, providerEventId: string): Promise<{ title: string | null; refs: LedgerRefs }> {
  const calendarId = own(ctx, providerCalendarId);
  const eventId = `${calendarId}:${providerEventId}`;
  const title = await quietly(async () => (await ctx.db.select({ title: eventsTable.title }).from(eventsTable).where(eq(eventsTable.id, eventId)).limit(1))[0]?.title);
  return { title, refs: { calendarId, eventId } };
}

/** Remail's own ids for an event, with no lookup: for a row whose sentence already has the title. */
export function eventRefs(ctx: Ctx, providerCalendarId: string, providerEventId: string): LedgerRefs {
  const calendarId = own(ctx, providerCalendarId);
  return { calendarId, eventId: `${calendarId}:${providerEventId}` };
}
