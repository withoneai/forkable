// People guard rails (audit C phase 2). A shared inbox is not a person: info@, hello@, noreply@
// and reply addresses that change with every message. They never merge by name, keep the first
// name they were seen with, and never pull a person's record into them. Name merges need a
// strong signal and give way to two vetoes: both were on the same email or meeting (two people),
// or both addresses were active in the same month at two different companies.

import { sql } from "drizzle-orm";
import type { Tx } from "../db/client.js";
import { decodeDomain, isFreeMail } from "../decode/address.js";

const ROLE_LOCALS = new Set([
  "info", "hello", "hi", "hey", "support", "help", "helpdesk", "team", "sales", "contact", "contacts", "contactus", "admin", "administrator",
  "office", "billing", "accounts", "account", "accounting", "invoices", "invoice", "finance", "payments", "orders", "jobs", "careers", "hr",
  "recruiting", "marketing", "press", "media", "news", "newsletter", "newsletters", "updates", "notifications", "notification", "alerts",
  "noreply", "no-reply", "no_reply", "donotreply", "do-not-reply", "do_not_reply", "mailer-daemon", "postmaster", "bounce", "bounces",
  "founders", "founder", "partners", "partnerships", "community", "events", "feedback", "security", "legal", "privacy", "abuse", "webmaster",
  "service", "customerservice", "customer.service", "customersuccess", "success", "reply", "replies", "calendar", "notify", "receipts", "store", "shop",
]);

/** A reply address that changes per message: long, mostly digits or random letters. */
export function isRotatingLocal(local: string): boolean {
  if (local.length < 24) return false;
  const digits = (local.match(/\d/g) ?? []).length;
  const letters = local.replace(/[^a-z]/gi, "");
  const vowels = (letters.match(/[aeiou]/gi) ?? []).length;
  return digits >= 6 || (letters.length >= 16 && vowels / letters.length < 0.2);
}

/** An address of a team, a system or a service, not of one human. */
export function isRoleAddress(email: string): boolean {
  const local = email.toLowerCase().split("@")[0] ?? "";
  const base = local.split("+")[0]!;
  return ROLE_LOCALS.has(base) || /^(no-?reply|do-?not-?reply|notifications?|bounces?)[-_.]/.test(base) || isRotatingLocal(base);
}

/** Locals a system sends from (never a team someone answers): nobody is behind them. */
const SYSTEM_LOCALS = /^(no-?reply|do-?not-?reply|donotreply|notifications?|notify|alerts?|calendar|calendar-notification|mailer-daemon|postmaster|bounces?|receipts|updates|invitations?|invites|scheduling|scheduler|meetings?|automated|system)([-_.].*)?$/;
/** Booking and scheduling services: their role addresses send invites on behalf of whoever booked. */
const SCHEDULING_DOMAINS = new Set(["calendly.com", "cal.com", "savvycal.com", "zcal.co", "youcanbook.me", "acuityscheduling.com", "doodle.com", "chilipiper.com", "tidycal.com", "reclaim.ai", "x.ai", "hubspot.com", "meetings.hubspot.com"]);

/**
 * A service's own sender (noreply@ a booking service, notifications@ a tool): it writes in other people's
 * names ("Acme Corp via Calendly"), so it never takes a display name, never stands for a person and never
 * counts as the organizer of a meeting (it only carried the invite).
 */
export function isServiceSender(email: string): boolean {
  const [local = "", domain = ""] = email.toLowerCase().split("@");
  const base = local.split("+")[0]!;
  if (SYSTEM_LOCALS.test(base)) return true;
  return isRoleAddress(email) && (SCHEDULING_DOMAINS.has(domain) || [...SCHEDULING_DOMAINS].some((d) => domain.endsWith(`.${d}`)));
}

/** The name a service sender goes by: its service, from the domain ("noreply@calendly.com" is "Calendly"). */
export function serviceSenderName(email: string): string {
  // the registrable domain ("info.mail.globex.com" is globex.com), so a sending subdomain never names it
  const domain = decodeDomain(email) ?? (email.toLowerCase().split("@")[1] ?? "");
  const label = domain.split(".")[0] ?? domain;
  return label ? label.charAt(0).toUpperCase() + label.slice(1) : email;
}

/** The one key every rotating reply address of a sender shares ("mailbox:service.com:acme alerts"). */
export function mailboxKey(email: string, name: string | undefined): string | null {
  const [local, domain] = email.toLowerCase().split("@");
  if (!local || !domain || !isRotatingLocal(local.split("+")[0]!)) return null;
  const n = (name ?? "").toLowerCase().replace(/\s+/g, " ").trim();
  return `mailbox:${domain}:${n || "unnamed"}`;
}

