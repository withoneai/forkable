# Searchable

Fork Searchable and run a search business of your own. One search box over your CRM, mail, calendars, docs, issues, chat and meeting notes, with an AI that answers from what it finds and links each claim to the result it came from.

It comes with its integrations and Sign in with One. HubSpot, Attio, Gmail, Outlook Mail, Google Calendar, Outlook Calendar, Notion, Linear, Slack, Teams, Granola and Intercom are built in. For any other tool One connects to, you add a JSON profile.

Secured by One. Each person connects their own accounts and can revoke them at any time.

## What it does

- Postgres full text plus pgvector, fused and reranked. When pgvector is missing it falls back to keyword search.
- Type it the way you would say it. "emails from Priya last week", "open deals" or "meetings with Lena this month" turn into filters you can see and remove with one click. When in doubt Searchable asks instead of guessing: a name two people share, a last name on its own, a word that is also a tool ("notes on linear algebra"), "not from Priya". "Search the exact words instead" is always one click away, and every chip works from the keyboard.
- Typed filters for exact control, such as `from:priya after:30d type:mail`, `with:globex.com`, `lane:needs-you`, `amount:>=50000`. They always win over a sentence, and the Cheatsheet (`?`) lists them. The filter chips and the search box stay in sync.
- While your tools come in for the first time, home shows each one with a bar, and you can search right away.
- Priya in HubSpot, Gmail, Slack and a Granola note is one person with one page.
- Lanes: VIP, Needs you, Waiting, FYI and Low. Jev picks one for every item.
- An AI dock that answers only from results it can cite, and suggests follow-up queries as chips.
- A web app, a CLI, a REST API and an MCP server, all signed in with One.

## Quickstart

Fork it with Forkable:

```
npm create forkable@latest searchable
```

Or clone it:

```
git clone https://github.com/withoneai/forkable-searchable my-searchable && cd my-searchable
pnpm install
```

You'll need Node 22.23.4 or later on Node 22, 24.22.1 or later on Node 24, or 26.12.1 or later, and pnpm 10. Nothing else to install: Postgres and pgvector come with it. That Node range is the One CLI's, which `pnpm connect` needs, and `pnpm connect` checks it before it starts. The demo and the app alone run on Node 22.12 or later.

Searchable runs on macOS (Apple silicon and Intel) and Linux (x64 and arm64, glibc). Windows is untested: Postgres should start, search by meaning is off there (no pgvector build), and the Connect secrets go to a plain file instead of a keychain.

### Try it with no keys

The demo sends nothing out: its embeddings are made on this computer and its answers are recorded. In the app's sample, a question with no recorded answer goes to Claude Code or Codex on this computer, if you have one.

```
pnpm start
```

This indexes the Acme Inc sample across 11 tools, runs a few searches, asks one question and prints the answer with its citations, then exits 0. It works in a scratch schema that gets dropped on exit.

```
pnpm dev
```

Then open http://localhost:5680 and click **Try the Acme sample**. You get the full app on the same sample, no account needed.

### Connect your own tools

```
pnpm connect
```

Forkable is made by One (withone.ai), and Searchable signs people in with One Connect. `pnpm connect` walks you through making Searchable's Connect app in four steps:

1. It checks for the One CLI. If this project does not have it, it asks, then installs it into this project as a dev dependency. Nothing global.
2. It logs you in to One in your browser.
3. It opens the approval page for the app described in `one.connect.ts`. You check it and press Approve. The CLI writes the app's ids to `.env`. The app asks for everything: each person sees every tool they have connected in One, picks what Searchable may use and can narrow it, so adding a source never means updating the app. Searchable itself only reads.
4. The approval page shows a client secret and a Connect key, one time only. With `pnpm dev` running, paste them at http://localhost:5680/setup/connect (it opens there for you). They go into your macOS Keychain (anywhere else, into `~/.searchable/connect.env` with mode 0600), and sign-in turns on without a restart. Keep them out of `.env`, git and chat.

`pnpm connect --no-open` prints the approval link instead of opening it. Run `pnpm connect` again whenever the manifest changes, and it updates the same app.

Redirect URI: `http://localhost:52289/api/one/callback`. The server stays on 52289 so the redirect never changes.

Sign in with One, connect your tools in the three-step consent, and indexing starts. Embeddings, Jev and the AI run on your grant too, so connect an embeddings provider (OpenAI, Gemini, Cohere or Mistral), TypeSafe and Anthropic in One and grant them to Searchable. Without an embeddings grant it runs keyword-only and Settings says so. Without TypeSafe, lanes come from rules.

