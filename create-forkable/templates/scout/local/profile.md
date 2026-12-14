---
for: "{{FOR}}"
in: "{{IN}}"
---

# Local profile

This fork is for **{{FOR}}**, in **{{IN}}**.

`npm create forkable` wrote the two fields above from `--for` and `--in`.
Scout already works underneath (hunts, rule checks with quotes, people and
checked emails, drafts, CRM push, the CLI and MCP). What a local pass should
still set:

- **Who hunts, specifically.** Not "{{FOR}}" in general: the one person
  whose week this fork should feel built for. An agency owner filling a
  client's pipeline, a founder doing their first 50 sales emails, a
  recruiter looking for hiring managers.
- **What they sell and to whom.** Write it in Your pitch inside Scout, or
  here, so the first hunt has a good sentence to start from.
- **Which apps matter locally.** Scout ships with Exa, Firecrawl, Apollo,
  Hunter, ZeroBounce, Gmail, HubSpot and Attio. Which of these do {{FOR}}
  in {{IN}} use, and which data source do they trust instead? Each new one
  is a change to `one.connect.ts` and `server/src/engine/apps.ts`.
- **Rules of the market.** Countries to leave out, words that mean a
  company is a competitor, and any sending rules (for example, no cold
  email to Germany).

Leave the placeholders in place until a GTM skill or a human fills them
in. Nothing in this file is sent anywhere. The coding agent reads it.
