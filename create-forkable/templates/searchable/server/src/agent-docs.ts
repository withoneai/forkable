// Files for agents, served by the server itself (SPEC 16.5): /start.md (an agent
// connects itself to this Searchable), /skill.md and
// /.well-known/agent-skills/search/SKILL.md (when and how to use Searchable),
// /.well-known/agent-skills/index.json and /llms.txt. Each is built from the
// address the request came in on, so the links work on localhost or 127.0.0.1.
// They are public, so they never name a person, a folder or a program path.
// The Connect button installs the same skill into Claude Code's skills folder.

import { createHash } from "node:crypto";

export const SKILL_MARKER = "<!-- installed by Searchable. Remove it from Searchable, Agents. -->";

const DESCRIPTION = "Search the person's own mail, calendar, meetings, CRM deals, people, docs, issues and chat in one place, through the Searchable MCP server on their computer. Use whenever a question is about their own work: who someone is, what was said or agreed, the latest on a deal or project, what is on their calendar, or where a document is. Read only.";

export interface SkillOptions { skillName?: string; serverName?: string }

export function skillMd(base: string, o: SkillOptions = {}): string {
  const b = base.replace(/\/+$/, "");
  const skill = o.skillName ?? "search";
  const server = o.serverName ?? "search";
  return `---
name: ${skill}
description: ${DESCRIPTION}
---
${SKILL_MARKER}

# Searchable

Searchable is the person's own index over the tools they connected (Gmail,
Outlook, calendars, HubSpot, Attio, Notion, Linear, Slack, Teams, meeting
notes and more). It runs on their computer at ${b} and you reach it through
the \`${server}\` MCP server. Everything is read only: you can look things up,
never change them.

## When to reach for it

Use Searchable before you guess or ask, whenever the question is about the
person's own work:

- People and companies: "who is Priya?", "what do we know about Globex?"
- What was said: "what did Dana say about the renewal?", "find the final redline"
- Status: "where are we with the Globex deal?", "what is open on the pilot?"
- Time: "what is on my calendar Thursday?", "what happened last week with Initech?"
- Finding a file or page: "the onboarding doc", "the pricing sheet Sam sent"

Do not use it for general knowledge or the web.

## Pick the tool by the question

| The person asks | Call |
|---|---|
| Who is X, what do we know about a company, who do I know at Y | \`get_entity\` (name, email, domain or id) |
| What happened with X, in order, since the kickoff | \`timeline\` (\`entity\` or \`query\`) |
| What changed since Monday, anything new on Globex | \`changes\` (\`since\`, optional \`entity\`) |
| What is on my calendar, meetings with Priya next week | \`calendar\` (\`window\`, \`with\`) |
| Anything else: a deal, a mail, a doc, a message | \`search\`, then \`fetch\` the ids that matter |
| Two names look like one person | \`review_matches\` (read only; the person decides) |
| Results look old, thin or empty | \`list_sources\` |
| One written answer with citations | \`ask\` (costs a model call) |

## What comes back

- Every result starts with an **As of** line and one line on how current the
  sources are. A source that is not current (needs sign-in, failing, behind)
  may be missing recent items: say so in your answer.
- Right under it, a line may say Searchable is bringing the index up to date after an
  update (with a percent), and a long listing with no words may say it came from
  the newest items only (\`partial\`). Both mean the answer may be incomplete: say so.
- Each result is one **thing**. \`when\` says what its date means (\`sent\`,
  \`received\`, \`starts\`, \`closes\`, \`due\`, \`edited\`) with a readable \`human\`
  form, in the person's zone (pass \`tz\` to change it). \`sources\` lists every
  tool that holds a copy, so a deal kept in two CRMs is one result; \`members\`
  has each copy's id, \`conflicts\` the fields they disagree on.
- \`fetch\` returns a thread as \`messages\` (author and day each) and an event
  with \`start\`, \`end\`, its zone and attendees with their answers.
- \`get_entity\` never guesses: when a name fits several people it returns
  \`ambiguous\` candidates. Ask the person which one, or call again with the id.

## Search filters

\`search\` takes \`query\` (a few words) and any of \`source\` (gmail, hubspot,
slack, ...), \`type\` (mail, event, meeting, deal, doc, task, message, person,
company, note), \`container\` (a channel, folder or project: \`deals\` for
#deals), \`from\`, \`with\`, \`status\` (the tool's own words: contractsent,
"in progress"), \`amount\` (>=50000), and time: \`since\`, \`until\` or
\`window\` (a span), with \`time\` saying which date they read (happened, the
default; edited; or due, a deal's close date). Time words go both ways:
today, tomorrow, yesterday, this week, next week, last week, monday (since:
the last one; window: the coming one), next 14d (ahead), 14d (behind),
2026-12-01, or a range 2026-12-01..2026-12-08. \`sort\` is best, newest,
oldest, or upcoming (from now on). Chat comes one row per conversation
(\`group: "message"\` lists each message). It says how many matched; pass
\`offset\` for the next page. An argument the tool does not take is an error;
a limit over the cap is cut to it. When little or nothing matches, the
result carries \`suggestion\`: a spelling from the person's own words, a
close name, a filter or time window to drop, with a query to run.

The \`query\` text also takes filters written inline: \`in:gmail from:priya\`,
\`type:deal is:open\`, \`is:unread\`, \`has:attachment\`, \`in:#deals\`,
\`"exact phrase"\` and \`-in:slack\`. Put each filter in one place: its field
or the query. Relaying the person's own sentence ("emails from Priya last
week")? Add \`understand: true\` and check \`understood\` and \`searchedAs\`.

## Examples

- "Where are we with Globex?" -> \`get_entity { query: "globex.com" }\` (people,
  deals with stage, amount and close date, what is coming up), then \`fetch\`
  the newest mail.
- "What did Priya last say about the renewal?" -> \`search { query: "renewal",
  from: "priya", sort: "newest" }\`, then \`fetch\` the thread and read its last message.
- "What is on my calendar with Priya next week?" -> \`calendar { window: "next week", with: "priya@globex.com" }\`.
- "What is the stage of the Globex deal and when did it change?" -> \`search { query: "globex", type: "deal" }\`: the row says the stage, since when and what it was; \`fetch\` has every step.
- "What happened with Initech since the kickoff?" -> \`timeline { entity: "Initech" }\`.
- "What changed since Monday?" -> \`changes { since: "monday" }\`.
- "Show me more" -> the same call with \`offset\` set to the number it gave.

Cite the title, the source, the date and the link of what you used.

The server also offers prompts (\`brief\`, \`catch_up\`, \`meeting_prep\`) and
resources (\`search://sources\`, \`search://entity/{name, email or domain}\`)
for apps that list them.

## If the tools are missing

Searchable's tools are not connected yet. Read ${b}/start.md and follow it, or
ask the person to open ${b}/settings/agents and click Connect.
`;
}

