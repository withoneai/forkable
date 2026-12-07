# Your data and what leaves this computer

Searchable keeps its index (every item it reads, the text, the people and companies, your
chats with the assistant and the record of every call) in one Postgres database: its own
embedded one in `~/.searchable`, or the one you point it at with `SEARCHABLE_DATABASE_URL`.
Searchable has no telemetry and sends nothing to Forkable.

To read your tools, rank by meaning, sort by priority and answer questions, some text
does leave this computer. Here is each destination and what it gets.

| Where it goes | What it receives | When | How to stop it |
|---|---|---|---|
| One (api.withone.ai) | Every call below passes through One on your sign-in, so One sees each request and answer. It also returns your tools' records to Searchable. | Every update and every AI call | Sign out, or revoke Searchable in your One account |
| Your tools (Gmail, HubSpot, Slack and the rest), through One | Read requests only: list and get calls with paging and dates | Each update, on the schedule each source shows | Pause or remove the source, or take the tool out of your access in One |
| The embedding model you connected in One (OpenAI by default; Gemini, Cohere or Mistral) | The text of each item, in chunks, and the words of each search | When an item is new or changed, and on each search | Leave every embedding provider out of your access, or set `SEARCHABLE_FORCE_KEYWORD=1`. Searchable then matches words only |
| Jev (TypeSafe), through One | For priority: an item's title, source, folder or channel, date and up to 2,000 characters of its text (items from the last 90 days). For ranking: your search words plus the title, date and a 300 character excerpt of the top results. For people: two names and their email addresses when Searchable checks whether they are the same person | When an item is new or changed; on each search; when two people may be one | Settings, Searchable: turn off "Put the best results first". Leave TypeSafe out of your access in One and Searchable sorts by its own rules |
| The AI that answers (Settings, Assistant) | Your question and the results it answers from (titles, excerpts, dates, sources) | Each question in the assistant, the answer strip, `searchable ask` and the MCP `ask` tool | Do not ask, or pick another engine |
| ... on this computer: Claude Code or Codex | The same, handed to the CLI you are signed in to. It sends them to Anthropic (Claude Code) or OpenAI (Codex) under your own account and their terms | as above | Pick "Models through One" or another engine |
| ... through One: Claude (Anthropic) | The same, on your grant | When you pick "Models through One", when the local engine fails, and always on a hosted copy (`SEARCHABLE_HOSTED=1`) | Leave Anthropic out of your access in One |
| The AI that proposes a new source (same engine choice) | The tool's action docs from One's catalog and a few sample records it read from that tool | Only while you add or edit a source | Add sources by hand from a profile file |
| AI apps you connect (Claude Code, Codex, Cursor, Claude Desktop) | The results each search or fetch returns to that app. The app then sends them to its own model | Only when that app calls Searchable | Settings, Agents: sign the app out |
| Your browser | App logos from assets.withone.ai, and avatar pictures from the address your tools gave for a person (for example a Google or Slack picture URL) | When a screen shows them | None today |
| A profile URL you import | A request for that https address, nothing from your index | Only when you import from a URL | Import a file instead |

The keyless demo (`pnpm start`) sends nothing out: its embeddings are made on this computer
and its answers are recorded. In the app's Acme sample, a question with no recorded answer
goes to Claude Code or Codex on this computer, if one is there.

What Searchable never sends: your Connect client secret and Connect key (they stay in the
macOS Keychain or `~/.searchable/connect.env`), your database, and anything to a destination
not listed here.

Every call through One shows in Settings, Access, Activity. The browser's logo and avatar
loads and the local Claude Code or Codex calls do not go through One; the local AI calls
still show in Activity, the browser loads do not.
