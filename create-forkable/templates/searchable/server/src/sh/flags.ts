// The one table of sh's flags: which flags each verb takes, the tool argument each becomes, one line
// about each, and the is: words. The parser (index.ts) and every help text (guide.ts) read this file,
// so the help can never list a flag the parser refuses or miss one it takes (N5).

import { IS_VALUES } from "@searchable/core/query/parse";

/** Which flags each verb takes, and the tool argument each one becomes ("" = read by sh itself). */
export const SEARCH_FLAGS: Record<string, string> = { source: "source", type: "type", container: "container", in: "container", from: "from", with: "with", since: "since", until: "until", window: "window", time: "time", status: "status", amount: "amount", sort: "sort", tz: "tz", understand: "understand", exact: "", raw: "consolidate", group: "group", debug: "debug", limit: "limit", offset: "offset" };
export const FLAGS: Record<string, Record<string, string>> = {
  find: SEARCH_FLAGS,
  cat: { offset: "offset", "max-chars": "max_chars", last: "last", "raw-text": "raw_text", tz: "tz" },
  timeline: { limit: "limit", upcoming: "upcoming", tz: "tz", entity: "entity", query: "query", item: "item" },
  calendar: { window: "window", with: "with", query: "query", others: "others", tz: "tz", limit: "limit", offset: "offset" },
  changes: { since: "since", entity: "entity", query: "query", source: "source", cursor: "cursor", tz: "tz", limit: "limit", offset: "offset" },
  review: { limit: "limit", offset: "offset" },
  sources: { tz: "tz" },
};
/** Flags that take no value. */
export const BOOL = new Set(["others", "raw", "raw-text", "understand", "exact", "help", "debug"]);
/** Flags kept for old habits, never shown in help (in = --container, exact = the default). */
export const HIDDEN = new Set(["in", "exact"]);

/** One line about each flag, for help and the guide. A test checks every flag in FLAGS has one. */
export const FLAG_ABOUT: Record<string, string> = {
  from: 'sent or written by: a name, email, domain, or me ("me" is the person)',
  with: "involving them: a name, email, domain, or me",
  source: "one tool: gmail, hubspot, slack ... (ls /sources names them)",
  type: "mail, event, meeting, deal, doc, task, message, person, company, note (meeting = events and meeting notes together)",
  container: "a channel, folder or project (also in:#deals in the words)",
  since: "from a time: 2026-10-01, 14d, 2h, 90m, 3mo, today, yesterday, monday, last week",
  until: "before a time, the same words",
  window: "a span, also ahead: today, next 7d, next week, next 3mo, 2026-12-01..2026-12-08",
  time: "which date --since and --until read: happened (default), edited or due",
  status: 'a tool\'s own status words, or open / closed: --status "in progress"',
  amount: 'an amount: --amount ">=50000", --amount 10000..50000',
  sort: "best (default), newest (latest up to now), oldest, upcoming (from now on)",
  tz: "the reader's time zone, an IANA name: --tz Asia/Qatar",
  understand: 'read the words as a sentence: find "mail from priya last week" --understand',
  raw: "one row per tool record, copies not folded into one",
  group: "message: chat lists each message, not one row per conversation",
  debug: "for testing: why each row matched (words or meaning), its ranks and distance, and where the time went",
  limit: "how many rows (find and ls up to 50, ls /changes up to 100)",
  offset: "where a page starts; every cut answer prints the exact next command",
  "max-chars": "how much text cat reads (up to 15000)",
  last: "a thread: start at its newest N messages (cat /items/<id> --last 2); too long for one answer, each gets a share from the newest",
  "raw-text": "a thread's messages as stored: with the earlier mail each reply quotes and every link whole",
  upcoming: "how many coming-up rows a timeline shows (up to 20)",
  entity: "a person or company: a name, email, domain or id (instead of the subject: timeline --entity Priya)",
  query: "words about a topic (instead of the subject: timeline --query \"pilot launch\")",
  item: "an item id: its thread (instead of the subject: timeline --item itm_...)",
  others: "add colleagues' calendars the person can see but is not invited to",
  cursor: "the cursor an earlier ls /changes printed: only what came after it",
  in: "same as --container",
  exact: "the default; kept for old habits",
  help: "this verb's help",
};

/** What each is: word finds. A test checks every core IS_VALUES word has a line. */
export const IS_ABOUT: Record<string, string> = {
  unanswered: "mail threads where a person (not an automated sender) wrote last: awaiting the person's reply",
  "awaiting-reply": "the same as is:unanswered",
  open: "issues, tasks and deals not done yet",
  overdue: "issues, tasks and deals still open past their due or close date",
  unread: "mail the person has not read",
  vip: "in the VIPs priority",
  "needs-you": "in the Needs you priority",
  waiting: "in the Waiting priority",
  mine: "the person owns, wrote, organized or is assigned it",
  upcoming: "events still ahead",
  past: "already happened",
};

/** The is: words in the order core reads them, each with its line. */
export const isLines = (): string[] => IS_VALUES.map((v) => `is:${v}`.padEnd(20) + (IS_ABOUT[v] ?? ""));

/** "--from --with ..." for a verb, from the same table the parser uses. */
export const flagNames = (verb: keyof typeof FLAGS): string[] => Object.keys(FLAGS[verb]!).filter((k) => !HIDDEN.has(k)).map((k) => `--${k}`);

/** Every flag a verb takes with its line, for help <verb>. */
export const flagLines = (verb: keyof typeof FLAGS): string[] => Object.keys(FLAGS[verb]!).filter((k) => !HIDDEN.has(k)).map((k) => `  --${k}${BOOL.has(k) ? "" : " <value>"}`.padEnd(22) + (FLAG_ABOUT[k] ?? ""));