### Update your fork

When a new version of Searchable ships, take it into your fork with one command, run inside the fork's folder:

```
npm create forkable@latest update
```

Commit your own changes first. The update is a git merge: what only the new version changed comes in, what only you changed stays, and a file you both changed shows up as a normal git conflict to resolve (or undo with `git merge --abort`). `.env`, your data and `local/profile.md` are never touched. Add `--dry-run` to see the changed files first.

What changed in each release, and whether you need to run `pnpm connect` again after it, is in [CHANGELOG.md](CHANGELOG.md).

## Your data and what leaves this computer

The index lives only in your Postgres (`~/.searchable`, or the database you set). Searchable has no telemetry. To rank by meaning, sort by priority and answer questions, it sends text out, always on the signed-in person's own access:

- **One** passes every call below and sees each request and answer.
- **Your tools**, through One: read requests only.
- **The embedding model** you connected (OpenAI by default): the text of each new or changed item, and your search words. Without one, Searchable matches words only.
- **Jev (TypeSafe)**, through One: an item's title, source, date and up to 2,000 characters of its text to sort it by priority; your search words and a short excerpt of the top results to rank them; two names and emails to check whether they are one person.
- **The AI that answers**: your question and the results it answers from, to Claude Code or Codex on this computer (which send them to Anthropic or OpenAI under your own account), or to Claude through One.
- **AI apps you connect** (Claude Code, Codex, Cursor, Claude Desktop) get the results they ask for.
- **Your browser** loads app logos from assets.withone.ai and avatar pictures from the addresses your tools gave.

The full list, with when each happens and how to turn it off, is in [docs/privacy.md](docs/privacy.md). Every call through One shows in Settings, Access, Activity.

### Back up, move or delete it

- **Where it is.** `~/.searchable` (or `SEARCHABLE_HOME`): `db/` is the database, `connect.env` the app's Connect setup when there is no Keychain, `agents/` the sign-ins of AI apps you connected. An existing `~/.search` from before the rename moves to `~/.searchable` once, on the first start when nothing is using it. AI apps connected before keep working.
- **Export.** Settings, Database, Your data, Export; or `pnpm searchable export [file]`. One `.jsonl.gz` file with every table (items, sources, people, chats, settings; `--no-vectors` leaves the meaning data out, and Searchable reads it again after an import). It holds your mail and messages in plain text: keep it private.
- **Restore or move.** Point `SEARCHABLE_HOME` at a new, empty folder and run `pnpm searchable import <file>`, then start Searchable there. Import refuses a folder that already holds data.
- **Delete everything.** Settings, Database, Your data, Delete everything (type the words to confirm). Updates stop, every table is emptied, AI app sign-ins and the CLI token are removed, and you are signed out. Your accounts stay connected in One; remove them there to end access. Removing one source also removes the people and companies only it knew, the addresses it taught and the cached meaning data of its text.
- **A newer Postgres.** Searchable ships Postgres 18 (embedded-postgres, whose releases are all labelled beta on npm; the version is pinned exactly). If an update ever moves to another Postgres major, Searchable refuses the old folder with a plain message: export with the old version first, or move the folder aside and let Searchable read everything again from your tools.

## Connect your agent

**From a clean computer, on the sample, with no clicks.** Paste this into Claude Code, Codex or any coding agent:

```
Set up Searchable for me on its Acme sample. Run: npm create forkable@latest searchable -- --json --yes
Then in the searchable folder start the server in the background: SEARCHABLE_NO_OPEN=1 pnpm dev:server
Wait until curl -sf http://localhost:52289/api/health answers (a few seconds), then add Searchable to yourself:
pnpm searchable install <claude-code | codex | cursor | claude-desktop> --sample
Then tell me to open a new session, run sh ls /sources, and try "Where are we with Globex?".
```

`--sample` signs the agent in to the Acme sample (made-up data) with no browser. Your own
account comes later, from Searchable itself:

Open Searchable, then Agents in the sidebar (the screen is "Use Searchable in your AI app"; Cmd+K finds
it too). Each AI app on your computer (Claude Code, Codex, Cursor, Claude Desktop) has a Connect
button: it adds Searchable to the app's own settings, keeps a backup of the old file, signs the app
in, and then checks it the way the app will: Claude Code and Codex are asked with their own
`mcp get`, Cursor and Claude Desktop have their settings file read back and the entry started
with a desktop app's PATH. The card says Connected only when that check passes. If the agent
already has something called search, Searchable leaves it alone and adds itself as search-local.
From the Searchable folder, `pnpm searchable install <agent>` does the same.

