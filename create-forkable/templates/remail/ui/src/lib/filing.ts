// Why a thread left its lane, in the reader's words. The server sends a short
// reason ("Automated mail, not about money"); the UI owns the sentence.
import type { InboxRow } from "@remail/core/api-types";

type Closed = Pick<InboxRow, "doneReason" | "autoFile" | "kind" | "filedBy" | "from">;

/** One sentence, sentence case, ends with a period. */
export function reasonSentence(reason: string | null | undefined, row?: Pick<InboxRow, "kind">): string {
  const r = (reason ?? "").trim();
  if (!r) return "Nothing here needs you.";
  if (/^A cold pitch from someone/i.test(r)) return "A cold pitch from someone you have never written to.";
  if (/^A cold pitch/i.test(r)) return "A cold pitch. No reply is owed.";
  if (/^Automated mail/i.test(r)) return row?.kind === "newsletter" ? "A newsletter. No person is waiting on you." : "An automated notification. No person is waiting on you.";
  if (/closed with a thank you/i.test(r)) return "They only said thanks. Nothing is left to answer.";
  if (/^Resolved/i.test(r)) return "An FYI on something already settled.";
  if (/^A calendar invitation/i.test(r)) return "An invitation that is already on your calendar.";
  if (/^Paid:/i.test(r)) return "Paid. The payment receipt for this arrived.";
  if (/^Signed:/i.test(r)) return "Signed. The completed notice for this document arrived.";
  if (/^The event has ended/i.test(r)) return "The event has ended.";
  if (/^Marked done/i.test(r)) return "You marked this done.";
  if (/^Sent by you/i.test(r)) return "You sent a reply from Remail.";
  if (/^Found by search/i.test(r)) return "Found by a search of your mailbox.";
  if (/^Unsubscribed/i.test(r)) return "You unsubscribed from this sender.";
  return /[.?]$/.test(r) ? r : `${r}.`;
}

/** Closed outside Remail: answered, archived or deleted in the mail app itself. */
export function closedElsewhere(row: Pick<InboxRow, "doneReason">): { sentence: string; deleted: boolean } | null {
  const r = row.doneReason ?? "";
  // Gone from the mailbox for good: there is nothing to put back, but the thread can be reopened here.
  if (/^Deleted in your mailbox/i.test(r)) return { sentence: "You deleted this for good. Bring back reopens it in Remail only.", deleted: false };
  const m = /^(Archived|Deleted|Marked as spam) in (.+)$/.exec(r);
  if (m) {
    const app = m[2]!;
    if (m[1] === "Deleted") return { sentence: `You deleted this in ${app}. Restore it from ${app}'s Trash within 30 days to get it back.`, deleted: true };
    if (m[1] === "Archived") return { sentence: `You archived this in ${app}.`, deleted: false };
    return { sentence: `You marked this as spam in ${app}.`, deleted: true };
  }
  return null;
}

/** "You replied" closes a thread in Remail only: the reply went out from the mail app. */
export const repliedElsewhere = (row: Pick<InboxRow, "doneReason">) => row.doneReason === "You replied";

/** The line under a closed row: who closed it and why. */
export function closedSentence(row: Closed, mailName: string): string {
  const elsewhere = closedElsewhere(row);
  if (elsewhere) return elsewhere.sentence;
  if (repliedElsewhere(row)) return `You replied from ${mailName}.`;
  return reasonSentence(row.doneReason, row);
}

/** Which tab of Filed a closed thread belongs to. */
export function closedKind(row: Pick<InboxRow, "doneReason" | "filedBy">): "filed" | "elsewhere" | "done" {
  if (row.filedBy) return "filed";
  if (closedElsewhere(row) || repliedElsewhere(row)) return "elsewhere";
  return "done";
}

