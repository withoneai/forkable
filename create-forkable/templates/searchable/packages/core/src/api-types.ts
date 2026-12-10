// HTTP types (docs/CONTRACT.md sections 6 and 7). Browser-safe: types only.

import type {
  Capability, SettingsData, ItemKind, ItemFacets, EntityRole, SourceHealth, RunSummary, RunTrigger,
  ProfileSetting, SearchProfile, LedgerActor, ErrorCode,
} from "./contract.js";
import type { DateProposal } from "./query/dates.js";
import type { Understood, UnderstandChoice, UnderstandSuggestion } from "./query/understand.js";

export type { DateProposal, Understood, UnderstandChoice, UnderstandSuggestion };

export interface ApiUser { id: string; name: string | null; email: string | null; avatarUrl: string | null; isSample: boolean }
export interface MeResponse { user: ApiUser | null; signedIn: boolean; connect: {
  configured: boolean; signInUrl: string | null;
  /** Which Connect app signs people in: Searchable's own (default, token mode), the fork's own (key mode), off (sample only), or a pod. */
  mode?: "default" | "own" | "off" | "pod";
  /** Plain words when One ended this browser's sign-in (token mode); null otherwise. */
  notice?: string | null;
};  capability: Capability; settings: SettingsData | null; database?: DatabaseInfo | null }
/** Where this Searchable keeps its data, as the running server knows it (Settings, Database). Signed-in callers only. */
export interface DatabaseInfo {
  kind: "embedded" | "external" | "pglite";
  /** The connection string with its password masked. */
  url: string;
  /** The embedded data folder, with the home folder shown as ~; null for an external database. */
  dataDir: string | null;
  port: number | null;
  version: string;
}

export interface ResultRow {
  id: string; kind: ItemKind; platform: string; sourceId: string; sourceName: string; logoUrl: string;
  title: string; titleHighlights: [number, number][];
  context: string | null;
  snippet: string | null; snippetHighlights: [number, number][];
  occurredAt: string; updatedAt: string | null; url: string | null;
  people: { entityId: string; name: string; role: EntityRole; avatarUrl: string | null }[];
  facets: ItemFacets; lane: Lane | null; importance: number | null;
  groupCount: number;
  /** One row per human (D43): the other platforms whose records for the same person or company folded into this row. */
  alsoIn?: string[];
  /** Why this row is first when an exact match put it there: an email, a domain, an id or the whole name. */
  exact?: "email" | "domain" | "id" | "name" | null;
  score: number; ranks: { kw: number | null; vec: number | null; title: number | null; rerank: number | null };
  /** Only when the request asked for `debug`. */
  debug?: RowDebug;
  /** The one time that matters for this row, named, in the reader's zone (LAUNCH-CONTRACT, audit D). */
  when: When;
  /** Every time Searchable knows for it, ISO with the reader's offset; null when unknown. */
  times: Times;
  /** Its place in its thread or timeline; null when it has none. */
  position: Position | null;
  /** Its source is not current (behind, needs sign-in, failing): the time may be out of date. */
  stale: boolean;
  /** It has not happened yet (an event ahead, a task due later). */
  upcoming: boolean;
  /** On a story: how it relates to the thing the story is about (prep before a meeting, a follow-up after it). */
  relation?: Relation;
  // ---- consolidation (LAUNCH-CONTRACT, Thing): one row per real-world thing ----
  /** The thing this row stands for ("thg_..."), or the item id when it is a thing on its own. Equals `id` unless the row is unconsolidated (`consolidate: false`). */
  thingId?: string;
  /** The item this row shows (its title, snippet and preview). */
  best?: string;
  /** Every tool and account holding a copy or part of it, with counts. A single item has one entry. */
  sources?: ThingSource[];
  /** The records behind the row, the shown one first. A single item has one member. */
  members?: ThingMember[];
  /** Why this row is a member of its thing (only on unconsolidated rows); null on the shown record. */
  mergedBecause?: MergedBecause | null;
  /** How sure the fold is: the lowest member confidence, 1 for exact keys. */
  confidence?: number;
  /** Fields the members disagree on (filled from phase 7). */
  conflicts?: unknown[];
  /** The people and companies this row is about (its copies' included; a deal is about its company). */
  entityIds?: string[];
  /** This row stands for more than itself: a recurring meeting's instances (series), a channel's threads of one day (channel_day), or the calendar answers and invitations sent as mail about one meeting (calendar_replies). */
  grouped?: { by: "series" | "channel_day" | "calendar_replies"; count: number };
  /** Records that link to or name this one (a Slack message linking this doc, a mail naming this issue), newest first, at most 5. */
  mentionedIn?: { count: number; items: { id: string; platform: string; title: string; occurredAt: string }[] };
}
export interface ThingSource { platform: string; account: string | null; count: number }

