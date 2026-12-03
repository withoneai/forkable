import { and, eq, gte, lte, ne, sql } from "drizzle-orm";
import { AUTO_REPLY_LABEL, isOwnAutoReply } from "./autoreply.js";
import { FOLDER_INBOX_LABEL } from "./categories.js";
import type { MailboxRow, VipRow } from "./contract.js";
import type { Db } from "./db/client.js";
import { eventThreads as eventThreadsTable, events as eventsTable, messages as messagesTable, senders as sendersTable } from "./db/schema.js";
import { CALENDAR_INVITE_LABEL, LIST_UNSUBSCRIBE_LABEL } from "./fixtures.js";
import { detectPressure } from "./pressure.js";
import { getMailProvider } from "./providers/registry.js";
import { domainOf } from "./sanitize.js";
import type { Facts, Mail, ThreadRecord, VipTier } from "./types.js";

// Hard facts: everything that is true or false without judgment. Exact VIP
// match, team domain, first-time sender (never wrote to them, never met them),
// who wrote last, list mail, a reply, a calendar invite, a meeting with them
// in the next 48 hours. Jev gets these as state and the policy reads them
// first, so the model is never asked what the database already knows.

export type SenderRow = typeof sendersTable.$inferSelect;

export function vipMatch(email: string, vips: Pick<VipRow, "id" | "matchKind" | "match" | "tier">[]): { id: string; tier: VipTier } | null {
  const e = email.toLowerCase();
  const d = domainOf(e);
  for (const v of vips) {
    if (v.matchKind === "address" && v.match.toLowerCase() === e) return { id: v.id, tier: v.tier };
  }
  for (const v of vips) {
    if (v.matchKind === "domain" && v.match.toLowerCase().replace(/^@/, "") === d) return { id: v.id, tier: v.tier };
  }
  return null;
}

export function isCalendarInvite(mail: Mail): boolean {
  if (mail.labelIds.includes(CALENDAR_INVITE_LABEL)) return true;
  if (/calendar-notification@google\.com|calendar-server\.bounces\.google\.com/.test(mail.from.email)) return true;
  if (/^(invitation|updated invitation|accepted|declined|tentatively accepted|canceled event|cancelled event):/i.test(mail.subject.trim())) return true;
  return /BEGIN:VCALENDAR/.test(mail.rawBody ?? "");
}

export function hasListUnsubscribe(mail: Mail): boolean {
  if (mail.labelIds.includes(LIST_UNSUBSCRIBE_LABEL)) return true;
  return /\bunsubscribe\b|manage (your )?(email )?preferences|opt[ -]?out\b/i.test((mail.rawBody ?? mail.body).slice(-2500));
}

const wroteCache = new Map<string, boolean>();

/** Has the user ever sent a message to this address, anywhere in the mailbox? A responder's automatic reply does not count. Cached per process. */
export async function everWroteTo(db: Db, mailboxId: string, email: string): Promise<boolean> {
  const key = `${mailboxId}:${email}`;
  const hit = wroteCache.get(key);
  if (hit !== undefined) return hit;
  const needle = JSON.stringify([email]);
  const [r] = await db
    .select({ id: messagesTable.id })
    .from(messagesTable)
    .where(and(eq(messagesTable.mailboxId, mailboxId), eq(messagesTable.isFromMe, true), sql`not (${messagesTable.labelIds} @> ${JSON.stringify([AUTO_REPLY_LABEL])}::jsonb)`, sql`(${messagesTable.to} @> ${needle}::jsonb or ${messagesTable.cc} @> ${needle}::jsonb)`))
    .limit(1);
  const v = Boolean(r);
  if (v) wroteCache.set(key, true);
  return v;
}

const MEETING_SOON_MS = 48 * 3600_000;

/** Events (not cancelled) where this address is the organizer or a guest. `window` limits them to a start range. */
async function eventsWith(db: Db, mailboxId: string, email: string, window?: { from: Date; to: Date }): Promise<boolean> {
  const needle = JSON.stringify([{ email }]);
  const [r] = await db
    .select({ id: eventsTable.id })
    .from(eventsTable)
    .where(and(
      eq(eventsTable.mailboxId, mailboxId),
      ne(eventsTable.status, "cancelled"),
      window ? gte(eventsTable.start, window.from) : undefined,
      window ? lte(eventsTable.start, window.to) : undefined,
      sql`(${eventsTable.attendees} @> ${needle}::jsonb or lower(${eventsTable.organizer}->>'email') = ${email})`,
    ))
    .limit(1);
  return Boolean(r);
}

/** A meeting with this person starts in the next 48 hours. */
export function meetingSoonWith(db: Db, mailboxId: string, email: string, now = new Date()): Promise<boolean> {
  return eventsWith(db, mailboxId, email, { from: now, to: new Date(now.getTime() + MEETING_SOON_MS) });
}

/**
 * A calendar invitation that is already dealt with: an event linked to this
 * thread is synced, not cancelled, and the user has answered it (or organizes
 * it). An invitation still waiting on an answer is not "on the calendar" for
 * filing: filing it would hide the question.
 */
export async function inviteOnCalendar(db: Db, mailbox: MailboxRow, threadDbId: string): Promise<boolean> {
  const me = (mailbox.address ?? "").toLowerCase();
  const rows = await db
    .select({ status: eventsTable.status, myResponse: eventsTable.myResponse, organizer: eventsTable.organizer })
    .from(eventThreadsTable)
    .innerJoin(eventsTable, eq(eventsTable.id, eventThreadsTable.eventId))
    .where(eq(eventThreadsTable.threadId, threadDbId));
  return rows.some((e) => e.status !== "cancelled" && (e.myResponse !== "needsAction" || (me !== "" && e.organizer?.email?.toLowerCase() === me)));
}

