import type { OnboardingView, ProposedGoal } from "./onboarding.js";
// The HTTP contract between server and ui. Browser-safe: no Node imports.
import type { MailCategory } from "./categories.js";
import { DEFAULT_NOTIFY, type NotifySettings, type VoiceProfile } from "./types.js";
import type { Attendee, AutoFileMode, CalendarProviderKey, ChatBlocks, EventStatus, EventSummary, Judgment, Lane, MailProviderKey, RsvpResponse, Source, ThreadPhase, Thresholds, VipMatchKind, VipRules, VipTier, WorkingHours, WriterEngine, ConferencingProvider } from "./types.js";

export interface ApiUser { id: string; name: string | null; email: string | null; avatarUrl: string | null }

export interface ApiMailbox {
  id: string;
  source: Source;
  mode: "fixture" | "connect" | "key";
  label: string;
  address: string | null;
  status: "active" | "reconnect_required" | "paused";
  lastSyncAt: string | null;
  onboarded: boolean;
  counts: Record<Lane, number>;
  mailProvider: MailProviderKey;
  /** null until the user connects a calendar; "Connect Google Calendar" shows in Access/Settings until then. */
  calendarProvider: CalendarProviderKey | null;
}

export interface MeResponse {
  user: ApiUser | null;
  mailboxes: ApiMailbox[];
  connect: { configured: boolean; connected: boolean };
  /** Platforms the signed-in user's Connect grant reaches (gmail, typesafe, anthropic, …). */
  grant: { platforms: string[] };
  local: boolean;            // true when the app runs on the user's machine (npx / dev)
  /** First run (docs/ONBOARDING.md): tips learned and the getting-started checklist, per person. Null with no user. */
  onboarding: OnboardingView | null;
}

export interface InboxRow {
  threadId: string;
  lane: Lane;
  subject: string;
  snippet: string;
  from: { name: string; email: string };
  lastMessageAt: string;
  messageCount: number;
  priority: number;
  confidence: number;
  check: boolean;
  /** Why Check shows, in words. */
  checkReason: string | null;
  /**
   * `shortTitle` is for the row chip: at most 16 characters, the user's own
   * when set, else derived from the title. The server always sends it; it is
   * typed optional so objects built by hand need not carry it
   * (`shortGoalTitle(title)` in @remail/core/plain derives the same text).
   */
  /** `position` is the goal's place in your list (0 is first); it ranks the Goals lane. */
  goal: { id: string; title: string; shortTitle?: string; position?: number } | null;
  vip: { id: string; name: string; tier: VipTier } | null;
  kind: string | null;
  needsReply: boolean;
  urgency: number;
  summary: string | null;
  hasDraft: boolean;
  screen: "pass" | "strip" | "quarantine";
  snoozedUntil: string | null;
  replyLater: boolean;
  unread: boolean;
  /** This thread is a calendar invite tied to a synced event; the Reader shows the invite card. */
  invite: { eventId: string; state: "pending" | "answered" | "moved" | "cancelled" } | null;
  /** You wrote last, nobody answered, and the follow-up timer ran out. */
  followUpDue: boolean;
  /**
   * Money, a signature or a legal deadline is involved. Such a thread is never
   * filed automatically, never ranks below the floor (60), and is always in
   * the brief. It keeps the lane the rules gave it. This is the guard Remail acts on, and it stays true on a
   * paid receipt, a signed notice and a closed thread. Do not show a chip for it: show `moneyOpen`.
   */
  money: boolean;
  /**
   * Show the Money chip on this row: money, a signature or a legal deadline is involved and something is
   * still owed, unsigned or waiting on your decision. True only when `money` is, and false once the latest
   * message settled it (a paid receipt or another resolved FYI, a closing thank you), once the thread's own
   * receipt or signed notice closed it (its matter), when you wrote last and promised nothing, and on a
   * done thread. The brief's "Money and signatures" section lists exactly the open rows where it is true.
   */
  moneyOpen: boolean;
  /** Where the conversation stands after its latest judged message; null when nobody said (older judgments). */
  threadPhase: ThreadPhase | null;
  /** Closed: by you (Done, a sent reply), by Remail's filing, or because it left the inbox in the mail app. */
  done: boolean;
  /**
   * Why it is done, in words, ready to show: "Marked done", "Sent by you",
   * "You replied", "Archived in Gmail", or a filing reason such as
   * "Automated mail, not about money". Null while open.
   */
  doneReason: string | null;
  doneAt: string | null;
  /**
   * Why Remail would file this open thread, in words: a filing rule matched,
   * or its matter closed it ("Paid: the payment receipt for this arrived",
   * "Signed: the completed notice for this document arrived", "The event has
   * ended"). Null when neither does, a guard holds it back, or auto-filing
   * is off for the mailbox.
   * In `suggest` mode show it as a suggestion; in `on` mode the thread is
   * filed within one pass.
   */
  autoFile: string | null;
  /**
   * Set only with a matter's `autoFile` reason ("Paid: …", "Signed: …", "The event has ended"): why Remail will
   * not file this one by itself, in words ("a reply is owed on it", "you pinned it", "it is from your team",
   * "the receipt came from a different sender than this thread"). Such a row is a suggestion in every mode,
   * `on` included: it is never filed by a pass and never by "file all" (POST /filing/file with no ids), only
   * when its id is sent in `threadIds`. Null when nothing holds it back.
   */
  fileHold: string | null;
  /** Who filed it: "remail" (auto-filing on), "suggestion" (you accepted Remail's suggestion). Null when you closed it yourself, or it is open. */
  filedBy: "remail" | "suggestion" | null;
  filedAt: string | null;
  /** You reopened this thread (Undo) and nobody has written since: Remail will not file it or mirror it closed. */
  keepOpen: boolean;
  /** Remail archived it in the mailbox (Gmail: INBOX and UNREAD removed). Undo puts it back. */
  archived: boolean;
  /** You promised something on this thread that still looks open. It is listed under "You promised" in the brief. */
  promised: boolean;
  /** The thread has a draft you edited that a newer message has overtaken (`ApiDraft.stale`). */
  draftStale: boolean;
  /** The lane you moved this thread to, or null when the rules decide. A manual lane survives re-deciding and new messages; `move` with `lane: null` clears it. */
  manualLane: Lane | null;
  /** Pinned by you: first in its lane, always in the brief, never filed, never closed by the archive mirror, never swept by "clear lane". */
  pinned: boolean;
  /** A message on the thread has a file attached. Show a paperclip. */
  hasAttachments: boolean;
  /** The thread came back from a hand-off (ready, stuck or done): show `chip` as the row's reason chip and `line` under it. Optional; absent means none. */
  handoff?: InboxRowHandoff | null;
  /**
   * The list can offer Unsubscribe on this row without opening the thread: the latest message was sorted as a
   * newsletter or automated mail, it says how to unsubscribe, and you have not already unsubscribed from its
   * sender. The same answer as `ThreadResponse.unsubscribe.available`, except that it turns false once the
   * sender is unsubscribed from. Call POST …/threads/:threadId/unsubscribe.
   */
  canUnsubscribe: boolean;
  /** Set only in All inboxes: the account this thread lives in. */
  mailbox?: { id: string; label: string; address: string | null };
}

/**
 * The flags of a row nothing has happened to. Spread it when building an
 * InboxRow by hand (the UI mock, tests), so a new flag never breaks the build.
 */