Searchable also serves `/start.md` (setup steps for an agent that is already pointed at a running
Searchable: "Set up Searchable for me with http://localhost:52289/start.md"), the usage skill at
`/skill.md` (Connect installs it for Claude Code) and `/llms.txt`. No token ever goes into an
agent's config: the sign-in stays in Searchable's own folder.

## CLI

Run it from the Searchable folder with `pnpm searchable`. The old name `search` still works.

```
pnpm searchable --help
```

```
searchable                         start the app and open it
searchable demo                    the keyless Acme demo
searchable login                   sign in (your browser, Sign in with One)
searchable "globex renewal"        query, with the same filters as the app
searchable "emails from priya last week"  plain sentences read as filters (--exact: as typed)
searchable fetch <itemId>          the full text of one item (--json, --offset, --max-chars)
searchable ask "Where are we with Globex?"
searchable sources                 list, sync, pause, resume
searchable profiles validate ./pack.json
searchable install cursor          add Searchable to an agent (same as Connect)
searchable mcp                     stdio MCP bridge for clients that only run local servers
searchable mcp-config --client claude-code|codex|cursor|vscode|claude-desktop|json
searchable doctor                  check this install and say what to fix (also pnpm doctor, --json)
searchable export [file]           everything Searchable keeps, as one file
searchable import <file>           load an export into a new, empty SEARCHABLE_HOME
```

When something is off (search by meaning off, a source stuck, Postgres will not start), run `pnpm doctor` first. With Searchable running it also reads `GET /api/health?deep=1`, which answers only on this computer.

`searchable login` uses OAuth with PKCE against your own Searchable server, and the token is stored in `~/.searchable/cli-token.json` (mode 0600). One sign-in works for the REST API and for `searchable mcp`; an agent's own sign-in works only on MCP. Every process shares the token file and refreshes under a lock, and an agent's sign-in ends when you sign out or switch accounts in the app. Exit codes: 0 ok, 1 error, 2 usage, 3 not signed in, 4 server not running.

## MCP

Searchable serves MCP at `http://localhost:52289/mcp` (agents added from the Agents screen run the
stdio bridge `cli/bin/searchable-mcp`, which finds Node 22 or newer each time it starts). An
agent sees two read-only tools. `sh` is a small shell over the index: one command per call,
plain-text answers that start with when they were true (As of) and how current each source is,
short rows with ids, and the exact command for the next part of a long answer. `ask` writes one
cited answer from the person's items only.

| sh command | What it answers |
|---|---|
| `ls /`, `ls /sources` | The kinds the index holds; each source, how current, who the person is |
| `find "<words>" [/mail] [--from me] [--since 7d] [--sort newest]` | Anything, with every filter, time both ways and pages; one row per thing |
| `ls /mail`, `ls /deals`, ... | The newest of one kind |
| `cat /items/<id>` | One item in full: a thread as messages, an event with its attendees, a deal's history |
| `grep "<words>" /items/<id>` | The lines of one long item that have the words |
| `cat /people/<name>`, `cat /companies/<domain>` | Who a person or company is; candidates when a name is ambiguous |
| `timeline <who or what>` | What happened, in order |
| `ls /calendar [today\|next week]` | Events in a window, in the person's zone |
| `ls /changes [--since 1d]` | What is new, changed or removed since a time |
| `ls /review` | Possible duplicates waiting for the person |
| `help`, `cat /guide` | Every command, flag and time word |

The nine older tools (`search`, `fetch`, `get_entity`, `timeline`, `changes`, `calendar`,
`list_sources`, `review_matches`, `ask`) still answer when called by name; set
`SEARCHABLE_MCP_TOOLS=classic` to list them again.

Prompts `brief`, `catch_up` and `meeting_prep`, and resources `search://sources` and
`search://entity/{name}`, are there for apps that list them. Each app may make 600 calls a
minute; past that it is told how long to wait.

To add it by hand instead of from the Agents page:

```
claude mcp add --scope user --transport http search http://localhost:52289/mcp
```

In Claude Code, run `/mcp`, pick search and choose Authenticate. Windows is not verified. The
REST API at `/api/v1` uses the same OAuth server and is described at `/api/openapi.json`; a
token searches the text exactly as sent, add `understand=1` to read sentences the way the web
app does.

