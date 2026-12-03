import { sql } from "drizzle-orm";
import {
  boolean, index, integer, jsonb, pgTable, primaryKey, real, serial, text, timestamp, uniqueIndex,
} from "drizzle-orm/pg-core";
import type { MailCategory } from "../categories.js";
import type { OnboardingState } from "../onboarding.js";
import type { Attendee, CalendarProviderKey, ChatBlocks, Decision, EventStatus, Judgment, MailAttachment, MailProviderKey, NotifySettings, RsvpResponse, ThreadPhase, Thresholds, VipRules, VoiceProfile, WorkingHours, ConferencingProvider } from "../types.js";

// One schema, local (embedded Postgres) or hosted (Hyperdrive + Neon).
// Ids are text: Gmail ids for threads/messages, random ids elsewhere.

export interface MailboxSyncState {
  historyId?: string;
  newestInternalDate?: string;
  initialImportDone?: boolean;
  lastError?: string | null;
  /** Set on the first failed Jev call, cleared on the next good one. Remail holds mail while it is set and only lets the writer judge after an hour, with drafting off. */
  jevDownSince?: string | null;
  /** The last reconcile: what the provider listed against what Remail has judged. */
  reconcile?: { at: string; listed: number; missing: number; requeued: number; stuck: number } | null;
  /**
   * The first import: how far back it read, how many threads it covered, and
   * how many older inbound messages were marked judged without a Jev call
   * (only the latest inbound message of each thread is judged on a backfill).
   * `capped` is true when the thread cap stopped it before the window ended.
   */
  backfill?: { at: string; days: number; threads: number; skippedOlder: number; capped: boolean } | null;
  /**
   * The one-time repair of rows stored before the fixes (repair.ts): which version ran, when, and what it
   * changed. Absent on a mailbox that has not run since the upgrade.
   */
  repair?: { version: number; at: string; drafts: number; received: number; autoReplies: number; reopened: number } | null;
  /** The sample's three hand-offs were seeded (once; taking them back never seeds them again). */
  handoffsSeeded?: boolean;
}

