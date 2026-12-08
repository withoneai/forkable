// What to try next when a search finds little or nothing (audit A-24, LAUNCH-CONTRACT
// `suggestion`): one suggestion on the envelope, the same field on REST, the CLI and
// MCP. In order: a misspelt word (checked against the person's own words: titles and
// names, never a dictionary), a person whose name is close, a filter that hides
// everything, a time window that is too narrow, a source that is not current, nothing
// connected yet, and plain words when none of those apply. Every suggestion that
// names a query was run first and found something; the count says how much.

import { sql } from "drizzle-orm";
import type { Freshness, SearchSuggestion } from "../api-types.js";
import type { EngineCtx } from "../ctx.js";

const TTL_MS = 10 * 60_000;
const MAX_WORDS = 60_000;
const cache = new Map<string, { at: number; stamp: string; words: Map<string, number> }>();

/** Damerau (optimal string alignment) distance: a swap of two neighbours is one edit. */
export function editDistance(a: string, b: string): number {
  const d: number[][] = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0]![j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i]![j] = Math.min(d[i - 1]![j]! + 1, d[i]![j - 1]! + 1, d[i - 1]![j - 1]! + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i]![j] = Math.min(d[i]![j]!, d[i - 2]![j - 2]! + 1);
    }
  }
  return d[a.length]![b.length]!;
}

