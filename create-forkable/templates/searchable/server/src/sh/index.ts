// sh: a small read-only shell over the person's index, driven by one command string (like Run's sh).
// It replaces nine lookup tools with commands an agent already knows (ls, cat, find, grep, timeline,
// help) over a virtual tree. Every command is parsed here, mapped to the arguments of one of the
// existing tool handlers and run through that handler, so a result can never drift from the tool
// it stands for: this file only reads the handler's answer and lays it out as plain text.
//
//   /                        what the index holds, by kind
//   /sources                 connected tools, how current, who the person is
//   /<kind>                  /mail /events /meeting-notes /notes /docs /issues /chat /deals /people /companies
//   /items/<id>              one item in full
//   /people/<x>, /companies/<x>          a card; /people/<x>/timeline its timeline
//   /calendar[/<window>]     events, soonest first
//   /changes                 new, changed, removed
//   /review                  possible duplicates
//   /guide                   how to use this
//
// The command is data: nothing is executed, no path leaves this tree, and every value reaches the
// database only as an argument of a handler (parameters, never SQL text).

import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { GUIDE, HELP, verbHelp } from "./guide.js";
import { BOOL, FLAGS, HIDDEN } from "./flags.js";

/** Runs one of the server's tool handlers by name with already-chosen arguments. */
export type ToolCall = (name: string, args: Record<string, unknown>) => Promise<CallToolResult>;
export interface ShOut { text: string; error?: boolean }
export interface ShCtx {
  call: ToolCall;
  /** The data note every answer with indexed text ends with, and the guard that keeps item text from forging it. */
  dataNote: string;
  guard: (t: string) => string;
  oneLine: (s: string) => string;
  /** "5 days ago, Tue 1 Dec 10:02" in a zone. */
  human: (iso: string, tz: string, dateOnly?: boolean) => string;
  /** "started" for an event already begun, else the kind word as given (A8). */
  whenWord: (kind: string, at: string) => string;
  platformName: (p: string) => string;
}

/** No answer past about this many characters; the rest is the next page. */
export const SH_CAP = 20_000;
const SNIPPET = 140;

// ---------- the tree ----------

/** Each kind folder: the type filter it stands for and the word list_sources counts it under. */
export const FOLDERS: Record<string, { type: string; word: string; about: string }> = {
  mail: { type: "mail", word: "mail", about: "mail threads" },
  events: { type: "event", word: "event", about: "calendar events" },
  "meeting-notes": { type: "meeting_note", word: "meeting notes", about: "meeting notes" },
  notes: { type: "note", word: "note", about: "notes" },
  docs: { type: "doc", word: "doc", about: "docs and pages" },
  issues: { type: "task", word: "issue", about: "issues and tasks" },
  chat: { type: "message", word: "message", about: "chat messages" },
  deals: { type: "deal", word: "deal", about: "deals" },
  people: { type: "person", word: "person", about: "people" },
  companies: { type: "company", word: "company", about: "companies" },
};
const FOLDER_ALIAS: Record<string, string> = { email: "mail", emails: "mail", threads: "mail", event: "events", meetings: "events", "meeting_notes": "meeting-notes", note: "notes", doc: "docs", pages: "docs", tasks: "issues", issue: "issues", task: "issues", messages: "chat", message: "chat", slack: "chat", deal: "deals", person: "people", contacts: "people", company: "companies" };
const TOP = ["sources", ...Object.keys(FOLDERS), "items", "calendar", "changes", "review", "guide"];
const COMMANDS = ["ls", "cat", "find", "grep", "timeline", "help"] as const;

/** Commands agents reach for that sh does not have, with the one to use. */
const INSTEAD: Record<string, string> = {
  cd: "There is no cd: use full paths, for example ls /mail.",
  pwd: "There is no working directory: use full paths, starting with ls /.",
  tree: "Try ls /, then ls /<kind>.",
  head: "cat /items/<id> --max-chars 2000 reads the start of an item.",
  tail: "cat /items/<id> --offset N reads from a point; a long answer prints the exact command for the next part.",
  less: "Use cat.", more: "Use cat.", man: "Use help.",
  search: 'Use find "<words>".', rg: 'Use grep "<words>" /items/<id>, or find "<words>".',
  echo: "sh only reads the index.", curl: "sh has no network.", wget: "sh has no network.",
  rm: "sh is read only.", mv: "sh is read only.", cp: "sh is read only.", touch: "sh is read only.",
  fetch: "Use cat /items/<id>.", get_entity: "Use cat /people/<name> or cat /companies/<name>.",
  calendar: "Use ls /calendar [today|next week].", changes: "Use ls /changes [--since 1d].",
  list_sources: "Use ls /sources.", review_matches: "Use ls /review.", ask: "ask is its own tool, not an sh command.",
};

// ---------- parsing ----------

/** Splits like a shell: spaces, single and double quotes, backslash escapes. Refuses pipes and redirects. */
export function tokenize(line: string): { args: string[] } | { error: string } {
  const args: string[] = [];
  let cur = "", has = false;
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!;
    if (quote) {
      if (c === quote) quote = null;
      else if (c === "\\" && quote === '"' && i + 1 < line.length) cur += line[++i];
      else cur += c;
      continue;
    }
    if (c === '"' || c === "'") { quote = c; has = true; continue; }
    if (c === "\\" && i + 1 < line.length) { cur += line[++i]; has = true; continue; }
    if (/\s/.test(c)) { if (has) args.push(cur); cur = ""; has = false; continue; }
    if ("|;&<>`".includes(c) || (c === "$" && line[i + 1] === "(")) {
      return { error: `sh runs one command per call: no pipes, redirects or ; (found "${c === "$" ? "$(" : c}"). Call sh again for the next command; to narrow, add flags like --from or --since.` };
    }
    cur += c; has = true;
  }
  if (quote) return { error: `Unclosed ${quote} quote. Close it, for example: find "globex renewal"` };
  if (has) args.push(cur);
  return { args };
}

/** The value of a flag: a string, or true for a flag that takes none. */
type Flags = Map<string, string | true>;

/** --name value, --name=value, and the boolean flags; everything else is positional. */
export function splitFlags(args: string[]): { pos: string[]; flags: Flags } | { error: string } {
  const pos: string[] = [];
  const flags: Flags = new Map();
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    const m = /^--?([a-z][a-z-]*)(?:=(.*))?$/i.exec(a);
    // a negative number or a "-" inside words stays a word
    if (!m || /^-\d/.test(a)) { pos.push(a); continue; }
    const name = m[1]!.toLowerCase().replace(/_/g, "-");
    if (m[2] !== undefined) { flags.set(name, m[2]); continue; }
    if (BOOL.has(name)) { flags.set(name, true); continue; }
    const v = args[i + 1];
    if (v === undefined || /^--[a-z]/i.test(v)) return { error: `--${name} needs a value, for example --${name} ${EXAMPLE[name] ?? "<value>"}.` };
    flags.set(name, v);
    i++;
  }
  return { pos, flags };
}
const EXAMPLE: Record<string, string> = { since: "7d", until: "today", window: '"next 7d"', from: "me", with: "globex.com", source: "gmail", type: "mail", sort: "newest", limit: "20", offset: "20", "max-chars": "4000", tz: "Asia/Qatar", status: '"in progress"', amount: '">=50000"', container: "deals", time: "edited", group: "message", cursor: "<cursor>", entity: "Priya", query: '"pilot"', upcoming: "10" };

