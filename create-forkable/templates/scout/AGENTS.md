# Scout

## What this is
A lead finder you can fork and run. A person describes who they sell to in one
sentence; Scout finds companies that fit (Exa, Firecrawl), reads their sites
and has the person's own Claude Code, Codex or Gemini CLI check every rule
with an exact quote and link, finds the right person to reach at each, with
checked emails (Apollo, Hunter, ZeroBounce), drafts the first email (Gmail)
and pushes kept leads to a CRM (HubSpot, Attio). Web app, CLI and an MCP
server. Everything lives in an embedded Postgres in `~/.scout`. A Forkable
business: One Connect wired up in two routes, a keyless sample hunt, MIT.

## What is verified
`pnpm start` (the keyless sample hunt in a throwaway home), `pnpm dev` (the
full app), `pnpm typecheck`, `pnpm build`, `cd connect-broker && pnpm test`
(the broker, including workerd runtime tests), `pnpm scout --help` and
`pnpm scout install <agent>` (the CLI and the MCP bridge, run from the repo).
Sign-in in both routes was tested against a local fake
broker; a real exchange needs the broker deployed with its secret.
Releases are listed in `CHANGELOG.md`.

## Rules
- **Every app call runs on the signed-in person's own One grant.** Two routes
  only: the default is token mode on the One team's Scout app (each person's
  own access token, from `server/src/default-connect.ts`); a fork's own app
  is key mode (its Connect key plus each person's `cu_` id). No `ONE_SECRET`,
  no shared connection keys, no proxy that carries calls for people. Code
  that adds one is a bug.
- **The broker only swaps tokens.** `connect-broker/` handles POST
  `/oauth/token` (the code exchange and the refresh) and `/health`. It must
  never store anything, log a body, carry an app call or hold a Connect key.
- **No secrets in `.env`, ever.** `pnpm connect` writes ids only
  (`ONE_CLIENT_ID`, `ONE_PERMISSION_SET`, `ONE_REDIRECT_URI`). The client
  secret and Connect key are pasted at `/setup/connect` and stored in the
  macOS Keychain (`scout.connect`) or a 0600 file in `~/.scout`. Secrets found
  in `.env` or the shell are ignored on purpose. Never ask for a secret in
  chat, never log one, and never complete `pnpm connect` for a person; an
  agent may run `pnpm connect --no-open` and hand over the link.
- **Eight apps, no more.** `one.connect.ts` asks for Exa, Firecrawl, Apollo,
  Hunter and ZeroBounce read only, and Gmail, HubSpot and Attio read-write.
  Adding an app means changing that file, an adapter in
  `server/src/engine/apps.ts`, the README's app table and `docs/privacy.md`.
- **Writes only on a click.** Gmail sends, drafts and CRM pushes happen only
  when the person presses Send, Save to Gmail drafts or Push. Ask (the chat)
  and the MCP tools propose; they never write. `run_hunt` is the only MCP
  tool that spends app calls.
- **Your AI runs with every tool off.** `server/src/claude.ts` runs Claude
  Code, Codex or Gemini as a plain text model. Do not give it tools.
- **The sample is real companies from a dated hunt, and sealed off.**
  `fixtures/sample-hunt.json` holds real companies as Scout found and read
  them on their own public sites on the day in `researched`, with the quote
  and link behind every rule. No personal contact data: no emails, phones or
  personal LinkedIn links. No invented people, drafts, threads or replies; a
  person is listed only when their name and title are on their own company's
  site (`sourceUrl`). Nothing from the owner's own company, notes, ratings
  text or CRM. The seller (Acme Inc) and its user are made up. The sample
  user `usr_sample` can never reach One, every write is refused, and
  background jobs skip it.
- **Never touch `~/.scout` in tests.** Use a scratch `SCOUT_HOME`, its own
  `SCOUT_PORT` and `SCOUT_PG_PORT`, and `SCOUT_SECRETS=file`.
- **MIT, and no AGPL code.** The UI is built to look like Twenty's record UI
  but is our own code. Do not paste code from twentyhq/twenty.
- **Public repo push gate.** Never `git push`, `npm publish`, `gh pr create`,
  `wrangler deploy` or a secret change without the owner's approval in the
  current conversation.

## Words on screen
- Plain English, short sentences. No em or en dashes, no exclamation marks,
  none of seamless, frictionless, cutting-edge, revolutionary, AI-powered,
  leverage (as a verb), streamline, optimize.
- Names, never ids: "Lindy", "Exa", never a domain key or a hash on a
  card. A number only when it changes what the person does.
- Lead with the leads (companies, people, emails), then the apps, then one
  short line that every call runs on your own accounts through One.
- The sample says it is a sample, in one quiet bar. Nothing else on screen
  says demo or mock.

## Going live
The default route needs two things that live outside this repo:
1. The Scout Connect app (client id in `connect-broker/public.json`), owned
   by the One team. Update it from `one.connect.ts` with `pnpm connect`
   in a checkout whose `.env` has that client id.
2. The broker on `scout.one.new` (Buildable account, `one.new` zone):
   `cd connect-broker && pnpm install --ignore-workspace`, then
   `npx wrangler secret put ONE_CLIENT_SECRET` (a human types it), then
   `npx wrangler deploy`. `curl https://scout.one.new/health` answers
   `"ready": true`.
`SCOUT_BROKER_URL` overrides the broker for local testing only (https, or
http on localhost).

## How to add things
- **An app:** an adapter in `server/src/engine/apps.ts` under its job (find,
  read, people, check, send, crm), the ask in `one.connect.ts`, the README
  table, `docs/privacy.md`, then `pnpm connect` again for your own app.
- **A column type or field:** `server/src/engine/columns.ts`.
- **A prompt:** `server/src/engine/prompts.ts`. Keep every judgement backed by
  an exact quote and a URL.
- **An MCP tool or CLI command:** `server/src/mcp.ts` and `cli/bin/scout.mjs`,
  then the README's tables.
- **Sample data:** `fixtures/sample-hunt.json`, following the rules above.

## Architecture
- `server/` Hono API (`app.ts`), the hunt engine (`engine/`), the embedded
  Postgres (`db.ts`, additive `alter table if not exists` migrations), sign-in
  (`config.ts` picks the route, `connect.ts`, `default-connect.ts`,
  `connect-store.ts`), mail (`mail.ts`), CRM push (`crm.ts`), Playbook
  (`playbook.ts`, `engine/learn.ts`), the sample (`demo.ts`), MCP (`mcp.ts`).
- `ui/` Vite and React dashboard plus the public landing page
  (`ui/src/landing/`, built with `VITE_SITE=1`).
- `connect-broker/` Cloudflare Worker `scout-connect`.
- `site/` Cloudflare Worker `scout` that serves the landing page.
- `cli/` the CLI (`pnpm scout <command>`) and `cli/bin/scout-mcp`, the stdio
  bridge AI apps run by its absolute path in this repo. Scout is not on npm:
  people get it with `npm create forkable@latest scout` or a clone.

## Ports and data
- Server 52390 (the redirect URI is pinned to it), UI dev 5690, embedded
  Postgres 55490, MCP at `/mcp` on 52390. The sample: 52399 and 55499.
- `~/.scout`: `db/`, `pg.json` (the database password), `agents/` (one sign-in
  per AI app), `backups/`, `connect-seal.key` when there is no Keychain.
- `SCOUT_HOME`, `SCOUT_PORT`, `SCOUT_PG_PORT`, `SCOUT_DATABASE_URL`,
  `SCOUT_CONNECT` (auto, default, own, off), `SCOUT_BROKER_URL` (dev only),
  `SCOUT_FEEDBACK_URL`, `SCOUT_SECRETS=file`.

## Checks before a commit
`pnpm typecheck`, `pnpm build`, `cd connect-broker && pnpm test`,
`pnpm start` (the sample opens and the temp home is removed on Ctrl-C), and
`git diff --staged` read hunk by hunk. Grep the staged diff for `krish`,
`withone.ai` addresses, `sk_live_`, `localhost:` changes and `TODO` before
you commit.
