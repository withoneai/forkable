// How far the first sync and sort are, in words a person would say (docs/ONBOARDING.md). Server truth
// only: the event stream's progress when it has sent one, else the inbox's own `syncing` and `judging`.
import { useEffect, useRef, useState } from "react";
import type { ApiMailbox } from "@remail/core/api-types";
import { LANES } from "@remail/core/types";
import type { MailboxLive } from "./sse";
import { useInbox } from "./queries";

export type SortState =
  | { kind: "reading" }
  | { kind: "sorting"; judged: number | null; total: number | null; left: number }
  | { kind: "sorted"; emails: number }
  | { kind: "failed"; error: string };

export function useSortState(mailbox: ApiMailbox | null, live: MailboxLive): SortState {
  const busy = useRef(true);
  // The inbox answers syncing and judging from the scheduler itself. Poll it only while work is going on.
  const inbox = useInbox(mailbox?.id ?? "", "vip", !!mailbox);
  const data = inbox.data;
  const going = !mailbox?.lastSyncAt || !!data?.syncing || (data?.judging ?? 0) > 0 || live.syncing;
  busy.current = going;
  useEffect(() => {
    if (!mailbox || !going) return;
    const t = setInterval(() => { void inbox.refetch(); }, 3000);
    return () => clearInterval(t);
  }, [mailbox, going, inbox]);

  const last = live.last;
  if (last?.type === "sync" && last.phase === "error") return { kind: "failed", error: last.error ?? "The mail provider did not answer." };
  const emails = mailbox ? LANES.reduce((n, l) => n + (data?.counts?.[l] ?? mailbox.counts[l] ?? 0), 0) : 0;
  const p = live.progress;
  if (p && p.total > 0 && p.judged < p.total) return { kind: "sorting", judged: p.judged, total: p.total, left: p.total - p.judged };
  if (data && data.judging > 0) return { kind: "sorting", judged: null, total: null, left: data.judging };
  if (!mailbox?.lastSyncAt && !data?.health.lastSyncAt) return { kind: "reading" };
  if (data?.syncing && emails === 0) return { kind: "reading" };
  return { kind: "sorted", emails };
}

/** The line itself. */
export function sortLine(s: SortState): string {
  switch (s.kind) {
    case "reading": return "Reading your mail";
    case "sorting": return s.judged !== null && s.total !== null ? `Sorting your mail · ${s.judged} of ${s.total}` : `Sorting your mail · ${s.left} to go`;
    case "sorted": return s.emails === 1 ? "Sorted · 1 email" : `Sorted · ${s.emails} emails`;
    case "failed": return "Remail could not read your mail.";
  }
}

/**
 * The words a screen reader hears: only when the state changes, and while sorting at each quarter,
 * so the line can tick on screen without a voice reading every number.
 */
export function useAnnounced(s: SortState): string {
  const [said, setSaid] = useState(() => sortLine(s));
  const quarter = s.kind === "sorting" && s.total ? Math.floor((4 * (s.judged ?? 0)) / s.total) : -1;
  useEffect(() => { setSaid(sortLine(s)); }, [s.kind, quarter]); // eslint-disable-line react-hooks/exhaustive-deps
  return said;
}
