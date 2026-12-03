import { activity } from "../../activity.js";
import type { VipSuggestion } from "../../api-types.js";
import { humanSize, safeAttachmentName } from "../../attachments.js";
import { FOLDER_INBOX_LABEL } from "../../categories.js";
import type { Ctx, MailProvider } from "../../contract.js";
import { one } from "../../one.js";
import type { Mail, ThreadRecord } from "../../types.js";
import { threadName } from "../naming.js";
import { OUTLOOK_SYNTHETIC_LABELS, graphHeader, graphQuery, skipOf, threadFromGraph, threadsFromGraph, type GraphMessage, type GraphMessageList, type OutlookFolders } from "./mailMappers.js";

// The Outlook Mail MailProvider (Microsoft Graph, through One's `outlook-mail`
// platform). Every action id below was read from the One catalog with
// `one --agent actions find/load outlook-mail ...` on 2026-10-23 and matches
// its documented method and path. Fixture-verified only
// (packages/core/scripts/smoke-outlook.ts); no real grant has run it yet.
//
// Where Graph differs from Gmail, on purpose:
// - A thread is a conversation: `providerThreadId` IS Graph's conversationId,
//   and there is no thread resource, so a thread is read as the messages that
//   share it.
// - No labels: lanes ride as Outlook categories, flat strings on each message.
//   ensureLabel is the identity, and a PATCH replaces the whole categories
//   array, so modifyThreadLabels reads what is there before writing.
// - The verb actions (createReply, reply, send) take PascalCase parameters
//   (`Comment`), exactly as the catalog documents them.

export const OUTLOOK_MAIL_ACTIONS = {
  getProfile: { id: "conn_mod_def::GMIYxNZ51eU::xY4rcCXiTTyrarjC9ac97w", method: "GET", path: "/v1.0/me" },
  listMessages: { id: "conn_mod_def::GMIYwcOQ0W0::zXQUrHvhTy-rXQG3h50Paw", method: "GET", path: "/v1.0/me/messages" },
  listFolderMessages: { id: "conn_mod_def::GMIYwcTo-HI::GT_NIVtaThKotZiBeiCasw", method: "GET", path: "/v1.0/me/mailFolders/{{mailFolderId}}/messages" },
  updateMessage: { id: "conn_mod_def::GMIYzPogSbc::Y193gU4vTjGvD4AHVZ1n7A", method: "PATCH", path: "/v1.0/me/messages/{{messageId}}" },
  createMessage: { id: "conn_mod_def::GMIYvMTGW44::v0l2HirsSfy0SUTNwcsCAw", method: "POST", path: "/v1.0/me/messages" },
  createReply: { id: "conn_mod_def::GMIYxdg2AH8::ZxbBRaXcQsGVvtiWQl5pFg", method: "POST", path: "/v1.0/me/messages/{{messageId}}/microsoft.graph.createReply" },
  reply: { id: "conn_mod_def::GMIYyGDPmeM::46r7Kmr7RnuPgS8FJJjqpA", method: "POST", path: "/v1.0/me/messages/{{messageId}}/microsoft.graph.reply" },
  sendDraft: { id: "conn_mod_def::GMIYyRYRR_M::DICn4DLuT_OjefG-EBoBZQ", method: "POST", path: "/v1.0/me/messages/{{messageId}}/microsoft.graph.send" },
  deleteMessage: { id: "conn_mod_def::GMIYvl8Sywk::YzE-MOO4TeeYwXkMGPVuKQ", method: "DELETE", path: "/v1.0/me/messages/{{messageId}}" },
  // "Move a Message", read from the catalog 2026-11-12. Body `{ DestinationId }`. The move makes a new copy
  // with a new id and removes the original; the response is the moved message.
  moveMessage: { id: "conn_mod_def::GMIYx3ZVtiM::0UDUZklpSgWaIrqJHIEWIA", method: "POST", path: "/v1.0/me/messages/{{messageId}}/microsoft.graph.move" },
  // "Get a Message Attachment", read from the catalog 2026-11-12. The catalog lists the metadata fields and says more may
  // come back; Graph returns a file attachment's bytes as `contentBytes` (base64). Unverified on a real grant.
  getAttachment: { id: "conn_mod_def::GMIYv5eUOKg::4wcbjhkXT9WF4mnwdC3SBw", method: "GET", path: "/v1.0/me/messages/{{messageId}}/attachments/{{attachmentId}}" },
} as const;