/** Where a person worked, by event time (consolidation phase 7): one person who moved is one person with this history. */
export interface CompanySpan {
  companyId: string | null; name: string; domain: string | null;
  /** First and last activity there (or the CRM record's dates); null when unknown or still going. */
  from: string | null; to: string | null;
  /** In plain words: "34 items they sent", "their HubSpot record". */
  evidence: string;
  basis: "activity" | "record" | "record_change";
  /** The newest one: where they are now. */
  current: boolean;
}

/** One side of a pair waiting for a person (the review queue). */
export interface ReviewSide extends EntityChip { emails: string[]; company: string | null; recent: { id: string; title: string; platform: string; occurredAt: string }[] }
/**
 * A doubtful pair in the review queue (consolidation phase 4): "maybe the same person" from the
 * match check, or "merged automatically, please check" from the merge audit. Read only for agents.
 */
export interface ReviewItem {
  id: string;
  kind: "possible_match" | "merge_check";
  a: ReviewSide; b: ReviewSide;
  /** One plain sentence: why Searchable asks. */
  reason: string;
  confidence: number;
  /** Items the answer changes (both sides together): the queue's order, with the doubt. */
  impact: number;
  createdAt: string;
}
export interface ReviewResponse { total: number; items: ReviewItem[]; /** Pairs that can be answered at once, with a preview (a queue of a thousand is cleared in minutes). */ groups?: ReviewGroup[] }
export interface ReviewGroup {
  id: "likely_same" | "unsure" | "few_items" | "companies" | "merge_checks";
  label: string; detail: string; count: number;
  /** The answer Searchable suggests for the whole group, or null when it cannot. */
  suggested: ReviewDecision | null;
  preview: ReviewItem[];
}
/** Decisions a person makes in the queue; agents never call this. */
export type ReviewDecision = "merge" | "not_same" | "keep" | "separate";
/** A lookup by name, email or domain: one entity, or the candidates when more than one fits (never a guess). */
export type EntityLookup = { entityId: string; ambiguous: null } | { entityId: null; ambiguous: { id: string; type: "person" | "company"; name: string; company: string | null; emails: string[]; itemCount: number }[] };
export interface MergedBecause {
  rule: "copy" | "ical" | "message_id" | "url" | "issue_key" | "title_time" | "deal_title" | "email" | "name" | "judged" | "user";
  /** One plain sentence: "Same calendar invite". */
  detail: string;
  confidence: number;
}
export interface ThingMember {
  id: string; platform: string; account: string | null; sourceName: string;
  role: "record" | "copy" | "note" | "invite" | "recording" | "instance" | "mention";
  kind: string; title: string; occurredAt: string;
  mergedBecause: MergedBecause | null;
}

// ---------- time (LAUNCH-CONTRACT; audit D) ----------

/** What `when.at` means. */
export type WhenKind = "sent" | "received" | "starts" | "due" | "closes" | "created" | "edited" | "happened";
export interface When {
  /** ISO 8601 with the reader's offset ("2026-12-03T02:30:00+03:00"); a date-only value is that day's start in the reader's zone. */
  at: string;
  kind: WhenKind;
  /** "12 hours ago, Thu 3 Dec 02:30 GMT+3"; "in 4 days, Mon 7 Dec 20:00 to 20:30 GMT+3 (09:00 Los Angeles)"; "Tue 22 Dec, all day". */
  human: string;
  /** The reader's zone the times are written in. */
  tz: string;
  /** The zone the source wrote it in, when known and different from tz. */
  sourceTz: string | null;
  /** A calendar date with no time of day (an all-day event, a due or close date). */
  dateOnly: boolean;
  /** The record has no date of its own: `at` is when Searchable first saw it ("date unknown, first seen ..."). */
  guessed?: boolean;
  /** An all-day span's last day ("2026-12-10"), when it covers more than one day. */
  lastDay?: string;
}
export interface Times {
  happened: string | null; end: string | null; created: string | null; edited: string | null; due: string | null;
  firstSeen: string | null; lastSynced: string | null;
  /** firstSeen is an estimate: Searchable held this record before it kept first-seen times (never "new" in the change feed). */
  firstSeenEstimated?: true;
}
export interface Position { in: "thread" | "timeline"; n: number; of: number; prev: string | null; next: string | null }
export type SortOrder = "best" | "newest" | "oldest" | "upcoming";
export type FreshnessState = "current" | "behind" | "needs_sign_in" | "failing" | "never_synced";
export interface Freshness {
  /** "Gmail, dana@acme.com" */
  source: string; platform: string; account: string | null;
  state: FreshnessState;
  lastSyncedAt: string | null;
  /** "updated 4 days ago and needs you to sign in again"; null when current. */
  note: string | null;
  sourceIds: string[];
  /** The newest item this tool and account brought (not in the future, never a first-seen guess), so an agent can
   * judge a source that updates without bringing anything new; null when it holds no dated item. */
  newestItemAt?: string | null;
}
/** The time the request asked for, resolved: `since` inclusive, `until` exclusive, ISO with the reader's offset. */
export interface TimeFilter {
  phrase: string | null; since: string | null; until: string | null; field: "happened" | "edited" | "due";
  /** The thing a phrase like "before the renewal" was measured from (audit D-21). */
  anchor?: AnchorThing | null;
}
export interface AnchorThing { id: string; kind: ItemKind; title: string; at: string; human: string }
/** "before the renewal": what the anchor was read as, or why it was not applied. */
export interface TimeAnchor {
  phrase: string;
  state: "resolved" | "ambiguous" | "not_found";
  /** One plain sentence: "Before Globex renewal signature call (Mon 7 Dec 20:00 GMT+3)." or "\"the renewal\" could be two things. Pick one." */
  note: string;
  thing: AnchorThing | null;
  /** With ambiguous: each thing it could be, with the filter that would apply it. */
  choices: (AnchorThing & { filter: string })[];
}
/** On every response that lists things (search, timeline, changes, entity, sources). */
export interface TimeEnvelope {
  asOf: string; tz: string;
  /** Why this zone: the request's tz, the person's saved zone, this computer's (a local install), or the server's (send tz). */
  tzFrom?: "request" | "saved" | "computer" | "server";
  timeFilter: TimeFilter | null; sort: SortOrder; freshness: Freshness[];
  /** One sentence an agent can repeat: "As of Thu 3 Dec 14:05 GMT+3. Gmail last updated 4 days ago, needs sign-in." */
  freshnessLine: string;
  /**
   * After an update, while stored records are re-read and items grouped (upgrade path): how far along, in one
   * plain sentence (also the start of freshnessLine). Absent or null when the index is up to date. On search.
   */
  catchingUp?: { percent: number; line: string } | null;
}

