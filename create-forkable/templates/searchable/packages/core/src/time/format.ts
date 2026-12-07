// Times written for people and agents (audit D, LAUNCH-CONTRACT). Browser-safe, no I/O.
//
// The database keeps instants in UTC. Everything that leaves Searchable is written in the
// reader's zone: ISO 8601 with that zone's offset ("2026-12-03T02:30:00+03:00"), never Z,
// and a short human form ("12 hours ago, Thu 3 Dec 02:30 GMT+3"). A date with no time of
// day (an all-day event, a due or close date) stays that calendar date in every zone.

import { zoneOr } from "../query/dates.js";

export { zoneOr };

const DAY = 86_400_000;
const fmts = new Map<string, Intl.DateTimeFormat>();
function parts(tz: string, t: number): { y: number; mo: number; d: number; h: number; mi: number; s: number; wd: number } {
  let f = fmts.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", weekday: "short" });
    fmts.set(tz, f);
  }
  const p: Record<string, string> = {};
  for (const x of f.formatToParts(new Date(t))) if (x.type !== "literal") p[x.type] = x.value;
  return { y: Number(p.year), mo: Number(p.month), d: Number(p.day), h: Number(p.hour) % 24, mi: Number(p.minute), s: Number(p.second), wd: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(p.weekday!) };
}

/** The zone's offset from UTC at instant t, in minutes. */
export function offsetMinutes(tz: string, t: number): number {
  const p = parts(tz, t);
  const wall = Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi, p.s);
  return Math.round((wall - Math.floor(t / 1000) * 1000) / 60_000);
}

const pad = (n: number, w = 2) => String(Math.abs(n)).padStart(w, "0");
function offsetText(min: number, colon = true): string {
  const sign = min < 0 ? "-" : "+";
  return `${sign}${pad(Math.floor(Math.abs(min) / 60))}${colon ? ":" : ""}${pad(Math.abs(min) % 60)}`;
}

function toMs(v: Date | string | number): number {
  return v instanceof Date ? v.getTime() : typeof v === "number" ? v : Date.parse(v);
}

/** "2026-12-03T02:30:00+03:00": the instant written in tz with its offset. */
export function isoInZone(v: Date | string | number, tz: string): string {
  const t = toMs(v);
  const p = parts(tz, t);
  return `${p.y}-${pad(p.mo)}-${pad(p.d)}T${pad(p.h)}:${pad(p.mi)}:${pad(p.s)}${offsetText(offsetMinutes(tz, t))}`;
}

/** A calendar date ("2026-12-22") as that day's start in tz, with the offset. */
export function dateInZone(ymd: string, tz: string): string {
  const [y, m, d] = ymd.split("-").map(Number) as [number, number, number];
  const guess = Date.UTC(y, m - 1, d);
  const off = offsetMinutes(tz, guess - offsetMinutes(tz, guess) * 60_000);
  return `${ymd}T00:00:00${offsetText(off)}`;
}

/** "GMT+3", "GMT-8", "GMT+5:30", "GMT". */
export function zoneLabel(tz: string, t: number = Date.now()): string {
  const m = offsetMinutes(tz, t);
  if (m === 0) return "GMT";
  const h = Math.trunc(Math.abs(m) / 60), mm = Math.abs(m) % 60;
  return `GMT${m < 0 ? "-" : "+"}${h}${mm ? `:${pad(mm)}` : ""}`;
}

