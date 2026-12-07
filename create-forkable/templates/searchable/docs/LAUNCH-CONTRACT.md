# Launch contract: one result shape on every surface

Decided 2026-12-03 from audits A (agents), C (consolidation) and D (time). This file wins over the audit pages where they differ. REST, MCP structuredContent and CLI `--json` use the same types from `packages/core/src/api-types.ts`, with the same field names. camelCase everywhere (the audit D page wrote snake_case; use the camelCase names below).

## Envelope (search, timeline, changes, list_sources, entity)
```json
{ "asOf": "2026-12-03T14:05:00+03:00", "tz": "Asia/Qatar",
  "timeFilter": { "phrase": "last week", "since": "…", "until": "…" } ,
  "sort": "best | newest | oldest | upcoming",
  "freshness": [ { "source": "Gmail, dana@acme.com", "platform": "gmail", "account": "dana@acme.com",
                   "state": "current | behind | needs_sign_in | failing | never_synced",
                   "lastSyncedAt": "…", "note": "needs sign-in since Dec 1" } ],
  "total": 3, "nextOffset": null, "results": [ /* Thing */ ] }
```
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
{ "kind": "spelling | person | drop_filter | widen_time | stale_source | empty_index | no_match",
  "text": "Did you mean \"globex\" for \"globx\"? That search finds 31.",
  "query": "globex renewal", "n": 31, "name": null }
```
`query`, when set, was run and found `n`. Spelling is checked against the person's own words (titles and names), only for words no item holds; it is offered even when other words found something. The rest only when nothing matched. `didYouMean` (an EntityChip) stays for the UI; `suggestion.kind: "person"` names the same person. Core: `packages/core/src/search/guidance.ts`.

## Who owns what (to keep three builders out of each other's files)
- **Time builder (launch-time):** `when`, `times`, `position`, `stale`, `upcoming`, the envelope (`asOf`, `tz`, `timeFilter`, `sort`, `freshness`), packs' date mapping, the query parser, `timeline` and `changes` in core + REST + CLI, the UI time cell, sort menu, time chip, the As of pill and the Coming up / Earlier split. Migrations 0006, 0008, 0009.
- **Consolidation builder (launch-consol):** `id` as thing id, `sources`, `members`, `mergedBecause`, `confidence`, `best`, `conflicts`, identity keys, things, the people guard rails, meetings, the review queue, in core + REST + CLI, the UI row with source logos and expand, the entity page Merged section. Migrations 0005, 0007.
- **Agents builder (launch-agents):** everything under the MCP server (tools, descriptions, text rendering, server instructions), agent connect and install, `/start.md`, `/skill.md`, `/llms.txt`, CLI and REST parity fixes that are not time or consolidation. It renders the two blocks above in MCP; the other two builders do not edit MCP files, they export what MCP needs from core.
- A migration number outside your range: ask the lead first. Add a migration only after merging `launch` so the journal stays in order.

## MCP tools at launch
Existing names stay: `search`, `fetch`, `get_entity`, `list_sources`, `ask`. New: `timeline`, `changes`, `calendar`, `review_matches` (read only). `search` gains `sort`, `tz`, `since`, `until`, `time`, `consolidate`. `get_entity` returns `ambiguous: [...]` instead of guessing. `fetch` on a thread returns `messages[]` with author and time. Every text result starts with the as-of line and one freshness line.

## How work lands
Each builder works on its own branch in its own worktree and lands a phase like this: `git merge launch`, run typecheck and every suite it touched, then `git push . HEAD:launch` (fast-forward only; if refused, merge `launch` again and retry). Never push anywhere else. Never touch `main` or the folder `search/` (the owner's dev server watches it). Commit after every item.
