import { Hono } from "hono";
import { and, desc, eq, inArray, ne } from "drizzle-orm";
import { PRESSURE_NOTE, buildNextQueue, handoff, nextHandoffOf, compareNext, excludedLabels, normalizeCategories, schema, type Db, type NextCard, type NextResponse } from "@remail/core";
import type { AppEnv } from "../deps.js";
import { notFound } from "../errors.js";
import { loadSettings } from "../ctx.js";
import { currentUser } from "../session.js";
import { inboxRows, loadMailboxCtx, toApiDraft } from "./lib.js";

// Next (docs/NEXT.md): the threads that need the person, one at a time, in the lanes' own order.
// Read only: every answer goes through the routes the inbox already uses.

export const nextRoutes = new Hono<AppEnv>();

type Tag = { id: string; label: string; address: string | null };

/** The queue of one mailbox. Rows come from the same query as the lanes, so a card is in Next exactly when it is in a lane. */
export async function nextCards(db: Db, mailboxId: string, off: string[], tag?: Tag): Promise<NextCard[]> {
  const rows = await inboxRows(db, mailboxId, { off });
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.threadId);
  const [states, drafts, kinds] = await Promise.all([
    db.select({ threadId: schema.threadState.threadId, summary: schema.threadState.summary, gist: schema.threadState.gist, ask: schema.threadState.ask, rule: schema.threadState.rule })
      .from(schema.threadState).where(inArray(schema.threadState.threadId, ids)),
    db.select().from(schema.drafts)
      .where(and(inArray(schema.drafts.threadId, ids), ne(schema.drafts.status, "discarded"), ne(schema.drafts.status, "sent")))
      .orderBy(desc(schema.drafts.updatedAt)),
    // Jev's kind answer per message, newest message first, for the new-sender pick (cold pitch probability).
    db.select({ threadId: schema.messages.threadId, probabilities: schema.judgments.probabilities })
      .from(schema.judgments)
      .innerJoin(schema.messages, eq(schema.messages.id, schema.judgments.messageId))
      .where(and(inArray(schema.messages.threadId, ids), eq(schema.judgments.question, "kind"), eq(schema.messages.isFromMe, false)))
      .orderBy(desc(schema.messages.date)),
  ]);
  const pitchOf = new Map<string, number | null>();
  for (const k of kinds) if (!pitchOf.has(k.threadId)) pitchOf.set(k.threadId, typeof k.probabilities?.cold_pitch === "number" ? k.probabilities.cold_pitch : null);
  // Hand-offs that came back: the hand-off module's own read, one per such row (a handful at most).
  const back = new Map(await Promise.all(rows.filter((r) => r.handoff && r.handoff.state !== "working").map(async (r) => [r.threadId, nextHandoffOf(await handoff.live(db, r.threadId))] as const)));
  const state = new Map(states.map((s) => [s.threadId, s]));
  const draftOf = new Map<string, (typeof drafts)[number]>();
  for (const d of drafts) if (!draftOf.has(d.threadId)) draftOf.set(d.threadId, d);
  return buildNextQueue(rows.map((row) => {
    const s = state.get(row.threadId);
    const d = draftOf.get(row.threadId);
    return { row, mailboxId, ...(tag ? { mailbox: tag } : {}), draft: d ? toApiDraft(d) : null, summary: s?.summary ?? null, gist: s?.gist ?? null, ask: s?.ask ?? null,
      pitch: pitchOf.get(row.threadId) ?? null, pushed: !!s?.rule?.includes(PRESSURE_NOTE), handoff: back.get(row.threadId) ?? null };
  }));
}

nextRoutes.get("/mailboxes/:id/next", async (c) => {
  const { ctx, mailbox, db } = await loadMailboxCtx(c);
  const off = excludedLabels(normalizeCategories(ctx.settings.mailCategories));
  const tag = { id: mailbox.id, label: mailbox.label, address: mailbox.address };
  const body: NextResponse = { cards: await nextCards(db, mailbox.id, off), mailboxes: [tag] };
  return c.json(body);
});

// All inboxes: each live mailbox's queue, merged with the same order. Each card carries its mailbox.
nextRoutes.get("/next/all", async (c) => {
  const deps = c.get("deps");
  const user = await currentUser(c, { create: false });
  if (!user) throw notFound("Mailbox");
  const mailboxes = await deps.db.select().from(schema.mailboxes)
    .where(and(eq(schema.mailboxes.userId, user.id), eq(schema.mailboxes.source, "live")))
    .orderBy(schema.mailboxes.createdAt);
  const per = await Promise.all(mailboxes.map(async (m) => {
    const settings = await loadSettings(deps, m.id);
    return nextCards(deps.db, m.id, excludedLabels(normalizeCategories(settings.mailCategories)), { id: m.id, label: m.label, address: m.address });
  }));
  const body: NextResponse = {
    cards: per.flat().sort(compareNext),
    mailboxes: mailboxes.map((m) => ({ id: m.id, label: m.label, address: m.address })),
  };
  return c.json(body);
});
