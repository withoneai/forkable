import { Hono } from "hono";
import { and, eq, or } from "drizzle-orm";
import { ATTACHMENT_MAX_BYTES, BlockedByGrant, attachmentHeaders, getMailProvider, schema, upsertThread, type MailAttachment } from "@remail/core";
import type { AppEnv } from "../deps.js";
import { HttpError, notFound } from "../errors.js";
import { loadMailboxCtx } from "./lib.js";

export const attachmentRoutes = new Hono<AppEnv>();

// One attached file, fetched from the provider on the user's grant when they ask for it and streamed straight
// through. Remail stores what the file is, never its bytes. The response is always a download with a sanitized
// name and `nosniff`; `?inline=1` shows an image, a PDF or plain text in place, and never HTML, SVG or a script.
attachmentRoutes.get("/mailboxes/:id/messages/:messageId/attachments/:attachmentId", async (c) => {
  const { ctx, mailbox, db } = await loadMailboxCtx(c);
  const messageId = c.req.param("messageId");
  const attachmentId = c.req.param("attachmentId");
  const find = async () => (await db.select().from(schema.messages).where(and(
    eq(schema.messages.mailboxId, mailbox.id),
    or(eq(schema.messages.id, messageId), eq(schema.messages.id, `${mailbox.id}:${messageId}`), eq(schema.messages.gmailId, messageId)),
  )).limit(1))[0];
  const message = await find();
  // Only a file Remail has stored for this message can be asked for: the id is looked up, never passed through.
  const att = message?.attachments.find((a) => a.id === attachmentId);
  if (!message || !att) throw notFound("Attachment");
  if (att.size > ATTACHMENT_MAX_BYTES) throw new HttpError(413, "attachment_too_large", "This file is too large to open here. Open it in your mail app.");

  const mail = getMailProvider(mailbox.mailProvider);
  const download = (a: MailAttachment) => mail.getAttachment(ctx, message.gmailId, a);
  let data: Uint8Array;
  try {
    data = (await download(att)).data;
  } catch (e) {
    if ((e as { code?: string }).code === "reconnect_required") throw e;
    if (e instanceof BlockedByGrant) throw new HttpError(403, "outside_grant", "Opening attachments is not something you allowed yet. Sign in with One again to allow it.");
    // Gmail hands out a new attachment id on every read, so a stored one can go stale. Read the thread again,
    // find the same file by its name and size, and try once more.
    const [thread] = await db.select({ gmailId: schema.threads.gmailId }).from(schema.threads).where(eq(schema.threads.id, message.threadId)).limit(1);
    const fresh = thread ? await mail.getThread(ctx, thread.gmailId).catch(() => null) : null;
    if (fresh) await upsertThread(ctx, fresh);
    const again = (await find())?.attachments.find((a) => a.filename === att.filename && a.size === att.size);
    if (!again || again.providerId === att.providerId) throw new HttpError(502, "attachment_unavailable", "The mailbox did not return this file. Try again, or open it in your mail app.");
    try {
      data = (await download(again)).data;
    } catch (e2) {
      if ((e2 as { code?: string }).code === "reconnect_required") throw e2;
      throw new HttpError(502, "attachment_unavailable", "The mailbox did not return this file. Try again, or open it in your mail app.");
    }
  }
  if (data.byteLength > ATTACHMENT_MAX_BYTES) throw new HttpError(413, "attachment_too_large", "This file is too large to open here. Open it in your mail app.");
  const headers = attachmentHeaders(att, { inline: c.req.query("inline") === "1", length: data.byteLength });
  const body = data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer;
  return new Response(body, { status: 200, headers });
});