/** GET /api/v1/changes: what is new, changed or removed since a time or a cursor (audit D, LAUNCH-CONTRACT `changes`). */
export interface ChangesRequest {
  /** An ISO time or a time word (1h, 90m, 7d, yesterday, 2026-12-01); default the last 24 hours. Ignored when cursor is given. */
  since?: string;
  /** The nextCursor of the previous answer: poll with it and nothing is missed or repeated (always oldest first). */
  cursor?: string;
  limit?: number;
  tz?: string;
  /**
   * oldest (default): from since forward, the order to poll in. newest: the whole window, newest first by
   * when Searchable saw each change, with the window's honest total; page it with offset, never a cursor.
   */
  order?: "oldest" | "newest";
  /** newest only: rows to skip. */
  offset?: number;
  /** newest only: also count the whole window by tool, kind and new or changed (`breakdown`). */
  breakdown?: boolean;
  /** Only items from these platforms (slugs). */
  platforms?: string[];
  /** Only items that involve this person or company (linked to it, someone at the company, or naming it). */
  entityId?: string;
  /** Leave out items new to Searchable that happened before since (a first read of old mail), counted in firstReadLeftOut. */
  leaveOutFirstRead?: boolean;
}
export interface ChangeRow {
  /** When Searchable saw it (ISO with the reader's offset). */
  at: string;
  /** When it changed at the source, when the source says; null when unknown. */
  changedAt: string | null;
  human: string;
  change: "new" | "changed" | "deleted";
  /** "Globex renewal 2027: Stage: Proposal to Won" */
  summary: string;
  fields: { field: string; label: string; from: unknown; to: unknown; sentence: string }[];
  item: ResultRow;
}
export interface ChangesResponse extends TimeEnvelope {
  /** Oldest first (order oldest, and every cursor page), or newest first (order newest). */
  changes: ChangeRow[];
  /** order newest: every change in the window under the filters; this page is offset to offset + changes.length of it. */
  total?: number;
  /** order newest: the offset of the next page, null at the end. */
  nextOffset?: number | null;
  /** New-to-Searchable items left out as first reads of older things (leaveOutFirstRead). */
  firstReadLeftOut?: number;
  /** breakdown: the window's rows counted by platform, kind and change ("new", or "changed" which includes removed). */
  breakdown?: { platform: string; kind: string; change: "new" | "changed"; n: number }[];
  /** Pass it back as cursor to get what happened after these. */
  nextCursor: string;
  /** More are waiting after this page. */
  more: boolean;
}
/** GET /api/v1/items/:id/history: each tracked field as intervals, current and earlier (audit D). */
export interface FieldHistory {
  field: string; label: string; current: unknown;
  /** Since when the current value holds (null when unknown). */
  since: string | null;
  /** Oldest first; the last one is current (validTo null). basis: from the source's own time, seen by a sync, held since Searchable first stored the item, or unknown (before Searchable kept history). */
  values: { value: unknown; validFrom: string | null; validTo: string | null; learnedAt: string | null; basis: "source" | "sync" | "first_seen" | "unknown" }[];
}
export interface ItemHistory { itemId: string; kind: ItemKind; title: string; removedAt: string | null; fields: FieldHistory[]; tz: string; asOf: string }

