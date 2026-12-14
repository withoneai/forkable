# Scout

Describe who you want to sell to. Scout finds the companies, reads their sites, checks each one against your rules with a quote, finds the people to talk to with work emails checked, and lets you email them from your Gmail and push them to HubSpot or Attio.

```bash
npx @krishp/scout
```

Scout opens in your browser. Press **Continue with One**, connect the apps Scout asks for, and **Get ready** walks you to your first hunt.

Want to look first? `npx @krishp/scout demo` opens a finished sample hunt on real companies, researched on 9 December 2026. Nothing is sent and nothing is kept.

- **Research apps, read only:** Exa, Firecrawl, Apollo, Hunter, ZeroBounce.
- **Optional, read and write:** Gmail (send and see replies), HubSpot or Attio (push companies and people). Scout only writes when you press Send or Push.

## What you can do

- **Hunts.** Describe a market in a sentence. Scout finds companies, reads their sites and shows why each one passed, with quotes. **Find more** asks how many this time (10, 25 or 50), skips every company already in the hunt, writes new searches when the old ones run dry, and then tells you what it found and asks whether to keep going. Rename, edit, duplicate or delete a hunt from **⋯**. Add a company yourself by its website, and a person you know from the company's panel.
- **Competitors, learned once.** Select companies and press **Mark as competitor**: they leave every hunt, and Scout writes a "companies like them" rule from their sites (you can edit it) that keeps lookalikes out of later hunts too. Add competitors on New hunt or in **Playbook**. Competitors are dropped before Scout reads their site, so they cost nothing.
- **Fit you can teach.** Rate companies Strong fit, Maybe or Not a fit (one line why helps), or press **Teach fit** to rate a few in a row. Scout turns your ratings into weighted rules ("+30 Its AI acts inside its users' own apps"), shows them, and re-scores the hunt from the pages it already read: your AI only, no app credits. Set a cut-off ("Fit 70 or more") to hide the rest.
- **Playbook.** Everything Scout learned from you, in plain sentences: competitors, fit rules and the cut-off, how you write, and the emails that got replies. Every hunt and every draft reads it. Change, switch off or delete anything.
- **Your columns.** Press **+** on the table. Scout can fill Text, Number, Yes or no, Select, Multi-select, Money, Date, Link, Email, Phone and Rating from each company's site. You fill Notes and Owner. Fill all companies, try 5 first, or only new ones. Double-click a cell to type your own value: Scout never writes over it. Drag any column header to move it. Each company shows its LinkedIn page when its site or Apollo names it.
- **Views.** Filter by any column (Yes, Is an option, At least a number), sort, then save it as a view.
- **Email from Scout.** Write **Your pitch** once (Scout can fill it from your website). Select people and press **Email**: Scout drafts each email from your pitch, the hunt's angle and quotes from their site. Add your **booking link** (Cal.com, Calendly, Google) to Your pitch and choose where it goes: every first email, only replies, or never. Nothing sends until you press Send (or **Save to Gmail drafts**, to send it from Gmail yourself), and after a send Scout stays on that email; the next one is its own click. Type what to change in **Tell Scout what to change**. When you edit a draft before sending, Scout offers to remember the habit for every email, and new drafts follow your email that got a reply for the same step (first email, follow-up, reply). Scout keeps only the threads it started, checks them for replies every 5 minutes while open (or press **Check for replies**), and drafts your reply in the same thread, or a follow-up when they haven't answered.
- **Phone numbers, only when you ask.** Turn on **Mobile phone numbers** on New hunt, or press **Find phone** next to anyone in People. Apollo charges 1 credit, plus 8 when it finds a mobile, and answers a few minutes later; Scout checks back by itself.
- **Push to HubSpot or Attio.** Select companies and press **Push to CRM**. You see every field mapping first. Companies match by domain and people by email, so nothing is duplicated, and existing records only get their empty fields filled. Research quotes go in a note on each company.
- **Pipeline.** Drag companies from New to Kept, Contacted, Replied and Meeting. **Fields** picks what each card shows, and **+ New field** adds your own (Owner, Deal size…). Sending an email moves a company to Contacted; a reply moves it to Replied.
- **Ask.** Press **⌘J** to chat about your leads. Past chats are under **History** and **Chats** in the sidebar, with titles. **⌘K** searches companies, people and chats.
- **Export.** CSV for any hunt or selection, or **Copy emails**.

## Your data

Scout runs its own Postgres in `~/.scout`. Nothing is stored anywhere else.

- If Scout is closed in the middle of a run, everything found so far is saved, and **Resume** finishes the rest.
- Scout backs up every day while it runs, and before every update or restore (in `~/.scout/backups`). Point backups at a synced folder in **Your data** to keep a copy off this computer.
- **Your data** also has Restore, Export everything, Import, and **Recently deleted** (hunts, columns and chats stay 30 days).
- Signed in on a new browser? Your hunts follow your One account.

Needs Node 22.12+ and one of Claude Code, Codex or Gemini CLI, signed in. Stop Scout with Ctrl+C. Scout runs on port 52390, the only port its sign-in accepts. Update with `npm i -g @krishp/scout` (Scout tells you when a new version is out).

## Use it from your AI apps (MCP)

In Scout, open **Agents and CLI** and press **Connect** next to Claude Code, Codex, Cursor or Claude Desktop. Or from a terminal (with `npm install -g @krishp/scout`, or `npx @krishp/scout` in front of each command):

```sh
scout login                   # sign the CLI in, in your browser
scout install claude-code     # or codex, cursor, claude-desktop
```

Then ask your AI app "who are the best fits in my latest hunt?". Tools: `list_hunts`, `get_hunt`, `search_companies`, `get_company`, `search_people`, `ask`, and `run_hunt` (the only one that spends your app calls and AI usage). Chats your AI app starts show in Scout, marked "From Claude Code". Each app gets its own sign-in in `~/.scout/agents`; its config only names the command.

## Use it from a terminal

```sh
scout hunts                               # your hunts, with what each found
scout hunt <id> [--all]                   # companies, column values and people
scout companies [words] [--hunt <id>] [--status passed|unclear|left_out|any]
scout company <id>                        # one company, with quotes and people
scout people [words] [--hunt <id>] [--with-email]
scout ask "<question>" [--hunt <id>]      # Scout's chat, with sources
scout run <hunt id>                       # find more companies
scout status | logout | --version
```

Exit codes: 0 ok, 1 error, 2 usage, 3 not signed in, 4 Scout not running.

## Good to know

- Continue with One signs you in to the Scout app run by the One team. Your sign-in stays on this computer, sealed, and refreshes by itself; only the two token requests go through scout.one.new, which stores nothing. Every app call goes straight from your computer to One.
- Building your own product on Scout? Fork it with `npm create forkable@latest scout` and make your own Connect app with `pnpm connect`.
- Scout's database has its own password, made on your computer and kept in `~/.scout/pg.json` (only you can read it).
- **Send feedback** in the account menu opens a GitHub issue for the Scout team. What leaves your computer is listed at https://github.com/withoneai/forkable-scout/blob/main/docs/privacy.md.