const WORD = /[\p{L}][\p{L}\p{N}'-]{2,}/gu;
const norm = (w: string) => w.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();

/** The person's own words (titles, people and company names) with how often each appears. Cached ten minutes. */
async function wordsOf(ctx: EngineCtx, userId: string): Promise<Map<string, number>> {
  // the newest item Searchable learned of (one step down items_user_first_seen_idx), not a count of every item (perf)
  const s = (await ctx.db.execute(sql`select coalesce((select first_seen_at::text || ' ' || id from items where user_id = ${userId} and first_seen_at is not null order by first_seen_at desc, id desc limit 1), '') as m`)).rows[0] as { m: string };
  const stamp = s.m;
  const hit = cache.get(userId);
  if (hit && hit.stamp === stamp && Date.now() - hit.at < TTL_MS) return hit.words;
  const r = (await ctx.db.execute(sql`
    (select title as t from items where user_id = ${userId} and deleted_at is null and title is not null order by updated_at desc limit 100000)
    union all (select name as t from entities where user_id = ${userId} and merged_into_id is null)`)).rows as { t: string | null }[];
  const words = new Map<string, number>();
  for (const row of r) for (const m of (row.t ?? "").matchAll(WORD)) {
    const w = norm(m[0]);
    if (words.size >= MAX_WORDS && !words.has(w)) continue;
    words.set(w, (words.get(w) ?? 0) + 1);
  }
  cache.set(userId, { at: Date.now(), stamp, words });
  return words;
}

/** The query's plain words that no item holds anywhere (title, body or labels). A common word ("about", "what") is never unknown: the text search leaves it out of every item (round 2, N6). */
export async function unknownWords(ctx: EngineCtx, userId: string, words: string[]): Promise<string[]> {
  if (!words.length) return [];
  // one exists per word, read from the GIN index: an `exists` invites a scan that stops at the first hit, which
  // for a word no item holds reads every item (0.26 s at 200k); the index answers either way in a few ms (perf)
  const r = await ctx.db.transaction(async (tx) => {
    // a bitmap read of the GIN index only (a btree walk that filters each row is as slow as the scan)
    for (const k of ["enable_seqscan", "enable_indexscan", "enable_indexonlyscan"]) await tx.execute(sql.raw(`set local ${k} = off`));
    return (await tx.execute(sql`
      ${sql.join(words.map((w) => sql`select ${w}::text as w, (plainto_tsquery('english', ${w}::text)::text = '' or exists (select 1 from items i where i.user_id = ${userId} and i.deleted_at is null and i.tsv @@ plainto_tsquery('english', search_unaccent(${w}::text)))) as known`), sql` union all `)}`)).rows as { w: string; known: boolean }[];
  });
  return r.filter((x) => !x.known).map((x) => x.w);
}

/** The closest of the person's own words, within one edit (two for long words); the more common one wins a tie. */
export function closestWord(word: string, words: Map<string, number>): string | null {
  const max = word.length >= 7 ? 2 : 1;
  let best: { w: string; d: number; n: number } | null = null;
  for (const [w, n] of words) {
    if (Math.abs(w.length - word.length) > max || w === word) continue;
    // never a word cut short ("abou" for "about") or a one-off fragment of a title (round 2, N6)
    if (w.length < word.length && word.startsWith(w)) continue;
    if (n < 2) continue;
    if (w[0] !== word[0] && word.length < 6) continue;
    const d = editDistance(word, w);
    if (d > max) continue;
    if (!best || d < best.d || (d === best.d && n > best.n)) best = { w, d, n };
  }
  return best?.w ?? null;
}

/** Replaces whole words in a query, leaving filters (from:priya) and quotes as they are. */
export function replaceWords(q: string, swaps: Map<string, string>): string {
  return q.split(/(\s+)/).map((tok) => {
    if (/^-?[a-z]+:/i.test(tok)) return tok;
    const m = /^([("]*)([^()"]+?)([)".,?!]*)$/.exec(tok);
    if (!m) return tok;
    const to = swaps.get(norm(m[2]!));
    return to ? `${m[1]}${to}${m[3]}` : tok;
  }).join("");
}

/** Typed time filters in the query (after:, before:, on:, during:, updated:). */
const TIME_OPS = /(^|\s)-?(after|before|on|during|updated):("[^"]*"|\S+)/gi;

export interface GuidanceInput {
  q: string;
  /** The free words searched (no filters). */
  text: string;
  total: number;
  fallback: string | null;
  hiddenBy: { label: string; filter: string; n: number }[];
  nearPerson: string | null;
  freshness: Freshness[];
  /** since or until was asked on the request (not typed in the query). */
  timeAsked: boolean;
  /** Platforms the query names with source:/in:. */
  platforms: string[];
  /** Nothing matched the words; the rows are the nearest few by meaning (relevance floor). */
  loose?: boolean;
  /** The query had no words and no filter ("(((("). */
  noWords?: boolean;
  /** Its words are all too common to search for ("the", "of the"), with no filter (B13). */
  stopWords?: boolean;
  /** Runs a query (same request otherwise) and returns how many it finds; `noTime` drops since/until. */
  count: (q: string, opts?: { noTime?: boolean }) => Promise<number>;
  /** What was run, as operator text (the read sentence's filters written out). */
  searchedAs?: string;
  /** from:, to:, with:, about: values that are nobody Searchable knows. */
  unknownNames?: string[];
  /** "from Priya", "in Granola": what the filters ask for, in words, for "Nothing from Priya in that time". */
  what?: string;
  /** The newest item a query finds (its title and when, in the reader's words), for "the latest is ...". */
  nearest?: (q: string, opts?: { noTime?: boolean }) => Promise<{ title: string | null; human: string } | null>;
}

/** The query without one filter's operator text (each of its parts, wherever it sits). */
export function dropOps(q: string, filter: string): string {
  const parts = new Set(filter.split(/\s+/).filter(Boolean));
  return q.split(/\s+/).filter((w) => w && !parts.has(w)).join(" ").trim();
}

export async function guidanceFor(ctx: EngineCtx, userId: string, g: GuidanceInput): Promise<SearchSuggestion | null> {
  // 1. a misspelt word: always worth saying, even when other words or a near title found something
  {
    const plain = [...new Set((g.text.match(WORD) ?? []).map(norm).filter((w) => w.length >= 4 && !/\d/.test(w)))].slice(0, 6);
    const unknown = await unknownWords(ctx, userId, plain);
    if (unknown.length) {
      const words = await wordsOf(ctx, userId);
      const swaps = new Map<string, string>();
      for (const w of unknown) { const c = closestWord(w, words); if (c) swaps.set(w, c); }
      // every unknown word needs a close word of the person's own: "xyzzy plugh" is not a typo of "xyzzz plugh" (round 3, B13)
      if (swaps.size && swaps.size === unknown.length) {
        const query = replaceWords(g.q, swaps);
        const n = query !== g.q ? await g.count(query) : 0;
        if (n > 0) {
          const asked = [...swaps].map(([a, b]) => `"${b}" for "${a}"`).join(", ");
          return { kind: "spelling", text: `Did you mean ${asked}? That search finds ${n}.`, query, n };
        }
      }
    }
  }
  if (g.stopWords) return { kind: "no_words", text: "Every word in the query is too common to search for (like \"the\" or \"of\"). Give a name, a topic or a filter.", query: null, n: null };
  if (g.noWords) return { kind: "no_words", text: "The query has no words to search for. Give a word, a name or a filter.", query: null, n: null };
  if (g.loose && g.total > 0) return { kind: "loose", text: `No item has these words, and none is close in meaning; these ${g.total} are only loosely related.`, query: null, n: null };
  if (g.total > 0) return null;
  // 2. a name in a filter that is nobody the person knows ("from:nobody@nowhere.zz")
  if (g.unknownNames?.length) {
    const v = g.unknownNames[0]!;
    return { kind: "nearest", text: `${v} is not a person or company Searchable knows${g.nearPerson ? `; the closest is ${g.nearPerson}` : ""}.`, query: null, n: null, ...(g.nearPerson ? { name: g.nearPerson } : {}) };
  }
  // 3. a person whose name is close (core already folded their own records in when there were any)
  if (g.nearPerson) return { kind: "person", text: `No item has these words. Did you mean ${g.nearPerson}?`, query: g.nearPerson, n: null, name: g.nearPerson };
  // what was searched, as filters ("type:mail from:priya@... after:... before:..."): a suggested query is built from it,
  // so running it is never the same call again (B12)
  const asRun = (g.searchedAs ?? g.q).trim();
  // 4. the time window first: when the same search without it finds things, the window is what emptied the page,
  // never "source:granola has nothing" (B12). The nearest real thing is named (improvement 10).
  const typedTime = asRun.match(TIME_OPS);
  if (g.timeAsked || typedTime) {
    const query = typedTime ? asRun.replace(TIME_OPS, " ").replace(/\s+/g, " ").trim() : asRun;
    const n = query || g.timeAsked ? await g.count(query, { noTime: true }) : 0;
    if (n > 0) {
      const near = g.nearest ? await g.nearest(query, { noTime: true }).catch(() => null) : null;
      const what = g.what ? `${g.what} ` : "";
      const text = near
        ? `Nothing ${what}in that time. Without the time limit, ${n} match; the latest is ${near.title ? `"${near.title}", ` : ""}${near.human}.`
        : `Nothing ${what}in that time. Without the time limit, ${n} match.`;
      return { kind: "widen_time", text, query: query || null, n };
    }
  }
  // 5. a filter that hides everything: the one that frees the most, taken out of what was run
  const hid = g.hiddenBy.filter((h) => h.n > 0 && !new RegExp(TIME_OPS.source, "i").test(` ${h.filter}`)).sort((a, b) => b.n - a.n)[0];
  if (hid) {
    const query = dropOps(asRun, hid.filter);
    if (query !== asRun) return { kind: "drop_filter", text: `Nothing matches with ${hid.label}. Without it, ${hid.n} match.`, query: query || null, n: hid.n };
    return { kind: "drop_filter", text: `Nothing matches with ${hid.label}. Without it, ${hid.n} match.`, query: null, n: hid.n };
  }
  // 5. nothing connected, or the sources asked for are not current
  if (!g.freshness.length) return { kind: "empty_index", text: "Nothing is connected yet. The person adds tools in Searchable, Settings, Sources.", query: null, n: null };
  const behind = g.freshness.filter((f) => f.state !== "current" && (!g.platforms.length || g.platforms.includes(f.platform)));
  if (behind.length) {
    const f = behind[0]!;
    return { kind: "stale_source", text: `${f.source} is not current (${f.note ?? f.state.replace(/_/g, " ")}), so recent items may be missing.${behind.length > 1 ? ` ${behind.length - 1} more not current.` : ""}`, query: null, n: null };
  }
  return { kind: "no_match", text: "No item has these words. Try fewer words, a person's name, or drop a filter.", query: null, n: null };
}
