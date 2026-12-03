import { Hono } from "hono";
import { and, desc, eq, ne, sql } from "drizzle-orm";
import {
compareRank, rankOf, plainRule, otherThreadsOfSender, unsubscribeAllowed, unsubscribeHint, unsubscribeThread, type UnsubscribeResponse, matterSiblings,   DONE_REASON, LANES, calendar, closing, handoff, excludedLabels, getMailProvider, normalizeCategories, schema, sync,
  type AllInboxResponse, type ApiMessage, type InboxResponse, type Judgment, type Lane, type ThreadAction, type ThreadHtmlResponse, type ThreadResponse, type VipTier,
} from "@remail/core";
import type { AppEnv } from "../deps.js";
import { badRequest, notFound } from "../errors.js";
import { loadSettings } from "../ctx.js";
import { currentUser } from "../session.js";
import { neverFileSendersOf } from "./closing.js";
import { inboxRowFor, inboxRows, laneCounts, latestInbound, loadMailboxCtx, mailHealth, loadThread, readJson, storedHtml, keptHtml, threadMessages, toApiDraft, toApiAttachments } from "./lib.js";

export const inboxRoutes = new Hono<AppEnv>();

inboxRoutes.get("/mailboxes/:id/inbox", async (c) => {
  const { ctx, mailbox, db } = await loadMailboxCtx(c);
  const deps = c.get("deps");
  const laneParam = c.req.query("lane");
  const lane = laneParam && (LANES as readonly string[]).includes(laneParam) ? (laneParam as Lane) : undefined;
  if (laneParam && !lane) throw badRequest(`Unknown lane "${laneParam}"`);
  const includeDone = c.req.query("includeDone") === "1";
  const off = excludedLabels(normalizeCategories(ctx.settings.mailCategories));
  const [rows, counts, judging] = await Promise.all([
    inboxRows(db, mailbox.id, { lane, includeDone, off }),
    laneCounts(db, mailbox.id, off),
    deps.scheduler.judgingCount(mailbox.id),
  ]);
  const health = await mailHealth(db, mailbox, ctx.settings, judging);
  const body: InboxResponse = { rows, counts, syncing: deps.scheduler.isSyncing(mailbox.id), judging, health };
  return c.json(body);
});

// All inboxes: one lane across every live mailbox, ranked together. Each row
// carries its mailbox, so the UI opens and acts on it in its own account.
inboxRoutes.get("/inbox/all", async (c) => {
  const deps = c.get("deps");
  const user = await currentUser(c, { create: false });
  if (!user) throw notFound("Mailbox");
  const laneParam = c.req.query("lane");
  const lane = laneParam && (LANES as readonly string[]).includes(laneParam) ? (laneParam as Lane) : undefined;
  if (laneParam && !lane) throw badRequest(`Unknown lane "${laneParam}"`);
  const mailboxes = await deps.db
    .select()
    .from(schema.mailboxes)
    .where(and(eq(schema.mailboxes.userId, user.id), eq(schema.mailboxes.source, "live")))
    .orderBy(schema.mailboxes.createdAt);
  const per = await Promise.all(mailboxes.map(async (m) => {
    const settings = await loadSettings(deps, m.id);
    const off = excludedLabels(normalizeCategories(settings.mailCategories));
    const [rows, counts, judging] = await Promise.all([
      inboxRows(deps.db, m.id, { lane, off }),
      laneCounts(deps.db, m.id, off),
      deps.scheduler.judgingCount(m.id),
    ]);
    const tag = { id: m.id, label: m.label, address: m.address };
    return { rows: rows.map((r) => ({ ...r, mailbox: tag })), counts, judging, syncing: deps.scheduler.isSyncing(m.id) };
  }));
  const counts = Object.fromEntries(LANES.map((l) => [l, per.reduce((n, p) => n + (p.counts[l] ?? 0), 0)])) as Record<Lane, number>;
  // The same order each mailbox uses on its own (core `compareRank`): pins, your goal order, priority, the newest message.
  const rows = per.flatMap((p) => p.rows).sort((a, b) => compareRank(rankOf(a), rankOf(b)));
  const body: AllInboxResponse = {
    rows,
    counts,
    syncing: per.some((p) => p.syncing),
    judging: per.reduce((n, p) => n + p.judging, 0),
    mailboxes: mailboxes.map((m) => ({ id: m.id, label: m.label, address: m.address })),
  };
  return c.json(body);
});

