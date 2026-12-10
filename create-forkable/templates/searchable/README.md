<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/banner-dark.png">
    <img alt="Searchable, part of Forkable. Your AI searches every tool you use." src="docs/images/banner-light.png" width="100%">
  </picture>
</p>

<p align="center">
  <a href="https://searchable.forkable.dev"><b>Website</b></a>
  &nbsp;·&nbsp;
  <a href="#quickstart"><b>Quickstart</b></a>
  &nbsp;·&nbsp;
  <a href="#use-it-from-your-ai-app"><b>MCP</b></a>
  &nbsp;·&nbsp;
  <a href="docs/profiles.md"><b>Add a source</b></a>
  &nbsp;·&nbsp;
  <a href="CHANGELOG.md"><b>Changelog</b></a>
</p>

<p align="center">
  <a href="LICENSE"><img alt="MIT license" src="https://img.shields.io/badge/license-MIT-9be3bf?style=flat-square&labelColor=0b0c0a"></a>
  <img alt="Node 22, 24 or 26" src="https://img.shields.io/badge/node-22%20%7C%2024%20%7C%2026-9be3bf?style=flat-square&labelColor=0b0c0a">
  <img alt="Postgres 18 with pgvector" src="https://img.shields.io/badge/postgres-18%20%2B%20pgvector-9be3bf?style=flat-square&labelColor=0b0c0a">
  <img alt="MCP server" src="https://img.shields.io/badge/MCP-ready-9be3bf?style=flat-square&labelColor=0b0c0a">
  <img alt="No telemetry" src="https://img.shields.io/badge/telemetry-none-9be3bf?style=flat-square&labelColor=0b0c0a">
</p>

**Your AI searches every tool you use.** Searchable puts your email, calendar, docs, chat, issues, meeting notes and CRM in one place you own. Ask Claude, Codex or Cursor and it searches all of it, usually in under a second. The app has the same search, with an assistant that answers from what it finds and links each claim to the result it came from. It comes with its integrations and Sign in with One. Each person connects their own accounts and can revoke them at any time. The index lives in your own Postgres.

Fork it and run a search business of your own.

<!-- mirror-note -->

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/search-dark.png">
    <img alt="Searching 'globex renewal' across HubSpot, Attio, Gmail, Google Calendar, Notion, Linear and Slack, with the deal open in the preview pane" src="docs/images/search-light.png" width="100%">
  </picture>
</p>

## Try it in a minute

No account and no keys. Postgres and pgvector come with it.

```sh
npm create forkable@latest searchable   # or clone this repo
cd searchable && pnpm install
pnpm dev                                # then open http://localhost:5680
```

Click **Try the Acme sample**. You get the full app on a made-up company spread across its tools, with search, people pages and cited answers. Prefer the terminal? `pnpm start` indexes the same sample, runs a few searches, asks one question and prints the answer with its citations.

## What it does

