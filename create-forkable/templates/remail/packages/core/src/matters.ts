import { domainOf } from "./sanitize.js";

// Matters: threads that are about the same thing close together. A matter is
// a sender's organization plus either a document number (an invoice, an
// order, an envelope) or the stem of the subject. Pure functions only; the
// pass that acts on them lives in closing.ts.

/** What the latest message of a thread says about its matter: it was paid, it was signed by everyone, or it is a reminder or a request. */
export type MatterRole = "paid" | "completed" | "reminder";

export interface Matter {
  /** `org#DOC` when a document number was found, else `org|stem`. */
  key: string;
  /** `org|stem` when the subject leaves at least two content words, else null: one word ("invoice") is too little to match on. */
  stem: string | null;
  /** The document number, upper case, or null. */
  doc: string | null;
  role: MatterRole | null;
}

const TWO_LEVEL = new Set(["co.uk", "org.uk", "ac.uk", "gov.uk", "com.au", "net.au", "org.au", "co.nz", "co.jp", "co.in", "co.za", "com.br", "com.mx", "com.sg", "com.tr", "com.cn", "com.hk"]);

/** Mail hosts where anyone can get an address. Two people there are two senders, so the organization is the whole address. */
const PUBLIC_HOST = /^((gmail|googlemail|yahoo|ymail|rocketmail|hotmail|outlook|live|msn|icloud|aol|protonmail|proton|gmx|zoho|yandex|fastmail|tutanota|tuta)\.[a-z.]+|me\.com|mac\.com|pm\.me|hey\.com|web\.de|mail\.com|mail\.ru|free\.fr|orange\.fr|t-online\.de|qq\.com|163\.com|126\.com|comcast\.net|verizon\.net|att\.net|sbcglobal\.net|btinternet\.com)$/;

/**
 * A matter key made before public mail hosts were told apart ("gmail.com#10482"): it names the host, not a
 * sender, so it must never match. As a Postgres pattern for the backfill, and as a test for one key.
 */
export const STALE_PUBLIC_KEY = PUBLIC_HOST.source.replace(/\$$/, "[#|]");
export const isStalePublicKey = (key: string): boolean => new RegExp(STALE_PUBLIC_KEY).test(key);

function orgOfDomain(domain: string): string {
  const labels = domain.split(".").filter(Boolean);
  const last2 = labels.slice(-2).join(".");
  return labels.length <= 2 ? labels.join(".") : labels.slice(TWO_LEVEL.has(last2) ? -3 : -2).join(".");
}

/**
 * The sender's organization: the registrable part of the address's domain
 * ("billing.vandelay.example" and "vandelay.example" are one sender). On a
 * public mail host (gmail.com, outlook.com, …) it is the whole address:
 * sharing a host is not sharing a matter, or a stranger's "payment received"
 * would close someone else's invoice.
 */
export function senderOrg(email: string): string {
  const address = email.trim().toLowerCase();
  const org = orgOfDomain(domainOf(address));
  return PUBLIC_HOST.test(org) ? address : org;
}

/** Words that say where a matter stands or what kind of paper it is, not what it is about: dunning steps, receipts, signing states, "invoice", and filler. */
const STATUS = new Set(
  ("re fwd fw aw sv wg tr reminder reminders second third 2nd 3rd final last first notice overdue past due friendly gentle urgent action required please sign signed signature signatures requested request requests completed complete " +
    "everyone has have been was is are be payment payments paid received receipt thank thanks you your yours for the a an of to on in at and or by all parties party waiting awaiting viewed sent new update updated " +
    "now today tomorrow still not yet this that it its with from about regarding need needs needed ready available confirmation confirmed copy invoice invoices bill statement").split(/\s+/),
);
const MONTH = /^(jan(uary)?|feb(ruary)?|mar(ch)?|apr(il)?|may|june?|july?|aug(ust)?|sep(t(ember)?)?|oct(ober)?|nov(ember)?|dec(ember)?|mon(day)?|tue(sday)?|wed(nesday)?|thu(rsday)?|fri(day)?|sat(urday)?|sun(day)?)$/;

