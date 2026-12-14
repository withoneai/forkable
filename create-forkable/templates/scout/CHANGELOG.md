# Changelog

## 0.7.0 · Public release

- **Continue with One, the Searchable way.** The default sign-in is now token mode on the
  Scout Connect app run by the One team. Only the two token requests go through a small
  broker at scout.one.new (`connect-broker/`), which stores nothing. Every app call goes from
  your computer straight to One on your own grant.
- **The old edge is gone.** `scout-edge`, the hosted transport, `SCOUT_TRANSPORT` and
  `SCOUT_EDGE_URL` are removed. A sign-in made through the old edge is dropped once on start
  (your hunts stay); press Continue with One again.
- **Your own Connect app.** `pnpm connect` makes it (`one connect create` on `one.connect.ts`);
  paste the client secret and Connect key at `/setup/connect`. `SCOUT_CONNECT` picks the route:
  auto, default, own or off.
- **A sample hunt with no keys.** `pnpm start`, `pnpm scout demo` or "See a sample hunt first" on the
  start screen open a finished hunt on 25 real companies (AI assistants people text), researched
  on 9 December 2026, with a quote and link for every rule and a Playbook. No personal contact data.
- **Get ready.** After sign-in, one page shows which app does each step, its free plan, what is
  missing and your AI, then your first hunt.
- **Ask stays closed** until you open it (<kbd>⌘</kbd> <kbd>J</kbd>), and remembers your choice.
- **Feedback** opens a GitHub issue instead of sending an email.
- "Built with" no longer starts from a vendor list, and the "With a founder" stage is gone.
- New README, `AGENTS.md`, `SECURITY.md` and `docs/privacy.md`.
- **Scout runs from a fork or a clone, like Searchable.** The npm package is gone: get Scout with
  `npm create forkable@latest scout` (or clone withoneai/forkable-scout) and run the CLI from that
  folder with `pnpm scout <command>`. AI apps added with Connect or `pnpm scout install` run
  `cli/bin/scout-mcp` from your folder by its full path; it finds Node 22 or newer each time it
  starts. The npm update check is gone too: update with `npm create forkable@latest update`.
- Sign-ins on the One team's app are refreshed on a 30 second tick (any pair ending within 10
  minutes), the same as Searchable.

Run `pnpm connect` again if you use your own Connect app: the redirect list in
`one.connect.ts` changed (the edge callback is gone, 127.0.0.1 was added).

## 0.6.1
New logo from the Forkable brand kit.

## 0.6.0
Playbook (fit rules and writing rules learned from you), competitors, fit training by rating,
phones from Apollo, saving drafts to Gmail, and the Pipeline.

## 0.5.0
Gmail send and replies, HubSpot and Attio push, your pitch, backups and one owner per One
account.

## 0.4.0
MCP server and CLI, the database's own password, renewing sign-ins.

## 0.3.0
Your own columns and the Ask panel.
