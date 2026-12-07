# Security

## Reporting a problem

Please do not open a public issue for a security problem.

- Report it privately on GitHub: https://github.com/withoneai/forkable/security/advisories/new
- Or write to support@withone.ai with "Searchable security" in the subject.

Say which version you run (`forkable.json`, `starter`), what you did, what happened and
what you expected. We answer within a few working days and tell you when a fix ships.
Fixes reach forks through `npm create forkable@latest update` and are listed in
`CHANGELOG.md`.

## Never share secrets

Never put a client secret, Connect key, OAuth token, `.env` file, `~/.searchable` folder or a
database dump in an issue, a pull request, a log you paste or a chat. If one got out,
regenerate it in the One dashboard and paste the new one at `/setup/connect`.

## What is in scope

The code in this repository: the server, the web app, the CLI, the MCP server, OAuth,
the profile engine and the setup scripts. Problems in One itself (sign-in, consent,
grants) go to One the same way. Problems in a third-party package go to its maintainers;
tell us too if Searchable is affected.

## How Searchable is built to be safe

- Every platform call runs on the signed-in person's own One access. No shared keys.
- Searchable only reads from your tools.
- Secrets live in the macOS Keychain, or in `~/.searchable/connect.env` (mode 0600) elsewhere.
- What leaves your computer is listed in `docs/privacy.md`.