inboxRoutes.get("/mailboxes/:id/threads/:threadId", async (c) => {
  const { ctx, mailbox, db } = await loadMailboxCtx(c);
  const thread = await loadThread(db, mailbox.id, c.req.param("threadId"));
  const [state] = await db.select().from(schema.threadState).where(eq(schema.threadState.threadId, thread.id)).limit(1);
  if (!state) throw notFound("Thread");
  const msgs = await threadMessages(db, thread.id);
  const latest = latestInbound(msgs);
  const row = await inboxRowFor(db, mailbox.id, thread.id);

  const [why, draftRow, vipRow, senderRow] = await Promise.all([
    latest
      ? db.select().from(schema.judgments).where(eq(schema.judgments.messageId, latest.id)).orderBy(schema.judgments.id)
      : Promise.resolve([]),
    db.select().from(schema.drafts).where(and(eq(schema.drafts.threadId, thread.id), ne(schema.drafts.status, "discarded"))).orderBy(desc(schema.drafts.updatedAt)).limit(1).then((r) => r[0] ?? null),
    state.vipId ? db.select().from(schema.vips).where(eq(schema.vips.id, state.vipId)).limit(1).then((r) => r[0] ?? null) : Promise.resolve(null),
    latest ? db.select().from(schema.senders).where(and(eq(schema.senders.mailboxId, mailbox.id), eq(schema.senders.email, latest.fromEmail))).limit(1).then((r) => r[0] ?? null) : Promise.resolve(null),
  ]);

  let vip = vipRow;
  if (!vip && latest) {
    const email = latest.fromEmail.toLowerCase();
    const domain = email.split("@")[1] ?? "";
    const candidates = await db.select().from(schema.vips).where(eq(schema.vips.mailboxId, mailbox.id));
    vip = candidates.find((v) => (v.matchKind === "address" && v.match.toLowerCase() === email) || (v.matchKind === "domain" && v.match.toLowerCase() === domain)) ?? null;
  }

  let threadsWithThem: ThreadResponse["person"]["threadsWithThem"] = [];
  if (latest) {
    const others = await db
      .select({ id: schema.threads.id, subject: schema.threads.subject, lastMessageAt: schema.threads.lastMessageAt })
      .from(schema.threads)
      .where(and(
        eq(schema.threads.mailboxId, mailbox.id),
        ne(schema.threads.id, thread.id),
        sql`exists (select 1 from ${schema.messages} m where m.thread_id = ${schema.threads.id} and lower(m.from_email) = ${latest.fromEmail.toLowerCase()})`,
      ))
      .orderBy(desc(schema.threads.lastMessageAt))
      .limit(5);
    threadsWithThem = others.map((t) => ({ threadId: t.id, subject: t.subject, lastMessageAt: t.lastMessageAt.toISOString() }));
  }

  const invite = await calendar.inviteFor(ctx, thread.gmailId).catch(() => null);

  const messages: ApiMessage[] = msgs.map((m) => ({
    id: m.id,
    from: { name: m.fromName, email: m.fromEmail },
    to: m.to,
    cc: m.cc,
    date: m.date.toISOString(),
    subject: m.subject,
    body: m.body,
    isFromMe: m.isFromMe,
    attachments: toApiAttachments(m),
    screen: latest && m.id === latest.id ? state.screen : "pass",
  }));

  const body: ThreadResponse = {
    thread: { id: thread.id, subject: thread.subject, lastMessageAt: thread.lastMessageAt.toISOString(), participants: thread.participants },
    state: row,
    messages,
    why: why.map((j): Judgment => ({
      question: j.question, label: j.label, kind: j.kind, answer: j.answer, probability: j.probability, confidence: j.confidence,
      probabilities: j.probabilities ?? undefined, model: j.model,
    })),
    rule: state.rule,
    ruleText: plainRule(state.rule),
    judgedBy: state.judgedBy,
    ask: state.ask,
    draft: draftRow ? toApiDraft(draftRow) : null,
    person: {
      name: latest?.fromName ?? row.from.name,
      email: latest?.fromEmail ?? row.from.email,
      vip: vip ? { id: vip.id, name: vip.name, tier: vip.tier, rules: vip.rules } : null,
      senderStatus: senderRow?.status ?? "unknown",
      threadsWithThem,
    },
    invite,
    matter: await matterSiblings(ctx, thread.id).catch(() => null),
    // Offered only on mail judged a newsletter or automated, never on a person's.
    unsubscribe: unsubscribeHint(latest, latest ? await unsubscribeAllowed(ctx, thread.id, latest.id) : false),
    handoff: await handoff.live(db, thread.id),
  };
  return c.json(body);
});

