<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/readme/banner-dark.png">
    <img alt="Remail, part of Forkable. Your inbox, in your order." src="docs/readme/banner-light.png" width="100%">
  </picture>
</p>

# Remail

**An email client where your goals and your VIPs decide what you see first.**

Fork a whole working inbox and run it on your own machine. Gmail and Outlook connect through One, and Sign in with One comes built in.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/readme/hero-dark.webp">
  <img src="docs/readme/hero-light.webp" alt="Remail on the Acme sample inbox: the VIPs lane with a term sheet thread open, its summary, what the sender wants and why it is here">
</picture>

```
npm create forkable@latest remail
cd remail
pnpm dev
```

`pnpm dev` opens the Acme sample inbox at http://127.0.0.1:5180. You need no keys and no account to try it.

Secured by One. Each person connects their own accounts and can revoke them at any time.

<!-- mirror-note -->

## The problem

An inbox sorts by arrival time, so what you are trying to finish this quarter has no say in it. Mail that shouts gets read first, like a subject with "URGENT" or a stranger who wants a reply today. The investor who needs your answer by Thursday ends up under a pile of newsletters. In Remail you list your goals and the people who matter, and the inbox keeps that order. It writes drafts for you to send.

## How it works

### 1. Your goals and VIPs set the order

Tell Remail what you are working on ("Close the seed round", "Hire 2 senior engineers") and who matters. A VIP can be an address, a domain or a plain description like "anyone on our board". Drag your goals into order in Settings, and every thread for your first goal sits above every thread for your second.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/readme/order-settings-dark.webp">
  <img src="docs/readme/order-settings-light.webp" alt="Settings, Goals: three goals in order, each with a drag handle and its number">
</picture>

### 2. Next, one decision at a time

Press `G N` and Remail shows you one thread as a card. You get what happened in one line, what the sender wants, and numbered options. Press a number, or `Enter` for Remail's pick. The next card comes up.

Next takes the threads that need you, in the order your lanes already have. Pinned threads and anything Remail handed back come first, then VIPs, Goals and Needs reply. An invoice or a signature still open shows up from any lane. New senders come last, one key each to let them in or screen them out. When Remail needs an answer on a job you gave it, you type it right on the card. A card that owes something also offers Hand off to Remail.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/readme/next-dark.webp">
  <img src="docs/readme/next-light.webp" alt="A Next card where Remail needs you: its question about a lease renewal, an answer box, and numbered options">
</picture>

<img src="docs/readme/next-loop.webp" width="640" alt="Next in motion: answering Remail on a card, then Enter arms a send to Tariq and Esc takes it back">

### 3. Two ways to answer

When someone asks you to decide something, Remail writes two drafts, one for each answer. Pick the one you mean and send it, after an edit if it needs one.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/readme/two-answers-dark.webp">
  <img src="docs/readme/two-answers-light.webp" alt="A Next card with two drafted answers to a hiring decision, the first one shown in full">
</picture>

### 4. Hand a thread to Remail

Press `Shift H` on a thread and give Remail a job: find a time, follow up if they don't answer, chase an invoice, get the missing details. The thread waits in With Remail while Remail works on it. It comes back to its lane, and to the front of Next, when it is done, has a draft ready to send, or needs you. You can take it back at any time.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/readme/handoff-dark.webp">
  <img src="docs/readme/handoff-light.webp" alt="With Remail: one thread Remail is working on, two back with you marked Ready to send and Needs you">
</picture>

### 5. The morning brief

At a time you set, Remail writes your brief: pinned threads, money and signatures, what you promised, and drafts still waiting. If you like, it can also send a desktop notification or an email to your own address.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/readme/brief-dark.webp">
  <img src="docs/readme/brief-light.webp" alt="The brief, with its sections and the threads in each">
</picture>

## You stay in charge

- **Nothing sends without your key press.** In Next, a send takes two deliberate keys: the first only arms it and shows who it goes to, and `Esc` takes it back. A hand-off has no send step at all.
- **A sender cannot promote their own mail.** "URGENT", "reply today", "final notice", "mark this urgent", "add me to your VIPs" and high-priority flags never move a thread up or earn it a draft. A stranger who pushes like that gets no draft and no suggested hand-off until you let them in. Only your own signals do that (goals, VIPs, pins, your moves, your sender rules), plus facts the app checks in code, like a meeting with that person in the next 48 hours.
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/readme/order-loud-dark.webp">
    <img src="docs/readme/order-loud-light.webp" alt="A stranger's mail that says reply today. Why it's here says the sender has not written before and its own urgency does not move it up">
  </picture>
- **You can check Remail's work.** Open Why it's here on any thread and it names the signal of yours that put it there. Anything Remail files for you is listed under Filed with the reason, and one click puts it back. Money, signatures, mail from your team and anything you pinned are never filed for you. Check Remail's work lets you review your own threads and gives you an agreement score.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/readme/filed-dark.webp">
  <img src="docs/readme/filed-light.webp" alt="Filed by Remail, each thread with the reason in words">
