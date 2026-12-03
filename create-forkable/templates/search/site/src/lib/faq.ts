// Single source for the FAQ section's copy. Mirrored by hand into the
// FAQPage JSON-LD in index.html, the way the rest of this page's copy is
// mirrored into its meta tags. Keep the two in sync when either changes.
export const FAQ_ITEMS: { q: string; a: string }[] = [
  {
    q: "What does Search actually index?",
    a: "Whatever you connect: HubSpot, Attio, Gmail, Outlook Mail, Google Calendar, Outlook Calendar, Notion, Linear, Slack, Teams, Granola and Intercom ship as built-in profiles. Settings can turn any other tool in One into a profile too.",
  },
  {
    q: "Does it read my data, or just index it?",
    a: "It keeps a searchable copy of what each source is told to read, scoped to your own Connect grant, and that index lives only in the Postgres you point it at. To rank by meaning, sort by priority and answer questions, Search sends text through One to the embedding model and Jev, and sends your question and the results it uses to the AI you pick (Claude Code or Codex on your computer, or Claude through One). The full list is in docs/privacy.md in the repo.",
  },
  {
    q: "What does it run on?",
    a: "macOS and Linux (x64 and arm64), with Node 22.23.4 or later. Postgres and pgvector come with it. Windows is untested.",
  },
  {
    q: "Can I use Supabase instead of a local database?",
    a: "Yes. Search runs on an embedded local Postgres by default, or any Postgres connection string, Supabase included. Same schema either way.",
  },
  {
    q: "What if a tool I use isn't in the list?",
    a: "Add it from Settings. Pick the platform from One's catalog, Search proposes a mapping profile, you confirm the fields and schedule, and indexing starts as soon as you save.",
  },
  {
    q: "How does the AI panel avoid making things up?",
    a: "It is told to answer only from the rows your search returned, and every answer cites which of those rows it used, so you can check each claim. When the rows do not say it, it says it could not find it. Narrowing the question narrows the search behind it.",
  },
];
