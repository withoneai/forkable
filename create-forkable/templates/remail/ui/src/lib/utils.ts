import { useEffect, useState } from "react";
import { clsx, type ClassValue } from "clsx";
import { extendTailwindMerge } from "tailwind-merge";
import type { Lane, VipTier } from "@remail/core/types";

// The type ladder (ui/src/index.css) adds text-8 ... text-28. Without telling
// tailwind-merge they are font sizes it reads them as colors, so
// cn("text-11", "text-muted-foreground") silently dropped the size.
const twMerge = extendTailwindMerge({
  extend: { classGroups: { "font-size": [{ text: ["8", "9", "10", "11", "13", "15", "28"] }] } },
});

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export const LANE_LABEL: Record<Lane, string> = {
  vip: "VIPs",
  goals: "Goals",
  reply: "Needs reply",
  other: "Other",
  screener: "New senders",
};

export const LANE_KEY: Record<Lane, string> = { vip: "V", goals: "G", reply: "R", other: "O", screener: "S" };

export const TIER_LABEL: Record<VipTier, string> = {
  inner: "Inner circle",
  key: "Key account",
  team: "Team",
};

export function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0]![0]!.toUpperCase();
  return (parts[0]![0]! + parts[parts.length - 1]![0]!).toUpperCase();
}

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

/** Short relative time: "now", "18m", "3h", "Mon", "Oct 3". */
export function fmtRelative(iso: string, now = Date.now()): string {
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return "";
  const diff = now - t;
  if (diff < MIN) return "now";
  if (diff < HOUR) return `${Math.floor(diff / MIN)}m`;
  if (diff < DAY) return `${Math.floor(diff / HOUR)}h`;
  if (diff < 7 * DAY) return new Date(t).toLocaleDateString(undefined, { weekday: "short" });
  return new Date(t).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

const clockOf = (d: Date) => d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
const sameDay = (a: Date, b: Date) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();

/** A mail list's time: the clock for today ("6:47 AM"), the weekday this week, then the date, and a short numeric date ("11/2/25") before this year. */
export function fmtListTime(iso: string, now = Date.now()): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const today = new Date(now);
  if (sameDay(d, today)) return clockOf(d);
  if (now - d.getTime() < 6 * DAY) return d.toLocaleDateString(undefined, { weekday: "short" });
  if (d.getFullYear() === today.getFullYear()) return d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
  return d.toLocaleDateString(undefined, { month: "numeric", day: "numeric", year: "2-digit" });
}

/** One message's time in a thread, always with the clock: "6:47 AM (3h ago)" today, "Mon, Dec 8, 6:47 AM" before, the year once it is not this year. */
export function fmtMessageTime(iso: string, now = Date.now()): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const today = new Date(now);
  if (sameDay(d, today)) {
    const ago = fmtRelative(iso, now);
    return ago === "now" ? `${clockOf(d)} (now)` : `${clockOf(d)} (${ago} ago)`;
  }
  const date = d.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric", ...(d.getFullYear() === today.getFullYear() ? {} : { year: "numeric" }) });
  return `${date}, ${clockOf(d)}`;
}

export function fmtClock(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });
}

export function fmtDateTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleString(undefined, { weekday: "short", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

export function fmtBytes(n: number | null): string {
  if (n == null) return "unknown";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

export function pct(p: number): string {
  return `${Math.round(p * 100)}%`;
}

export const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);
export const MOD = isMac ? "⌘" : "Ctrl";

/** Snooze targets for the menu. */
export function snoozeTargets(now = new Date()): { key: string; label: string; until: string }[] {
  const later = new Date(now);
  later.setHours(now.getHours() + 3, 0, 0, 0);
  const tomorrow = new Date(now);
  tomorrow.setDate(now.getDate() + 1);
  tomorrow.setHours(8, 0, 0, 0);
  const monday = new Date(now);
  const day = now.getDay();
  const add = day === 0 ? 1 : day === 1 ? 7 : 8 - day;
  monday.setDate(now.getDate() + add);
  monday.setHours(8, 0, 0, 0);
  return [
    { key: "later", label: "Later today", until: later.toISOString() },
    { key: "tomorrow", label: "Tomorrow", until: tomorrow.toISOString() },
    { key: "monday", label: "Monday", until: monday.toISOString() },
  ];
}

export function useMedia(query: string): boolean {
  const [match, setMatch] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const mq = window.matchMedia(query);
    const on = () => setMatch(mq.matches);
    on();
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, [query]);
  return match;
}

const ZONE_GENERIC: Record<string, string> = {
  "Pacific Time": "Pacific time", "Mountain Time": "Mountain time", "Central Time": "Central time", "Eastern Time": "Eastern time",
};

/** The city part of an IANA id, for the long form: "Los Angeles". */
export function zoneCity(tz: string): string {
  return (tz.split("/").pop() ?? tz).replace(/_/g, " ");
}

/**
 * A time zone by name, never the IANA id: "Pacific time", "Arabian time".
 * Falls back to the city ("Doha time") when the browser has no generic name.
 */
export function zoneName(tz: string | null | undefined): string {
  if (!tz) return "Local time";
  try {
    const part = new Intl.DateTimeFormat("en-US", { timeZone: tz, timeZoneName: "longGeneric" }).formatToParts(new Date()).find((p) => p.type === "timeZoneName")?.value;
    if (part && !/^GMT|^UTC/.test(part)) return ZONE_GENERIC[part] ?? part.replace(/ Time$/, " time").replace(/ Standard time$/, " time");
  } catch { /* an unknown id falls through to the city */ }
  return `${zoneCity(tz)} time`;
}

/** The picker form: "Pacific time (Los Angeles)". */
export function zoneLabel(tz: string): string {
  const name = zoneName(tz);
  const city = zoneCity(tz);
  return name.startsWith(city) ? name : `${name} (${city})`;
}

/** Every zone the browser knows, labelled by name, for a searchable Select. */
export function zoneOptions(current?: string | null): { value: string; label: string; text: string }[] {
  let ids: string[] = [];
  try { ids = (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.("timeZone") ?? []; } catch { ids = []; }
  if (ids.length === 0) ids = ["America/Los_Angeles", "America/Denver", "America/Chicago", "America/New_York", "Europe/London", "Europe/Paris", "Asia/Qatar", "Asia/Dubai", "Asia/Kolkata", "Asia/Singapore", "Asia/Tokyo", "Australia/Sydney"];
  if (current && !ids.includes(current)) ids = [current, ...ids];
  return ids.map((id) => ({ value: id, label: zoneLabel(id), text: `${zoneLabel(id)} ${id.replace(/_/g, " ")}` }));
}
