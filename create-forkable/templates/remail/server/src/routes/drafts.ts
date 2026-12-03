import { Hono } from "hono";
import { and, desc, eq, inArray } from "drizzle-orm";
import { DONE_REASON, handoff, draftContextFor, getMailProvider, newId, recentSubjectsWith, schema, validateDraft, wantsTwoAnswers, writer, type ChooseDraftResponse, type ComposeSendResponse, type DraftOption, type Person } from "@remail/core";
import type { AppEnv } from "../deps.js";
import { badRequest, HttpError, notFound } from "../errors.js";
import { detectedEngines } from "./engines.js";
import { latestInbound, loadMailboxCtx, loadThread, readJson, threadMessages, toApiDraft, toMail, toThreadRecord } from "./lib.js";

export const draftRoutes = new Hono<AppEnv>();

const replySubject = (s: string) => (/^re:/i.test(s.trim()) ? s.trim() : `Re: ${s.trim()}`);

draftRoutes.post("/mailboxes/:id/threads/:threadId/draft", async (c) => {
  const { ctx, mailbox, db } = await loadMailboxCtx(c);
  const thread = await loadThread(db, mailbox.id, c.req.param("threadId"));
  const { instructions } = await readJson<{ instructions?: string }>(c);
  const msgs = await threadMessages(db, thread.id);
  const latest = latestInbound(msgs);
  if (!latest) throw badRequest("Nothing to reply to in this thread");

  const w = await writer.pickWriter(ctx, await detectedEngines(c.get("deps"), ctx.user.id));
  if (!w) throw new HttpError(503, "no_writer", "No writer is available. Pick an engine in Settings.");

  const [state] = await db.select().from(schema.threadState).where(eq(schema.threadState.threadId, thread.id)).limit(1);
  const goal = state?.goalId ? (await db.select().from(schema.goals).where(eq(schema.goals.id, state.goalId)).limit(1))[0] ?? null : null;
  const vip = state?.vipId ? (await db.select().from(schema.vips).where(eq(schema.vips.id, state.vipId)).limit(1))[0] ?? null : null;
  const person: Person = {
    name: latest.fromName, email: latest.fromEmail, vipName: vip?.name ?? null, tier: vip?.tier ?? null,
    // The sender's other threads, never a quarantined one.
    recentSubjects: await recentSubjectsWith(ctx, latest.fromEmail, thread.id),
  };

  // Background from what Remail already has: earlier threads with them, open promises, the next meeting, file names.
  const context = await draftContextFor(ctx, toMail(latest), thread.gmailId).catch(() => undefined);
  const input = { mail: toMail(latest), thread: toThreadRecord(thread, msgs), me: ctx.settings.me ?? "", person, goal, instructions, context };

  const [open] = await db.select().from(schema.drafts)
    .where(and(eq(schema.drafts.threadId, thread.id), inArray(schema.drafts.status, ["proposed", "edited"])))
    .orderBy(desc(schema.drafts.updatedAt)).limit(1);

  // A rewrite with an instruction rewrites the answer that shows and keeps its label. A fresh draft on a mail that
  // asks for a decision gets both answers again, in one request; anything else gets one draft, as before.
  let options: DraftOption[] | null = null;
  let shown = 0;
  let result: { body: string; validator: { ok: boolean; reasons: string[] } } | null = null;
  if (instructions && open?.options?.length) {
    const r = await writer.draft(ctx, w, input);
    shown = Math.min(open.shown, open.options.length - 1);
    options = open.options.map((o, i) => (i === shown ? { label: o.label, body: r.body } : o));
    result = r;
  } else if (!instructions && (await asksForDecision(db, latest.id, thread.id))) {
    const two = await writer.draftTwo(ctx, w, input).catch(() => null);
    if (two) {
      options = two.map((a) => ({ label: a.label, body: a.body }));
      result = { body: two[0]!.body, validator: two[0]!.validator };
    }
  }
  if (!result) result = await writer.draft(ctx, w, input);
  const values = {
    to: [latest.fromEmail], subject: replySubject(thread.subject), body: result.body, engine: w.engine, model: w.model,
    status: "proposed" as const, validator: result.validator, replyToMessageId: latest.id, updatedAt: new Date(), options, shown,
  };
  let row;
  if (open) {
    [row] = await db.update(schema.drafts).set(values).where(eq(schema.drafts.id, open.id)).returning();
  } else {
    [row] = await db.insert(schema.drafts).values({ id: newId("drf"), threadId: thread.id, mailboxId: mailbox.id, ...values }).returning();
  }
  ctx.emit({ type: "draft", threadId: thread.id, draftId: row!.id });
  return c.json(toApiDraft(row!));
});

