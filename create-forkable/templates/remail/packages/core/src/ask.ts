import { and, desc, eq, ilike, isNull, or, sql, type SQL } from "drizzle-orm";
import { ASK_RESPONSE_DEFAULTS, type AskResponse } from "./api-types.js";
import { BlockedByGrant, type AskEvidence, type Ctx, type Writer } from "./contract.js";
import { judgments as judgmentsTable, messages as messagesTable, threadState as threadStateTable, threads as threadsTable } from "./db/schema.js";
import { getMailProvider } from "./providers/registry.js";
import { backfillDaysOf, dbId, upsertThread } from "./sync.js";
import type { ThreadRecord } from "./types.js";
import { writer as writerLayer } from "./writer/index.js";

// Ask your inbox. Retrieval is code: keyword search over what is already in
// Postgres and, when that finds fewer than three good hits, a search of the
// mailbox itself through the provider (at most ten threads, stored so they
// can be cited). The writer only answers from the evidence it is handed, with
// citations code checks against that evidence.

const STOP = new Set(
  "a an the and or but if then of to in on at for from by with about into over after before between out up down off as is are was were be been being am do does did doing have has had having i me my mine we our us you your yours he she it its they them their what which who whom whose this that these those when where why how all any both each few more most other some such no nor not only own same so than too very can will just should would could did say said says tell told ask asked email emails mail inbox thread message messages did anything something someone anyone last week month today yesterday recent recently please show find".split(
    /\s+/,
  ),
);

export function keywordsOf(q: string): string[] {
  const words = q
    .toLowerCase()
    .replace(/[^\p{L}\p{N}@.\s-]/gu, " ")
    .split(/\s+/)
    .map((w) => w.replace(/^[.-]+|[.-]+$/g, ""))
    .filter((w) => w.length >= 3 && !STOP.has(w));
  return [...new Set(words)].slice(0, 8);
}

function excerptAround(body: string, keywords: string[], width = 600): string {
  const text = body.replace(/\s+/g, " ").trim();
  const lower = text.toLowerCase();
  let at = -1;
  for (const k of keywords) {
    const i = lower.indexOf(k);
    if (i >= 0 && (at < 0 || i < at)) at = i;
  }
  if (at < 0 || text.length <= width) return text.slice(0, width);
  const start = Math.max(0, at - Math.floor(width / 3));
  return `${start > 0 ? "…" : ""}${text.slice(start, start + width)}${start + width < text.length ? "…" : ""}`;
}

/** Fewer good local hits than this and Ask also searches the mailbox itself. */
export const ASK_MIN_GOOD_HITS = 3;
/** At most this many threads are read from the mailbox for one question. */
export const ASK_SEARCH_MAX_THREADS = 10;
/** Why a thread that only a search brought in is stored as done: it must not show up in a lane as if it were new mail. */
export const FOUND_BY_SEARCH = "Found by search";

interface Scored { evidence: AskEvidence[]; good: number }

/**
 * The code-level screen for a message on its way to the writer as evidence. Mail Jev screened and passed is
 * usable. Mail Jev never saw (a thread a mailbox search brought in, an older message a first import marked
 * judged without a call) gets what code can check: its body is already sanitized (HTML to text, quotes
 * stripped), and a message that carries text a reader would not see is not handed over at all. So is a
 * screened message with hidden text whose thread did not pass clean. The user's own messages are always usable.
 */
export function usableAsEvidence(m: { isFromMe: boolean; hiddenText: string; judged: boolean; screen: "pass" | "strip" | "quarantine" | null }): boolean {
  if (m.screen === "quarantine") return false;
  if (m.isFromMe || m.hiddenText.trim() === "") return true;
  return m.judged && m.screen === "pass";
}

/** Keyword retrieval over what is stored. `good` counts the threads with a strong match: two of the question's keywords, or its only one. */
export async function retrieveScored(ctx: Ctx, q: string, max = 8): Promise<Scored> {
  const keywords = keywordsOf(q);
  if (keywords.length === 0) return { evidence: [], good: 0 };
  const clauses: SQL[] = [];
  for (const k of keywords) {
    const like = `%${k.replace(/[%_]/g, "")}%`;
    clauses.push(ilike(messagesTable.subject, like), ilike(messagesTable.body, like), ilike(messagesTable.fromName, like), ilike(messagesTable.fromEmail, like));
  }
  const found = await ctx.db
    .select({
      m: messagesTable, gmailThreadId: threadsTable.gmailId, screen: threadStateTable.screen,
      judged: sql<boolean>`exists (select 1 from ${judgmentsTable} j where j.message_id = ${messagesTable.id})`,
    })
    .from(messagesTable)
    .innerJoin(threadsTable, eq(messagesTable.threadId, threadsTable.id))
    .leftJoin(threadStateTable, eq(threadStateTable.threadId, messagesTable.threadId))
    // A quarantined thread is never evidence, whatever it says.
    .where(and(eq(messagesTable.mailboxId, ctx.mailbox.id), or(...clauses), sql`${threadStateTable.screen} is distinct from 'quarantine'`))
    .orderBy(desc(messagesTable.date))
    .limit(60);
  const rows = found.filter((r) => usableAsEvidence({ isFromMe: r.m.isFromMe, hiddenText: r.m.hiddenText, judged: Boolean(r.judged), screen: r.screen }));
  const need = Math.min(2, keywords.length);
  const scored = rows.map(({ m, gmailThreadId }) => {
    const hay = `${m.subject} ${m.fromName} ${m.fromEmail} ${m.body}`.toLowerCase();
    const hits = keywords.filter((k) => hay.includes(k)).length;
    const subjectHits = keywords.filter((k) => m.subject.toLowerCase().includes(k)).length;
    return { m, gmailThreadId, hits, score: hits * 2 + subjectHits + (m.isFromMe ? 0 : 0.5) };
  });
  scored.sort((a, b) => b.score - a.score || b.m.date.getTime() - a.m.date.getTime());
  return {
    good: new Set(scored.filter((r) => r.hits >= need).map((r) => r.gmailThreadId)).size,
    evidence: scored.slice(0, max).map(({ m, gmailThreadId }) => ({
      threadId: gmailThreadId,
      subject: m.subject,
      from: m.isFromMe ? "me" : `${m.fromName} <${m.fromEmail}>`,
      date: m.date.toISOString(),
      excerpt: excerptAround(m.body, keywords),
    })),
  };
}