// FLAGS (which flags each verb takes) lives in flags.ts, shared with every help text.
/** A flag an agent reaches for on the wrong verb, with the command that does take it. */
const TIME_SPAN = "For what happened with someone or something in a span: find --with <who> --since 7d --sort newest (or find \"<words>\" --since 7d). For what changed about them: ls /changes --entity <who> --since 7d.";
const ELSEWHERE: Record<string, Record<string, string>> = {
  timeline: { since: TIME_SPAN, until: TIME_SPAN, window: TIME_SPAN, sort: "A timeline is always coming up first, then earlier, newest first.", with: "Name the subject itself: timeline <who>.", from: "Name the subject itself: timeline <who>." },
  changes: {
    until: "ls /changes looks back from --since to now. For a span that ends earlier: find --since <from> --until <to> --time edited --sort newest.",
    window: "ls /changes takes --since. For what is ahead: ls /calendar <window>.",
    with: "Use --entity <who>.", from: "Use --entity <who>.", type: "ls /changes covers every kind. For one kind: find /<kind> --since 7d --time edited --sort newest.",
    sort: "ls /changes is always newest first.",
  },
  calendar: { since: 'Use the window: ls /calendar "2026-12-01..2026-12-08", or ls /calendar next 14d.', until: 'Use the window: ls /calendar "2026-12-01..2026-12-08".', from: "Use --with <who>.", sort: "ls /calendar is always soonest first." },
  cat: { limit: "cat takes --max-chars N for how much text and --offset N for where to start." },
};
const NUMERIC = new Set(["limit", "offset", "max_chars", "upcoming", "last"]);

/** Flags into tool arguments, or the one-line fix for a flag this verb does not take. */
function toArgs(verb: keyof typeof FLAGS, flags: Flags, shown: string): Record<string, unknown> | { error: string } {
  const table = FLAGS[verb]!;
  const out: Record<string, unknown> = {};
  for (const [name, v] of flags) {
    if (name === "help") continue;
    if (!(name in table)) {
      const instead = ELSEWHERE[verb]?.[name];
      if (instead) return { error: `${shown} has no --${name}. ${instead}` };
      const near = nearest(name, Object.keys(table), 2);
      return { error: `${shown} has no --${name}.${near.length ? ` Did you mean ${near.map((n) => `--${n}`).join(" or ")}?` : ""} It takes: ${Object.keys(table).filter((k) => !HIDDEN.has(k)).map((k) => `--${k}`).join(" ")}.` };
    }
    const key = table[name]!;
    if (!key) continue;
    if (key === "consolidate") { out.consolidate = false; continue; }
    if (BOOL.has(name)) { out[key] = v === true || /^(1|true|yes)$/i.test(String(v)); continue; }
    if (v === true) return { error: `--${name} needs a value.` };
    if (NUMERIC.has(key)) {
      if (!/^\d+$/.test(v)) return { error: `--${name} takes a whole number, for example --${name} ${EXAMPLE[name] ?? "20"}.` };
      out[key] = Number(v);
      continue;
    }
    out[key] = v;
  }
  return out;
}

/** A %20 in a path reads as a space; a lone % stays as typed (never a crash). */
const decode = (s: string) => { try { return decodeURIComponent(s); } catch { return s; } };
const segments = (path: string) => path.split("/").filter((s) => s && s !== ".");
/** A path that climbs (..) names nothing in the tree. */
const climbs = (path: string) => path.split("/").some((s) => s === "..");
const noSuchPath = (path: string) => `No such path: ${path}. Paths have no ..: use full paths like /mail or /items/<id>. ls / lists the folders.`;
const quoteArg = (a: string) => (/^[\w./:@>=<+-]+$/.test(a) && !a.startsWith("--") ? a : /^--/.test(a) ? a : `"${a.replace(/(["\\])/g, "\\$1")}"`);

/** The same command with --offset (or --cursor) set to a new value: the exact next command an answer prints. */
export function nextCommand(args: string[], flag: "offset" | "cursor" | "group", value: string | number, drop: string[] = []): string {
  const out: string[] = [];
  const gone = new Set([flag, ...drop]);
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    const m = /^--?([a-z][a-z-]*)(?:=(.*))?$/i.exec(a);
    if (m && !/^-\d/.test(a)) {
      const name = m[1]!.toLowerCase();
      const takesValue = m[2] === undefined && !BOOL.has(name);
      if (gone.has(name)) { if (takesValue) i++; continue; }
      // --name=value keeps its value quoted the way the shell reads it
      out.push(m[2] !== undefined ? `--${name}=${quoteArg(m[2])}` : a);
      if (takesValue && i + 1 < args.length) out.push(quoteArg(args[++i]!));
      continue;
    }
    out.push(quoteArg(a));
  }
  return [...out, `--${flag}`, quoteArg(String(value))].join(" ");
}
/** The command a "More" line runs, alone on its line so it can be copied whole (N1, N8). */
const nextLine = (lead: string, cmd: string) => `${lead}\n${cmd}`;
/** The flags as typed, less some, ready to append to a command. */
function flagArgs(flags: Map<string, string | true>, drop: string[]): string[] {
  const out: string[] = [];
  for (const [k, v] of flags) { if (drop.includes(k) || k === "help") continue; out.push(`--${k}`); if (v !== true) out.push(quoteArg(v)); }
  return out;
}
/** is: words that cover one kind or a few, and what to call them (A5). */
const IS_SCOPE: Record<string, { kinds: string[]; about: string }> = {
  unanswered: { kinds: ["mail"], about: "mail threads" },
  "awaiting-reply": { kinds: ["mail"], about: "mail threads" },
  overdue: { kinds: ["issues", "deals"], about: "issues, tasks and deals" },
  upcoming: { kinds: ["events"], about: "calendar events" },
};

function distance(a: string, b: string) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0]![j] = j;
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++) d[i]![j] = Math.min(d[i - 1]![j]! + 1, d[i]![j - 1]! + 1, d[i - 1]![j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length]![b.length]!;
}
/** The closest names, substring hits first, then by edit distance. */
export function nearest(want: string, names: string[], n = 3): string[] {
  const w = want.toLowerCase();
  return [...new Set(names)]
    .map((name) => { const l = name.toLowerCase(); return { name, score: l === w ? -2 : l.startsWith(w) || w.startsWith(l) ? -1 : distance(w, l) / Math.max(w.length, l.length) }; })
    .filter((x) => x.score < 0.6).sort((a, b) => a.score - b.score).slice(0, n).map((x) => x.name);
}

const fail = (text: string): ShOut => ({ text, error: true });

// ---------- turning a tool's answer into shell text ----------

const textOf = (r: CallToolResult) => r.content.map((c) => (c.type === "text" ? c.text : "")).join("\n");
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const sc = (r: CallToolResult): any => r.structuredContent ?? {};

/**
 * A tool's own text names the tool calls an agent would make next ("call fetch with id X and offset N").
 * In the shell those are commands, so each hint is said as the command to run. `cmd` is this call's
 * own command line, for "the same again with a new offset".
 */