export const users = pgTable("users", {
  id: text("id").primaryKey(),
  name: text("name"),
  email: text("email"),
  oneUserId: text("one_user_id"),          // from /v1/users/whoami
  avatarUrl: text("avatar_url"),           // from /v1/users/me (One's profile picture)
  /** First run: what this person has learned and checked off (docs/ONBOARDING.md). Per person, so a second account or device never teaches it twice. */
  onboarding: jsonb("onboarding").$type<OnboardingState>().default({}).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

/** remail_sid cookie -> user. The cookie is the session; nothing expires. */
export const sessions = pgTable("sessions", {
  sid: text("sid").primaryKey(),
  userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

/** Key mode: the one string @withone/connect hands us per user. Stored as given. */
export const connectUsers = pgTable("connect_users", {
  userId: text("user_id").primaryKey().references(() => users.id, { onDelete: "cascade" }),
  reference: text("reference").notNull(),
  connectUserId: text("connect_user_id"),  // cu_… parsed for the dedup lookup
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
}, (t) => [index("connect_users_cu_idx").on(t.connectUserId)]);

export const mailboxes = pgTable("mailboxes", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  source: text("source").$type<"sample" | "live">().notNull(),
  mode: text("mode").$type<"fixture" | "connect" | "key">().notNull(),
  connectionKey: text("connection_key"),   // key mode (dev) or the granted connection's key
  address: text("address"),                // the mailbox address when known
  label: text("label").notNull(),          // "Acme sample inbox", "dana@…"
  status: text("status").$type<"active" | "reconnect_required" | "paused">().default("active").notNull(),
  lastSyncAt: timestamp("last_sync_at", { withTimezone: true }),
  syncState: jsonb("sync_state").$type<MailboxSyncState>().default({}).notNull(),
  /** Which MailProvider this mailbox talks through: "gmail", or "outlook-mail" when the grant reaches Outlook and no Gmail (fixture-verified, not yet on a real grant). */
  mailProvider: text("mail_provider").$type<MailProviderKey>().default("gmail").notNull(),
  /** null until the user connects a calendar. */
  calendarProvider: text("calendar_provider").$type<CalendarProviderKey>(),
  calendarConnectionKey: text("calendar_connection_key"),
  calendarSyncState: jsonb("calendar_sync_state").$type<{ lastError?: string | null }>().default({}).notNull(),
  calendarLastSyncAt: timestamp("calendar_last_sync_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

export const threads = pgTable("threads", {
  id: text("id").primaryKey(),             // `${mailboxId}:${gmailThreadId}`
  gmailId: text("gmail_id").notNull(),
  mailboxId: text("mailbox_id").notNull().references(() => mailboxes.id, { onDelete: "cascade" }),
  subject: text("subject").notNull(),
  snippet: text("snippet").default("").notNull(),
  lastMessageAt: timestamp("last_message_at", { withTimezone: true }).notNull(),
  messageCount: integer("message_count").default(1).notNull(),
  participants: jsonb("participants").$type<{ name: string; email: string }[]>().default([]).notNull(),
  historyId: text("history_id"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
}, (t) => [index("threads_mailbox_idx").on(t.mailboxId, t.lastMessageAt)]);

export const messages = pgTable("messages", {
  id: text("id").primaryKey(),             // `${mailboxId}:${gmailMessageId}`
  gmailId: text("gmail_id").notNull(),
  threadId: text("thread_id").notNull().references(() => threads.id, { onDelete: "cascade" }),
  mailboxId: text("mailbox_id").notNull().references(() => mailboxes.id, { onDelete: "cascade" }),
  fromName: text("from_name").notNull(),
  fromEmail: text("from_email").notNull(),
  to: jsonb("to").$type<string[]>().default([]).notNull(),
  cc: jsonb("cc").$type<string[]>().default([]).notNull(),
  date: timestamp("date", { withTimezone: true }).notNull(),
  subject: text("subject").notNull(),
  body: text("body").notNull(),            // sanitized: quotes stripped, html to text
  rawBody: text("raw_body"),
  /** The message's own text/html part, fetched once from Gmail when the reader opens it. Null until then, or when the mail has no HTML part. */
  html: text("html"),
  hiddenText: text("hidden_text").default("").notNull(),
  snippet: text("snippet").default("").notNull(),
  labelIds: jsonb("label_ids").$type<string[]>().default([]).notNull(),
  isFromMe: boolean("is_from_me").default(false).notNull(),
  messageIdHeader: text("message_id_header"),
  /** The List-Unsubscribe header as the sender wrote it ("<https://…>, <mailto:…>"), when the provider gave headers or the user asked to unsubscribe. */
  listUnsubscribe: text("list_unsubscribe"),
  /** The List-Unsubscribe-Post header ("List-Unsubscribe=One-Click" means a single POST is enough, RFC 8058). */
  listUnsubscribePost: text("list_unsubscribe_post"),
  /** Files attached to the message: what they are, never their bytes (those are fetched from the provider when asked for). */
  attachments: jsonb("attachments").$type<MailAttachment[]>().default([]).notNull(),
  judgedAt: timestamp("judged_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
}, (t) => [index("messages_thread_idx").on(t.threadId, t.date), index("messages_mailbox_idx").on(t.mailboxId, t.judgedAt)]);

/** Every answer Jev (or the fallback) gave, one row per question per message. */
export const judgments = pgTable("judgments", {
  id: serial("id").primaryKey(),
  messageId: text("message_id").notNull().references(() => messages.id, { onDelete: "cascade" }),
  mailboxId: text("mailbox_id").notNull(),
  question: text("question").notNull(),
  label: text("label").notNull(),
  kind: text("kind").$type<Judgment["kind"]>().notNull(),
  answer: text("answer").notNull(),
  probability: real("probability").notNull(),
  confidence: real("confidence").notNull(),
  probabilities: jsonb("probabilities").$type<Record<string, number>>(),
  model: text("model").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
}, (t) => [index("judgments_message_idx").on(t.messageId)]);

/** Where a thread sits and why. Recomputed from stored judgments when goals/weights change. */
export const threadState = pgTable("thread_state", {
  threadId: text("thread_id").primaryKey().references(() => threads.id, { onDelete: "cascade" }),
  mailboxId: text("mailbox_id").notNull(),
  lane: text("lane").$type<Decision["lane"]>().notNull(),
  rule: text("rule").notNull(),
  priority: integer("priority").default(0).notNull(),
  confidence: real("confidence").default(1).notNull(),
  check: boolean("check").default(false).notNull(),
  checkReason: text("check_reason"),
  goalId: text("goal_id"),
  vipId: text("vip_id"),
  needsReply: boolean("needs_reply").default(false).notNull(),
  ball: text("ball"),
  urgency: integer("urgency").default(0).notNull(),
  kind: text("kind"),
  screen: text("screen").$type<"pass" | "strip" | "quarantine">().default("pass").notNull(),
  summary: text("summary"),
  ask: text("ask"),
  /** One line, at most 14 words: what happened, for the Next card. Written by the same summary call. */
  gist: text("gist"),
  done: boolean("done").default(false).notNull(),
  doneReason: text("done_reason"),
  /** When the thread was closed. A message newer than this reopens it. */
  doneAt: timestamp("done_at", { withTimezone: true }),
  /** Why Remail would file this thread for you, in words; null when no filing rule matches or a guard holds it back. */
  autoFile: text("auto_file"),
  /** Who filed it: "remail" (auto-filing on), "suggestion" (you accepted Remail's suggestion). Null when you closed it yourself or it is open. */
  filedBy: text("filed_by").$type<"remail" | "suggestion">(),
  filedAt: timestamp("filed_at", { withTimezone: true }),
  /** The lane the user moved this thread to. The rules never move it back; a new message keeps it; quarantine still wins. Null hands the thread back to the rules. */
  manualLane: text("manual_lane").$type<Decision["lane"]>(),
  /** When the user last moved the thread by hand (the move action). A lane set by a review correction does not stamp it. */
  manualLaneAt: timestamp("manual_lane_at", { withTimezone: true }),
  /** Pinned by the user: never filed, never closed by the archive mirror, first in its lane, always in the brief. */
  pinned: boolean("pinned").default(false).notNull(),
  /** Set by Undo to the latest inbound message at that moment: that message is never filed or mirrored closed again. */
  keepOpenMessageId: text("keep_open_message_id"),
  /** Set when Remail archived the thread in the mailbox (INBOX removed), so Undo knows to put it back. */
  archivedAt: timestamp("archived_at", { withTimezone: true }),
  /**
   * The provider ids of the messages Remail moved when it archived the thread, as they are after the move (Outlook,
   * where a message is moved one by one and gets a new id). Undo moves back these and no others. Null on Gmail,
   * whose archive is one thread-wide call.
   */
  archivedMessageIds: jsonb("archived_message_ids").$type<string[]>(),
  /** When the archive mirror last read this thread from the provider to see whether it is still in the inbox. */
  mirrorCheckedAt: timestamp("mirror_checked_at", { withTimezone: true }),
  snoozedUntil: timestamp("snoozed_until", { withTimezone: true }),
  replyLater: boolean("reply_later").default(false).notNull(),
  followUpAt: timestamp("follow_up_at", { withTimezone: true }),
  /** When a due follow-up last brought the thread back. Cleared when anyone writes again. */
  followUpShownAt: timestamp("follow_up_shown_at", { withTimezone: true }),
  judgedBy: text("judged_by"),              // jev | writer-fallback
  /** Money, a signature or a legal deadline is involved: never filed automatically, priority floor, always in the brief. */
  money: boolean("money").default(false).notNull(),
  /** Jev's "did you promise something that is still open?" for the latest judged message, 0..1. Null before it was asked. */
  commitment: real("commitment"),
  /** The commitment is at or over its line and the latest message did not close the thread: listed under "You promised" in the brief. */
  promised: boolean("promised").default(false).notNull(),
  /** The thread's matter: `org#DOC` when a document number was found, else `org|stem`. Threads that share it are about the same thing. */
  matterKey: text("matter_key"),
  /** `org|stem` when the subject leaves at least two content words; the looser match, used only when a thread carries no number. */
  matterStem: text("matter_stem"),
  /** The document number (an invoice, an order, an envelope), upper case. */
  matterDoc: text("matter_doc"),
  /** What the latest message says about the matter: "paid" and "completed" close its sibling threads; "reminder" is a request or a dunning step. */
  matterRole: text("matter_role").$type<"paid" | "completed" | "reminder">(),
  /** Why Remail would close this thread because of its matter (a receipt arrived, everyone signed, the event ended), in words. Null when nothing does. Filed like any filing candidate, and undoable. */
  matterClose: text("matter_close"),
  /**
   * Why Remail only suggests the matter's close and never does it by itself, in words ("a reply is owed", "you pinned it",
   * "the receipt came from a different sender than this thread"). Null when nothing holds it. Set only with `matter_close`.
   */
  matterHold: text("matter_hold"),
  /** When the urgent VIP event was raised for this thread. It is raised once per thread, so this is never cleared. */
  urgentNotifiedAt: timestamp("urgent_notified_at", { withTimezone: true }),
  /** Where the conversation stands after its latest judged message: open_question | commitment_pending | resolved_fyi | closed_thanks. */
  threadPhase: text("thread_phase").$type<ThreadPhase>(),
  /** The flagged money is still open (owed, unsigned, waiting on the user): `Decision.moneyOpen`. What the row chip and the brief show; `money` stays the filing guard. */
  moneyOpen: boolean("money_open").default(false).notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
}, (t) => [index("thread_state_lane_idx").on(t.mailboxId, t.lane, t.done), index("thread_state_matter_idx").on(t.mailboxId, t.matterKey)]);

export const drafts = pgTable("drafts", {
  id: text("id").primaryKey(),
  threadId: text("thread_id").notNull().references(() => threads.id, { onDelete: "cascade" }),
  mailboxId: text("mailbox_id").notNull(),
  replyToMessageId: text("reply_to_message_id"),
  to: jsonb("to").$type<string[]>().default([]).notNull(),
  /** Cc and Bcc the person added in the composer. Empty for a draft Remail wrote. */
  cc: jsonb("cc").$type<string[]>().default([]).notNull(),
  bcc: jsonb("bcc").$type<string[]>().default([]).notNull(),
  subject: text("subject").notNull(),
  body: text("body").notNull(),
  engine: text("engine").notNull(),         // local | one | connect | fixture
  model: text("model").notNull(),
  status: text("status").$type<"proposed" | "edited" | "saved" | "sent" | "discarded">().default("proposed").notNull(),
  gmailDraftId: text("gmail_draft_id"),
  validator: jsonb("validator").$type<{ ok: boolean; reasons: string[] }>(),
  /** A draft you edited that a newer message has overtaken: kept, never rewritten, shown as out of date. */
  stale: boolean("stale").default(false).notNull(),
  /** The message that overtook it: `${mailboxId}:${providerMessageId}`. */
  staleMessageId: text("stale_message_id"),
  /** How many daily briefs have listed this draft while it waited unsent. From the third the brief escalates it: send, edit or drop. */
  briefAppearances: integer("brief_appearances").default(0).notNull(),
  /** Two ways to answer a decision: index 0 is Remail's pick. Null for a single draft. `body` holds option `shown`, with the person's edits. */
  options: jsonb("options").$type<{ label: string; body: string }[]>(),
  shown: integer("shown").default(0).notNull(),
  /** The last brief day (YYYY-MM-DD) that counted it, so a refresh on the same day does not count twice. */
  lastBriefDate: text("last_brief_date"),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
}, (t) => [index("drafts_thread_idx").on(t.threadId)]);

export const goals = pgTable("goals", {
  id: text("id").primaryKey(),
  mailboxId: text("mailbox_id").notNull().references(() => mailboxes.id, { onDelete: "cascade" }),
  title: text("title").notNull(),
  /** The user's own short title for the row chip, at most 16 characters. Null means it is derived from the title. */
  shortTitle: text("short_title"),
  detail: text("detail").default("").notNull(),
  weight: integer("weight").default(5).notNull(),   // 0..10
  paused: boolean("paused").default(false).notNull(),
  position: integer("position").default(0).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

export const vips = pgTable("vips", {
  id: text("id").primaryKey(),
  mailboxId: text("mailbox_id").notNull().references(() => mailboxes.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  matchKind: text("match_kind").$type<"address" | "domain" | "description">().notNull(),
  match: text("match").notNull(),
  tier: text("tier").$type<"inner" | "key" | "team">().default("key").notNull(),
  rules: jsonb("rules").$type<VipRules>().default({}).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

/** Screener memory: let in or screened out once, remembered forever. */
export const senders = pgTable("senders", {
  mailboxId: text("mailbox_id").notNull().references(() => mailboxes.id, { onDelete: "cascade" }),
  email: text("email").notNull(),
  name: text("name"),
  status: text("status").$type<"unknown" | "let_in" | "screened_out">().default("unknown").notNull(),
  firstSeenAt: timestamp("first_seen_at", { withTimezone: true }).defaultNow().notNull(),
  messageCount: integer("message_count").default(0).notNull(),
  iWroteToThem: boolean("i_wrote_to_them").default(false).notNull(),
  /** "Always in <lane>": the user's standing choice for this sender's mail, applied before the lane rules. */
  laneOverride: text("lane_override").$type<Decision["lane"]>(),
  /** When the lane rule was made. Null for one made before this was kept. */
  laneOverrideAt: timestamp("lane_override_at", { withTimezone: true }),
  /** "Never file mail from this sender": a filing guard like the others. Remail never files their threads, by a rule or by a matter. */
  neverFile: boolean("never_file").default(false).notNull(),
  neverFileAt: timestamp("never_file_at", { withTimezone: true }),
  /** When the user unsubscribed from this sender through Remail (which also screened them out). Listed in the sender rules as "unsubscribed" while the sender is still screened out; cleared when the sender is let back in. */
  unsubscribedAt: timestamp("unsubscribed_at", { withTimezone: true }),
}, (t) => [primaryKey({ columns: [t.mailboxId, t.email] })]);

export const calendars = pgTable("calendars", {
  id: text("id").primaryKey(),               // `${mailboxId}:${providerCalendarId}`
  providerId: text("provider_id").notNull(), // the provider's own calendar id
  mailboxId: text("mailbox_id").notNull().references(() => mailboxes.id, { onDelete: "cascade" }),
  provider: text("provider").$type<CalendarProviderKey>().notNull(),
  connectionKey: text("connection_key"),
  name: text("name").notNull(),
  color: text("color"),
  shown: boolean("shown").default(true).notNull(),
  countsForAvailability: boolean("counts_for_availability").default(true).notNull(),
  isDefault: boolean("is_default").default(false).notNull(),
  accessRole: text("access_role").$type<"owner" | "writer" | "reader" | "freeBusyReader">().default("owner").notNull(),
  syncState: text("sync_state").$type<"live" | "resyncing" | "reconnect_required">().default("live").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
}, (t) => [index("calendars_mailbox_idx").on(t.mailboxId)]);

export const events = pgTable("events", {
  id: text("id").primaryKey(),                // `${calendarId}:${providerEventId}`
  providerId: text("provider_id").notNull(),  // the provider's own event id
  calendarId: text("calendar_id").notNull().references(() => calendars.id, { onDelete: "cascade" }),
  mailboxId: text("mailbox_id").notNull(),
  iCalUid: text("ical_uid"),
  recurringEventId: text("recurring_event_id"),
  title: text("title").default("(no title)").notNull(),
  description: text("description"),
  location: text("location"),
  start: timestamp("start", { withTimezone: true }).notNull(),
  end: timestamp("end", { withTimezone: true }).notNull(),
  timeZone: text("time_zone"),
  allDay: boolean("all_day").default(false).notNull(),
  status: text("status").$type<EventStatus>().default("confirmed").notNull(),
  organizer: jsonb("organizer").$type<{ name: string | null; email: string } | null>(),
  attendees: jsonb("attendees").$type<Attendee[]>().default([]).notNull(),
  joinUrl: text("join_url"),
  myResponse: text("my_response").$type<RsvpResponse>().default("needsAction").notNull(),
  updated: timestamp("updated", { withTimezone: true }).defaultNow().notNull(),
  /** Set when a sync detects start/end changed since the previous sync; cleared once the invite card has shown it once. */
  movedFrom: jsonb("moved_from").$type<{ start: string; end: string } | null>(),
  /** Set when the user changed the event in Remail. The sample sync leaves such rows alone instead of re-resolving them from the fixture. */
  editedAt: timestamp("edited_at", { withTimezone: true }),
  raw: jsonb("raw").$type<unknown>(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
}, (t) => [
  index("events_calendar_idx").on(t.calendarId, t.start),
  index("events_mailbox_idx").on(t.mailboxId, t.start),
  index("events_ical_uid_idx").on(t.iCalUid),
]);

/** Links an event to the email thread it came from (an ICS invite, or Jev's calendar classification). */
export const eventThreads = pgTable("event_threads", {
  eventId: text("event_id").notNull().references(() => events.id, { onDelete: "cascade" }),
  threadId: text("thread_id").notNull().references(() => threads.id, { onDelete: "cascade" }),
  source: text("source").$type<"ics" | "ical-uid" | "jev">().notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
}, (t) => [primaryKey({ columns: [t.eventId, t.threadId] }), index("event_threads_thread_idx").on(t.threadId)]);

/** Phase C: a shareable booking link, one calendar's open slots behind a slug. */
export const bookingLinks = pgTable("booking_links", {
  id: text("id").primaryKey(),
  mailboxId: text("mailbox_id").notNull().references(() => mailboxes.id, { onDelete: "cascade" }),
  calendarId: text("calendar_id").notNull().references(() => calendars.id, { onDelete: "cascade" }),
  slug: text("slug").notNull(),
  title: text("title").notNull(),
  durationMinutes: integer("duration_minutes").default(30).notNull(),
  active: boolean("active").default(true).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
}, (t) => [uniqueIndex("booking_links_slug_idx").on(t.slug)]);

/** Every call: platform, action, status, blockedByGrant, engine, cost. The app's own record of why. */
export const ledger = pgTable("ledger", {
  id: serial("id").primaryKey(),
  mailboxId: text("mailbox_id"),
  userId: text("user_id"),
  at: timestamp("at", { withTimezone: true }).defaultNow().notNull(),
  platform: text("platform").notNull(),       // gmail | typesafe | anthropic | openai | gemini | claude-code | codex
  action: text("action").notNull(),           // get-threads, create-draft, systemone, messages, …
  method: text("method").notNull(),
  path: text("path").notNull(),
  mode: text("mode").$type<"fixture" | "connect" | "key" | "local">().notNull(),
  level: text("level").$type<"read" | "write">().notNull(),
  status: integer("status").notNull(),
  ok: boolean("ok").notNull(),
  blockedByGrant: boolean("blocked_by_grant").default(false).notNull(),
  refusal: text("refusal"),
  engine: text("engine"),
  model: text("model"),
  ms: integer("ms").default(0).notNull(),
  summary: text("summary").notNull(),
  note: text("note"),
  costUsd: real("cost_usd"),
  /** The ids the row is about (Remail's own), kept out of `summary`: { threadId?, messageId?, eventId?, calendarId? }. Null when it is about no single thing. */
  refs: jsonb("refs").$type<{ threadId?: string; messageId?: string; eventId?: string; calendarId?: string }>(),
}, (t) => [index("ledger_mailbox_idx").on(t.mailboxId, t.at)]);

export const settings = pgTable("settings", {
  mailboxId: text("mailbox_id").primaryKey().references(() => mailboxes.id, { onDelete: "cascade" }),
  writerEngine: text("writer_engine").$type<"local" | "one" | "connect">(),
  writerProvider: text("writer_provider"),
  writerModel: text("writer_model"),
  thresholds: jsonb("thresholds").$type<Partial<Thresholds>>().default({}).notNull(),
  briefTime: text("brief_time").default("07:30").notNull(),
  /** The times of day a brief is written, "HH:MM" in the mailbox's zone, one or two (a morning and an afternoon). Null means [briefTime]. */
  briefTimes: jsonb("brief_times").$type<string[]>(),
  /** How a brief and an urgent VIP message reach the user. Null means the defaults: in-app only. */
  notify: jsonb("notify").$type<NotifySettings>(),
  timezone: text("timezone"),
  allowWrites: boolean("allow_writes").default(false).notNull(),   // unused since key mode was removed; kept so the migration stays stable
  applyLabels: boolean("apply_labels").default(true).notNull(),
  /** Load remote images in the reader. Off shows placeholders and the "Images are blocked" banner. */
  showImages: boolean("show_images").default(true).notNull(),
  autoDraft: boolean("auto_draft").default(true).notNull(),
  /** Done archives in the mailbox too (Gmail: INBOX and UNREAD removed in one call). Off keeps Done local, plus the Remail/Done label when applyLabels is on. */
  archiveOnDone: boolean("archive_on_done").default(true).notNull(),
  /** How many days back the first import reads (1 to 90). Later syncs read 2 days. */
  backfillDays: integer("backfill_days").default(30).notNull(),
  /** Auto-filing: off, suggest (nothing is filed; Remail lists what it would file), on (filed, recorded, undoable). */
  autoFile: text("auto_file").$type<"off" | "suggest" | "on">().default("suggest").notNull(),
  onboarded: boolean("onboarded").default(false).notNull(),
  me: text("me"),                             // "Dana, CEO of Acme Inc": who Jev judges for
  secondaryTimezone: text("secondary_timezone"),
  workingHours: jsonb("working_hours").$type<WorkingHours>().default({ days: [1, 2, 3, 4, 5], startMinute: 540, endMinute: 1080 }).notNull(),
  defaultCalendarId: text("default_calendar_id"),
  defaultConferencing: text("default_conferencing").$type<ConferencingProvider>(),
  todayRail: boolean("today_rail").default(true).notNull(),
  /** Inbox tabs Remail reads: Gmail's Primary/Promotions/Updates/Social/Forums, Outlook's Focused ("primary") and Other. */
  mailCategories: jsonb("mail_categories").$type<MailCategory[]>().default(["primary"]).notNull(),
  /** How the user writes, learned from their own sent mail (lines, counted stats, sample size). Null until learned. Never holds an email. */
  voice: jsonb("voice").$type<VoiceProfile>(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
});

export const briefs = pgTable("briefs", {
  id: text("id").primaryKey(),
  mailboxId: text("mailbox_id").notNull().references(() => mailboxes.id, { onDelete: "cascade" }),
  forDate: text("for_date").notNull(),        // YYYY-MM-DD local
  kpis: jsonb("kpis").$type<{ label: string; value: number; hint: string }[]>().default([]).notNull(),
  lines: jsonb("lines").$type<{ when: string; title: string; detail: string; tone?: string; threadId?: string }[]>().default([]).notNull(),
  text: text("text").default("").notNull(),
  engine: text("engine").notNull(),
  model: text("model").notNull(),
  /** The brief times ("07:30", or "first" for the one written right after the first import) that have run for this day, so each runs once. */
  slots: jsonb("slots").$type<string[]>().default([]).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
}, (t) => [uniqueIndex("briefs_mailbox_date_idx").on(t.mailboxId, t.forDate)]);

/** The inbox assistant: a chat per mailbox, scoped by whatever the user had open when they asked. */
export const chats = pgTable("chats", {
  id: text("id").primaryKey(),
  mailboxId: text("mailbox_id").notNull().references(() => mailboxes.id, { onDelete: "cascade" }),
  title: text("title").default("New chat").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
}, (t) => [index("chats_mailbox_idx").on(t.mailboxId, t.updatedAt)]);

export const chatMessages = pgTable("chat_messages", {
  id: text("id").primaryKey(),
  chatId: text("chat_id").notNull().references(() => chats.id, { onDelete: "cascade" }),
  role: text("role").$type<"user" | "assistant" | "system">().notNull(),
  content: text("content").notNull(),
  blocks: jsonb("blocks").$type<ChatBlocks>().default({}).notNull(),
  engine: text("engine"),
  model: text("model"),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
}, (t) => [index("chat_messages_chat_idx").on(t.chatId, t.createdAt)]);

/**
 * "Check Remail's work": the user looked at where Remail put a thread and agreed, or said which lane was right.
 * One review per thread and judged message; a correction also moves the thread (a sticky move).
 */
export const reviews = pgTable("reviews", {
  id: serial("id").primaryKey(),
  mailboxId: text("mailbox_id").notNull().references(() => mailboxes.id, { onDelete: "cascade" }),
  threadId: text("thread_id").notNull().references(() => threads.id, { onDelete: "cascade" }),
  /** The latest inbound message when the review was made: the judgment that was reviewed. */
  messageId: text("message_id").notNull(),
  /** The lane Remail had put the thread in. */
  lane: text("lane").$type<Decision["lane"]>().notNull(),
  verdict: text("verdict").$type<"agree" | "corrected">().notNull(),
  /** The lane the user said was right, for a correction. */
  correctedLane: text("corrected_lane").$type<Decision["lane"]>(),
  /** The row carried the Check badge when it was reviewed. */
  check: boolean("check").default(false).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
}, (t) => [uniqueIndex("reviews_thread_message_idx").on(t.threadId, t.messageId), index("reviews_mailbox_idx").on(t.mailboxId, t.createdAt)]);

/** What happened on a hand-off, newest last. `step` is the engine step that wrote it, when one did. */
export interface HandoffLogEntry { at: string; who: "remail" | "you" | "mail"; text: string; step?: string; llm?: number }

/**
 * Hand off: the person gave this thread to Remail to work on over time (docs/HANDOFF.md). Live while
 * `cleared_at` is null; at most one live hand-off per thread. `working` keeps the thread out of the lanes;
 * `ready`, `stuck` and `done` bring it back with a chip. Remail never sends: a draft waits for the person's key.
 */
export const handoffs = pgTable("handoffs", {
  id: text("id").primaryKey(),
  mailboxId: text("mailbox_id").notNull().references(() => mailboxes.id, { onDelete: "cascade" }),
  threadId: text("thread_id").notNull().references(() => threads.id, { onDelete: "cascade" }),
  kind: text("kind").$type<"find_time" | "follow_up" | "chase" | "details" | "custom">().notNull(),
  /** The person's sentence. Set once, by the person; nothing the engine returns changes it. */
  goal: text("goal").notNull(),
  state: text("state").$type<"working" | "ready" | "stuck" | "done" | "cancelled">().default("working").notNull(),
  waitingFor: text("waiting_for"),
  nextCheckAt: timestamp("next_check_at", { withTimezone: true }),
  summary: text("summary"),
  question: text("question"),
  draftId: text("draft_id"),
  steps: integer("steps").default(0).notNull(),
  llmCalls: integer("llm_calls").default(0).notNull(),
  stepLimit: integer("step_limit").default(12).notNull(),
  /** The newest message Remail has looked at, and how many the thread had then: a newer one wakes it. */
  seenMessageId: text("seen_message_id"),
  seenCount: integer("seen_count").default(0).notNull(),
  log: jsonb("log").$type<HandoffLogEntry[]>().default([]).notNull(),
  returnedAt: timestamp("returned_at", { withTimezone: true }),
  clearedAt: timestamp("cleared_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
}, (t) => [
  index("handoffs_mailbox_idx").on(t.mailboxId, t.state),
  index("handoffs_thread_idx").on(t.threadId),
  uniqueIndex("handoffs_live_thread_idx").on(t.threadId).where(sql`cleared_at is null`),
]);

export const schema = {
  users, sessions, connectUsers, mailboxes, threads, messages, judgments, threadState, drafts, goals, vips, senders, ledger, settings, briefs, chats, chatMessages,
  calendars, events, eventThreads, bookingLinks, reviews, handoffs,
};