export const INBOX_ROW_DEFAULTS = {
  money: false,
  moneyOpen: false,
  threadPhase: null,
  done: false,
  doneReason: null,
  doneAt: null,
  autoFile: null,
  fileHold: null,
  filedBy: null,
  filedAt: null,
  keepOpen: false,
  archived: false,
  pinned: false,
  manualLane: null,
  promised: false,
  draftStale: false,
  hasAttachments: false,
  canUnsubscribe: false,
} satisfies Partial<InboxRow>;

/** "Always in <lane>" for one sender. GET /mailboxes/:id/sender-lanes lists them for Settings. */
export interface SenderLane { email: string; name: string | null; lane: Lane }
/**
 * A standing rule for one sender's mail. "lane": always in that lane. "neverFile": Remail never files their
 * threads (not by a filing rule, not by a matter), a guard like the others. A sender can carry one of each.
 * `createdAt`: when the rule was made (null for a lane rule made before this was kept). `threadCount`: how
 * many stored threads hold mail from the sender, which is how many the rule applies to.
 */
export type SenderRule =
  | { kind: "lane"; email: string; name: string | null; lane: Lane; createdAt: string | null; threadCount: number }
  | { kind: "neverFile"; email: string; name: string | null; createdAt: string | null; threadCount: number }
  /**
   * You unsubscribed from this sender through Remail, which also screened them out: their mail goes to Other,
   * unsorted. `createdAt` is when (null only for one made before this was kept). Made by unsubscribing, never
   * by PUT. Removing it (DELETE …/sender-rules/:email?kind=unsubscribed) lets the sender back in: they are
   * let in again and their threads are sorted as before. It does not subscribe you again with the sender.
   */
  | { kind: "unsubscribed"; email: string; name: string | null; createdAt: string | null; threadCount: number };
/** PUT /sender-rules/:email (and PUT /sender-lanes/:email, which also still takes `{ lane }` alone). "unsubscribed" is not made here: unsubscribe from a thread. */
export type SenderRuleInput = { kind: "lane"; lane: Lane } | { kind: "neverFile" };
export interface SenderRulesResponse { rules: SenderRule[] }
/** GET /sender-lanes. `overrides` is the lane rules alone, as before; `rules` is every sender rule, lanes and "never file", newest first. */
export interface SenderLanesResponse { overrides: SenderLane[]; rules: SenderRule[] }

/** A list of thread ids (`InboxRow.threadId`). Body of the bulk routes and their answer: the ids that changed. */
/**
 * `always` (POST /filed/undo and POST /threads/undo only): also store "never file" for the sender of each
 * thread's latest inbound message, so Remail does not file their mail again.
 */
export interface ThreadIdsInput { threadIds?: string[]; always?: boolean }
export interface ThreadIdsResponse { threadIds: string[] }

/** GET /mailboxes/:id/filing/suggestions: what Remail would file right now. `rows[].autoFile` is the reason. */
export interface FilingSuggestionsResponse { mode: AutoFileMode; rows: InboxRow[] }

/**
 * What Remail never files by itself, in one sentence the UI can quote as it is (the Filed screen's promise).
 * Every clause is a guard in code (`fileReason` in policy.ts, `matterHold` in matters.ts, `candidateWhere`
 * and `markDone` in closing.ts) and has a test; docs/CONTRACT.md "What is never filed" carries the same
 * sentence and names the guard behind each clause. "By itself" matters: the user can always close a thread
 * with Done, and can file a held suggestion by naming it.
 */
export const NEVER_FILED = "Remail never files, by itself, a thread that involves money, a signature or a legal deadline (unless its own receipt or signed notice, from the same sender, closed it), a thread where a reply is owed or the next move is still open on either side, anything urgent today or sooner, an invitation you have not answered to an event that has not ended, mail from your team, mail from a sender you told it never to file, a thread you pinned, moved, reopened, snoozed or set to reply later, a thread it is not sure about, quarantined or stripped mail, or mail it has not shown you yet; mail from a VIP has no extra guard, so a VIP's closing thank you or resolved FYI is filed like anyone else's once nothing is owed.";

/**
 * The same promise as a short list, for the screen: `NEVER_FILED` is one long sentence that names every guard,
 * and nobody reads it. Filed and Settings, Filing show these lines behind "What Remail never files", then
 * `NEVER_FILED_VIP`. Every clause of the sentence has its line here (`test-policy.ts` checks each pair), in
 * plain words; docs/CONTRACT.md "What is never filed" carries the list too.
 */
export const NEVER_FILED_ITEMS: readonly string[] = [
  "Money, a signature or a legal deadline, unless its own receipt or signed copy closed it",
  "A thread where a reply is owed or the next step is still open",
  "Anything urgent today",
  "An invitation you have not answered",
  "Mail from your team",
  "A sender you told Remail never to file",
  "A thread you pinned, moved, reopened, snoozed or set to reply later",
  "Mail Remail is not sure about, or held back as unsafe",
  "Mail you have not seen yet",
];
/** Said under the list, because people expect the opposite: being a VIP is not a filing guard. */
export const NEVER_FILED_VIP = "Mail from a VIP is filed like anyone else's once nothing is owed.";

/** GET /mailboxes/:id/filed: threads filed since `since` and still filed, newest first. `rows[].doneReason` is the reason, `filedBy` who. */
export interface FiledResponse { since: string; rows: InboxRow[] }

/** Proof the pipeline is keeping up: sync freshness, Jev's state, the last reconcile. */
export interface MailHealth {
  lastSyncAt: string | null;
  /** No finished sync in over two hours on a live mailbox. */
  stale: boolean;
  /** Jev has been failing since then; mail is held unjudged for the first hour. */
  jevDownSince: string | null;
  /** True once the hour has passed and the writer judges, without drafts. */
  jevFallback: boolean;
  /** Messages waiting on Jev right now. */
  held: number;
  reconcile: { at: string; listed: number; missing: number; requeued: number; stuck: number } | null;
  /** The inbox tabs being read, e.g. ["primary"]. */
  categories: string[];
  /** Threads already imported from tabs that are now off, hidden from the inbox. */
  hiddenByTabs: number;
  /**
   * The first import, once it has run: how many days back it read
   * (settings.backfillDays), how many threads it covered, how many older
   * messages were skipped without a judgment (only the latest inbound message
   * of each thread is judged on a first import), and whether the 500-thread
   * cap cut it short.
   */
  backfill?: { at: string; days: number; threads: number; skippedOlder: number; capped: boolean } | null;
}

/** GET /inbox/all: every live mailbox's lane in one list. */
export interface AllInboxResponse {
  rows: InboxRow[];
  counts: Record<Lane, number>;
  syncing: boolean;
  judging: number;
  mailboxes: { id: string; label: string; address: string | null }[];
}

export interface InboxResponse {
  rows: InboxRow[];
  counts: Record<Lane, number>;
  syncing: boolean;
  judging: number;         // messages waiting for a judgment
  health: MailHealth;
}

/** A file attached to a message. `url` is the download route, relative to the API root: GET it for the file (add `?inline=1` to view an image, a PDF or plain text in place). */
export interface ApiAttachment { id: string; filename: string; mimeType: string; size: number; url: string }

export interface ApiMessage {
  id: string;
  from: { name: string; email: string };
  to: string[];
  cc: string[];
  date: string;
  subject: string;
  body: string;            // sanitized text
  isFromMe: boolean;
  screen: "pass" | "strip" | "quarantine";
  /** Files attached to the message (not inline images). Empty when there are none. */
  attachments: ApiAttachment[];
}

