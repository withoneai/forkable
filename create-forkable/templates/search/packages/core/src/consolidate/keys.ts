// Identity keys of an item (consolidation, audit C phase 1 and 6). Exact keys only make a
// thing on their own: the same record through two connections (copy), the same calendar
// invite instance (ical), the same email message (msgid). Keys come from the stored raw
// record, so computing them never calls a tool. A profile can declare its own keys with an
// `identity` block (docs/profiles.md); built-in platforms have theirs here.

import { resolvePath } from "../expr/path.js";

export type KeyStrength = "exact" | "strong" | "weak";
export interface IdentityKey { key: string; strength: KeyStrength }
/** What a key means, for the sentence a person reads ("same calendar invite"). */
export type KeyRule = "copy" | "ical" | "message_id" | "url" | "issue_key";

/** One key a profile (or the built-in table) declares: a namespace and where its value is. */
export interface IdentitySpec {
  ns: "ical" | "msgid" | "url" | "issue" | "series";
  /** Paths in the raw record (`item.`, `detail.`, `partition.`), every value found is a key. */
  paths: string[];
  strength?: KeyStrength;
  /** Add the item's start to the key: one invite id covers every instance of a series. */
  withStart?: boolean;
  /** Lowercase the value (ids that differ only in case are one id). */
  lower?: boolean;
}

/** Built-in identity of the shipped packs, keyed by platform. A profile's own `identity` wins. */
export const BUILTIN_IDENTITY: Record<string, IdentitySpec[]> = {
  "google-calendar": [{ ns: "ical", paths: ["item.iCalUID"], withStart: true }],
  "outlook-calendar": [{ ns: "ical", paths: ["item.iCalUId"], withStart: true }],
  gmail: [{ ns: "msgid", paths: ["detail.messages[].payload.headers[name=Message-ID].value", "detail.messages[].payload.headers[name=Message-Id].value", "detail.messages[].payload.headers[name=Message-id].value"], lower: true }],
  "outlook-mail": [{ ns: "msgid", paths: ["item.internetMessageId"], lower: true }],
};

/** The series a recurring event belongs to (weak: it groups rows, never makes one thing of two meetings). */
const SERIES_PATHS: Record<string, string> = { "google-calendar": "item.recurringEventId", "outlook-calendar": "item.seriesMasterId" };

/**
 * A link that names one record, in a form every tool writes the same way: a Drive file, a Notion
 * page, a Linear issue or doc, a GitHub issue or pull request, a Figma file. Null for any other
 * link (a meeting link or a website is not a record's identity).
 */
export function recordLink(u: string): string | null {
  let url: URL;
  try { url = new URL(u.trim().replace(/[).,;>\]]+$/, "")); } catch { return null; }
  const h = url.hostname.toLowerCase().replace(/^www\./, ""), p = url.pathname;
  let m: RegExpMatchArray | null;
  if ((h === "docs.google.com" || h === "drive.google.com") && (m = p.match(/\/d\/([A-Za-z0-9_-]{20,})/))) return `gdrive:${m[1]}`;
  if (h === "drive.google.com" && url.searchParams.get("id")) return `gdrive:${url.searchParams.get("id")}`;
  if (/(^|\.)notion\.(so|site|com)$/.test(h) && (m = p.replace(/-/g, "").match(/([0-9a-f]{32})(?:$|\/|\?)/i))) return `notion:${m[1]!.toLowerCase()}`;
  if (h === "linear.app" && (m = p.match(/\/issue\/([A-Za-z][A-Za-z0-9]{0,9}-\d{1,6})/))) return `issue:${m[1]!.toUpperCase()}`;
  if (h === "linear.app" && (m = p.match(/\/document\/(?:[^/]*-)?([0-9a-f]{12})(?:$|\/)/i))) return `linear-doc:${m[1]!.toLowerCase()}`;
  if (h === "github.com" && (m = p.match(/^\/([^/]+)\/([^/]+)\/(?:issues|pull)\/(\d+)/))) return `gh:${m[1]!.toLowerCase()}/${m[2]!.toLowerCase()}#${m[3]}`;
  if (/(^|\.)figma\.com$/.test(h) && (m = p.match(/^\/(?:file|design|board|proto)\/([A-Za-z0-9]{10,})/))) return `figma:${m[1]}`;
  return null;
}

