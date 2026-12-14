# Your data and what leaves this computer

Scout keeps everything it finds (hunts, companies, people, emails, drafts, replies, your
Playbook and every call it made) in one Postgres database: its own embedded one in
`~/.scout`, or the one you point it at with `SCOUT_DATABASE_URL`. Scout has no telemetry and
sends nothing to Forkable.

To find and check leads, some data does leave this computer. Here is each destination and
what it gets.

| Where it goes | What it receives | When | How to stop it |
|---|---|---|---|
| One (api.withone.ai) | Every app call below passes through One on your sign-in, so One sees each request and answer. | Every step of a hunt, every send and every push | Sign out, or revoke Scout in your One account |
| The sign-in broker (scout.one.new, the One team's Scout app only) | The sign-in code and, about once an hour, your refresh token, so it can add the app's secret. Nothing else: no leads, no app calls | When you sign in and when the token refreshes | Use your own Connect app (`pnpm connect`); the broker is then never called |
| Exa, through One | The words of each search Scout writes from your hunt | When a hunt looks for companies | Leave Exa out of your access in One |
| Firecrawl, through One | The addresses of company sites to read | When Scout reads a company's site | Leave Firecrawl out of your access |
| Apollo and Hunter, through One | Company domains, and names when Scout looks up a person, a work email or a phone | When you press Find people, or turn on phones for a hunt | Leave them out of your access |
| ZeroBounce, through One | The email addresses to check | When Scout checks an email | Leave ZeroBounce out of your access |
| Gmail, through One | The email you wrote, its recipient, and reads of that thread to spot replies | Only when you press Send or Save to Gmail drafts, then a reply check every 5 minutes while Scout is open | Do not press Send; leave Gmail out of your access |
| HubSpot or Attio, through One | The companies and people you push, and a note | Only when you press Push | Do not press Push |
| The AI on this computer (Claude Code, Codex or Gemini CLI) | Your hunt, your rules, the text of the company pages Scout read, and your questions in Ask. Each CLI sends them to its own model under your own account and its terms | Every hunt, every draft and every question | Pick another AI at the bottom left |
| AI apps you connect over MCP (Claude Code, Codex, Cursor, Claude Desktop) | The hunts, companies and people each call returns | Only when that app calls Scout | Agents and CLI: sign the app out |
| Your browser | App logos from assets.withone.ai, and company icons from Google's favicon service (the company's domain) | When a screen shows them | None today |

The sample hunt (`pnpm start`, or "See a sample hunt first") sends nothing out. Its companies
are real, as Scout read their public sites on 9 December 2026. Its 21 people (added 14 December
2026) are named, with their titles, on their company's site or in its launch or press coverage.
It holds no personal contact data: no emails, phones or personal LinkedIn links, and no invented
people or replies.

What Scout never sends: your Connect client secret and Connect key (they stay in the macOS
Keychain or a 0600 file in `~/.scout`), your database, and anything to a destination not
listed here.

Every call through One shows in Scout under Logs.