/**
 * Graph's well-known folder names. Microsoft documents that `DestinationId`
 * takes either a folder id or one of these names; the One catalog's page for
 * the action only says "folder ID". Unverified on a real grant: if a tenant
 * refuses the names, the fix is one List Mail Folders read to get the ids.
 */
const FOLDER = { archive: "archive", inbox: "inbox" } as const;

/**
 * What a message read asks for besides the message: its attachments, described and not downloaded. The One
 * catalog lists `attachments[]` (id, name, contentType, size, isInline) on a message; the nested `$select`
 * keeps the bytes out. Unverified on a real grant.
 */
const EXPAND_ATTACHMENTS = "attachments($select=id,name,contentType,size,isInline)";

const A = OUTLOOK_MAIL_ACTIONS;
const meOf = (ctx: Ctx) => (ctx.mailbox.address ?? "").toLowerCase();

/** Folder ids per mailbox, for the life of the process: found ones for an hour, a miss for five minutes. */
const folderCache = new Map<string, { at: number; folders: OutlookFolders }>();
const FOLDERS_TTL_MS = 3600_000;
const FOLDERS_MISS_TTL_MS = 5 * 60_000;
/** Drops the remembered folder ids of a mailbox (tests; a mailbox whose folders changed). */
export const forgetOutlookFolders = (mailboxId: string): void => void folderCache.delete(mailboxId);

/**
 * The ids of the Inbox and Sent Items folders. Graph marks each message with `parentFolderId`, an opaque id,
 * so the ids of those two folders are needed to read it. They are learned without a new action in the grant:
 * "List Messages in a Mail Folder" (already asked for, with Graph's well-known folder names `inbox` and
 * `sentitems`) returns that folder's messages, and one of them carries the folder's own id. An empty folder
 * yields no id, which is the right answer: no message sits in it. A failed read yields none either, and then
 * the callers fall back (the address decides whose a message is; nothing is moved). Unverified on a real grant.
 */
export async function outlookFolders(ctx: Ctx): Promise<OutlookFolders> {
  if (ctx.mailbox.source !== "live") return {};
  const hit = folderCache.get(ctx.mailbox.id);
  if (hit && Date.now() - hit.at < (hit.folders.inbox || hit.folders.sent ? FOLDERS_TTL_MS : FOLDERS_MISS_TTL_MS)) return hit.folders;
  const idOf = async (folder: "inbox" | "sentitems"): Promise<string | null> => {
    try {
      return await one.call<GraphMessageList, string | null>(ctx, {
        platform: "outlook-mail",
        action: "list-folder-messages",
        level: "read",
        actionId: A.listFolderMessages.id,
        method: A.listFolderMessages.method,
        path: A.listFolderMessages.path,
        pathParams: { mailFolderId: folder },
        query: { $top: "1", $select: "id,parentFolderId" },
        summary: folder === "inbox" ? "Learn which folder is the Inbox" : "Learn which folder is Sent Items",
        fixture: () => null,
        pick: (d) => d?.value?.[0]?.parentFolderId ?? null,
      });
    } catch (e) {
      if ((e as { code?: string }).code === "reconnect_required") throw e;
      return null;
    }
  };
  const folders: OutlookFolders = { inbox: await idOf("inbox"), sent: await idOf("sentitems") };
  folderCache.set(ctx.mailbox.id, { at: Date.now(), folders });
  return folders;
}
/** Remail's own ids for a conversation and one of its messages, for the ledger row (never in the sentence). */
const refsOf = (ctx: Ctx, conversationId: string, messageId: string) => ({ threadId: `${ctx.mailbox.id}:${conversationId}`, messageId: `${ctx.mailbox.id}:${messageId}` });
const recipients = (emails: string[]) => emails.map((address) => ({ emailAddress: { address } }));

/**
 * The Graph id of the message a reply answers. The caller passes it when it
 * has it; otherwise the conversation is read and the message is found by its
 * RFC Message-ID, falling back to the newest one not from you.
 */
async function replyTarget(ctx: Ctx, d: { threadId?: string; inReplyTo?: string; replyToMessageId?: string }): Promise<string | null> {
  if (d.replyToMessageId) return d.replyToMessageId;
  if (!d.threadId) return null;
  const t = await outlookMail.getThread(ctx, d.threadId);
  const msgs = t?.messages ?? [];
  return (d.inReplyTo ? msgs.find((m) => m.messageIdHeader === d.inReplyTo) : undefined)?.id
    ?? [...msgs].reverse().find((m) => !m.isFromMe)?.id
    ?? null;
}

