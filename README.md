<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/readme/banner-dark.png">
    <img alt="Forkable by One. Start with a complete app." src=".github/readme/banner-light.png" width="100%">
  </picture>
</p>

<p align="center">
  <a href="https://forkable.dev"><b>Website</b></a>
  &nbsp;·&nbsp;
  <a href="#pick-an-app"><b>Apps</b></a>
  &nbsp;·&nbsp;
  <a href="#in-claude-and-chatgpt"><b>In chat</b></a>
  &nbsp;·&nbsp;
  <a href="https://forkable.dev/blocks"><b>Blocks</b></a>
  &nbsp;·&nbsp;
  <a href="CONTRIBUTING.md"><b>Contribute</b></a>
  &nbsp;·&nbsp;
  <a href="https://forkable.dev/blog"><b>Blog</b></a>
</p>

<p align="center">
  <a href="LICENSE"><img alt="MIT license" src="https://img.shields.io/badge/license-MIT-9be3bf?style=flat-square&labelColor=0b0c0a"></a>
  <a href="https://www.npmjs.com/package/create-forkable"><img alt="create-forkable on npm" src="https://img.shields.io/npm/v/create-forkable?style=flat-square&color=9be3bf&labelColor=0b0c0a&label=create-forkable"></a>
  <a href="https://github.com/withoneai/connect"><img alt="Built on One Connect" src="https://img.shields.io/badge/built%20on-One%20Connect-9be3bf?style=flat-square&labelColor=0b0c0a"></a>
</p>

**Start with a complete app.** Forkable is a set of working apps you can copy, run on sample data and make yours. Sign-in and integrations come built in. Each person signs in with One and connects their own tools, so your app works with their data from the first day.

```sh
npm create forkable@latest remail
```