/** "Los Angeles" for America/Los_Angeles; the zone itself for UTC. */
export function zoneCity(tz: string): string {
  if (/^(UTC|GMT|Etc\/)/i.test(tz)) return "UTC";
  return (tz.split("/").pop() ?? tz).replace(/_/g, " ");
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const WD = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** "Thu 3 Dec 02:30" (and the year when it is not the reader's current year). */
export function clockText(t: number, tz: string, now: number): string {
  const p = parts(tz, t);
  const year = p.y !== parts(tz, now).y ? ` ${p.y}` : "";
  return `${WD[p.wd]} ${p.d} ${MONTHS[p.mo - 1]}${year} ${pad(p.h)}:${pad(p.mi)}`;
}

/** "02:30" */
export function hhmm(t: number, tz: string): string { const p = parts(tz, t); return `${pad(p.h)}:${pad(p.mi)}`; }

/** "Tue 22 Dec" for a calendar date (and the year when not the current one in tz). */
export function dayText(ymd: string, tz: string, now: number): string {
  const [y, m, d] = ymd.split("-").map(Number) as [number, number, number];
  const wd = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return `${WD[wd]} ${d} ${MONTHS[m - 1]}${y !== parts(tz, now).y ? ` ${y}` : ""}`;
}

/** The calendar date of an instant in tz: "2026-12-03". */
export function ymdInZone(t: number, tz: string): string { const p = parts(tz, t); return `${p.y}-${pad(p.mo)}-${pad(p.d)}`; }

const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;

/** "just now", "12 minutes ago", "12 hours ago", "yesterday", "3 days ago", "in 4 days", "2 months ago". */
export function relativeText(t: number, now: number, tz: string): string {
  const diff = t - now;
  const a = Math.abs(diff);
  const ago = (s: string) => (diff < 0 ? `${s} ago` : `in ${s}`);
  if (a < 60_000) return diff < 0 ? "just now" : "in a moment";
  if (a < 3_600_000) return ago(plural(Math.round(a / 60_000), "minute"));
  // under a day and on the same calendar day: hours; otherwise count calendar days in the reader's zone
  const days = calendarDays(ymdInZone(t, tz), ymdInZone(now, tz));
  if (days === 0 || a < 6 * 3_600_000) return ago(plural(Math.max(1, Math.round(a / 3_600_000)), "hour"));
  return dayWords(days);
}

/** Days from b to a (calendar dates). */
export function calendarDays(a: string, b: string): number {
  return Math.round((Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / DAY);
}

function dayWords(days: number): string {
  if (days === 0) return "today";
  if (days === -1) return "yesterday";
  if (days === 1) return "tomorrow";
  const a = Math.abs(days);
  const s = a < 14 ? plural(a, "day") : a < 60 ? plural(Math.round(a / 7), "week") : a < 730 ? plural(Math.round(a / 30.44), "month") : plural(Math.round(a / 365.25), "year");
  return days < 0 ? `${s} ago` : `in ${s}`;
}

/** "today", "in 3 days" for a calendar date against today in tz. */
export function relativeDay(ymd: string, now: number, tz: string): string {
  return dayWords(calendarDays(ymd, ymdInZone(now, tz)));
}

/** A calendar date in a stored value: "2026-12-22", or an instant at exactly UTC midnight (how all-day and date-only values are kept). */
export function dateOnlyOf(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const m = /^(\d{4}-\d{2}-\d{2})(?:T00:00(?::00(?:\.0+)?)?(?:Z|\+00:00))?$/.exec(v.trim());
  return m ? m[1]! : null;
}

/** Outlook names zones the Windows way ("Pacific Standard Time"): the IANA name for the common ones. */
const WINDOWS_ZONES: Record<string, string> = {
  "UTC": "UTC", "GMT Standard Time": "Europe/London", "Greenwich Standard Time": "Atlantic/Reykjavik",
  "W. Europe Standard Time": "Europe/Berlin", "Romance Standard Time": "Europe/Paris", "Central Europe Standard Time": "Europe/Budapest",
  "Central European Standard Time": "Europe/Warsaw", "E. Europe Standard Time": "Europe/Chisinau", "FLE Standard Time": "Europe/Kiev",
  "GTB Standard Time": "Europe/Bucharest", "Russian Standard Time": "Europe/Moscow", "Turkey Standard Time": "Europe/Istanbul",
  "Israel Standard Time": "Asia/Jerusalem", "Egypt Standard Time": "Africa/Cairo", "South Africa Standard Time": "Africa/Johannesburg",
  "Arab Standard Time": "Asia/Riyadh", "Arabic Standard Time": "Asia/Baghdad", "Arabian Standard Time": "Asia/Dubai",
  "Iran Standard Time": "Asia/Tehran", "Pakistan Standard Time": "Asia/Karachi", "India Standard Time": "Asia/Kolkata",
  "Bangladesh Standard Time": "Asia/Dhaka", "SE Asia Standard Time": "Asia/Bangkok", "China Standard Time": "Asia/Shanghai",
  "Singapore Standard Time": "Asia/Singapore", "Taipei Standard Time": "Asia/Taipei", "Tokyo Standard Time": "Asia/Tokyo",
  "Korea Standard Time": "Asia/Seoul", "AUS Eastern Standard Time": "Australia/Sydney", "E. Australia Standard Time": "Australia/Brisbane",
  "Cen. Australia Standard Time": "Australia/Adelaide", "W. Australia Standard Time": "Australia/Perth", "New Zealand Standard Time": "Pacific/Auckland",
  "Hawaiian Standard Time": "Pacific/Honolulu", "Alaskan Standard Time": "America/Anchorage", "Pacific Standard Time": "America/Los_Angeles",
  "Mountain Standard Time": "America/Denver", "US Mountain Standard Time": "America/Phoenix", "Central Standard Time": "America/Chicago",
  "Eastern Standard Time": "America/New_York", "Atlantic Standard Time": "America/Halifax", "Newfoundland Standard Time": "America/St_Johns",
  "SA Pacific Standard Time": "America/Bogota", "Pacific SA Standard Time": "America/Santiago", "E. South America Standard Time": "America/Sao_Paulo",
  "Argentina Standard Time": "America/Buenos_Aires", "Central Standard Time (Mexico)": "America/Mexico_City", "Canada Central Standard Time": "America/Regina",
};

/** A zone name to IANA: an IANA name as is, a Windows name through the table, else null. */
export function ianaZone(tz: string | null | undefined): string | null {
  if (!tz) return null;
  const t = tz.trim();
  const mapped = WINDOWS_ZONES[t] ?? t;
  try { new Intl.DateTimeFormat("en-US", { timeZone: mapped }); return mapped; } catch { return null; }
}

/**
 * The day a close or due date means, from any shape a tool sends it in (audit D, round 3): a bare date
 * ("2026-12-18"), midnight UTC, a zone's midnight sent as an instant ("2026-12-17T21:00:00Z" from a
 * Asia/Qatar portal is the 18th), epoch seconds or milliseconds as a number or a numeric string. An instant is
 * the UTC day nearest to it, so a portal's midnight anywhere from UTC-12 to UTC+12 lands on its own day.
 */
export function dueDayOf(v: unknown): string | null {
  const bare = dateOnlyOf(v);
  if (bare) return bare;
  if (v === null || v === undefined || v === "" || typeof v === "boolean") return null;
  let t: number | null = null;
  if (v instanceof Date) t = v.getTime();
  else if (typeof v === "number" || (typeof v === "string" && /^-?\d+(\.\d+)?$/.test(v.trim()))) {
    const n = Number(v);
    t = Math.abs(n) < 1e11 ? n * 1000 : n;
  } else if (typeof v === "string") {
    // an instant with a zone in any spelling (ISO, or Postgres text "2026-12-17 21:00:00-05"); a zone-less one is UTC
    const x = v.trim();
    const zoned = /([zZ]|[+-]\d{2}(:?\d{2})?)$/.test(x);
    const p = Date.parse(zoned ? x.replace(/ (\d{2}:)/, "T$1").replace(/([+-]\d{2})$/, "$1:00") : `${x.replace(" ", "T")}Z`);
    t = Number.isNaN(p) ? null : p;
  }
  if (t === null || !Number.isFinite(t)) return null;
  // the UTC day nearest the instant: half a day forward, then the day it falls in
  return new Date(Math.floor((t + 43_200_000) / 86_400_000) * 86_400_000).toISOString().slice(0, 10);
}