<table>
  <tr>
    <td width="50%" valign="top">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/images/ask-dark.png">
        <img alt="A cited answer to 'Where are we with Globex?' with the chat dock open" src="docs/images/ask-light.png">
      </picture>
      <h3>Answers that cite their sources</h3>
      <p>Press <kbd>⌘</kbd> <kbd>Enter</kbd> to ask. The AI dock answers only from results it can cite, numbers every claim, and suggests follow-up searches as chips.</p>
    </td>
    <td width="50%" valign="top">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/images/filters-dark.png">
        <img alt="'emails from Priya last week' understood as Emails, From Priya Shah and Last week" src="docs/images/filters-light.png">
      </picture>
      <h3>Type it the way you would say it</h3>
      <p>"emails from Priya last week", "open deals" or "meetings with Lena this month" turn into filters you can see and remove with one click. When in doubt Searchable asks instead of guessing, and "Search the exact words instead" is always one click away.</p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/images/person-dark.png">
        <img alt="Priya Shah's page, found in 10 tools with 22 items" src="docs/images/person-light.png">
      </picture>
      <h3>One person, one page</h3>
      <p>Priya in HubSpot, Gmail, Slack and a Granola note is one person with one page, and the page says why the records were joined. Copies of the same thing fold into one row.</p>
    </td>
    <td width="50%" valign="top">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/images/agents-dark.png">
        <img alt="The Agents screen with Connect buttons for Claude, Claude Code, Codex and Cursor" src="docs/images/agents-light.png">
      </picture>
      <h3>Works inside your AI app</h3>
      <p>One click adds Searchable to Claude Code, Codex, Cursor or Claude Desktop, then checks the connection the way the app will. Read only, signed in, no token in any config.</p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/images/sources-dark.png">
        <img alt="Sources settings listing each connected tool, its accounts and how current it is" src="docs/images/sources-light.png">
      </picture>
      <h3>Every tool, kept current</h3>
      <p>Each source shows what it reads and when it last updated. While your tools come in for the first time, home shows each one with a bar, and you can search right away.</p>
    </td>
    <td width="50%" valign="top">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/images/review-dark.png">
        <img alt="The Review screen asking whether two records are the same person" src="docs/images/review-light.png">
      </picture>
      <h3>It asks before it merges</h3>
      <p>Records Searchable is not sure about wait on a review screen. Merge, Not the same or Skip, from the keyboard, with Undo. Your answer is remembered and an update never undoes it.</p>
    </td>
  </tr>
</table>

And under the hood:

- **Hybrid search.** Postgres full text plus pgvector, fused and reranked. When pgvector is missing it falls back to keyword search.
- **It asks when a sentence is ambiguous.** A name two people share, a last name on its own, a word that is also a tool ("notes on linear algebra"), "not from Priya".
- **Typed filters for exact control**, such as `from:priya after:30d type:mail`, `with:globex.com`, `lane:needs-you` or `amount:>=50000`. They always win over a sentence, and the Cheatsheet (<kbd>?</kbd>) lists them. The chips and the search box stay in sync, and every chip works from the keyboard.
- **Lanes.** VIP, Needs you, Waiting, FYI and Low. Jev picks one for every item.
- **Four ways in.** A web app, a CLI, a REST API and an MCP server, all signed in with One.

<sub>Screenshots show the built-in Acme Inc sample. Everything in them is made up.</sub>

## Built-in sources

<table>
  <tr>
    <td align="center" width="16%"><img src="https://assets.withone.ai/connectors/hubspot.svg" width="24" height="24" alt=""><br><sub>HubSpot</sub></td>
    <td align="center" width="16%"><img src="https://assets.withone.ai/connectors/attio.svg" width="24" height="24" alt=""><br><sub>Attio</sub></td>
    <td align="center" width="16%"><img src="https://assets.withone.ai/connectors/gmail.svg" width="24" height="24" alt=""><br><sub>Gmail</sub></td>
    <td align="center" width="16%"><img src="https://assets.withone.ai/connectors/outlook-mail.svg" width="24" height="24" alt=""><br><sub>Outlook Mail</sub></td>
    <td align="center" width="16%"><img src="https://assets.withone.ai/connectors/google-calendar.svg" width="24" height="24" alt=""><br><sub>Google Calendar</sub></td>
    <td align="center" width="16%"><img src="https://assets.withone.ai/connectors/outlook-calendar.svg" width="24" height="24" alt=""><br><sub>Outlook Calendar</sub></td>
  </tr>
  <tr>
    <td align="center"><img src="https://assets.withone.ai/connectors/notion.svg" width="24" height="24" alt=""><br><sub>Notion</sub></td>
    <td align="center"><img src="https://assets.withone.ai/connectors/linear.svg" width="24" height="24" alt=""><br><sub>Linear</sub></td>
    <td align="center"><img src="https://assets.withone.ai/connectors/slack.svg" width="24" height="24" alt=""><br><sub>Slack</sub></td>
    <td align="center"><img src="https://assets.withone.ai/connectors/teams.svg" width="24" height="24" alt=""><br><sub>Microsoft Teams</sub></td>
    <td align="center"><img src="https://assets.withone.ai/connectors/granola.svg" width="24" height="24" alt=""><br><sub>Granola</sub></td>
    <td align="center"><img src="https://assets.withone.ai/connectors/intercom.svg" width="24" height="24" alt=""><br><sub>Intercom</sub></td>
  </tr>
