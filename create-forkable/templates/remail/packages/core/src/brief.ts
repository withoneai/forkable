import { and, asc, desc, eq, gte, inArray, lt, ne, sql } from "drizzle-orm";
import { activity } from "./activity.js";
import { BRIEF_DRAFT_MIN_AGE_HOURS, BRIEF_RESPONSE_DEFAULTS, BRIEF_SECTION_MAX, DRAFT_ESCALATE_AFTER, type BriefDraftItem, type BriefItem, type BriefResponse, type BriefSectionKey, type BriefSections } from "./api-types.js";
import type { BriefInput, Ctx, Writer } from "./contract.js";
import { briefs as briefsTable, drafts as draftsTable, events as eventsTable, goals as goalsTable, messages as messagesTable, senders as sendersTable, threadState as threadStateTable, threads as threadsTable } from "./db/schema.js";
import { excludedLabels, normalizeCategories } from "./categories.js";
import { fileCandidates, filedSince } from "./closing.js";
import { newId } from "./ids.js";
import { moneyStillOpen } from "./policy.js";
import { getMailProvider } from "./providers/registry.js";
import { tzOffsetMinutes, wallClockToUtc } from "./tz.js";
import { DEFAULT_NOTIFY, type EventSummary, type NotifySettings } from "./types.js";
import { meOf, writer as writerLayer } from "./writer/index.js";
import { handedOffSql } from "./handoff.js";

/** The [start, end) of `forDate` (YYYY-MM-DD) in `tz`, expressed as UTC instants. */
export function localDayWindowUTC(forDate: string, tz: string | null): { from: Date; to: Date } {
  const naiveUtc = new Date(`${forDate}T00:00:00Z`);
  const offset = tz ? tzOffsetMinutes(tz, naiveUtc) : 0;
  const from = new Date(naiveUtc.getTime() - offset * 60_000);
  return { from, to: new Date(from.getTime() + 864e5) };
}

// The morning brief: built from stored judgments and thread state, never by
// re-reading the inbox. Code picks what goes in and computes the numbers; the
// writer turns the data into lines. Cached per mailbox and day in `briefs`.

export function humanAge(from: Date, now = new Date()): string {
  const ms = Math.max(0, now.getTime() - from.getTime());
  const h = Math.floor(ms / 36e5);
  if (h < 1) return `${Math.max(1, Math.floor(ms / 6e4))}m`;
  if (h < 48) return `${h}h`;
  return `${Math.floor(h / 24)}d`;
}