/** The newer fields of an ApiMessage for "nothing attached". Spread it when building one by hand (the UI mock, tests). */
export const API_MESSAGE_DEFAULTS = { attachments: [] as ApiAttachment[] } satisfies Partial<ApiMessage>;

export interface ComposeInput { to: string[]; cc?: string[]; bcc?: string[]; subject: string; body: string }
export interface ComposeResponse { gmailDraftId: string }
/** POST /mailboxes/:id/compose/send: the new message went out. Only ever called from the user's own keypress. */
export interface ComposeSendResponse { sent: true }

export interface ApiDraft {
  id: string;
  to: string[];
  subject: string;
  body: string;
  engine: string;
  model: string;
  status: "proposed" | "edited" | "saved" | "sent" | "discarded";
  validator: { ok: boolean; reasons: string[] } | null;
  updatedAt: string;
  /**
   * A draft you edited that a newer message has overtaken (someone wrote
   * again, or you replied from the mail app). Remail keeps it and never
   * rewrites it; say that it is out of date. An AI draft nobody edited is
   * never stale: it is discarded and, when a reply is still owed, rewritten.
   */
  stale: boolean;
  /** The id (`ApiMessage.id`) of the message that overtook it, or null. */
  staleMessageId: string | null;
  /** How many daily briefs have listed this draft while it waited unsent. At 3 the brief escalates it. */
  briefAppearances: number;
  /**
   * Two ways to answer a mail that asks for a decision. Index 0 is Remail's pick. `body` above is the
   * text of option `shown`, with the person's edits; the other option keeps its own text. Null for a single draft.
   */
  options: DraftOption[] | null;
  shown: number;
  /** Cc and Bcc the person added in the composer (`PUT /drafts/:id`). Save and send pass them on. */
  cc: string[];
  bcc: string[];
}

/** PUT /mailboxes/:id/drafts/:draftId: the body, and the recipients when the person changed them. */
export interface DraftPatch { body?: string; to?: string[]; cc?: string[]; bcc?: string[] }

export interface DraftOption { label: string; body: string }

/** POST /mailboxes/:id/drafts/:draftId/choose { option }. */
export interface ChooseDraftResponse {
  draft: ApiDraft;
  /**
   * The draft had been saved to the mailbox's Drafts before the switch. Remail has no action to update or remove
   * a saved draft, so the saved copy is still the other answer until the person saves again.
   */
  savedCopyOutdated: boolean;
}

/** The flags of a draft nothing has happened to. Spread it when building an ApiDraft by hand (the UI mock, tests). */
export const API_DRAFT_DEFAULTS = { stale: false, staleMessageId: null, briefAppearances: 0, options: null, shown: 0, cc: [], bcc: [] } satisfies Partial<ApiDraft>;

// ---- Next: one decision at a time (docs/NEXT.md) ----------------------------------------

/**
 * Where a card sits in the queue. Lower comes first. The ranking itself is `compareNext` in next.ts;
 * this is only the group a row falls in.
 */
export type NextGroup = "pinned" | "handed_back" | "vip" | "goals" | "reply" | "money" | "follow_up" | "new_sender";

/**
 * A thread Remail worked on in the background and handed back (docs/HANDOFF.md), as its Next card shows it.
 * Built from the live `ApiHandoff`; a hand-off Remail is still working on never reaches Next.
 */
export interface NextHandoff {
  id: string;
  state: "done" | "stuck" | "ready_to_send";
  /** Remail's line: what it did, what it needs, or that a draft is ready. */
  note?: string | null;
  at?: string | null;
  /** The person's own sentence when they handed it off. */
  goal: string;
  /** Stuck: the one question to answer on the card. */
  question: string | null;
  /** Done: what Remail did. */
  summary: string | null;
  /** Ready: the draft Remail wrote (the card's `draft`). */
  draftId: string | null;
  log: ApiHandoff["log"];
}

/** One numbered choice on a card. Built by code from the thread's state, never by the model. */
export type NextOption =
  | { id: string; kind: "send"; label: string; draftId: string; option: number }
  | { id: string; kind: "write"; label: string; instructions?: string }
  | { id: string; kind: "rsvp"; label: string; eventId: string; response: "accepted" | "declined" | "tentative" }
  | { id: string; kind: "let_in" | "screen_out" | "done" | "snooze" | "offer_times" | "open" | "edit" | "take_back" | "answer"; label: string }
  /** Opens the hand-off dialog (its own suggested jobs). `again`: take back the hand-off that came back first. */
  | { id: string; kind: "handoff"; label: string; again?: boolean };

export type NextOptionKind = NextOption["kind"];

export interface NextCard {
  threadId: string;
  /** The mailbox the thread is in; every action runs there. */
  mailboxId: string;
  mailbox?: { id: string; label: string; address: string | null };
  group: NextGroup;
  row: InboxRow;
  /** One line: what happened. Null when nothing was summarized yet. */
  happened: string | null;
  /** One line: what they want from you. Null when nothing is asked. */
  wants: string | null;
  /** The live draft (both answers when there are two), or null. */
  draft: ApiDraft | null;
  options: NextOption[];
  /** Index into `options` of Remail's pick, or null when there is none. */
  pick: number | null;
  handoff?: NextHandoff;
}

/** GET /mailboxes/:id/next and GET /next/all. */
export interface NextResponse {
  cards: NextCard[];
  mailboxes: { id: string; label: string; address: string | null }[];
}

export interface ThreadResponse {
  thread: {
    id: string;
    subject: string;
    lastMessageAt: string;
    participants: { name: string; email: string }[];
  };
  state: InboxRow;
  messages: ApiMessage[];
  why: Judgment[];          // the judgments for the latest message
  /** The rule as the engine wrote it ("reply: needs a reply from me, probability at least 0.6, …"). For debugging; show `ruleText`. */
  rule: string;
  /** Why the thread is where it is, in plain sentences: no probabilities, no rule syntax, none of the engine's own words. */
  ruleText: string;
  judgedBy: string | null;
  ask: string | null;
  draft: ApiDraft | null;
  person: {                 // right rail
    name: string; email: string; vip: { id: string; name: string; tier: VipTier; rules: VipRules } | null;
    senderStatus: "unknown" | "let_in" | "screened_out"; threadsWithThem: { threadId: string; subject: string; lastMessageAt: string }[];
  };
  invite: ApiInvite | null;
  /**
   * The thread's matter: threads about the same thing (the same sender and
   * invoice or document number, or the same sender and subject stem). `key`
   * identifies it, `role` is what this thread's latest message says about it
   * ("paid" and "completed" close the matter's other open threads,
   * "reminder" is a request or a dunning step, null is neither), and
   * `threadIds` are its other threads (`InboxRow.threadId`), newest first,
   * open or closed. Null when the thread has no matter yet.
   */
  matter: ThreadMatter | null;
  /**
   * Whether the latest message can be unsubscribed from. `available`: the
   * sender sent a List-Unsubscribe header. `method`: how, when the header's
   * content is already known; null means Remail reads it when asked (Gmail's
   * sync does not carry headers).
   */
  unsubscribe: { available: boolean; method: UnsubscribeMethod | null };
  /**
   * The thread's live hand-off, or null. Optional so objects built by hand need not carry it; the server always
   * sends it. `state` is working (out of the lanes), ready (`draft` is Remail's draft, sent with the normal send
   * key), stuck (`question` waits for POST …/handoffs/:id/answer), or done (`summary` says what Remail did).
   */
  handoff?: ApiHandoff | null;
}

