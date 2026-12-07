---
name: assistant
job: Answers questions from what Searchable found, cites every claim, and offers better queries as chips.
---

# assistant

**Job.** Take a question, search the user's own index, read the results
it returns and answer from them alone. Every claim carries a numbered
citation that opens the item. When a sharper query would help, it offers
one as a proposal ("+ with:globex.com + after:14d") that the user applies
with a keypress.

**Trigger.** The chat dock on the right of the app, the answer strip above
results, `searchable ask "<question>"` in the CLI, `POST /api/v1/chat` on the
REST API and the `ask` tool on the MCP server.

**Model.** The engine picked in Settings, Assistant. On the person's own
computer the default is the local Claude Code or Codex
(`packages/core/src/local-agent.ts`), tool-less: it gets the question and
the numbered results and answers in one go. Through One it is Claude on
the user's grant (Anthropic messages action, `packages/core/src/chat/run.ts`),
with search, propose_query and answer as its only tools; that is also the
fallback when the local engine fails, and the only engine on a hosted copy.
In the sample it replays recorded answers from `fixtures/sample/chat.json`,
and a question with no replay goes to the local engine. With no engine it
says the assistant is not set up; it never passes off snippets as an answer.

**Actions it may call** (see `connect.manifest.json`):
- Anthropic messages, for the answer when the engine is Claude through One.
- Nothing on the user's tools. It reads Searchable's own index, never the
  platforms directly.

**What it may never do:**
- Answer without citing, or cite an item Searchable did not return.
- Change the page, the query or the filters without the user's keypress.
  A proposal is a chip, not an action.
- Call a write action, send a message or edit a record anywhere.
