import { activity } from "../../activity.js";
import type { VipSuggestion } from "../../api-types.js";
import type { Ctx, MailProvider } from "../../contract.js";
import { humanSize, safeAttachmentName } from "../../attachments.js";
import { fixtures, sampleAttachmentBytes, sampleDatesAt, sampleSentMessages } from "../../fixtures.js";
import { DELETE_ACTION_ID, one } from "../../one.js";
import type { Mail, ThreadRecord } from "../../types.js";
import { threadName } from "../naming.js";
import { htmlOf, mailFromRaw, threadFromGetThreads, threadFromRaw, unsubscribeHeadersOfRaw, type GetThreadsResponse, type RawMessage } from "./mappers.js";

// The Gmail MailProvider: every call goes through one.call, so a sample
// mailbox replays fixtures, a Connect mailbox runs inside the grant. Action
// ids are the One catalog's (docs/CONTRACT.md, verified 2026-10-21).

export const GMAIL_ACTIONS = {
  getThreads: { id: "conn_mod_def::GGSNlnppgZ0::qk3CudDWTVKPY7hpPVCqLQ", method: "POST", path: "/v1/gmail/get-threads" },
  getThread: { id: "conn_mod_def::GJ3ok0Eq0R8::AAzgZVLqTg2iBuITKpJLZg", method: "GET", path: "/gmail/v1/users/{{userId}}/threads/{{id}}" },
  listLabels: { id: "conn_mod_def::GJ3obtut_gA::L4R17Zu8QL-awsrk5_4b8w", method: "GET", path: "/gmail/v1/users/{{userId}}/labels" },
  createLabel: { id: "conn_mod_def::GJ3obSDbZXA::SU-y_lLPQwWPvwvrPRPbEg", method: "POST", path: "/gmail/v1/users/{{userId}}/labels" },
  modifyThreadLabels: { id: "conn_mod_def::GJ3olIfJ9E0::xBAV1bF_RXG94_j4bmye2A", method: "POST", path: "/gmail/v1/users/{{userId}}/threads/{{id}}/modify" },
  createDraft: { id: "conn_mod_def::GGZUe0SIuk8::nhwEKp2cQ6uARsH3513VeQ", method: "POST", path: "/v1/gmail/create-draft" },
  sendEmail: { id: "conn_mod_def::GGXAjWkZO8U::uMc1LQIHTTKzeMm3rLL5gQ", method: "POST", path: "/v1/gmail/send-email" },
  deleteMessage: { id: DELETE_ACTION_ID, method: "DELETE", path: "/gmail/v1/users/{{userId}}/messages/{{id}}" },
  getProfile: { id: "conn_mod_def::GJ3oa8bJZNA::ZS9kXmE_Rzi4utfESor_ng", method: "GET", path: "/gmail/v1/users/{{userId}}/profile" },
  history: { id: "conn_mod_def::GJ3obKaXB1U::JWUEs9nESz2__4shMOpyIg", method: "GET", path: "/gmail/v1/users/{{userId}}/history" },
  // "Get a Gmail Message Attachment", read from the catalog 2026-11-12. Path parameters only; answers { size, attachmentId, data (base64url) }.
  getAttachment: { id: "conn_mod_def::GJ3ocG2ED_w::LGrrJyM-QFmKBaHwvMWwzQ", method: "GET", path: "/gmail/v1/users/{{userId}}/messages/{{messageId}}/attachments/{{id}}" },
} as const;

export const LANE_LABEL_PREFIX = "Remail/";

const meOf = (ctx: Ctx) => (ctx.mailbox.address ?? "").toLowerCase();
const isSample = (ctx: Ctx) => ctx.mailbox.source === "sample";
const sampleThreads = (ctx: Ctx) => fixtures.threadRecords(fixtures.loadInbox(ctx.env.ROOT), new Date(), sampleDatesAt(ctx.mailbox));

/** Label name -> id, per mailbox, for the life of the process. */
const labelCache = new Map<string, Map<string, string>>();
function labelsFor(mailboxId: string): Map<string, string> {
  let m = labelCache.get(mailboxId);
  if (!m) {
    m = new Map();
    labelCache.set(mailboxId, m);
  }
  return m;
}

