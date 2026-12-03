// Next's session: the order the cards were shown in, where the person is, and what they handled. Kept at module
// level so a trip to the Reader (O) and back lands on the same card, and new mail never reshuffles what is on screen.
import { useSyncExternalStore } from "react";
import type { NextCard } from "@remail/core/api-types";

// The card on screen in Next, for Ask: a card is a thread, so Ask answers about it, not about a lane.
let onScreen: string | null = null;
const screenListeners = new Set<() => void>();
export function setNextOnScreen(threadId: string | null) {
  if (onScreen === threadId) return;
  onScreen = threadId;
  for (const l of screenListeners) l();
}
export function useNextOnScreen(): string | null {
  return useSyncExternalStore((cb) => { screenListeners.add(cb); return () => { screenListeners.delete(cb); }; }, () => onScreen, () => null);
}

export type Handled = { threadId: string; subject: string; who: string; what: "sent" | "done" | "snoozed" | "let_in" | "screened_out" | "answered" | "handed_off" | "answered_remail" };

interface Session {
  scope: string; order: string[]; at: string | null; handled: Handled[]; startedAt: number; restored: Set<string>;
  /** The first card was chosen for a first session already (docs/ONBOARDING.md, section 3). */
  opened: boolean;
}
const sessions = new Map<string, Session>();

export function nextSession(scope: string): Session {
  let s = sessions.get(scope);
  if (!s) { s = { scope, order: [], at: null, handled: [], startedAt: Date.now(), restored: new Set(), opened: false }; sessions.set(scope, s); }
  return s;
}

/**
 * Folds a fresh queue into the session's order. Cards already shown keep their place; a card the server no longer
 * lists drops out unless it is the one on screen; new cards go to the end. Pure apart from the session it updates.
 */
export function mergeOrder(s: Session, cards: NextCard[]): string[] {
  const fresh = new Set(cards.map((c) => c.threadId));
  // A card Undo brought back counts as listed until the server lists it again.
  for (const id of s.restored) if (fresh.has(id)) s.restored.delete(id);
  const kept = s.order.filter((id) => fresh.has(id) || id === s.at);
  const seen = new Set(kept);
  for (const c of cards) if (!seen.has(c.threadId)) kept.push(c.threadId);
  s.order = kept;
  return kept;
}

export function markHandled(s: Session, h: Handled) {
  s.handled = [...s.handled.filter((x) => x.threadId !== h.threadId), h];
}
export function unmarkHandled(s: Session, threadId: string) {
  s.handled = s.handled.filter((x) => x.threadId !== threadId);
}

/** "2 replies sent, 3 done, 1 snoozed" for the end of the queue. */
export function handledSentence(h: Handled[]): string {
  const n = (w: Handled["what"]) => h.filter((x) => x.what === w).length;
  const parts: string[] = [];
  const plural = (k: number, one: string, many: string) => `${k} ${k === 1 ? one : many}`;
  if (n("sent")) parts.push(`${plural(n("sent"), "reply", "replies")} sent`);
  if (n("answered")) parts.push(`${plural(n("answered"), "invite", "invites")} answered`);
  if (n("done")) parts.push(`${n("done")} done without a reply`);
  if (n("snoozed")) parts.push(`${n("snoozed")} snoozed`);
  if (n("let_in")) parts.push(`${plural(n("let_in"), "sender", "senders")} let in`);
  if (n("handed_off")) parts.push(`${n("handed_off")} handed off to Remail`);
  if (n("answered_remail")) parts.push(`${plural(n("answered_remail"), "question", "questions")} from Remail answered`);
  if (n("screened_out")) parts.push(`${plural(n("screened_out"), "sender", "senders")} screened out`);
  if (parts.length === 0) return "";
  if (parts.length === 1) return `${parts[0]}.`;
  return `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}.`;
}

/**
 * A first session starts on a card whose pick is a reply Remail wrote, so one card teaches both the pick and the
 * two-key send. Only this session's order moves; the server's queue is untouched. Runs once per session.
 */
export function openFirstSession(s: Session, cards: NextCard[], teach: boolean) {
  if (s.opened) return;
  s.opened = true;
  if (!teach || s.handled.length > 0) return;
  // Cards that came back from a hand-off wait at the end until the person has handed one off themselves
  //: a newcomer's second Enter must not close a thread from a hand-off they never made.
  const back = new Set(cards.filter((c) => c.handoff).map((c) => c.threadId));
  if (back.size > 0) s.order = [...s.order.filter((id) => !back.has(id)), ...s.order.filter((id) => back.has(id))];
  // A plain card, not one that came back from a hand-off the person never made.
  const sends = (c: NextCard) => c.pick !== null && c.options[c.pick]?.kind === "send";
  const first = cards.find((c) => sends(c) && !c.handoff) ?? cards.find((c) => !c.handoff) ?? null;
  if (!first) { s.at = s.order[0] ?? null; return; }
  s.order = [first.threadId, ...s.order.filter((id) => id !== first.threadId)];
  s.at = first.threadId;
}
