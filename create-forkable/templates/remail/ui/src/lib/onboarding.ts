// The person's first run on the client (docs/ONBOARDING.md): what they have learned, the checklist,
// and one way to mark progress. The state lives on the server (users.onboarding) and rides in /me,
// so a reload or a second device picks up where they left off.
import { useCallback, useSyncExternalStore } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { MeResponse } from "@remail/core/api-types";
import type { OnboardingChange, OnboardingLesson, OnboardingView } from "@remail/core/onboarding";
import { api } from "./api";
import { keys } from "./queries";
import { useMailbox } from "./mailbox";

const EMPTY: OnboardingView = {
  learned: [], twoKeyOnSampleOnly: false, tipsOff: false,
  checklist: { items: [], done: 0, total: 0, hidden: true, complete: false },
};

/** Marks already sent in this tab, so a key held down or a re-render never posts the same mark twice. */
const sent = new Set<string>();

export function useOnboarding() {
  const { me } = useMailbox();
  const qc = useQueryClient();
  const view = me?.onboarding ?? EMPTY;
  const has = useCallback((k: OnboardingLesson) => view.learned.includes(k), [view.learned]);
  /** Records one change. The cached /me updates from the server's answer; a failure is quiet (progress is not worth an error). */
  const mark = useCallback((change: OnboardingChange) => {
    const id = JSON.stringify(change);
    const toggle = "tipsOff" in change || "checklistHidden" in change;
    if (!toggle && sent.has(id)) return;
    if ("learned" in change && view.learned.includes(change.learned)) return;
    if (!toggle) sent.add(id);
    // Shown at once, then the server's answer, then a fresh /me: a refetch already in flight (a live event
    // invalidates /me) could otherwise land after this and put back what it read before the mark.
    if ("learned" in change) qc.setQueryData<MeResponse>(keys.me, (old) => (old?.onboarding ? { ...old, onboarding: { ...old.onboarding, learned: [...old.onboarding.learned, change.learned] } } : old));
    if ("tipsOff" in change) qc.setQueryData<MeResponse>(keys.me, (old) => (old?.onboarding ? { ...old, onboarding: { ...old.onboarding, tipsOff: change.tipsOff } } : old));
    void api.onboardingMark(change).then((next) => {
      qc.setQueryData<MeResponse>(keys.me, (old) => (old ? { ...old, onboarding: next } : old));
      void qc.invalidateQueries({ queryKey: keys.me });
    }).catch(() => { sent.delete(id); void qc.invalidateQueries({ queryKey: keys.me }); });
  }, [qc, view.learned]);
  return { view, has, mark, ready: !!me?.onboarding };
}

/** Forgets the in-tab marks, after a reset. */
export function forgetMarks() { sent.clear(); }

// ---- Touch or keyboard -------------------------------------------------------------------
// Tips name a key on a keyboard and a tap on a touch screen. Read from the pointer, not the width:
// an iPad with a keyboard is wide and coarse, a narrow desktop window is fine.
const coarseQuery = typeof window !== "undefined" ? window.matchMedia("(pointer: coarse)") : null;
const subscribe = (cb: () => void) => { coarseQuery?.addEventListener("change", cb); return () => coarseQuery?.removeEventListener("change", cb); };
export function useCoarsePointer(): boolean {
  return useSyncExternalStore(subscribe, () => !!coarseQuery?.matches, () => false);
}