/**
 * The stem of a subject: what is left when Re and Fwd, bracket tags, dates,
 * every number (the step of a reminder, an invoice number, a year) and the
 * words that only say where things stand are taken out. Words are sorted, so
 * "Reminder: please sign the Acme services agreement" and "Completed: Acme
 * services agreement" give the same stem.
 */
export function subjectStem(subject: string): string {
  const words = subject
    .toLowerCase()
    .replace(/\[[^\]]*\]/g, " ")
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 2 && !/\d/.test(w) && !STATUS.has(w) && !MONTH.test(w));
  return [...new Set(words)].sort().join(" ");
}

const LABEL = "invoice|inv|bill|receipt|order|purchase order|po|quote|estimate|contract|agreement|envelope|document|doc|reference|ref|case|ticket|claim|statement";
const DOC_AFTER_LABEL = new RegExp(`\\b(?:${LABEL})\\b\\s*(?:#|no\\.?|number|num\\.?|id)?\\s*[:#-]?\\s*#?([A-Za-z]{0,5}-?\\d[\\dA-Za-z-]{2,20})\\b`, "i");
const DOC_PREFIXED = /\b((?:INV|PO|SO|QU|EST|ORD|DOC|ENV)[-_]?\d{3,12})\b/;

/** A document number in the subject, else in the first part of the body: "invoice 10482", "Invoice #INV-2291", "PO-5521". Needs three digits; a date is not a number. */
export function docNumberOf(subject: string, body = ""): string | null {
  for (const text of [subject, body.slice(0, 1500)]) {
    const m = DOC_AFTER_LABEL.exec(text) ?? DOC_PREFIXED.exec(text);
    const raw = m?.[1];
    if (!raw) continue;
    const doc = raw.toUpperCase().replace(/^-+|-+$/g, "");
    if ((doc.match(/\d/g) ?? []).length < 3) continue;
    if (/^\d{4}-\d{2}(-\d{2})?$/.test(doc) || /^(19|20)\d{2}$/.test(doc)) continue; // a date or a year
    return doc;
  }
  return null;
}