/** "Filed 2 of 4", "1 has new mail and stayed": what a filing or a lane clear really did, when the answer is shorter than what was asked. */
export function partial(done: number, asked: number, verb: "filed" | "cleared"): { title: string; detail?: string } {
  const left = asked - done;
  const stayed = `${left} ${left === 1 ? "has" : "have"} new mail and stayed`;
  const Verb = verb === "filed" ? "Filed" : "Cleared";
  if (done === 0) return { title: `Nothing ${verb}`, detail: left > 0 ? stayed : undefined };
  return { title: left > 0 ? `${Verb} ${done} of ${asked}` : `${Verb} ${done}`, detail: left > 0 ? stayed : undefined };
}

/** The calendar day of a moment, as days since the epoch, in a time zone (the browser's when none is given). */
function dayNumber(d: Date, tz?: string): number {
  if (!tz) return Math.round(new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime() / 86_400_000);
  try {
    const [y, m, day] = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(d).split("-").map(Number);
    return Math.round(Date.UTC(y!, m! - 1, day!) / 86_400_000);
  } catch { return dayNumber(d); }
}
/** `timeZone` for Intl, or nothing when the zone is unknown to this browser. */
function zone(tz?: string): { timeZone?: string } {
  if (!tz) return {};
  try { new Intl.DateTimeFormat(undefined, { timeZone: tz }); return { timeZone: tz }; } catch { return {}; }
}

/** "Today", "Yesterday", then "Tue, Nov 10": the day a thread was closed, in the mailbox's time zone (the browser's when none is given). */
export function dayLabel(iso: string | null, now = new Date(), tz?: string): string {
  if (!iso) return "Earlier";
  const d = new Date(iso);
  const diff = dayNumber(now, tz) - dayNumber(d, tz);
  if (diff <= 0) return "Today";
  if (diff === 1) return "Yesterday";
  return d.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric", ...zone(tz) });
}

/** "November 12 at 3:12 PM", in the mailbox's time zone (the browser's when none is given), as the brief and the calendar say it. */
export function longWhen(iso: string | null, tz?: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  return `${d.toLocaleDateString(undefined, { month: "long", day: "numeric", ...zone(tz) })} at ${d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit", ...zone(tz) })}`;
}

// ---- The offer to turn filing on: counted in this browser, since no route keeps the tally. ----

const TALLY = "remail.filing.tally";
export interface FilingTally { agreed: number; kept: number; since: string; snoozedUntil?: string }

export function readTally(): FilingTally {
  try {
    const t = JSON.parse(localStorage.getItem(TALLY) ?? "null") as FilingTally | null;
    if (t && typeof t.agreed === "number" && typeof t.kept === "number") return t;
  } catch { /* fall through */ }
  return { agreed: 0, kept: 0, since: new Date().toISOString() };
}
export function bumpTally(what: "agreed" | "kept", n = 1): FilingTally {
  const t = readTally();
  t[what] = Math.max(0, t[what] + n);
  try { localStorage.setItem(TALLY, JSON.stringify(t)); } catch { /* private mode */ }
  return t;
}
export function snoozeOffer(days = 14): void {
  const t = readTally();
  t.snoozedUntil = new Date(Date.now() + days * 86_400_000).toISOString();
  try { localStorage.setItem(TALLY, JSON.stringify(t)); } catch { /* private mode */ }
}
/** Offer On after 30 reviewed, or a week, when the user agreed with at least 90%. Under 80% Remail says it is still learning. */
export function offerState(t: FilingTally, now = Date.now()): "offer" | "learning" | "none" {
  const total = t.agreed + t.kept;
  if (total === 0) return "none";
  if (t.snoozedUntil && new Date(t.snoozedUntil).getTime() > now) return "none";
  const share = t.agreed / total;
  const ripe = total >= 30 || (now - new Date(t.since).getTime() >= 7 * 86_400_000 && total >= 10);
  if (ripe && share >= 0.9) return "offer";
  if (total >= 10 && share < 0.8) return "learning";
  return "none";
}
