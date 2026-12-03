# Remail

## What this is
An AI email client on your own Gmail or Outlook. Your goals and VIP list
decide what you see first; Jev judges every message; an LLM writes, never
sends. Built as a Forkable business: One Connect wired up, a manifest of
every action it asks for, one runtime agent, a keyless Acme Inc demo that
exits 0. Unlike `forkable-starter`, Remail already has a real stack
underneath (a pnpm workspace, embedded Postgres, a Vite + React UI) rather
than the starter's single flat package; see "What's here that the starter
doesn't have" below for why the two shapes differ on purpose.

## Status
A working product on Gmail (`pnpm start`, `pnpm dev`, `pnpm test` and the
smoke suites in `packages/core/scripts/` and `server/scripts/` all green;
see `docs/CONTRACT.md` for the build contract and what each package owns).
Remail is a `create-forkable` template (`npm create forkable@latest remail`);
the copy there is synced from this repo, so a change here ships only after
the next sync and publish. Honest limits: Outlook is fixture-verified
only, the hosted Worker (`server/src/worker.ts`) is a skeleton that is not
deployed, sending attachments is not supported by the catalog actions, and
the closing features (archive on Done, filing, pins, matters, voice, brief
delivery, unsubscribe) have run on a stubbed account and the sample, not
yet on a real mailbox. Not yet done: `gtm/` (the starter's draft-only
go-to-market skills).

## Rules
- **No secrets in `.env`, ever.** `ONE_CLIENT_SECRET` and `ONE_CONNECT_KEY`
  go in through the setup screen (http://localhost:5180/setup/connect,
  macOS Keychain), never committed, logged, or pasted into a prompt or a
  chat. Never ask a human for them; point them at the setup screen. Every
  platform call, Jev and the LLMs included, runs on the signed-in user's
  Connect grant, never a key.
- **The Connect app is code.** `one.connect.ts` describes it and reads
  `connect.manifest.json`, so it asks for exactly what the code calls.
  `pnpm connect` makes or updates it, guided: it says plainly that
  Forkable is made by One (withone.ai), asks before installing the One CLI
  into this project (devDependencies, never global), logs the human in to
  One in the browser, opens the approval page, then step 4 sends them to
  the setup screen for the two secrets. The One CLI writes the ids to
  `.env`; the client secret and Connect key are shown once on the approval
  page, never through the CLI. Never tell anyone to install the One CLI
  globally; point them at `pnpm connect`.
- **A coding agent never finishes `pnpm connect` for the human.** Never
  answer its prompts for them, never approve the app, never ask for, copy,
  read or write the client secret or the Connect key. With
  `pnpm connect --no-open` you may print the approval link for the human
  and stop there.
- **Acme Inc only.** `fixtures/` and the keyless demo use the Acme Inc
  sample. Never swap in a real company, a prospect, or a recognizable
  person, even as a placeholder.
- **Delete stays outside the grant.** Remail never asks for delete on mail
  or calendar. The keyless demo also prints the declined lines
  (`Gmail · delete   declined, 403`, `Google Calendar · delete   declined,
  403`) as an optional check that a call outside the grant is refused.
  They are a developer detail, not the point of the demo; the demo should
  show the inbox working.
- **The manifest is the source of truth for what this fork asks for.**
  `connect.manifest.json` must list every `one.call`/`one.attempt` call in
  `packages/core/src`, with the access level and the one-line reason shown
  at consent. Adding a call without adding it to the manifest is a bug.
  An entry that exists only to show a call being declined carries
  `"grant": false`, so the Connect app never asks for it. After changing
  the manifest, run `pnpm connect` so the app asks for the new set.
- **MIT.** Remail ships MIT, like every official Forkable template, so a
  fork can go closed-source on its own changes once it has diverged while
  Remail itself stays mergeable.
- **Public repo push gate.** Never `git push`, `npm publish`,
  `gh pr create`, or deploy from this fork without the founder's direct
  approval in the current conversation. Build and verify locally, then
  ask.

## How to add things
- **A new integration or action:** add it to the right provider under
  `packages/core/src/providers/<platform>/`, following the pattern the
  existing Gmail and Outlook providers use (one `one.call`/`one.attempt`
  per action, real catalog ids from `one --agent actions find/load`), then
  add it to `connect.manifest.json` and run `pnpm connect` (the human
  approves the new version; the secrets stay as they are).
- **A new runtime agent:** write `agents/<name>.md` first (job, trigger,
  model if any, allowed actions, the "may never" line), matching
  `agents/remail.md`.
- **Go-to-market:** not built yet for this fork. Follow `gtm/skills/` in
  `forkable-starter` as the pattern once that lands here.

## Architecture
See `docs/CONTRACT.md` for the full package-by-package build contract
(shape, every file's job, the HTTP routes, the UI keyboard map). In short:
`packages/core` (schema, provider registry, Jev, policy, writer engines,
ledger), `server` (Hono on Node locally, a Cloudflare Worker skeleton
hosted), `ui` (Vite + React), `cli` (the keyless demo, `pnpm start`).

## What's here that the starter doesn't have
`forkable-starter` deliberately ships no database, no UI framework and no
scheduler, because most forks of it will not need them on day one. Remail
needed all three for a real email client: embedded Postgres (local) or
Hyperdrive/Neon (hosted), Drizzle, a scheduler tick every 2 minutes, and a
full UI. A fork of Remail that needs less should still be able to start from the
starter's smaller shape; a fork that needs more than the starter offers
should look at how Remail solved it before reaching for a new pattern.