export async function buildBriefInput(ctx: Ctx, forDate: string, now = new Date()): Promise<BriefInput> {
  const db = ctx.db;
  const mailboxId = ctx.mailbox.id;
  const me = (ctx.mailbox.address ?? "").toLowerCase();
  const goals = await db.select().from(goalsTable).where(eq(goalsTable.mailboxId, mailboxId)).orderBy(goalsTable.position);
  const states = await db
    .select({ state: threadStateTable, thread: threadsTable })
    .from(threadStateTable)
    .innerJoin(threadsTable, eq(threadStateTable.threadId, threadsTable.id))
    .leftJoin(goalsTable, eq(goalsTable.id, threadStateTable.goalId))
    // A thread Remail is working on (handed off) is not the person's to deal with today; it is in With Remail.
    .where(and(eq(threadStateTable.mailboxId, mailboxId), eq(threadStateTable.done, false), sql`not ${handedOffSql(threadStateTable.threadId)}`))
    // Equal priority: your goal order breaks the tie (docs/ORDER.md).
    .orderBy(desc(threadStateTable.priority), asc(sql`coalesce(${goalsTable.position}, 2147483647)`), desc(threadsTable.lastMessageAt));
  const active = states.filter(({ state }) => !state.snoozedUntil || state.snoozedUntil <= now);
  const threadIds = active.map(({ thread }) => thread.id);
  const withDraft = new Set<string>();
  const lastFrom = new Map<string, string>();
  const lastTo = new Map<string, string>();
  if (threadIds.length) {
    for (let i = 0; i < threadIds.length; i += 500) {
      const chunk = threadIds.slice(i, i + 500);
      const ds = await db.select({ threadId: draftsTable.threadId }).from(draftsTable).where(and(inArray(draftsTable.threadId, chunk), sql`${draftsTable.status} <> 'discarded'`));
      for (const d of ds) withDraft.add(d.threadId);
      const ms = await db
        .select({ threadId: messagesTable.threadId, fromName: messagesTable.fromName, fromEmail: messagesTable.fromEmail, to: messagesTable.to, isFromMe: messagesTable.isFromMe })
        .from(messagesTable)
        .where(inArray(messagesTable.threadId, chunk))
        .orderBy(desc(messagesTable.date));
      for (const m of ms) {
        if (!m.isFromMe && !lastFrom.has(m.threadId)) lastFrom.set(m.threadId, m.fromName || m.fromEmail);
        if (m.isFromMe && !lastTo.has(m.threadId)) lastTo.set(m.threadId, m.to.find((t) => t !== me) ?? m.to[0] ?? "them");
      }
    }
  }
  const [screened] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(sendersTable)
    .where(and(eq(sendersTable.mailboxId, mailboxId), eq(sendersTable.status, "screened_out")));

  const gid = (t: typeof threadsTable.$inferSelect) => t.gmailId;
  const from = (t: typeof threadsTable.$inferSelect) => lastFrom.get(t.id) ?? t.participants.find((p) => p.email !== me)?.name ?? "someone";
  const goalTitle = (id: string | null) => goals.find((g) => g.id === id)?.title ?? "Goal";

  const vipsWaiting = active
    .filter(({ state }) => state.lane === "vip")
    .sort((a, b) => a.thread.lastMessageAt.getTime() - b.thread.lastMessageAt.getTime())
    .map(({ state, thread }) => ({ threadId: gid(thread), subject: thread.subject, from: from(thread), age: humanAge(thread.lastMessageAt, now), hasDraft: withDraft.has(state.threadId) }));
  const goalMoves = active
    .filter(({ state }) => state.lane === "goals" || (state.goalId && state.lane !== "other"))
    .map(({ state, thread }) => ({ goalTitle: goalTitle(state.goalId), threadId: gid(thread), subject: thread.subject, from: from(thread), summary: state.summary, confidence: state.confidence }));
  const repliesOwed = active
    .filter(({ state }) => state.needsReply && state.screen !== "quarantine" && (state.lane === "vip" || state.lane === "goals" || state.lane === "reply"))
    .map(({ state, thread }) => ({ threadId: gid(thread), subject: thread.subject, from: from(thread), hasDraft: withDraft.has(state.threadId) }));
  const followUps = active
    .filter(({ state }) => state.followUpAt && state.followUpAt <= now)
    .map(({ thread }) => ({
      threadId: gid(thread),
      subject: thread.subject,
      to: lastTo.get(thread.id) ?? thread.participants.find((p) => p.email !== me)?.name ?? "them",
      daysSilent: Math.floor((now.getTime() - thread.lastMessageAt.getTime()) / 864e5),
    }));

  const today = await todaysMeetings(ctx, forDate);
  const sections = await briefSections(ctx, forDate, now);
  return { forDate, me: await meOf(ctx), goals, vipsWaiting, goalMoves, repliesOwed, followUps, screenedOut: Number(screened?.n ?? 0), today, sections };
}

/**
 * The brief's sections that come straight from thread state, computed on
 * every read so they are never a day old: open threads with money, a
 * signature or a legal deadline, highest priority first; how many threads
 * were filed since the start of the brief's day; how many Remail would file.
 */