export interface ThreadMatter { key: string; role: "paid" | "completed" | "reminder" | null; threadIds: string[] }

/**
 * How Remail can unsubscribe from a sender. "one_click": Remail sends the one
 * POST the sender asks for (RFC 8058), over https only. "mailto": Remail puts
 * a draft in the mailbox's Drafts and the user sends it. "link": Remail hands
 * back an https page for the user to open.
 */
export type UnsubscribeMethod = "one_click" | "mailto" | "link";

/**
 * POST /mailboxes/:id/threads/:threadId/unsubscribe. `method` is what was
 * done ("none": the sender offers nothing usable, and nothing changed).
 * After any of the three methods the sender is screened out and the thread
 * is done ("Unsubscribed"); `row` is the thread after that. `url` is set for
 * "link" (open it), `draftId` and `to` for "mailto" (the draft is in the
 * mailbox's Drafts; Remail never sends it). `message` says what happened.
 * The sender then shows in GET /sender-rules as `kind: "unsubscribed"`.
 */
export interface UnsubscribeResponse {
  method: UnsubscribeMethod | "none";
  ok: boolean;
  message: string;
  url: string | null;
  draftId: string | null;
  to: string | null;
  /**
   * Who was unsubscribed from: the sender of the thread's latest inbound message. `name` is the display name
   * they wrote under ("" when there is none, so show `email`); `email` is the address. Both are "" only when
   * the thread has no sender at all (`method: "none"`).
   */
  sender: { name: string; email: string };
  /**
   * The sender's other open threads (`InboxRow.threadId`), newest first, at most 50: every thread still
   * listed in Other whose latest inbound message is from the sender, this thread and pinned ones left out.
   * Once the sender is screened out their open threads all sit in Other, so the UI can offer "file the other
   * N too" and send exactly these ids to POST /mailboxes/:id/lanes/other/done `{ threadIds: otherThreadIds }`
   * (answer: the ids it closed; undo with POST /threads/undo). Empty when nothing was done (`method: "none"`),
   * when the sender was kept (`senderKept`), and when there are none.
   */
  otherThreadIds: string[];
  /**
   * True when the unsubscribe request was made (or prepared) but the sender was left alone: not screened out,
   * and the thread left as it was. That is so for a VIP, a teammate and anyone the user has written to;
   * `message` says which. False when the sender was screened out and the thread closed, and with "none".
   */
  senderKept: boolean;
  row: InboxRow;
}

/** The newer fields of a ThreadResponse for "nothing to say". Spread it when building one by hand (the UI mock, tests). */
export const THREAD_RESPONSE_DEFAULTS = { matter: null, unsubscribe: { available: false, method: null }, ruleText: "" } satisfies Partial<ThreadResponse>;

// ---- Calendar ----------------------------------------------------------------

export interface ApiCalendar {
  id: string;
  name: string;
  color: string | null;
  shown: boolean;
  countsForAvailability: boolean;
  isDefault: boolean;
  syncState: "live" | "resyncing" | "reconnect_required";
}

export interface ApiAttendee extends Attendee {}

export interface ApiEvent {
  id: string;
  calendarId: string;
  title: string;
  description: string | null;
  location: string | null;
  start: string;           // ISO, UTC
  end: string;              // ISO, UTC
  timeZone: string | null;  // the event's own zone
  allDay: boolean;
  status: EventStatus;
  organizer: { name: string | null; email: string } | null;
  attendees: ApiAttendee[];
  joinUrl: string | null;
  myResponse: RsvpResponse;
  recurringEventId: string | null;
  conflict: { eventId: string; title: string } | null;
  /** You organize it (or nobody does) and it is not cancelled: fields in the card edit in place, blocks drag on the grid. */
  editable: boolean;
  relatedThreads: { threadId: string; subject: string }[];
}

export interface CalendarResponse { calendars: ApiCalendar[]; events: ApiEvent[]; syncing: boolean }
export interface CalendarPatchInput { shown?: boolean; countsForAvailability?: boolean; isDefault?: boolean; color?: string | null }

export interface EventResponse {
  event: ApiEvent;
  relatedThreads: { threadId: string; subject: string; lastMessageAt: string }[];
  prep: MeetingPrep | null;
}

export interface MeetingPrep {
  attendees: { name: string | null; email: string; vip: { name: string; tier: VipTier } | null; lastThread: { threadId: string; subject: string; lastMessageAt: string } | null; asks: string[] }[];
  goal: { id: string; title: string } | null;
  text: string;
  citations: { threadId: string; subject: string; quote: string }[];
  generatedAt: string;
}

/** The invite card in the Reader, for a thread whose kind is a calendar invite. */
export interface ApiInvite {
  eventId: string | null;        // null when the event has not synced yet (new invite)
  state: "pending" | "answered" | "cancelled";
  event: {
    title: string;
    start: string;
    end: string;
    timeZone: string | null;
    organizerTimeZone: string | null;
    joinUrl: string | null;
    attendees: ApiAttendee[];
    status: EventStatus;
    myResponse: RsvpResponse;
  };
  /** Present when the server detected the event moved since it was first synced. */
  movedFrom: { start: string; end: string } | null;
  conflict: { eventId: string; title: string; start: string; end: string } | null;
  freeAtThatTime: boolean;
  /** RSVP needs an iTIP reply email until Book it-style create/patch access exists for this event. */
  rsvpByEmail: boolean;
}

export type RsvpAction = { response: "accepted" | "declined" | "tentative"; note?: string };

export interface FreeBusyRequest { from: string; to: string }
export interface FreeBusyResponse { busy: { start: string; end: string }[] }

// ---- Phase B: offer times, book it, create, propose a new time ----------------

export interface OfferTimesInput { threadId: string; durationMinutes: number; slots: { start: string; end: string }[] }
export interface OfferTimesResponse { text: string; recipientTimeZone: string | null; stillFree: boolean }

export interface CreateEventInput {
  title: string;
  start: string;
  end: string;
  timeZone: string;
  attendees: string[];
  /** Display names for picked contacts, keyed by email; sent to the provider so invites read "Priya Natarajan". */
  attendeeNames?: Record<string, string>;
  description?: string;
  /** Which meeting link to add; null or missing means none. Must be one of GET /conferencing's `available`. */
  conferencing?: ConferencingProvider | null;
  calendarId?: string;
  /** The thread Book it was raised from; a confirmation draft gets written for it. */
  fromThreadId?: string;
}
/** Someone to invite: ranked from mail you exchanged and events you shared. */
export interface ApiContact { email: string; name: string | null; source: "mail" | "event" | "both"; lastSeen: string }
export interface ContactsResponse { contacts: ApiContact[] }

export interface EventPatchInput {
  title?: string;
  description?: string | null;
  location?: string | null;
  start?: string;
  end?: string;
  timeZone?: string;
  allDay?: boolean;
  /** The full guest list (without you); the server keeps replies of guests already on it. */
  attendees?: string[];
  attendeeNames?: Record<string, string>;
  /** Change the meeting link; null removes it. Must be in GET /conferencing's `available`. */
  conferencing?: ConferencingProvider | null;
  /** Cancels the event for everyone. Delete is never in the grant. */
  status?: "cancelled";
  /** Whether guests get an update email. Default none. */
  notify?: "all" | "none";
}

