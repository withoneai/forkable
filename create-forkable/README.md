# create-forkable

```
npm create forkable@latest my-business -- --for "real estate agents" --in "Los Angeles"
```

Copies the [Forkable](https://forkable.dev) starter into `./my-business`,
fills in `local/profile.md` with who it's for and where, makes a fresh
git history, installs, and runs the keyless Acme Inc demo. No account and
no keys needed for any of that.

Every fork is a whole business to run: the app, its agents, a
go-to-market kit and the code. Integrations and Sign in with One come
built in, so your users sign in and connect their own tools. To go live
you make one Connect app in the One dashboard. Secured by One.

```
Usage: npm create forkable@latest <name> [options]
       npm create forkable@latest update          (inside a fork)
       npm create forkable@latest -- --list [--json]

  <name>              Directory and project name for the new fork.

Options:
  --for <who>         Who this fork is for, e.g. "real estate agents".
  --in <where>        Where, e.g. "Los Angeles". Written into local/profile.md.
  --template <id>     Template to copy. Default: forkable-starter.
                      A name that matches a template id (remail, searchable) picks it.
  --list              Print the template catalog and exit.
  --json              Machine output: one JSON object on stdout.
  --no-json           Force human output.
  --no-install        Copy and commit only. Skips install and the demo.
  --no-demo           Install, but do not run the keyless demo.
  -y, --yes           Never prompt (there are no prompts; accepted for scripts).
  -v, --version       Print the version.
  -h, --help          Show this help.

Update (inside a fork, or with --dir):
  update, --update    Merge the newest template into this fork.
  --dir <path>        The fork to update. Default: this folder.
  --dry-run           List what the template changed, merge nothing.
```

## Update a fork

```
cd my-business
npm create forkable@latest update
```

Takes the newest version of the template the fork came from and keeps
your own changes. It is a git merge against the template as you last got
it (the fork's first commit, "Forked from <id>@<version>", a template repo's "Initial commit", or the last
"Forkable update:" commit): what only the template changed comes in, what
only you changed stays, and a file you both changed becomes a normal git
conflict to resolve, or `git merge --abort` to undo. It needs a clean git
tree, never touches `.env`, untracked files or `local/profile.md`, and
installs dependencies after a clean merge (`--no-install` skips that).
Works on every fork made by create-forkable, old ones included.

Five templates ship in this package: `forkable-starter` (the default, a
small single-package app), `remail`, a full AI email client, `searchable`, one
search box over everything a user connects, with an AI that answers with
citations, `builder`, an app builder driven by your own coding agent, and
`scout`, a lead finder that finds companies that fit, the people to email
and emails you can trust.
Remail, Searchable, Builder and Scout each have their own pnpm workspace, database and UI (Searchable
and Scout need Node 22.12 or newer). A template
that ships a `pnpm-workspace.yaml` installs and runs with pnpm instead of
npm; everything else needs nothing beyond Node. More official and
community templates are coming; see [forkable.dev](https://forkable.dev).

## For coding agents

create-forkable never prompts, and it never overwrites a directory.

```
npm create forkable@latest -- --list --json
npm create forkable@latest remail -- --json --yes
```

`--list` reads the live catalog at https://forkable.dev/templates.json
(6 second timeout) and falls back to the `catalog.json` bundled in this
package (`FORKABLE_OFFLINE=1` skips the fetch, `FORKABLE_CATALOG_URL`
overrides it). Only templates with `"status": "available"` can be forked; a
coming-soon id stops with `TEMPLATE_COMING_SOON`.

With `--json`, every human line (install logs, the demo, the template's
welcome) goes to stderr, and stdout gets exactly one JSON object at the
end:

```json
{
  "ok": true,
  "dir": "/abs/path/remail",
  "template": "remail",
  "version": "0.1.0",
  "cliVersion": "0.3.0",
  "packageManager": "pnpm",
  "packageManagerCommand": "pnpm",
  "installed": true,
  "demoExitCode": 0,
  "git": true,
  "nextSteps": [{ "read": "/abs/path/remail/AGENTS.md", "why": "..." }],
  "envNeededToGoLive": ["..."],
  "agentsMd": "/abs/path/remail/AGENTS.md",
  "warnings": [],
  "welcome": "/abs/path/remail/forkable/welcome.mjs"
}
```

`version` is the template's version, `cliVersion` is this package's. A
failure prints the same object with `"ok": false`, a stable `code` and
`error: { code, message, fix }`, and exits non-zero: `USAGE` and
`NAME_MISSING` (2), `DIR_EXISTS`, `UNKNOWN_TEMPLATE`,
`TEMPLATE_COMING_SOON`, `TEMPLATE_NOT_BUNDLED`, `PNPM_MISSING`,
`INSTALL_FAILED`, `DEMO_FAILED` (the demo's own exit status) and
`INTERNAL` (1).

JSON mode also turns on by itself when stdin is not a TTY and either `CI`
is set or stdout is not a TTY. A person piping the output to a log still
has a TTY on stdin and keeps the human output. `--no-json` forces it off.

Remail was called Rill. The old id still works: `npm create forkable@latest rill`
forks Remail and says so, and `update` inside an older Rill fork merges Remail in.

A template with a `pnpm-workspace.yaml` (Remail, Searchable) needs pnpm. When pnpm is
not on PATH, create-forkable tries `corepack pnpm` and stops with
`PNPM_MISSING` only if that fails too.

The demo needs no account and no keys. Going live does: a person makes
one Connect app in the One dashboard. Stop there and ask them. Never ask
for, copy or write a secret, and read the fork's `AGENTS.md` before
changing code.

MIT licensed.

## Syncing templates

The official templates are built in their own repos and copied in here by
`npm run sync-template` (also run as `prepack`). `node
scripts/sync-template.mjs --only searchable` copies one template and leaves the
rest alone, so syncing Searchable never re-copies Remail from whatever branch
its repo has checked out. Searchable, Remail, Builder and Scout are exported from git
(`git archive` of their `searchable-public`, `remail-public`, `public-ready`
and `dev` branches (Scout's `main` is its mirror), `--ref <ref>` to pick another), never from a working tree, so
private or uncommitted files there never ship. Each source repo is read from
`~/projects/connect-usecases/<repo>`; `--src <path>` with one `--only <id>`
reads it from another folder.

Pull requests here edit `templates/<id>` too, so a sync only overwrites a
template when its source branch already has every change merged here since the
last sync. Otherwise it stops, lists the files and the commits they came from,
and prints the command that applies them to the source repo.
`scripts/sync-state.json` records the source commit each sync copied; commit it
with the template. `--allow-revert` overwrites anyway.

## Template mirrors

Replit and Bolt import whole repos, and `gh repo create --template` needs a
repo marked as a template, so each template here also has a standalone
mirror (`withoneai/forkable-remail`, `withoneai/forkable-searchable`,
`withoneai/forkable-builder`, `withoneai/forkable-scout`, `withoneai/forkable-starter`).
`npm run mirror-templates` writes them to `~/projects/forkable-mirrors/<repo>`
(`--out` to change it), one commit per sync that names the source commit,
and only when the content changed. `npm run mirror-templates:check` fails
when a mirror is stale. After a merge to main, the `Template mirrors`
workflow (`.github/workflows/mirror-templates.yml`) does the same and pushes,
once a reviewer approves it in the `template-mirrors` environment.
