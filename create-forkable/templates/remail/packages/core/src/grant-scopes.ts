import type { ConnectionAccess } from "@withone/connect/server";
import { ZOOM_ACTIONS } from "./conferencing.js";
import { CALENDAR_ACTIONS } from "./providers/gmail/calendar.js";
import { GMAIL_ACTIONS } from "./providers/gmail/mail.js";
import { OUTLOOK_CALENDAR_ACTIONS } from "./providers/outlook/calendar.js";
import { OUTLOOK_MAIL_ACTIONS } from "./providers/outlook/mail.js";

// What the grant really allows. The Access screen lists Remail's ask (GMAIL_SCOPES and friends in types.ts) and
// used to say "granted" for all of it. A grant can be narrower: made before an action was added to the ask
// (attachments), or narrowed by the user in One (no sending). One's grant listing says what each connection
// may do; these two functions read a scope's name as one catalog action and ask the listing about it.

type ActionTable = Record<string, { id: string; method: string }>;
const TABLES: Record<string, ActionTable> = {
  gmail: GMAIL_ACTIONS,
  calendar: CALENDAR_ACTIONS,
  outlook: OUTLOOK_MAIL_ACTIONS,
  "outlook-calendar": OUTLOOK_CALENDAR_ACTIONS,
  zoom: ZOOM_ACTIONS,
};
const fold = (s: string) => s.replace(/[-_]/g, "").toLowerCase();

/** The catalog action behind a scope name ("gmail.send-email", "calendar.freebusy", "outlook.move-message"), or null when the name is not an action (for example "calendar.connect"). */
export function scopeAction(scope: string): { actionId: string; method: string } | null {
  const dot = scope.indexOf(".");
  if (dot < 0) return null;
  const table = TABLES[scope.slice(0, dot)];
  const name = fold(scope.slice(dot + 1));
  const hit = table ? Object.entries(table).find(([key]) => fold(key) === name) : undefined;
  return hit ? { actionId: hit[1].id, method: hit[1].method } : null;
}

/**
 * Whether a connection's access allows an action: everything with full access, by HTTP method with a
 * method policy (One's "Read only" is GET), by action id with a custom list. Null when the listing carries
 * no access information, so the caller keeps what it had.
 */
export function grantedByAccess(access: ConnectionAccess | null | undefined, action: { actionId: string; method: string }): boolean | null {
  if (!access) return null;
  if (access.policy === "full") return true;
  if (access.policy === "methods") return access.methods.map((m) => m.toUpperCase()).includes(action.method.toUpperCase());
  if (access.policy === "actions") return access.actions.some((a) => a.actionId === action.actionId);
  return null;
}