export async function briefSections(ctx: Ctx, forDate?: string, now = new Date()): Promise<BriefSections> {
  const day = forDate ?? localDateOf(ctx.settings.timezone, now);
  const since = localDayWindowUTC(day, ctx.settings.timezone).from;
  const me = (ctx.mailbox.address ?? "").toLowerCase();
  const open = await ctx.db
    .select({ state: threadStateTable, thread: threadsTable })
    .from(threadStateTable)
    .innerJoin(threadsTable, eq(threadStateTable.threadId, threadsTable.id))
    .leftJoin(goalsTable, eq(goalsTable.id, threadStateTable.goalId))
    .where(and(eq(threadStateTable.mailboxId, ctx.mailbox.id), eq(threadStateTable.done, false), ne(threadStateTable.screen, "quarantine"), sql`not ${handedOffSql(threadStateTable.threadId)}`))
    .orderBy(desc(threadStateTable.priority), asc(sql`coalesce(${goalsTable.position}, 2147483647)`), desc(threadsTable.lastMessageAt));
  const active = open.filter(({ state }) => !state.snoozedUntil || state.snoozedUntil <= now);
  const item = ({ state, thread }: (typeof active)[number]): BriefItem => ({
    threadId: thread.id,
    subject: thread.subject,
    from: thread.participants.find((p) => p.email && p.email.toLowerCase() !== me)?.name || thread.participants.find((p) => p.email.toLowerCase() !== me)?.email || "someone",
    detail: state.ask ?? state.summary,
  });
  // Drafts written and not sent. `ready` is every one of them on an open thread (one number in the answer);
  // "Waiting drafts" is the ones that have waited a day or more. Each brief day that lists one counts once;
  // from the third the brief asks for a decision.
  const byThread = new Map(active.map((r) => [r.thread.id, r]));
  const waiting = active.length
    ? await ctx.db.select().from(draftsTable).where(and(eq(draftsTable.mailboxId, ctx.mailbox.id), inArray(draftsTable.status, ["proposed", "edited", "saved"]))).orderBy(draftsTable.createdAt)
    : [];
  const ready = waiting.filter((d) => byThread.has(d.threadId));
  const listed = ready.filter((d) => draftIsWaiting(d.createdAt, now));
  if (day === localDateOf(ctx.settings.timezone, now)) {
    const uncounted = listed.filter((d) => d.lastBriefDate !== day);
    if (uncounted.length) {
      await ctx.db.update(draftsTable).set({ briefAppearances: sql`${draftsTable.briefAppearances} + 1`, lastBriefDate: day }).where(inArray(draftsTable.id, uncounted.map((d) => d.id)));
      for (const d of uncounted) d.briefAppearances += 1;
    }
  }
  const drafts: BriefDraftItem[] = listed.map((d) => {
    const base = item(byThread.get(d.threadId)!);
    const escalated = d.briefAppearances >= DRAFT_ESCALATE_AFTER;
    return {
      ...base,
      detail: d.body.replace(/\s+/g, " ").slice(0, 160),
      draftId: d.id,
      status: d.status as BriefDraftItem["status"],
      stale: d.stale,
      briefAppearances: d.briefAppearances,
      escalated,
      choices: escalated ? (["send", "edit", "drop"] as BriefDraftItem["choices"]) : [],
    };
  }).sort((a, b) => b.briefAppearances - a.briefAppearances);

  // VIPs waiting, the longest waiting first; follow-ups that came due (you wrote last, nobody answered).
  const drafted = new Set(waiting.map((d) => d.threadId));
  const vips = active
    .filter(({ state }) => state.lane === "vip")
    .sort((a, b) => a.thread.lastMessageAt.getTime() - b.thread.lastMessageAt.getTime())
    .map((r) => ({ ...item(r), age: humanAge(r.thread.lastMessageAt, now), hasDraft: drafted.has(r.thread.id) }));
  const due = active.filter(({ state }) => state.followUpAt && state.followUpAt <= now);
  const lastTo = new Map<string, string>();
  if (due.length) {
    const mine = await ctx.db
      .select({ threadId: messagesTable.threadId, to: messagesTable.to })
      .from(messagesTable)
      .where(and(inArray(messagesTable.threadId, due.map((r) => r.thread.id)), eq(messagesTable.isFromMe, true)))
      .orderBy(desc(messagesTable.date));
    for (const m of mine) if (!lastTo.has(m.threadId)) lastTo.set(m.threadId, m.to.find((t) => t !== me) ?? m.to[0] ?? "them");
  }
  const followUps = due.map((r) => ({ ...item(r), to: lastTo.get(r.thread.id) ?? item(r).from, daysSilent: Math.floor((now.getTime() - r.thread.lastMessageAt.getTime()) / 864e5) }));
  // Filed for you: the count, and why, most common reason first.
  const filed = await filedSince(ctx, since);
  const byReason = new Map<string, number>();
  for (const f of filed) byReason.set(f.reason, (byReason.get(f.reason) ?? 0) + 1);
  const reasons = [...byReason.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([reason, count]) => ({ reason, count }));

  return {
    ...arrangeBriefSections({
      // A pin outranks a snooze: a pinned thread is in the brief until it is done or unpinned.
      pinned: open.filter(({ state }) => state.pinned).map(item),
      // Money that is still open: owed, unsigned or waiting on a decision. A paid receipt is not listed.
      money: active.filter(({ state }) => moneyStillOpen(state)).map(item),
      promised: active.filter(({ state }) => state.promised).map(item),
      vips,
      drafts,
      followUps,
    }),
    filed: { count: filed.length, since: since.toISOString(), reasons },
    fileSuggestions: (await fileCandidates(ctx)).length,
    draftsReady: ready.length,
  };
}