export interface PersonSide { id: string; emails: string[] }

/** Both people on one email, meeting or note: two humans, whatever their names say. */
export async function coOccur(db: Tx, a: string, b: string): Promise<boolean> {
  const r = await db.execute(sql`
    select 1 from entity_links x join entity_links y on y.item_id = x.item_id
    where x.entity_id = ${a} and y.entity_id = ${b}
      and x.role in ('from', 'to', 'cc', 'bcc', 'attendee', 'organizer', 'author', 'owner', 'assignee') and y.role in ('from', 'to', 'cc', 'bcc', 'attendee', 'organizer', 'author', 'owner', 'assignee')
    limit 1`);
  return r.rows.length > 0;
}

/** Both addresses busy in the same month at two different work domains: two jobs at once means two people. */
export async function activeApartSameMonth(db: Tx, a: PersonSide, b: PersonSide): Promise<boolean> {
  const work = (es: string[]) => es.map((e) => e.split("@")[1] ?? "").filter((d) => d && !isFreeMail(d));
  const da = work(a.emails), dbs = work(b.emails);
  if (!da.length || !dbs.length || da.some((d) => dbs.includes(d))) return false;
  const r = await db.execute(sql`
    with ma as (select distinct date_trunc('month', i.occurred_at) m from entity_links l join items i on i.id = l.item_id where l.entity_id = ${a.id} and l.role in ('from', 'author', 'organizer') and i.deleted_at is null),
         mb as (select distinct date_trunc('month', i.occurred_at) m from entity_links l join items i on i.id = l.item_id where l.entity_id = ${b.id} and l.role in ('from', 'author', 'organizer') and i.deleted_at is null)
    select 1 from ma join mb using (m) limit 1`);
  return r.rows.length > 0;
}

/** Strong evidence two name-matched records are one human, beyond the name. */
export function strongSignal(o: { sameCompany: boolean; a: PersonSide; b: PersonSide }): boolean {
  if (o.sameCompany) return true;
  const free = (es: string[]) => es.length > 0 && es.every((e) => isFreeMail(e.split("@")[1] ?? ""));
  // a personal address beside a work one is the usual shape of one person (Priya S. on gmail)
  return free(o.a.emails) !== free(o.b.emails);
}

/**
 * A person who moved (phase 7): the same full name at two work domains, the old address quiet
 * before the new one starts, and at least one person they both wrote with. That is one person
 * with a history; it counts as a strong signal for a name merge.
 */
export async function movedSignal(db: Tx, a: PersonSide & { name: string }, b: PersonSide & { name: string }): Promise<boolean> {
  const full = (n: string) => n.toLowerCase().replace(/[^a-z ]/g, " ").replace(/\s+/g, " ").trim();
  if (full(a.name) !== full(b.name) || full(a.name).split(" ").length < 2) return false;
  const work = (es: string[]) => es.map((e) => e.split("@")[1] ?? "").filter((d) => d && !isFreeMail(d));
  const da = work(a.emails), dbs = work(b.emails);
  if (!da.length || !dbs.length || da.some((d) => dbs.includes(d))) return false;
  const range = async (id: string) => (await db.execute(sql`select min(i.occurred_at) as lo, max(i.occurred_at) as hi from entity_links l join items i on i.id = l.item_id
    where l.entity_id = ${id} and l.role in ('from', 'author', 'organizer') and i.deleted_at is null`)).rows[0] as { lo: Date | string | null; hi: Date | string | null };
  const ra = await range(a.id), rb = await range(b.id);
  if (!ra.lo || !rb.lo || !ra.hi || !rb.hi) return false;
  const apart = new Date(ra.hi) < new Date(rb.lo) || new Date(rb.hi) < new Date(ra.lo);
  if (!apart) return false;
  const shared = await db.execute(sql`
    with pa as (select distinct o.entity_id from entity_links l join entity_links o on o.item_id = l.item_id and o.entity_id <> l.entity_id join entities e on e.id = o.entity_id and e.type = 'person' and not e.is_self where l.entity_id = ${a.id}),
         pb as (select distinct o.entity_id from entity_links l join entity_links o on o.item_id = l.item_id and o.entity_id <> l.entity_id join entities e on e.id = o.entity_id and e.type = 'person' and not e.is_self where l.entity_id = ${b.id})
    select 1 from pa join pb using (entity_id) where entity_id not in (${a.id}, ${b.id}) limit 1`);
  return shared.rows.length > 0;
}
