import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { OnboardingSuggestions } from "./api-types.js";
import type { FixtureCalendar, FixtureInbox, FixtureThread, FixturesLayer, FixtureWhen, Recording } from "./contract.js";
import { numberAttachments } from "./attachments.js";
import { hiddenText, stripQuoted } from "./sanitize.js";
import { tzOffsetMinutes } from "./tz.js";
import type { Attendee, CalendarEvent, CalendarRecord, Mail, ThreadRecord } from "./types.js";

// The Acme sample inbox and the recordings replayed over it. A sample run
// executes every branch of the real code; only the platforms' answers come
// from disk. `remail record` refreshes the recordings with a live Jev and a
// real writer.

export const inboxPath = (root: string) => path.join(root, "fixtures", "inbox.json");
export const calendarPath = (root: string) => path.join(root, "fixtures", "calendar.json");
export const recordedDir = (root: string) => path.join(root, "fixtures", "recorded");
const recordingFile = (root: string, threadId: string) => path.join(recordedDir(root), `${threadId}.json`);

/** Pseudo label on a fixture message that carried a List-Unsubscribe header. Survives the database round trip. */
export const LIST_UNSUBSCRIBE_LABEL = "LIST_UNSUBSCRIBE";
/** Set by a mail mapper when the provider itself says a message is a meeting request or reply (Outlook's eventMessage). */
export const CALENDAR_INVITE_LABEL = "CALENDAR_INVITE";

export const sentPath = (root: string) => path.join(root, "fixtures", "sent.json");
export const attachmentsDir = (root: string) => path.join(root, "fixtures", "attachments");

/** The bytes of a sample attachment. `file` is a bare file name; anything that tries to leave fixtures/attachments/ is refused. */
export function sampleAttachmentBytes(root: string, file: string): Uint8Array {
  const dir = attachmentsDir(root);
  const full = path.resolve(dir, path.basename(file));
  if (path.dirname(full) !== path.resolve(dir) || !existsSync(full)) throw new Error(`no sample attachment named ${path.basename(file)}`);
  return new Uint8Array(readFileSync(full));
}

/** The sample lives on Pacific time, like its calendar. Dates written into sample mail are days on that clock. */
const SAMPLE_TZ = "America/Los_Angeles";

/**
 * Sample dates move with the calendar. Mail that names a date would read as
 * old the week after it was written, so sample text (subjects, bodies, HTML,
 * recorded summaries and drafts) never types one. It writes a marker, and the
 * marker is filled when the sample loads, from the same "now" that turns
 * `minutesAgo` into a timestamp:
 *
 *   {{eventDay:<event id>}}        the day a sample calendar event falls on
 *                                  ("Thursday November 19, 2026"), so an
 *                                  invitation, its summary and the invite
 *                                  card agree
 *   {{date:<anchor>:<format>}}     one day
 *   {{dates:<anchor>:<n>:<format>}} that day to the day n days later
 *                                  ("Nov 13 to 14", "Nov 30 to Dec 1")
 *
 * Anchor: `today`, `monthStart`, `monthEnd` or `wd0`..`wd6` (Sunday is 0),
 * then up to two signed numbers. `today+10` is ten days from now.
 * `monthStart-1` is the first of last month and `monthEnd+2` the last day of
 * the month after next (the first number counts months, the second days).
 * `wd5+7` is the first Friday at least seven days out, and `wd5+7-1` the
 * Thursday before it.
 *
 * Format: `MD` November 7, `Md` Nov 7, `WMD` Friday November 7, `M`
 * November, `D` 7, `Do` 7th, `W` Friday, `Ws` Fri, `Y` 2026, `YM` 2026-11.
 * An unknown marker is left as written.
 */