/** Jev (or a sample label) said the latest message asks for a decision, and it is not a calendar invite. */
async function asksForDecision(db: import("@remail/core").Db, messageId: string, threadId: string): Promise<boolean> {
  const [j] = await db.select({ p: schema.judgments.probability }).from(schema.judgments)
    .where(and(eq(schema.judgments.messageId, messageId), eq(schema.judgments.question, "decision"))).limit(1);
  if (!j) return false;
  const [invite] = await db.select({ id: schema.eventThreads.eventId }).from(schema.eventThreads).where(eq(schema.eventThreads.threadId, threadId)).limit(1);
  return wantsTwoAnswers(j.p, !!invite);
}

const EMAIL_RE = /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/;
/** A list of addresses, or 400. `required`: at least one. At most 50, the way a person writes mail. */
function addressList(v: unknown, name: string, required: boolean): string[] {
  if (v === undefined && !required) return [];
  if (!Array.isArray(v) || (required && v.length === 0) || v.length > 50 || v.some((a) => typeof a !== "string" || !EMAIL_RE.test(a.trim()))) {
    throw badRequest(required ? `\`${name}\` must be a non-empty list of email addresses` : `\`${name}\` must be a list of email addresses`);
  }
  return [...new Set(v.map((a) => (a as string).trim()))];
}

/** A new message's fields, checked the same way for a draft and for a send. */
function composeInput(input: { to?: unknown; cc?: unknown; bcc?: unknown; subject?: unknown; body?: unknown }): { to: string[]; cc: string[]; bcc: string[]; subject: string; body: string } {
  const { subject, body } = input;
  const to = addressList(input.to, "to", true);
  if (typeof subject !== "string" || !subject.trim()) throw badRequest("`subject` is required");
  if (typeof body !== "string" || !body.trim()) throw badRequest("`body` is required");
  return { to, cc: addressList(input.cc, "cc", false), bcc: addressList(input.bcc, "bcc", false), subject: subject.trim(), body };
}

// Send a new message (not a reply). This route is the only way a composed message goes out, and it is only ever
// called from the user's own keypress: nothing in the engine calls it. Gmail: the send-email action. Outlook:
// create message, then send draft. One or two activity rows, in words.
draftRoutes.post("/mailboxes/:id/compose/send", async (c) => {
  const { ctx, mailbox } = await loadMailboxCtx(c);
  const input = composeInput(await readJson<{ to?: unknown; cc?: unknown; bcc?: unknown; subject?: unknown; body?: unknown }>(c));
  const who = input.to.length === 1 ? input.to[0]! : `${input.to[0]} and ${input.to.length - 1} more`;
  await getMailProvider(mailbox.mailProvider).send(ctx, { ...input, summary: `Send your new message to ${who}, because you pressed Send` });
  const body: ComposeSendResponse = { sent: true };
  return c.json(body);
});