/**
 * Moves messages of a conversation to a folder, and only the ones `pick` names. Done moves what sits in the
 * Inbox; Undo moves back what Remail itself moved. Everything else in the conversation (mail in Junk, in Deleted
 * Items, in a folder the user filed it in, the user's own sent messages) is left where it is.
 */
async function moveMessages(ctx: Ctx, conversationId: string, to: keyof typeof FOLDER, why: string, pick: (m: Mail) => boolean, patch?: (labels: string[]) => { isRead?: boolean; categories?: string[] } | null): Promise<{ moved: { from: string; to: string }[] }> {
  const thread = await outlookMail.getThread(ctx, conversationId);
  const moved: { from: string; to: string }[] = [];
  for (const m of thread?.messages ?? []) {
    if (!m.id || !pick(m)) continue;
    const body = patch?.(m.labelIds.filter((l) => !OUTLOOK_SYNTHETIC_LABELS.has(l))) ?? null;
    if (body) {
      await one.call<unknown, void>(ctx, {
        platform: "outlook-mail",
        action: "update-message",
        level: "write",
        actionId: A.updateMessage.id,
        method: A.updateMessage.method,
        path: A.updateMessage.path,
        pathParams: { messageId: m.id },
        body,
        summary: to === "archive" ? activity.markMessageRead(m.from, thread?.subject ?? null, why) : activity.updateMessage(m.from, thread?.subject ?? null, why),
        refs: refsOf(ctx, conversationId, m.id),
        fixture: () => undefined,
        pick: () => undefined,
      });
    }
    const newId = await one.call<GraphMessage, string | null>(ctx, {
      platform: "outlook-mail",
      action: "move-message",
      level: "write",
      actionId: A.moveMessage.id,
      method: A.moveMessage.method,
      path: A.moveMessage.path,
      pathParams: { messageId: m.id },
      body: { DestinationId: FOLDER[to] },
      summary: to === "archive" ? activity.archiveMessage(m.from, thread?.subject ?? null, why) : activity.unarchiveMessage(m.from, thread?.subject ?? null, why),
      refs: refsOf(ctx, conversationId, m.id),
      fixture: () => null,
      pick: (r) => r?.id ?? null,
    });
    // The id Remail remembers is the one the message has now: the new one when the move gave one.
    moved.push({ from: m.id, to: newId ?? m.id });
  }
  return { moved };
}

