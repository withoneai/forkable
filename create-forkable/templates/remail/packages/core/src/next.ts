// Next: one decision at a time (docs/NEXT.md). Pure: which rows are in the
// queue, in what order, and which numbered options each card offers. The
// options are built by code from the thread's state. A model writes text
// (the gist, the ask, the drafts and their labels); it never decides which
// choices exist or which one is Remail's pick.

import type { ApiDraft, ApiHandoff, InboxRow, NextCard, NextGroup, NextHandoff, NextOption } from "./api-types.js";
import { compareRank } from "./order.js";

/** The groups in queue order. The ranking work can reorder this table or `compareNext` without touching the rest. */
export const NEXT_GROUPS: readonly NextGroup[] = ["pinned", "handed_back", "vip", "goals", "reply", "money", "follow_up", "new_sender"];

/** A hand-off that came back (ready, stuck or done) as the card shows it; null while Remail works or when there is none. */
export function nextHandoffOf(h: Pick<ApiHandoff, "id" | "state" | "line" | "returnedAt" | "goal" | "question" | "summary" | "draftId" | "log" | "live"> | null | undefined): NextHandoff | null {
  if (!h || !h.live) return null;
  const state = h.state === "ready" ? "ready_to_send" : h.state === "stuck" ? "stuck" : h.state === "done" ? "done" : null;
  if (!state) return null;
  return { id: h.id, state, note: h.line, at: h.returnedAt, goal: h.goal, question: h.question, summary: h.summary, draftId: h.draftId, log: h.log };
}

/** Back from Remail: the row carries a live hand-off in ready, stuck or done. */
const handedBack = (row: InboxRow) => !!row.handoff && (row.handoff.state === "ready" || row.handoff.state === "stuck" || row.handoff.state === "done");

/**
 * Screen out is Remail's pick on a new sender only when Jev is this sure it is a cold pitch (the policy's own
 * `coldPitch` line), for automated mail, or for a stranger whose mail pushed (docs/ORDER.md).
 */
export const SCREEN_OUT_PITCH_LINE = 0.7;
const AUTOMATED_KINDS = new Set(["newsletter", "notification", "receipt"]);

/** At or above this `decision` probability a mail that gets a draft gets two answers instead. */
export const TWO_ANSWER_LINE = 0.5;

/**
 * Two ways to answer: the mail asks for a decision, and it is not a calendar invite (an invite is answered
 * with Yes, No or Maybe). Only asked once the policy already wants a draft, so every no-draft rule stands.
 */
export function wantsTwoAnswers(decision: number | null | undefined, calendarInvite: boolean): boolean {
  return typeof decision === "number" && decision >= TWO_ANSWER_LINE && !calendarInvite;
}

/** At most this many options are numbered on a card (keys 1 to 9). */
export const NEXT_MAX_OPTIONS = 9;

/** The row needs the person: something is owed, unsigned, unanswered or promised. A VIP's FYI does not. */
export function needsPerson(row: Pick<InboxRow, "needsReply" | "moneyOpen" | "invite" | "promised" | "followUpDue">): boolean {
  return row.needsReply || row.moneyOpen || row.invite?.state === "pending" || row.promised || row.followUpDue;
}

/** Which group a row falls in, or null when it is not in the queue. */
export function nextGroupOf(row: InboxRow): NextGroup | null {
  if (row.done || row.screen === "quarantine") return null;
  if (row.snoozedUntil && new Date(row.snoozedUntil).getTime() > Date.now()) return null;
  // Remail is still on it: it is in With Remail, not in front of the person. (The lanes leave it out too.)
  if (row.handoff && !handedBack(row)) return null;
  if (row.pinned) return "pinned";
  // Work already in motion comes back first, after your pins.
  if (handedBack(row)) return "handed_back";
  if (row.lane === "screener") return "new_sender";
  if ((row.lane === "vip" || row.lane === "goals" || row.lane === "reply") && needsPerson(row)) return row.lane;
  // Open money or a signature from any other lane, Other included. `moneyOpen` is false for a stranger's push
  // (the pressure guard in decide), so a fake final notice never gets in through here.
  if (row.moneyOpen) return "money";
  if (row.followUpDue) return "follow_up";
  return null;
}

const rankable = (r: InboxRow) => ({ pinned: r.pinned, lane: r.lane, priority: r.priority, lastMessageAt: r.lastMessageAt, goalPosition: r.goal?.position ?? null });

/** Group first, then the lists' own order (`compareRank`): pinned, your goal order in Goals, priority, newest. */
/**
 * Inside "back from Remail": a hand-off that waits on an answer first, then one with a draft to send, then one that
 * only says it finished. Rank decides within each.
 */
const BACK_ORDER: Record<string, number> = { stuck: 0, ready: 1, done: 2 };
const backOrder = (row: InboxRow) => BACK_ORDER[row.handoff?.state ?? ""] ?? 3;

