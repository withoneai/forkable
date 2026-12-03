// Sentences for the activity record (the ledger's `summary`). A person reads
// them, so a conversation is named by its subject, a meeting by its title and
// a calendar by its name, never by the provider's id, and a day is written as
// a day, never as a timestamp. The ids a row is about ride beside the
// sentence in `refs`, for code. Browser-safe and pure: the providers look the
// names up (providers/naming.ts) and pass them in.

const clip = (s: string, n: number) => (s.length <= n ? s : `${s.slice(0, n - 1).trimEnd()}…`);
const tidy = (s: string | null | undefined) => (s ?? "").replace(/\s+/g, " ").trim();

/** A conversation by its subject, in quotes; "a conversation" when Remail does not know the subject. */
export function namedThread(subject: string | null | undefined): string {
  const s = tidy(subject);
  return s ? `"${clip(s, 60)}"` : "a conversation";
}

/** A meeting by its title, in quotes; "a meeting" when Remail does not know it. */
export function namedEvent(title: string | null | undefined): string {
  const s = tidy(title);
  return s ? `"${clip(s, 60)}"` : "a meeting";
}

/** A calendar by its name: `your calendar "Team"`; "your calendar" when Remail does not know it. */
export function namedCalendar(name: string | null | undefined): string {
  const s = tidy(name);
  return s ? `your calendar "${clip(s, 40)}"` : "your calendar";
}

/** Whose message it is: "Sam Person's message", "the message from sam@partner.example", "a message". */
export function namedMessage(from: { name?: string | null; email?: string | null } | null | undefined): string {
  const name = tidy(from?.name);
  if (name) return `${clip(name, 40)}'s message`;
  const email = tidy(from?.email);
  return email ? `the message from ${email}` : "a message";
}

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/** "2026-11-12" as a person writes it: "November 12". Anything else comes back as "that day". */
export function plainDay(date: string | null | undefined): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec((date ?? "").trim());
  const month = m ? MONTHS[Number(m[2]) - 1] : undefined;
  return m && month ? `${month} ${Number(m[3])}` : "that day";
}

/**
 * A mailbox query as a sentence. The sync's own query ("in:inbox -category:promotions newer_than:2d") reads
 * "Check your inbox for mail from the last 2 days"; a search for a question reads `Search your mailbox for
 * "roof quote"`, or "for any of" its words when the query is an OR. No search operators are shown.
 */
export function plainSearch(query: string | null | undefined): string {
  const q = tidy(query);
  if (!q) return "Read the newest mail in your mailbox";
  if (/(^|\s)in:inbox\b/i.test(q)) {
    const days = Number(/newer_than:(\d+)d/i.exec(q)?.[1] ?? 0);
    return days > 0 ? `Check your inbox for mail from the last ${days === 1 ? "day" : `${days} days`}` : "Check your inbox for new mail";
  }
  const any = /^\{.*\}$/.test(q) || /\sOR\s/.test(q);
  const words = q.replace(/[{}()"]/g, " ").split(/\s+/).filter((w) => w && w !== "OR" && !/^-?[a-z_]+:/i.test(w));
  if (words.length === 0) return "Search your mailbox";
  return any && words.length > 1 ? `Search your mailbox for any of "${clip(words.join(", "), 80)}"` : `Search your mailbox for "${clip(words.join(" "), 80)}"`;
}

/** The sentences the mail and calendar providers write on the activity record. `why` is already words ("marked done by you"). */
export const activity = {
  search: plainSearch,
  /** A thread read again as it is now. One Remail has not stored yet has no subject to name. */
  readThread: (subject: string | null) => (tidy(subject) ? `Read ${namedThread(subject)} again, as it is now` : "Read a conversation"),
  showThread: (subject: string | null) => `Read ${namedThread(subject)} to show it`,
  labelThread: (subject: string | null) => `Label ${namedThread(subject)}`,
  archiveThread: (subject: string | null, why: string) => `Archive ${namedThread(subject)}: ${why}`,
  unarchiveThread: (subject: string | null, why: string) => `Put ${namedThread(subject)} back in the inbox: ${why}`,
  unsubscribeHeaders: (subject: string | null) => `Read how to unsubscribe from ${namedThread(subject)}`,
  /** Outlook works message by message, so the sentence says whose message in which conversation. */
  markMessageRead: (from: { name?: string | null; email?: string | null } | null, subject: string | null, why: string) => `Mark ${namedMessage(from)} in ${namedThread(subject)} read: ${why}`,
  updateMessage: (from: { name?: string | null; email?: string | null } | null, subject: string | null, why: string) => `Update ${namedMessage(from)} in ${namedThread(subject)}: ${why}`,
  archiveMessage: (from: { name?: string | null; email?: string | null } | null, subject: string | null, why: string) => `Archive ${namedMessage(from)} in ${namedThread(subject)}: ${why}`,
  unarchiveMessage: (from: { name?: string | null; email?: string | null } | null, subject: string | null, why: string) => `Put ${namedMessage(from)} in ${namedThread(subject)} back in the inbox: ${why}`,
  categorizeMessage: (from: { name?: string | null; email?: string | null } | null, subject: string | null, categories: string[]) => `Categorize ${namedMessage(from)} in ${namedThread(subject)}${categories.length ? `: ${categories.join(", ")}` : ""}`,
  readCalendar: (name: string | null) => `Read ${namedCalendar(name)}`,
  readEvent: (title: string | null) => `Read ${namedEvent(title)} on your calendar`,
  rsvp: (response: string, title: string | null) => `RSVP ${response} to ${namedEvent(title)}`,
  watchCalendar: (name: string | null) => `Watch ${namedCalendar(name)} for changes`,
  stopWatch: () => "Stop watching a calendar for changes",
  emailBrief: (forDate: string, own: string) => `Email the brief for ${plainDay(forDate)} to your own address (${own})`,
  writeBrief: (forDate: string) => `Write the brief for ${plainDay(forDate)}`,
};

/**
 * What in an activity sentence a person should not have to read, in words, or null when it is clean: a
 * timestamp or a date in machine form, an id after "thread", "message", "event" and the like, or a long
 * opaque token. Text inside double quotes is the user's own (a subject, a title, their search words) and is
 * not read. The tests run every summary through it.
 */
export function summaryLeak(summary: string): string | null {
  const text = summary.replace(/"[^"]*"/g, '""');
  if (/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(text)) return "a timestamp in machine form";
  if (/\b\d{4}-\d{2}-\d{2}\b/.test(text)) return "a date in machine form";
  if (/conn_mod_def::/.test(text)) return "an action id";
  const after = /\b(?:thread|message|event|conversation|channel|subscription|calendar|draft)s? (\S+)/gi;
  for (const m of text.matchAll(after)) {
    const token = m[1]!.replace(/[.,;:)]+$/, "");
    if (/[0-9_:=]/.test(token) || /^[a-z]{1,3}-[\w-]+$/i.test(token)) return `an id after a noun ("${m[0]}")`;
  }
  for (const m of text.matchAll(/[A-Za-z0-9_+/=-]{16,}/g)) {
    if (/\d/.test(m[0]) && /[A-Za-z]/.test(m[0])) return `an opaque token ("${m[0]}")`;
  }
  if (/\b(?:mbx|usr|vip|thr|msg|evt|cal)_[0-9a-f]{6,}/i.test(text)) return "one of Remail's own ids";
  return null;
}