/** The sample inbox answers a search the way Gmail would: every word (or any word inside braces) must be in the thread. An inbox listing returns everything. */
function sampleSearch(threads: ThreadRecord[], query: string | undefined): ThreadRecord[] {
  if (!query || /\bin:inbox\b|\bnewer_than:/.test(query)) return threads;
  const any = /^\{.*\}$/.test(query.trim());
  const words = query.replace(/[{}]/g, " ").toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return threads;
  return threads.filter((t) => {
    const hay = `${t.subject} ${t.messages.map((m) => `${m.from.name} ${m.from.email} ${m.body}`).join(" ")}`.toLowerCase();
    return any ? words.some((w) => hay.includes(w)) : words.every((w) => hay.includes(w));
  });
}

const userId = { userId: "me" };

export const gmailMail: MailProvider = {
  platform: "gmail",
  verified: true,
  readsInboxLabel: true,

  async address(ctx) {
    return one.call<{ emailAddress?: string }, string | null>(ctx, {
      platform: "gmail",
      action: "get-profile",
      level: "read",
      actionId: GMAIL_ACTIONS.getProfile.id,
      method: GMAIL_ACTIONS.getProfile.method,
      path: GMAIL_ACTIONS.getProfile.path,
      pathParams: userId,
      summary: "Read the Gmail address",
      fixture: () => ctx.mailbox.address,
      pick: (d) => d?.emailAddress?.trim().toLowerCase() || null,
    });
  },

  async listThreads(ctx, opts) {
    const me = meOf(ctx);
    const max = Math.max(1, Math.min(100, opts.max));
    const body: Record<string, unknown> = { numberOfThreads: max, format: "full", maxBodyLength: 20000 };
    if (opts.label) body.label = opts.label;
    if (opts.query) body.query = opts.query;
    if (opts.pageToken) body.pageToken = opts.pageToken;
    return one.call<GetThreadsResponse, { threads: ThreadRecord[]; nextPageToken?: string }>(ctx, {
      platform: "gmail",
      action: "get-threads",
      level: "read",
      actionId: GMAIL_ACTIONS.getThreads.id,
      method: GMAIL_ACTIONS.getThreads.method,
      path: GMAIL_ACTIONS.getThreads.path,
      body,
      summary: opts.label ? `Read your ${/^[A-Z]+$/.test(opts.label) ? opts.label.toLowerCase() : "labeled"} mail` : activity.search(opts.query),
      fixture: () => ({ threads: sampleSearch(sampleThreads(ctx), opts.query).slice(0, max) }),
      pick: (d) => ({
        threads: (d?.threads ?? []).map((t) => threadFromGetThreads(t, me)).filter((t): t is ThreadRecord => t !== null),
        nextPageToken: d?.nextPageToken,
      }),
    });
  },

  async threadHtml(ctx, gmailThreadId) {
    const named = await threadName(ctx, gmailThreadId);
    return one.call<{ messages?: RawMessage[] }, Record<string, string>>(ctx, {
      platform: "gmail",
      action: "get-thread",
      level: "read",
      actionId: GMAIL_ACTIONS.getThread.id,
      method: GMAIL_ACTIONS.getThread.method,
      path: GMAIL_ACTIONS.getThread.path,
      pathParams: { ...userId, id: gmailThreadId },
      query: { format: "full" },
      summary: activity.showThread(named.subject),
      refs: named.refs,
      fixture: () => {
        const out: Record<string, string> = {};
        const t = sampleThreads(ctx).find((x) => x.id === gmailThreadId);
        for (const m of t?.messages ?? []) if (m.rawBody && /^\s*</.test(m.rawBody)) out[m.id] = m.rawBody;
        return out;
      },
      pick: (d) => {
        const out: Record<string, string> = {};
        for (const m of d?.messages ?? []) {
          const h = htmlOf(m.payload);
          if (m.id && h) out[m.id] = h;
        }
        return out;
      },
    });
  },

  async getThread(ctx, gmailThreadId) {
    const me = meOf(ctx);
    const named = await threadName(ctx, gmailThreadId);
    return one.call<{ id?: string; messages?: RawMessage[] }, ThreadRecord | null>(ctx, {
      platform: "gmail",
      action: "get-thread",
      level: "read",
      actionId: GMAIL_ACTIONS.getThread.id,
      method: GMAIL_ACTIONS.getThread.method,
      path: GMAIL_ACTIONS.getThread.path,
      pathParams: { ...userId, id: gmailThreadId },
      query: { format: "full" },
      summary: activity.readThread(named.subject),
      refs: named.refs,
      fixture: () => sampleThreads(ctx).find((t) => t.id === gmailThreadId) ?? null,
      pick: (d) => threadFromRaw(d, me),
    });
  },

  async ensureLabel(ctx, name) {
    const cache = labelsFor(ctx.mailbox.id);
    const hit = cache.get(name);
    if (hit) return hit;
    if (cache.size === 0) {
      const existing = await one.call<{ labels?: { id?: string; name?: string }[] }, { id: string; name: string }[]>(ctx, {
        platform: "gmail",
        action: "list-labels",
        level: "read",
        actionId: GMAIL_ACTIONS.listLabels.id,
        method: GMAIL_ACTIONS.listLabels.method,
        path: GMAIL_ACTIONS.listLabels.path,
        pathParams: userId,
        summary: "List labels",
        fixture: () => [],
        pick: (d) => (d?.labels ?? []).filter((l) => l.id && l.name).map((l) => ({ id: l.id!, name: l.name! })),
      });
      for (const l of existing) cache.set(l.name, l.id);
      const found = cache.get(name);
      if (found) return found;
    }
    const id = await one.call<{ id?: string }, string>(ctx, {
      platform: "gmail",
      action: "create-label",
      level: "write",
      actionId: GMAIL_ACTIONS.createLabel.id,
      method: GMAIL_ACTIONS.createLabel.method,
      path: GMAIL_ACTIONS.createLabel.path,
      pathParams: userId,
      body: { name, labelListVisibility: "labelShow", messageListVisibility: "show" },
      summary: `Create label ${name}`,
      fixture: () => `label-${name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`,
      pick: (d) => {
        if (!d?.id) throw new Error(`Gmail returned no id for label "${name}"`);
        return d.id;
      },
    });
    cache.set(name, id);
    return id;
  },

  async modifyThreadLabels(ctx, gmailThreadId, add, remove) {
    const named = await threadName(ctx, gmailThreadId);
    await one.call<unknown, void>(ctx, {
      platform: "gmail",
      action: "modify-thread-labels",
      level: "write",
      actionId: GMAIL_ACTIONS.modifyThreadLabels.id,
      method: GMAIL_ACTIONS.modifyThreadLabels.method,
      path: GMAIL_ACTIONS.modifyThreadLabels.path,
      pathParams: { ...userId, id: gmailThreadId },
      body: { addLabelIds: add, removeLabelIds: remove },
      summary: activity.labelThread(named.subject),
      refs: named.refs,
      fixture: () => undefined,
      pick: () => undefined,
    });
  },

  // Done and filing: one call takes the thread out of the inbox, marks it read and adds the Done label.
  async archiveThread(ctx, gmailThreadId, opts) {
    const named = await threadName(ctx, gmailThreadId);
    await one.call<unknown, void>(ctx, {
      platform: "gmail",
      action: "modify-thread-labels",
      level: "write",
      actionId: GMAIL_ACTIONS.modifyThreadLabels.id,
      method: GMAIL_ACTIONS.modifyThreadLabels.method,
      path: GMAIL_ACTIONS.modifyThreadLabels.path,
      pathParams: { ...userId, id: gmailThreadId },
      body: { addLabelIds: opts.add ?? [], removeLabelIds: ["INBOX", "UNREAD"] },
      summary: activity.archiveThread(named.subject, opts.why),
      refs: named.refs,
      fixture: () => undefined,
      pick: () => undefined,
    });
    return {};
  },

  async unarchiveThread(ctx, gmailThreadId, opts) {
    const named = await threadName(ctx, gmailThreadId);
    await one.call<unknown, void>(ctx, {
      platform: "gmail",
      action: "modify-thread-labels",
      level: "write",
      actionId: GMAIL_ACTIONS.modifyThreadLabels.id,
      method: GMAIL_ACTIONS.modifyThreadLabels.method,
      path: GMAIL_ACTIONS.modifyThreadLabels.path,
      pathParams: { ...userId, id: gmailThreadId },
      body: { addLabelIds: ["INBOX"], removeLabelIds: opts.remove ?? [] },
      summary: activity.unarchiveThread(named.subject, opts.why),
      refs: named.refs,
      fixture: () => undefined,
      pick: () => undefined,
    });
    return {};
  },

  async createDraft(ctx, d) {
    return one.call<{ id?: string; draftId?: string; draft?: { id?: string } }, { gmailDraftId: string }>(ctx, {
      platform: "gmail",
      action: "create-draft",
      level: "write",
      actionId: GMAIL_ACTIONS.createDraft.id,
      method: GMAIL_ACTIONS.createDraft.method,
      path: GMAIL_ACTIONS.createDraft.path,
      body: {
        to: d.to.join(", "),
        // Cc and Bcc only when the person added them; the action takes both on send and on a saved draft.
        ...(d.cc?.length ? { cc: d.cc } : {}),
        ...(d.bcc?.length ? { bcc: d.bcc } : {}),
        subject: d.subject,
        body: d.body,
        ...(d.threadId ? { threadId: d.threadId } : {}),
        ...(d.inReplyTo ? { inReplyTo: d.inReplyTo, references: d.inReplyTo } : {}),
      },
      summary: `Save draft to ${d.to[0] ?? "recipient"}`,
      fixture: () => ({ gmailDraftId: `draft-${d.threadId ?? "new"}` }),
      pick: (r) => ({ gmailDraftId: r?.id ?? r?.draftId ?? r?.draft?.id ?? "created" }),
    });
  },

  async send(ctx, d) {
    return one.call<{ id?: string; messageId?: string; message?: { id?: string } }, { messageId: string }>(ctx, {
      platform: "gmail",
      action: "send-email",
      level: "write",
      actionId: GMAIL_ACTIONS.sendEmail.id,
      method: GMAIL_ACTIONS.sendEmail.method,
      path: GMAIL_ACTIONS.sendEmail.path,
      body: {
        to: d.to.join(", "),
        // Cc and Bcc only when the person added them; the action takes both on send and on a saved draft.
        ...(d.cc?.length ? { cc: d.cc } : {}),
        ...(d.bcc?.length ? { bcc: d.bcc } : {}),
        subject: d.subject,
        // The action documents `isHtml` (default false: the text is sent as written).
        ...(d.html ? { body: d.html, isHtml: true } : { body: d.body }),
        ...(d.threadId ? { threadId: d.threadId } : {}),
        ...(d.inReplyTo ? { inReplyTo: d.inReplyTo, references: d.inReplyTo } : {}),
      },
      summary: d.summary ?? `Send reply to ${d.to[0] ?? "recipient"}`,
      fixture: () => ({ messageId: `sent-${d.threadId ?? "new"}` }),
      pick: (r) => ({ messageId: r?.id ?? r?.messageId ?? r?.message?.id ?? "sent" }),
    });
  },

  async attemptDelete(ctx, gmailMessageId, note) {
    const { row } = await one.attempt<unknown>(ctx, {
      platform: "gmail",
      action: "delete-message",
      level: "write",
      actionId: GMAIL_ACTIONS.deleteMessage.id,
      method: GMAIL_ACTIONS.deleteMessage.method,
      path: GMAIL_ACTIONS.deleteMessage.path,
      pathParams: { ...userId, id: gmailMessageId },
      summary: note,
      refs: { messageId: `${ctx.mailbox.id}:${gmailMessageId}` },
      fixture: () => null,
    });
    return row;
  },

  // The sync action returns no headers, so the two that matter are read when the user asks, and only those two.
  async unsubscribeHeaders(ctx, gmailThreadId, gmailMessageId) {
    const named = await threadName(ctx, gmailThreadId);
    return one.call<{ messages?: RawMessage[] }, { listUnsubscribe: string; listUnsubscribePost: string | null } | null>(ctx, {
      platform: "gmail",
      action: "get-thread",
      level: "read",
      actionId: GMAIL_ACTIONS.getThread.id,
      method: GMAIL_ACTIONS.getThread.method,
      path: GMAIL_ACTIONS.getThread.path,
      pathParams: { ...userId, id: gmailThreadId },
      query: { format: "metadata", metadataHeaders: ["List-Unsubscribe", "List-Unsubscribe-Post"] },
      summary: activity.unsubscribeHeaders(named.subject),
      refs: { ...named.refs, messageId: `${ctx.mailbox.id}:${gmailMessageId}` },
      fixture: () => {
        const m = sampleThreads(ctx).flatMap((t) => t.messages).find((x) => x.id === gmailMessageId);
        return m?.listUnsubscribe ? { listUnsubscribe: m.listUnsubscribe, listUnsubscribePost: m.listUnsubscribePost ?? null } : null;
      },
      pick: (d) => unsubscribeHeadersOfRaw(d, gmailMessageId),
    });
  },

  async getAttachment(ctx, gmailMessageId, attachment) {
    return one.call<{ data?: string; size?: number }, { data: Uint8Array }>(ctx, {
      platform: "gmail",
      action: "get-attachment",
      level: "read",
      actionId: GMAIL_ACTIONS.getAttachment.id,
      method: GMAIL_ACTIONS.getAttachment.method,
      path: GMAIL_ACTIONS.getAttachment.path,
      pathParams: { ...userId, messageId: gmailMessageId, id: attachment.providerId },
      summary: `Download attachment "${safeAttachmentName(attachment.filename)}" (${humanSize(attachment.size)})`,
      refs: { messageId: `${ctx.mailbox.id}:${gmailMessageId}` },
      fixture: () => ({ data: sampleAttachmentBytes(ctx.env.ROOT, attachment.providerId) }),
      pick: (d) => {
        if (typeof d?.data !== "string") throw new Error("Gmail returned no data for the attachment");
        return { data: new Uint8Array(Buffer.from(d.data, "base64url")) };
      },
    });
  },

  async sentMessages(ctx, max) {
    const me = meOf(ctx);
    const want = Math.max(1, Math.min(100, max));
    return one.call<GetThreadsResponse, Mail[]>(ctx, {
      platform: "gmail",
      action: "get-threads",
      level: "read",
      actionId: GMAIL_ACTIONS.getThreads.id,
      method: GMAIL_ACTIONS.getThreads.method,
      path: GMAIL_ACTIONS.getThreads.path,
      body: { label: "SENT", numberOfThreads: want, format: "full", maxBodyLength: 4000 },
      summary: "Read your recent sent mail to learn how you write",
      fixture: () => sampleSentMessages(ctx.env.ROOT).slice(0, want),
      pick: (d) => (d?.threads ?? [])
        .map((t) => threadFromGetThreads(t, me))
        .filter((t): t is ThreadRecord => t !== null)
        .flatMap((t) => t.messages.filter((m) => m.isFromMe))
        .sort((a, b) => b.date.localeCompare(a.date))
        .slice(0, want),
    });
  },

  async sentTo(ctx, max) {
    const me = meOf(ctx);
    let threads: ThreadRecord[];
    if (isSample(ctx)) {
      threads = sampleThreads(ctx).filter((t) => t.messages.some((m) => m.isFromMe));
    } else {
      const res = await one.call<GetThreadsResponse, ThreadRecord[]>(ctx, {
        platform: "gmail",
        action: "get-threads",
        level: "read",
        actionId: GMAIL_ACTIONS.getThreads.id,
        method: GMAIL_ACTIONS.getThreads.method,
        path: GMAIL_ACTIONS.getThreads.path,
        body: { label: "SENT", numberOfThreads: Math.max(1, Math.min(100, max)), format: "full", maxBodyLength: 200 },
        summary: "Read sent mail for VIP suggestions",
        fixture: () => [],
        pick: (d) => (d?.threads ?? []).map((t) => threadFromGetThreads(t, me)).filter((t): t is ThreadRecord => t !== null),
      });
      threads = res;
    }
    const counts = new Map<string, { name: string; count: number }>();
    for (const t of threads) {
      for (const m of t.messages) {
        if (!m.isFromMe) continue;
        for (const e of [...m.to, ...m.cc]) {
          if (!e || e === me) continue;
          const name = t.participants.find((p) => p.email === e)?.name || e.split("@")[0]!;
          const cur = counts.get(e) ?? { name, count: 0 };
          cur.count += 1;
          if (!cur.name && name) cur.name = name;
          counts.set(e, cur);
        }
      }
    }
    const out: VipSuggestion[] = [...counts.entries()]
      .filter(([e]) => !/no-?reply|notifications?@|calendar-notification/i.test(e))
      .sort((a, b) => b[1].count - a[1].count)
      .slice(0, Math.max(1, max))
      .map(([email, v]) => ({
        name: v.name,
        email,
        sentCount: v.count,
        reason: v.count === 1 ? "You wrote to them once" : `You wrote to them ${v.count} times`,
      }));
    return out;
  },
};
