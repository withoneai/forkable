# One thing, many records (for a forker's agent)

Searchable shows one row for one real thing kept in several places: the same record through two
connections, one meeting in a calendar and in its notes, one email in two inboxes, the same
deal in two CRMs, the same doc or issue in two tools. This page is what you need when you add a
source for a tool Searchable does not know, so its records join what is already there.

## What you get for free

- Two connections of one tool always fold (`copy:<platform>:<id>`).
- Calendar invites (Google, Outlook), email Message-IDs (Gmail, Outlook), links to Drive,
  Notion, Linear, GitHub and Figma records, and Linear issue keys are built in
  (`packages/core/src/consolidate/keys.ts`).
- Meetings (an event and its notes) and deals (same title naming a known company) are matched
  by kind. Nothing to declare.

## Declaring identity in a profile

Add an `identity` block to the profile (`profiles/<platform>/pack.json` for a built-in, or the
profile a person saves). Each key says where a value is in the raw record and which namespace
it belongs to:

```json
"identity": {
  "keys": [
    { "ns": "url", "paths": ["item.web_url"] },
    { "ns": "issue", "paths": ["item.key"] },
    { "ns": "ical", "paths": ["item.iCalUID"], "withStart": true },
    { "ns": "msgid", "paths": ["item.internetMessageId"], "lower": true },
    { "ns": "series", "paths": ["item.recurringEventId"] }
  ]
}
```

- `url`: a link that names the record. Drive, Notion, Linear, GitHub and Figma links are read
  the way every tool writes them, so a ticket linking a Drive doc and the doc itself meet.
- `issue`: an issue key such as `ACME-311`.
- `ical`: a calendar invite id. Add `withStart` so each instance of a series stays its own meeting.
- `msgid`: an email's Message-ID.
- `series`: groups a recurring meeting's instances into one row (never one thing).

Every value a path finds is a key. Two records with a shared key become one thing unless they
come from the same source, a person said they are not the same, or more than 12 records share
the key. Declaring identity changes the profile's map hash, so saving it re-reads stored
records once with no calls to any tool.

You rarely write this by hand: the New source flow proposes the block from the sample records
(`proposeIdentity` in `packages/core/src/consolidate/propose-identity.ts`), and the
`add-search-profile` skill asks you to check it.

## Checking it

- `pnpm --filter @searchable/core test` runs `test/consolidate*.test.ts`, including a fresh profile
  for a tool not in the packs that joins an existing Linear issue.
- Add a labeled pair to `fixtures/sample/consolidation-pairs.json` when you add sample records
  that should (or must never) be one thing. The gate fails on any wrong merge.
- Searchable, REST and the CLI show every row's `sources`, `members` and `mergedBecause`; `--raw`
  (CLI) and `?consolidate=0` (REST) list the records one by one.

## People and companies

Do not add identity for people: email addresses and tool ids already merge a person's records,
and name matches wait for a person in Review unless the evidence is strong. Shared inboxes
(info@, noreply@) are never people.
