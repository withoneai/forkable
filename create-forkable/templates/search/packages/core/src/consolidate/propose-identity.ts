// The New source flow proposes an identity block (audit C, C-16 round 2): from the records a
// dry run or the docs' example returns, find the fields other tools also hold (a calendar invite
// id, an email Message-ID, a link that names the record, an issue key), so a tool nobody planned
// for joins what is already there. Rules only: no AI, nothing leaves the computer.

import type { IdentityBlock } from "../contract.js";
import { recordLink } from "./keys.js";

type Key = IdentityBlock["keys"][number];
const ICAL = /^(ical_?uid|icaluid|i_?cal_?uid)$/i;
const MSGID = /^(internet_?message_?id|message_?id|rfc_?822_?message_?id|messageid)$/i;
const ISSUE = /^[A-Z][A-Z0-9]{1,9}-\d{1,6}$/;

/** Walks a record (3 levels, arrays by their first element) and yields [path, value] for strings. */
function* strings(v: unknown, path: string, depth: number): Generator<[string, string]> {
  if (depth > 3 || v === null || v === undefined) return;
  if (typeof v === "string") { yield [path, v]; return; }
  if (Array.isArray(v)) { if (v.length) yield* strings(v[0], `${path}[0]`, depth + 1); return; }
  if (typeof v === "object") for (const [k, x] of Object.entries(v as Record<string, unknown>)) yield* strings(x, path ? `${path}.${k}` : k, depth + 1);
}

export function proposeIdentity(records: unknown[]): IdentityBlock | null {
  const found = new Map<string, Key>();
  const seen = new Map<string, number>();
  for (const r of records.slice(0, 5)) {
    for (const [path, value] of strings(r, "", 0)) {
      const field = path.split(/[.[]/).filter(Boolean).pop()!.replace(/\]$/, "");
      let k: Key | null = null;
      if (ICAL.test(field) && value.length >= 6) k = { ns: "ical", paths: [`item.${path}`], withStart: true };
      else if (MSGID.test(field) && value.includes("@")) k = { ns: "msgid", paths: [`item.${path}`], lower: true };
      else if (/^https?:\/\//.test(value) && recordLink(value)) k = { ns: "url", paths: [`item.${path}`] };
      else if (ISSUE.test(value) && /^(key|identifier|issue_?key|ticket_?key|number|id)$/i.test(field)) k = { ns: "issue", paths: [`item.${path}`] };
      if (!k) continue;
      const id = `${k.ns}|${k.paths[0]}`;
      seen.set(id, (seen.get(id) ?? 0) + 1);
      found.set(id, k);
    }
  }
  // a field that names another record in only one of several samples is a mention, not this record's identity
  const n = Math.min(records.length, 5);
  const keys = [...found].filter(([id]) => (seen.get(id) ?? 0) >= Math.ceil(n / 2)).map(([, k]) => k).slice(0, 4);
  return keys.length ? { keys } : null;
}