/** A draft is "waiting" once it was written at least 24 hours ago. One written today is ready, not waiting. */
export function draftIsWaiting(createdAt: Date, now: Date = new Date()): boolean {
  return now.getTime() - createdAt.getTime() >= BRIEF_DRAFT_MIN_AGE_HOURS * 3600_000;
}

type ThreadSections = Pick<BriefSections, BriefSectionKey>;

/**
 * What the brief lists, decided here and not in the UI. Each thread goes to the first section that claims it,
 * in the order Pinned, Money and signatures, You promised, VIPs waiting, Waiting drafts, Follow-ups, and to no
 * other. Then each section keeps its first five and counts the rest in `more`. A thread counted in `more` is
 * still claimed: it does not turn up further down. The order inside a section is the order it came in. Pure.
 */
export function arrangeBriefSections(all: ThreadSections, max = BRIEF_SECTION_MAX): ThreadSections & { more: Record<BriefSectionKey, number> } {
  const claimed = new Set<string>();
  const more = { pinned: 0, money: 0, promised: 0, vips: 0, drafts: 0, followUps: 0 };
  const take = <T extends { threadId: string }>(key: BriefSectionKey, items: T[]): T[] => {
    const own: T[] = [];
    for (const i of items) {
      if (claimed.has(i.threadId)) continue;
      claimed.add(i.threadId);
      own.push(i);
    }
    more[key] = Math.max(0, own.length - max);
    return own.slice(0, max);
  };
  // The calls run in BRIEF_SECTION_ORDER; that order is the rule.
  const pinned = take("pinned", all.pinned);
  const money = take("money", all.money);
  const promised = take("promised", all.promised);
  const vips = take("vips", all.vips);
  const drafts = take("drafts", all.drafts);
  const followUps = take("followUps", all.followUps);
  return { pinned, money, promised, vips, drafts, followUps, more };
}

// ---- when a brief is due ---------------------------------------------------------------

const HHMM = /^([01]\d|2[0-3]):([0-5]\d)$/;
export const minutesOfDay = (hhmm: string): number => {
  const m = HHMM.exec(hhmm);
  return m ? Number(m[1]) * 60 + Number(m[2]) : NaN;
};

/** At most two valid "HH:MM" times, no repeats, earliest first. Empty when none is valid. */
export function normalizeBriefTimes(input: unknown): string[] {
  if (!Array.isArray(input)) return [];
  const ok = [...new Set(input.filter((t): t is string => typeof t === "string" && HHMM.test(t)))];
  return ok.sort((a, b) => minutesOfDay(a) - minutesOfDay(b)).slice(0, 2);
}

/** The mailbox's brief times: settings.briefTimes when set, else the single briefTime. */
export function briefTimesOf(settings: { briefTime: string; briefTimes?: string[] | null }): string[] {
  const times = normalizeBriefTimes(settings.briefTimes ?? []);
  return times.length ? times : [HHMM.test(settings.briefTime) ? settings.briefTime : "07:30"];
}

export const notifyOf = (settings: { notify?: NotifySettings | null }): NotifySettings => ({ ...DEFAULT_NOTIFY, ...(settings.notify ?? {}) });