</table>

For any other tool One connects to, you add a JSON profile. See [Add a source](#add-a-source).

## How it works

```mermaid
flowchart LR
  tools["Your tools<br/>CRM, mail, calendars, docs,<br/>issues, chat, meeting notes"]
  one["One<br/>Sign in, consent,<br/>read-only access"]
  index["Searchable<br/>profiles, people and companies,<br/>lanes"]
  db[("Your Postgres<br/>full text + pgvector")]
  out["Web app · CLI<br/>REST API · MCP"]
  tools --> one --> index --> db --> out
```

Each source is a profile, JSON that says which One action lists the records, how paging and incremental sync work, and how a record becomes a result. Searchable reads through One with the signed-in person's own access, and never writes to your tools.

## Quickstart

### Requirements

- **Node** 22.23.4 or later on Node 22, 24.22.1 or later on Node 24, or 26.12.1 or later. That range is the One CLI's, which `pnpm connect` needs, and `pnpm connect` checks it before it starts. The demo and the app alone run on Node 22.12 or later.
- **pnpm 10.**
- Nothing else. Postgres and pgvector come with it.

Searchable runs on macOS (Apple silicon and Intel) and Linux (x64 and arm64, glibc). Windows is untested. Postgres should start there, search by meaning is off (no pgvector build), and the Connect secrets go to a plain file instead of a keychain.

### 1. Get the code

The preferred way is the Forkable CLI. It names your fork, fills in `local/profile.md` with who it is for and where, and starts a fresh git history.

```sh
npm create forkable@latest searchable
```

Or start from this repo (Use this template, a builder import, or a clone).

```sh
git clone https://github.com/withoneai/forkable-searchable my-searchable && cd my-searchable
pnpm install
```

Then fill in `{{FOR}}` and `{{IN}}` in `local/profile.md` and rename the project in `package.json` and `forkable.json`.

### 2. Try it with no keys

The demo sends nothing out. Its embeddings are made on this computer and its answers are recorded. In the app's sample, a question with no recorded answer goes to Claude Code or Codex on this computer, if you have one.

```sh
pnpm start   # indexes the Acme Inc sample across 11 tools, searches, asks, prints citations, exits 0
pnpm dev     # the full app at http://localhost:5680, click "Try the Acme sample"
```

`pnpm start` works in a scratch schema that gets dropped on exit.

### 3. Connect your own tools

Sign in with One works as soon as you fork. Forkable is made by [One](https://withone.ai), and Searchable signs people in with One Connect, on Searchable's own Connect app by default: start `pnpm dev`, open http://localhost:5680 and press **Sign in with One**. Nothing to paste. Each person's sign-in stays on this computer, sealed. Only the two token requests go through Searchable's small broker (`connect-broker/`), which holds the app's secret.

On Searchable's app, every person who signs in counts against the One plan of the people who run it. That is fine for you and a few people. If your Searchable will have real traffic, make a Connect app of your own:

```sh
pnpm connect
```

`pnpm connect` walks you through making your own Connect app in four steps.

1. **One CLI.** It checks for the One CLI. If this project does not have it, it asks, then installs it into this project as a dev dependency. Nothing global.
2. **Log in.** It logs you in to One in your browser.
3. **Approve.** It opens the approval page for the app described in `one.connect.ts`. You check it and press Approve. The CLI writes the app's ids to `.env`. The app asks for everything. Each person sees every tool they have connected in One, picks what Searchable may use and can narrow it. Adding a source never means updating the app. Searchable itself only reads.
4. **Paste the secrets.** The approval page shows a client secret and a Connect key, one time only. With `pnpm dev` running, paste them at http://localhost:5680/setup/connect (it opens there for you). They go into your macOS Keychain (anywhere else, into `~/.searchable/connect.env` with mode 0600), and sign-in turns on without a restart. Keep them out of `.env`, git and chat.

`pnpm connect --no-open` prints the approval link instead of opening it. Run `pnpm connect` again whenever the manifest changes, and it updates the same app.

Once its two secrets are saved, every sign-in on this computer uses your app (with `SEARCHABLE_CONNECT` unset). `SEARCHABLE_CONNECT=own` insists on your app (sign-in stays off until it is finished), `SEARCHABLE_CONNECT=default` always uses Searchable's app and never reads your own app's values, and `SEARCHABLE_CONNECT=off` turns sign-in off for the Acme sample only.

The redirect URI is `http://localhost:52289/api/one/callback`. The server stays on 52289, and the redirect never changes (Searchable's own app knows only that one).

Sign in with One, connect your tools in the three-step consent, and indexing starts. Embeddings, Jev and the AI run on your grant too. Connect an embeddings provider (OpenAI, Gemini, Cohere or Mistral), TypeSafe and Anthropic in One and grant them to Searchable. Without an embeddings grant it runs keyword-only and Settings says so. Without TypeSafe, lanes come from rules.

### 4. Update your fork

When a new version of Searchable ships, run this inside the fork's folder.

```sh
npm create forkable@latest update
```

Commit your own changes first. The update is a git merge. What only the new version changed comes in, what only you changed stays, and a file you both changed shows up as a normal git conflict to resolve (or undo with `git merge --abort`). `.env`, your data and `local/profile.md` are never touched. Add `--dry-run` to see the changed files first.

What changed in each release, and whether you need to run `pnpm connect` again after it, is in [CHANGELOG.md](CHANGELOG.md).

## Use it from your AI app

**From a clean computer, on the sample, with no clicks.** Paste this into Claude Code, Codex or any coding agent.

```
Set up Searchable for me on its Acme sample. Run: npm create forkable@latest searchable -- --json --yes
Then in the searchable folder start the server in the background: SEARCHABLE_NO_OPEN=1 pnpm dev:server
Wait until curl -sf http://localhost:52289/api/health answers (a few seconds), then add Searchable to yourself:
pnpm searchable install <claude-code | codex | cursor | claude-desktop> --sample
Then tell me to open a new session, run sh ls /sources, and try "Where are we with Globex?".
```

`--sample` signs the agent in to the Acme sample (made-up data) with no browser. Your own account comes later, from Searchable itself.

**From the app.** Open Searchable, then Agents in the sidebar (the screen is "Use Searchable in your AI app"; <kbd>⌘</kbd> <kbd>K</kbd> finds it too). Each AI app on your computer (Claude Code, Codex, Cursor, Claude Desktop) has a Connect button. It adds Searchable to the app's own settings, keeps a backup of the old file, signs the app in, and then checks it the way the app will. Claude Code and Codex are asked with their own `mcp get`. Cursor and Claude Desktop have their settings file read back and the entry started with a desktop app's PATH. The card says Connected only when that check passes. If the agent already has something called search, Searchable leaves it alone and adds itself as search-local. From the Searchable folder, `pnpm searchable install <agent>` does the same.

Searchable also serves `/start.md` (setup steps for an agent that is already pointed at a running Searchable, "Set up Searchable for me with http://localhost:52289/start.md"), the usage skill at `/skill.md` (Connect installs it for Claude Code) and `/llms.txt`. No token ever goes into an agent's config. The sign-in stays in Searchable's own folder.

### MCP

Searchable serves MCP at `http://localhost:52289/mcp`. Agents added from the Agents screen run the stdio bridge `cli/bin/searchable-mcp`, which finds Node 22 or newer each time it starts. An agent sees two read-only tools.

- **`sh`** is a small shell over the index. One command per call, plain-text answers that start with when they were true (As of) and how current each source is, short rows with ids, and the exact command for the next part of a long answer.
- **`ask`** writes one cited answer from the person's items only.

| `sh` command | What it answers |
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

<details>
<summary><b>Classic tools, prompts, rate limits and adding it by hand</b></summary>

<br>

The nine older tools (`search`, `fetch`, `get_entity`, `timeline`, `changes`, `calendar`, `list_sources`, `review_matches`, `ask`) still answer when called by name. Set `SEARCHABLE_MCP_TOOLS=classic` to list them again.

Prompts `brief`, `catch_up` and `meeting_prep`, and resources `search://sources` and `search://entity/{name}`, are there for apps that list them. Each app may make 600 calls a minute. Past that it is told how long to wait.

To add it by hand instead of from the Agents page:

```sh
claude mcp add --scope user --transport http search http://localhost:52289/mcp
```

In Claude Code, run `/mcp`, pick search and choose Authenticate. Windows is not verified.

The REST API at `/api/v1` uses the same OAuth server and is described at `/api/openapi.json`. A token searches the text exactly as sent. Add `understand=1` to read sentences the way the web app does.

</details>

## CLI

Run it from the Searchable folder with `pnpm searchable` (`pnpm searchable --help` lists everything). The old name `search` still works.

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

<details>
<summary><b>Sign-in, tokens and exit codes</b></summary>

<br>

`searchable login` uses OAuth with PKCE against your own Searchable server, and the token is stored in `~/.searchable/cli-token.json` (mode 0600). One sign-in works for the REST API and for `searchable mcp`. An agent's own sign-in works only on MCP. Every process shares the token file and refreshes under a lock, and an agent's sign-in ends when you sign out or switch accounts in the app.

| Exit code | Meaning |
|---|---|
| 0 | ok |
| 1 | error |
| 2 | usage |
| 3 | not signed in |
| 4 | server not running |

</details>

## Your data and what leaves this computer

The index lives only in your Postgres (`~/.searchable`, or the database you set). **Searchable has no telemetry.** To rank by meaning, sort by priority and answer questions, it sends text out, always on the signed-in person's own access.

| Who | What they see |
|---|---|
| **One** | Passes every call below and sees each request and answer |
| **Your tools**, through One | Read requests only |
| **The embedding model** you connected (OpenAI by default) | The text of each new or changed item, and your search words. Without one, Searchable matches words only |
| **Jev (TypeSafe)**, through One | An item's title, source, date and up to 2,000 characters of its text to sort it by priority; your search words and a short excerpt of the top results to rank them; two names and emails to check whether they are one person |
| **The AI that answers** | Your question and the results it answers from, to Claude Code or Codex on this computer (which send them to Anthropic or OpenAI under your own account), or to Claude through One |
| **AI apps you connect** (Claude Code, Codex, Cursor, Claude Desktop) | The results they ask for |
| **Your browser** | Loads app logos from assets.withone.ai and avatar pictures from the addresses your tools gave |

The full list, with when each happens and how to turn it off, is in [docs/privacy.md](docs/privacy.md). Every call through One shows in Settings, Access, Activity.

<details>
<summary><b>Back up, move or delete it</b></summary>

<br>

- **Where it is.** `~/.searchable` (or `SEARCHABLE_HOME`). `db/` is the database, `connect.env` the app's Connect setup when there is no Keychain, `agents/` the sign-ins of AI apps you connected. An existing `~/.search` from before the rename moves to `~/.searchable` once, on the first start when nothing is using it. AI apps connected before keep working.
- **Export.** Settings, Database, Your data, Export; or `pnpm searchable export [file]`. One `.jsonl.gz` file with every table (items, sources, people, chats, settings; `--no-vectors` leaves the meaning data out, and Searchable reads it again after an import). It holds your mail and messages in plain text. Keep it private.
- **Restore or move.** Point `SEARCHABLE_HOME` at a new, empty folder and run `pnpm searchable import <file>`, then start Searchable there. Import refuses a folder that already holds data.
- **Delete everything.** Settings, Database, Your data, Delete everything (type the words to confirm). Updates stop, every table is emptied, AI app sign-ins and the CLI token are removed, and you are signed out. Your accounts stay connected in One. Remove them there to end access. Removing one source also removes the people and companies only it knew, the addresses it taught and the cached meaning data of its text.
- **A newer Postgres.** Searchable ships Postgres 18 (embedded-postgres, whose releases are all labelled beta on npm; the version is pinned exactly). If an update ever moves to another Postgres major, Searchable refuses the old folder with a plain message. Export with the old version first, or move the folder aside and let Searchable read everything again from your tools.

</details>

## Database and configuration

Everything lives in Postgres through Drizzle: sources, raw records, items, chunks, vectors, entities, chat and the ledger. Migrations run on every start.

| Engine | How | Notes |
|---|---|---|
| **Embedded Postgres** (default) | Nothing to set | Postgres 18 with its data in `~/.searchable/db` on port 55441 (or the first free port after it). pgvector 0.8.7 ships prebuilt for macOS (universal) and Linux (x64, arm64) in `packages/pgvector`. On any other platform Searchable runs keyword-only and says so |
| **Your own Postgres** | `SEARCHABLE_DATABASE_URL` in `.env` | Uses `vector` if the extension is there or can be created, and keyword-only search if not |
| **Supabase** | `SEARCHABLE_DATABASE_URL` | Use the session pooler or the direct connection (port 5432). The transaction pooler on 6543 gets refused at boot, since Searchable needs session settings. Searchable creates pgvector in the `extensions` schema and puts that on its search path |
| **PGlite** (optional) | `SEARCHABLE_DB=pglite` | [PGlite](https://pglite.dev) is Postgres compiled to WASM, inside the Searchable process. No Postgres program is started, and search by meaning works the same (pgvector 0.8.7 ships with it). Not together with `SEARCHABLE_DATABASE_URL`. See below |

**PGlite in detail.** Its data lives in `~/.searchable/pglite`. One program can have that folder open at a time. With Searchable running, `pnpm searchable export` and `import` ask you to stop it first (the app's own Export still works). It keeps its own data. Switching engine does not move anything, an export from one and an import into the other does. What differs is in [docs/PGLITE.md](docs/PGLITE.md).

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

| Port | What |
| --- | --- |
| 5680 | the UI in `pnpm dev` |
| 52289 | the server, REST API, OAuth and MCP |
| 55441 | embedded Postgres |
| 5690 | the landing page in `site/` |

## Add a source

A source is a profile: JSON that says which One action lists the records, how paging and incremental sync work, and how a record becomes a result. A pack is the set of profiles for one platform, in `profiles/<platform>/pack.json`.

- **In the app.** Settings, Sources, Add a source (the New profile flow in code) proposes a profile for any platform in One's catalog. You check it, and it indexes.
- **As a built-in.** Follow `.claude/skills/add-search-profile/SKILL.md`. A coding agent can run it from start to finish, and the pack ships with fixtures and a test.
- **To share one.** Export it from a source's page or with `searchable profiles export`. Import a file or an https URL with `searchable profiles import`.

The format, the strategies and how to contribute are in [docs/profiles.md](docs/profiles.md).

## Project layout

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
site/              the landing page
```

## Help, issues and security

- **Questions and bugs.** Open an issue at [withoneai/forkable](https://github.com/withoneai/forkable/issues). Say it is about Searchable, and paste what `pnpm start` prints.
- **Security problems.** Do not open a public issue. See [SECURITY.md](SECURITY.md).
- **Never paste** a client secret, Connect key, token or `.env` into an issue.
- **Platforms One connects to.** https://withone.ai/llms.txt

## License

Free and open source under the [MIT License](LICENSE). Third-party software it ships with is listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

<br>

<p align="center">
  <a href="https://withone.ai">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="docs/images/one-lockup-dark.svg">
      <img alt="One" src="docs/images/one-lockup-light.svg" height="28">
    </picture>
  </a>
  <br>
  <sub>Searchable is part of Forkable, made by <a href="https://withone.ai">One</a>. Secured by One.</sub>
</p>
