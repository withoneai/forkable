// The launch contract's shapes (docs/LAUNCH-CONTRACT.md) as MCP renders them:
// the envelope (asOf, tz, timeFilter, sort, freshness) and the Thing. Until the
// time and consolidation builders land theirs in core, a Thing is built here from
// one ResultRow (id = the item id, one member, sources from its platform plus the
// copies the search folded into it) and freshness from the sources table, so the
// tool surface is final and only gets richer when core exports more.

import type { ApiSource, ItemKind, ResultRow } from "@searchable/core";
import { PLATFORM_NAMES, plainSourceError } from "@searchable/core";

// ---------- time zones ----------

const ZONE_RE = /^[A-Za-z_]+(?:\/[A-Za-z0-9_+-]+){0,2}$/;
export function validZone(tz: string | undefined | null): string | null {
  if (!tz || tz.length > 64 || !ZONE_RE.test(tz)) return tz === "UTC" ? "UTC" : null;
  try { new Intl.DateTimeFormat("en-US", { timeZone: tz }); return tz; } catch { return null; }
}
export const serverZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";

/** Minutes east of UTC that `tz` is at `d`. */
export function offsetMinutes(d: Date, tz: string): number {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }).formatToParts(d);
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0);
  const asUtc = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour") % 24, get("minute"), get("second"));
  return Math.round((asUtc - Math.floor(d.getTime() / 1000) * 1000) / 60_000);
}

const pad = (n: number) => String(Math.abs(n)).padStart(2, "0");
const offsetText = (min: number) => `${min < 0 ? "-" : "+"}${pad(Math.trunc(Math.abs(min) / 60))}:${pad(Math.abs(min) % 60)}`;

/** An ISO time with the reader's offset, never Z ("2026-12-07T09:00:00-08:00"). */
export function isoIn(iso: string | null | undefined, tz: string): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const off = offsetMinutes(d, tz);
  const local = new Date(d.getTime() + off * 60_000);
  return `${local.toISOString().slice(0, 19)}${offsetText(off)}`;
}

/** "GMT+3", "GMT-8". */
function gmt(d: Date, tz: string): string {
  const off = offsetMinutes(d, tz);
  return `GMT${off < 0 ? "-" : "+"}${Math.trunc(Math.abs(off) / 60)}${Math.abs(off) % 60 ? `:${pad(Math.abs(off) % 60)}` : ""}`;
}

/** "in 4 days", "12 hours ago", "just now". */
export function relative(iso: string, now: Date): string {
  const ms = new Date(iso).getTime() - now.getTime();
  const abs = Math.abs(ms), future = ms > 0;
  const say = (n: number, unit: string) => `${future ? "in " : ""}${n} ${unit}${n === 1 ? "" : "s"}${future ? "" : " ago"}`;
  if (abs < 60_000) return "just now";
  if (abs < 3_600_000) return say(Math.round(abs / 60_000), "minute");
  if (abs < 86_400_000) return say(Math.round(abs / 3_600_000), "hour");
  if (abs < 45 * 86_400_000) return say(Math.round(abs / 86_400_000), "day");
  if (abs < 365 * 86_400_000) return say(Math.round(abs / (30 * 86_400_000)), "month");
  return say(Math.round(abs / (365 * 86_400_000)), "year");
}

/** "Mon 7 Dec 09:00 GMT-8" (the year when it is not this year; no clock for a date-only value). */
export function local(iso: string, tz: string, now: Date, dateOnly = false): string {
  const d = new Date(iso);
  const year = new Intl.DateTimeFormat("en-US", { timeZone: tz, year: "numeric" }).format(d) !== new Intl.DateTimeFormat("en-US", { timeZone: tz, year: "numeric" }).format(now);
  const date = new Intl.DateTimeFormat("en-GB", { timeZone: tz, weekday: "short", day: "numeric", month: "short", ...(year ? { year: "numeric" } : {}) }).format(d).replace(",", "");
  if (dateOnly) return date;
  const time = new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(d);
  return `${date} ${time} ${gmt(d, tz)}`;
}

export const human = (iso: string, tz: string, now: Date, dateOnly = false) => `${relative(iso, now)}, ${local(iso, tz, now, dateOnly)}`;

// ---------- time words for since / until / time (A-10) ----------