export function compareNext(a: { group: NextGroup; row: InboxRow }, b: { group: NextGroup; row: InboxRow }): number {
  return NEXT_GROUPS.indexOf(a.group) - NEXT_GROUPS.indexOf(b.group)
    || (a.group === "handed_back" && b.group === "handed_back" ? backOrder(a.row) - backOrder(b.row) : 0)
    || compareRank(rankable(a.row), rankable(b.row));
}

/** Words in the ask line that mean "find a time". Code reads the ask; it only decides whether Offer times is listed. */
const MEETING_WORDS = /\b(call|calls|meet|meeting|meetings|coffee|chat|catch up|time|times|slot|slots|calendar|availability|available|schedule|book)\b/i;

export interface NextOptionsInput {
  row: InboxRow;
  draft: ApiDraft | null;
  ask: string | null;
  /** Jev's cold-pitch probability on the latest message, when there is one. */
  pitch?: number | null;
  /** The mail pushed (pressure words or flags, docs/ORDER.md). */
  pushed?: boolean;
  /** A hand-off that came back: its card has its own options. */
  handoff?: NextHandoff | null;
}

/** Options on a card that came back from Remail. Code built, like every other card. */
function handoffOptions(h: NextHandoff, row: InboxRow, draft: ApiDraft | null): { options: NextOption[]; pick: number | null } {
  const options: NextOption[] = [];
  const snooze: NextOption = { id: "snooze", kind: "snooze", label: "Snooze" };
  const takeBack: NextOption = { id: "take-back", kind: "take_back", label: "Take it back" };
  if (h.state === "ready_to_send" && draft) {
    options.push({ id: "send-0", kind: "send", label: "Send Remail's draft", draftId: draft.id, option: draft.shown }, { id: "edit", kind: "edit", label: "Edit the draft" }, takeBack, snooze);
    return { options, pick: 0 };
  }
  if (h.state === "stuck" || h.state === "ready_to_send") {
    // A ready hand-off whose draft is gone (dropped, sent elsewhere) asks like a stuck one would.
    options.push({ id: "answer", kind: "answer", label: "Answer Remail" }, takeBack, snooze);
    return { options, pick: 0 };
  }
  // Remail's pick is never Done while an unsent draft waits on the thread: opening the draft is (docs/ONBOARDING.md).
  if (draft) {
    options.push({ id: "edit", kind: "edit", label: "Open the draft" }, { id: "send-0", kind: "send", label: "Send the draft", draftId: draft.id, option: draft.shown }, { id: "done", kind: "done", label: "Done" });
  } else {
    options.push({ id: "done", kind: "done", label: "Done" }, { id: "write", kind: "write", label: row.needsReply ? "Write a reply" : "Reply anyway" });
  }
  options.push({ id: "handoff", kind: "handoff", label: "Hand off again", again: true }, snooze);
  return { options, pick: 0 };
}

/** Screen out is the pick: automated mail, a cold pitch Jev is sure of, or a sender who pushed. */
export function screenOutIsPick(row: Pick<InboxRow, "kind">, pitch: number | null | undefined, pushed: boolean | undefined): boolean {
  if (pushed) return true;
  if (row.kind && AUTOMATED_KINDS.has(row.kind)) return true;
  return row.kind === "cold_pitch" && (typeof pitch !== "number" || pitch >= SCREEN_OUT_PITCH_LINE);
}

const live = (d: ApiDraft | null): d is ApiDraft => !!d && d.status !== "sent" && d.status !== "discarded";

/**
 * The numbered options of one card and the index of Remail's pick. Order: the screener choice on a new
 * sender, the drafts (both answers when there are two), the invite answers, writing one, Offer times, Done, Snooze.
 */