export function startMd(base: string): string {
  const b = base.replace(/\/+$/, "");
  return `# Set up Searchable

You are connecting yourself to Searchable, the person's own search over their
mail, calendar, deals, people and docs. It runs on their computer at ${b}.
Follow these steps in order. Do not ask the person for any password, key or
token: Searchable signs you in through their browser.

## 1. Check that Searchable is running

Fetch ${b}/api/health. It answers \`{"ok":true,...}\`. If it does not answer,
tell the person to start Searchable (\`pnpm dev\` in its folder) and stop here.

## 2. Try it on the sample first (no browser, no account)

If you are working inside the Searchable folder, this adds Searchable to you and
signs you in to the Acme sample, a made-up company, at once:

\`\`\`
pnpm run searchable install <claude-code | codex | cursor | claude-desktop> --sample --server ${b}
\`\`\`

Start a new session and call \`list_sources\`. The person signs in with
their own account later, from ${b}/settings/agents.

## 3. Their own account: let the person click Connect

Ask the person to open ${b}/settings/agents and click Connect on your card
(Claude Code, Codex, Cursor or Claude Desktop). That adds Searchable to your
settings, keeps a backup of the old file, and signs you in at once. Then skip
to step 5.

If you are working inside the Searchable folder yourself, this does the same:

\`\`\`
pnpm run searchable install <claude-code | codex | cursor | claude-desktop> --server ${b}
\`\`\`

From the command line there is no browser session to sign you in, so the first start asks the person to allow it in the browser once.

## 4. By hand, for any other agent

Add an MCP server named \`search\` with the address \`${b}/mcp\`. If you
already have a server called \`search\` that is something else, keep it and
use \`search-local\`. It signs in with OAuth the first time:

\`\`\`json
{ "mcpServers": { "search": { "type": "http", "url": "${b}/mcp" } } }
\`\`\`

- Claude Code: \`claude mcp add --scope user --transport http search ${b}/mcp\`,
  then the person types /mcp, picks search and chooses Authenticate.
- Codex: \`codex mcp add search --url ${b}/mcp\` (it opens the browser to sign in; Connect on the Agents screen signs it in with no browser).
- An agent that only runs local (stdio) servers needs the bridge in the
  Searchable folder: \`pnpm run searchable install --server ${b}\` lists what it can set up.

For when and how to use the tools, save ${b}/skill.md as a skill
(\`~/.claude/skills/search/SKILL.md\` for Claude Code, unless a skill called
search is already there).

## 5. Check that it works

New MCP servers usually show up in a new session, so the person may need to
start one. Then call the \`list_sources\` tool. It lists what is connected,
with item counts. Tell the person Searchable is ready and give one example they
can try, like "Where are we with Globex?". Claude Code, Codex, Cursor and
Claude Desktop also show as Connected on ${b}/settings/agents.
`;
}

