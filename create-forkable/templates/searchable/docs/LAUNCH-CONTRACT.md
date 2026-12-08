# Launch contract: one result shape on every surface

Decided 2026-12-03 from audits A (agents), C (consolidation) and D (time). This file wins over the audit pages where they differ. REST, MCP structuredContent and CLI `--json` use the same types from `packages/core/src/api-types.ts`, with the same field names. camelCase everywhere (the audit D page wrote snake_case; use the camelCase names below).

## Envelope (search, timeline, changes, list_sources, entity)
```json
{ "asOf": "2026-12-03T14:05:00+03:00", "tz": "Asia/Qatar",
  "timeFilter": { "phrase": "last week", "since": "…", "until": "…" } ,
  "sort": "best | newest | oldest | upcoming",
  "freshness": [ { "source": "Gmail, dana@acme.com", "platform": "gmail", "account": "dana@acme.com",
                   "state": "current | behind | needs_sign_in | failing | never_synced",
                   "lastSyncedAt": "…", "newestItemAt": "…", "note": "needs sign-in since Dec 1" } ],
  "total": 3, "nextOffset": null, "results": [ /* Thing */ ] }
```
`freshness` lists every source, one waiting for access in One included (its note says what to do; it stays off the as-of line). `newestItemAt` is the newest dated item the tool and account brought (never a first-seen guess or a future date). A source that updates without bringing anything new for longer than a week and five of its usual gaps is `behind`, with a note naming when its newest item came ("updated 9 minutes ago, but nothing new since 3 weeks ago; it usually brings something every 2 days"); `current` never means only that the last run did not fail.

The owner: core `ownerIdentity(ctx, userId)` gives `{ entityId, name, addresses }` (every address the index can prove is theirs, the One account's first). `from: "me"` and `with: "me"` read that one person. `get_entity` finds the owner by "me" or their name and finds a company typed the way people say it ("Globex Ventures" reads Globex) with a `note`; user text never reaches `like` unescaped. `fetch` on an item with no text or no date of its own adds `textNotRead` and `dateNote` in plain words.

`timeFilter` is null when no time was asked. Every ISO time in output carries an offset in the reader's zone, never `Z`. The database stays UTC. `tz` comes from the request (`tz` param, `--tz`), else the person's saved zone, else this computer's zone on a local install (saved as the person's at first sign-in); a hosted server without either uses its own and says so. `tzFrom` (request, saved, computer, server) says which, and the as-of line names the zone: "As of Thu 3 Dec 14:05 GMT+3 (Asia/Qatar, your zone)." An agent should send `tz` whenever it knows the person's zone, and check `tzFrom` when it does not.

## Thing (one row per real-world thing)
```json
{ "id": "thg_…", "kind": "meeting", "title": "…", "url": "…",
  "when":  { "at": "…+03:00", "kind": "sent | received | starts | due | closes | created | edited | happened",
             "human": "12 hours ago, Thu 3 Dec 02:30 GMT+3", "tz": "Asia/Qatar", "sourceTz": "America/Los_Angeles" },
  "times": { "happened": "…", "end": null, "created": "…", "edited": null, "due": null,
             "firstSeen": "…", "lastSynced": "…" },
  "position": { "in": "thread", "n": 5, "of": 5, "prev": "itm_…", "next": null },
  "stale": false, "upcoming": false,
  "sources": [ { "platform": "google-calendar", "account": "dana@acme.com", "count": 1 } ],
  "members": [ { "id": "itm_…", "platform": "…", "account": "…", "role": "record | note | invite | copy",
                 "title": "…", "when": { }, "mergedBecause": null } ],
  "mergedBecause": null, "confidence": 1, "best": "itm_…", "conflicts": [],
  "snippet": "…", "entityIds": [], "facets": {} }
```
- `members[].mergedBecause` is `{ "rule": "copy | ical | message_id | title_time | email | name | judged", "detail": "one plain sentence", "confidence": 0.96 }`.
- A thing with one member is still a Thing (`sources` has one entry, `members` has one). Before consolidation lands, the server may return one Thing per item with `id` equal to the item id; the shape does not change later.
- `alsoIn` stays for one release as a deprecated alias of `sources`.
- Unconsolidated rows: `consolidate: false` (MCP), `?consolidate=0` (REST), `--raw` (CLI); each row then carries `thingId`.
- Searchable stays read only for agents. No tool merges, separates or writes.