// The reader asks for HTML lazily. Messages that already carry HTML (fixtures, an
// earlier open) answer from the database; the rest come from Gmail once and are kept.
inboxRoutes.get("/mailboxes/:id/threads/:threadId/html", async (c) => {
  const { ctx, mailbox, db } = await loadMailboxCtx(c);
  const thread = await loadThread(db, mailbox.id, c.req.param("threadId"));
  const msgs = await threadMessages(db, thread.id);
  const html: Record<string, string> = {};
  const missing: typeof msgs = [];
  for (const m of msgs) {
    const stored = storedHtml(mailbox, m);
    if (stored) html[m.id] = stored;
    else missing.push(m);
  }
  // Only Gmail's own text/html part counts. Fetched once per thread, kept in messages.html.
  if (missing.length > 0 && mailbox.source === "live") {
    const fetched = await getMailProvider(ctx.mailbox.mailProvider).threadHtml(ctx, thread.gmailId).catch(() => ({}) as Record<string, string>);
    for (const m of missing) {
      const h = fetched[m.gmailId];
      if (!h) continue;
      // The reader gets exactly what is kept, so it and the image route number the same document.
      const kept = keptHtml(h);
      html[m.id] = kept;
      await db.update(schema.messages).set({ html: kept }).where(eq(schema.messages.id, m.id));
    }
  }
  const body: ThreadHtmlResponse = { html };
  return c.json(body);
});