export function fillSampleDates(root: string, text: string, now = new Date()): string {
  if (!text.includes("{{")) return text;
  let out = text;
  if (out.includes("{{eventDay:")) {
    const events = fixtures.loadCalendar(root).events;
    out = out.replace(/\{\{eventDay:([\w-]+)\}\}/g, (all, id: string) => {
      const e = events.find((x) => x.id === id);
      if (!e) return all;
      const at = resolveFixtureWhen(e.when, e.timeZone, now);
      const part = (o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-US", { timeZone: e.timeZone, ...o }).format(at);
      return `${part({ weekday: "long" })} ${part({ month: "long" })} ${part({ day: "numeric" })}, ${part({ year: "numeric" })}`;
    });
  }
  return fillRelativeDates(out, now);
}

/** The older name, from when only event days were filled. */
export const fillEventDays = fillSampleDates;

/** The day a sample mailbox fills its dates from: the day it was opened. Its mail was stored then, and everything read later has to agree with it. */
export const sampleDatesAt = (mailbox: { createdAt?: Date | string | null }): Date => (mailbox.createdAt ? new Date(mailbox.createdAt) : new Date());

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const ordinal = (n: number) => `${n}${n % 100 >= 11 && n % 100 <= 13 ? "th" : (["th", "st", "nd", "rd"][n % 10] ?? "th")}`;

/** The day an anchor names, as a UTC-noon date that stands for a calendar day in the sample's zone. Null when the anchor is not one. */
function anchorDay(anchor: string, now: Date): Date | null {
  const m = /^(today|monthStart|monthEnd|wd[0-6])([+-]\d+)?([+-]\d+)?$/.exec(anchor);
  if (!m) return null;
  const a = Number(m[2] ?? 0);
  const b = Number(m[3] ?? 0);
  const d = new Date(`${localDateKey(now, SAMPLE_TZ)}T12:00:00Z`);
  const kind = m[1]!;
  if (kind === "today") d.setUTCDate(d.getUTCDate() + a + b);
  else if (kind === "monthStart") {
    d.setUTCDate(1);
    d.setUTCMonth(d.getUTCMonth() + a);
    d.setUTCDate(1 + b);
  } else if (kind === "monthEnd") {
    d.setUTCDate(1);
    d.setUTCMonth(d.getUTCMonth() + a + 1);
    d.setUTCDate(0 + b);
  } else {
    d.setUTCDate(d.getUTCDate() + a);
    d.setUTCDate(d.getUTCDate() + ((Number(kind.slice(2)) - d.getUTCDay() + 7) % 7) + b);
  }
  return d;
}

function formatDay(d: Date, format: string): string | null {
  const month = MONTHS[d.getUTCMonth()]!;
  const weekday = WEEKDAYS[d.getUTCDay()]!;
  const day = d.getUTCDate();
  switch (format) {
    case "MD": return `${month} ${day}`;
    case "Md": return `${month.slice(0, 3)} ${day}`;
    case "WMD": return `${weekday} ${month} ${day}`;
    case "M": return month;
    case "D": return String(day);
    case "Do": return ordinal(day);
    case "W": return weekday;
    case "Ws": return weekday.slice(0, 3);
    case "Y": return String(d.getUTCFullYear());
    case "YM": return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
    default: return null;
  }
}

function fillRelativeDates(text: string, now: Date): string {
  if (!text.includes("{{date")) return text;
  return text
    .replace(/\{\{date:([\w+-]+):(\w+)\}\}/g, (all, anchor: string, format: string) => {
      const d = anchorDay(anchor, now);
      return (d && formatDay(d, format)) ?? all;
    })
    .replace(/\{\{dates:([\w+-]+):(\d+):(\w+)\}\}/g, (all, anchor: string, span: string, format: string) => {
      const from = anchorDay(anchor, now);
      if (!from || (format !== "MD" && format !== "Md")) return all;
      const to = new Date(from.getTime() + Number(span) * 864e5);
      const end = to.getUTCMonth() === from.getUTCMonth() ? String(to.getUTCDate()) : formatDay(to, format)!;
      return `${formatDay(from, format)} to ${end}`;
    });
}

let fixtureRoot: string | null = null;
function sampleAttachmentSize(file: string): number {
  if (!fixtureRoot) return 0;
  try {
    return statSync(path.join(attachmentsDir(fixtureRoot), path.basename(file))).size;
  } catch {
    return 0;
  }
}

/**
 * Dana's own sent messages for the sample mailbox: the ones in the inbox
 * threads plus fixtures/sent.json, newest first. Only the voice learner reads
 * them; they are not threads and never show in the inbox.
 */
export function sampleSentMessages(root: string, now = new Date()): Mail[] {
  const inbox = fixtures.loadInbox(root);
  const me = inbox.address.toLowerCase();
  const out: Mail[] = fixtures.threadRecords(inbox, now).flatMap((t) => t.messages.filter((m) => m.isFromMe));
  const file = sentPath(root);
  if (existsSync(file)) {
    const extra = JSON.parse(readFileSync(file, "utf8")) as { messages?: { id: string; to: string[]; subject: string; daysAgo: number; body: string }[] };
    for (const m of extra.messages ?? []) {
      const body = stripQuoted(m.body);
      out.push({ id: m.id, threadId: m.id, from: { name: inbox.me.split(",")[0] ?? "", email: me }, to: m.to.map((x) => x.toLowerCase()), cc: [], date: new Date(now.getTime() - m.daysAgo * 864e5).toISOString(), subject: m.subject, body, hiddenText: "", snippet: body.replace(/\s+/g, " ").slice(0, 140), labelIds: ["SENT"], isFromMe: true });
    }
  }
  return out.sort((a, b) => b.date.localeCompare(a.date));
}

const FIXTURE_ID = /^t\d+$/;
export const isFixtureThreadId = (id: string) => FIXTURE_ID.test(id);

let cache: { file: string; mtime: number; inbox: FixtureInbox } | undefined;
let calendarCache: { file: string; mtime: number; fixture: FixtureCalendar } | undefined;

export const fixtures: FixturesLayer = {
  loadInbox(root) {
    const file = inboxPath(root);
    if (!existsSync(file)) {
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, JSON.stringify(PLACEHOLDER, null, 2) + "\n");
    }
    fixtureRoot = root;
    const stat = mtimeOf(file);
    if (cache && cache.file === file && cache.mtime === stat) return cache.inbox;
    const inbox = JSON.parse(readFileSync(file, "utf8")) as FixtureInbox;
    validate(inbox, file);
    cache = { file, mtime: stat, inbox };
    return inbox;
  },

  threadRecords(inbox, now = new Date(), datesAt = now) {
    const me = inbox.address.toLowerCase();
    return inbox.threads
      .map((t) => threadRecord(t, me, now, datesAt))
      .sort((a, b) => b.lastMessageAt.localeCompare(a.lastMessageAt));
  },

  readRecording(root, threadId) {
    const file = recordingFile(root, threadId);
    if (!existsSync(file)) return null;
    try {
      return JSON.parse(readFileSync(file, "utf8")) as Recording;
    } catch {
      return null;
    }
  },

  writeRecording(root, threadId, patch) {
    if (!isFixtureThreadId(threadId)) return;
    mkdirSync(recordedDir(root), { recursive: true });
    const file = recordingFile(root, threadId);
    const all = existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>) : {};
    for (const [k, v] of Object.entries(patch)) if (v !== undefined) all[k] = v;
    writeFileSync(file, JSON.stringify(all, null, 2) + "\n");
  },

  recording(env) {
    return env.RECORD === "1";
  },

  loadCalendar(root) {
    const file = calendarPath(root);
    if (!existsSync(file)) {
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, JSON.stringify(PLACEHOLDER_CALENDAR, null, 2) + "\n");
    }
    const stat = mtimeOf(file);
    if (calendarCache && calendarCache.file === file && calendarCache.mtime === stat) return calendarCache.fixture;
    const fixture = JSON.parse(readFileSync(file, "utf8")) as FixtureCalendar;
    calendarCache = { file, mtime: stat, fixture };
    return fixture;
  },

  calendarRecords(fixture, now = new Date()) {
    const calendars: CalendarRecord[] = fixture.calendars.map((c) => ({
      id: c.id,
      name: c.name,
      color: c.color ?? null,
      isDefault: Boolean(c.isDefault),
      accessRole: "owner",
    }));
    const events: CalendarEvent[] = fixture.events.map((e) => {
      const attendees: Attendee[] = e.attendees.map((a) => ({
        name: a.name,
        email: a.email.toLowerCase(),
        self: Boolean(a.self),
        organizer: Boolean(a.organizer),
        response: a.response ?? "needsAction",
      }));
      const me = attendees.find((a) => a.self);
      return {
        id: e.id,
        iCalUID: `${e.id}@acme.sample`,
        recurringEventId: e.recurringEventId ?? null,
        calendarId: e.calendarId,
        title: e.title,
        description: e.description ?? null,
        location: e.location ?? null,
        start: resolveFixtureWhen(e.when, e.timeZone, now).toISOString(),
        end: new Date(resolveFixtureWhen(e.when, e.timeZone, now).getTime() + e.durationMinutes * 60_000).toISOString(),
        timeZone: e.timeZone,
        allDay: Boolean(e.allDay),
        status: e.status ?? "confirmed",
        organizer: { name: e.organizer.name, email: e.organizer.email.toLowerCase() },
        attendees,
        joinUrl: e.joinUrl ?? null,
        myResponse: me?.response ?? "needsAction",
        updated: now.toISOString(),
      };
    });
    return { calendars, events };
  },

  suggestGoals() {
    return [
      { title: "Reply to people waiting on me", detail: "A person asked me a question or needs a decision. Not newsletters, not notifications." },
      { title: "Anything with money or a signature", detail: "Invoices, contracts, wires, approvals, legal deadlines. Anything I have to sign or pay." },
      { title: "Close the round", detail: "Investors, term sheets, data room questions, intros to funds. Not vendors selling to startups." },
      { title: "Hire", detail: "Candidates, recruiters I engaged, offers, references, interview scheduling." },
      { title: "Land design partners", detail: "Companies piloting the product, pricing questions, procurement, security reviews." },
      { title: "Ship the launch", detail: "Launch date, press, creators, the website, anything blocking the release." },
    ];
  },
};