## Suggestion (what to try next; agents builder, audit A-24)
Search responses carry `suggestion: SearchSuggestion | null` (REST `GET /search`, the CLI's `--json`, MCP `search` structuredContent; the CLI and MCP text print `text`):
```json
{ "kind": "spelling | person | nearest | drop_filter | widen_time | stale_source | empty_index | no_match | loose | no_words",
  "text": "Did you mean \"globex\" for \"globx\"? That search finds 31.",
  "query": "globex renewal", "n": 31, "name": null }
```
`query`, when set, was run and found `n`. Spelling is checked against the person's own words (titles and names), only for words no item holds; it is offered even when other words found something. The rest only when nothing matched. `didYouMean` (an EntityChip) stays for the UI; `suggestion.kind: "person"` names the same person. Core: `packages/core/src/search/guidance.ts`.

## MCP list rows and answer size (fix round, 2026-12-07)
Claude Code hands its model the structuredContent alone, so a structured row costs about what its text line
costs. On MCP, list rows (`search`, `calendar`, `timeline`, `get_entity` upcoming and recent, the item in a
`changes` row) are `listRow(thing)` from `server/src/mcp-shape.ts`, not the whole Thing:
```json
{ "id": "thg_…", "kind": "deal", "title": "…", "url": "…",
  "when": { "at": "…+03:00", "kind": "closes", "dateOnly": true },
  "source": "attio", "account": null, "also": ["hubspot"],
  "members": [ { "id": "itm_…", "platform": "hubspot", "role": "copy", "mergedBecause": "copy" } ],
  "people": ["from Priya Shah <priya@globex.com>"], "snippet": "… (200 characters, cleaned)",
  "facets": { "stage": "…", "amount": 84000 }, "stale": true, "upcoming": true, "thingId": "thg_…" }
```
- `when.human` is the text line's; `asOf` gives the same. `members` only when a thing has more than one record.
  `people` at most three, `snippet` at most 200 characters with invisible filler removed and HTML entities decoded.
- Per kind facets only (deal stage, amount, close; event end, your answer, join link, `otherCalendar`; issue
  state, assignee, due; thread message count, unread). Attendees, every person, `entityIds`, `times` and member
  details are `fetch`'s (its `thing` keeps `entityIds`) and `get_entity`'s.
- `calendar` rows add `with` (up to four attendees with answers) and `attendees` (the count when there are more).
- REST and the CLI's `--json` keep the full Thing; this slim row is MCP's on purpose.
- No MCP answer passes about 20,000 characters in text or in structured form (`ANSWER_CAP`, `rowsThatFit`): rows
  that do not fit are left out and the answer says how many and how to get them (`nextOffset`, an offset, a
  narrower call). Every `limit` states its real ceiling in the schema; a larger number is cut to it.
- `fetch` sends the text once (`text`, the part asked for). `messages` name each message in that part (`n`,
  `author`, `at`, `offset` where it starts in the text, `empty` when it has no text of its own) without
  repeating it. `max_chars` is 100 to 15,000 (12,000); a rest of a quarter of the part or less comes with it
  (round 3, A4). `last: N` starts at a thread's Nth newest message (A6); a cut thread also prints that call.
  When the N messages are over `max_chars`, each gets a share from the newest, so every one (the newest
  always) starts at its beginning; each cut message ends with the call for its rest (`messages[].shownChars`,
  `chars`), and earlier messages get their own call (round 4, N1). A reply in a mail thread reads without the
  earlier mail it quotes ("On ... wrote:", an Original Message rule, an Outlook From/Sent block, a help desk
  rule with a dated line, lines starting with ">"; never a message that is only a quote or a forward) and a
  link over 80 characters reads as its host (`tidied` counts both); `raw_text: true` (sh `--raw-text`) gives
  the text as stored. Offsets are in the text as shown, so a next part keeps the same `raw_text`. In sh, a
  multi-item cat gives one item about 6,000 characters at most unless `--max-chars` asks, and a cut thread
  there shows its newest messages (N3).
  A thing kept in several tools (a calendar event and its meeting notes) reads as every member's text, notes
  first, each under a line with its kind, tool, size and id; the event's own "no text" note says so once (A1).
  A chat message says how many messages its channel keeps and the call that reads the conversation (A3).
  `group: "message"` lists each chat message (a channel's day is no longer one row; replies still fold under
  the message they answer unless `consolidate: false`). In sh, `--raw` in chat implies `--group message`, and a
  folded row's count is what its printed command returns: `--group message --raw` for "all N, one row each",
  "1 message with N matching replies" per message (round 4, N2).
- `freshness` is in the structured form only when a source is not current; `message` always has the line.
- Events read from someone else's calendar (a colleague's, named by their address) carry `otherCalendar`
  and `invited`; their `selfResponse` is the person's own answer as an attendee or absent, never the calendar
  owner's. `calendar` leaves out the ones the person is not invited to unless `others: true`.