inboxRoutes.post("/mailboxes/:id/threads/:threadId/actions", async (c) => {
  const { ctx, mailbox, db } = await loadMailboxCtx(c);
  const thread = await loadThread(db, mailbox.id, c.req.param("threadId"));
  const action = await readJson<ThreadAction>(c);
  if (!action || typeof action.action !== "string") throw badRequest("Missing action");
  const where = eq(schema.threadState.threadId, thread.id);
  const msgs = await threadMessages(db, thread.id);
  const latest = latestInbound(msgs);
  const now = new Date();

  switch (action.action) {
    case "done":
      // Done archives for real (settings.archiveOnDone): one provider call takes it out of the inbox.
      await closing.markDone(ctx, thread.id, { reason: DONE_REASON.you });
      // Done on a thread that came back from a hand-off clears it (docs/HANDOFF.md).
      await handoff.onThreadDone(ctx, thread.id);
      break;
    case "undo":
      // Reopens, puts the thread back in the inbox when it was archived, and keeps Remail from filing it again.
      await closing.undo(ctx, thread.id);
      // `always`: and never file this sender's mail again (a sender rule, listed with the sender lanes).
      if (action.always) await neverFileSendersOf(ctx, [thread.id]);
      break;
    case "unsubscribe":
      await unsubscribeThread(ctx, thread.id, c.get("deps").unsubscribeIo);
      break;
    case "pin":
      // A pin is the user saying "do not lose this": it is no longer a filing candidate either.
      await db.update(schema.threadState).set({ pinned: true, autoFile: null, updatedAt: now }).where(where);
      break;
    case "unpin":
      await db.update(schema.threadState).set({ pinned: false, updatedAt: now }).where(where);
      await sync.redecide(ctx, { threadIds: [thread.id] });
      break;
    case "snooze": {
      const until = new Date(action.until);
      if (Number.isNaN(until.getTime())) throw badRequest("snooze needs an ISO date in `until`");
      await db.update(schema.threadState).set({ snoozedUntil: until, updatedAt: now }).where(where);
      break;
    }
    case "reply_later":
      await db.update(schema.threadState).set({ replyLater: sql`not ${schema.threadState.replyLater}`, updatedAt: now }).where(where);
      break;
    case "let_in":
    case "screen_out": {
      if (!latest) throw badRequest("This thread has no sender to screen");
      const status = action.action === "let_in" ? "let_in" : "screened_out";
      // Letting a sender in also ends an "unsubscribed" rule: it is listed only while the sender is screened out.
      await db.insert(schema.senders)
        .values({ mailboxId: mailbox.id, email: latest.fromEmail, name: latest.fromName, status })
        .onConflictDoUpdate({ target: [schema.senders.mailboxId, schema.senders.email], set: { status, name: latest.fromName, ...(status === "let_in" ? { unsubscribedAt: null } : {}) } });
      await sync.redecide(ctx, { sender: latest.fromEmail });
      break;
    }
    case "add_vip": {
      if (!latest) throw badRequest("This thread has no sender to add");
      const tier: VipTier = action.tier ?? "key";
      const existing = await db.select({ id: schema.vips.id }).from(schema.vips)
        .where(and(eq(schema.vips.mailboxId, mailbox.id), eq(schema.vips.matchKind, "address"), eq(schema.vips.match, latest.fromEmail)));
      if (existing.length === 0) {
        const { newId } = await import("@remail/core");
        await db.insert(schema.vips).values({ id: newId("vip"), mailboxId: mailbox.id, name: latest.fromName || latest.fromEmail, matchKind: "address", match: latest.fromEmail, tier });
      }
      await sync.redecide(ctx);
      break;
    }
    case "move": {
      // A sticky move: the lane is remembered on the thread and the policy keeps it there. null hands it back.
      const to = action.lane;
      if (to !== null && (!(LANES as readonly string[]).includes(to) || to === "screener")) throw badRequest(`You cannot move a thread to "${String(to)}"`);
      await db.update(schema.threadState).set({ manualLane: to, manualLaneAt: to === null ? null : now, updatedAt: now }).where(where);
      if (action.always) {
        if (!latest || latest.isFromMe) throw badRequest("This thread has no sender to remember a lane for");
        await db.insert(schema.senders)
          .values({ mailboxId: mailbox.id, email: latest.fromEmail, name: latest.fromName, laneOverride: to, laneOverrideAt: to === null ? null : now })
          .onConflictDoUpdate({ target: [schema.senders.mailboxId, schema.senders.email], set: { laneOverride: to, laneOverrideAt: to === null ? null : now } });
        // The sender's other threads follow now, not at some later re-decide. This thread too, whoever wrote on it.
        await sync.redecide(ctx, { sender: latest.fromEmail });
        await sync.redecide(ctx, { threadIds: [thread.id] });
      } else {
        await sync.redecide(ctx, { threadIds: [thread.id] });
      }
      break;
    }
    default:
      throw badRequest(`Unknown action "${String((action as { action: string }).action)}"`);
  }
  const row = await inboxRowFor(db, mailbox.id, thread.id);
  ctx.emit({ type: "judged", threadId: thread.id, lane: row.lane, priority: row.priority });
  return c.json(row);
});


// Unsubscribe from the sender of a thread: one click when the sender offers it over https, else a mailto draft
// the user sends, else the https link to open. Then the sender is screened out and the thread is done.
inboxRoutes.post("/mailboxes/:id/threads/:threadId/unsubscribe", async (c) => {
  const { ctx, mailbox, db } = await loadMailboxCtx(c);
  const thread = await loadThread(db, mailbox.id, c.req.param("threadId"));
  const res = await unsubscribeThread(ctx, thread.id, c.get("deps").unsubscribeIo);
  // The sender is screened out now, so their open threads all sit in Other. The ones the list still shows there
  // (this one and pinned ones left out) are what "file the other N too" would send to POST /lanes/other/done.
  let otherThreadIds: string[] = [];
  if (res.ok && !res.senderKept && res.sender.email) {
    const off = excludedLabels(normalizeCategories(ctx.settings.mailCategories));
    otherThreadIds = otherThreadsOfSender(await inboxRows(db, mailbox.id, { lane: "other", off }), res.sender.email, thread.id);
  }
  const body: UnsubscribeResponse = { ...res, otherThreadIds, row: await inboxRowFor(db, mailbox.id, thread.id) };
  return c.json(body);
});
