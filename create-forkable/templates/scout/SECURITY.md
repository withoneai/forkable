# Security

## Reporting a problem

Please do not open a public issue for a security problem.

- Report it privately on GitHub: https://github.com/withoneai/forkable/security/advisories/new
- Or write to support@withone.ai with "Scout security" in the subject.

Say which version you run (`forkable.json`, or `scout version`), what you did, what happened
and what you expected. We answer within a few working days and tell you when a fix ships.
Fixes reach forks through `npm create forkable@latest update` and are listed in `CHANGELOG.md`.

## Never share secrets

Never put a client secret, Connect key, OAuth token, `.env` file, `~/.scout` folder or a
database dump in an issue, a pull request, a log you paste or a chat. If one got out,
regenerate it in the One dashboard and paste the new one at `/setup/connect`.

## What is in scope

The code in this repository: the server, the web app, the CLI, the MCP server, the sign-in
broker in `connect-broker/` and the setup scripts. Problems in One itself (sign-in, consent,
grants) go to One the same way. Problems in a third-party package go to its maintainers;
tell us too if Scout is affected.

## How Scout is built to be safe

- Every call to an app runs on the signed-in person's own One access. No shared keys.
- The research apps (Exa, Firecrawl, Apollo, Hunter, ZeroBounce) are asked for read only.
  Gmail, HubSpot and Attio are written to only when you press Send or Push.
- The sign-in broker on scout.one.new handles the two token requests only. It stores
  nothing and never sees a lead.
- Secrets live in the macOS Keychain, or in a file with mode 0600 in `~/.scout` elsewhere.
  Never in `.env`.
- What leaves your computer is listed in `docs/privacy.md`.
