<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/banner-dark.png">
    <img alt="Scout, part of Forkable. Every company that fits, and who to email." src="docs/images/banner-light.png" width="100%">
  </picture>
</p>

<p align="center">
  <a href="https://scout.forkable.dev"><b>Website</b></a>
  &nbsp;·&nbsp;
  <a href="#quickstart"><b>Quickstart</b></a>
  &nbsp;·&nbsp;
  <a href="#use-it-from-your-ai-app"><b>MCP</b></a>
  &nbsp;·&nbsp;
  <a href="#two-ways-to-sign-in"><b>Your own Connect app</b></a>
  &nbsp;·&nbsp;
  <a href="CHANGELOG.md"><b>Changelog</b></a>
</p>

<p align="center">
  <a href="LICENSE"><img alt="MIT license" src="https://img.shields.io/badge/license-MIT-9be3bf?style=flat-square&labelColor=0b0c0a"></a>
  <img alt="Node 22.12 or later" src="https://img.shields.io/badge/node-22.12%2B-9be3bf?style=flat-square&labelColor=0b0c0a">
  <img alt="Postgres, embedded" src="https://img.shields.io/badge/postgres-embedded-9be3bf?style=flat-square&labelColor=0b0c0a">
  <img alt="MCP server" src="https://img.shields.io/badge/MCP-ready-9be3bf?style=flat-square&labelColor=0b0c0a">
  <img alt="No telemetry" src="https://img.shields.io/badge/telemetry-none-9be3bf?style=flat-square&labelColor=0b0c0a">
</p>

**Every company that fits, and who to email at each.** Describe who you sell to in one sentence. Scout finds companies that fit, reads their sites and checks each one against your rules with a quote and a link, then finds the person who owns the problem with an email checked twice. It drafts the first email for you to send from Gmail and pushes the leads you keep to HubSpot or Attio. Every call runs on your own accounts through One, your own Claude Code, Codex or Gemini does the reading, and your leads stay on your computer.

Fork it and run a lead business of your own.