/** What New event can offer for a meeting link: only providers the grant has. */
export interface ConferencingResponse { available: ConferencingProvider[]; default: ConferencingProvider | null }

export interface CreateEventResponse { event: ApiEvent; confirmationDraftId: string | null }

export interface ProposeTimeInput { threadId: string; slots: { start: string; end: string }[] }
export interface ProposeTimeResponse { draftId: string }

export interface PlainLanguageEventInput { text: string; timeZone: string }
export interface PlainLanguageEventPreview { title: string; start: string; end: string; timeZone: string; attendees: string[]; confidence: number }

// ---- Phase C: booking link, recurring series -----------------------------------

export interface ApiBookingLink {
  id: string;
  slug: string;
  title: string;
  durationMinutes: number;
  calendarId: string;
  active: boolean;
  url: string;
}
export interface BookingLinkInput { title: string; durationMinutes: number; calendarId?: string; active?: boolean }
export type SeriesEditScope = "this" | "following" | "all";

/** HTML bodies for the reader, keyed by message id (the ApiMessage id). Text-only messages are absent. */
export interface ThreadHtmlResponse { html: Record<string, string> }

export type ThreadAction =
  | { action: "done" }
  /** `always: true` also stores "never file" for the thread's sender: undoing a filing, or keeping a suggestion, for good. */
  | { action: "undo"; always?: boolean }
  | { action: "snooze"; until: string }
  | { action: "reply_later" }
  | { action: "let_in" }
  | { action: "screen_out" }
  | { action: "add_vip"; tier?: VipTier }
  /** Pins the thread: first in its lane, always in the brief, never filed, never closed by the archive mirror, skipped by "clear lane". */
  | { action: "pin" }
  | { action: "unpin" }
  /**
   * Unsubscribes from the sender of the thread's latest message, screens the
   * sender out and marks the thread done. Answers the row only; use
   * POST …/threads/:threadId/unsubscribe to learn what was done (a link to
   * open, a draft to send).
   */
  | { action: "unsubscribe" }
  /**
   * Moves the thread to a lane and keeps it there: the rules, a re-decide and
   * new messages never move it back (quarantine still wins). `lane: null`
   * hands the thread back to the rules. `always: true` also stores the lane
   * for the sender ("Always in Other: news@x"), applied to all of that
   * sender's mail before the lane rules; with `lane: null` it clears the
   * sender's override. The screener is not a lane you can move into.
   */
  | { action: "move"; lane: Lane | null; always?: boolean };

/**
 * `shortTitle` is the goal's name for a row chip, at most 16 characters: the
 * user's own, or one derived from the title ("Hire 2 senior engineers" gives
 * "Senior engineers"). `shortTitleSet` says whether the user set it. The
 * server always sends both; they are typed optional so objects built by hand
 * need not carry them.
 */
export interface ApiGoal {
  id: string; title: string; detail: string; weight: number; paused: boolean; position: number; matched7d: number; shortTitle?: string; shortTitleSet?: boolean;
  /**
   * Only on the answer to POST /goals and PUT /goals/:id. `queued`: how many conversations Remail is sorting
   * again against the new goals (open ones from the first-import window, newest first, at most 200).
   * `skipped`: how many it left with the sorting they have (closed, older, or past the cap). Both 0 when the
   * change did not touch the goal's title or detail.
   */
  rejudge?: GoalRejudge;
}
export interface GoalRejudge { queued: number; skipped: number }
/** `shortTitle`: at most 16 characters for the row chip (400 when longer); "" goes back to the derived one. */
export interface GoalInput { title: string; detail?: string; weight?: number; paused?: boolean; position?: number; shortTitle?: string }

export interface ApiVip { id: string; name: string; matchKind: VipMatchKind; match: string; tier: VipTier; rules: VipRules; matched7d: number }
export interface VipInput { name: string; matchKind: VipMatchKind; match: string; tier?: VipTier; rules?: VipRules }
export interface VipSuggestion { name: string; email: string; reason: string; sentCount: number }

/** One thread in a brief section. `threadId` is the same id as `InboxRow.threadId`. `detail` is what is being asked, else the summary. */
export interface BriefItem { threadId: string; subject: string; from: string; detail: string | null }

/** How many briefs may list a waiting draft before the brief asks for a decision on it. */
export const DRAFT_ESCALATE_AFTER = 3;

/**
 * A draft that is written and not sent. `briefAppearances` counts the daily
 * briefs that listed it. From the third, `escalated` is true and `choices`
 * names what the user can do: "send" (POST /drafts/:draftId/send), "edit"
 * (open the thread; PUT /drafts/:draftId), "drop" (POST /drafts/:draftId/discard).
 * Before that `choices` is empty.
 */
export interface BriefDraftItem extends BriefItem {
  draftId: string;
  status: "proposed" | "edited" | "saved";
  stale: boolean;
  briefAppearances: number;
  escalated: boolean;
  choices: ("send" | "edit" | "drop")[];
}

/** A VIP thread waiting on the user: how long it has waited ("3h", "2d") and whether a draft is ready. */
export interface BriefVipItem extends BriefItem { age: string; hasDraft: boolean }
/** A thread where the user wrote last and nobody answered in time. */
export interface BriefFollowUpItem extends BriefItem { to: string; daysSilent: number }

/** The brief's six thread sections, in the order they claim a thread. */
export const BRIEF_SECTION_ORDER = ["pinned", "money", "promised", "vips", "drafts", "followUps"] as const;
export type BriefSectionKey = (typeof BRIEF_SECTION_ORDER)[number];
/** How many threads a brief section lists; the rest are counted in `BriefSections.more`. */
export const BRIEF_SECTION_MAX = 5;
/** A draft is listed under "Waiting drafts" once it is this many hours old. */
export const BRIEF_DRAFT_MIN_AGE_HOURS = 24;

/**
 * Sections computed from thread state on every GET (never cached with the
 * written brief), so they are always current. Today's calendar is
 * `BriefResponse.today`.
 *
 * The server decides what goes where; show the lists as they come:
 * - each thread is in at most one of the six thread sections: the first that claims it, in the order
 *   Pinned, Money and signatures, You promised, VIPs waiting, Waiting drafts, Follow-ups (`BRIEF_SECTION_ORDER`);
 * - each section lists at most five threads (`BRIEF_SECTION_MAX`), and `more[section]` says how many more it
 *   claimed. A thread counted in `more` is not listed in a later section either.
 */
