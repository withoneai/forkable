// The lane the inbox is showing, shared by the sidebar, the bottom bar, the
// assistant and the list itself. One small store, so nothing reads
// sessionStorage while rendering and two parts of the screen can never
// disagree about which lane is on screen.
import { useSyncExternalStore } from "react";
import { LANES, type Lane } from "@remail/core/types";

const KEY = "remail.lane";
const isLane = (v: unknown): v is Lane => typeof v === "string" && (LANES as readonly string[]).includes(v);

function readStored(): Lane {
  try { const v = sessionStorage.getItem(KEY); return isLane(v) ? v : "vip"; } catch { return "vip"; }
}

interface LaneState {
  /** The lane on screen right now. Null while a thread opened from elsewhere is still loading: nobody knows its lane yet. */
  active: Lane | null;
  /** The last lane that was on screen, for "back to the list" and for screens outside the inbox. */
  last: Lane;
}

let state: LaneState = { active: null, last: readStored() };
const listeners = new Set<() => void>();

export function setActiveLane(lane: Lane | null) {
  if (state.active === lane && (lane === null || state.last === lane)) return;
  state = { active: lane, last: lane ?? state.last };
  if (lane) { try { sessionStorage.setItem(KEY, lane); } catch { /* private mode */ } }
  listeners.forEach((l) => l());
}

export function useLaneState(): LaneState {
  return useSyncExternalStore(
    (cb) => { listeners.add(cb); return () => { listeners.delete(cb); }; },
    () => state,
    () => state,
  );
}

/** For code outside React (a click handler deciding where "back" goes). */
export const lastLane = (): Lane => state.last;

// ---- The keyboard sheet is owned by the Shell; any screen may ask for it. -------

const sheetListeners = new Set<() => void>();
export function openCheatsheet() { sheetListeners.forEach((l) => l()); }
export function onOpenCheatsheet(cb: () => void): () => void { sheetListeners.add(cb); return () => { sheetListeners.delete(cb); }; }

// ---- A closed thread is open: no lane is on screen, and the sidebar points at Filed. ----

let filedOpen = false;
const filedListeners = new Set<() => void>();
export function setFiledOpen(v: boolean) { if (filedOpen === v) return; filedOpen = v; filedListeners.forEach((l) => l()); }
export function useFiledOpen(): boolean {
  return useSyncExternalStore((cb) => { filedListeners.add(cb); return () => { filedListeners.delete(cb); }; }, () => filedOpen, () => filedOpen);
}

// ---- The phone's lane sheet is owned by the Shell; the lane title opens it too. ----

const laneSheetListeners = new Set<() => void>();
export function openLaneSheet() { laneSheetListeners.forEach((l) => l()); }
export function onOpenLaneSheet(cb: () => void): () => void { laneSheetListeners.add(cb); return () => { laneSheetListeners.delete(cb); }; }

// ---- Compose lives in the inbox; the palette may ask for it from any screen. ------

let composeWanted = false;
const composeListeners = new Set<() => void>();
export function requestCompose() { composeWanted = true; composeListeners.forEach((l) => l()); }
/** True once per request: the inbox calls this on mount and whenever a request arrives. */
export function takeComposeRequest(): boolean { const w = composeWanted; composeWanted = false; return w; }
export function onComposeRequest(cb: () => void): () => void { composeListeners.add(cb); return () => { composeListeners.delete(cb); }; }

// ---- The thread the keyboard would act on, so the palette can offer Pin, Move and Unsubscribe for it. ----

export interface InboxTarget { threadId: string; sender: string; pinned: boolean; canUnsubscribe: boolean; lane?: Lane }
let target: InboxTarget | null = null;
const targetListeners = new Set<() => void>();
export function setInboxTarget(next: InboxTarget | null) {
  if (target?.threadId === next?.threadId && target?.pinned === next?.pinned && target?.canUnsubscribe === next?.canUnsubscribe && target?.sender === next?.sender && target?.lane === next?.lane) return;
  target = next;
  targetListeners.forEach((l) => l());
}
export function useInboxTarget(): InboxTarget | null {
  return useSyncExternalStore(
    (cb) => { targetListeners.add(cb); return () => { targetListeners.delete(cb); }; },
    () => target,
    () => target,
  );
}

/** What the palette can ask the inbox to do with that thread. `move` with no lane opens the lane menu. */
export type InboxCommand = { kind: "pin" } | { kind: "move"; lane?: Lane } | { kind: "unsubscribe" } | { kind: "handoff" };
const commandListeners = new Set<(c: InboxCommand) => void>();
export function sendInboxCommand(c: InboxCommand) { commandListeners.forEach((l) => l(c)); }
export function onInboxCommand(cb: (c: InboxCommand) => void): () => void { commandListeners.add(cb); return () => { commandListeners.delete(cb); }; }