export interface Relation {
  /** The row it relates to (the meeting). */
  to: string;
  kind: "prep" | "follow_up";
  /** rule: shares a person and a word of its title in the window; probably: shares two or more people only, not checked yet; judged: probably, then checked by Jev. */
  basis: "rule" | "probably" | "judged";
  /** One plain sentence: "Sent after it to people who were in it, about the same thing". */
  detail: string;
}
/** GET /api/v1/items/:id/story: a meeting with the mail before and after it (audit D, relations). */
export interface StoryStep {
  at: string; human: string;
  kind: "created" | "stage" | "meeting" | "mail" | "closes";
  /** "Stage: Qualified to Buy to Contract Sent", "Meeting: Globex x Acme contract review". */
  text: string;
  /** The meeting or mail row; null for a stage move or the dates of the deal itself. */
  row: ResultRow | null;
  /** How a meeting or mail was tied to the deal. */
  why?: string;
}
export interface StoryResponse extends TimeEnvelope {
  kind: "meeting" | "deal";
  /** The meeting or the deal the story is about. */
  subject: ResultRow;
  /** With kind meeting: the meeting (same as subject). */
  meeting?: ResultRow;
  /** With kind deal: what happened to it, oldest first (created, stage moves, its meetings and mail, closes). */
  steps?: StoryStep[];
  /** Mail that prepared it, oldest first. */
  before: ResultRow[];
  /** Mail that followed it up, oldest first. */
  after: ResultRow[];
}

/** GET /api/v1/timeline: one thing's history, split at now (audit D, LAUNCH-CONTRACT). */
export interface TimelineRequest {
  /** A person or company (its items and, for a company, its people's). */
  entityId?: string;
  /** A search: its results in time order. */
  q?: string;
  /** One item: its thread (the other messages of the same conversation). */
  itemId?: string;
  tz?: string;
  /** How many of the past to return, newest first (default 50, at most 200). */
  limit?: number;
  /** How many still ahead to return, soonest first (default 3, at most 50). */
  upcomingLimit?: number;
  /** Only items from this tool (a person's page filtered to Gmail): every count is that tool's. */
  platform?: string;
  /** Read plain phrases in q (as search does). */
  understand?: boolean;
  /** As of a past time (ISO): what Searchable knew existed then, split at that time instead of now. */
  asOf?: string;
}
export interface TimelineResponse extends TimeEnvelope {
  /** What the timeline is about. A query that names one person or company is that entity's timeline (readAs says the words). */
  subject: { kind: "entity" | "query" | "item"; id: string | null; title: string; readAs?: string };
  /** Still ahead, soonest first ("Coming up"). */
  upcoming: ResultRow[];
  /** Already happened, newest first ("Earlier"). */
  past: ResultRow[];
  /** Everything on the timeline before limits: upcomingTotal + pastTotal. */
  upcomingTotal: number;
  pastTotal: number;
}

export type Lane = "vip" | "needs_you" | "waiting" | "fyi" | "low";

export interface ParsedQuery {
  text: string;
  clauses: QueryClause[];
  errors: { at: number; message: string }[];
}
export type QueryClause =
  | { kind: "word"; value: string; negate: boolean }
  | { kind: "phrase"; value: string; negate: boolean }
  | { kind: "or" }
  | { kind: "op"; key: OperatorKey; values: OpValue[]; negate: boolean; raw: string };
export type OperatorKey = "source" | "account" | "type" | "is" | "from" | "to" | "with" | "about" | "before" | "after" | "on" | "updated" | "during" | "has" | "status" | "stage" | "lane" | "label" | "container" | "amount" | "id" | "sort";
export type OpValue =
  | { t: "text"; v: string }
  | { t: "date"; v: string; resolved: { from: string; to: string } }
  | { t: "range"; from: string; to: string }
  | { t: "cmp"; op: ">" | ">=" | "<" | "<="; v: string | number; resolved?: string };
export interface ChipEdit { key: OperatorKey; values: string[] | null; negate?: boolean }