/** Midnight of the local day `d` is in, as a Date. */
function startOfLocalDay(d: Date, tz: string): Date {
  const off = offsetMinutes(d, tz);
  const local = new Date(d.getTime() + off * 60_000);
  local.setUTCHours(0, 0, 0, 0);
  const guess = new Date(local.getTime() - off * 60_000);
  return new Date(local.getTime() - offsetMinutes(guess, tz) * 60_000);
}
const addDays = (d: Date, n: number, tz: string) => startOfLocalDay(new Date(d.getTime() + n * 86_400_000 + 12 * 3_600_000), tz);
const DAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const localWeekday = (d: Date, tz: string) => DAYS.indexOf(new Intl.DateTimeFormat("en-US", { timeZone: tz, weekday: "long" }).format(d).toLowerCase());

export interface Window { from: Date | null; to: Date | null; phrase: string }

/**
 * Reads a time phrase into a window in the reader's zone. Backward and forward:
 * today, tomorrow, yesterday, this/next/last week, this/next/last month, monday
 * (the coming one, or with prefer "past" the last one; "last monday" the one before), next 14d / +14d (ahead), 14d /
 * last 14d (behind), an ISO date, "2026-12-01..2026-12-08". Null when it is none
 * of these, so the caller can hand it to the query parser instead.
 */
export function readWindow(input: string, tz: string, now: Date, prefer: "past" | "future" = "future"): Window | null {
  const t = input.trim().toLowerCase().replace(/\s+/g, " ").replace(/^the /, "");
  const today = startOfLocalDay(now, tz);
  const mondayOf = (d: Date) => addDays(d, -((localWeekday(d, tz) + 6) % 7), tz);
  const firstOfMonth = (d: Date, delta: number) => {
    const parts = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit" }).format(d).split("-").map(Number);
    let y = parts[0]!, m = parts[1]! - 1 + delta;
    y += Math.floor(m / 12); m = ((m % 12) + 12) % 12;
    const noon = new Date(Date.UTC(y, m, 1, 12));
    return startOfLocalDay(noon, tz);
  };
  const w = (from: Date | null, to: Date | null): Window => ({ from, to, phrase: input.trim() });
  if (t === "now") return w(now, null);
  if (t === "today") return w(today, addDays(today, 1, tz));
  if (t === "tomorrow") return w(addDays(today, 1, tz), addDays(today, 2, tz));
  if (t === "yesterday") return w(addDays(today, -1, tz), today);
  if (t === "this week") return w(mondayOf(today), addDays(mondayOf(today), 7, tz));
  if (t === "next week") return w(addDays(mondayOf(today), 7, tz), addDays(mondayOf(today), 14, tz));
  if (t === "last week") return w(addDays(mondayOf(today), -7, tz), mondayOf(today));
  if (t === "this month") return w(firstOfMonth(now, 0), firstOfMonth(now, 1));
  if (t === "next month") return w(firstOfMonth(now, 1), firstOfMonth(now, 2));
  if (t === "last month") return w(firstOfMonth(now, -1), firstOfMonth(now, 0));
  let m = /^(?:next |\+)(\d{1,3}) ?(d|day|days|w|week|weeks)$/.exec(t);
  if (m) { const n = Number(m[1]) * (m[2]!.startsWith("w") ? 7 : 1); return w(now, addDays(today, n + 1, tz)); }
  m = /^(?:last |past )?(\d{1,3}) ?(d|day|days|w|week|weeks|m|month|months)( ago)?$/.exec(t);
  if (m) { const n = Number(m[1]) * (m[2]!.startsWith("w") ? 7 : m[2]!.startsWith("m") ? 30 : 1); return w(addDays(today, -n, tz), null); }
  m = /^(last |next |this |on )?(mon|tue|wed|thu|fri|sat|sun)[a-z]*$/.exec(t);
  if (m) {
    const want = DAYS.findIndex((d) => d.startsWith(m![2]!));
    const cur = localWeekday(now, tz);
    let delta = (want - cur + 7) % 7;
    // "since monday" is the last one; a window or until "monday" is the coming one
    if (m[1] === "last " || (!m[1] && prefer === "past" && delta > 0)) delta = delta === 0 ? (m[1] === "last " ? -7 : 0) : delta - 7;
    else if (m[1] === "next " && delta === 0) delta = 7;
    const day = addDays(today, delta, tz);
    return w(day, addDays(day, 1, tz));
  }
  m = /^(\d{4}-\d{2}-\d{2})(?:\.\.|\s+to\s+)(\d{4}-\d{2}-\d{2})$/.exec(t);
  if (m) { const a = startOfLocalDay(new Date(`${m[1]}T12:00:00Z`), tz), b = startOfLocalDay(new Date(`${m[2]}T12:00:00Z`), tz); return w(a, addDays(b, 1, tz)); }
  m = /^(\d{4}-\d{2}-\d{2})$/.exec(t);
  if (m) { const a = startOfLocalDay(new Date(`${m[1]}T12:00:00Z`), tz); return w(a, addDays(a, 1, tz)); }
  if (/^\d{4}-\d{2}-\d{2}t\d{2}:\d{2}/.test(t)) { const d = new Date(input.trim()); if (!Number.isNaN(d.getTime())) return w(d, d); }
  return null;
}

