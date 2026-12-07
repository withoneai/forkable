# Search, one search box for everything you connect

Search indexes your CRM, mail, calendars, docs, issues, chat and meeting notes, ranks them by
keyword and meaning, and docks an AI on the right that cites what it finds. It's a Forkable business,
so you can fork it and run your own. Free and open source, MIT licensed.

```
npm create forkable@latest search
```

Try it on the Acme sample first. No account needed.

Agents, start at https://search.forkable.dev/llms.txt.

## Sign-in and sources come with the fork

Copying an app that reads Gmail or HubSpot used to mean an OAuth app per tool, tokens to store and
refresh, a login and a consent screen to build. You make one Connect app, and every source Search
indexes runs on each user's own grant.

- **Twelve sources built in.** HubSpot, Attio, Gmail, Outlook Mail, Google Calendar, Outlook Calendar,
  Notion, Linear, Slack, Teams, Granola and Intercom.
- **Add any other tool in One.** Settings picks a platform, proposes a mapping profile, you confirm
  it, and indexing starts.
- **Profiles are files.** Built-in ones ship in the repo; yours export, import, or go back as a PR.
- **No provider keys.** Every sync, Jev judgment and embedding call runs on the signed-in user's own grant.

## Keyword and meaning, one ranking

Postgres full-text search and pgvector embeddings blend into a single relevance score. Embeddings are
made through One, on your grant. Run it on an embedded local Postgres, or point it at any Postgres
connection string, Supabase included.

A HubSpot contact, an Attio person, a Gmail thread and a Granola note about the same person merge into
one entity, matched by email, domain and a Jev check. The same meeting in two calendars, or a meeting
and its notes, is one row that lists each source. Every row says what its time is (sent, starts, due,
closes) in your own time zone, and you can ask what changed since a time.

## The AI on the right

It is told to answer only from the rows your search returned, and every answer cites which of those
rows it used. Each numbered claim opens the row it came from. It can also propose a tighter query;
apply it, or keep the question in the chat.

## Search it from anywhere

- **Web app.** The search box and the AI panel.
- **CLI.** `search "<query>"` from a terminal, scriptable and pipeable.
- **API.** A REST API behind OAuth, `GET /api/v1/search?q=...`.
- **MCP.** An MCP server with OAuth, Sign in with One behind it. Settings, Agents connects Claude Code,
  Codex, Cursor or Claude Desktop in one click; `search mcp-config` prints the setup by hand.

## Questions people ask

**What does Search actually index?** Whatever you connect: the twelve built-in profiles, plus any other
tool in One added from Settings.

**Does it read my data, or just index it?** It keeps a searchable copy of what each source is told to read, scoped to your own Connect grant, and that index lives only in the Postgres you point it at. To rank by meaning, sort by priority and answer questions, Search sends text through One to the embedding model and Jev, and sends your question and the results it uses to the AI you pick (Claude Code or Codex on your computer, or Claude through One). The full list is in docs/privacy.md in the repo.

**What does it run on?** macOS and Linux (x64 and arm64), with Node 22.23.4 or later. Postgres and pgvector come with it. Windows is untested.

**Can I use Supabase instead of a local database?** Yes. Same schema either way.

**What if a tool I use isn't in the list?** Add it from Settings; no code required.

**How does the AI panel avoid making things up?** It is told to answer only from the rows your search
returned, and cites them.

## Fork the whole thing

Search is open source, part of Forkable, One's family of businesses you fork and run.

- The app, its agents and the mapping-profile engine
- The CLI, the API and the MCP server
- This site
- MIT licensed, built on One Connect

Secured by One. Each user connects their own accounts and can revoke them any time.

Source: https://github.com/withoneai/forkable-search (standalone) and https://github.com/withoneai/forkable/tree/main/create-forkable/templates/search
(in the Forkable monorepo). Built on One Connect (https://withone.ai). Part of
[Forkable](https://forkable.dev), fork a business, not a blank page.