// A new, non-reply draft (no thread yet). Mirrors createDraft's reply path, just without a threadId.
draftRoutes.post("/mailboxes/:id/compose", async (c) => {
  const { ctx, mailbox } = await loadMailboxCtx(c);
  const raw = await readJson<{ to?: unknown; cc?: unknown; bcc?: unknown; subject?: unknown; body?: unknown }>(c);
  const to = addressList(raw.to, "to", true);
  const cc = addressList(raw.cc, "cc", false);
  const bcc = addressList(raw.bcc, "bcc", false);
  if (typeof raw.subject !== "string" || !raw.subject.trim()) throw badRequest("`subject` is required");
  if (typeof raw.body !== "string") throw badRequest("`body` must be a string");
  const { gmailDraftId } = await getMailProvider(mailbox.mailProvider).createDraft(ctx, { to, cc, bcc, subject: raw.subject.trim(), body: raw.body });
  return c.json({ gmailDraftId });
});

async function loadDraft(c: Parameters<typeof loadMailboxCtx>[0]) {
  const loaded = await loadMailboxCtx(c);
  const [draft] = await loaded.db.select().from(schema.drafts)
    .where(and(eq(schema.drafts.id, c.req.param("draftId") ?? ""), eq(schema.drafts.mailboxId, loaded.mailbox.id))).limit(1);
  if (!draft) throw notFound("Draft");
  return { ...loaded, draft };
}

draftRoutes.put("/mailboxes/:id/drafts/:draftId", async (c) => {
  const { db, draft } = await loadDraft(c);
  const patch = await readJson<{ body?: unknown; to?: unknown; cc?: unknown; bcc?: unknown }>(c);
  if (patch.body !== undefined && typeof patch.body !== "string") throw badRequest("`body` must be a string");
  if (patch.body === undefined && patch.to === undefined && patch.cc === undefined && patch.bcc === undefined) throw badRequest("Nothing to change: send `body`, `to`, `cc` or `bcc`");
  if (draft.status === "sent") throw new HttpError(409, "already_sent", "This draft was sent and cannot change.");
  // Recipients the person changed in the composer. A reply always keeps at least one address in To.
  const set: Partial<typeof schema.drafts.$inferInsert> = { status: "edited", updatedAt: new Date() };
  if (typeof patch.body === "string") set.body = patch.body;
  if (patch.to !== undefined) set.to = addressList(patch.to, "to", true);
  if (patch.cc !== undefined) set.cc = addressList(patch.cc, "cc", false);
  if (patch.bcc !== undefined) set.bcc = addressList(patch.bcc, "bcc", false);
  const [row] = await db.update(schema.drafts).set(set).where(eq(schema.drafts.id, draft.id)).returning();
  return c.json(toApiDraft(row!));
});

// Two ways to answer: show the other answer. The shown one keeps the person's edits in its option. Never writes to
// the mailbox: a copy saved to Drafts earlier stays as it was, and the answer says so.
draftRoutes.post("/mailboxes/:id/drafts/:draftId/choose", async (c) => {
  const { db, draft } = await loadDraft(c);
  const { option } = await readJson<{ option?: unknown }>(c);
  const opts = draft.options ?? [];
  if (typeof option !== "number" || !Number.isInteger(option) || option < 0 || option >= opts.length) throw badRequest("`option` must be the index of one of this draft's answers");
  if (draft.status === "sent") throw new HttpError(409, "already_sent", "This draft was sent and cannot change.");
  if (draft.status === "discarded") throw new HttpError(409, "discarded", "This draft was discarded.");
  if (option === draft.shown) {
    const body: ChooseDraftResponse = { draft: toApiDraft(draft), savedCopyOutdated: false };
    return c.json(body);
  }
  const kept = opts.map((o, i) => (i === draft.shown ? { label: o.label, body: draft.body } : o));
  const next = kept[option]!;
  const reply = draft.replyToMessageId ? (await db.select({ body: schema.messages.body }).from(schema.messages).where(eq(schema.messages.id, draft.replyToMessageId)).limit(1))[0] : undefined;
  const wasSaved = draft.status === "saved" || !!draft.gmailDraftId;
  const [row] = await db.update(schema.drafts).set({
    options: kept, shown: option, body: next.body, validator: validateDraft(next.body, reply?.body ?? ""),
    // A saved copy no longer matches what shows: the draft counts as edited until it is saved again.
    status: draft.status === "saved" ? "edited" : draft.status, updatedAt: new Date(),
  }).where(eq(schema.drafts.id, draft.id)).returning();
  const body: ChooseDraftResponse = { draft: toApiDraft(row!), savedCopyOutdated: wasSaved };
  return c.json(body);
});