export function nextOptions(input: NextOptionsInput): { options: NextOption[]; pick: number | null } {
  const { row, ask } = input;
  const draft = live(input.draft) ? input.draft : null;
  if (input.handoff) return handoffOptions(input.handoff, row, draft);
  const options: NextOption[] = [];
  let pick: number | null = null;
  const add = (o: NextOption, isPick = false) => { if (isPick && pick === null) pick = options.length; options.push(o); };

  // New senders first: one decision, remembered for the sender, and it is the pick. Screen out only when
  // the mail is automated, a sure cold pitch, or pushed; a person asking something gets Let in.
  if (row.lane === "screener" && !row.pinned) {
    const cold = screenOutIsPick(row, input.pitch, input.pushed);
    add({ id: "let-in", kind: "let_in", label: "Let them in" }, !cold);
    add({ id: "screen-out", kind: "screen_out", label: "Screen them out" }, cold);
  }

  // 1. Remail's drafts. With two answers, each is its own option, labeled by its answer; option 0 is Remail's pick.
  if (draft) {
    if (draft.options && draft.options.length > 1) {
      draft.options.forEach((o, i) => add({ id: `send-${i}`, kind: "send", label: `Send "${o.label}"`, draftId: draft.id, option: i }, i === 0));
    } else {
      add({ id: "send-0", kind: "send", label: draft.status === "edited" ? "Send your edited draft" : "Send Remail's draft", draftId: draft.id, option: 0 }, true);
    }
  }

  // 2. Invites: the RSVP the reader already does. Yes is the pick when there is no draft.
  const invitePending = row.invite?.state === "pending";
  if (invitePending && row.invite) {
    const eventId = row.invite.eventId;
    add({ id: "rsvp-yes", kind: "rsvp", label: "Yes, I'll be there", eventId, response: "accepted" }, true);
    add({ id: "rsvp-no", kind: "rsvp", label: "No", eventId, response: "declined" });
    add({ id: "rsvp-maybe", kind: "rsvp", label: "Maybe", eventId, response: "tentative" });
  }

  // An open money matter that owes no reply (an automated invoice, a signature request): open it is the pick.
  const moneyOnly = row.moneyOpen && !row.needsReply && !row.followUpDue && row.lane !== "screener" && !draft && !invitePending;
  if (moneyOnly) add({ id: "open", kind: "open", label: "Open it" }, true);

  // 3. Nothing written yet: write one. A follow-up you owe gets a nudge.
  if (!draft && !invitePending) {
    if (row.followUpDue) add({ id: "write", kind: "write", label: "Write a follow-up", instructions: "A short, friendly follow-up. Nobody has answered the last message." }, true);
    else if (row.needsReply && row.lane !== "screener") add({ id: "write", kind: "write", label: "Write a reply" }, true);
  }

  // 4. Offer times, when there is a draft to put them in and the ask is about meeting.
  if (draft && ask && MEETING_WORDS.test(ask)) add({ id: "offer-times", kind: "offer_times", label: "Offer times" });

  // Hand off to Remail: work it can carry (a reply owed, a follow-up, money to chase). Never on a new sender, an
  // invite, mail that pushed, or a thread Remail already has. Picking it opens the dialog with its suggested jobs.
  if (row.lane !== "screener" && !invitePending && !input.pushed && !row.handoff && (row.needsReply || row.followUpDue || row.moneyOpen || row.promised)) {
    add({ id: "handoff", kind: "handoff", label: "Hand off to Remail" });
  }

  // 5. Done without a reply, and Snooze. Done is the pick when nothing else is.
  if (row.lane !== "screener" || row.pinned) add({ id: "done", kind: "done", label: row.needsReply || row.followUpDue ? "Done, no reply" : "Done" }, true);
  add({ id: "snooze", kind: "snooze", label: "Snooze" });

  return { options: options.slice(0, NEXT_MAX_OPTIONS), pick: pick !== null && pick < NEXT_MAX_OPTIONS ? pick : null };
}

/** The first sentence of a summary, as a stand-in for a gist on a row summarized before gists existed. */
export function gistOf(gist: string | null | undefined, summary: string | null | undefined): string | null {
  if (gist && gist.trim()) return gist.trim();
  if (!summary || !summary.trim()) return null;
  const s = summary.replace(/\s+/g, " ").trim();
  const m = /^(.+?[.?])(\s|$)/.exec(s);
  const first = (m ? m[1]! : s).trim();
  return first.length > 160 ? `${first.slice(0, 157).trimEnd()}…` : first;
}

/** The "what they want" line: the ask, only when the thread asks something of you (the Reader's own rule). */
export function wantsOf(row: Pick<InboxRow, "needsReply" | "invite" | "followUpDue" | "lane" | "moneyOpen">, ask: string | null | undefined): string | null {
  if (row.invite?.state === "pending") return "An answer to the invite.";
  if (row.followUpDue && !row.needsReply) return "Nobody has answered you yet.";
  if (row.lane === "screener") return ask?.trim() || "A first decision: let them in, or keep them out.";
  if (!row.needsReply && !row.moneyOpen) return null;
  return ask?.trim() || null;
}

/** Builds the ordered queue from rows and what the server looked up for them. Pure. */
export function buildNextQueue(items: { row: InboxRow; mailboxId: string; mailbox?: NextCard["mailbox"]; draft: ApiDraft | null; summary: string | null; gist: string | null; ask: string | null; pitch?: number | null; pushed?: boolean; handoff?: NextHandoff | null }[]): NextCard[] {
  const cards: NextCard[] = [];
  for (const it of items) {
    const group = nextGroupOf(it.row);
    if (!group) continue;
    const h = group === "handed_back" || it.row.pinned ? (it.handoff ?? null) : null;
    const { options, pick } = nextOptions({ row: it.row, draft: it.draft, ask: it.ask, pitch: it.pitch, pushed: it.pushed, handoff: h });
    cards.push({
      threadId: it.row.threadId,
      mailboxId: it.mailboxId,
      ...(it.mailbox ? { mailbox: it.mailbox } : {}),
      group,
      row: it.row,
      happened: gistOf(it.gist, it.summary),
      wants: wantsOf(it.row, it.ask),
      draft: live(it.draft) ? it.draft : null,
      options,
      pick,
      ...(h ? { handoff: h } : {}),
    });
  }
  return cards.sort(compareNext);
}
