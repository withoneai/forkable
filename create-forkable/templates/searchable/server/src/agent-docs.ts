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

## Use the \`sh\` tool

Searchable gives you two tools. \`sh\` is a small read-only shell over the
index: one command per call, no pipes, plain-text answers. \`ask\` writes one
cited answer with a model; prefer \`sh\` when you write the answer yourself.
Start with \`sh help\`, then \`ls /sources\` (who the person is, how current
each tool is) and \`ls /\` (the kinds it holds, with counts).

| The person asks | Command |
|---|---|
| Who is X, what do we know about a company | \`cat /people/<name or email>\`, \`cat /companies/<name or domain>\` |
| What happened with X, in order | \`timeline <who or what>\` |
| What changed since Monday | \`ls /changes --since monday\` (\`--entity <who>\` for one) |
| What is on my calendar, meetings with Priya next week | \`ls /calendar next week --with priya\` |
| Anything else: a deal, a mail, a doc, a message | \`find "<words>" [/mail] [--flags]\`, then \`cat /items/<id>\` |
| One line in a long thread | \`grep "<words>" /items/<id>\` |
| Mail awaiting my reply | \`find is:unanswered --since 14d\` |
| Open issues, what is overdue | \`find /issues is:open --sort newest\`, \`find is:overdue\` |
| The newest of one kind | \`ls /mail\`, \`ls /deals\`, \`ls /issues\`, ... |
| Two names look like one person | \`ls /review\` (read only; the person decides) |
| Every filter and time word | \`cat /guide\` |

## What comes back

- Every answer starts with an **As of** line (the time, the zone and where the
  zone came from) and one line on how current the sources are. A source that is
  not current (needs sign-in, failing, behind) may be missing recent items: say
  so in your answer. A line under it may say the index is catching up after an
  update, or that a listing came from the newest items only: say so too.
- A listing is one line per row: the title, the tool and kind, when (sent,
  starts, closes, due, edited) in the person's zone, two names and the id, then
  a short snippet. \`cat /items/<id>\` has the full text, every attendee and
  their answers, a deal's fields and how they changed.
- A long answer stops near 20,000 characters, says which rows it shows of the
  true total, and ends with the exact next command alone on its own line
  (\`--offset N\`; \`ls /changes\` also prints a \`--cursor C\` command to poll
  later). Run it as printed.
- A name that fits several people returns the candidates, never a guess: ask
  the person which one, or \`cat\` the id.
- A wrong command or flag answers with a one-line fix.

## Flags (find, grep in a folder, ls /<kind>)

\`--from\` and \`--with\` (a name, email, domain, or \`me\` for the person),
\`--source\` (gmail, hubspot, slack, ...), \`--type\` (mail, event, meeting,
deal, doc, task, message, person, company, note; meeting is events and meeting
notes together), \`--container\` (a channel, folder or project), \`--status\`
(the tool's own words, like "in progress"), \`--amount\` (">=50000"),
\`--since\`, \`--until\`, \`--window\` (a date 2026-10-01, a span 14d, words
like yesterday, monday, last week, next 14d, or a range
2026-12-01..2026-12-08), \`--time edited|due\`, \`--sort best|newest|oldest|upcoming\`,
\`--group message\` (chat per message), \`--raw\` (one row per tool record),
\`--understand\` (read the words as the person's own sentence), \`--tz\`,
\`--limit\`, \`--offset\`. Inline filters work in the words too:
\`is:unanswered\` (mail awaiting the person's reply), \`is:open\`, \`is:overdue\`,
\`is:unread\`, \`from:priya\`, \`in:#deals\`, \`"exact phrase"\`. \`help find\` lists
every flag and \`is:\` word.

## Examples

- "Where are we with Globex?" -> \`cat /companies/globex.com\`, then \`cat /items/<id>\` of the newest mail.
- "What did Priya last say about the renewal?" -> \`find "renewal" /mail --from priya --sort newest\`, then \`cat /items/<id>\`.
- "What is on my calendar with Priya next week?" -> \`ls /calendar next week --with priya@globex.com\`.
- "What is the stage of the Globex deal?" -> \`find globex /deals\`: the row says the stage; \`cat\` it for every step.
- "What happened with Initech since the kickoff?" -> \`timeline Initech\`.
- "What changed since Monday?" -> \`ls /changes --since monday\`.
- "Who have I not replied to?" -> \`find is:unanswered --since 7d\`.
- "Which issues are overdue?" -> \`find /issues is:overdue\`.
- "What is on my calendar tomorrow, New York time?" -> \`ls /calendar tomorrow --tz America/New_York\`.

Cite the title, the source, the date and the link of what you used.

The server also offers prompts (\`brief\`, \`catch_up\`, \`meeting_prep\`) and
resources (\`searchable://sources\`, \`searchable://entity/{name, email or domain}\`;
the older \`search://\` addresses still answer) for apps that list them. The
older tools (\`search\`, \`fetch\`, \`get_entity\`, ...) still answer when called
by name, for setups that use them.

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

Start a new session and run \`sh ls /sources\`. The person signs in with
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
start one. Then run \`sh ls /sources\` (the \`sh\` tool with that command). It lists what is connected,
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

- sh: a read-only shell over the index, one command per call: ls / (kinds), ls /sources, find "<words>" [/<kind>] [--flags], cat /items/<id>, cat /people/<name>, cat /companies/<name>, timeline <who or what>, ls /calendar [window], ls /changes [--since], ls /review, grep "<words>" /items/<id>, help, cat /guide.
- ask: one answer with citations, from the person's items only.

Every answer is plain text that starts with when it was true (As of) and how current each source is.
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