> [!NOTE]
> This repo is a mirror of the `scout` template in
> [withoneai/forkable](https://github.com/withoneai/forkable/tree/main/create-forkable/templates/scout).
> It exists so `gh repo create --template` and builder imports can start from
> a whole repo. It is rewritten on every sync, so send changes to the
> source, not here.

The preferred way to start is the Forkable CLI. It names your fork, fills in
`local/profile.md` with who it is for and where, and starts a fresh git history:

```
npm create forkable@latest scout
```

Starting from this repo instead:

```
pnpm install
pnpm start
```

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/companies-dark.png">
    <img alt="A hunt for AI assistants that people text: 18 of 25 real companies passed, each with what they sell, stage, raised, HQ and a check for every rule" src="docs/images/companies-light.png" width="100%">
  </picture>
</p>

## Try it in a minute

No account and no keys. Postgres comes with it.

```sh
npm create forkable@latest scout   # or clone this repo
cd scout && pnpm install
pnpm start                         # opens a finished sample hunt at http://localhost:52399
```

You get the whole app on a finished hunt of real companies, researched on 9 December 2026: 25 AI assistants that people text, judged against three rules, every pass with the quote and the page it came from, and a Playbook. Its 21 people are founders and product leads named, with their titles, on their company's site or in its launch or press coverage. It holds no personal contact data: no emails or phones, and no invented people, drafts or replies. Nothing leaves your computer and the sample's home folder is deleted when you stop it. Already running Scout? Press **See a sample hunt first** on the start screen.

## What it does

<table>
  <tr>
    <td width="50%" valign="top">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/images/company-dark.png">
        <img alt="Lindy open in the side panel: stage, raised, HQ, team size, your Strong fit rating and a quote with a link for each column" src="docs/images/company-light.png">
      </picture>
      <h3>Every company, researched and checked</h3>
      <p>Exa finds companies that match your sentence, Firecrawl reads their sites, and your AI checks each of your rules. Every pass comes with the exact words from their site and the page they are on, so you can check it in ten seconds.</p>
    </td>
    <td width="50%" valign="top">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/images/people-dark.png">
        <img alt="People in the sample: 21 founders and product leads at 14 of the companies, each named with their title on their company's site or in its launch or press coverage, with no contact details" src="docs/images/people-light.png">
      </picture>
      <h3>The person who owns the problem</h3>
      <p>Press <b>Find people</b> and Scout looks up the right titles with Apollo or Hunter, then checks every email with ZeroBounce. Each one says Verified twice, Verified or May bounce. Turn on phones for a hunt and Apollo adds them.</p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>A first email worth opening</h3>
      <p>Scout writes the first email from your pitch and what it read on their site, and shows the quotes it used. Change it, ask for it shorter or warmer, then Send from your Gmail or save it to your Gmail drafts. Replies come back to the same thread.</p>
    </td>
    <td width="50%" valign="top">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/images/playbook-dark.png">
        <img alt="The Playbook: two fit rules, one learned from two Strong ratings, and one writing rule, all in plain words" src="docs/images/playbook-light.png">
      </picture>
      <h3>It learns your taste</h3>
      <p>Rate a few companies and Scout writes the fit rules for you. Change a draft and it asks whether to write that way every time. The email that got a reply becomes the model for the next ones. All of it is in plain words you can edit.</p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/images/pipeline-dark.png">
        <img alt="The Pipeline: Lindy, Martin, Pally, Howie and Catch kept, the rest new, with Contacted, Replied and Meeting still empty" src="docs/images/pipeline-light.png">
      </picture>
      <h3>A pipeline that moves itself</h3>
      <p>Sending an email moves a company to Contacted and a reply moves it to Replied. Push the ones you keep to HubSpot or Attio with a note, filling only empty fields unless you say otherwise.</p>
    </td>
    <td width="50%" valign="top">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/images/get-ready-dark.png">
        <img alt="Get ready: signed in with One, the apps each step needs with their free plans, and the AI found on this computer" src="docs/images/get-ready-light.png">
      </picture>
      <h3>Ready in three steps</h3>
      <p>After you sign in, Get ready shows which app does each step, what its free plan gives you and what is still missing, then hands you the box for your first hunt.</p>
    </td>
  </tr>
</table>

And under the hood:

- **Proof, not a score.** Fit is a number you can open: the rules it passed, the quotes behind them and the ratings that moved it.
- **Your own columns.** Add a column as one question ("Do they offer a free trial?") and Scout fills it for every company from the pages it already read, reading one more page only when it has to.
- **Ask.** <kbd>⌘</kbd> <kbd>J</kbd> opens a chat about the hunt that links every company it mentions and proposes changes as cards you approve.
- **Competitors stay out.** Mark one and it never shows as a lead again, in any hunt.
- **Four ways in.** The web app, a CLI, an MCP server for your AI apps, and the database is plain Postgres.

<sub>Screenshots show the built-in sample hunt: real companies as Scout read their public sites on 9 December 2026, with no personal contact data. The seller in it, Acme Inc, and the Get ready account are made up.</sub>

## Built-in apps

Scout asks for these eight and nothing else. You connect your own accounts in One.

<table>
  <tr>
    <td align="center" width="12%"><img src="https://assets.withone.ai/connectors/exa.svg" width="24" height="24" alt=""><br><sub>Exa</sub><br><sub>finds companies</sub></td>
    <td align="center" width="12%"><img src="https://assets.withone.ai/connectors/firecrawl.svg" width="24" height="24" alt=""><br><sub>Firecrawl</sub><br><sub>reads their sites</sub></td>
    <td align="center" width="12%"><img src="https://assets.withone.ai/connectors/apollo.svg" width="24" height="24" alt=""><br><sub>Apollo</sub><br><sub>people, phones</sub></td>
    <td align="center" width="12%"><img src="https://assets.withone.ai/connectors/hunter.svg" width="24" height="24" alt=""><br><sub>Hunter</sub><br><sub>people, checks</sub></td>
    <td align="center" width="12%"><img src="https://assets.withone.ai/connectors/zero-bounce.svg" width="24" height="24" alt=""><br><sub>ZeroBounce</sub><br><sub>checks emails</sub></td>
    <td align="center" width="12%"><img src="https://assets.withone.ai/connectors/gmail.svg" width="24" height="24" alt=""><br><sub>Gmail</sub><br><sub>sends on click</sub></td>
    <td align="center" width="12%"><img src="https://assets.withone.ai/connectors/hubspot.svg" width="24" height="24" alt=""><br><sub>HubSpot</sub><br><sub>push on click</sub></td>
    <td align="center" width="12%"><img src="https://assets.withone.ai/connectors/attio.svg" width="24" height="24" alt=""><br><sub>Attio</sub><br><sub>push on click</sub></td>
  </tr>
</table>

The five research apps are asked for read only. Gmail, HubSpot and Attio may write, and Scout writes only when you press Send or Push. Free plans are enough to start: Exa gives $10 of credit, Firecrawl 1,000 pages a month, ZeroBounce 100 checks a month, and Apollo's people search costs no credits.

## How it works

```mermaid
flowchart LR
  you["Your sentence<br/>who you sell to"]
  find["Find<br/>Exa, Firecrawl"]
  read["Read and judge<br/>Firecrawl + your AI"]
  people["People and emails<br/>Apollo, Hunter, ZeroBounce"]
  act["Draft, send, push<br/>Gmail, HubSpot, Attio"]
  db[("~/.scout<br/>your Postgres")]
  you --> find --> read --> people --> act
  read --> db
  people --> db
```

| Step | Uses the first connected app of | What it does |
|---|---|---|
| Find companies | Exa, Firecrawl | Searches by meaning; Exa adds HQ, size and funding |
| Read their sites | Firecrawl | The home page, the page the hunt cares about most and the footer for LinkedIn |
| Judge | your Claude Code, Codex or Gemini, with every tool turned off | Checks each rule and your columns, each with an exact quote and the page URL |
| Find people and emails | Apollo, Hunter | Only when you press **Find people** |
| Check emails | ZeroBounce, Hunter | Every email the source did not already verify |
| Send and push | Gmail, HubSpot, Attio | Only when you press **Send** or **Push** |

If an app refuses for a lasting reason (no API on your plan, out of credits, outside your grant), Scout sets it aside for the run and uses the next one. Every call is on the **Logs** screen.

## Quickstart

### Requirements

- **Node** 22.12 or later. `pnpm connect` (your own Connect app, step 3) needs the One CLI's range: 22.23.4 or later on Node 22, 24.22.1 or later on Node 24, or 26.12.1 or later. It checks before it starts.
- **pnpm 10.**
- **One AI on this computer, signed in:** Claude Code (`claude`), Codex (`codex login`) or Gemini CLI (`gemini`). It reads the sites and judges fit on your own plan.
- Nothing else. Postgres comes with it, in `~/.scout`.

Scout runs on macOS and Linux. Windows is untested; secrets go to a 0600 file instead of a keychain.

### 1. Get the code

```sh
npm create forkable@latest scout
```

Or start from this repo (Use this template, or a clone):

```sh
git clone https://github.com/withoneai/forkable-scout my-scout && cd my-scout
pnpm install
```

Then fill in `{{FOR}}` and `{{IN}}` in `local/profile.md`.

### 2. Try it with no keys

```sh
pnpm start   # the sample hunt at http://localhost:52399, in a throwaway home, deleted on exit
```

### 3. Sign in and connect your apps

```sh
pnpm dev     # server on :52390, the app on http://localhost:5690
```

Open http://localhost:5690 and press **Continue with One**. That is all: sign-in works as soon as you fork, on the Scout Connect app run by the One team. On One's page you connect your Exa, Firecrawl, Apollo, Hunter and ZeroBounce (and Gmail, HubSpot or Attio if you want to send and push), pick what Scout may use, and come back to **Get ready**. Your first hunt is one sentence away.

Running Scout for a team or a product of your own? Make your own Connect app with `pnpm connect`. See [Two ways to sign in](#two-ways-to-sign-in).

### 4. Update your fork

```sh
npm create forkable@latest update
```

Commit your own changes first. The update is a git merge: what only the new version changed comes in, what only you changed stays, and a file you both changed shows up as a normal git conflict. `.env`, `local/profile.md` and your data are never touched. What changed in each release, and whether to run `pnpm connect` again, is in [CHANGELOG.md](CHANGELOG.md).

## Two ways to sign in

| | Continue with One (default) | Your own Connect app |
|---|---|---|
| For | Anyone who wants leads today | A team or product built on Scout |
| Set up | Nothing | `pnpm connect`, then paste two secrets at `/setup/connect` |
| Whose app people grant | The Scout app run by the One team | Yours, with your name on One's consent screen |
| How calls are made | Each person's own access token, straight from this computer to One | Your Connect key plus each person's `cu_` id |

**Continue with One** is token mode. Scout starts a PKCE sign-in with the Scout app's public client id (in `connect-broker/public.json`). Only the two token requests, the first exchange and the hourly refresh, go through a small broker at `scout.one.new` (`connect-broker/`), which adds the app's secret and stores nothing. The tokens are sealed on this computer, and every call goes straight from here to api.withone.ai on that person's own grant.

**Your own Connect app** takes four steps:

1. **One CLI.** `pnpm connect` checks for the One CLI and, if this project does not have it, asks and installs it into the project. Nothing global.
2. **Log in.** It logs you in to One in your browser.
3. **Approve.** It opens the approval page for the app in `one.connect.ts` (the eight apps above, nothing else). Press Approve. The CLI writes the app's ids to `.env`.
4. **Paste the secrets.** The approval page shows a client secret and a Connect key once. With `pnpm dev` running, paste them at http://localhost:5690/setup/connect. They go into your macOS Keychain (elsewhere, a 0600 file in `~/.scout`) and sign-in switches to your app without a restart. Keep them out of `.env`, git and chat.

`pnpm connect --no-open` prints the approval link instead of opening it. Run it again whenever `one.connect.ts` changes and it updates the same app.

Once your app's values are complete Scout uses it automatically. `SCOUT_CONNECT=own` insists on your app, `SCOUT_CONNECT=default` always uses the One team's app, and `SCOUT_CONNECT=off` turns sign-in off. The redirect URI is `http://localhost:52390/api/one/callback` (also `127.0.0.1`); the One team's app knows only that port.

## Use it from your AI app

**From a clean computer, with one paste.** Paste this into Claude Code, Codex or any coding agent.

```
Set up Scout for me. Run: npm create forkable@latest scout -- --json --yes
Then in the scout folder start Scout in the background: pnpm dev
Wait until curl -sf http://localhost:52390/api/health answers (a few seconds), then tell me to open
http://localhost:5690 and press Continue with One. When I say I am signed in, add Scout to yourself:
pnpm scout install <claude-code | codex | cursor | claude-desktop>
It opens my browser once to sign the CLI in. Then tell me to open a new session and ask
"who are the best fits in my latest hunt?".
```

Scout is not on npm. You get it with `npm create forkable@latest scout` or a clone, and the CLI and MCP bridge run from that folder.

**From the app.** Open Scout, then **Agents and CLI** in the sidebar. Each AI app on your computer (Claude Code, Codex, Cursor, Claude Desktop) has a Connect button. It adds Scout to the app's own settings (Cursor and Claude Desktop keep a backup of the old file) and signs the app in. From the Scout folder, `pnpm scout install <agent>` does the same.

Then ask your AI app "who are the best fits in my latest hunt?" or "find 20 more companies like Lindy". No token ever goes into an agent's config. The sign-in stays in Scout's own folder.

### MCP

Scout serves MCP at `http://localhost:52390/mcp`. Agents added from the Agents screen run the stdio bridge `cli/bin/scout-mcp` in your Scout folder, by its full path, which finds Node 22 or newer each time it starts. Each app gets its own sign-in in `~/.scout/agents`; its config only names the command, never a token. If you move the folder, press Connect again.

| Tool | What it does |
|---|---|
| `list_hunts` | Your hunts and what each found |
| `get_hunt` | A hunt's companies, column values and people |
| `search_companies` | Companies by name, what they sell, place or column value |
| `get_company` | One company, with the quote for every rule |
| `search_people` | People across every hunt, by name, title or company |
| `ask` | Scout's chat, with sources |
| `run_hunt` | Finds more companies. The only tool that spends your app calls and AI usage |

### CLI

Run it from the Scout folder with `pnpm scout` (`pnpm scout --help` lists everything).

```
scout                                     start Scout (same as pnpm dev)
scout demo                                the sample hunt (same as pnpm start), nothing sent out
scout login                               sign the CLI in (your browser, Continue with One)
scout hunts                               your hunts, with what each found
scout hunt <id> [--all]                   companies, column values and people
scout companies [words] [--hunt <id>] [--status passed|unclear|left_out|any]
scout company <id>                        one company, with quotes and people
scout people [words] [--hunt <id>] [--with-email]
scout ask "<question>" [--hunt <id>]      Scout's chat, with sources
scout run <hunt id>                       find more companies
scout install cursor                      add Scout to an AI app (same as Connect)
scout mcp [--agent <name>]                stdio MCP bridge for apps that run local servers
scout status | logout | version
```

`scout login` uses PKCE against your own Scout server, and the token is stored in `~/.scout/cli-token.json` (mode 0600). Exit codes: 0 ok, 1 error, 2 usage, 3 not signed in, 4 Scout not running.

## Your data

Everything Scout finds lives in one Postgres database in `~/.scout/db`, started on demand with its own password in `~/.scout/pg.json`. `SCOUT_DATABASE_URL` points Scout at another one. **Your data** in Scout makes backups, exports and imports, and keeps deleted hunts in a trash you can restore from. Scout has no telemetry. Exactly what leaves this computer, and how to stop each one, is in [docs/privacy.md](docs/privacy.md).

## Project layout

| Path | What it holds |
|---|---|
| `server/` | The API, the hunt engine, the embedded Postgres, MCP and the CLI's server side |
| `server/src/engine/apps.ts` | One adapter per app, grouped by job. Adding an app is one adapter |
| `server/src/engine/prompts.ts` | The prompts your AI answers: draft a hunt, judge a company, write an email |
| `server/src/default-connect.ts` | Continue with One: token mode, sealed tokens, refresh |
| `server/src/demo.ts`, `fixtures/sample-hunt.json` | The sample hunt |
| `ui/` | The web app (Vite and React) and the landing page for scout.forkable.dev |
| `connect-broker/` | The sign-in broker on scout.one.new. Two token requests, stores nothing |
| `site/` | The Cloudflare Worker that serves scout.forkable.dev |
| `cli/` | The CLI (`pnpm scout`) and `cli/bin/scout-mcp`, the bridge AI apps run. Not published to npm |
| `one.connect.ts` | What the Connect app asks for |
| `local/profile.md` | Who this fork is for and where |
| `AGENTS.md` | Rules for coding agents working in this repo |

## Help

- Questions and bugs: [open an issue](https://github.com/withoneai/forkable-scout/issues/new). In Scout, **Send feedback** in the account menu opens one for you.
- Security: see [SECURITY.md](SECURITY.md). Never paste a secret in an issue.

## License

MIT. Made by [One](https://withone.ai) as part of [Forkable](https://forkable.dev).