const ISSUE_KEY = /\b([A-Z][A-Z0-9]{1,9}-\d{1,6})\b/g;
const URLS = /https?:\/\/[^\s<>"')\]]+/g;

/** Records a message, mail or note links to or names: Drive and Notion links, issue keys ("ACME-311"). */
export function mentionKeys(body: string, own: Set<string>): string[] {
  const out = new Set<string>();
  const text = body.slice(0, 50_000);
  for (const u of text.match(URLS) ?? []) { const k = recordLink(u); if (k && !own.has(k)) out.add(`mention:${k}`); }
  for (const m of text.matchAll(ISSUE_KEY)) { const k = `issue:${m[1]}`; if (!own.has(k)) out.add(`mention:${k}`); }
  return [...out].slice(0, 40);
}

/** A key shared by more items than this is not identifying (bad data, a template id): it is ignored. */
export const MAX_FANOUT = 12;

export interface KeyInput {
  platform: string;
  externalId: string;
  kind: string;
  /** The normalized start (facets.start, else occurredAt), ISO. */
  start: string | null;
  raw: { item?: unknown; detail?: unknown; partition?: unknown } | null;
  identity?: IdentitySpec[] | null;
  /** The record's own link, its issue key (Linear's key facet), and the text a mention is read from. */
  url?: string | null;
  issueKey?: string | null;
  body?: string | null;
}

/** Kinds whose text can name another record (a Slack message linking a Drive doc, a mail naming ACME-311). */
const MENTIONING = new Set(["message", "email_thread", "note", "meeting_note", "doc", "task", "record"]);

function clean(v: unknown): string | null {
  if (typeof v !== "string" && typeof v !== "number") return null;
  const s = String(v).trim().replace(/^<|>$/g, "");
  return s.length >= 4 && s.length <= 500 ? s : null;
}

/** The instant of a start, minute precision, so "2026-11-03T20:00:00Z" and "+03:00" forms agree. */
function minute(iso: string | null): string | null {
  if (!iso) return null;
  const t = Date.parse(iso);
  return Number.isFinite(t) ? new Date(Math.floor(t / 60000) * 60000).toISOString() : null;
}

export function itemKeys(x: KeyInput): IdentityKey[] {
  const out = new Map<string, KeyStrength>();
  // the same record through two connections of one tool: the tool's own id
  out.set(`copy:${x.platform}:${x.externalId}`, "exact");
  const specs = x.identity ?? BUILTIN_IDENTITY[x.platform] ?? [];
  const root = x.raw ?? {};
  for (const s of specs) {
    for (const p of s.paths) {
      for (const v of resolvePath(root, p)) {
        let c = clean(v);
        if (!c) continue;
        if (s.lower) c = c.toLowerCase();
        // a link reads the way every tool writes it (url:gdrive:..., url:notion:...), an issue key upper case
        if (s.ns === "url") { const l = recordLink(c); if (l?.startsWith("issue:")) { if (!out.has(l)) out.set(l, s.strength ?? "exact"); continue; } c = l ?? c.toLowerCase(); }
        if (s.ns === "issue") c = c.toUpperCase();
        if (s.withStart) { const m = minute(x.start); if (!m) continue; c = `${c}@${m}`; }
        if (!out.has(`${s.ns}:${c}`)) out.set(`${s.ns}:${c}`, s.strength ?? "exact");
      }
    }
  }
  // the record's own link and issue key: the same doc or issue kept in two tools is one thing
  const own = new Set<string>();
  const link = x.url ? recordLink(x.url) : null;
  if (link) own.add(link);
  if (x.issueKey && /^[A-Za-z][A-Za-z0-9]{0,9}-\d{1,6}$/.test(x.issueKey)) own.add(`issue:${x.issueKey.toUpperCase()}`);
  for (const k of own) out.set(k.startsWith("issue:") ? k : `url:${k}`, "exact");
  // a recurring event's series groups its rows; it never folds two meetings into one thing
  const sp = SERIES_PATHS[x.platform];
  const series = sp ? clean(resolvePath(root, sp)[0]) : null;
  if (series) out.set(`series:${x.platform}:${series}`, "weak");
  // what the text links to or names: shown as "mentioned in", never folded
  if (x.body && MENTIONING.has(x.kind)) for (const k of mentionKeys(x.body, own)) out.set(k, "weak");
  return [...out].map(([key, strength]) => ({ key, strength }));
}

export function ruleOfKey(key: string): KeyRule {
  if (key.startsWith("url:")) return "url";
  if (key.startsWith("ical:")) return "ical";
  if (key.startsWith("msgid:")) return "message_id";
  if (key.startsWith("url:")) return "url";
  if (key.startsWith("issue:")) return "issue_key";
  return "copy";
}

/** The plain sentence for a key a person reads under a folded record. */
export function keySentence(rule: KeyRule, platformName: string): string {
  switch (rule) {
    case "ical": return "Same calendar invite";
    case "message_id": return "Same email, kept in two inboxes";
    case "url": return "Same link";
    case "issue_key": return "Same issue";
    default: return `Same ${platformName} record in two accounts`;
  }
}