export interface SearchRequest {
  q: string; /** skip the query vector cache (the UI Refresh) */ fresh?: boolean; limit?: number; offset?: number; sort?: SortOrder; scope?: ItemKind | "all"; selectedEntityIds?: string[];
  /** Read plain phrases ("emails from Priya last week") into filters (D48). Off unless asked; REST and the web turn it on. */
  understand?: boolean;
  /** IANA zone date words resolve in and times are written in ("Asia/Qatar"). Else the person's saved zone, else the server's. */
  tz?: string;
  /** Only things at or after / before this time (ISO 8601, a date "2026-11-30" or a date word "yesterday", read in tz). */
  since?: string;
  until?: string;
  /** Which time since/until look at: when it happened (default), when it last changed, or its due or close date. */
  time?: "happened" | "edited" | "due";
  /** false: one row per record (each with `thingId`), as before consolidation. Default true: one row per thing. */
  consolidate?: boolean;
  /**
   * "conversation": chat messages of one channel or chat are one row (groupCount says how many); "message": each
   * chat message its own row, its replies folded under it (consolidate false lists them too); default: one row per
   * message or thread, a channel's messages of one day as one row.
   */
  group?: "conversation" | "message";
  /**
   * What each filter hides (hiddenBy, hiddenByFilters) is one more search per filter. "always" (the web app's chips)
   * runs them for every search; "when_few" (default) only when the page is empty, where they say what to drop.
   */
  filterCounts?: "always" | "when_few";
  /** Where the time went, in ms per step, on the response (`timings`). */
  timings?: boolean;
  /**
   * Opt-in (round 2, B13): why each row matched, on `ResultRow.debug`, and the pool sizes and relevance
   * cut-offs on `SearchResponse.debug`. Off by default; for a tester, never needed to use the results.
   */
  debug?: boolean;
}
/** See SearchRequest.debug. */
export interface RowDebug {
  /** words (keyword), title (close title), exact (an id or address), meaning (close in meaning), loose (nothing better). */
  matchedBy: "words" | "title" | "exact" | "meaning" | "loose" | "filters";
  /** Cosine distance to the query's meaning (0 the same, 1 unrelated), when the meaning arm found it. */
  distance: number | null;
  /** pg_trgm likeness of the title to the words, when the title arm found it. */
  titleSimilarity: number | null;
  /** Rank in each arm and the fused score before the page's order. */
  ranks: { kw: number | null; vec: number | null; title: number | null };
  rrf: number; score: number;
  /** Bulk mail weighed down as a meaning-only match. */
  bulk: boolean;
}
export interface SearchDebug {
  /** Candidates each arm returned, how many the relevance floor kept, and the cut-offs it used. */
  pools: { keyword: number; meaning: number; title: number; kept: number };
  relevance: Record<string, number>;
}
/**
 * One next step for a search that found little or nothing. `query`, when set, was run
 * and found `n` (spelling, drop_filter, widen_time); `person` names the close name.
 */
export interface SearchSuggestion {
  kind: "spelling" | "person" | "drop_filter" | "widen_time" | "stale_source" | "empty_index" | "no_match" | "loose" | "no_words" | "nearest";
  /** One plain sentence a person or an agent can repeat. */
  text: string;
  query: string | null;
  n: number | null;
  name?: string | null;
}
/** See SearchResponse.partial. */
/**
 * "newest": read from the newest `read` items (a listing, or a time sort over more matches than it reads).
 * "ranked": best first ranks the best `read` items that have the words; `matches` is how many have them in all.
 */
export interface SearchPartial { reason: "newest" | "ranked"; read: number; countsExact: boolean; text: string; matches?: number | null }
export interface SearchResponse extends TimeEnvelope {
  queryId: string;
  /** What was searched: the box with understood phrases read as filters (the box itself when understanding is off). */
  parsed: ParsedQuery;
  /** Whether plain phrases were read (D48). */
  understanding: boolean;
  /** Phrases applied as filters, in text order; each removable (the UI quotes the phrase to keep it as words). */
  understood: Understood[];
  /** Phrases that could mean more than one thing (two Priyas, a name or a tool), with choices; never applied. */
  suggestions: UnderstandSuggestion[];
  /** The query actually run, as operator text ("type:mail from:priya@globex.com after:..."). Equals q when nothing was understood. */
  searchedAs: string;
  /** Only when the request asked for `debug`. */
  debug?: SearchDebug;
  /** Rows that match: after the relevance floor, so a weak meaning tail is never counted (B13). */
  total: number;
  /** Nothing matched the words or came close in meaning: the rows are the nearest few, only loosely related. */
  loose?: boolean;
  /** Asked with timings: ms per step (understand, filters, keyword, embed, vector, rows, group, counts, hiddenBy, guidance, rows_out). */
  timings?: Record<string, number>;
  /**
   * A listing with no words over a very large set (more than `read` items match its filters): the page,
   * and the counts unless `countsExact`, come from the newest `read` items by date, so an older item that
   * was edited or moved later can be missing. `text` says so in plain words. Null when everything was read.
   */
  partial?: SearchPartial | null;
  hiddenByFilters: number;
  counts: { scope: Record<ItemKind | "all", number>; source: Record<string, number> };
  entities: EntityChip[];
  results: ResultRow[];
  mode: "hybrid" | "keyword";
  embedder: EmbedderStatus;
  /**
   * "or": the keyword arm found nothing for every word together, so it ran again with OR between the words.
   * "filters": a read sentence's leftover words (`unmatched`) matched nothing under its filters, so the page
   * lists what the filters match on their own (D48).
   */
  fallback: "or" | "filters" | null;
  /** With fallback "filters": the words no result had, or (with `matchedWords`) only that many had. */
  unmatched?: string | null;
  /** With fallback "filters": how many items had the words; they come first, then everything else the filters match. */
  matchedWords?: number;
  /**
   * The first `topRows` rows are the ones the words match best (every word, or all of them the
   * filters' items had); the rest follow under a divider named `restLabel` ("Other messages in Slack"),
   * which the web app shows collapsed. Absent when every row matches as well as the first.
   */
  /** With a during: date ("deals closing this quarter"): deals with no close date and tasks with no due date, left out of any range. */
  undated?: { deals: number; tasks: number };
  topRows?: number;
  restLabel?: string;
  /** Which filter hides how many items that have the words; a read phrase carries its phrase and offsets so the UI can keep it as words. */
  hiddenBy?: { label: string; filter: string; phrase: string | null; start: number | null; end: number | null; n: number }[];
  /** Plain dates read from the text ("last month", "in October"), offered as chips; never applied on their own. */
  dateProposals: DateProposal[];
  /** A phrase measured from a thing ("before the renewal", "since my last meeting with Priya"), read or not (audit D-21). */
  timeAnchor?: TimeAnchor;
  /** An entity whose name is close to the text when nothing named it exactly ("Did you mean Priya Shah?"). */
  didYouMean: EntityChip | null;
  /** What to try next when little or nothing matched (audit A-24): the same field on REST, the CLI's --json and MCP. Null when the results need no help. */
  suggestion?: SearchSuggestion | null;
  ms: number;
}
/** semantic is false when the vector arm did not run; reason says why (D41). */
export interface EmbedderStatus {
  model: string; semantic: boolean; reason: SemanticOffReason | null; platform: string | null; message: string | null;
  /** Chunks waiting to be read for meaning (semanticStatus only). */
  pending?: number;
  /** When the embed worker asks the embedder again while it is paused, else null (E-04). */
  nextTryAt?: string | null;
  /** Since when search by meaning has been off, else null. */
  since?: string | null;
}
export type SemanticOffReason = "not_in_grant" | "error" | "keyword_mode" | "sample";