const zoneOf = (tz: string | null | undefined): string => {
  if (tz) {
    try {
      new Intl.DateTimeFormat("en-US", { timeZone: tz });
      return tz;
    } catch {
      // fall through to the server's zone
    }
  }
  return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
};

/** The wall clock in `tz` at `now`: the local date and the minutes since local midnight. */
export function localClock(tz: string | null | undefined, now = new Date()): { date: string; minutes: number } {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: zoneOf(tz), year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(now);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "00";
  return { date: `${get("year")}-${get("month")}-${get("day")}`, minutes: (Number(get("hour")) % 24) * 60 + Number(get("minute")) };
}

/**
 * The brief that is due now, if any: the latest brief time the local clock
 * has passed today, unless it already ran (`ran` is the day's `briefs.slots`).
 * One answer per time per local day, whatever the clock does: on the day the
 * clocks go forward a 02:30 brief is due at 03:00 (02:30 never happens), and
 * on the day they go back a 01:30 brief runs at the first 01:30 only.
 */
export function dueBriefSlot(times: string[], tz: string | null | undefined, now: Date, ran: string[]): { forDate: string; slot: string } | null {
  const { date, minutes } = localClock(tz, now);
  const passed = times.filter((t) => minutesOfDay(t) <= minutes);
  const slot = passed[passed.length - 1];
  if (!slot || ran.includes(slot)) return null;
  return { forDate: date, slot };
}

/** When the next brief will be written: the next brief time on the local clock, as an instant. */
export function nextBriefAt(times: string[], tz: string | null | undefined, now = new Date()): Date {
  const zone = zoneOf(tz);
  const { date } = localClock(zone, now);
  const candidates: Date[] = [];
  for (let d = 0; d <= 2; d++) {
    const day = new Date(`${date}T12:00:00Z`);
    day.setUTCDate(day.getUTCDate() + d);
    for (const t of times) candidates.push(wallClockToUtc(`${day.toISOString().slice(0, 10)}T${t}:00`, zone));
  }
  return candidates.filter((c) => c.getTime() > now.getTime()).sort((a, b) => a.getTime() - b.getTime())[0] ?? new Date(now.getTime() + 864e5);
}

/** How far the sorting is: inbound messages in the tabs the mailbox reads, and how many still wait for a judgment. */
export async function sortingProgress(ctx: Ctx): Promise<{ pending: number; judged: number; total: number }> {
  const off = excludedLabels(normalizeCategories(ctx.settings.mailCategories));
  const [r] = await ctx.db
    .select({ total: sql<number>`count(*)::int`, pending: sql<number>`(count(*) filter (where ${messagesTable.judgedAt} is null))::int` })
    .from(messagesTable)
    .where(and(
      eq(messagesTable.mailboxId, ctx.mailbox.id),
      eq(messagesTable.isFromMe, false),
      off.length ? sql`not (${messagesTable.labelIds} ?| array[${sql.join(off.map((l) => sql`${l}`), sql`, `)}]::text[])` : undefined,
    ));
  const total = Number(r?.total ?? 0);
  const pending = Number(r?.pending ?? 0);
  return { pending, judged: total - pending, total };
}

// ---- the brief by email, to yourself only -----------------------------------------------

/**
 * Thrown when the brief is asked to go anywhere but the mailbox's own address (`not_own_address`), or when the
 * mail provider does not confirm that the stored address is the mailbox's own (`address_unconfirmed`). Nothing is sent.
 */
