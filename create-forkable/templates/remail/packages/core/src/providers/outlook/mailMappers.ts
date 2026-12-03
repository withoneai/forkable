import { AUTO_REPLY_LABEL, isAutoReply } from "../../autoreply.js";
import { FOLDER_INBOX_LABEL, OUTLOOK_OTHER_LABEL } from "../../categories.js";
import { CALENDAR_INVITE_LABEL, LIST_UNSUBSCRIBE_LABEL } from "../../fixtures.js";
import { numberAttachments } from "../../attachments.js";
import { bodyText, cleanSnippet } from "../../sanitize.js";
import type { Mail, ThreadRecord } from "../../types.js";
import { participantsOf } from "../gmail/mappers.js";
import { PRIORITY_FLAG_LABEL, isPriorityHeader } from "../../pressure.js";

// Pure functions: Microsoft Graph's mail wire shapes -> Remail's ThreadRecord/
// Mail. Field names are the One catalog's documented response for "List
// Messages" (GET /v1.0/me/messages), checked 2026-10-23; fixture-verified by
// packages/core/scripts/smoke-outlook.ts, not yet against a real grant.

export interface GraphEmailAddress { emailAddress?: { name?: string; address?: string } }
export interface GraphMessage {
  "@odata.type"?: string;
  id?: string;
  conversationId?: string;
  subject?: string;
  bodyPreview?: string;
  body?: { contentType?: "text" | "html"; content?: string };
  from?: GraphEmailAddress;
  sender?: GraphEmailAddress;
  toRecipients?: GraphEmailAddress[];
  ccRecipients?: GraphEmailAddress[];
  receivedDateTime?: string;
  sentDateTime?: string;
  createdDateTime?: string;
  internetMessageId?: string;
  internetMessageHeaders?: { name?: string; value?: string }[];
  categories?: string[];
  inferenceClassification?: "focused" | "other";
  isDraft?: boolean;
  /** Graph's own priority field: "low", "normal" or "high". */
  importance?: string;
  parentFolderId?: string;
  hasAttachments?: boolean;
  /** Present when the read asked for `$expand=attachments`. `contentBytes` only comes with a single attachment read. */
  attachments?: { id?: string; name?: string; contentType?: string; size?: number; isInline?: boolean; contentBytes?: string }[];
}
export interface GraphMessageList { value?: GraphMessage[]; "@odata.nextLink"?: string }

/** Remail's own marks that ride in Mail.labelIds; never written back as Outlook categories. */
export const OUTLOOK_SYNTHETIC_LABELS = new Set(["INBOX", "SENT", LIST_UNSUBSCRIBE_LABEL, CALENDAR_INVITE_LABEL, OUTLOOK_OTHER_LABEL, AUTO_REPLY_LABEL, FOLDER_INBOX_LABEL, PRIORITY_FLAG_LABEL]);

function addressOf(a: GraphEmailAddress | undefined): { name: string; email: string } {
  return { name: a?.emailAddress?.name ?? "", email: (a?.emailAddress?.address ?? "").trim().toLowerCase() };
}

/** One internet header of a Graph message, when the read asked for `internetMessageHeaders`. */
export function graphHeader(m: GraphMessage, name: string): string | null {
  return m.internetMessageHeaders?.find((h) => h.name?.toLowerCase() === name.toLowerCase())?.value?.trim() || null;
}

/**
 * The ids of the two folders that say whose a message is, when they could be learned (a Graph folder id is an
 * opaque string; `parentFolderId` on a message is compared with these). `allSent`: the messages were read
 * from Sent Items itself, so every one of them is in it.
 */
export interface OutlookFolders { inbox?: string | null; sent?: string | null; allSent?: boolean }

/**
 * Whose message this is, the way the Gmail mapper decides it: from where the message sits, not from the
 * address alone. In Sent Items it is the user's, whatever address sent it (an alias, "send as"). The user's
 * address in From on a message that sits in the Inbox was received (a spoof, a form on the user's own site, a
 * scanner). Anywhere else, and whenever the folders are not known, the address decides.
 */
export function graphFromMe(m: GraphMessage, fromEmail: string, me: string, folders?: OutlookFolders): boolean {
  if (folders?.allSent || (folders?.sent && m.parentFolderId === folders.sent)) return true;
  if (me === "" || fromEmail !== me) return false;
  return !(folders?.inbox && m.parentFolderId === folders.inbox);
}