/** Today's YYYY-MM-DD in `tz`, plus `days`. */
function localDateKey(now: Date, tz: string, days = 0): string {
  const base = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
  const d = new Date(`${base}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** A wall-clock time on a calendar day in `tz`, as the real instant (DST-correct). */
function wallClock(dateKey: string, hhmm: string, tz: string): Date {
  const naive = new Date(`${dateKey}T${hhmm}:00Z`);
  return new Date(naive.getTime() - tzOffsetMinutes(tz, naive) * 60_000);
}

/** Resolves a fixture's `when` against "now". Exported for the calendar sync and tests. */
export function resolveFixtureWhen(when: FixtureWhen, tz: string, now = new Date()): Date {
  if (when.date) {
    const exact = wallClock(when.date, when.at, tz);
    if (exact.getTime() > now.getTime() || when.weekday === undefined) return exact;
  }
  if (when.weekday !== undefined) {
    for (let i = 1; i <= 7; i++) {
      const key = localDateKey(now, tz, i);
      if (new Date(`${key}T12:00:00Z`).getUTCDay() === when.weekday) return wallClock(key, when.at, tz);
    }
  }
  return wallClock(localDateKey(now, tz, when.day ?? 0), when.at, tz);
}

function mtimeOf(file: string): number {
  try {
    return statSync(file).mtimeMs;
  } catch {
    return 0;
  }
}

function validate(inbox: FixtureInbox, file: string): void {
  const miss = (what: string) => new Error(`${file}: ${what}`);
  if (!inbox || typeof inbox !== "object") throw miss("not an object");
  if (typeof inbox.address !== "string") throw miss("missing address");
  if (!Array.isArray(inbox.threads)) throw miss("missing threads[]");
  const seen = new Set<string>();
  for (const t of inbox.threads) {
    if (!t.id || seen.has(t.id)) throw miss(`thread id missing or repeated: ${t.id}`);
    seen.add(t.id);
    if (!Array.isArray(t.messages) || t.messages.length === 0) throw miss(`thread ${t.id} has no messages`);
  }
  inbox.goals ??= [];
  inbox.vips ??= [];
}

function threadRecord(t: FixtureThread, me: string, now: Date, datesAt: Date): ThreadRecord {
  // Dates named in the sample's text are filled from `datesAt`, the day the sample was opened, so a subject read again later still agrees with the body stored then.
  const fill = (text: string) => (fixtureRoot ? fillSampleDates(fixtureRoot, text, datesAt) : fillRelativeDates(text, datesAt));
  const subject = fill(t.subject);
  const messages: Mail[] = t.messages
    .map((m) => {
      const fromEmail = m.from.email.toLowerCase();
      const isFromMe = m.isFromMe ?? fromEmail === me;
      const labelIds = [...(m.labelIds ?? [])];
      if (isFromMe && !labelIds.includes("SENT")) labelIds.push("SENT");
      if (!isFromMe && !labelIds.includes("INBOX")) labelIds.push("INBOX");
      if ((m.listUnsubscribe || m.listUnsubscribeHeader) && !labelIds.includes(LIST_UNSUBSCRIBE_LABEL)) labelIds.push(LIST_UNSUBSCRIBE_LABEL);
      if (!isFromMe && t.category) labelIds.push(`CATEGORY_${t.category.toUpperCase()}`);
      const body = stripQuoted(fill(m.body));
      const html = m.html === undefined ? undefined : fill(m.html);
      const mail: Mail = {
        id: m.id,
        threadId: t.id,
        from: { name: m.from.name, email: fromEmail },
        to: m.to.map((x) => x.toLowerCase()),
        cc: (m.cc ?? []).map((x) => x.toLowerCase()),
        date: new Date(now.getTime() - m.minutesAgo * 60_000).toISOString(),
        subject,
        body,
        rawBody: html ?? fill(m.body),
        hiddenText: html ? hiddenText(html, fill(m.body)) : "",
        snippet: body.replace(/\s+/g, " ").slice(0, 140),
        labelIds,
        isFromMe,
        ...(m.listUnsubscribeHeader ? { listUnsubscribe: m.listUnsubscribeHeader, ...(m.listUnsubscribePost ? { listUnsubscribePost: m.listUnsubscribePost } : {}) } : {}),
        ...(m.attachments?.length ? { attachments: numberAttachments(m.attachments.map((a) => ({ filename: a.filename, mimeType: a.mimeType, size: a.size ?? sampleAttachmentSize(a.file), providerId: a.file }))) } : {}),
      };
      return mail;
    })
    .sort((a, b) => a.date.localeCompare(b.date));
  const last = messages[messages.length - 1]!;
  const participants: { name: string; email: string }[] = [];
  for (const m of messages) {
    for (const p of [m.from, ...m.to.map((e) => ({ name: "", email: e })), ...m.cc.map((e) => ({ name: "", email: e }))]) {
      if (!participants.some((x) => x.email === p.email)) participants.push({ name: p.name, email: p.email });
      else if (p.name) {
        const ex = participants.find((x) => x.email === p.email)!;
        if (!ex.name) ex.name = p.name;
      }
    }
  }
  return {
    id: t.id,
    subject,
    snippet: last.snippet,
    lastMessageAt: last.date,
    messageCount: messages.length,
    participants,
    messages,
  };
}

/** Written only when fixtures/inbox.json does not exist yet; never overwrites. */
const PLACEHOLDER: FixtureInbox = {
  me: "Dana Reyes, CEO of Acme Inc",
  address: "dana@acme.com",
  team_domain: "acme.com",
  goals: [
    { id: "g1", title: "Close the round", detail: "Investors, term sheets, data room questions. Not vendors selling to startups.", weight: 9 },
    { id: "g2", title: "Land design partners", detail: "Companies piloting Acme, pricing, procurement, security reviews.", weight: 7 },
    { id: "g3", title: "Hire", detail: "Candidates, offers, references, interview scheduling.", weight: 6 },
  ],
  vips: [
    { id: "v1", name: "Priya Natarajan", matchKind: "address", match: "priya@northwind.vc", tier: "inner", rules: { alwaysTop: true } },
    { id: "v2", name: "Globex", matchKind: "domain", match: "globex.com", tier: "key" },
    { id: "v3", name: "Acme team", matchKind: "domain", match: "acme.com", tier: "team" },
    { id: "v4", name: "Our board", matchKind: "description", match: "Anyone who sits on Acme's board or represents a board seat", tier: "inner" },
  ],
  threads: [
    {
      id: "t01",
      subject: "Term sheet redlines",
      messages: [
        {
          id: "t01m1",
          from: { name: "Priya Natarajan", email: "priya@northwind.vc" },
          to: ["dana@acme.com"],
          minutesAgo: 95,
          body: "Dana, two open points on the term sheet: the option pool size and the pro rata clause. Can you confirm by Thursday 5pm so we can circulate the final?\n\nPriya",
        },
      ],
      expect: { lane: "vip" },
    },
    {
      id: "t02",
      subject: "Pilot results and 40 seats",
      messages: [
        {
          id: "t02m1",
          from: { name: "Marcus Hill", email: "marcus.hill@globex.com" },
          to: ["dana@acme.com"],
          minutesAgo: 240,
          body: "The pilot finished and the team wants to roll out to 40 seats. Could you send pricing for an annual plan by Friday?\n\nMarcus",
        },
      ],
      expect: { lane: "vip" },
    },
    {
      id: "t03",
      subject: "Your weekly product digest",
      messages: [
        {
          id: "t03m1",
          from: { name: "Vandelay Weekly", email: "digest@vandelay-news.example" },
          to: ["dana@acme.com"],
          minutesAgo: 600,
          listUnsubscribe: true,
          body: "This week in product: five launches, three pricing changes and one acquisition. Read the full issue online.\n\nUnsubscribe at any time.",
        },
      ],
      expect: { lane: "other" },
    },
  ],
};

/** Written only when fixtures/calendar.json does not exist yet; never overwrites. The real Acme week lives in that file. */
const PLACEHOLDER_CALENDAR: FixtureCalendar = {
  calendars: [{ id: "cal1", name: "Dana Reyes", isDefault: true }],
  events: [
    {
      id: "e1",
      calendarId: "cal1",
      title: "Board sync",
      when: { day: 0, at: "15:00" },
      durationMinutes: 30,
      timeZone: "America/Los_Angeles",
      organizer: { name: "Dana Reyes", email: "dana@acme.com" },
      attendees: [{ name: "Dana Reyes", email: "dana@acme.com", self: true, organizer: true, response: "accepted" }],
    },
  ],
};
