// The one time a row shows, in words (LAUNCH-CONTRACT `when`): what the time is (sent, starts,
// due, closes, created, edited) and how far it is from now, short enough for a list cell.
// The server already wrote `when.at` in the reader's zone and `when.human` in full; this file
// only shortens it. Browser-safe, no I/O.
import type { When, WhenKind } from "@/contract/api-types";

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** The calendar date `at` names, read from its own offset: "2026-12-22T00:00:00+03:00" is Dec 22 wherever the browser is. */
function ymdOf(at: string): { y: number; m: number; d: number } | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(at);
  return m ? { y: Number(m[1]), m: Number(m[2]), d: Number(m[3]) } : null;
}
/** Today's date in a zone. */
function todayIn(tz: string, now: number): { y: number; m: number; d: number } {
  try {
    const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(now).filter((x) => x.type !== "literal").map((x) => [x.type, Number(x.value)]));
    return { y: p.year!, m: p.month!, d: p.day! };
  } catch {
    const d = new Date(now);
    return { y: d.getFullYear(), m: d.getMonth() + 1, d: d.getDate() };
  }
}
const dayNum = (x: { y: number; m: number; d: number }) => Date.UTC(x.y, x.m - 1, x.d) / DAY;
const monthDay = (x: { y: number; m: number; d: number }, thisYear: number) => `${MONTHS[x.m - 1]} ${x.d}${x.y !== thisYear ? `, ${x.y}` : ""}`;
/** "Mon Dec 7": a weekday alone is ambiguous, so the date always comes with it. */
const weekdayDate = (wd: string, x: { y: number; m: number; d: number }, thisYear: number) => `${wd} ${monthDay(x, thisYear)}`;
/** "Dec 9 to Dec 10" for an all-day span of more than one day. */
function spanText(from: { y: number; m: number; d: number }, last: string, thisYear: number): string {
  const l = ymdOf(last);
  return l ? `${monthDay(from, thisYear)} to ${monthDay(l, thisYear)}` : monthDay(from, thisYear);
}

/** "12h", "3d", "Nov 20" behind; "in 3h", "Mon", "Dec 22" ahead; "today", "tomorrow" for a date with no time. */
export function shortWhen(w: When, now = Date.now()): string {
  const t = Date.parse(w.at);
  if (Number.isNaN(t)) return "";
  const day = ymdOf(w.at);
  const today = todayIn(w.tz, now);
  const days = day ? dayNum(day) - dayNum(today) : 0;
  const weekday = day ? WEEKDAYS[new Date(Date.UTC(day.y, day.m - 1, day.d)).getUTCDay()]! : "";
  if (w.dateOnly && day) {
    if (w.lastDay) return spanText(day, w.lastDay, today.y);
    if (days === 0) return "today";
    if (days === 1) return "tomorrow";
    if (days === -1) return "yesterday";
    if (days > 1 && days < 7) return weekdayDate(weekday, day, today.y);
    return monthDay(day, today.y);
  }
  // the same counting as the server's words in the hover (time/format.ts relativeText): minutes, then hours on the
  // same calendar day (or under six hours), then calendar days in the reader's zone, so "2d" and "2 days ago" agree
  const diff = now - t;
  if (diff >= 0) {
    if (diff < MIN) return "now";
    if (diff < HOUR) return `${Math.round(diff / MIN)}m`;
    if (days === 0 || diff < 6 * HOUR) return `${Math.max(1, Math.round(diff / HOUR))}h`;
    if (-days < 7) return `${-days}d`;
    return day ? monthDay(day, today.y) : "";
  }
  const ahead = -diff;
  if (ahead < HOUR) return `in ${Math.max(1, Math.round(ahead / MIN))}m`;
  if (days === 0 || ahead < 6 * HOUR) return `in ${Math.max(1, Math.round(ahead / HOUR))}h`;
  if (days === 1) return "tomorrow";
  if (days > 1 && days < 7) return weekdayDate(weekday, day!, today.y);
  return day ? monthDay(day, today.y) : "";
}

/** The word in front of the time: "sent", "starts" (or "started" once it began), "due", "closes", "created", "edited". */
export function whenWord(kind: WhenKind, past: boolean): string {
  switch (kind) {
    case "sent": return "sent";
    case "received": return "received";
    case "starts": return past ? "started" : "starts";
    case "due": return past ? "was due" : "due";
    case "closes": return past ? "close date" : "closes";
    case "created": return "created";
    case "edited": return "edited";
    case "happened": return past ? "held" : "on";
  }
}

