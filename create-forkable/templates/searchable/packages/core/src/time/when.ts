// The named times of one item (audit D, LAUNCH-CONTRACT): which time matters for its type,
// what it means (`kind`), every other time Searchable knows, and whether it is still ahead.
// Browser-safe, no I/O: the caller passes the row, the reader's zone and now.

import type { ItemFacets, ItemKind } from "../contract.js";
import type { Times, When, WhenKind } from "../api-types.js";
import { dueDayOf, ianaZone, clockText, dateInZone, dateOnlyOf, dayText, hhmm, isoInZone, offsetMinutes, relativeDay, relativeText, ymdInZone, zoneCity, zoneLabel } from "./format.js";

/** The parts of an item row the times come from (snake_case, as the database gives them). */
export interface TimeRow {
  kind: ItemKind;
  occurred_at: Date | string;
  updated_at?: Date | string | null;
  status?: string | null;
  facets: ItemFacets | Record<string, unknown>;
  /** Phase 2 columns; absent on older rows and on rows built in memory. */
  occurred_end?: Date | string | null;
  created_at_src?: Date | string | null;
  due_at?: Date | string | null;
  first_seen_at?: Date | string | null;
  first_seen_estimated?: boolean | null;
  last_synced_at?: Date | string | null;
  src_tz?: string | null;
  date_kind?: string | null;
  local_date?: string | null;
}

export interface TimeOpts {
  tz: string; now: number;
  /** The person's own addresses, every connected account's (lowercase): mail they wrote last is "sent", else "received". */
  self?: Set<string>;
}

const DONE = /^(done|completed?|closed|cancel+ed|canceled|resolved|solved|won|lost|closed ?won|closed ?lost|duplicate|archived)$/i;

const ms = (v: Date | string | null | undefined): number | null => {
  if (v === null || v === undefined || v === "") return null;
  const t = v instanceof Date ? v.getTime() : Date.parse(v);
  return Number.isNaN(t) ? null : t;
};

/** A task or deal no longer open: its due or close date is history, not a plan. */
export function isDone(r: TimeRow): boolean {
  const f = r.facets as Record<string, unknown>;
  const st = String(f.stateType ?? "").toLowerCase();
  if (st === "completed" || st === "canceled" || st === "cancelled") return true;
  const s = String(f.state ?? f.stage ?? r.status ?? "").trim();
  return !!s && DONE.test(s);
}

/** A plan has a readable day: its facet, or the due_at column a folded row carries. "closes" is never shown without one. */
const hasDay = (v: unknown, r: TimeRow) => !!(dueDayOf(v) ?? dueDayOf(r.due_at));

const WHEN_KINDS = new Set<string>(["sent", "received", "starts", "due", "closes", "created", "edited", "happened"]);
const kindOr = (k: string | null | undefined, d: WhenKind): WhenKind => (k && WHEN_KINDS.has(k) ? (k as WhenKind) : d);

/** Which kind of time a row's primary time is, before any value is read. */
export function whenKindOf(r: TimeRow, self?: Set<string>): WhenKind {
  const f = r.facets as Record<string, unknown>;
  switch (r.kind) {
    case "email_thread": {
      // who wrote the last message decides: the person (any of their accounts) sent it, anyone else's they received
      const last = typeof f.lastFrom === "string" ? f.lastFrom.trim().toLowerCase() : "";
      const addr = /<([^>]+)>/.exec(last)?.[1] ?? last;
      if (addr && self?.size) return self.has(addr) ? "sent" : "received";
      return "sent";
    }
    case "message": return "sent";
    case "event": return "starts";
    case "meeting_note": return "happened";
    case "task": return hasDay(f.due, r) && !isDone(r) ? "due" : kindOr(r.date_kind, "created");
    case "deal": return hasDay(f.closeDate, r) ? "closes" : kindOr(r.date_kind, "created");
    case "doc": return r.updated_at ? "edited" : kindOr(r.date_kind, "created");
    case "note": return kindOr(r.date_kind, "created");
    default: return r.updated_at ? "edited" : kindOr(r.date_kind, "created");
  }
}

/** Kinds whose occurred_at is the record's creation in every built-in pack. */
const CREATED_KINDS = new Set<ItemKind>(["task", "deal", "person", "company", "record", "note"]);

export interface TimeOf { when: When; times: Times; upcoming: boolean }