## Database

Everything lives in Postgres through Drizzle: sources, raw records, items, chunks, vectors, entities, chat and the ledger. Migrations run on every start.

- **Local (default).** Searchable starts its own embedded Postgres 18 with its data in `~/.searchable/db` on port 55441 (or the first free port after it). pgvector 0.8.7 ships prebuilt for macOS (universal) and Linux (x64, arm64) in `packages/pgvector`. On any other platform Searchable runs keyword-only and says so.
- **Your own Postgres.** Set `SEARCHABLE_DATABASE_URL` in `.env`. Searchable then uses `vector` if the extension is there or can be created, and keyword-only search if not.
- **PGlite (optional).** Set `SEARCHABLE_DB=pglite` and Searchable runs on [PGlite](https://pglite.dev), Postgres compiled to WASM inside the Searchable process, with its data in `~/.searchable/pglite`. No Postgres program is started. Search by meaning works the same (pgvector 0.8.7 ships with it). One program can have that folder open at a time, so with Searchable running, `pnpm searchable export` and `import` ask you to stop it first (the app's own Export still works). It keeps its own data: switching engine does not move anything, an export from one and an import into the other does. Not together with `SEARCHABLE_DATABASE_URL`. What differs is in [docs/PGLITE.md](docs/PGLITE.md).
- **Supabase.** Use the session pooler or the direct connection (port 5432). The transaction pooler on 6543 gets refused at boot, since Searchable needs session settings. pgvector is available there; Searchable creates it in the `extensions` schema and puts that on its search path.

`SEARCHABLE_FORCE_KEYWORD=1` turns semantic search off, which is handy for testing the fallback. Settings, Database shows which database is in use and whether search by meaning is on (hybrid) or off (keyword-only).

| Variable | Default | What it does |
| --- | --- | --- |
| `SEARCHABLE_HOME` | `~/.searchable` | data directory |
| `SEARCHABLE_PG_PORT` | `55441` | embedded Postgres port |
| `SEARCHABLE_DATABASE_URL` | unset | use this Postgres instead of the embedded one |
| `SEARCHABLE_DB` | `postgres` | `pglite` runs on PGlite inside the Searchable process instead of Postgres |
| `SEARCHABLE_PGLITE_DIR` | `~/.searchable/pglite` | PGlite's data folder (`memory://` keeps nothing) |
| `SEARCHABLE_PORT` | `52289` | server port (the Connect redirect must match) |
| `SEARCHABLE_FORCE_KEYWORD` | unset | `1` skips pgvector |

The old `SEARCH_*` names from before the rename still work.

## Ports

| Port | What |
| --- | --- |
| 5680 | the UI in `pnpm dev` |
| 52289 | the server, REST API, OAuth and MCP |
| 55441 | embedded Postgres |
| 5690 | the landing page in `site/` |

## Add a source

A source is a profile: JSON that says which One action lists the records, how paging and incremental sync work, and how a record becomes a result. A pack is the set of profiles for one platform, in `profiles/<platform>/pack.json`.

- In the app, Settings, Sources, Add a source (the New profile flow in code) proposes a profile for any platform in One's catalog. You check it, and it indexes.
- As a built-in, follow `.claude/skills/add-search-profile/SKILL.md`. A coding agent can run it from start to finish, and the pack ships with fixtures and a test.
- To share one, export it from a source's page or with `searchable profiles export`. Import a file or an https URL with `searchable profiles import`.

The format, the strategies and how to contribute are in [docs/profiles.md](docs/profiles.md).

## Layout

```
profiles/          built-in packs, one folder per platform
fixtures/sample/   the Acme Inc world
packages/core      engine, search, entities, Jev, chat, demo
packages/pgvector  pgvector builds for the embedded Postgres
server             Hono: Sign in with One, REST, OAuth, MCP, scheduler
ui                 Vite + React
cli                the searchable command
agents/            the indexer's and the assistant's job and limits
gtm/               draft-only go-to-market skills
```

## Help, issues and security

- Questions and bugs: https://github.com/withoneai/forkable/issues (say it is about Searchable, and paste what `pnpm start` prints).
- Security problems: do not open a public issue. See [SECURITY.md](SECURITY.md).
- Never paste a client secret, Connect key, token or `.env` into an issue.

Platforms One connects to: https://withone.ai/llms.txt

Free and open source. License: MIT. Third-party software it ships with is listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
