// What `ask` reads before it answers (B14): never less than a search would show. The question as one search
// (as before) can miss what matters: "my meeting" read as type:meeting drops the mail that says it moved, a
// company typed as "Acme Ventures" matches nothing by name, and relevance order hides the newest mail. So the
// answer also reads the newest items of every person or company the question names, the newest matches of its
// names as words, and for a question about time ("latest", "has it changed") the newest items of the kind it
// asks about; then, for such a question, everything in date order, newest first.

import { sql } from "drizzle-orm";
import type { ResultRow } from "../api-types.js";
import type { EngineCtx } from "../ctx.js";
import { findEntity } from "../entities/lookup.js";
import { entityItemsSql } from "../search/entity-items.js";
import { hybridSearch, toResultRows } from "../search/hybrid.js";

/** A question about the latest state of something: its newest items must reach the model. */
export const TIME_QUESTION = /\b(latest|most recent|newest|last|recent(ly)?|chang(e|ed|es|ing)|resched\w*|moved?|postpon\w*|push(ed)? (back|out|to)|delay(ed)?|cancel(l?ed)?|updated?|updates|still|now|current(ly)?|today|tonight|tomorrow|yesterday|this (week|morning|afternoon|evening)|next|upcoming|when)\b/i;

const KIND_WORDS: [RegExp, string][] = [
  [/\b(e-?mails?|mails?|inbox|threads?|wrote|sent|replied|reply)\b/i, "mail"],
  [/\b(meetings?|calls?|events?|calendar|invites?)\b/i, "meeting"],
  [/\b(issues?|tickets?|tasks?)\b/i, "issue"],
  [/\b(deals?)\b/i, "deal"],
  [/\b(messages?|slack|dms?|chats?)\b/i, "message"],
];

/** Capitalized words a question starts with or uses as grammar, never a name. */
const NOT_NAMES = new Set(["when", "what", "who", "whom", "whose", "where", "which", "why", "how", "has", "have", "had", "is", "are", "was", "were", "did", "do", "does", "can", "could", "should", "would", "will", "i", "my", "me", "the", "a", "an", "and", "or", "any", "tell", "show", "find", "give", "list", "summarize", "summarise", "please", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday", "today", "tomorrow", "yesterday", "january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"]);

/** Names in a question: runs of capitalized words ("Acme Ventures", "Priya Shah"), emails and domains. */
export function namesIn(question: string): string[] {
  const out: string[] = [];
  for (const m of question.matchAll(/[A-Za-z0-9._%+'-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}|\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:com|io|ai|co|org|net|dev|app|vc)\b/g)) out.push(m[0].toLowerCase());
  const words = question.replace(/[A-Za-z0-9._%+'-]+@[A-Za-z0-9.-]+/g, " ").split(/[^A-Za-z0-9&'.-]+/).filter(Boolean);
  let run: string[] = [];
  const flush = () => { if (run.length) out.push(run.join(" ")); run = []; };
  for (const w of words) {
    const bare = w.replace(/[.'-]+$/, "");
    if (/^[A-Z][A-Za-z0-9&'.-]*$/.test(bare) && !NOT_NAMES.has(bare.toLowerCase())) run.push(bare);
    else flush();
  }
  flush();
  return [...new Set(out)].slice(0, 4);
}

/** The newest past items of a person or company (a company with its people), and its next few coming up. */
async function entityRows(ctx: EngineCtx, userId: string, entityId: string, now: Date, tz?: string): Promise<ResultRow[]> {
  const at = now.toISOString();
  // what happened with them, not their CRM cards (a person or company record says who, never what changed)
  const base = sql`i.user_id = ${userId} and i.deleted_at is null and i.directory = false and i.kind not in ('person', 'company') and i.id in (${entityItemsSql(entityId)})`;
  const past = (await ctx.db.execute(sql`select i.* from items i where ${base} and i.occurred_at <= ${at}::timestamptz order by i.occurred_at desc limit 8`)).rows;
  const next = (await ctx.db.execute(sql`select i.* from items i where ${base} and i.occurred_at > ${at}::timestamptz order by i.occurred_at asc limit 3`)).rows;
  return toResultRows(ctx, [...next, ...past] as unknown as Parameters<typeof toResultRows>[1], new Map(), [], { tz });
}

const time = (r: ResultRow) => Date.parse(r.when?.at ?? r.occurredAt) || 0;

export interface AskContext { rows: ResultRow[]; byDate: boolean; notes: string[] }

/**
 * The items an answer reads for a question with no page behind it (MCP, REST, the CLI). `first` is the
 * question's own search, already run. At most `max` rows; for a question about time, newest first (coming-up
 * items before them, so "when is my next" sees the next one).
 */
export async function askContext(ctx: EngineCtx, userId: string, question: string, first: ResultRow[], o: { tz?: string; max: number }): Promise<AskContext> {
  const now = ctx.now();
  const byDate = TIME_QUESTION.test(question);
  const notes: string[] = [];
  const seen = new Set<string>();
  const out: ResultRow[] = [];
  const add = (rows: ResultRow[], n: number) => { let k = 0; for (const r of rows) { if (k >= n) break; if (seen.has(r.id)) continue; seen.add(r.id); out.push(r); k++; } };

  // the people and companies it names: their newest items, whatever the words
  const names = namesIn(question);
  const wordsLeft: string[] = [];
  for (const name of names) {
    const found = await findEntity(ctx, userId, name).catch(() => null);
    const ids = !found ? [] : "id" in found ? [found.id] : found.candidates.slice(0, 2);
    if (found?.note) notes.push(found.note);
    if (!ids.length) { wordsLeft.push(name); continue; }
    for (const id of ids) add(await entityRows(ctx, userId, id, now, o.tz), 8);
  }
  // names that are no person or company: the newest items that say them (relevance first, then the newest of those)
  for (const w of wordsLeft) {
    const r = await hybridSearch(ctx, userId, { q: `"${w.replace(/"/g, "")}"`, limit: 30, tz: o.tz, understand: false }).catch(() => null);
    const hits = (r?.results ?? []).filter((x) => `${x.title} ${x.snippet ?? ""}`.toLowerCase().includes(w.toLowerCase()));
    add(hits.sort((a, b) => time(b) - time(a)), 6);
  }
  // a question about time and a kind of thing ("my latest email"): the newest of that kind
  if (byDate) {
    const kind = KIND_WORDS.find(([re]) => re.test(question))?.[1];
    if (kind && !names.length) {
      const r = await hybridSearch(ctx, userId, { q: `type:${kind}`, sort: "newest", limit: 8, tz: o.tz, understand: false }).catch(() => null);
      add(r?.results ?? [], 8);
    }
  }
  // the question's own search last in line for room, first in order when nothing above found anything
  const rest = first.filter((r) => !seen.has(r.id));
  const room = Math.max(o.max - out.length, Math.min(6, o.max));
  const merged = out.length ? [...out, ...rest.slice(0, room)] : first;
  let rows = merged.slice(0, o.max);
  if (byDate) {
    const nowMs = now.getTime();
    const up = rows.filter((r) => time(r) > nowMs).sort((a, b) => time(a) - time(b));
    const past = rows.filter((r) => time(r) <= nowMs).sort((a, b) => time(b) - time(a));
    rows = [...up, ...past];
  }
  return { rows, byDate, notes };
}