Order since the MCP test run (2026-12-07): spelling; `nearest` (a from/to/with value that is nobody Searchable knows); `person`; then, when nothing matched, the time window first (`widen_time`, which also names the newest thing found without it: "Nothing from Priya Shah in that time. Without the time limit, 3 match; the latest is ..."), then the filter that frees the most (`drop_filter`). A suggested `query` is built from what was run (`searchedAs`) with the time or that filter taken out, so it is never the same call. `loose`: nothing matched the words and nothing came close in meaning, the rows are the nearest few (`loose: true` on the response). `no_words`: the query had no words and no filter.

## Relevance, filters and time units (MCP test run 2026-12-07)
- **Relevance floor** (round 2). A row counts as a match when the words hit it (keyword) or it is an exact id or address; a title alone only when it is close to the words (pg_trgm similarity at least 0.5: "globx" finds Globex, "the" never matches "the-acme"); with a meaning model, a meaning-only row when its cosine distance is at most 0.55, or within 0.05 of the best match (at most 0.65) only when the best is itself 0.55 or closer; a person, company or record with almost no text only at 0.3 or closer. A quoted phrase matches only items with those words in that order (no "any word" fallback, nothing near, nothing loose). Weaker candidates are dropped before ranking, `sort` and counts. When nothing matches, the nearest few are kept and `loose: true` says they are only loosely related. Every cut-off is in `RELEVANCE` in `packages/core/src/search/hybrid.ts`, read on each call. Found by meaning only, bulk mail (sorted low, a promotions, updates, social or forums tab, an automated sender) weighs 0.6 against mail a person wrote.
- **Only common words.** A query whose words are all too common to search for ("the", "what about") and no filter finds nothing, with a `no_words` suggestion that says so; with a filter, the filter lists.
- **Words in any script.** Arabic, Chinese and other non-Latin words are searched (no "no words" answer). A non-Latin word is matched as a prefix of a word in the text, so punctuation of its script does not hide it; Chinese, Japanese and Korean are written without spaces, so a word is found at the start of a run of characters, not in its middle.
- **Time sort with words** (round 2, N2). With `sort` newest, oldest or upcoming and words, the list is every item with the words (every word, unless the query says OR) in time order, read in SQL, plus meaning matches only when close on their own (0.55), and a near title only when nothing has the words. `total` counts every match. Past the read (1,000 matches, more for a deeper page, at most 5,000) `partial` has `reason: "newest"`, `read` and `matches`; a page past the read is empty, and the text says to add a date or a filter. Best first ranks the best 100 keyword matches; when more items have the words, `partial` has `reason: "ranked"` and `matches` (how many have them), and `total` stays the rows best first can show. A filter listing reads at least 500 full rows (more for a deeper page); past that `total` is its exact count when it came within 250 ms (`partial.matches` then equals `total`), and folded rows past the read are counted as items.
- **Search request `debug`** (opt-in, off by default): every row gets `debug` (`matchedBy`: words, title, exact, meaning, loose or filters; `distance`, the cosine distance to the query's meaning; `titleSimilarity`; `ranks`; `rrf`; `score`; `bulk`), and the response gets `debug.pools` (candidates per arm and how many the floor kept) and `debug.relevance` (the cut-offs used).
- **Filters** (every surface, they are query operators): `status:open` and `is:open` (round 2: only a task, an issue or a deal that has a status and is not finished; finished is the tool's own state type when its profile keeps one, such as Linear's completed, canceled or duplicate, or a status with a word like done, closed, released, shipped, won, lost, canceled, merged, resolved, archived; mail and anything with no status are never open), `status:closed` (the finished ones, same rules), `is:overdue` (an open task due or deal closing before today), `is:unanswered` (mail whose last message is not the person's own, not automated, not sorted low or in a promotions, updates, social or forums tab; the person's addresses come from `ownerAddresses()` in core). Two `is:` filters are both true; a comma list in one is any of them.
- **Grouped rows.** `grouped.by` is `series`, `channel_day` or `calendar_replies` (calendar answers and invitations sent as mail about one meeting, ranked under other mail unless the words ask for them). A series row is its next meeting, else its most recent one.
- **Time units.** Every since, until and date filter reads `90m`, `1h`, `2 hours ago`, `7d`, `3w`, `3mo`, `1y`: `m` is minutes and `mo` months (before 2026-12-07 a bare `m` meant months).
- **Search request extras.** `filterCounts: "always" | "when_few"` (what each filter hides; the web app asks always, everyone else gets it when the page is empty), `timings: true` (ms per step on the response).

## changes (catching up and polling)
`GET /changes` and the MCP `changes` tool. Two modes:
- **Catching up** (`order=newest`; the MCP default): everything in the window from `since` (default 7d on MCP, 24 h on REST) to now, newest first by when Searchable saw each change (`at`, never an event's own start), with `total` and `nextOffset` (page with `offset`). New items that happened before `since` (a first read of old mail) are left out and counted (`firstReadLeftOut`) on MCP. On MCP the first page (no `offset`, no cursor) also carries `breakdown`, the whole window counted by platform, kind and new or changed (core `changes({ breakdown: true })`), printed as one "By tool:" line. Two tracked fields that say the same sentence (a tracker's state and status) print once. Filters: `source`, `entity` (items that involve the person or company: linked to them, someone at the company, or naming them), `query` (MCP: what was new or edited about the words).
- **Polling** (`cursor`, or REST `order=oldest`): what came after the cursor, oldest first, nothing missed or repeated. Every answer carries `nextCursor`; a catching-up answer's cursor starts at its as-of time.
`changedAt` is the source's own change time only when it is not after Searchable saw the change; history intervals use the same rule. An unreadable `since` is an error that names `since`. MCP rows are small: `id`, `kind`, `title`, `change`, `what`, `fields` (`field`, `from`, `to`), `seen`, `changedAt`, `source`; fetch the id for the rest.

## timeline by words
Words that name one person or company (an address, a domain, the name with or without a company suffix such as Ventures or Inc) give that entity's timeline, with `subject.readAs` holding the words. Other words give the search's matches (after the relevance floor) in time order. `itemId` on a mail thread or an event also lists what shares its subject (a forward, the reply from another account, the meeting and its calendar answers).

## Who owns what (to keep three builders out of each other's files)
- **Time builder (launch-time):** `when`, `times`, `position`, `stale`, `upcoming`, the envelope (`asOf`, `tz`, `timeFilter`, `sort`, `freshness`), packs' date mapping, the query parser, `timeline` and `changes` in core + REST + CLI, the UI time cell, sort menu, time chip, the As of pill and the Coming up / Earlier split. Migrations 0006, 0008, 0009.
- **Consolidation builder (launch-consol):** `id` as thing id, `sources`, `members`, `mergedBecause`, `confidence`, `best`, `conflicts`, identity keys, things, the people guard rails, meetings, the review queue, in core + REST + CLI, the UI row with source logos and expand, the entity page Merged section. Migrations 0005, 0007.
- **Agents builder (launch-agents):** everything under the MCP server (tools, descriptions, text rendering, server instructions), agent connect and install, `/start.md`, `/skill.md`, `/llms.txt`, CLI and REST parity fixes that are not time or consolidation. It renders the two blocks above in MCP; the other two builders do not edit MCP files, they export what MCP needs from core.
- A migration number outside your range: ask the lead first. Add a migration only after merging `launch` so the journal stays in order.

## MCP shell surface (2026-12-07, from the owner: "work like the Run MCP")
An agent sees two tools. `sh` (`{ command: string }`) is a read-only shell over the index, ported from Run's
`sh` (`server/src/sh/`): one command per call, no pipes, a virtual tree (`/sources`, `/mail` `/events`
`/meeting-notes` `/notes` `/docs` `/issues` `/chat` `/deals` `/people` `/companies` (only kinds the index
holds), `/items/<id>`, `/people/<x>`, `/companies/<x>`, `/people/<x>/timeline`, `/calendar[/<window>]`,
`/changes`, `/review`, `/guide`) and the verbs `ls`, `cat`, `find`, `grep`, `timeline`, `help`. `ask` stays its
own tool (scope `search:ask`).
- Text only: `sh` and `ask` send no `structuredContent` and declare no output schema (Claude Code hands the
  model structuredContent instead of the text, so a structured copy is what it would read). This is the one
  place MCP differs from REST and the CLI's `--json` on purpose: they keep the typed shapes below.
- Each command runs the older tool's own handler with the arguments it chose (the tool's zod schema checks
  them), so `find` is `search`, `cat /items` is `fetch`, `cat /people` and `/companies` are `get_entity`,
  `timeline` is `timeline`, `ls /calendar` is `calendar`, `ls /changes` is `changes`, `ls /sources` is
  `list_sources`, `ls /review` is `review_matches`. Their hints come back in shell words. Every cut or paged
  answer ends with the exact next command alone on its own line, under `Next page:` (or `For the rest:`,
  `For those:`, and `Later, for only what comes after this:` for the changes cursor), so it can be run as
  copied: `find "x" --offset 10`, `cat /items/<id> --offset 600`, `ls /changes --since 1d --offset 100`,
  `ls /changes --cursor C` (round 2, N1, N8).