export async function retrieve(ctx: Ctx, q: string, max = 8): Promise<AskEvidence[]> {
  return (await retrieveScored(ctx, q, max)).evidence;
}

/**
 * The mailbox searches for a question, strictest first: its three longest
 * keywords together, then any of its keywords. Gmail search syntax (a space
 * is AND, braces are OR); Outlook gets the same words as a search phrase.
 */
export function searchQueries(keywords: string[], platform: string = "gmail"): string[] {
  const words = keywords.map((k) => k.replace(/[{}()"]/g, "")).filter((k) => k.length >= 3);
  if (words.length === 0) return [];
  const strict = [...words].sort((a, b) => b.length - a.length).slice(0, 3);
  const out = [strict.join(" ")];
  if (words.length > 1) out.push(platform === "outlook-mail" ? words.join(" OR ") : `{${words.join(" ")}}`);
  return out;
}

/**
 * Stores threads a mailbox search found. A thread Remail already has is only
 * refreshed. A new one that is older than the first-import window, or is not
 * in the inbox any more, is stored as done with the reason "Found by search":
 * it can be cited and opened, and it never shows in a lane, is never judged
 * and never comes back as a follow-up. A new one that is recent and still in
 * the inbox is left for the normal judging pass.
 */
export async function storeFound(ctx: Ctx, found: ThreadRecord[]): Promise<{ added: number; filedAway: number }> {
  const mail = getMailProvider(ctx.mailbox.mailProvider);
  const windowStart = Date.now() - backfillDaysOf(ctx) * 864e5;
  let added = 0;
  let filedAway = 0;
  for (const t of found) {
    const id = dbId(ctx.mailbox.id, t.id);
    const r = await upsertThread(ctx, t);
    if (!r.inserted) continue;
    added++;
    const inbound = t.messages.filter((m) => !m.isFromMe);
    const old = new Date(t.lastMessageAt).getTime() < windowStart;
    const inInbox = !mail.readsInboxLabel || inbound.some((m) => m.labelIds.includes("INBOX"));
    if (!old && inInbox && inbound.length > 0) continue;
    const now = new Date();
    await ctx.db.update(messagesTable).set({ judgedAt: now }).where(and(eq(messagesTable.threadId, id), isNull(messagesTable.judgedAt)));
    await ctx.db
      .insert(threadStateTable)
      .values({ threadId: id, mailboxId: ctx.mailbox.id, lane: "other", rule: "found by a mailbox search for Ask: stored, never sorted", priority: 0, confidence: 1, done: true, doneReason: FOUND_BY_SEARCH, doneAt: now, followUpShownAt: now })
      .onConflictDoNothing();
    filedAway++;
  }
  return { added, filedAway };
}

/**
 * Searches the mailbox itself for a question, at most ASK_SEARCH_MAX_THREADS
 * threads, and stores what it finds. One provider call, two when the strict
 * search finds nothing. A refusal or an error is reported, never thrown
 * (except a lost grant): the answer is then written from what is stored.
 */
export async function searchMailbox(ctx: Ctx, q: string): Promise<AskResponse["mailboxSearch"]> {
  const mail = getMailProvider(ctx.mailbox.mailProvider);
  const queries = searchQueries(keywordsOf(q), mail.platform);
  const out: AskResponse["mailboxSearch"] = { ran: false, queries: [], threads: 0, added: 0, error: null };
  for (const query of queries) {
    try {
      out.ran = true;
      out.queries.push(query);
      const res = await mail.listThreads(ctx, { query, max: ASK_SEARCH_MAX_THREADS });
      const found = res.threads.slice(0, ASK_SEARCH_MAX_THREADS);
      if (found.length === 0) continue;
      out.threads = found.length;
      out.added = (await storeFound(ctx, found)).added;
      break;
    } catch (e) {
      if ((e as { code?: string }).code === "reconnect_required") throw e;
      out.error = e instanceof BlockedByGrant ? "Searching the mailbox is not something you allowed Remail to do." : "The mailbox search failed, so the answer uses what Remail had stored.";
      break;
    }
  }
  return out;
}

export async function askInbox(ctx: Ctx, w: Writer, q: string): Promise<AskResponse> {
  let local = await retrieveScored(ctx, q);
  let mailboxSearch: AskResponse["mailboxSearch"] = ASK_RESPONSE_DEFAULTS.mailboxSearch;
  // Thin local evidence: look in the mailbox itself, store what it has, and read again.
  if (local.good < ASK_MIN_GOOD_HITS && keywordsOf(q).length > 0) {
    mailboxSearch = await searchMailbox(ctx, q);
    if (mailboxSearch.threads > 0) local = await retrieveScored(ctx, q);
  }
  return { ...(await writerLayer.ask(ctx, w, q, local.evidence)), mailboxSearch };
}

export const ask = { keywordsOf, retrieve, retrieveScored, usableAsEvidence, searchQueries, searchMailbox, storeFound, askInbox };