draftRoutes.post("/mailboxes/:id/drafts/:draftId/save", async (c) => {
  const { ctx, db, draft } = await loadDraft(c);
  if (draft.status === "sent") throw new HttpError(409, "already_sent", "This draft was sent already.");
  const thread = await loadThread(db, ctx.mailbox.id, draft.threadId);
  const reply = draft.replyToMessageId ? (await db.select().from(schema.messages).where(eq(schema.messages.id, draft.replyToMessageId)).limit(1))[0] : undefined;
  const { gmailDraftId } = await getMailProvider(ctx.mailbox.mailProvider).createDraft(ctx, {
    to: draft.to, cc: draft.cc, bcc: draft.bcc, subject: draft.subject, body: draft.body, threadId: thread.gmailId, inReplyTo: reply?.messageIdHeader ?? undefined, replyToMessageId: reply?.gmailId,
  });
  const [row] = await db.update(schema.drafts).set({ gmailDraftId, status: "saved", updatedAt: new Date() }).where(eq(schema.drafts.id, draft.id)).returning();
  return c.json(toApiDraft(row!));
});

// The only path in Remail that calls send-email. A person pressed Send.
draftRoutes.post("/mailboxes/:id/drafts/:draftId/send", async (c) => {
  const { ctx, db, draft } = await loadDraft(c);
  if (draft.status === "sent") throw new HttpError(409, "already_sent", "This draft was sent already.");
  if (draft.status === "discarded") throw new HttpError(409, "discarded", "This draft was discarded.");
  const thread = await loadThread(db, ctx.mailbox.id, draft.threadId);
  const reply = draft.replyToMessageId ? (await db.select().from(schema.messages).where(eq(schema.messages.id, draft.replyToMessageId)).limit(1))[0] : undefined;
  await getMailProvider(ctx.mailbox.mailProvider).send(ctx, {
    to: draft.to, cc: draft.cc, bcc: draft.bcc, subject: draft.subject, body: draft.body, threadId: thread.gmailId, inReplyTo: reply?.messageIdHeader ?? undefined, replyToMessageId: reply?.gmailId,
  });
  const now = new Date();
  const [row] = await db.update(schema.drafts).set({ status: "sent", updatedAt: now }).where(eq(schema.drafts.id, draft.id)).returning();
  await db.update(schema.threadState).set({ done: true, doneReason: DONE_REASON.sent, doneAt: now, needsReply: false, autoFile: null, updatedAt: now }).where(eq(schema.threadState.threadId, thread.id));
  ctx.emit({ type: "judged", threadId: thread.id, lane: "reply", priority: 0 });
  // A hand-off that was waiting on this draft keeps going: usually it waits for their answer next.
  await handoff.onDraftSent(ctx, thread.id, draft.id).catch(() => null);
  return c.json(toApiDraft(row!));
});

draftRoutes.post("/mailboxes/:id/drafts/:draftId/discard", async (c) => {
  const { ctx, db, draft } = await loadDraft(c);
  await db.update(schema.drafts).set({ status: "discarded", updatedAt: new Date() }).where(eq(schema.drafts.id, draft.id));
  // Dropping Remail's hand-off draft makes it ask what to change, instead of writing another on its own.
  await handoff.onDraftDiscarded(ctx, draft.threadId, draft.id).catch(() => null);
  return c.body(null, 204);
});