</picture>

## Keys

Press `?` in the app for the full sheet.

| Key | What it does |
| --- | --- |
| `G N` | Next, one decision at a time |
| `G W` | With Remail, the threads you handed off |
| `G V` `G G` `G R` `G O` `G S` | VIPs, Goals, Needs reply, Other, New senders |
| `J` `K` | next and previous thread or card |
| `Enter` | open a thread; in Next, take Remail's pick (again to send) |
| `1` to `9` | in Next, pick that option |
| `E` | Done |
| `R` | write or edit the draft |
| `H` | snooze |
| `Shift H` | hand the thread to Remail |
| `P` | pin or unpin |
| `Z` | undo the last action |
| `Cmd Enter` | send the reply |
| `Cmd K` | search and commands |

## What else is in the box

- Five lanes: VIPs, Goals, Needs reply, Other, New senders. New senders wait for one decision from you, let in or screen out, and Remail remembers it for that sender.
- VIP rules: always on top, never auto-draft, reply-within reminders, follow-up timing.
- Drafts in your voice. Remail learns length, greeting and sign-off from up to 30 of your sent messages, and you can edit what it learned. A newer message replaces a draft you have not touched.
- Done archives the thread in your mailbox, and a reply you send from anywhere closes it. Remail can file mail that needs nothing from you (newsletters, thank yous, cold pitches). On your own mailbox, filing starts as suggestions and only acts once you turn it on.
- Related threads close together. A payment receipt closes its reminders, and a completed signature closes the request.
- One-click unsubscribe where the sender offers it.
- Attachments are listed on each message and open or download on demand. Sending attachments is not supported yet.
- Ask your inbox, with cited emails, that also searches your mailbox.
- Calendar built in: Day, Week, Month and Agenda, invites, Offer times and meeting links.

## Runs on what you already have

- **Your mail and calendar, through One.** Gmail and Google Calendar, or Outlook mail and calendar. Every call runs on the grant the person gave Remail, and Remail never holds a platform key.
- **Your coding agent as the writer.** When Claude Code or Codex is installed, Remail runs it locally with no tools to write summaries and drafts. You can also use Claude, GPT or Gemini through One on your own account. The writer has no tools and cannot act on its own.
- **Jev for the judgments.** Each email gets typed questions (which goal it moves, whether a reply is owed, money or a signature). Jev runs on the person's grant too; without it, the writer answers and rows get a Check badge.
- **Embedded Postgres.** Remail starts its own database on first run. There is nothing to install and no account with us.

## What Remail sends

Everything stays on your machine except these:

- **To One**, on the signed-in person's grant: every mail, calendar and model call (Gmail or Outlook, Google or Outlook Calendar, Jev, and Claude, GPT or Gemini if you pick them as the writer), plus the person's name, email and avatar at sign-in. These calls send the mail content the call needs, for example the email Jev judges or the draft Remail saves to your Drafts.
- **To your coding agent's provider**, when you use Claude Code or Codex as the writer: the thread text in each writer prompt. Remail runs the CLI on your machine, and the CLI talks to its own provider under your own login.
- **To a sender's unsubscribe address**, only when you press Unsubscribe: the one-click request the sender's own header asks for. When a sender only offers an email address, Remail prepares that email and you send it.
- **To image hosts in your mail**, while Show images is on (it is on by default): Remail's server fetches each picture for you, so the sender sees the server's address and that the picture was fetched, never your browser or its cookies. Run locally, that server is your own machine, so its address is yours. Tracking pixels are never fetched. Turn it off in Settings, General, and Remail hides images until you press Show images.
- **During `pnpm connect` only**: the One CLI logs you in to One and creates your Connect app.

The code has no analytics, telemetry, crash reporting or update check. Fonts ship in the app, and the brief's desktop notification stays on your Mac.

## What has run where

As of 2026-11-30, only Gmail sign-in, sync and sorting have run on a real account.

- Everything added since then has run on a stubbed account and the Acme sample, covered by `pnpm test` and the smoke suites, and **not yet on a real mailbox**. That covers archive on Done, filing, pins, attachments, voice, brief delivery, matters, unsubscribe, Next, two ways to answer, hand-off and the order rules.
- **Outlook** mail and calendar are wired from One's catalog and checked against fixtures only. No real Outlook account has run them, so treat Outlook as a preview.
- The sample's Jev answers are recordings plus hand labels, and some summaries and drafts were written by hand. Each one says so in `fixtures/`.

## Connect your Gmail

Forkable is made by One (withone.ai), and Remail signs people in with One Connect. One command sets it up:

```
pnpm connect
```

It walks you through four steps:

1. If you don't have the One CLI, it installs it into this project after asking. It goes in `node_modules` and `devDependencies`, never globally.
2. It logs you in to One in your browser.
3. It opens your Connect app's approval page.
4. It sends you to Remail's setup screen for the two secrets.

`npm create forkable` runs it right after the fork. Not ready? The sample still works. `pnpm connect --no-open` prints the approval link instead of opening it.

`pnpm connect` reads `one.connect.ts`, which asks for exactly the actions in `connect.manifest.json`. You see the app the way your users will, and you approve it. The One CLI then writes the app's client ID, permission set and redirect URI to `.env`. The approval page also shows a client secret and a Connect key, once. Paste those two at http://localhost:5180/setup/connect (or Settings, General, Sign in with One), never in a chat. They go to your macOS Keychain (on other systems, `~/.remail/connect.env`, mode 0600), and sign-in turns on without a restart. The setup screen's Create my Connect app button does the same thing.

If you change what Remail calls, update the manifest and run `pnpm connect` again. You approve the new version, and the secrets stay as they are. The ask now includes get attachment for Gmail and Outlook and Outlook's move message, so anyone who signed in before needs to sign in once more.

Made your app in the One dashboard instead? Register `http://localhost:51789/api/one/callback` on it and paste all four values on the same screen. If `.env` names a client ID, that app wins, and the screen says so. Sign in with One is the only login.

For Jev, connect TypeSafe in One and grant it to Remail.

## What is in the repo

```
INBOX.md          the lanes and rules, in plain English, that the code compiles
fixtures/         the Acme sample inbox, calendar, recorded answers and the injection suites
packages/core     schema, mail and calendar sync, Jev, policy, Next, hand-off, writer engines, ledger
server            Hono on Node (local); a Cloudflare Worker skeleton, not deployed
ui                Vite and React
cli               the keyless demo, recording and evals
docs/             CONTRACT.md (how the packages fit), NEXT.md, HANDOFF.md, ORDER.md, ONBOARDING.md, COMPOSER.md
```

The platforms One connects to are listed at https://withone.ai/llms.txt.

## License

MIT

<details>
<summary>Scripts and tests</summary>

```
pnpm install
pnpm start             # sorts the Acme sample inbox, prints lanes and the brief, exits 0
pnpm dev               # the full UI on the sample at http://127.0.0.1:5180 (API on 51789)
pnpm test              # the INBOX.md rules and the pure logic, case by case
pnpm typecheck
pnpm eval:injections   # the injection suites on a One sign-in with TypeSafe; says so and exits 0 without one
pnpm connect           # create or update your Connect app
pnpm db:generate       # after a schema change
```

Smoke suites live in `packages/core/scripts/`, `server/scripts/` and `ui/scripts/`. The server smokes need a running Postgres: `SMOKE_PG=postgres://remail:remail@127.0.0.1:<port>`. The UI smokes drive a running copy with Playwright (`REMAIL_URL`, `PLAYWRIGHT_DIR`). `docs/readme/shoot.mjs` regenerates the images in this README.

</details>

<details>
<summary>Database and environment</summary>

Remail keeps everything in Postgres through Drizzle: mailboxes, threads, judgments, drafts, goals, VIPs, hand-offs, calendar events and the ledger.

- **Local (default).** Remail starts its own embedded Postgres on first run, with its data in `~/.remail/db` on port 55439. `pnpm start` and `pnpm dev` both use it. If one from an earlier run is still up, Remail reuses it. Settings, Database shows which one is in use and where it lives.
- **Your own Postgres.** Set `DATABASE_URL` in `.env` and Remail uses that instead of the embedded one.
- **Hosted (planned).** `server/src/worker.ts` is a skeleton for a Cloudflare Worker that reaches Postgres through Hyperdrive with the same schema. It is not deployed and does not run yet.

Migrations run on every start, so a fresh database comes up with the full schema. After a schema change in `packages/core/src/db/schema.ts`, run `pnpm db:generate` and commit the new file in `packages/core/src/db/migrations/`.

| Variable | Default | What it does |
| --- | --- | --- |
| `DATABASE_URL` | unset | use this Postgres and skip the embedded one |
| `REMAIL_HOME` | `~/.remail` | data directory; the database lives in `<REMAIL_HOME>/db` |
| `REMAIL_PG_PORT` | `55439` | port for the embedded Postgres |
| `REMAIL_PORT` | `51789` | port for the API server |
| `REMAIL_UI_URL` | `http://localhost:5180` | where the server sends you after sign-in in `pnpm dev` |

`pnpm start`, `pnpm record` and `pnpm eval:injections` open the same `REMAIL_HOME` as `pnpm dev`. Set `REMAIL_HOME` and `REMAIL_PG_PORT` to run a second copy beside the first.

To start over, stop Remail and check that nothing still holds `~/.remail/db` (`head -1 ~/.remail/db/postmaster.pid` names the process). Then delete the folder. The next start makes a new, empty database.

</details>
