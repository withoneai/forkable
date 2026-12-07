# Time in Searchable

For an agent working in a fork of Searchable: how the app knows when things happened, in what order,
and how fresh its answers are. Field names and routes are in `docs/CONTRACT.md` section 21; the
rules are in `docs/SPEC.md` section 20b. Code lives in `packages/core/src/time/`.

## What every answer carries

- `asOf`: the time the answer was made, in the reader's zone, with its offset (`2026-12-03T14:05:00+03:00`).
- `tz`: the reader's zone. It comes from the request's `tz`, else the person's saved zone, else this
  computer's zone on a local install (saved as the person's at first sign-in). `tzFrom` says which
  (request, saved, computer, server) and the as-of line names it: "As of Thu 3 Dec 14:05 GMT+3
  (Asia/Qatar, your zone)". Send `tz` whenever you know the person's zone; if `tzFrom` is `server`,
  tell the person which zone the times are in and ask for theirs.
- `freshness`: one entry per tool and account, with a `state` (current, behind, needs_sign_in,
  failing, never_synced) and a `note` in plain words. `freshnessLine` is one sentence to repeat to the
  person: "As of Thu 3 Dec 14:05 GMT+3 (Asia/Qatar, your zone). Gmail, dana@acme.com updated 4 days ago, needs you to sign in again."
- On each row: `when` (`at`, `kind`, `human`, `tz`, `sourceTz`, `dateOnly`), `times` (happened, end,
  created, edited, due, firstSeen, lastSynced), `position` in its thread, `stale`, `upcoming`.

Never print a raw UTC time to a person; use `when.human` or `when.at`.

## Asking by time

| You want | Send |
|---|---|
| a range | `since`, `until` (ISO, a date, or a word like `yesterday`, `this-week`), or say it: "last week", "in October", "yesterday afternoon" |
| a different time than when it happened | `time=edited` (last change) or `time=due` (due or close date) |
| an order | `sort=best` (default), `newest` (newest that already happened), `oldest`, `upcoming` (only what is ahead); "latest" in the words means newest |
| time measured from a thing | "before the renewal", "after the kickoff", "since my last meeting with Priya"; read `timeAnchor`: if `state` is `ambiguous`, ask the person which `choices[]` they mean, then add that choice's `filter` |
| one person's or company's history | `GET /api/v1/timeline?entity=<id>` (Coming up, then Earlier); `asOf=<ISO>` for what was known then |
| what changed | `GET /api/v1/changes?since=<ISO>`, then poll with `cursor=<nextCursor>`: nothing is missed or repeated |
| a field's past values | `GET /api/v1/items/<id>/history`: each value with valid from, valid to, and how Searchable learned it |
| what led to and followed a meeting | `GET /api/v1/items/<id>/story` |

CLI: `search "<words>" --since --until --sort --tz`, `search timeline`, `search changes`,
`search history`, `search story`.

## Adding a source: get its times right

In `profiles/<platform>/pack.json` (see `docs/profiles.md`, Times):

1. `occurredAt` is when the thing happened for a person: a message's send time, a thread's last message,
   a meeting's start. Never a sync time.
2. Map `updatedAt` (last change) and `createdAt` when the source has them. No record-level last change
   (Attio)? Use `{ "latest": [ ...value dates... ] }`.
3. A date with no time of day (`2026-12-22`) stays a date: map it as is, Searchable compares it as a date.
4. Give the source's own zone (`timeZone`) when it sends one; Windows names are mapped.
5. If the platform keeps history, add `history` so the change log has a past.
6. Deletions: a `deletes.when` rule, a periodic `reconcile: "onFullPass"`, or `reconcileWindow` when a
   full re-read costs too much.

Then run `pnpm --filter @searchable/core test` (the time tests are `test/time.test.ts`, `test/changes.test.ts`
and `test/reconcile-window.test.ts`).

## The Acme sample as days pass
The sample's dates are written relative to one moment, its anchor (`sample-anchor.json` in the
Searchable home, set when the sample is first indexed). Every restart reads the same world from it, so
nothing drifts apart. When the anchor's day has passed on the sample's calendar (Pacific), Searchable
moves the anchor forward by whole days and every sample source reads the world again at once: at
start, every 10 minutes, and when someone opens the sample. Those passes write no change rows
(`quiet` on a fixture run), so the change feed stays empty. Merges and answers stay, item ids do
not change. Core reads "now" from the engine (`ctx.now()`), never Postgres' `now()`.
`pnpm check:aged` checks it: the sample loaded 1, 7 and 40 days ago, still running, after an
update, after a restart, and a day later again.

## What is verified

Everything here runs on the Acme sample and on stubbed grants. HubSpot and Linear history, the Attio
last change and Slack's reconcile window follow the documented response shapes and have not run on a
real account. On a hosted server (`SEARCHABLE_HOSTED=1`) the person's zone is known only once they search in the web app
or an agent sends `tz`; until then answers say they are in the server's zone.