export function llmsTxt(base: string): string {
  const b = base.replace(/\/+$/, "");
  return `# Searchable

> A personal search app that runs on the person's own computer. It indexes
> the tools they connect (mail, calendar, CRM, docs, issues, chat, meeting
> notes) and answers over MCP, a REST API and a command line. Read only.

## For agents

- [Set up Searchable](${b}/start.md): connect yourself to this Searchable in four steps.
- [Searchable skill](${b}/skill.md): when to use Searchable and how to use each tool.
- MCP server: ${b}/mcp (Streamable HTTP, OAuth 2.1 with dynamic client registration and PKCE).
- REST API: ${b}/api/v1, described at ${b}/api/openapi.json (same OAuth, resource ${b}/api/v1).
- [Skills index](${b}/.well-known/agent-skills/index.json)

## Tools

- search: one result per thing across every connected source, with filters, time (both ways), sort and pages.
- fetch: one item in full: a thread as messages with author and time, an event with its attendees.
- get_entity: who a person or company is: their people, deals, what is coming up; candidates when a name is ambiguous.
- timeline: what happened with a person, company or topic, in order.
- changes: what is new, changed (each field before and after) or removed since a time.
- calendar: events in a window, with local times.
- list_sources: what is connected, per account, and how current it is.
- review_matches: possible duplicates waiting for the person (read only).
- ask: one answer with citations, from the person's items only.

Every result starts with when it was true (As of) and how current each source is.
`;
}

export function skillsIndex(base: string): string {
  const b = base.replace(/\/+$/, "");
  const skill = skillMd(b);
  return `${JSON.stringify({
    $schema: "https://schemas.agentskills.io/discovery/0.2.0/schema.json",
    skills: [{ name: "search", type: "skill-md", description: DESCRIPTION, url: `${b}/.well-known/agent-skills/search/SKILL.md`, digest: `sha256:${createHash("sha256").update(skill).digest("hex")}` }],
  }, null, 2)}\n`;
}

export function setupSentence(base: string): string {
  return `Set up Searchable for me with ${base.replace(/\/+$/, "")}/start.md`;
}