export const TIME_HELP = "Use today, tomorrow, yesterday, this week, next week, last week, this month, a weekday (monday), next 14d or +14d (ahead), 14d or last 14d (behind), a date (2026-12-01) or a range (2026-12-01..2026-12-08).";

// ---------- the Thing ----------

import type { When } from "@searchable/core";
export type { When, WhenKind } from "@searchable/core";
export interface ThingSource { platform: string; account: string | null; count: number }
export interface ThingMember { id: string; platform: string; account: string | null; role: string; title: string; kind?: string; at?: string | null; mergedBecause: null | { rule: string; detail: string; confidence: number } }
export interface Thing {
  id: string; kind: ItemKind; title: string; url: string;
  when: When; times: { happened: string | null; end: string | null; created: string | null; edited: string | null; due: string | null; firstSeen: string | null; lastSynced: string | null };
  position: null | { in: string; n: number; of: number; prev: string | null; next: string | null };
  stale: boolean; upcoming: boolean;
  sources: ThingSource[]; members: ThingMember[];
  mergedBecause: null; confidence: number; best: string; conflicts: unknown[];
  snippet: string | null; entityIds: string[]; facets: Record<string, unknown>;
  people: { name: string; email: string | null; role: string }[];
  /** Deprecated alias of sources (one release). */
  alsoIn?: string[];
  thingId?: string;
}

/** "Gmail · dana@acme.com" -> "dana@acme.com"; a plain "Attio" has no account. */
export const accountOf = (sourceName: string): string | null => {
  const i = sourceName.indexOf(" · ");
  return i >= 0 ? sourceName.slice(i + 3).trim() || null : null;
};
export const platformName = (p: string) => PLATFORM_NAMES[p] ?? p;

// A row's time comes from core (`row.when`, `row.times`, packages/core/src/time/when.ts): its kind (sent or received
// by who wrote last, starts, due, closes), the day a close or due date means in any shape, and the reader's zone.

export function toThing(r: ResultRow, o: { tz: string; now: Date; url: string; emails: Map<string, string>; selfIds?: Set<string>; staleSources?: Set<string> }): Thing {
  const when = r.when;
  const f = r.facets as Record<string, unknown>;
  const account = accountOf(r.sourceName);
  const also = (r.alsoIn ?? []).filter((p) => p !== r.platform);
  const sources: ThingSource[] = [{ platform: r.platform, account, count: Math.max(1, r.groupCount - also.length) }, ...also.map((p) => ({ platform: p, account: null, count: 1 }))];
  const facets = usefulFacets(r.kind, f);
  return {
    id: r.id, kind: r.kind, title: r.title, url: o.url, when,
    times: r.times,
    position: r.position ?? null,
    stale: r.stale || (o.staleSources?.has(r.sourceId) ?? false),
    upcoming: r.upcoming,
    sources,
    members: [{ id: r.id, platform: r.platform, account, role: "record", title: r.title, kind: r.kind, at: when.at, mergedBecause: null }],
    mergedBecause: null, confidence: 1, best: r.id, conflicts: [],
    snippet: r.snippet ? r.snippet.replace(/\s+/g, " ").slice(0, 280) : null,
    // core's entityIds (a deal's company and people, linked by consolidation) plus the row's people
    entityIds: [...new Set([...((r as { entityIds?: string[] }).entityIds ?? []), ...r.people.map((p) => p.entityId)])],
    facets,
    people: r.people.filter((p) => p.role !== "about" && p.role !== "is").slice(0, 8).map((p) => ({ name: p.name, email: o.emails.get(p.entityId) ?? null, role: p.role })),
    ...(also.length ? { alsoIn: also } : {}),
  };
}