Every app runs on the Acme Inc sample the moment it installs, with no account and no keys. To go live, you make one Connect app in the [One](https://withone.ai) dashboard.

## Pick an app

<table>
  <tr>
    <td width="72" align="center"><img src=".github/readme/remail.png" width="48" alt=""></td>
    <td>
      <b><a href="https://remail.forkable.dev">Remail</a></b><br>
      An inbox that shows what matters first, ranked by your goals and your VIPs.<br>
      <code>npm create forkable@latest remail</code><br>
      <sub><a href="create-forkable/templates/remail">Code</a> · <a href="https://github.com/withoneai/forkable-remail">Template repo</a></sub>
    </td>
  </tr>
  <tr>
    <td width="72" align="center"><img src=".github/readme/searchable.png" width="48" alt=""></td>
    <td>
      <b><a href="https://searchable.forkable.dev">Searchable</a></b><br>
      Your AI searches every tool you use. Email, calendar, docs, chat and CRM in one place you own, for you and for Claude, Codex or Cursor.<br>
      <code>npm create forkable@latest searchable</code><br>
      <sub><a href="create-forkable/templates/searchable">Code</a> · <a href="https://github.com/withoneai/forkable-searchable">Template repo</a></sub>
    </td>
  </tr>
  <tr>
    <td width="72" align="center"><img src=".github/readme/builder.png" width="48" alt=""></td>
    <td>
      <b><a href="https://one.builders">Builder</a></b><br>
      Describe an app. Your own coding agent builds it.<br>
      <code>npm create forkable@latest builder</code><br>
      <sub><a href="create-forkable/templates/builder">Code</a> · <a href="https://github.com/withoneai/forkable-builder">Template repo</a></sub>
    </td>
  </tr>
  <tr>
    <td width="72" align="center"><img src=".github/readme/scout.png" width="48" alt=""></td>
    <td>
      <b><a href="https://scout.forkable.dev">Scout</a></b><br>
      Your next 50 customers, and the person to email at each. Companies that fit your rules, the people who own the problem and emails you can trust.<br>
      <code>npm create forkable@latest scout</code><br>
      <sub><a href="create-forkable/templates/scout">Code</a> · <a href="https://github.com/withoneai/forkable-scout">Template repo</a></sub>
    </td>
  </tr>
  <tr>
    <td width="72" align="center"><img src=".github/readme/brief.png" width="48" alt=""></td>
    <td>
      <b><a href="https://brief.forkable.dev">Brief</a></b> &nbsp;<sub>coming soon</sub><br>
      See how AI answers talk about your brand.
    </td>
  </tr>
</table>

Want to build your own business instead? Start from the starter, and tell it who the business is for and where:

```sh
npm create forkable@latest my-business -- --for "real estate agents" --in "Los Angeles"
```

`npm create forkable@latest -- --list` prints every app. Inside a fork you already have, `npm create forkable@latest update` merges in the newest version with git. What only you changed stays yours. Replit, Bolt and `gh repo create --template` can start from the template repos above.

## What every app comes with

- **Sign in with One.** Each person connects their own tools and can turn any of them off at any time. Every call runs on that person's own grant, never on a shared key.
- **Sample data first.** It runs on the Acme Inc sample as soon as it installs, so you can see it work before you connect anything.
- **A guide for your coding agent.** Every app has an `AGENTS.md` that your agent reads first. Ask Claude Code or Codex for a change and it knows where things go.
- **The whole thing.** The app, its agents, a go-to-market kit and all the code. MIT licensed, so you can change it, host it or sell it.

## In Claude and ChatGPT

Add the Forkable connector and work from your chat. It is an MCP server whose login is Sign in with One. Ask for what you need and the agent writes a working interface right in the chat, on your own accounts. The code is in [`mcp/`](./mcp), and it runs at [blocks.forkable.dev](https://blocks.forkable.dev).

## Blocks

Need one feature, not a whole app? A block is the React interface, the Hono route behind it and the One actions it needs, together. The `@withone/forkable` CLI copies all three into your app, and the code is yours from then on. See them running at [forkable.dev/blocks](https://forkable.dev/blocks).

## What's in this repo

| Folder | What it is |
| --- | --- |
| [`starter/`](./starter) | The base every Forkable business starts from. [One Connect](https://withone.ai) prewired, a keyless Acme Inc demo that exits 0 with no account and no keys, one runtime agent to build on, and a go-to-market kit. |
| [`create-forkable/`](./create-forkable) | The `npm create forkable` CLI. Copies the starter or an app, fills in who a fork is for and where, installs, and runs the keyless demo. The apps ship inside it, in `templates/`. |
| [`mcp/`](./mcp) | The MCP server behind [blocks.forkable.dev](https://blocks.forkable.dev). Sign in with One is its login, so the agent builds working interfaces inside Claude or ChatGPT on each person's own accounts. Fork it to run your own MCP on a One Connect app. |
| [`blocks/`](./blocks) | Forkable blocks, the UI, route and One actions for one feature at a time, plus the `@withone/forkable` CLI that adds them to your app and the gallery at [forkable.dev/blocks](https://forkable.dev/blocks). |
| [`site/`](./site) | [forkable.dev](https://forkable.dev) itself. Its list of apps comes from `create-forkable/catalog.json`. |

See each folder's own README for details.

The apps in `create-forkable/templates/` are built in their own repos and copied in before each release. Each one also has a template repo, such as `withoneai/forkable-searchable`, that is rewritten from here on every sync. Send changes here, not to the template repos. [`create-forkable/README.md`](create-forkable/README.md) explains both steps.

## Contributing

Build a business on the starter and publish it as a template, or help with the starter and the CLI. [CONTRIBUTING.md](./CONTRIBUTING.md) covers giving your coding agent One's integrations (CLI or MCP), what the starter already handles, the template checklist and how to send a pull request. The short version is at [forkable.dev/contribute](https://forkable.dev/contribute).

Send a pull request with your app and others can start from what you built.

## License

MIT licensed. See [LICENSE](LICENSE). The Forkable name and marks in `site/public/` are not covered by the license.

<br>

<p align="center">
  <a href="https://withone.ai">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset=".github/readme/one-lockup-dark.svg">
      <img alt="One" src=".github/readme/one-lockup-light.svg" height="28">
    </picture>
  </a>
  <br>
  <sub>Forkable is made by <a href="https://withone.ai">One</a>. Built on <a href="https://github.com/withoneai/connect">One Connect</a>. Secured by One.</sub>
</p>