/** The named times of one row for a reader in `tz` at `now`. */
export function timeOf(r: TimeRow, o: TimeOpts): TimeOf {
  const { tz, now } = o;
  const f = r.facets as Record<string, unknown>;
  const occurred = ms(r.occurred_at) ?? now;
  const startRaw = r.kind === "event" || r.kind === "meeting_note" ? (f.start as string | undefined) : undefined;
  const happenedMs = ms(startRaw) ?? occurred;
  const endRaw = (r.occurred_end ?? (r.kind === "event" || r.kind === "meeting_note" ? (f.end as string | undefined) : undefined)) ?? null;
  const endMs = ms(endRaw);
  const dueRaw: unknown = r.kind === "task" ? f.due : r.kind === "deal" ? f.closeDate : undefined;
  // a due or close date is a day: kept as one, or (a source that sends a time with it) that time's day for the reader
  // a due or close date is a day, whatever shape the tool sent it in; the facet first, then the column (a folded row's filled date)
  const dueDate = (r.kind === "task" || r.kind === "deal") ? (dueDayOf(dueRaw) ?? (r.local_date ?? null) ?? dueDayOf(r.due_at)) : null;
  // all-day only when the source says so or gives a bare date: a meeting at 00:00 UTC is a meeting
  const allDay = r.kind === "event" && (!!r.local_date || f.allDay === true || (typeof startRaw === "string" && /^\d{4}-\d{2}-\d{2}$/.test(startRaw.trim())));
  const kind = whenKindOf(r, o.self);
  const srcTz = ianaZone(r.src_tz ?? (typeof f.timeZone === "string" ? f.timeZone : null));

  const iso = (t: number | null) => (t === null ? null : isoInZone(t, tz));
  const times: Times = {
    happened: allDay ? dateInZone(dateOnlyOf(startRaw) ?? ymdInZone(happenedMs, "UTC"), tz) : iso(happenedMs),
    end: endMs === null ? null : allDay ? dateInZone(ymdInZone(endMs, "UTC"), tz) : iso(endMs),
    created: iso(ms(r.created_at_src)) ?? (CREATED_KINDS.has(r.kind) ? iso(occurred) : null),
    edited: iso(ms(r.updated_at)),
    due: dueDate ? dateInZone(dueDate, tz) : null,
    firstSeen: iso(ms(r.first_seen_at)),
    lastSynced: iso(ms(r.last_synced_at)),
    ...(r.first_seen_estimated ? { firstSeenEstimated: true as const } : {}),
  };

  let at: string, human: string, dateOnly = false, upcoming: boolean, sourceTz: string | null = null;
  let lastDay: string | undefined;
  const today = ymdInZone(now, tz);
  if ((kind === "due" || kind === "closes") && dueDate) {
    dateOnly = true;
    at = dateInZone(dueDate, tz);
    human = `${relativeDay(dueDate, now, tz)}, ${dayText(dueDate, tz, now)}`;
    upcoming = dueDate >= today;
  } else if (allDay) {
    dateOnly = true;
    const d = r.local_date ?? dateOnlyOf(startRaw) ?? ymdInZone(happenedMs, "UTC");
    // Google's all-day end is the day after the last day
    // the end may come from the occurred_end column (a Date, or Postgres text from a raw query) or the facet: read it as an instant
    const endDay = endMs !== null ? dateOnlyOf(new Date(endMs).toISOString()) : null;
    const span = endDay && endDay > d ? ymdAdd(endDay, -1) : d;
    at = dateInZone(d, tz);
    human = `${relativeDay(d, now, tz)}, ${dayText(d, tz, now)}${span !== d ? ` to ${dayText(span, tz, now)}` : ""}, all day`;
    upcoming = span >= today;
    if (span !== d) lastDay = span;
  } else {
    const t = kind === "edited" ? (ms(r.updated_at) ?? happenedMs) : happenedMs;
    at = isoInZone(t, tz);
    const zl = zoneLabel(tz, t);
    if ((r.kind === "event" || r.kind === "meeting_note") && endMs !== null && endMs > t) {
      const sameDay = ymdInZone(endMs, tz) === ymdInZone(t, tz);
      human = `${relativeText(t, now, tz)}, ${clockText(t, tz, now)} to ${sameDay ? hhmm(endMs, tz) : clockText(endMs, tz, now)} ${zl}`;
    } else human = `${relativeText(t, now, tz)}, ${clockText(t, tz, now)} ${zl}`;
    // a record with no date of its own: say so, never pass first-seen off as when it happened (audit D-16)
    if (r.date_kind === "first_seen") human = `date unknown, first seen ${human}`;
    if (srcTz && offsetMinutes(srcTz, t) !== offsetMinutes(tz, t)) {
      sourceTz = srcTz;
      if (r.kind === "event") human += ` (${hhmm(t, srcTz)} ${zoneCity(srcTz)})`;
    }
    upcoming = t > now;
  }
  return { when: { at, kind, human, tz, sourceTz, dateOnly, ...(r.date_kind === "first_seen" ? { guessed: true } : {}), ...(lastDay ? { lastDay } : {}) }, times, upcoming };
}

function ymdAdd(ymd: string, n: number): string {
  const d = new Date(`${ymd}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

const zoneOk = new Map<string, boolean>();
function validZone(tz: string): boolean {
  let v = zoneOk.get(tz);
  if (v === undefined) { try { new Intl.DateTimeFormat("en-US", { timeZone: tz }); v = true; } catch { v = false; } zoneOk.set(tz, v); }
  return v;
}

/** Kinds whose time in a list is their last change when the source gives one (a doc, a contact). */
export const EDITED_KINDS = new Set<ItemKind>(["doc", "person", "company", "record"]);

/**
 * The moment a row sorts by in time order: the time `when` shows (an event's start, a doc's
 * last edit), except that a plan (due, closes) sorts by when it happened, never by its due date.
 * `MOMENT_SQL` in search/hybrid.ts is the same rule in SQL.
 */
export function sortMoment(r: TimeRow): number {
  const f = r.facets as Record<string, unknown>;
  const start = r.kind === "event" || r.kind === "meeting_note" ? ms(f.start as string | undefined) : null;
  if (start !== null) return start;
  if (EDITED_KINDS.has(r.kind)) return ms(r.updated_at) ?? ms(r.occurred_at) ?? 0;
  return ms(r.occurred_at) ?? 0;
}