// ---------- freshness ----------

export type FreshState = "current" | "behind" | "needs_sign_in" | "failing" | "never_synced";
export interface Freshness { source: string; platform: string; account: string | null; state: FreshState; lastSyncedAt: string | null; note: string | null; sourceId: string }

const BEHIND_MS = 6 * 3_600_000;

export function freshnessOf(list: ApiSource[], tz: string, now: Date): Freshness[] {
  return list.map((s) => {
    const h = s.health;
    const account = s.connectionLabel && s.connectionLabel !== "Acme sample" ? s.connectionLabel : null;
    const label = `${platformName(s.platform)}${s.profile.title && !s.profile.title.toLowerCase().startsWith(platformName(s.platform).toLowerCase()) ? ` ${s.profile.title.toLowerCase()}` : s.profile.title ? ` ${s.profile.title.slice(platformName(s.platform).length).trim().toLowerCase()}` : ""}${account ? `, ${account}` : ""}`.replace(/\s+/g, " ").trim();
    const last = h.lastSuccessAt;
    const since = last ? local(last, tz, now, true) : null;
    let state: FreshState, note: string | null = null;
    if (!last && (h.status === "new" || h.status === "syncing")) { state = "never_synced"; note = "first read still running"; }
    else if (h.status === "auth_needed") { state = "needs_sign_in"; note = `needs sign-in${since ? `, last updated ${since}` : ", never updated"}. Reconnect it in Searchable, Settings, Sources`; }
    else if (h.status === "grant_blocked" || h.status === "awaiting_grant") { state = "needs_sign_in"; note = "not allowed in your One access. Allow it in Searchable, Settings, Sources"; }
    else if (h.status === "error" || h.status === "degraded") { state = "failing"; note = `${h.lastError ? `failing: ${plainSourceError(h.lastError, platformName(s.platform))}` : "failing"}${since ? `, last good update ${since}` : ""}`; }
    else if (h.status === "paused") { state = "behind"; note = `paused${since ? ` since ${since}` : ""}`; }
    else if (!last) { state = "never_synced"; note = "never updated"; }
    else if (now.getTime() - new Date(last).getTime() > BEHIND_MS) { state = "behind"; note = `last updated ${relative(last, now)}`; }
    else state = "current";
    return { source: label, platform: s.platform, account, state, lastSyncedAt: isoIn(last, tz), note, sourceId: s.id };
  });
}

/** One line: "All 23 sources current (newest update 4 minutes ago)." or what is not. */
export function freshnessLine(fr: Freshness[], now: Date): string {
  if (!fr.length) return "Nothing is connected yet.";
  const bad = fr.filter((f) => f.state !== "current");
  if (!bad.length) {
    const newest = fr.map((f) => f.lastSyncedAt).filter((x): x is string => !!x).sort().pop();
    return `All ${fr.length} sources current${newest ? ` (newest update ${relative(newest, now)})` : ""}.`;
  }
  const shown = bad.slice(0, 4).map((f) => `${f.source} ${f.note ?? f.state.replace(/_/g, " ")}`);
  return `${fr.length - bad.length} of ${fr.length} sources current. Not current: ${shown.join("; ")}${bad.length > 4 ? `; and ${bad.length - 4} more (list_sources)` : ""}.`;
}

export const asOfLine = (now: Date, tz: string) => `As of ${local(now.toISOString(), tz, now)} (${tz}).`;

// ---------- facets an agent can use, per kind ----------