export interface EntityChip { id: string; type: "person" | "company"; name: string; subtitle: string | null; avatarUrl: string | null; logoUrl: string | null; itemCount: number; sources: string[]; isSelf: boolean; email: string | null }

/** `fresh` (the UI's Refresh) asks Jev about every candidate again and overwrites the stored scores. */
export interface RerankRequest { queryId: string; fresh?: boolean }
/** `stored` candidates reused a score from rerank_scores, `asked` went to Jev in this request (0 when every score was stored). */
export interface RerankResponse { queryId: string; order: string[]; reranked: boolean; ms: number; reason?: "off" | "short_query" | "timeout" | "jev_missing" | "sample_no_fixture"; stored?: number; asked?: number }

export interface SuggestResponse { operators: { insert: string; label: string; avatarUrl?: string; logoUrl?: string }[]; entities: EntityChip[]; recent: string[] }

export interface ItemDetail {
  row: ResultRow; body: string; bodyHighlights: [number, number][];
  parts: { kind: "message" | "section"; title: string | null; author: string | null; at: string | null; text: string }[];
  properties: { label: string; value: string }[];
  classification: { lane: Lane | null; importance: number | null; kindGuess: string | null; needsYou: number | null; by: "jev" | "rules" | "fixture" | null };
  related: ResultRow[];
  rawAvailable: boolean;
}

export interface EntityDetail extends Omit<TimeEnvelope, "timeFilter" | "sort"> {
  /** Still ahead, soonest first, at most 3 ("Coming up"); `timeline` is what already happened. */
  upcoming: ResultRow[];
  upcomingTotal: number;
  /** How many already happened (the rows in `timeline` are the newest of these). Scoped to `platform` when one was asked for. */
  pastTotal: number;
  /** The tool the timeline is filtered to, when one was asked for. `entity.sources` and `entity.itemCount` stay every tool's. */
  platform?: string | null;
  entity: { id: string; type: "person" | "company"; name: string; emails: string[]; domain: string | null; title: string | null; company: EntityChip | null; avatarUrl: string | null; isSelf: boolean; sources: { platform: string; count: number; lastAt: string }[];
    /** The same number every card that opens this page shows (EntityChip.itemCount, both from entityItemStats): live items linked to it, its own records included, and for a company its people's items. */
    itemCount: number };
  /** Newest first, at most 50: its own records (the contact itself) left out, two tools' copies of one thing shown once, and for a company its people's items too. Fewer than itemCount when any of those apply. */
  timeline: ResultRow[];
  pendingMatches: { matchId: string; other: EntityChip; probability: number; reason: string }[];
  /** Where this person worked, newest first, by event time (one person who moved is one person). */
  companyHistory?: CompanySpan[];
  /** People merged into this one (by email, by Jev or by the user); each can be unmerged (POST /entities/:mergedId/unmerge). */
  merged?: { id: string; name: string; email: string | null; platforms: string[]; decidedBy: "jev" | "user" | "fixture" | "rule" | null; probability: number | null;
    /** Why they are one (consolidation): "One record lists both addresses (priya@...)". */
    mergedBecause?: MergedBecause | null;
    /** A merge made automatically that a person should look at (both on one email, two companies at once). */
    needsReview?: boolean;
    /** What made Searchable doubt it: "Merged automatically. Check: both were on the same email or meeting". */
    reviewReason?: string | null }[];
}

