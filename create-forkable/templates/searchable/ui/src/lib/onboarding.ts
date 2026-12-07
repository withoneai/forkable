// Getting started (audit B onboarding): five things that make Searchable stick, ticked by
// what the person actually does, kept in this browser per account. No server state.
import { useSyncExternalStore } from "react";

export type Step = "cross" | "person" | "ask" | "agent" | "more";
export const STEPS: Step[] = ["cross", "person", "ask", "agent", "more"];

interface State { done: Step[]; dismissed: boolean; baseline: number | null }
const subs = new Set<() => void>();
let uid = "anon";
const key = () => `search.onboarding.${uid}`;
const empty: State = { done: [], dismissed: false, baseline: null };
let cache: { k: string; s: State } | null = null;

function read(): State {
  const k = key();
  if (cache?.k === k) return cache.s;
  let s = empty;
  try { const v = localStorage.getItem(k); if (v) s = { ...empty, ...(JSON.parse(v) as State) }; } catch { /* ignore */ }
  cache = { k, s };
  return s;
}
function write(s: State) {
  cache = { k: key(), s };
  try { localStorage.setItem(key(), JSON.stringify(s)); } catch { /* ignore */ }
  subs.forEach((f) => f());
}

/** The shell sets the account once it knows it, so each account has its own list. */
export function setOnboardingUser(id: string | null | undefined) {
  if (!id || id === uid) return;
  uid = id; cache = null; subs.forEach((f) => f());
}
export function markDone(step: Step) {
  const s = read();
  if (!s.done.includes(step)) write({ ...s, done: [...s.done, step] });
}
export function dismissOnboarding() { write({ ...read(), dismissed: true }); }
/** How many tools she had the first time the list showed, so "Add one more tool" means one more. */
export function noteBaseline(n: number) {
  const s = read();
  if (s.baseline === null) write({ ...s, baseline: n });
  else if (n > s.baseline && !s.done.includes("more")) write({ ...s, done: [...s.done, "more"] });
}
export function useOnboarding(): State {
  return useSyncExternalStore((cb) => { subs.add(cb); return () => { subs.delete(cb); }; }, read, read);
}