const KEEP: Partial<Record<ItemKind, string[]>> = {
  deal: ["stage", "amount", "currency", "closeDate", "pipeline", "owner", "companyName"],
  event: ["allDay", "location", "joinUrl", "selfResponse", "organizerEmail", "attendees", "recurring", "calendar"],
  task: ["key", "state", "assignee", "priority", "due", "project", "team"],
  message: ["channel", "channelType", "replyCount", "isReply", "threadId"],
  email_thread: ["messageCount", "unread", "hasAttachment", "lastFrom", "folder"],
  person: ["email", "phone", "jobTitle", "companyName", "companyDomain", "location"],
  company: ["domain", "industry", "size", "location"],
  doc: ["parentTitle", "editedBy"],
  meeting_note: ["durationMin", "takeaways", "attendees"],
  note: ["parentKind", "parentTitle"],
};
const opaque = (v: unknown) => typeof v === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-|^\d{5,}$/i.test(v);

/** The facets worth a token: per-kind fields, attendees as name, email and answer, no raw ids. */
export function usefulFacets(kind: ItemKind, f: Record<string, unknown>): Record<string, unknown> {
  const keep = KEEP[kind];
  if (!keep) return {};
  const out: Record<string, unknown> = {};
  for (const k of keep) {
    let v = f[k];
    if (v === undefined || v === null || v === "" || opaque(v)) continue;
    if (k === "attendees" && Array.isArray(v)) {
      v = (v as Record<string, unknown>[]).slice(0, 10).map((a) => prune({ name: a.name ?? a.displayName ?? null, email: a.email ?? null, response: a.response ?? a.responseStatus ?? null, organizer: a.organizer === true ? true : null }));
    }
    if (k === "takeaways" && Array.isArray(v)) v = v.slice(0, 5);
    out[k] = v;
  }
  return out;
}

// ---------- compact output (Claude Code gives its model structuredContent only) ----------

/** Drops nulls, empty arrays and objects, and defaults, so a result costs fewer tokens. Shape stays the contract's. */
export function prune<T>(v: T): T {
  if (Array.isArray(v)) return v.map(prune) as T;
  if (!v || typeof v !== "object") return v;
  const out: Record<string, unknown> = {};
  for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
    if (x === null || x === undefined) continue;
    if (Array.isArray(x) && !x.length) continue;
    const p = prune(x);
    if (p && typeof p === "object" && !Array.isArray(p) && !Object.keys(p).length) continue;
    out[k] = p;
  }
  return out as T;
}

/**
 * A Thing as MCP sends it: defaults left out (confidence 1, best = itself, stale and
 * upcoming false), one-member lists left out (the thing is that record), when.tz
 * left out (the envelope has it), people capped. Members appear when a thing has
 * more than one record.
 */
export function compactThing(t: Thing): Record<string, unknown> {
  const { members, confidence, best, mergedBecause: _mb, conflicts, stale, upcoming, when, sources, times, facets, ...rest } = t;
  const { tz: _tz, ...w } = when;
  const { happened, ...otherTimes } = times;
  return prune({
    ...rest,
    when: w,
    // happened only when it is not when.at; entityIds stay (get_entity takes them)
    times: { ...(happened && happened !== when.at ? { happened } : {}), ...otherTimes },
    facets: Object.fromEntries(Object.entries(facets).filter(([, v]) => v !== false)),
    sources: sources.length === 1 && sources[0]!.count === 1 ? [{ platform: sources[0]!.platform, account: sources[0]!.account }] : sources,
    ...(members.length > 1 ? { members, best, confidence } : {}),
    ...(conflicts.length ? { conflicts } : {}),
    ...(stale ? { stale } : {}),
    ...(upcoming ? { upcoming } : {}),
    people: t.people.slice(0, 6),
  });
}

/** Freshness as MCP sends it: every source not current, and a count of the rest. */
export function compactFreshness(fr: { state: string; sourceId?: string; sourceIds?: string[] }[]): { current: string; notCurrent: Record<string, unknown>[] } {
  const bad = fr.filter((f) => f.state !== "current").map(({ sourceId: _s, sourceIds: _ss, ...x }) => prune(x as Record<string, unknown>));
  return { current: `${fr.length - bad.length} of ${fr.length} sources current`, notCurrent: bad };
}

/** A thing as a one-line reference (lists inside a card): id, title, kind, where, when. */
export function refThing(t: Thing): Record<string, unknown> {
  const { tz: _tz, ...w } = t.when;
  return prune({ id: t.id, title: t.title, kind: t.kind, platform: t.sources[0]?.platform, also: t.sources.slice(1).map((x) => x.platform), when: w, upcoming: t.upcoming || null });
}