- Sizing: while `sh` runs a handler, the handler sizes its answer by its text only (sh never reads the
  structured copy), so an answer is filled to about 20,000 characters and never says rows were left out when
  they were not. Every listing states its true total and which rows it shows ("Showing 21 to 40 of 455").
  `calendar` reads the whole window (up to 1,000 events), leaves out colleagues' calendars the person is not
  invited to, and pages that list (its `offset` counts in it, `total` is its size); `review_matches` takes
  `offset` and gives the true `total`; `changes` without a cursor stays under the cap with `nextOffset`,
  and with a cursor asks again for only the rows that fit, so its `nextCursor` is right (B2).
- Help is built from the parser's own table (`server/src/sh/flags.ts`): `help`, `help <verb>` and `cat /guide`
  list every flag a verb takes and every `is:` word (`is:unanswered`, `is:open`, `is:overdue`, ...), with a
  worked example each for: awaiting my reply, open issues, overdue, what changed since yesterday, a card and
  timeline, tomorrow's calendar in another zone. The `is:` words go in the words of `find` (no flag form),
  as on the CLI and REST.
- Dates: a date-only value (a due date, a close date, an all-day event) is its calendar day in every zone,
  never shifted (`calendarDay`, `dayHuman` in `server/src/mcp-shape.ts`). A changed time in `changes` reads in
  the reader's zone. An item removed at the source answers `fetch` and `cat` with that and when, never
  "not found" (N9).