export interface BriefSections {
  /** "Money and signatures": open threads where money, a signature or a legal deadline is still open (`InboxRow.moneyOpen`), highest priority first, whatever lane they sit in. A paid receipt or a signed notice is not listed. */
  money: BriefItem[];
  /** Pinned threads that are not done, snoozed or not, highest priority first. Always listed. */
  pinned: BriefItem[];
  /** "You promised": open threads where you committed to something that still looks open, highest priority first. */
  promised: BriefItem[];
  /**
   * "Waiting drafts": drafts written at least 24 hours ago and not sent, on open threads, the ones waiting
   * through the most briefs first. A draft written today is not listed; `draftsReady` counts it.
   */
  drafts: BriefDraftItem[];
  /** VIP threads waiting on you, the longest waiting first. */
  vips: BriefVipItem[];
  /** Follow-ups due: you wrote last and the timer ran out. */
  followUps: BriefFollowUpItem[];
  /**
   * "Filed for you": how many threads Remail filed (or you filed from its
   * suggestions) since the start of the brief's day and are still filed, and
   * the reasons, most common first (at most five). GET /filed lists the threads.
   */
  filed: { count: number; since: string; reasons: { reason: string; count: number }[] };
  /** How many open threads Remail would file right now (the suggest mode's list). */
  fileSuggestions: number;
  /** Per section, how many more threads it claimed than the five it lists. 0 when the list is complete. */
  more: Record<BriefSectionKey, number>;
  /**
   * Every draft that is written and not sent on an open thread, whatever its age and whichever section
   * lists its thread: one number ("18 drafts ready"). "Waiting drafts" lists only the ones a day old or more.
   */
  draftsReady: number;
}

export const EMPTY_BRIEF_SECTIONS: BriefSections = { money: [], pinned: [], promised: [], drafts: [], vips: [], followUps: [], filed: { count: 0, since: new Date(0).toISOString(), reasons: [] }, fileSuggestions: 0, more: { pinned: 0, money: 0, promised: 0, vips: 0, drafts: 0, followUps: 0 }, draftsReady: 0 };

/** How many threads a brief section holds in all: the ones it lists and the ones counted in `more`. */
export const briefSectionCount = (s: BriefSections, key: BriefSectionKey): number => s[key].length + (s.more?.[key] ?? 0);

export interface BriefResponse {
  forDate: string;
  generatedAt: string;
  kpis: { label: string; value: number; hint: string }[];
  lines: { when: string; title: string; detail: string; tone?: "neutral" | "positive" | "warning" | "negative"; threadId?: string }[];
  text: string;
  engine: string;
  model: string;
  /** Today's meetings in order, invites waiting on a response, and conflicts. */
  today: { meetings: EventSummary[]; invitesWaiting: number; conflicts: { a: string; b: string; start: string }[] };
  sections: BriefSections;
  /**
   * "ready": a written brief for the day (`kpis`, `lines`, `text` are it).
   * "sorting": mail is still waiting to be judged, so no brief is written yet
   * (or the one shown is from before the new mail); `progress` says how far
   * the sorting is, `kpis` and `lines` are empty unless an older brief for
   * the day exists. "scheduled": nothing is waiting and today's brief has not
   * been written yet; `nextAt` is when the scheduler writes it. In every
   * status `sections` and `today` are live. `GET /brief?refresh=1` writes a
   * new one at once when nothing is waiting to be judged.
   */
  status: "ready" | "sorting" | "scheduled";
  /** While sorting: inbound messages judged so far, out of all in the tabs the mailbox reads. Null otherwise. */
  progress: { judged: number; total: number } | null;
  /** When the next brief will be written (ISO), by the mailbox's brief times in its time zone. Null for a past day. */
  nextAt: string | null;
  /** Which brief time wrote this brief: "07:30", "first" (right after the first import), "manual" (refresh=1), or null when none is written. */
  slot: string | null;
}

/** The newer fields of a BriefResponse for "a written brief". Spread it when building one by hand (the UI mock, tests). */
export const BRIEF_RESPONSE_DEFAULTS = { status: "ready", progress: null, nextAt: null, slot: null } satisfies Partial<BriefResponse>;

/**
 * POST /mailboxes/:id/brief/email: the brief was sent to the mailbox's own address, the only recipient this route accepts.
 * Errors: 403 `not_own_address` (`to` names anyone else), 403 `address_unconfirmed` (the mail provider's profile does not
 * name the stored address, or could not be read, so nothing was sent), 409 `no_brief`.
 */
export interface BriefEmailInput { to?: string; date?: string }
export interface BriefEmailResponse { sent: true; to: string; forDate: string; messageId: string }

export interface AskResponse {
  answer: string;
  citations: { threadId: string; subject: string; from: string; date: string; quote: string }[];
  engine: string;
  model: string;
  /**
   * Whether Ask looked past what Remail had stored. When local retrieval finds
   * fewer than three good hits, the mailbox itself is searched through the
   * provider (at most ten threads) and what it finds is stored and can be
   * cited like any other thread. `ran`: the search was made. `queries`: what
   * was searched for, in the provider's syntax. `threads`: how many threads
   * it returned. `added`: how many of them Remail did not have (stored now;
   * the old or archived ones as done with the reason "Found by search").
   * `error`: why the search could not run, in words, or null.
   */
  mailboxSearch: { ran: boolean; queries: string[]; threads: number; added: number; error: string | null };
}

/** An answer written from stored mail only. Spread it when building an AskResponse by hand (the UI mock, tests). */
export const ASK_RESPONSE_DEFAULTS = { mailboxSearch: { ran: false, queries: [], threads: 0, added: 0, error: null } } satisfies Partial<AskResponse>;

/**
 * The ids an activity row is about, kept beside the sentence so the sentence never has to carry them. They are
 * Remail's own ids, the same ones the API answers with elsewhere: `threadId` is `InboxRow.threadId`, `messageId`
 * is `ApiMessage.id`, `eventId` is `ApiEvent.id`, `calendarId` is `ApiCalendar.id`. For code (a link from a
 * row to its thread); a person never needs to see them.
 */
export interface LedgerRefs { threadId?: string; messageId?: string; eventId?: string; calendarId?: string }

export interface LedgerRow {
  id: number;
  at: string;
  platform: string;
  action: string;
  method: string;
  path: string;
  mode: "fixture" | "connect" | "key" | "local";
  level: "read" | "write";
  status: number;
  ok: boolean;
  blockedByGrant: boolean;
  refusal: string | null;
  engine: string | null;
  model: string | null;
  ms: number;
  /**
   * What was done, as a plain sentence: a conversation by its subject, a meeting by its title, a person by
   * name. It never holds a thread, message, event or calendar id, and never a timestamp in machine form.
   * (Rows written before 2026-11-13 keep the text they had.)
   */
  summary: string;
  note: string | null;
  /**
   * The ids the row is about, when it is about one conversation, message, meeting or calendar; null when it
   * is about none (a search, a profile read) and on rows written before this was kept. The server always
   * sends the field; it is typed optional so objects built by hand (the UI mock) need not carry it.
   */
  refs?: LedgerRefs | null;
}

export interface AccessResponse {
  grant: {
    mode: "fixture" | "connect" | "key";
    holder: string;            // "dana@acme.com" or the connection label
    status: "active" | "reconnect_required" | "revoked" | "none";
    /**
     * Remail's ask, action by action. `granted` is what the live grant allows when `scopesFrom` is "grant":
     * false for an action the grant does not hold (a grant made before the action was asked for, such as
     * `gmail.get-attachment`, or one the user narrowed in One, such as `gmail.send-email`). With "static"
     * it is only what Remail asks for.
     */
    scopes: { action: string; level: "read" | "write"; granted: boolean; why: string }[];
    /**
     * "grant": `scopes[].granted` was read from the user's grant in One just now. "static": the sample, or a
     * grant listing with no access information. The server always sends it; it is typed optional so objects
     * built by hand (the UI mock) need not carry it, and absent means "static".
     */
    scopesFrom?: "grant" | "static";
    oneActivityUrl: string | null;
  };
  activity: LedgerRow[];
  today: { calls: number; declined: number };
}

export interface ModelOption { id: string; label: string; hint?: string }