/** "sent 12h", "starts Mon", "due Dec 22", "closes Dec 18", "edited 2d". */
export function whenText(w: When, now = Date.now()): string {
  const t = Date.parse(w.at);
  const past = w.dateOnly ? (() => { const d = ymdOf(w.at); return !!d && dayNum(d) < dayNum(todayIn(w.tz, now)); })() : t <= now;
  // a record with no date of its own says so, never "created"
  if (w.guessed) return `first seen ${shortWhen(w, now)}`;
  return `${whenWord(w.kind, past)} ${shortWhen(w, now)}`;
}

/** The zone as people read it: "GMT+3". */
export function zoneLabel(tz: string, at = Date.now()): string {
  try {
    const p = new Intl.DateTimeFormat("en-US", { timeZone: tz, timeZoneName: "shortOffset" }).formatToParts(at).find((x) => x.type === "timeZoneName");
    return p?.value ?? tz;
  } catch { return tz; }
}

/**
 * The whole time in the person's own locale: "Thu, Dec 3, 2:30 AM" (en-US) or "Thu 3 Dec, 02:30" (en-GB), in the
 * reader's zone, the year only when it is not this year. One clock everywhere in the app (the server's `human` line is
 * for agents and is 24-hour, so screens never show it).
 */
export function localWhen(w: When, o: { zone?: boolean } = {}): string {
  const t = Date.parse(w.at);
  if (Number.isNaN(t)) return "";
  const d = ymdOf(w.at);
  const thisYear = todayIn(w.tz, Date.now()).y;
  const date: Intl.DateTimeFormatOptions = { weekday: "short", month: "short", day: "numeric", ...(d && d.y !== thisYear ? { year: "numeric" } : {}) };
  if (w.dateOnly) return new Intl.DateTimeFormat(undefined, { ...date, timeZone: "UTC" }).format(Date.UTC(d!.y, d!.m - 1, d!.d)) + (w.lastDay ? "" : "");
  let out = "";
  try { out = new Intl.DateTimeFormat(undefined, { ...date, hour: "numeric", minute: "2-digit", timeZone: w.tz }).format(t); }
  catch { out = new Date(t).toLocaleString(undefined, { ...date, hour: "numeric", minute: "2-digit" }); }
  if (o.zone !== false) out += ` (${zoneLabel(w.tz, t)})`;
  if (w.sourceTz && w.sourceTz !== w.tz) {
    try { out += `, ${new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit", timeZone: w.sourceTz }).format(t)} ${w.sourceTz.split("/").pop()!.replace(/_/g, " ")} time`; } catch { /* unknown zone */ }
  }
  return out;
}

/** The whole time for a tooltip, in the person's locale: "Sent Thu, Dec 3, 2:30 AM (GMT+3)". */
export function whenTitle(w: When): string {
  const kind = whenWord(w.kind, Date.parse(w.at) <= Date.now());
  if (w.guessed) return `No date of its own. First seen ${localWhen(w)}`;
  return `${kind[0]!.toUpperCase()}${kind.slice(1)} ${localWhen(w)}`;
}

export const STALE_NOTE = "This tool has not updated recently, so this may be out of date";

const SERVER_CLOCK = /\b(Mon|Tue|Wed|Thu|Fri|Sat|Sun) (\d{1,2}) (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)( \d{4})?(,? (\d{2}):(\d{2}))?( (?:GMT|UTC)[+-]?\d*)?/;
/** A sentence the server wrote with its 24-hour clock ("Before the call (Mon 7 Dec 20:00 GMT+3)."), with that time in the person's own locale. */
export function localizeSentence(text: string, at: string | null | undefined): string {
  if (!at || !SERVER_CLOCK.test(text)) return text;
  const t = Date.parse(at);
  if (Number.isNaN(t)) return text;
  const timed = SERVER_CLOCK.exec(text)?.[5];
  const fmt = new Intl.DateTimeFormat(undefined, { weekday: "short", month: "short", day: "numeric", ...(timed ? { hour: "numeric", minute: "2-digit" } : {}) });
  return text.replace(SERVER_CLOCK, fmt.format(t));
}