export class BriefEmailRefused extends Error {
  constructor(message: string, readonly code: "not_own_address" | "address_unconfirmed" = "not_own_address") { super(message); }
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** The brief as an email: a subject, a plain-text body and the same thing as simple HTML. No links, no images, no tracking. */
export function briefEmail(res: BriefResponse): { subject: string; text: string; html: string } {
  const s = res.sections;
  /** A section's lines, with "and N more" when it holds more than it lists. */
  const withMore = (key: BriefSectionKey, items: string[]) => (s.more?.[key] ? [...items, `and ${s.more[key]} more`] : items);
  const groups: { title: string; items: string[] }[] = [
    { title: "Pinned", items: withMore("pinned", s.pinned.map((i) => `${i.from}: ${i.subject}`)) },
    { title: "Money and signatures", items: withMore("money", s.money.map((i) => `${i.from}: ${i.subject}`)) },
    { title: "You promised", items: withMore("promised", s.promised.map((i) => `${i.from}: ${i.subject}`)) },
    { title: "VIPs waiting", items: withMore("vips", s.vips.map((v) => `${v.from}: ${v.subject} (${v.age}${v.hasDraft ? ", draft ready" : ""})`)) },
    { title: "Waiting drafts", items: withMore("drafts", s.drafts.map((d) => `${d.from}: ${d.subject}${d.escalated ? ` (waited through ${d.briefAppearances} briefs: send, edit or drop)` : ""}`)) },
    { title: "Today", items: res.today.meetings.map((m) => `${new Date(m.start).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: m.timeZone ?? undefined })} ${m.title}${m.needsRsvp ? " (needs your answer)" : ""}`) },
    { title: "Follow-ups due", items: withMore("followUps", s.followUps.map((f) => `No reply from ${f.to} in ${f.daysSilent} days: ${f.subject}`)) },
    { title: "Filed for you", items: s.filed.count ? [`${s.filed.count} ${s.filed.count === 1 ? "thread" : "threads"} filed`, ...s.filed.reasons.map((r) => `${r.count} x ${r.reason}`)] : [] },
  ].filter((g) => g.items.length > 0);
  const lead = res.text || res.lines.map((l) => `${l.title}. ${l.detail}`).slice(0, 3).join(" ") || "Nothing needs you right now.";
  const text = [lead, ...groups.map((g) => `\n${g.title}\n${g.items.slice(0, 8).map((i) => `- ${i}`).join("\n")}`), "\nSent by Remail to your own address, because you turned on the brief by email. Turn it off in Settings."].join("\n");
  const html = [
    `<div style="font-family:system-ui,sans-serif;font-size:14px;line-height:1.5;color:#111">`,
    `<p>${esc(lead)}</p>`,
    ...groups.map((g) => `<h3 style="font-size:14px;margin:16px 0 4px">${esc(g.title)}</h3><ul style="margin:0;padding-left:18px">${g.items.slice(0, 8).map((i) => `<li>${esc(i)}</li>`).join("")}</ul>`),
    `<p style="color:#666;font-size:12px;margin-top:20px">Sent by Remail to your own address, because you turned on the brief by email. Turn it off in Settings.</p>`,
    `</div>`,
  ].join("");
  return { subject: `Your Remail brief for ${res.forDate}`, text, html };
}

/**
 * Emails the brief to the mailbox's own address through the user's grant
 * (the provider's send action, a ledger row like any other call). This is
 * the only mail Remail ever sends without a keypress, and only when
 * settings.notify.emailBrief is on. Any other recipient is refused here, in
 * code, before the provider is called.
 *
 * The stored address can be a guess (the connection's title in One, or the
 * most common recipient of inbound mail when the profile could not be read
 * at sign-in, which on a busy mailing list is the list). So before every
 * send the provider is asked whose mailbox this is, and the brief goes out
 * only when it names the stored address. One read per brief.
 */
export async function emailBriefToSelf(ctx: Ctx, res: BriefResponse, to?: string | null): Promise<{ to: string; messageId: string }> {
  const own = (ctx.mailbox.address ?? "").trim().toLowerCase();
  if (!own || !own.includes("@")) throw new BriefEmailRefused("Remail does not know this mailbox's own address yet, so the brief was not sent.");
  const target = (to ?? own).trim().toLowerCase();
  if (target !== own) throw new BriefEmailRefused("The brief is only ever sent to the mailbox's own address.");
  const provider = getMailProvider(ctx.mailbox.mailProvider);
  let confirmed: string | null = null;
  try {
    confirmed = ((await provider.address?.(ctx)) ?? "").trim().toLowerCase() || null;
  } catch (e) {
    if ((e as { code?: string }).code === "reconnect_required") throw e;
  }
  if (confirmed !== own) throw new BriefEmailRefused("Remail could not confirm with your mail provider that this is the mailbox's own address, so the brief was not sent.", "address_unconfirmed");
  const mail = briefEmail(res);
  const sent = await provider.send(ctx, { to: [own], subject: mail.subject, body: mail.text, html: mail.html, summary: activity.emailBrief(res.forDate, own) });
  return { to: own, messageId: sent.messageId };
}

/** Stores a written brief for its day and records which brief time wrote it, so that time does not run twice. */
export async function storeBrief(ctx: Ctx, res: BriefResponse, slots: string[]): Promise<void> {
  const [row] = await ctx.db.select({ slots: briefsTable.slots }).from(briefsTable).where(and(eq(briefsTable.mailboxId, ctx.mailbox.id), eq(briefsTable.forDate, res.forDate))).limit(1);
  const all = [...new Set([...(row?.slots ?? []), ...slots])];
  await ctx.db
    .insert(briefsTable)
    .values({ id: newId("brief"), mailboxId: ctx.mailbox.id, forDate: res.forDate, kpis: res.kpis, lines: res.lines, text: res.text, engine: res.engine, model: res.model, slots: all })
    .onConflictDoUpdate({ target: [briefsTable.mailboxId, briefsTable.forDate], set: { kpis: res.kpis, lines: res.lines, text: res.text, engine: res.engine, model: res.model, slots: all, createdAt: new Date() } });
}

/** YYYY-MM-DD in `tz` (or the server's zone). */
export function localDateOf(tz: string | null, now = new Date()): string {
  try {
    return new Intl.DateTimeFormat("en-CA", { timeZone: tz ?? undefined, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
  } catch {
    return now.toISOString().slice(0, 10);
  }
}

/** Today's meetings, in order, for the brief's Today section and `codeOnlyBrief`. */
export async function todaysMeetings(ctx: Ctx, forDate: string): Promise<EventSummary[]> {
  const { from, to } = localDayWindowUTC(forDate, ctx.settings.timezone);
  const rows = await ctx.db
    .select()
    .from(eventsTable)
    .where(and(eq(eventsTable.mailboxId, ctx.mailbox.id), ne(eventsTable.status, "cancelled"), gte(eventsTable.start, from), lt(eventsTable.start, to)))
    .orderBy(eventsTable.start);
  return rows.map((e) => ({
    eventId: e.id,
    title: e.title,
    start: e.start.toISOString(),
    end: e.end.toISOString(),
    timeZone: e.timeZone,
    joinUrl: e.joinUrl,
    attendees: e.attendees.map((a) => ({ name: a.name, email: a.email })),
    myResponse: e.myResponse,
    needsRsvp: e.myResponse === "needsAction" && e.attendees.length > 1,
  }));
}

export const brief = {
  buildInput: buildBriefInput,

  /** The brief for a day: generated on first ask, cached in `briefs`. */
  async build(ctx: Ctx, w: Writer, forDate: string, opts: { force?: boolean; slot?: string; slots?: string[] } = {}): Promise<BriefResponse> {
    if (!opts.force) {
      const [cached] = await ctx.db.select().from(briefsTable).where(and(eq(briefsTable.mailboxId, ctx.mailbox.id), eq(briefsTable.forDate, forDate))).limit(1);
      if (cached) {
        const today = await todaysMeetings(ctx, forDate);
        return {
          forDate: cached.forDate,
          generatedAt: cached.createdAt.toISOString(),
          kpis: cached.kpis,
          lines: cached.lines.map((l) => ({ ...l, tone: (["neutral", "positive", "warning", "negative"] as const).find((t) => t === l.tone) })),
          text: cached.text,
          engine: cached.engine,
          model: cached.model,
          today: { meetings: today, invitesWaiting: today.filter((m) => m.needsRsvp).length, conflicts: [] },
          sections: await briefSections(ctx, forDate),
          ...BRIEF_RESPONSE_DEFAULTS,
          slot: cached.slots[cached.slots.length - 1] ?? null,
        };
      }
    }
    const input = await buildBriefInput(ctx, forDate);
    const slot = opts.slot ?? "manual";
    const res = { ...(await writerLayer.brief(ctx, w, input)), slot };
    await storeBrief(ctx, res, opts.slots ?? [slot]);
    return res;
  },
};