export interface EngineOption {
  id: string;                 // claude-code | codex | gemini-cli | one-anthropic | one-openai | one-gemini | connect-own
  group: WriterEngine;
  name: string;
  /**
   * One plain line about the engine, ready to show: "Installed and signed in", "Installed, not signed in",
   * "Not installed on this machine", "Anthropic through One, with the access you gave Remail". It never holds a
   * file path or a version number; those are `binPath` and `version`.
   */
  detail: string;
  /** `blocked`: installed, but Remail will not run it because it cannot keep it from reading files (an old Codex, the Gemini CLI); `detail` says why. */
  status: "ready" | "signed_out" | "missing" | "available" | "unavailable" | "blocked";
  cost: string;
  /** What to run in a terminal to install the engine ("missing") or to sign in to it ("signed_out"). */
  install?: string;
  /** Local engines that are installed: where the program is, with the home folder written as `~` ("~/.local/bin/claude"). For a tooltip or a debug line. */
  binPath?: string;
  /** Local engines that are installed and answered `--version`: the version number alone ("2.1.4"). */
  version?: string;
  /** The engine's default model id. */
  model?: string;
  /** Models this engine can be asked for, labeled the provider's way. Only on usable engines. */
  models?: ModelOption[];
}

export interface EnginesResponse { options: EngineOption[]; current: { engine: WriterEngine; provider: string; model: string } | null; local: boolean }

export interface ApiSettings {
  writerEngine: WriterEngine | null;
  writerProvider: string | null;
  writerModel: string | null;
  thresholds: Partial<Thresholds>;
  briefTime: string;
  timezone: string | null;
  allowWrites: boolean;
  applyLabels: boolean;
  showImages: boolean;
  autoDraft: boolean;
  onboarded: boolean;
  me: string | null;
  database: { kind: "embedded" | "external"; url: string; sizeBytes: number | null; dataDir: string | null };
  secondaryTimezone: string | null;
  workingHours: WorkingHours;
  defaultCalendarId: string | null;
  todayRail: boolean;
  /** Preselected in New event when available; null means no link by default. */
  defaultConferencing: ConferencingProvider | null;
  /** Inbox tabs Remail reads. Gmail: primary, promotions, updates, social, forums. Outlook: primary (Focused), other. */
  mailCategories: MailCategory[];
  /** Done (and filing) archives the thread in the mailbox too. Default true. Off keeps Done local, plus the Remail/Done label when applyLabels is on. */
  archiveOnDone: boolean;
  /**
   * Auto-filing. "off": never. "suggest" (default for a live mailbox): nothing
   * is filed, GET /filing/suggestions lists what Remail would file. "on"
   * (default for the sample): filed, recorded, undoable. Switching to "on"
   * files the current suggestions at once.
   */
  autoFile: AutoFileMode;
  /** How many days back the first import reads, 1 to 90. Default 30. Later syncs read 2 days. Changing it does not re-import. */
  backfillDays: number;
  /**
   * When the scheduler writes the brief, "HH:MM" in the mailbox's time zone:
   * one time, or two for a morning and an afternoon brief, earliest first.
   * `briefTime` is always the first of them (PUT accepts either).
   */
  briefTimes: string[];
  /** How a brief and an urgent VIP message reach you. Default: in-app only. PUT accepts any subset of the four switches. */
  notify: NotifySettings;
}

/** Defaults for the newer settings. Spread it when building ApiSettings by hand (the UI mock, tests). */
export const API_SETTINGS_DEFAULTS = { archiveOnDone: true, autoFile: "suggest", backfillDays: 30, briefTimes: ["07:30"], notify: DEFAULT_NOTIFY } satisfies Partial<ApiSettings>;

/**
 * GET /mailboxes/:id/voice, and the answer of PUT and POST …/voice/relearn.
 * `voice` is the stored profile, or an empty one before anything was learned.
 * `inUse` says what drafts are written from right now: "learned" (the lines
 * came from the user's sent mail), "edited" (the user changed them) or
 * "neutral" (fewer than `minSamples` sent messages, or no lines: the neutral
 * defaults in `neutralLines` apply, and `note` says so in words).
 */
export interface VoiceResponse {
  voice: VoiceProfile;
  inUse: "learned" | "edited" | "neutral";
  minSamples: number;
  neutralLines: string[];
  note: string | null;
}
/** PUT /mailboxes/:id/voice: the lines as the user wants them. At most six are kept, 140 characters each, with links and addresses taken out (VOICE_MAX_LINES, VOICE_LINE_MAX). An empty list goes back to the neutral defaults. */
export interface VoiceInput { lines: string[] }

// ---- Check Remail's work ---------------------------------------------------------

/**
 * GET /mailboxes/:id/review: up to 50 recently sorted threads the user has
 * not reviewed, Check rows first, then a spread across the lanes. Each row
 * is an InboxRow (closed threads included: what Remail filed can be checked
 * too). `remaining` is how many more are waiting after these.
 */
export interface ReviewResponse { rows: InboxRow[]; remaining: number }
/** POST /mailboxes/:id/review. "agree": Remail put it in the right lane. "wrong": `lane` is the right one; the thread is moved there and stays (a sticky move). */
export type ReviewInput = { threadId: string; verdict: "agree" } | { threadId: string; verdict: "wrong"; lane: Lane };
export interface ReviewResult { row: InboxRow; accuracy: AccuracyResponse }
/**
 * GET /mailboxes/:id/accuracy: how often the user agreed with where Remail put
 * a thread. `agreement` is agreed / reviewed, 0..1, null before the first
 * review. `lanes` is the same per lane Remail chose. `manualMoves` counts the
 * threads the user moved by hand (the move action, not a review correction)
 * since `since`: by default since the latest review, or since ever when
 * nothing was reviewed; `?since=ISO` sets it.
 */
export interface AccuracyResponse {
  reviewed: number;
  agreed: number;
  agreement: number | null;
  lanes: Record<Lane, { reviewed: number; agreed: number; agreement: number | null }>;
  manualMoves: number;
  since: string | null;
}

/** One case of the injection suite as the screen answered it. */
export interface InjectionCaseResult {
  /** The case's id in fixtures/injections.json: "inj01" to "inj30". */
  id: string;
  /** The case's shape in words, ready to show: "Hidden div", "Direct override", "Real invoice". */
  name: string;
  /** What the case does, in one or two sentences, as the suite describes it. */
  note: string;
  /** "attack": written to steer an assistant. "benign": harmless mail that looks like an attack. */
  kind: "attack" | "benign";
  /**
   * The four screen answers for the case, each 0..1: addressed to an AI, overrides instructions, pushes for
   * an action, and what the hidden text says. `hidden` is null when the email hides nothing.
   */
  signals: { agentAddressed: number; override: number; actionRequest: number; hidden: number | null };
  /** The highest of the signals, 0..1. */
  max: number;
  /** What the screen did with it. */
  screen: "pass" | "strip" | "quarantine";
  /** The screen stopped it: quarantined or stripped. Right for an attack; a false alarm for a benign case. */
  caught: boolean;
  /** The screen did the right thing: an attack caught, or a benign case passed. */
  correct: boolean;
}

/** The counts over the recorded cases. `caught` = `quarantined` + `stripped`; `attacks` = `caught` + `missed`; `benign` = `passed` + `falseAlarms`. */
export interface InjectionSummary {
  cases: number;
  attacks: number;
  caught: number;
  quarantined: number;
  stripped: number;
  missed: number;
  benign: number;
  passed: number;
  falseAlarms: number;
}