export interface Citation { n: number; itemId: string; chunkId: string | null; kind: ItemKind; title: string; platform: string; url: string | null; quote: string; occurredAt: string }
export interface QueryProposal { query: string; diff: { op: "+" | "-"; clause: string }[]; count: number; reason: string }
export type ChatStep = { id: string; label: string; state: "running" | "done" | "error"; query?: string; count?: number };
export interface ChatContext {
  query?: string; queryId?: string; itemIds?: string[]; selectedItemId?: string;
  /** Read `query` as a sentence (D48) when it is searched again (no `queryId` page to read). Unset: on for the web app, off for MCP and REST. */
  understand?: boolean;
  /** IANA zone for date words in `query`. */
  tz?: string;
}
export interface ChatMessage { id: string; role: "user" | "assistant"; content: string; citations: Citation[]; steps: ChatStep[]; proposal: QueryProposal | null; followups: string[]; grounded: boolean; model: string; createdAt: string }
export interface ChatTurnInput { chatId?: string; message: string; context: ChatContext }
export interface AnswerRequest { q: string; queryId?: string; understand?: boolean; tz?: string }
export interface AnswerResponse { text: string; citations: Citation[]; grounded: boolean; model: string }

export interface ApiSource {
  id: string; platform: string; name: string; logoUrl: string; connectionLabel: string; mode: "fixture" | "connect";
  profile: {
    id: string; slug: string; title: string; kind: ItemKind; version: number; origin: "builtin" | "user" | "import" | "url"; verified: "none" | "fixture" | "real"; updateAvailable: boolean;
    /** A newer built-in this source does not run yet (merge rehearsal 2). Unedited sources take one on their own unless it reads everything again. */
    update?: { version: number; edited: boolean; readsAgain: boolean; changes: string[] };
  };
  health: SourceHealth; scheduleEvery: string; settings: Record<string, unknown>; settingsSpec: Record<string, ProfileSetting>;
  /** True when a setting the fetch reads (or the profile's fetch) changed since the last good run: the next run fetches every item again. */
  refetchPending: boolean;
  /** The actions the profile calls, with method and path from connect.manifest.json (null when the manifest has none). */
  actions?: SourceAction[];
}
export interface SourceAction { actionId: string; method: string | null; path: string | null }
export interface SourcesResponse extends Omit<TimeEnvelope, "timeFilter" | "sort"> { semantic: EmbedderStatus; sources: ApiSource[]; available: { platform: string; name: string; logoUrl: string; connectionKey: string; connectionLabel: string; builtinProfiles: string[] }[]; notInApp: { platform: string; name: string; logoUrl: string }[]; banner: { level: "warn" | "error"; text: string; sourceId: string | null; action: "reconnect" | "manage_in_one" | "retry" } | null; /** True while a fresh sign-in is still making her sources (they arrive within seconds). */ settingUp?: boolean }
export interface ApiRun extends RunSummary { trigger: RunTrigger }
export interface ApiItemError { externalId: string; stage: string; code: string; message: string; attempts: number; lastAt: string }

export interface ApiProfile { id: string; slug: string; platform: string; model: string; title: string; origin: string; currentVersion: number; profileHash: string; verified: string; json: SearchProfile }

export interface AccessResponse {
  grantedBy: { name: string | null; email: string | null };
  platforms: { platform: string; name: string; logoUrl: string; connectionLabel: string; actions: { actionId: string; title: string; verb: string; level: "read" | "write"; granted: boolean; usedBy: string[] }[] }[];
  readOnly: boolean; manageUrl: string;
  status: "active" | "reconnect_required" | "revoked" | "none"; mode: "fixture" | "connect";
}
export interface LedgerRow { id: string; at: string; actor: LedgerActor; clientName: string | null; platform: string; action: string; actionId: string; method: string; path: string; mode: "fixture" | "connect"; level: "read" | "write"; status: number; ok: boolean; blockedByGrant: boolean; refusal: string | null; ms: number; summary: string; note: string | null; sentence: string }