export const outlookMail: MailProvider = {
  platform: "outlook-mail",
  verified: false,
  // Every inbound message is marked INBOX whatever folder it is in (mailMappers.ts), so the archive mirror cannot run here yet.
  // A message that really sits in the Inbox also carries FOLDER_INBOX_LABEL, when the folder ids could be learned.
  readsInboxLabel: false,

  async address(ctx) {
    return one.call<{ mail?: string | null; userPrincipalName?: string | null }, string | null>(ctx, {
      platform: "outlook-mail",
      action: "get-profile",
      level: "read",
      actionId: A.getProfile.id,
      method: A.getProfile.method,
      path: A.getProfile.path,
      query: { $select: "id,userPrincipalName,mail,displayName" },
      summary: "Read the Outlook address",
      fixture: () => ctx.mailbox.address,
      // The catalog: prefer `mail`, fall back to `userPrincipalName` when `mail` is null.
      pick: (d) => (d?.mail ?? d?.userPrincipalName)?.trim().toLowerCase() || null,
    });
  },

  async listThreads(ctx, opts) {
    const me = meOf(ctx);
    const top = Math.max(1, Math.min(100, opts.max));
    const q = graphQuery(opts.query);
    const query: Record<string, string> = { $top: String(top) };
    if (q.filter) { query.$filter = q.filter; query.$orderby = "receivedDateTime desc"; query.$expand = EXPAND_ATTACHMENTS; }
    if (q.search) query.$search = q.search;
    if (opts.pageToken) query.$skip = opts.pageToken;
    const folders = await outlookFolders(ctx);
    return one.call<GraphMessageList, { threads: ThreadRecord[]; nextPageToken?: string }>(ctx, {
      platform: "outlook-mail",
      action: "list-messages",
      level: "read",
      actionId: A.listMessages.id,
      method: A.listMessages.method,
      path: A.listMessages.path,
      query,
      summary: activity.search(opts.query),
      fixture: () => ({ threads: [] }),
      pick: (d) => ({ threads: threadsFromGraph(d?.value ?? [], me, folders), nextPageToken: skipOf(d?.["@odata.nextLink"]) }),
    });
  },

  async getThread(ctx, conversationId) {
    const me = meOf(ctx);
    const folders = await outlookFolders(ctx);
    const named = await threadName(ctx, conversationId);
    return one.call<GraphMessageList, ThreadRecord | null>(ctx, {
      platform: "outlook-mail",
      action: "list-messages",
      level: "read",
      actionId: A.listMessages.id,
      method: A.listMessages.method,
      path: A.listMessages.path,
      query: { $filter: `conversationId eq '${conversationId.replace(/'/g, "''")}'`, $top: "50", $expand: EXPAND_ATTACHMENTS },
      summary: activity.readThread(named.subject),
      refs: named.refs,
      fixture: () => null,
      pick: (d) => threadFromGraph(d?.value ?? [], conversationId, me, folders),
    });
  },

  async threadHtml(ctx, conversationId) {
    const thread = await outlookMail.getThread(ctx, conversationId);
    const out: Record<string, string> = {};
    for (const m of thread?.messages ?? []) if (m.rawBody && /^\s*</.test(m.rawBody)) out[m.id] = m.rawBody;
    return out;
  },

  async ensureLabel(_ctx, name) {
    return name;
  },

  async modifyThreadLabels(ctx, conversationId, add, remove) {
    const thread = await outlookMail.getThread(ctx, conversationId);
    for (const m of thread?.messages ?? []) {
      const current = m.labelIds.filter((l) => !OUTLOOK_SYNTHETIC_LABELS.has(l));
      const next = [...new Set([...current.filter((c) => !remove.includes(c)), ...add])];
      if (next.length === current.length && next.every((c) => current.includes(c))) continue;
      await one.call<unknown, void>(ctx, {
        platform: "outlook-mail",
        action: "update-message",
        level: "write",
        actionId: A.updateMessage.id,
        method: A.updateMessage.method,
        path: A.updateMessage.path,
        pathParams: { messageId: m.id },
        body: { categories: next },
        summary: activity.categorizeMessage(m.from, thread?.subject ?? null, add),
        refs: refsOf(ctx, conversationId, m.id),
        fixture: () => undefined,
        pick: () => undefined,
      });
    }
  },

  // Done and filing. Outlook has no thread-wide call: each message that sits in the Inbox is marked read (and
  // given the Done category when asked) in one PATCH, then moved to Archive. Only those: a conversation can
  // also hold mail in Junk, in Deleted Items or in a folder the user filed it in, and none of that is Remail's to
  // move. Which folder a message is in comes from its parentFolderId against the Inbox's id (outlookFolders);
  // when that id cannot be learned nothing is moved, and the caller is told. Fixture-verified only.
  async archiveThread(ctx, conversationId, opts) {
    const folders = await outlookFolders(ctx);
    if (!folders.inbox) return { moved: [], archived: false };
    const res = await moveMessages(ctx, conversationId, "archive", opts.why, (m) => m.labelIds.includes(FOLDER_INBOX_LABEL), (current) => ({ isRead: true, ...(opts.add?.length ? { categories: [...new Set([...current, ...opts.add])] } : {}) }));
    return { ...res, archived: res.moved.length > 0 };
  },

  // Undo. Only the messages Remail itself moved (`only`, the ids the archive answered with) go back to the Inbox,
  // and only the ones still found under that id and not already in the Inbox: one the user has moved since has
  // a new id and is theirs. With no record of what Remail moved, nothing is moved.
  async unarchiveThread(ctx, conversationId, opts) {
    const mine = new Set(opts.only ?? []);
    if (mine.size === 0) return { moved: [] };
    return moveMessages(ctx, conversationId, "inbox", opts.why, (m) => mine.has(m.id) && !m.labelIds.includes(FOLDER_INBOX_LABEL), (current) => {
      const next = current.filter((c) => !(opts.remove ?? []).includes(c));
      return next.length === current.length ? null : { categories: next };
    });
  },

  async createDraft(ctx, d) {
    const target = d.threadId || d.inReplyTo || d.replyToMessageId ? await replyTarget(ctx, d) : null;
    if (target) {
      return one.call<GraphMessage, { gmailDraftId: string }>(ctx, {
        platform: "outlook-mail",
        action: "create-reply",
        level: "write",
        actionId: A.createReply.id,
        method: A.createReply.method,
        path: A.createReply.path,
        pathParams: { messageId: target },
        body: { Comment: d.body },
        summary: `Save draft to ${d.to[0] ?? "recipient"}`,
        fixture: () => ({ gmailDraftId: `draft-${d.threadId ?? "new"}` }),
        pick: (r) => ({ gmailDraftId: r?.id ?? "created" }),
      });
    }
    return one.call<GraphMessage, { gmailDraftId: string }>(ctx, {
      platform: "outlook-mail",
      action: "create-message",
      level: "write",
      actionId: A.createMessage.id,
      method: A.createMessage.method,
      path: A.createMessage.path,
      body: { subject: d.subject, body: { contentType: "text", content: d.body }, toRecipients: recipients(d.to), ...(d.cc?.length ? { ccRecipients: recipients(d.cc) } : {}), ...(d.bcc?.length ? { bccRecipients: recipients(d.bcc) } : {}) },
      summary: `Save draft to ${d.to[0] ?? "recipient"}`,
      fixture: () => ({ gmailDraftId: "draft-new" }),
      pick: (r) => ({ gmailDraftId: r?.id ?? "created" }),
    });
  },

  async send(ctx, d) {
    const target = d.threadId || d.inReplyTo || d.replyToMessageId ? await replyTarget(ctx, d) : null;
    if (target) {
      // Graph's reply sends in one step and files it in Sent Items, the way Gmail's send-email does.
      await one.call<unknown, void>(ctx, {
        platform: "outlook-mail",
        action: "reply",
        level: "write",
        actionId: A.reply.id,
        method: A.reply.method,
        path: A.reply.path,
        pathParams: { messageId: target },
        body: { Comment: d.body },
        summary: `Send reply to ${d.to[0] ?? "recipient"}`,
        fixture: () => undefined,
        pick: () => undefined,
      });
      return { messageId: `sent-${target}` };
    }
    // A fresh message has no one-step send in the grant's action set: make the draft, then send it.
    const { gmailDraftId } = d.html
      ? await one.call<GraphMessage, { gmailDraftId: string }>(ctx, {
          platform: "outlook-mail",
          action: "create-message",
          level: "write",
          actionId: A.createMessage.id,
          method: A.createMessage.method,
          path: A.createMessage.path,
          body: { subject: d.subject, body: { contentType: "html", content: d.html }, toRecipients: recipients(d.to), ...(d.cc?.length ? { ccRecipients: recipients(d.cc) } : {}), ...(d.bcc?.length ? { bccRecipients: recipients(d.bcc) } : {}) },
          summary: d.summary ?? `Save draft to ${d.to[0] ?? "recipient"}`,
          fixture: () => ({ gmailDraftId: "draft-new" }),
          pick: (r) => ({ gmailDraftId: r?.id ?? "created" }),
        })
      : await outlookMail.createDraft(ctx, { to: d.to, cc: d.cc, bcc: d.bcc, subject: d.subject, body: d.body });
    await one.call<unknown, void>(ctx, {
      platform: "outlook-mail",
      action: "send-draft",
      level: "write",
      actionId: A.sendDraft.id,
      method: A.sendDraft.method,
      path: A.sendDraft.path,
      pathParams: { messageId: gmailDraftId },
      summary: d.summary ?? `Send to ${d.to[0] ?? "recipient"}`,
      fixture: () => undefined,
      pick: () => undefined,
    });
    return { messageId: gmailDraftId };
  },

  async attemptDelete(ctx, providerMessageId, note) {
    const { row } = await one.attempt<unknown>(ctx, {
      platform: "outlook-mail",
      action: "delete-message",
      level: "write",
      actionId: A.deleteMessage.id,
      method: A.deleteMessage.method,
      path: A.deleteMessage.path,
      pathParams: { messageId: providerMessageId },
      summary: note,
      fixture: () => null,
    });
    return row;
  },

  // Graph returns internetMessageHeaders only when they are selected, so they are read when the user asks.
  // Same action as the conversation read (already in the grant). Unverified on a real grant.
  async unsubscribeHeaders(ctx, conversationId, providerMessageId) {
    const named = await threadName(ctx, conversationId);
    return one.call<GraphMessageList, { listUnsubscribe: string; listUnsubscribePost: string | null } | null>(ctx, {
      platform: "outlook-mail",
      action: "list-messages",
      level: "read",
      actionId: A.listMessages.id,
      method: A.listMessages.method,
      path: A.listMessages.path,
      query: { $filter: `conversationId eq '${conversationId.replace(/'/g, "''")}'`, $top: "50", $select: "id,internetMessageHeaders" },
      summary: activity.unsubscribeHeaders(named.subject),
      refs: refsOf(ctx, conversationId, providerMessageId),
      fixture: () => null,
      pick: (d) => {
        const m = (d?.value ?? []).find((x) => x.id === providerMessageId);
        const value = m ? graphHeader(m, "List-Unsubscribe") : null;
        return value ? { listUnsubscribe: value, listUnsubscribePost: graphHeader(m!, "List-Unsubscribe-Post") } : null;
      },
    });
  },

  async getAttachment(ctx, providerMessageId, attachment) {
    return one.call<{ contentBytes?: string }, { data: Uint8Array }>(ctx, {
      platform: "outlook-mail",
      action: "get-attachment",
      level: "read",
      actionId: A.getAttachment.id,
      method: A.getAttachment.method,
      path: A.getAttachment.path,
      pathParams: { messageId: providerMessageId, attachmentId: attachment.providerId },
      summary: `Download attachment "${safeAttachmentName(attachment.filename)}" (${humanSize(attachment.size)})`,
      refs: { messageId: `${ctx.mailbox.id}:${providerMessageId}` },
      fixture: () => { throw new Error("the sample has no Outlook attachments"); },
      pick: (d) => {
        if (typeof d?.contentBytes !== "string") throw new Error("Outlook returned no content for the attachment (it may be an attached item, not a file)");
        return { data: new Uint8Array(Buffer.from(d.contentBytes, "base64")) };
      },
    });
  },

  async sentMessages(ctx, max) {
    const me = meOf(ctx);
    const want = Math.max(1, Math.min(100, max));
    return one.call<GraphMessageList, Mail[]>(ctx, {
      platform: "outlook-mail",
      action: "list-folder-messages",
      level: "read",
      actionId: A.listFolderMessages.id,
      method: A.listFolderMessages.method,
      path: A.listFolderMessages.path,
      pathParams: { mailFolderId: "sentitems" },
      query: { $top: String(want), $orderby: "sentDateTime desc" },
      summary: "Read your recent sent mail to learn how you write",
      fixture: () => [],
      // Sent Items holds only your own messages, whatever the From header says (an alias, a shared address).
      pick: (d) => threadsFromGraph(d?.value ?? [], me, { allSent: true }).flatMap((t) => t.messages).sort((a, b) => b.date.localeCompare(a.date)).slice(0, want),
    });
  },

  async sentTo(ctx, max) {
    const me = meOf(ctx);
    if (ctx.mailbox.source === "sample") return [];
    const threads = await one.call<GraphMessageList, ThreadRecord[]>(ctx, {
      platform: "outlook-mail",
      action: "list-folder-messages",
      level: "read",
      actionId: A.listFolderMessages.id,
      method: A.listFolderMessages.method,
      path: A.listFolderMessages.path,
      // "sentitems" is Graph's well-known folder name, the way "inbox" is in the catalog's examples.
      pathParams: { mailFolderId: "sentitems" },
      query: { $top: String(Math.max(1, Math.min(100, max))), $orderby: "sentDateTime desc" },
      summary: "Read sent mail for VIP suggestions",
      fixture: () => [],
      // Read from Sent Items itself: every message here is the user's own, an alias's too.
      pick: (d) => threadsFromGraph(d?.value ?? [], me, { allSent: true }),
    });
    const counts = new Map<string, { name: string; count: number }>();
    for (const t of threads) {
      for (const m of t.messages) {
        if (!m.isFromMe) continue;
        for (const e of [...m.to, ...m.cc]) {
          if (!e || e === me) continue;
          const cur = counts.get(e) ?? { name: t.participants.find((p) => p.email === e)?.name || e.split("@")[0]!, count: 0 };
          cur.count += 1;
          counts.set(e, cur);
        }
      }
    }
    return [...counts.entries()]
      .filter(([e]) => !/no-?reply|notifications?@/i.test(e))
      .sort((a, b) => b[1].count - a[1].count)
      .slice(0, Math.max(1, max))
      .map(([email, v]): VipSuggestion => ({ name: v.name, email, sentCount: v.count, reason: v.count === 1 ? "You wrote to them once" : `You wrote to them ${v.count} times` }));
  },
};