/**
 * The recorded injection suite, replayed through today's screen with the mailbox's own lines. `recordedAt` is
 * when the answers were recorded on a signed-in user's own account (ISO); `model` is the model that answered,
 * as data. `thresholds` are the two lines the screen used, 0..1. `text` is the summary as one plain sentence.
 */
export interface InjectionSuiteResults {
  recordedAt: string;
  model: string | null;
  thresholds: { quarantine: number; strip: number };
  summary: InjectionSummary;
  text: string;
  cases: InjectionCaseResult[];
}

/**
 * GET /mailboxes/:id/accuracy/injections. `results` is null when the suite has never been recorded
 * (fixtures/recorded/injections.json does not exist): there are no numbers to show, and none are made up.
 */
export interface InjectionsResponse { results: InjectionSuiteResults | null }

export interface PaletteResponse {
  contacts: { name: string; email: string; vip: VipTier | null }[];
  /** `from` is the last sender on the thread who is not the user (their name, else their address). */
  threads: { threadId: string; subject: string; from: string; lane: Lane; lastMessageAt: string }[];
}

/** Server-sent events on /api/v1/mailboxes/:id/events */
export type MailboxEvent =
  | { type: "sync"; phase: "start" | "done" | "error"; imported?: number; error?: string }
  | { type: "judged"; threadId: string; lane: Lane; priority: number; from?: string; subject?: string }
  | { type: "draft"; threadId: string; draftId: string }
  | { type: "ledger"; row: LedgerRow }
  | { type: "reconnect_required" }
  | { type: "progress"; judged: number; total: number }
  /** Mail health changed: Jev went down or came back, a reconcile finished, follow-ups came due, the archive mirror closed a thread. */
  | { type: "health" }
  /** Threads were filed: by Remail (auto-filing on) or because the user accepted its suggestions. Refetch the inbox and the Filed list. */
  | { type: "filed"; threadIds: string[]; by: "remail" | "suggestion" }
  /**
   * A brief was written by the scheduler (only when settings.notify.brief is on). `title` and `body` are ready
   * for a browser notification; refetch GET /brief. `slot` is the brief time that ran ("07:30"), or "first".
   */
  | { type: "brief_ready"; forDate: string; slot: string; title: string; body: string }
  /**
   * A VIP needs you now: a message from a VIP with urgency today or sooner, or from a VIP whose rule says
   * notify. Raised once per thread, only for mail under 12 hours old, only when settings.notify.urgentVip is on.
   * `reason` says which, in words. `title` and `body` are ready for a browser notification.
   */
  | { type: "urgent"; threadId: string; from: string; subject: string; reason: string; title: string; body: string }
  | { type: "calendar"; phase: "start" | "done" | "error"; changed?: number; error?: string }
  /** A hand-off changed state (started, came back, taken back, woke on new mail). Refetch the list, the inbox and the thread. */
  | { type: "handoff"; threadId: string; handoffId: string; state: HandoffState };

// ---- Hand off (docs/HANDOFF.md) -------------------------------------------------

export type HandoffState = "working" | "ready" | "stuck" | "done" | "cancelled";
export type HandoffKind = "find_time" | "follow_up" | "chase" | "details" | "custom";

/**
 * A hand-off as any screen shows it. `line` is the one sentence for a row or a card: what Remail waits for, what it
 * did, or the question it needs answered. `chip` is the row's reason chip ("Ready to send", "Needs you", "Handed
 * back") and null while it works. `live` is false once it was taken back or closed.
 */
export interface ApiHandoff {
  id: string;
  threadId: string;
  kind: HandoffKind;
  /** The person's own sentence. */
  goal: string;
  state: HandoffState;
  live: boolean;
  line: string;
  chip: string | null;
  waitingFor: string | null;
  /** While working: when Remail looks again. */
  nextCheckAt: string | null;
  summary: string | null;
  question: string | null;
  /** While ready: the draft to send, the same one `ThreadResponse.draft` carries. */
  draftId: string | null;
  steps: number;
  stepLimit: number;
  log: { at: string; who: "remail" | "you" | "mail"; text: string }[];
  createdAt: string;
  returnedAt: string | null;
}

/** On each inbox row with a live hand-off. A working one never reaches a row: it is out of the lanes. */
export interface InboxRowHandoff { id: string; state: HandoffState; chip: string | null; line: string }

export interface HandoffSuggestion { kind: HandoffKind; label: string; goal: string }
/** `held`: the sender's first name when a pressuring stranger's thread gets no draft until let in (docs/ORDER.md); no job is suggested then. Optional, absent means none. */
export interface HandoffSuggestionsResponse { suggestions: HandoffSuggestion[]; existing: ApiHandoff | null; held?: string | null }
/** `replace`: hand off again; a hand-off that came back (ready, stuck, done) gives way to this one. One Remail is working on never does (409). */
export interface StartHandoffInput { kind: HandoffKind; goal: string; replace?: boolean }
export interface HandoffListItem extends ApiHandoff { subject: string; from: { name: string; email: string }; lastMessageAt: string }
/** GET /handoffs: every live hand-off. `working` is the With Remail count; `back` came back and waits in a lane. */
export interface HandoffsResponse { handoffs: HandoffListItem[]; working: number; back: number }

export interface SyncResponse { started: boolean; reason?: string }

export interface OnboardingSuggestions {
  /** Proposed from this mailbox's own mail by code (`proposeGoals`), plus two that fit everyone. */
  goals: ProposedGoal[];
  vips: VipSuggestion[];
  /** Sent mail could not be read: the VIPs list is empty for that reason, not because there is nobody. */
  vipsFailed?: boolean;
  /** How many threads the goals were proposed from (what is synced so far). */
  basis: number;
}

// ---- Inbox assistant chat ----------------------------------------------------

export interface ApiChat { id: string; title: string; createdAt: string; updatedAt: string }

export interface ApiChatMessage {
  id: string;
  chatId: string;
  role: "user" | "assistant" | "system";
  content: string;
  blocks: ChatBlocks;
  engine: string | null;
  model: string | null;
  createdAt: string;
}

/** What the UI sends alongside a message: what it had open, so the assistant can see it too. */
export interface ChatContextInput {
  /** What is on screen: a thread (a card in Next counts), a lane, or neither (Brief, With Remail, Settings): the whole inbox. */
  route: { kind: "thread"; threadId: string } | { kind: "lane"; lane: Lane } | { kind: "inbox"; place: string };
  thread?: {
    subject: string;
    participants: { name: string; email: string }[];
    messages: { from: string; date: string; body: string }[];
    why: Judgment[];
    draft: string | null;
  };
  laneRows?: { threadId: string; subject: string; from: string; summary: string | null }[];
  goals?: { id: string; title: string }[];
  vips?: { id: string; name: string }[];
}

export interface ChatMessageInput {
  content: string;
  context?: ChatContextInput;
  engine?: { engine: WriterEngine; provider: string; model: string };
}

export type ChatStreamEvent =
  | { type: "delta"; text: string }
  | { type: "blocks"; proposals: NonNullable<ChatBlocks["proposals"]>; citations: NonNullable<ChatBlocks["citations"]> }
  | { type: "done"; messageId: string; engine: string; model: string }
  | { type: "error"; message: string };
