# Changelog

Each release of the Searchable template (called Search before 2026-12-07). To take one into your fork, run
`npm create forkable@latest update` in the fork's folder (README, "Update your fork").
The version is in `forkable.json` (`starter`) and every `package.json`.

## Fixes from the first testers (2026-12-10, in create-forkable 0.7.4)

- The Review page scrolls.
- A tool waiting for its first read says "Waiting its turn" instead of looking stuck on "Starting". Searchable reads a few tools at a time.
- On a person's page, picking a tool now shows that tool's items, and every count on the page matches it.
- The "As of" pill says what is going on ("1 needs you to sign in", "2 behind", "4 not read yet") and only turns orange when something needs you.
- People get their picture from Slack. Tools that carry no picture (Gmail, Calendar) still show initials. A source profile can map a picture with `entities.is.avatar` (https only).
- The home screen has no shapes beside the search box.
- No database updates. The Slack people source moves to a newer setup and re-reads what it already stored, with no new calls to Slack.

## Sign in with One works with nothing set up (2026-12-09, in create-forkable 0.7.3)

- A fresh fork signs people in on Searchable's own Connect app. No `pnpm connect`, nothing to paste: start Searchable and press Sign in with One.
- It runs in token mode: each person's access and refresh token are sealed on this computer (a new table, `connect_tokens`, the key in your Keychain or `~/.searchable/connect-seal.key`). Only the code exchange and the refresh go through Searchable's broker, which holds the app's secret. Every other call goes straight to One.
- On Searchable's app every person who signs in counts against the One plan of the people who run it. A fork that expects real traffic makes its own app with `pnpm connect`, as before.
- `SEARCHABLE_CONNECT` picks the app. Unset: your own app when it is set up, else Searchable's. `default`: always Searchable's, and your own app's values are never read. `own`: yours. `off`: the Acme sample only. An own app you already set up keeps working exactly as before when the setting is unset.
- Exports never carry sign-in material (sessions, sign-in tokens, the sealed pairs), a person's export holds only their own data, and the Acme sample cannot export or delete a real person's data even after their sign-in ended.
- Ending a sign-in (Disconnect, or One ending it) now ends everything at once: every browser where you were signed in, every AI app and CLI sign-in, in one step.
- After this update, a sign-in made before Searchable recorded which Connect app made it asks you to sign in once more.
- Database updates for the `connect_tokens` table and a column on `sessions`. Nothing to run.

## PGlite, an optional database engine (2026-12-09, in create-forkable 0.7.2)

- Set `SEARCHABLE_DB=pglite` and Searchable runs on PGlite, Postgres compiled to WASM inside the Searchable process. No Postgres program is started. Leave it unset and nothing changes: the embedded Postgres stays the default, and `SEARCHABLE_DATABASE_URL` still points at your own Postgres.
- Its data lives in `~/.searchable/pglite` (`SEARCHABLE_PGLITE_DIR` moves it). Switching engine moves nothing: export from one and import into the other.
- Search by meaning works the same. The first read of your tools is slower than on Postgres, and a search waits while an update is writing. It has been checked up to 20,000 items. The details are in `docs/PGLITE.md`.
- No database updates in this release.

## 0.3.0, Search is now Searchable (2026-12-07)

The product has a new name. Nothing you set up stops working.

- Packages are `@searchable/*`, and the CLI package is `@withone/searchable`.
- Settings are `SEARCHABLE_*`. The old `SEARCH_*` names are still read.
- The data folder is `~/.searchable`. An existing `~/.search` moves there once, on the first start when nothing is using it, and the log says so. Until then it is used where it is. Nothing is read again.
- The command is `searchable`. `search` still works.
- The MCP launcher is `cli/bin/searchable-mcp`. AI apps connected before keep working on the old path; connect them again on the Agents screen to move them.
- Fork it with `npm create forkable@latest searchable` (`search` still works). The site is https://searchable.forkable.dev and the template repo is withoneai/forkable-searchable.
- Merging, unmerging and marking yourself now wait for the same writers' lock as indexing, so two of them never cross.

## 0.2.0 (launch)

Run `pnpm connect` once after this update if your fork made its Connect app before
2026-11-13: the app now asks for everything, so adding a source never needs another
app update.

Results
- One row per real thing. The same meeting in two calendars, a mail and its copies, a
  deal in two CRMs and a meeting with its notes fold into one row that lists each source
  and says why they were joined. Unsure matches go to a review screen with Undo.
- Every row says what its time is (sent, starts, due, closes, created) in your own time
  zone, with Coming up and Earlier, a sort menu, a time chip and an As of line that says
  how fresh each tool is.
- Times in plain words: "yesterday afternoon", "since my last meeting with Priya",
  "before the renewal", "closed this week".
- A change feed and timelines: what changed since a time, a record's history (HubSpot deal
  stages, Linear issues), a meeting's story (prep mail, the notes, the follow-ups).
- Coded fields read as words (HubSpot deal stages, lifecycle stages, Linear priorities).
- Search suggests what to try next: a spelling from your own words, a close name, a filter
  that hides results, a wider time, a tool that is behind.
- One row per chat conversation.

Agents
- Connect writes Search into your agent's own settings and reads it back. Codex connects
  in one click through the bridge. A moved Search folder shows on its card and Connect
  repairs it.
- New MCP tools: timeline, changes, calendar, review_matches, with output schemas, the
  catch_up and meeting_prep prompts, and search://sources and search://entity resources.
- A limit on calls a minute per signed-in app and a time limit on every tool.
- REST: OpenAPI at `/api/openapi.json`, and a plain answer with `WWW-Authenticate` when a
  program is not signed in.

App
- Small screens: the list first, a full-width preview, a phone menu, no sideways scroll.
- Getting started checklist, plain error messages, a screen when the server is down,
  "Turn on sign-in for your Search" as three steps that tick themselves.
- Keyboard and reduced-motion fixes, a Skip to results link.

Setup, privacy and licenses
- `pnpm connect` explains each step, installs the One CLI into the project (never
  global) after asking, checks Node, logs you in, then makes or updates the Connect app.
- `pnpm dev` runs without shell syntax, so it no longer needs bash.
- What leaves your computer is listed in README and `docs/privacy.md`, and Settings,
  Database says it too.
- `@withone/connect` 1.1.0 (MIT). pgvector's license ships with its binaries, and
  `THIRD_PARTY_NOTICES.md` lists what Search ships with.
- Node: the One CLI's range (22.23.4 or later on 22, 24.22.1 or later on 24, 26.12.1 or
  later). macOS and Linux are supported; Windows is untested.
- New: `CHANGELOG.md`, `SECURITY.md`, a Help link in README.

Database: migrations 0005 to 0009 (and any later ones in this release) run on start.
They only add tables, columns and indexes.

## 0.1.1

The first public Search template: hybrid keyword and meaning search over 11 built-in
sources, people and companies across tools, priority lanes, an assistant that cites its
sources, the CLI, the REST API and MCP behind OAuth, agent connect, plain-language
queries and the One plan budget.