/**
 * True for a message the mailbox received rather than sent, going by its labels: in the inbox, and not SENT.
 * Only meaningful where the provider's INBOX label is real (`readsInboxLabel`, Gmail).
 */
export const receivedNotSent = (labelIds: string[]): boolean => labelIds.includes("INBOX") && !labelIds.includes("SENT");

/**
 * Whether a stored message is the user's own. The provider's word (`isFromMe`) first. The address in From
 * also counts (a mailbox whose address was learned after its mail was imported), except for mail the
 * labels show was received: your address in From on a message in the inbox is a spoof, a web form or a
 * scanner, not your reply. Gmail: INBOX without SENT. Outlook: the folder mark (FOLDER_INBOX_LABEL), which is
 * only there when the provider's folder data said the message sits in the Inbox; without it the address decides.
 */
export function isOwnMessage(m: { isFromMe: boolean; fromEmail: string; labelIds: string[] }, mailbox: Pick<MailboxRow, "address" | "mailProvider">): boolean {
  if (m.isFromMe) return true;
  const me = (mailbox.address ?? "").toLowerCase();
  if (me === "" || m.fromEmail.toLowerCase() !== me) return false;
  if (getMailProvider(mailbox.mailProvider).readsInboxLabel) return !receivedNotSent(m.labelIds);
  // Outlook: its INBOX label is on every inbound message, so only the folder mark says the message was received.
  return !(m.labelIds.includes(FOLDER_INBOX_LABEL) && !m.labelIds.includes("SENT"));
}

/**
 * Computes the facts for one message. `senders` is the mailbox's senders
 * table, when the caller already has it; otherwise the sender's row is read.
 */
export async function computeFacts(
  db: Db,
  mailbox: MailboxRow,
  mail: Mail,
  thread: ThreadRecord,
  vips: VipRow[],
  teamDomain: string | null,
  senders?: SenderRow[] | Map<string, SenderRow>,
): Promise<Facts> {
  const me = (mailbox.address ?? "").toLowerCase();
  const from = mail.from.email.toLowerCase();
  const team = teamDomain ? domainOf(from) === teamDomain.toLowerCase().replace(/^@/, "") && from !== me : false;

  let vip = vipMatch(from, vips);
  if (!vip) {
    for (const p of thread.participants) {
      if (!p.email || p.email === me) continue;
      vip = vipMatch(p.email, vips);
      if (vip) break;
    }
  }

  let senderRow: SenderRow | undefined;
  if (senders instanceof Map) senderRow = senders.get(from);
  else if (Array.isArray(senders)) senderRow = senders.find((s) => s.email === from);
  else {
    const [r] = await db.select().from(sendersTable).where(and(eq(sendersTable.mailboxId, mailbox.id), eq(sendersTable.email, from))).limit(1);
    senderRow = r;
  }

  const ordered = [...thread.messages].sort((a, b) => a.date.localeCompare(b.date));
  const idx = ordered.findIndex((m) => m.id === mail.id);
  const before = idx >= 0 ? ordered.slice(0, idx) : ordered.filter((m) => m.date < mail.date);
  // A responder's automatic reply is not the user writing: "who wrote last" and "did I ever write to them" skip it.
  const auto = (m: Mail) => isOwnAutoReply({ isFromMe: m.isFromMe, subject: m.subject, labelIds: m.labelIds });
  const last = [...ordered].reverse().find((m) => !auto(m));
  const own = (m: Mail) => isOwnMessage({ isFromMe: m.isFromMe, fromEmail: m.from.email, labelIds: m.labelIds }, mailbox);
  const fromMe = own(mail);

  // First-time sender: nobody has screened them, the user never wrote to them
  // (sender memory, this thread, or any sent message in the mailbox), they are
  // not on the team and not a VIP. Message counts alone do not make a sender known.
  let firstTimeSender = false;
  if (!fromMe && !team && !vipMatch(from, vips)) {
    const screened = senderRow ? senderRow.status !== "unknown" : false;
    let wroteToThem = Boolean(senderRow?.iWroteToThem) || thread.messages.some((m) => m.isFromMe && !auto(m) && [...m.to, ...m.cc].includes(from));
    if (!screened && !wroteToThem) wroteToThem = await everWroteTo(db, mailbox.id, from);
    // Met them: any meeting on the calendar, past or future, makes them known.
    const met = !screened && !wroteToThem ? await eventsWith(db, mailbox.id, from).catch(() => false) : false;
    firstTimeSender = !screened && !wroteToThem && !met;
  }
  const meetingSoon = fromMe ? false : await meetingSoonWith(db, mailbox.id, from).catch(() => false);
  const calendarInvite = isCalendarInvite(mail);
  const onCalendar = calendarInvite ? await inviteOnCalendar(db, mailbox, `${mailbox.id}:${thread.id}`).catch(() => false) : false;

  return {
    vipId: vip?.id ?? null,
    vipTier: vip?.tier ?? null,
    team,
    firstTimeSender,
    fromMe,
    meSentLast: Boolean(last && own(last)),
    hasListUnsubscribe: hasListUnsubscribe(mail),
    isReply: before.length > 0 || /^\s*(re|aw|sv|antw)\s*:/i.test(mail.subject),
    calendarInvite,
    messageCount: thread.messageCount || ordered.length || 1,
    meetingSoon,
    inviteOnCalendar: onCalendar,
    pressure: fromMe ? [] : detectPressure(mail).cues,
  };
}