const PAID = /\b(payment (?:was |has been )?received|paid in full|thank you for your payment|payment confirmation|receipt for your payment|we(?:'ve| have) received your payment|payment (?:was )?successful|(?:invoice|bill|balance)\b.{0,40}\b(?:has been|was|is now|is) paid)\b/i;
const COMPLETED = /(^\s*completed:|\beveryone has signed\b|\bsigned by all parties\b|\ball parties have signed\b|\bhas been (?:fully )?(?:signed|executed|completed) by (?:all|everyone)\b|\bfully executed\b|\bsigning (?:is )?complete\b)/i;
const REMINDER = /\b(reminder|overdue|past due|payment (?:is )?due|final notice|second notice|please sign|signature requested|waiting for your signature|awaiting (?:your )?signature|action required)\b/i;

/** What a message says about its matter, read from the subject and the start of the body. Paid and completed are the two closers. */
export function matterRoleOf(subject: string, body = ""): MatterRole | null {
  const text = `${subject}\n${body.slice(0, 600)}`;
  if (PAID.test(text)) return "paid";
  if (COMPLETED.test(text)) return "completed";
  if (REMINDER.test(text)) return "reminder";
  return null;
}

/** The matter of a thread, from its subject and its latest inbound message. `knownDoc` carries a number an earlier message of the thread had. */
export function matterOf(input: { fromEmail: string; subject: string; body?: string; knownDoc?: string | null }): Matter {
  const org = senderOrg(input.fromEmail) || "unknown";
  const doc = docNumberOf(input.subject, input.body ?? "") ?? input.knownDoc ?? null;
  const stemWords = subjectStem(input.subject);
  const stem = stemWords.split(" ").filter(Boolean).length >= 2 ? `${org}|${stemWords}` : null;
  return { key: doc ? `${org}#${doc}` : `${org}|${stemWords}`, stem, doc, role: matterRoleOf(input.subject, input.body ?? "") };
}

/**
 * Two threads are one matter when they share the key (same sender, same
 * document number), or, when at least one of them carries no number, the
 * same sender and subject stem. Two different invoice numbers from one
 * sender are never one matter, whatever the subjects say.
 */
export function sameMatter(a: Pick<Matter, "key" | "stem" | "doc">, b: Pick<Matter, "key" | "stem" | "doc">): boolean {
  if (a.key === b.key) return true;
  if (a.doc && b.doc) return false;
  return a.stem !== null && a.stem === b.stem;
}

/** Why a closer closes its siblings, in words. */
export function matterCloseReason(role: "paid" | "completed", closerSubject: string): string {
  const subject = closerSubject.replace(/\s+/g, " ").trim().slice(0, 80);
  return role === "paid" ? `Paid: the payment receipt for this arrived ("${subject}")` : `Signed: the completed notice for this document arrived ("${subject}")`;
}

/** What the pass knows about a thread a closer would close. */
export interface MatterTarget {
  /** A reply is owed on it (thread_state.needs_reply). */
  needsReply: boolean;
  /** Its sender is on the user's team. */
  team: boolean;
  /** Jev's urgency for it: 2 is today, 3 within the hour. */
  urgency: number;
  pinned: boolean;
  /** The user moved it to a lane by hand. */
  manualLane: boolean;
  /** It is a Check row. */
  check: boolean;
  /** Money, a signature or a legal deadline is involved. */
  money: boolean;
  /** The closing message comes from the very sender of this thread (`sameSender`). Ignored for an ended event. */
  sameSender: boolean;
  /** The user asked Remail never to file this sender's mail (senders.never_file). */
  senderNeverFile?: boolean;
  role: "paid" | "completed" | "ended";
}

/**
 * Why Remail only suggests a matter's close and never does it by itself, in words, or null when it may act.
 * These are the guards INBOX.md says always win; a receipt or a completed notice does not lift them. A reply
 * is owed, the sender is on the team, it is urgent today or sooner, the thread is pinned, moved by hand or a
 * Check row: the close is shown as a suggestion, in every mode, and filed only when the user names the thread.
 * A money thread has one more: its closer must come from its own sender. The same organization, or the same
 * number through an invoicing service that sends for many vendors, is not proof enough to close it unseen.
 */
export function matterHold(t: MatterTarget): string | null {
  if (t.pinned) return "you pinned it";
  if (t.manualLane) return "you moved it yourself";
  if (t.check) return "Remail is not sure about this one";
  if (t.senderNeverFile) return "you asked Remail never to file mail from this sender";
  if (t.needsReply) return "a reply is owed on it";
  if (t.team) return "it is from your team";
  if (t.urgency >= 2) return "it needs an answer today or sooner";
  if (t.money && t.role !== "ended" && !t.sameSender) return t.role === "paid" ? "the receipt came from a different sender than this thread" : "the notice came from a different sender than this thread";
  return null;
}

/**
 * The same sender: the same address, and the same display name when both have one. An invoicing or signing
 * service sends for many vendors from one address and tells them apart by name ("Harbor Plumbing via PayDesk").
 */
export function sameSender(a: { email: string; name?: string | null }, b: { email: string; name?: string | null }): boolean {
  const norm = (s: string | null | undefined) => (s ?? "").trim().toLowerCase().replace(/\s+/g, " ");
  if (norm(a.email) === "" || norm(a.email) !== norm(b.email)) return false;
  return norm(a.name) === "" || norm(b.name) === "" || norm(a.name) === norm(b.name);
}

/** Why an invitation is filed once its event is over. */
export const EVENT_ENDED_REASON = "The event has ended";