export function mailFromGraph(m: GraphMessage, threadId: string, me: string, folders?: OutlookFolders): Mail {
  const from = addressOf(m.from ?? m.sender);
  const raw = m.body?.content ?? "";
  const { body, hidden } = bodyText(raw);
  const isFromMe = graphFromMe(m, from.email, me, folders);
  const labelIds = [...(m.categories ?? []), isFromMe ? "SENT" : "INBOX"];
  // "INBOX" above is on every message that is not the user's, whatever folder it is in. This one says it really is in the Inbox.
  if (!isFromMe && folders?.inbox && m.parentFolderId === folders.inbox) labelIds.push(FOLDER_INBOX_LABEL);
  if (m.internetMessageHeaders?.some((h) => h.name?.toLowerCase() === "list-unsubscribe")) labelIds.push(LIST_UNSUBSCRIBE_LABEL);
  if (!isFromMe && m.inferenceClassification === "other") labelIds.push(OUTLOOK_OTHER_LABEL);
  // The sender's own high-priority flag counts as pressure, never as a reason to rank it up (docs/ORDER.md).
  if (!isFromMe && (m.importance?.toLowerCase() === "high" || (m.internetMessageHeaders ?? []).some((x) => isPriorityHeader(x.name ?? "", x.value ?? "")))) labelIds.push(PRIORITY_FLAG_LABEL);
  // Outlook heads an automatic reply "Automatic reply: …" (in the mailbox's language); the headers say so too when they were asked for.
  if (isFromMe && isAutoReply({ subject: m.subject, headers: m.internetMessageHeaders })) labelIds.push(AUTO_REPLY_LABEL);
  // Graph marks a meeting request or reply as a derived type; there is no ICS part to read.
  const invite = /eventMessage/i.test(m["@odata.type"] ?? "");
  if (invite) labelIds.push(CALENDAR_INVITE_LABEL);
  const text = body || (m.bodyPreview ?? "");
  return {
    id: m.id ?? "",
    threadId,
    from,
    to: (m.toRecipients ?? []).map((a) => addressOf(a).email).filter(Boolean),
    cc: (m.ccRecipients ?? []).map((a) => addressOf(a).email).filter(Boolean),
    date: new Date(m.receivedDateTime ?? m.sentDateTime ?? m.createdDateTime ?? Date.now()).toISOString(),
    subject: m.subject ?? "(no subject)",
    body: text.slice(0, 20000),
    rawBody: raw ? (raw.length > 60000 ? raw.slice(0, 60000) : raw) : undefined,
    hiddenText: invite ? "" : hidden,
    snippet: cleanSnippet(m.bodyPreview ?? text),
    labelIds,
    isFromMe,
    messageIdHeader: m.internetMessageId,
    ...(graphHeader(m, "List-Unsubscribe") ? { listUnsubscribe: graphHeader(m, "List-Unsubscribe")!, ...(graphHeader(m, "List-Unsubscribe-Post") ? { listUnsubscribePost: graphHeader(m, "List-Unsubscribe-Post")! } : {}) } : {}),
    ...(m.attachments?.some((a) => !a.isInline) ? { attachments: numberAttachments(m.attachments.filter((a) => !a.isInline).map((a) => ({ filename: a.name, mimeType: a.contentType, size: a.size, providerId: a.id }))) } : {}),
  };
}

export function threadFromGraph(messages: GraphMessage[], threadId: string, me: string, folders?: OutlookFolders): ThreadRecord | null {
  const mails = messages.filter((m) => m.id && !m.isDraft).map((m) => mailFromGraph(m, threadId, me, folders)).sort((a, b) => a.date.localeCompare(b.date));
  if (!mails.length) return null;
  const last = mails[mails.length - 1]!;
  // Graph names every recipient, not just the sender; keep those names for the people rail and VIP suggestions.
  const names = new Map<string, string>();
  for (const m of messages) for (const a of [m.from, m.sender, ...(m.toRecipients ?? []), ...(m.ccRecipients ?? [])]) {
    const { name, email } = addressOf(a);
    if (email && name && !names.has(email)) names.set(email, name);
  }
  const participants = participantsOf(mails).map((p) => ({ ...p, name: p.name || names.get(p.email) || "" }));
  return { id: threadId, subject: mails[0]!.subject || "(no subject)", snippet: last.snippet, lastMessageAt: last.date, messageCount: mails.length, participants, messages: mails };
}

/** Graph has no thread resource: a conversation is every message sharing a conversationId. Newest conversation first. */
export function threadsFromGraph(messages: GraphMessage[], me: string, folders?: OutlookFolders): ThreadRecord[] {
  const byConv = new Map<string, GraphMessage[]>();
  for (const m of messages) {
    const key = m.conversationId ?? m.id;
    if (!key) continue;
    const list = byConv.get(key) ?? [];
    list.push(m);
    byConv.set(key, list);
  }
  return [...byConv.entries()]
    .map(([id, msgs]) => threadFromGraph(msgs, id, me, folders))
    .filter((t): t is ThreadRecord => t !== null)
    .sort((a, b) => b.lastMessageAt.localeCompare(a.lastMessageAt));
}

/** The `$skip` of Graph's `@odata.nextLink`, which is Remail's page token for Outlook. */
export function skipOf(nextLink: string | undefined): string | undefined {
  if (!nextLink) return undefined;
  try {
    return new URL(nextLink).searchParams.get("$skip") ?? undefined;
  } catch {
    return nextLink.match(/[?&]\$skip=(\d+)/)?.[1];
  }
}

/**
 * Gmail-style `newer_than:7d in:inbox -category:other` (what sync.ts asks for)
 * as Graph parameters: newer_than becomes a receivedDateTime `$filter` and
 * `-category:other` keeps Focused only. `in:inbox` is dropped on purpose:
 * reading every folder keeps the user's sent replies in the thread, which is
 * how Remail knows who wrote last. Anything else is a `$search` phrase.
 */
export function graphQuery(query: string | undefined, now = new Date()): { filter?: string; search?: string } {
  const filters = ["isDraft eq false"];
  if (!query) return { filter: filters.join(" and ") };
  const rest = query
    .replace(/\bnewer_than:(\d+)([dhm])\b/g, (_, n: string, unit: string) => {
      const ms = Number(n) * (unit === "d" ? 864e5 : unit === "h" ? 36e5 : 60_000);
      filters.push(`receivedDateTime ge ${new Date(now.getTime() - ms).toISOString()}`);
      return "";
    })
    .replace(/(^|\s)in:inbox\b/g, " ")
    .replace(/(^|\s)-category:other\b/g, () => {
      filters.push("inferenceClassification eq 'focused'");
      return " ";
    })
    .replace(/(^|\s)-category:\w+/g, " ") // Gmail-only tabs; Outlook has no such pile
    .trim();
  // Graph refuses $search together with $filter on messages, so a phrase search drops the filter.
  if (rest) return { search: `"${rest.replace(/"/g, "")}"` };
  return { filter: filters.join(" and ") };
}