- `find --debug` (and `search { debug: true }`): off by default, for testers. Each row adds why it matched
  (words, title, meaning, exact), its score and ranks, and any distance core sends; the head adds the response
  `debug` core sends (pool sizes, when it does) and `timingsMs`.
- Flags carry the CLI's names where the CLI has one: `--from --with --source --type --container --since
  --until --window --time --status --amount --sort --group --raw --tz --limit --offset --max-chars --cursor
  --upcoming`, plus `--understand` (on for the CLI by default, off here, like the older tool), `--others`,
  `--entity`, `--query`.
- `find` and `ls /<kind>` lay rows out as one line (title, tool and kind, when in the reader's zone, two names,
  a few facets, the id) and a snippet of at most 140 characters; every other command is the handler's own text.
  No answer passes about 20,000 characters; a cut answer ends with the exact next command.
- The nine older tools still answer when called by name (existing installs, the stdio bridge, scripts) and keep
  their structured results; `tools/list` leaves them out unless `SEARCHABLE_MCP_TOOLS=classic`, which lists
  them with `sh` and `ask` and switches the server instructions and prompts back to their names.

## MCP tools at launch (the older nine, still callable by name)
Existing names stay: `search`, `fetch`, `get_entity`, `list_sources`, `ask`. New: `timeline`, `changes`, `calendar`, `review_matches` (read only). `search` gains `sort`, `tz`, `since`, `until`, `time`, `consolidate`. `get_entity` returns `ambiguous: [...]` instead of guessing. `fetch` on a thread returns `messages[]` with author and time. Every text result starts with the as-of line and one freshness line.

## How work lands
Each builder works on its own branch in its own worktree and lands a phase like this: `git merge launch`, run typecheck and every suite it touched, then `git push . HEAD:launch` (fast-forward only; if refused, merge `launch` again and retry). Never push anywhere else. Never touch `main` or the folder `search/` (the owner's dev server watches it). Commit after every item.