export function toShellWords(t: string, o: { args?: string[]; entityId?: string; nextCursor?: string; pollArgs?: string[] } = {}): string {
  let s = t
    // every next page is the exact command, alone on its own line (N1, N8)
    .replace(/More: call (?:search|calendar|changes|review_matches) again with the same arguments and offset (\d+)\.?/g, (_m, n: string) => (o.args ? nextLine("Next page:", nextCommand(o.args, "offset", n)) : `More: the same command with --offset ${n}`))
    .replace(/More: call changes again with cursor (\S+?)\.?$/gm, (_m, c: string) => nextLine("Next page:", nextCommand(o.pollArgs ?? ["ls", "/changes"], "cursor", c)))
    .replace(/^To poll for what comes next: changes with cursor (\S+)$/gm, (_m, c: string) => nextLine("Later, for only what comes after this:", nextCommand(o.pollArgs ?? ["ls", "/changes"], "cursor", c)))
    .replace(/Truncated: call fetch with id (\S+) and offset (\d+) for the rest\./g, (_m, id: string, n: string) => nextLine("Truncated. For the rest:", `cat /items/${id} --offset ${n}`))
    .replace(/ The conversation, newest first: call search with container ("(?:[^"\\]|\\.)*"), group message, sort newest\./g, (_m, c: string) => nextLine(" The conversation, newest first:", `find --container ${c} --group message --sort newest`))
    .replace(/^Rest of message (\d+): call fetch with id (\S+), offset (\d+) and max_chars (\d+)\.$/gm, (_m, n: string, id: string, o: string, c: string) => nextLine(`Rest of message ${n}:`, `cat /items/${id} --offset ${o} --max-chars ${c}`))
    .replace(/^Messages (\d+) to (\d+) did not fit: call fetch with id (\S+), offset (\d+) and max_chars (\d+)\.$/gm, (_m, a: string, b: string, id: string, o: string, c: string) => nextLine(`Messages ${a} to ${b} did not fit:`, `cat /items/${id} --offset ${o} --max-chars ${c}`))
    .replace(/^Earlier messages: call fetch with id (\S+)\.$/gm, (_m, id: string) => nextLine("Earlier messages:", `cat /items/${id}`))
    .replace(/ The text as stored: call fetch with id (\S+) and raw text\./g, (_m, id: string) => nextLine(" The text as stored:", `cat /items/${id} --raw-text`))
    .replace(/^Newest messages: call fetch with id (\S+) and last (\d+)\.$/gm, (_m, id: string, n: string) => nextLine("Or only the newest messages:", `cat /items/${id} --last ${n}`))
    .replace(/ More after these: call changes again with cursor\./g, o.nextCursor ? ` More after these: ls /changes --cursor ${o.nextCursor}` : " More after these: ls /changes --cursor <nextCursor>.")
    .replace(/To run it: search \{ query: ("(?:[^"\\]|\\.)*") \}\./g, (_m, q: string) => `To run it: find ${q}`)
    .replace(/For the full history in order, call timeline with this id\./g, o.entityId ? `For the full history in order: timeline ${o.entityId}` : "For the full history in order: timeline <id>")
    .replace(/call again with the id for one of them/g, "cat /people/<id> for one of them")
    .replace(/or call again with an id, email or domain/g, "or cat /people/<id> with one of the ids below")
    .replace(/Call get_entity with it\./g, "Read it with cat /people/<id>.")
    .replace(/or call get_entity/g, "or cat /people/<id>")
    .replace(/\(raise upcoming, up to 20, or use calendar\)/g, "(add --upcoming 20, or ls /calendar)")
    .replace(/ For those, search with with: ("[^"]*"), sort: "newest"(?: and until: "([^"]+)")?\./g, (_m, w: string, u?: string) => `\nFor those:\nfind --with ${w} --sort newest${u ? ` --until ${u}` : ""}`)
    .replace(/ For those, search with query: ("[^"]*"), sort: "newest"(?: and until: "([^"]+)")?\./g, (_m, q: string, u?: string) => `\nFor those:\nfind ${q} --sort newest${u ? ` --until ${u}` : ""}`)
    .replace(/ For those, call timeline again with item (\S+) and limit (\d+)\./g, (_m, id: string, n: string) => `\nFor those:\ntimeline --item ${id} --limit ${n}`)
    .replace(/use search with query and with/g, 'use find "<words>" --with <who>')
    .replace(/raise limit or narrow since/g, "add --limit N or a later --since")
    .replace(/use calendar or search with sort upcoming/g, "use ls /calendar, or find with --sort upcoming")
    .replace(/others: true includes them/g, "--others includes them")
    .replace(/\(group: "message" lists each\)/g, "(--group message lists each)")
    .replace(/call with a smaller limit/g, "add a smaller --limit")
    .replace(/\(list_sources\)/g, "(ls /sources)")
    .replace(/check list_sources/g, "check ls /sources")
    .replace(/Try search with fewer words/g, "Try find with fewer words")
    .replace(/\((fetch)\)/g, "(cat the id)")
    .replace(/Pass it as item for its thread, or fetch it\./g, "Use timeline <id> for its thread, or cat /items/<id>.")
    .replace(/Pass it as entity, or call get_entity\./g, "Use timeline <id>, or cat /people/<id>.")
    .replace(/Try query instead\./g, 'Try timeline --query "<words>".')
    .replace(/or search for the words\./g, 'or find "<words>".')
    .replace(/^Item not found\.$/m, "Item not found. Ids come from find, ls /<kind> and timeline; cat /items/<id> reads one.")
    .replace(/^nextCursor: .*$/m, "");
  // the tool's own field names in its errors read as the flags they came from
  s = s.replace(/^(max_chars|last|limit|offset|upcoming|window|since|until|tz|with|from|source|type|query|cursor|entity|status|amount|container|time|sort|group): /m, (_m, k: string) => `--${k.replace(/_/g, "-")}: `);
  return s;
}

/** A tool error as shell text. */
function errorOut(r: CallToolResult, o: Parameters<typeof toShellWords>[1] = {}): ShOut {
  return fail(toShellWords(textOf(r), o).replace(/^Input validation error: Invalid arguments for tool \w+: /, ""));
}

/** One compact line (and a snippet line) per list row, laid out from the row the tool returned. */
function rowLines(rows: any[], start: number, tz: string, ctx: ShCtx, withSnippet: boolean, eachMessage = false): string[] {
  return rows.map((r, i) => {
    const w = r.when ?? {};
    // A8: the same words cat and timeline use: one relative rule, and "started" for an event already begun
    const when = w.at ? `${w.kind ? `${ctx.whenWord(w.kind, w.at)} ` : ""}${ctx.human(w.at, tz, !!w.dateOnly)}` : "date unknown";
    const kind = FOLDERS_BY_KIND[r.kind] ?? r.kind;
    // A12: a copy in another account of the same tool is not "also in" that tool (it named the tool the row is from)
    const also = Array.isArray(r.also) ? [...new Set((r.also as string[]).filter((p) => p !== r.source))] : [];
    const where = `${ctx.platformName(r.source ?? "")} ${kind}${also.length ? `; also in ${also.map(ctx.platformName).join(", ")}` : ""}`;
    const strip = (p: string) => p.replace(/\s*<[^>]*>/, "");
    // a task's assignee is said once (N3, A12): the person's name when the row links them, else the tool's own value
    const linked = r.kind === "task" ? (r.people ?? []).map(strip).find((p: string) => /^assignee /.test(p)) : undefined;
    const fx0 = { ...(r.facets ?? {}), ...(linked && r.facets?.assignee ? { assignee: linked.replace(/^assignee /, "") } : {}) };
    const names = (r.people ?? []).map(strip).filter((p: string) => !(r.kind === "task" && fx0.assignee && (/^assignee /.test(p) || p.replace(/^\w+ /, "") === String(fx0.assignee)))).slice(0, 2).join(", ");
    // a due date already said as the row's time is not said twice
    // N2: listed per message, a row standing for more is one message with its matching replies folded under it
    const fx = facetBits(r.kind, { ...fx0, ...(w.kind === "due" ? { due: undefined } : {}), ...(eachMessage ? { conversationMatches: undefined, foldedReplies: Number(fx0.conversationMatches ?? 1) - 1 } : {}) }, tz, ctx);
    const head = ctx.oneLine(`${start + i + 1}. ${r.title} [${where}] ${when}${names ? ` · ${names}` : ""}${fx ? ` · ${fx}` : ""}${r.stale ? " (source not current)" : ""} · ${r.id}`);
    const snip = withSnippet && r.snippet ? `\n   ${ctx.oneLine(String(r.snippet)).slice(0, SNIPPET)}` : "";
    return head + snip + (r.debug ? `\n   debug: ${debugText(r.debug)}` : "");
  });
}
/** --debug: why a row matched and how it ranked, from whatever the search returned (debug is off by default). */
function debugText(d: Record<string, unknown>): string {
  const p: string[] = [];
  if (Array.isArray(d.why) && d.why.length) p.push(`matched by ${d.why.join(" and ")}`);
  for (const [k, v] of Object.entries(d)) if (k !== "why" && v !== null && v !== undefined) p.push(`${k} ${typeof v === "number" ? Number(v.toFixed(4)) : typeof v === "object" ? JSON.stringify(v) : v}`);
  return p.join(" · ");
}
const FOLDERS_BY_KIND: Record<string, string> = { email_thread: "mail", event: "event", meeting_note: "meeting notes", task: "issue", message: "message", deal: "deal", doc: "doc", note: "note", person: "person", company: "company" };
function facetBits(kind: string, x: Record<string, unknown>, tz: string, ctx: ShCtx): string {
  const p: string[] = [];
  if (kind === "deal") {
    if (x.stage) p.push(`stage ${x.stage}`);
    if (typeof x.amount === "number") p.push(`${x.amount.toLocaleString("en-US")} ${x.currency ?? ""}`.trim());
  } else if (kind === "event") {
    if (x.otherCalendar) p.push(`on ${x.otherCalendar}'s calendar${x.invited ? "" : ", not invited"}`);
    if (x.selfResponse) p.push(`you: ${x.selfResponse}`);
  } else if (kind === "task") {
    if (x.state) p.push(String(x.state));
    if (x.assignee) p.push(`assignee ${x.assignee}`);
    if (typeof x.due === "string") p.push(`due ${ctx.human(x.due, tz, true)}`);
  } else if (kind === "message") {
    // A3: a row standing for its conversation says how many messages it stands for
    if (typeof x.conversationMatches === "number" && x.conversationMatches > 1) p.push(`stands for ${x.conversationMatches} matching messages and replies`);
    if (typeof x.foldedReplies === "number" && x.foldedReplies > 0) p.push(`1 message with ${x.foldedReplies} matching repl${x.foldedReplies === 1 ? "y" : "ies"}`);
  } else if (kind === "email_thread") {
    if (typeof x.messageCount === "number" && x.messageCount > 1) p.push(`${x.messageCount} messages`);
    if (x.unread) p.push("unread");
  }
  return p.join(" · ");
}

/** Lines that fit under the cap, always at least one. */
function fit(lines: string[], fixed: number, cap = SH_CAP): number {
  let n = 0, used = fixed;
  for (const l of lines) { used += l.length + 1; if (n > 0 && used > cap) break; n++; }
  return n;
}

/** The answer as the agent reads it: the boundary kept, the data note last. */
function done(t: string, ctx: ShCtx): ShOut {
  const body = t.replace(/\n{3,}/g, "\n\n").trimEnd();
  let clean = body.endsWith(ctx.dataNote) ? body.slice(0, -ctx.dataNote.length).trimEnd() : body;
  // a last guard: no answer passes the cap, whatever a handler returned; it says so and how to narrow it
  if (clean.length > SH_CAP + 1_000) {
    const cutAt = clean.lastIndexOf("\n", SH_CAP);
    clean = `${clean.slice(0, cutAt > 0 ? cutAt : SH_CAP)}\n[Cut at ${SH_CAP.toLocaleString("en-US")} characters of ${clean.length.toLocaleString("en-US")}. Ask for less: a smaller --limit, a later --since, or a narrower command.]`;
  }
  return { text: `${ctx.guard(clean)}\n\n${ctx.dataNote}` };
}
/** A handler's own text, in shell words. */
function passThrough(r: CallToolResult, ctx: ShCtx, o: Parameters<typeof toShellWords>[1] = {}): ShOut {
  if (r.isError) return errorOut(r, o);
  return done(toShellWords(textOf(r), o), ctx);
}

// ---------- entry ----------

export async function runSh(command: string, ctx: ShCtx): Promise<ShOut> {
  const line = String(command ?? "").trim().replace(/^sh\s+/, "");
  if (!line) return fail(`Give a command.\n\n${HELP}`);
  const t = tokenize(line);
  if ("error" in t) return fail(t.error);
  const [cmd0 = "", ...rest] = t.args;
  const cmd = cmd0.toLowerCase();
  const sf = splitFlags(rest);
  if ("error" in sf) return fail(sf.error);
  if (sf.flags.has("help") && verbHelp(cmd)) return { text: verbHelp(cmd)! };
  switch (cmd) {
    case "help": case "--help": case "-h": case "?": {
      if (!sf.pos.length) return { text: HELP };
      const v = sf.pos[0]!.toLowerCase();
      if (sf.pos.length > 1) return fail(`help takes one verb: help ${v}.`);
      // help ls /calendar and the like read as help ls
      return verbHelp(v) ? { text: verbHelp(v)! } : fail(`No help for ${sf.pos[0]}. help takes one of: ${COMMANDS.join(", ")}. help alone lists every command and path.`);
    }
    case "ls": return ls(sf.pos, sf.flags, rest, ctx);
    case "cat": return cat(sf.pos, sf.flags, ctx);
    case "find": return find(sf.pos, sf.flags, t.args, ctx, null);
    case "grep": return grep(sf.pos, sf.flags, t.args, ctx);
    case "timeline": return timelineCmd(sf.pos.join(" "), sf.flags, ctx);
  }
  if (INSTEAD[cmd]) return fail(`${cmd0}: not an sh command. ${INSTEAD[cmd]}`);
  if (cmd.startsWith("/")) return fail(`${cmd0} is a path, not a command. Try: ls ${cmd0} or cat ${cmd0}`);
  if (/^(itm|thg)_/i.test(cmd0)) return fail(`${cmd0} is an item id. Read it: cat /items/${cmd0}`);
  if (/^ent_/i.test(cmd0)) return fail(`${cmd0} is a person or company id. Read it: cat /people/${cmd0}`);
  const near = nearest(cmd, [...COMMANDS], 2);
  return fail(`${cmd0}: no such command.${near.length ? ` Did you mean ${near.join(" or ")}?` : ""} Commands: ${COMMANDS.join(", ")}. To search, use find "<words>". help lists every path.`);
}

/** A path's first segment as a folder name, aliases and plurals read. */
const folderOf = (s: string | undefined) => (s ? (FOLDERS[s.toLowerCase()] ? s.toLowerCase() : FOLDER_ALIAS[s.toLowerCase()] ?? null) : null);

function notFound(s: string[]): string {
  const top = s[0] ?? "";
  const near = nearest(top, TOP, 1);
  return `No such path: /${s.join("/")}.${near.length ? ` Did you mean /${near[0]}${s.length > 1 ? `/${s.slice(1).join("/")}` : ""}?` : ""} ls / lists the folders.`;
}

async function ls(pos: string[], flags: Flags, raw: string[], ctx: ShCtx): Promise<ShOut> {
  const [path = "/", ...extra] = pos;
  if (!path.startsWith("/") && !folderOf(path) && !TOP.includes(path)) return fail(`ls takes a path, like ls /mail or ls /calendar today. To search for "${pos.join(" ")}", use find "${pos.join(" ")}".`);
  if (climbs(path)) return fail(noSuchPath(path));
  const s = segments(path);
  const [top, second, third] = s;
  if (!top) {
    if (extra.length) return fail(`ls / takes nothing after it (got "${extra.join(" ")}"). For a folder: ls /${extra[0]}. To search: find "${extra.join(" ")}".`);
    return lsRoot(ctx);
  }
  const t = top.toLowerCase();
  if (t === "sources") return passThrough(await ctx.call("list_sources", argsOr(toArgs("sources", flags, "ls /sources"))), ctx);
  if (t === "guide") return { text: GUIDE };
  if (t === "review") {
    const a = toArgs("review", flags, "ls /review");
    if ("error" in a) return fail(String(a.error));
    if (second || extra.length) return fail(`ls /review takes no path or words after it. ls /review --limit 20 --offset 20 pages it.`);
    return passThrough(await ctx.call("review_matches", a), ctx, { args: ["ls", ...raw] });
  }
  if (t === "calendar") {
    const a = toArgs("calendar", flags, "ls /calendar");
    if ("error" in a) return fail(String(a.error));
    const words = [second ? decode(s.slice(1).join("/")) : "", ...extra].filter(Boolean).join(" ");
    if (words && a.window) return fail(`Give the window once: ls /calendar ${words}, or --window.`);
    if (words) a.window = words;
    const r = await ctx.call("calendar", a);
    return passThrough(r, ctx, { args: ["ls", ...raw] });
  }
  if (t === "changes") {
    const a = toArgs("changes", flags, "ls /changes");
    if ("error" in a) return fail(String(a.error));
    if (second || extra.length) {
      const words = [second, ...extra].filter(Boolean).join(" ");
      if (a.since) return fail(`Give the time once: ls /changes --since ${words}.`);
      a.since = words;
    }
    const r = await ctx.call("changes", a);
    // the next page keeps every flag; the poll command keeps only what a cursor goes with
    const keep = ["entity", "source", "tz", "limit"];
    const poll: string[] = ["ls", "/changes"];
    for (const [k, v] of flags) if (keep.includes(k) && v !== true) poll.push(`--${k}`, v);
    return passThrough(r, ctx, { nextCursor: sc(r).nextCursor ?? undefined, args: ["ls", ...raw], pollArgs: poll });
  }
  if (t === "items") {
    if (!second) return fail("/items holds every item by id; it is not listed. Use find \"<words>\" or ls /<kind> for ids, then cat /items/<id>.");
    if (third) return fail(`No such path: /${s.join("/")}. An item is cat /items/<id>; its thread in order: timeline ${second}.`);
    return fail(`/items/${second} is an item, not a folder. Read it: cat /items/${second}. Its thread in order: timeline ${second}.`);
  }
  const folder = folderOf(t);
  if (folder && second && (folder === "people" || folder === "companies")) {
    const who = decode(second);
    if (third && third.toLowerCase() !== "timeline") return fail(`No such path: /${s.join("/")}. Under /${folder}/<x> there is only timeline: ls /${folder}/${second}/timeline, or cat /${folder}/${second} for the card.`);
    return timelineCmd(who, flags, ctx, true);
  }
  if (folder && second) return fail(`/${folder} has no subfolders. ls /${folder} lists it; an item is cat /items/<id>.`);
  if (folder) {
    if (extra.length) return fail(`ls lists a folder; to search it: find "${extra.join(" ")}" /${folder}.`);
    // a folder lists newest first unless asked otherwise
    if (!flags.has("sort")) flags.set("sort", "newest");
    return find([], flags, ["ls", ...raw], ctx, folder, 20);
  }
  return fail(notFound(s));
}
const argsOr = (a: Record<string, unknown> | { error: string }) => ("error" in a ? {} : a);

async function lsRoot(ctx: ShCtx): Promise<ShOut> {
  const r = await ctx.call("list_sources", {});
  if (r.isError) return errorOut(r);
  const counts = new Map<string, number>();
  for (const src of (sc(r).sources ?? []) as { kinds?: Record<string, number> }[]) for (const [k, n] of Object.entries(src.kinds ?? {})) counts.set(k, (counts.get(k) ?? 0) + n);
  const kinds = Object.entries(FOLDERS).filter(([, f]) => (counts.get(f.word) ?? 0) > 0);
  const w = 16;
  const lines = [
    ...kinds.map(([name, f]) => `${`/${name}`.padEnd(w)}${String(counts.get(f.word)!.toLocaleString("en-US")).padStart(8)}  ${f.about}`),
    "",
    `${"/sources".padEnd(w)}          connected tools, how current, who the person is`,
    `${"/calendar".padEnd(w)}          ls /calendar [today|next week]: events, soonest first`,
    `${"/changes".padEnd(w)}          ls /changes [--since 1d]: new, changed, removed`,
    `${"/review".padEnd(w)}          possible duplicate people or companies`,
    `${"/items/<id>".padEnd(w)}          cat one item in full`,
    `${"/guide".padEnd(w)}          filters, time words, examples`,
  ];
  const all = textOf(r).split("\n");
  // the As of line, and the catching-up line under it when there is one
  const head = [all[0] ?? "", ...all.slice(1, 3).filter((l) => /catching up/i.test(l))].join("\n");
  return { text: `${head}\n${kinds.length ? "" : "Nothing is indexed yet.\n"}${lines.join("\n")}\n\nNext: find "<words>" [/<kind>], ls /<kind>, or cat /guide.` };
}

async function cat(pos: string[], flags: Flags, ctx: ShCtx): Promise<ShOut> {
  const [path, ...extra] = pos;
  if (!path) return fail("cat needs a path: cat /items/<id>, cat /people/<name>, cat /companies/<name>, cat /guide.");
  // a bare id reads as its path
  const p = /^(itm|thg)_/i.test(path) ? `/items/${path}` : /^ent_/i.test(path) ? `/people/${path}` : path;
  if (climbs(p) || extra.some(climbs)) return fail(noSuchPath(climbs(p) ? p : extra.find(climbs)!));
  const s = segments(p);
  const [top, second, ...more] = s;
  const t = (top ?? "").toLowerCase();
  if (!t) return fail("/ is a folder. Try ls /.");
  if (t === "guide") return extra.length || second ? fail("There is one guide: cat /guide.") : { text: GUIDE };
  if (t === "items") {
    if (!second) return fail("cat /items needs an id: cat /items/<id>. Ids come from find, ls and timeline.");
    if (more.length) return fail(`No such path: /${s.join("/")}. An item is /items/<id>; inside it: grep "<words>" /items/${second}.`);
    if (extra.length) return catMany([path, ...extra], flags, ctx);
    const a = toArgs("cat", flags, "cat /items/<id>");
    if ("error" in a) return fail(String(a.error));
    const r = await ctx.call("fetch", { id: second, ...a });
    return keepRawText(passThrough(r, ctx), flags);
  }
  const folder = folderOf(t);
  if (folder === "people" || folder === "companies") {
    const who = decode([second, ...more].filter(Boolean).join("/") + (extra.length ? ` ${extra.join(" ")}` : ""));
    if (!who) return fail(`cat /${folder} needs a name, email${folder === "companies" ? ", domain" : ""} or id: cat /${folder}/<x>. ls /${folder} lists them.`);
    if (/\/timeline$/i.test(who)) return fail(`timeline is listed, not read: ls /${folder}/${who}`);
    const a = toArgs("sources", flags, `cat /${folder}/<x>`);
    if ("error" in a) return fail(String(a.error));
    const r = await ctx.call("get_entity", { query: who, ...a });
    return passThrough(r, ctx, { entityId: sc(r).entity?.id });
  }
  if (t === "sources") return passThrough(await ctx.call("list_sources", {}), ctx);
  if (folder || ["calendar", "changes", "review"].includes(t)) return fail(`/${folder ?? t} is a folder. List it: ls /${folder ?? t}${second ? ` (an item is cat /items/<id>)` : ""}.`);
  return fail(notFound(s));
}

/** With --raw-text, every cat command an answer prints keeps it, so the next part reads the same text. */
function keepRawText(o: ShOut, flags: Flags): ShOut {
  if (!flags.has("raw-text")) return o;
  return { ...o, text: o.text.split("\n").map((l) => (/^cat \/items\/\S+/.test(l) && !/--raw-text/.test(l) ? `${l} --raw-text` : l)).join("\n") };
}

/**
 * Up to CAT_MAX items in one call, sharing one answer: each first gets an even share, then what the short
 * ones left unused goes to the long ones (A4), and an item whose rest would be small (a quarter of what it
 * shows or less) comes whole. No one item takes more than ITEM_CAP unless --max-chars asks (N3); a cut
 * thread shows its newest messages, not its oldest. Each cut item keeps its own commands for the rest.
 */
const CAT_MAX = 10;
const FETCH_CAP = 15_000;
const ITEM_CAP = 6_000;
async function catMany(paths: string[], flags: Flags, ctx: ShCtx): Promise<ShOut> {
  if (paths.length > CAT_MAX) return fail(`cat reads up to ${CAT_MAX} items at a time; split them over two calls.`);
  const idsIn = paths.map((x) => { const seg = segments(/^(itm|thg)_/i.test(x) ? `/items/${x}` : x); return seg[0] === "items" && seg[1] && seg.length === 2 ? seg[1] : null; });
  const badAt = idsIn.findIndex((x) => !x);
  if (badAt >= 0) return fail(`cat with several paths reads items only: cat /items/<id> /items/<id> ... (${paths[badAt]} is not one). Read a card on its own: cat /people/<name>.`);
  if (flags.has("offset")) return fail("--offset is for one item: cat /items/<id> --offset N.");
  const a = toArgs("cat", flags, "cat");
  if ("error" in a) return fail(String(a.error));
  const budget = SH_CAP - 700;
  const sep = "\n\n----------\n\n";
  const asked = a.max_chars !== undefined ? Math.min(Number(a.max_chars), FETCH_CAP) : ITEM_CAP;
  const share = Math.max(500, Math.min(asked, Math.floor(budget / paths.length) - 400));
  const read = async (id: string, max: number, last?: number) => {
    const r = await ctx.call("fetch", { ...a, id, max_chars: max, _exact: true, ...(last && a.last === undefined ? { last } : {}) });
    const x = sc(r);
    const shown = typeof x.text === "string" ? x.text.length : 0;
    const start = typeof x.offset === "number" ? x.offset : 0;
    const messages = typeof x.messageCount === "number" ? x.messageCount : 0;
    return { r, body: toShellWords(textOf(r)).replace(ctx.dataNote, "").trimEnd(), shown, start, total: typeof x.totalChars === "number" ? x.totalChars : shown, messages };
  };
  const got: Awaited<ReturnType<typeof read>>[] = [];
  for (const id of idsIn as string[]) got.push(await read(id, share));
  // what each cut item still has after its start, and what it could take
  // (an item with a quarter of the cap or less past it still comes whole, A4)
  const want = got.map((g) => (g.r.isError ? 0 : Math.max(0, (g.total - g.start <= asked * 1.25 ? g.total - g.start : asked) - g.shown)));
  // every part after the first loses its As of line, so it is not counted
  const firstLine = (t: string) => (t.indexOf("\n") >= 0 ? t.indexOf("\n") + 1 : 0);
  let spare = budget - got.reduce((n, g, i) => n + g.body.length - (i && !g.r.isError ? firstLine(g.body) : 0), 0) - sep.length * (got.length - 1);
  const give = got.map(() => 0);
  // water-fill: the smallest needs first, each taking at most an even part of what is left
  const order = want.map((w, i) => i).filter((i) => want[i]! > 0).sort((x, y) => want[x]! - want[y]!);
  order.forEach((i, k) => { const g = Math.max(0, Math.min(want[i]!, Math.floor(spare / (order.length - k)))); give[i] = g; spare -= g; });
  // a rest of a quarter or less of what is shown comes whole, while the answer still fits
  for (const i of order) {
    const now = got[i]!.shown + give[i]!, rest = want[i]! - give[i]!;
    if (rest > 0 && rest <= now / 4 && rest <= spare + 1_000) { give[i] = want[i]!; spare -= rest; }
  }
  for (let i = 0; i < got.length; i++) {
    const g = got[i]!;
    if (g.r.isError) continue;
    const stillCut = g.total - g.start > g.shown + give[i]!;
    // N3: a thread still cut shows its newest messages (each a share of what it has), not its oldest
    if (stillCut && g.messages > 1 && a.last === undefined) got[i] = await read(idsIn[i]!, g.shown + give[i]!, Math.min(3, g.messages));
    else if (give[i]! > 0) got[i] = await read(idsIn[i]!, g.shown + give[i]!);
  }
  const parts: string[] = [];
  let haveHead = false;
  got.forEach((g, i) => {
    if (g.r.isError) { parts.push(`${idsIn[i]}: ${g.body}`); return; }
    // the As of line once, at the top
    parts.push(haveHead ? g.body.split("\n").slice(1).join("\n") : g.body);
    haveHead = true;
  });
  return keepRawText(done(parts.join(sep), ctx), flags);
}

/** find "<words>" [in] [/<kind>] [--flags]: search, laid out one line per row with a snippet. */
async function find(pos: string[], flags: Flags, raw: string[], ctx: ShCtx, folderIn: string | null, defLimit?: number): Promise<ShOut> {
  const words: string[] = [];
  let folder = folderIn;
  for (let i = 0; i < pos.length; i++) {
    const a = pos[i]!;
    if (a.toLowerCase() === "in" && pos[i + 1]?.startsWith("/")) continue;
    if (a.startsWith("/")) {
      const s = segments(a);
      const f = folderOf(s[0]);
      if (!f || s.length > 1) {
        if (s[0] === "items" && s[1]) return fail(`To search inside one item: grep ${words.length ? quoteArg(words.join(" ")) : '"<words>"'} /items/${s[1]}`);
        return fail(`find searches the whole index or one kind folder, not ${a}. Kinds: ${Object.keys(FOLDERS).map((k) => `/${k}`).join(" ")}.${s.length === 1 && /^[a-z][a-z0-9-]*$/i.test(s[0]!) ? ` For one tool, add --source ${s[0]!.toLowerCase()}.` : ""}`);
      }
      if (folder && folder !== f) return fail(`Give one kind: /${folder} or /${f}. For both, leave the folder out.`);
      folder = f;
      continue;
    }
    words.push(a);
  }
  const a = toArgs("find", flags, folderIn ? `ls /${folderIn}` : "find");
  if ("error" in a) return fail(String(a.error));
  if (folder) {
    if (a.type && String(a.type).toLowerCase() !== FOLDERS[folder]!.type) return fail(`/${folder} already sets the kind; drop --type ${a.type}, or drop the folder.`);
    a.type = FOLDERS[folder]!.type;
  }
  const query = words.join(" ").trim();
  if (query) a.query = query;
  if (a.limit === undefined && defLimit) a.limit = defLimit;
  // N2: --raw is one row per record, so in chat it lists every message and reply (never one row per conversation)
  if (a.consolidate === false && a.group === undefined) a.group = "message";
  if (!query && !Object.keys(a).some((k) => !["limit", "offset", "sort", "tz", "consolidate", "group", "understand"].includes(k))) {
    return fail('find needs words or a filter: find "globex renewal", find /mail --since 7d, find --from me --sort newest.');
  }
  // A5: an is: word that covers one kind, asked of another kind, says so instead of "nothing matches"
  const kindAsked = folder ?? (a.type ? Object.keys(FOLDERS).find((k) => FOLDERS[k]!.type === String(a.type).toLowerCase()) ?? folderOf(String(a.type)) : null);
  if (kindAsked) {
    for (const m of query.matchAll(/(?:^|\s)is:([a-z-]+)/gi)) {
      const scope = IS_SCOPE[m[1]!.toLowerCase()];
      if (!scope || scope.kinds.includes(kindAsked)) continue;
      const cmd = ["find", ...words.map(quoteArg), ...flagArgs(flags, ["type", "offset"])].join(" ");
      return fail(nextLine(`is:${m[1]} covers ${scope.about} only, so it never matches in /${kindAsked} (${FOLDERS[kindAsked]!.about}). Searchable cannot tell which ${FOLDERS[kindAsked]!.about} wait on the person. For ${scope.about}:`, cmd));
    }
  }
  const r = await ctx.call("search", a);
  if (r.isError) return errorOut(r);
  const s = sc(r);
  const rows: any[] = s.results ?? [];
  const offset: number = s.offset ?? 0;
  const tz: string = s.tz ?? "UTC";
  // the head is the tool's own message: As of, freshness, what was understood, the count, its notes
  const total: number = typeof s.total === "number" ? s.total : rows.length;
  // the head is the tool's own message: As of, freshness, what was understood, the count, its notes;
  // the paging lines are sh's own, from what this answer really shows (N8)
  const msg = toShellWords(String(s.message ?? ""), {}).split("\n")
    .filter((l) => !/^More: |^That is every match\.$|left out to keep this answer under/.test(l))
    .map((l) => l.replace(/ Showing \d+ to \d+ of \d+[.:]?$/, "").replace(/ To run it: find (?:"(?:[^"\\]|\\.)*"|\S+)\.?/, ""));
  // A5: the suggested search is the exact command, alone on its line, keeping every flag it was counted with
  // (--since stays unless the time is what it drops), so its count is true for the command printed
  const sug = s.suggestion as { kind?: string; query?: string | null; n?: number | null } | undefined;
  const tryLine = sug?.query
    ? nextLine("To run the suggested search:", ["find", quoteArg(sug.query), ...flagArgs(flags, ["offset", "understand", "debug", "source", "type", "container", "in", "from", "with", "status", "amount", ...(sug.kind === "widen_time" ? ["since", "until", "window", "time"] : [])])].join(" "))
    : "";
  // N5: --from me on issues reads only what the person wrote; what is assigned to them is is:mine, said with its count
  let mineLine = "";
  const fromMe = /^me$/i.test(String(a.from ?? "")) || /(?:^|\s)from:me(?=\s|$)/i.test(query);
  if (!rows.length && offset === 0 && fromMe && kindAsked === "issues" && !/(?:^|\s)is:mine(?=\s|$)/i.test(query)) {
    const wordsLeft = words.filter((w) => !/^from:me$/i.test(w));
    const mineArgs: Record<string, unknown> = { ...a, query: [...wordsLeft, "is:mine"].join(" ") };
    delete mineArgs.from;
    delete mineArgs.offset;
    const count = async (x: Record<string, unknown>) => { const mr = await ctx.call("search", { ...x, limit: 1 }); return mr.isError ? 0 : Number(sc(mr).total ?? 0); };
    const cmd = (drop: string[]) => ["find", ...(folder ? [`/${folder}`] : []), ...wordsLeft.map(quoteArg), "is:mine", ...flagArgs(flags, ["from", "offset", ...(folder ? ["type"] : []), ...drop])].join(" ");
    const TIME = ["since", "until", "window", "time"];
    const n = await count(mineArgs);
    const timed = TIME.some((k) => mineArgs[k] !== undefined);
    const nAll = !n && timed ? await count(Object.fromEntries(Object.entries(mineArgs).filter(([k]) => !TIME.includes(k)))) : 0;
    mineLine = n ? nextLine(`--from me finds what the person wrote. Assigned to the person is is:mine; ${n.toLocaleString("en-US")} match:`, cmd([]))
      : nAll ? nextLine(`--from me finds what the person wrote. Assigned to the person is is:mine; none in that time, ${nAll.toLocaleString("en-US")} without the time limit:`, cmd(TIME))
      : "--from me finds what the person wrote. Assigned to the person is is:mine, which finds none either.";
  }
  // an empty kind folder: the index holds none of that kind, said plainly (I8)
  const onlyPaging = ![...flags.keys()].some((k) => !["sort", "limit", "offset", "tz"].includes(k));
  if (folderIn && !query && !rows.length && offset === 0 && onlyPaging) {
    const head = [msg[0] ?? "", ...msg.slice(1, 3).filter((l) => /catching up/i.test(l))].join("\n");
    return done(`${head}\nThere are no ${FOLDERS[folderIn]!.about} in this index. ls / lists the kinds it holds.`, ctx);
  }
  const lines = rowLines(rows, offset, tz, ctx, true, a.group === "message");
  const headText = msg.join("\n");
  const kept = fit(lines, headText.length + 600);
  const nextOffset = kept < rows.length ? offset + kept : s.nextOffset ?? null;
  const cut = rows.length - kept;
  const asked = Number(flags.get("limit"));
  // A13: with more than two pages still to go at this size, say --limit goes up to 50, so fewer calls read the rest
  const left = nextOffset !== null ? total - nextOffset : 0;
  const raise = !cut && kept < 50 && left > kept * 2 ? ` ${left.toLocaleString("en-US")} more: --limit takes up to 50 a page.` : "";
  const status = rows.length
    ? `Showing ${offset + 1} to ${offset + kept} of ${total.toLocaleString("en-US")}.${cut ? ` The rest of this page did not fit in ${SH_CAP.toLocaleString("en-US")} characters.` : ""}${asked > 50 ? " --limit goes up to 50 a page." : raise}`
    : "";
  const tail = rows.length ? "Read one: cat /items/<id>." : "";
  // A3: chat rows folded into one per conversation: how many messages they stand for, and the exact command for each
  // N2: the count says what the printed command returns: every message and reply, one row each (--group message --raw);
  // listed per message, a row with replies folded under it prints the --raw form of the same command
  const folded = rows.slice(0, kept).filter((r) => r.kind === "message" && Number(r.facets?.conversationMatches) > 1);
  const foldedN = folded.reduce((n, r) => n + Number(r.facets.conversationMatches), 0);
  const withRaw = (cmd: string) => (/(^| )--raw( |$)/.test(cmd) ? cmd : `${cmd} --raw`);
  const each = !folded.length || a.consolidate === false ? ""
    : a.group === "message"
      ? nextLine(`${folded.length === 1 ? "A row above is one message" : `${folded.length} rows above are each one message`} with its matching replies folded under it (${foldedN} messages and replies in all). Every reply on its own row:`, withRaw(nextCommand(raw, "offset", 0, []).replace(/ --offset 0$/, "")))
      : nextLine(`${folded.length === 1 ? "A chat row stands" : "Chat rows stand"} for a whole conversation (${foldedN} matching messages and replies in ${folded.length === 1 ? "the one" : "the ones"} above). All ${foldedN}, one row each:`, withRaw(nextCommand(raw, "group", "message", ["offset"])));
  const next = nextOffset !== null ? nextLine("Next page:", nextCommand(raw, "offset", nextOffset)) : rows.length ? "That is every match." : "";
  return done([headText, ...lines.slice(0, kept), "", tail, each, status, tryLine, mineLine, next].filter((x, i) => x || i === 0).join("\n"), ctx);
}

/** grep "<words>" /items/<id>: the lines of one item that have every word; grep in a kind folder is find. */
async function grep(pos: string[], flags: Flags, raw: string[], ctx: ShCtx): Promise<ShOut> {
  const path = pos.length > 1 ? pos[pos.length - 1]! : "";
  const words = pos.slice(0, -1);
  if (!path.startsWith("/") && !/^(itm|thg)_/i.test(path)) {
    return fail('grep needs words and a path: grep "<words>" /items/<id> (inside one item), or grep "<words>" /mail (search that kind).');
  }
  const s = segments(/^(itm|thg)_/i.test(path) ? `/items/${path}` : path);
  if (folderOf(s[0]) && s.length === 1) return find(pos, flags, ["grep", ...raw.slice(1)], ctx, null);
  if (s[0] !== "items" || !s[1] || s.length > 2) return fail(`grep searches inside /items/<id>, or a kind folder like /mail. Not /${s.join("/")}.`);
  if (!words.length) return fail(`grep needs words: grep "<words>" /items/${s[1]}`);
  const a = toArgs("cat", new Map([...flags].filter(([k]) => k === "tz")), "grep");
  if ("error" in a) return fail(String(a.error));
  const id = s[1];
  // read the whole item in parts (fetch caps each part), up to 10 parts
  let text = "", offset = 0, total = 0, title = "", url = "";
  const messages: { n: number; author?: string; at?: string; offset: number }[] = [];
  for (let page = 0; page < 10; page++) {
    const r = await ctx.call("fetch", { id, offset, max_chars: 15_000, ...a });
    if (r.isError) return errorOut(r);
    const x = sc(r);
    title = x.title ?? title; url = x.url ?? url; total = x.totalChars ?? 0;
    text += String(x.text ?? "");
    for (const m of x.messages ?? []) if (!messages.some((y) => y.n === m.n)) messages.push(m);
    if (x.nextOffset == null) break;
    offset = x.nextOffset;
  }
  const want = words.map((w) => w.toLowerCase());
  const said = words.map((w) => `"${w}"`).join(" and ");
  const hits: string[] = [];
  let at = 0, count = 0;
  for (const l of text.split("\n")) {
    const low = l.toLowerCase();
    if (want.every((w) => low.includes(w))) {
      count++;
      if (hits.length < 40) {
        const m = [...messages].reverse().find((y) => y.offset <= at);
        const pos0 = low.indexOf(want[0]!);
        const from = Math.max(0, pos0 - 100);
        const piece = `${from ? "..." : ""}${l.slice(from, from + 240).trim()}${l.length > from + 240 ? "..." : ""}`;
        hits.push(ctx.oneLine(`${m ? `[${m.n}/${messages.length}${m.author ? ` ${m.author}` : ""}] ` : ""}@${at}: ${piece}`));
      }
    }
    at += l.length + 1;
  }
  const read = text.length < total ? ` (read the first ${text.length.toLocaleString("en-US")} of ${total.toLocaleString("en-US")} characters)` : "";
  if (!count) return done(`${title}${url ? ` · ${url}` : ""}\nNo line has ${said}${read}. Read it whole: cat /items/${id}`, ctx);
  const head = `${title}${url ? ` · ${url}` : ""}\n${count} line${count === 1 ? "" : "s"} with ${said}${read}${count > hits.length ? `, the first ${hits.length} shown` : ""}. @N is the character offset:`;
  return done(`${head}\n${hits.join("\n")}\n\nRead around one: cat /items/${id} --offset <N> --max-chars 2000`, ctx);
}

/** timeline <who or what>: an id goes where it belongs; a name tries the person or company first, then words. */
async function timelineCmd(subject: string, flags: Flags, ctx: ShCtx, fromPath = false): Promise<ShOut> {
  const a = toArgs("timeline", flags, fromPath ? "ls /people/<x>/timeline" : "timeline");
  if ("error" in a) return fail(String(a.error));
  const x = subject.trim();
  const given = (["entity", "query", "item"] as const).filter((k) => a[k]);
  // run 11: --item, --entity and --query replace the subject; given with words too, the flag wins and the answer says so
  if (x && given.length > 1) return fail(`Give one subject: timeline ${quoteArg(x)}, or one of --item, --entity, --query.`);
  if (x && given.length) {
    const r = await ctx.call("timeline", a);
    if (r.isError) return errorOut(r);
    const [first = "", ...restLines] = toShellWords(textOf(r)).split("\n");
    return done([first, `This follows --${given[0]} ${quoteArg(String(a[given[0]!]))}; --${given[0]} replaces the subject, so "${x}" was left out.`, ...restLines].join("\n"), ctx);
  }
  if (!x && !given.length) return fail('timeline needs a subject: timeline Priya, timeline globex.com, timeline itm_..., or timeline --query "pilot launch".');
  if (given.length) return passThrough(await ctx.call("timeline", a), ctx);
  if (/^(itm|thg)_/i.test(x)) return passThrough(await ctx.call("timeline", { ...a, item: x }), ctx);
  if (/^ent_/i.test(x) || fromPath) return passThrough(await ctx.call("timeline", { ...a, entity: x }), ctx);
  const r = await ctx.call("timeline", { ...a, entity: x });
  // not a person or company: the words as a topic, said so
  if (r.isError && /^No person or company matches/.test(textOf(r))) {
    const q = await ctx.call("timeline", { ...a, query: x });
    if (q.isError) return errorOut(q);
    const [first = "", ...restLines] = toShellWords(textOf(q)).split("\n");
    return done([first, `No person or company is named "${x}", so this follows the words.`, ...restLines].join("\n"), ctx);
  }
  return passThrough(r, ctx);
}
