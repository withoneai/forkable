// Hand off (docs/HANDOFF.md): the data the dialog, With Remail, the row chip and the reader card read.
// Kept in its own file so other screens can import it without touching the shared api table.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ApiHandoff, HandoffsResponse, HandoffSuggestionsResponse, StartHandoffInput } from "@remail/core/api-types";
import { request } from "./api";
import { invalidateMailbox, keys } from "./queries";

export const handoffKeys = {
  list: (id: string) => ["mailbox", id, "handoffs"] as const,
  suggestions: (id: string, threadId: string) => ["mailbox", id, "handoffs", "suggestions", threadId] as const,
};

export const handoffApi = {
  suggestions: (id: string, threadId: string) => request<HandoffSuggestionsResponse>("GET", `/mailboxes/${id}/threads/${encodeURIComponent(threadId)}/handoff/suggestions`),
  start: (id: string, threadId: string, input: StartHandoffInput) => request<ApiHandoff>("POST", `/mailboxes/${id}/threads/${encodeURIComponent(threadId)}/handoff`, input),
  list: (id: string) => request<HandoffsResponse>("GET", `/mailboxes/${id}/handoffs`),
  cancel: (id: string, handoffId: string) => request<ApiHandoff>("POST", `/mailboxes/${id}/handoffs/${handoffId}/cancel`),
  resume: (id: string, handoffId: string) => request<ApiHandoff>("POST", `/mailboxes/${id}/handoffs/${handoffId}/resume`),
  answer: (id: string, handoffId: string, text: string) => request<ApiHandoff>("POST", `/mailboxes/${id}/handoffs/${handoffId}/answer`, { text }),
  check: (id: string, handoffId: string) => request<ApiHandoff>("POST", `/mailboxes/${id}/handoffs/${handoffId}/check`),
};

/** Every live hand-off. The sidebar reads `working` for its count; the With Remail screen reads the list. */
export const useHandoffs = (id: string, enabled = true) =>
  useQuery({ queryKey: handoffKeys.list(id), queryFn: () => handoffApi.list(id), enabled, staleTime: 5_000, refetchInterval: 60_000 });

export const useHandoffSuggestions = (id: string, threadId: string | null) =>
  useQuery({ queryKey: handoffKeys.suggestions(id, threadId ?? ""), queryFn: () => handoffApi.suggestions(id, threadId!), enabled: !!threadId, staleTime: 30_000 });

/** Everything a hand-off change can move: the list, the lanes, the thread. */
export function useHandoffMutations(id: string) {
  const qc = useQueryClient();
  const refresh = (threadId?: string) => {
    qc.invalidateQueries({ queryKey: handoffKeys.list(id) });
    invalidateMailbox(qc, id);
    if (threadId) qc.invalidateQueries({ queryKey: keys.thread(id, threadId) });
  };
  const start = useMutation({
    mutationFn: (v: { threadId: string } & StartHandoffInput) => handoffApi.start(id, v.threadId, { kind: v.kind, goal: v.goal, ...(v.replace ? { replace: true } : {}) }),
    onSettled: (_d, _e, v) => refresh(v.threadId),
  });
  const cancel = useMutation({ mutationFn: (h: Pick<ApiHandoff, "id" | "threadId">) => handoffApi.cancel(id, h.id), onSettled: (_d, _e, h) => refresh(h.threadId) });
  const resume = useMutation({ mutationFn: (h: Pick<ApiHandoff, "id" | "threadId">) => handoffApi.resume(id, h.id), onSettled: (_d, _e, h) => refresh(h.threadId) });
  const answer = useMutation({ mutationFn: (v: { handoff: Pick<ApiHandoff, "id" | "threadId">; text: string }) => handoffApi.answer(id, v.handoff.id, v.text), onSettled: (_d, _e, v) => refresh(v.handoff.threadId) });
  const check = useMutation({ mutationFn: (h: Pick<ApiHandoff, "id" | "threadId">) => handoffApi.check(id, h.id), onSettled: (_d, _e, h) => refresh(h.threadId) });
  return { start, cancel, resume, answer, check };
}

/** "in 2 days", "in 3 hours", "soon": when Remail looks again. */
export function fmtNextCheck(iso: string | null, now = Date.now()): string {
  if (!iso) return "";
  const ms = new Date(iso).getTime() - now;
  if (ms <= 90_000) return "soon";
  const min = Math.round(ms / 60_000);
  if (min < 60) return `in ${min} min`;
  const h = Math.round(min / 60);
  if (h < 36) return `in ${h} ${h === 1 ? "hour" : "hours"}`;
  const d = Math.round(h / 24);
  return `in ${d} ${d === 1 ? "day" : "days"}`;
}