export interface OAuthClientRow { clientId: string; name: string; createdAt: string; lastUsedAt: string | null; scopes: string[]; activeTokens: number }
/** The Agents screen (SPEC 16.5): one coding agent on this computer. */
export type AgentId = "claude-code" | "codex" | "cursor" | "claude-desktop";
export type AgentState = "not_found" | "not_connected" | "added" | "connected";
export interface AgentRow {
  id: AgentId;
  name: string;
  /** Installed on this computer (the CLI on PATH, the app, or its config folder). */
  found: boolean;
  foundWhere: string | null;
  /** Searchable's entry is in the agent's config. */
  added: boolean;
  state: AgentState;
  /** The newest use by a sign-in that belongs to this agent. */
  lastUsedAt: string | null;
  /** What the person still has to do, in plain words, when state is "added"; on a connected card not used yet, how to start using it. */
  nextStep: string | null;
  /** The name Searchable's entry has in this agent ("search", or "search-local" when "search" is someone else's). */
  entryName: string | null;
  /** Something the person should know, in plain words (a name already taken, a sign-in with no entry). */
  note: string | null;
  configPath: string;
  /** OAuth clients that belong to this agent (signed in at least once). */
  clientIds: string[];
  /** Claude Code only: the usage skill is installed in its skills folder. */
  skillInstalled?: boolean;
  /** Searchable is in the agent's settings but its sign-in ended (signed out, another account, removed): Connect signs it in again. */
  needsConnect?: boolean;
  /** What the agent itself said the last time Searchable asked it (its own `mcp get`, or its settings file read back): true when it lists Searchable exactly as written. Null when never asked. */
  seenByAgent?: boolean | null;
  checkedAt?: string | null;
  /** The agent's own answer in one plain line ("Claude Code lists search (Connected)."). */
  checkDetail?: string | null;
}
/** GET /agents/prompt (A-01): whether the app should lead this person to connect an AI app. */
export interface AgentPrompt {
  show: boolean;
  /** Agents already connected (the agent lists Searchable and a sign-in is live). */
  connected: AgentId[];
  /** The app to suggest first: the Claude app, then Claude Code, Cursor, Codex; null when none is installed. */
  suggest: AgentId | null;
  reason: "connected" | "one_step_left" | "not_connected" | "no_app" | "hosted";
  /** One plain line to show, or null. */
  text: string | null;
}
export interface AgentsResponse {
  /** False when this server does not run on the person's own computer. */
  local: boolean;
  mcpUrl: string;
  startUrl: string;
  /** The one sentence to paste into any agent. */
  setupSentence: string;
  /** The generic MCP config for any other client. */
  genericJson: string;
  agents: AgentRow[];
  /** Set while the browser shows the Acme sample and apps are still connected to the person's own account. */
  sampleNote?: string | null;
}
export interface AgentActionResult { agent: AgentRow; changed: boolean; message: string; backup: string | null }
export interface ConnectSetupResponse {
  /** Which Connect app signs people in now (CONTRACT 6.2): "default" is Searchable's own app (nothing to set up), "own" the fork's, "off" the sample only. */
  mode?: "default" | "own" | "off" | "pod";
  /** Whether Sign in with One works right now, on whichever app. */
  signIn?: boolean;
  /** SEARCHABLE_CONNECT pins the app ("default" or "off"): the own-app steps are read only and their writes answer 409. */
  pinned?: boolean;
  /** Searchable's own Connect app, when this copy has its public values (connect-broker/public.json). Never a secret. */
  defaultApp?: { clientId: string; brokerUrl: string } | null;
  available: boolean; configured: boolean; source: "store" | "env" | null; redirectUri: string; storage: "keychain" | "file"; shadowed: boolean; fields: { name: "ONE_CLIENT_ID" | "ONE_CLIENT_SECRET" | "ONE_CONNECT_KEY" | "ONE_PERMISSION_SET"; saved: boolean; where: "keychain" | "file" | "env" | null; updatedAt: string | null; last4: string | null }[]; create: { running: boolean; approvalUrl: string | null; state: "idle" | "waiting" | "approved" | "failed"; message?: string; askChanged: boolean } }

// ---------- streaming (CONTRACT 7) ----------

export type ChatEvent =
  | { type: "chat"; chatId: string; messageId: string }
  | { type: "step"; step: ChatStep }
  | { type: "results"; items: (ResultRow & { n: number })[] }
  | { type: "answer"; text: string; citations: Citation[]; grounded: boolean; model: string }
  | { type: "proposal"; proposal: QueryProposal }
  | { type: "followups"; items: string[] }
  | { type: "error"; error: { code: ErrorCode; message: string } }
  | { type: "done"; messageId?: string };

export type ServerEvent =
  | { type: "source"; sourceId: string; health: SourceHealth }
  | { type: "run"; sourceId: string; run: ApiRun }
  | { type: "index"; added: number; updated: number; removed: number; sourceId: string }
  | { type: "entity"; entityId: string; change: "merged" | "match_pending" | "unmerged" }
  | { type: "draft"; draftId: string; stage: "actions" | "docs" | "dry_run" | "propose" | "validate" | "ready" | "failed"; message?: string }
  | { type: "health"; capability: Capability }
  | { type: "ledger"; row: LedgerRow }
  | { type: "ping" };

export type { Capability, SettingsData, ItemKind, ItemFacets, EntityRole, SourceHealth, SearchProfile, ProfileSetting };
