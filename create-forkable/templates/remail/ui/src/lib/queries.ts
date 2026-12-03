import { toast } from "./toast";
import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import type {
  AllInboxResponse, ApiDraft, ApiGoal, ApiSettings, ApiVip, ComposeInput, CreateEventInput, EventPatchInput, GoalInput, InboxResponse, InboxRow, OfferTimesInput, ReviewInput, RsvpAction, SenderRule, SenderRuleInput, ThreadAction, ThreadResponse, VipInput,
} from "@remail/core/api-types";
import type { Lane } from "@remail/core/types";
import { LANES } from "@remail/core/types";
import { api } from "./api";

export const keys = {
  me: ["me"] as const,
  engines: ["engines"] as const,
  inbox: (id: string, lane: Lane) => ["mailbox", id, "inbox", lane] as const,
  inboxAll: (id: string) => ["mailbox", id, "inbox"] as const,
  /** All inboxes: one lane across every live mailbox. Not under "mailbox", so each mailbox's own invalidations also refresh it below. */
  allInbox: (lane: Lane) => ["all-inbox", lane] as const,
  /** Under the inbox prefix, so every action and live event that refreshes the lanes refreshes Next too. */
  next: (id: string) => ["mailbox", id, "inbox", "next"] as const,
  nextAll: ["all-inbox", "next"] as const,
  allInboxes: ["all-inbox"] as const,
  thread: (id: string, threadId: string) => ["mailbox", id, "thread", threadId] as const,
  threads: (id: string) => ["mailbox", id, "thread"] as const,
  goals: (id: string) => ["mailbox", id, "goals"] as const,
  vips: (id: string) => ["mailbox", id, "vips"] as const,
  brief: (id: string, date?: string) => ["mailbox", id, "brief", date ?? "today"] as const,
  access: (id: string) => ["mailbox", id, "access"] as const,
  ledger: (id: string) => ["mailbox", id, "ledger"] as const,
  settings: (id: string) => ["mailbox", id, "settings"] as const,
  suggestions: (id: string) => ["mailbox", id, "suggestions"] as const,
  palette: (id: string, q: string) => ["mailbox", id, "palette", q] as const,
  chats: (id: string) => ["mailbox", id, "chats"] as const,
  chat: (id: string, chatId: string) => ["mailbox", id, "chats", chatId] as const,
  calendar: (id: string, from: string, to: string) => ["mailbox", id, "calendar", from, to] as const,
  event: (id: string, eventId: string) => ["mailbox", id, "event", eventId] as const,
  /** Everything that left a lane: what Remail filed, what it would file. */
  closing: (id: string) => ["mailbox", id, "closing"] as const,
  filed: (id: string, since?: string) => ["mailbox", id, "closing", "filed", since ?? "today"] as const,
  filing: (id: string) => ["mailbox", id, "closing", "suggestions"] as const,
  /** Done threads of every lane. Under "inbox", so every inbox refresh refreshes it. */
  closed: (id: string) => ["mailbox", id, "inbox", "closed"] as const,
  senderRules: (id: string) => ["mailbox", id, "sender-rules"] as const,
  review: (id: string) => ["mailbox", id, "review"] as const,
  accuracy: (id: string) => ["mailbox", id, "accuracy"] as const,
  voice: (id: string) => ["mailbox", id, "voice"] as const,
};

export const useMe = () => useQuery({ queryKey: keys.me, queryFn: api.me, staleTime: 30_000 });
export const useEngines = () => useQuery({ queryKey: keys.engines, queryFn: api.engines, staleTime: 60_000 });

export const useInbox = (id: string, lane: Lane, enabled = true) =>
  useQuery({ queryKey: keys.inbox(id, lane), queryFn: () => api.inbox(id, lane), enabled, staleTime: 5_000, placeholderData: (prev) => prev });

/** Next: the threads that need you, in order. All inboxes polls, like the lanes there. */
export const useNext = (id: string, all = false, enabled = true) =>
  useQuery({
    queryKey: all ? keys.nextAll : keys.next(id),
    queryFn: () => (all ? api.nextAll() : api.next(id)),
    enabled, staleTime: 5_000, placeholderData: (prev) => prev, ...(all ? { refetchInterval: 20_000 } : {}),
  });

/** All inboxes. No live stream spans mailboxes, so it polls while open. */
export const useAllInbox = (lane: Lane, enabled = true) =>
  useQuery({ queryKey: keys.allInbox(lane), queryFn: () => api.allInbox(lane), enabled, staleTime: 5_000, refetchInterval: 20_000, placeholderData: (prev) => prev });

/** Sync every live mailbox at once, for the All inboxes refresh button. */
export function useSyncAll() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (ids: string[]) => Promise.all(ids.map((id) => api.sync(id))),
    onSettled: (_d, _e, ids) => { for (const id of ids ?? []) invalidateMailbox(qc, id); },
  });
}

export const useThread = (id: string, threadId: string | null) =>
  useQuery({ queryKey: keys.thread(id, threadId ?? ""), queryFn: () => api.thread(id, threadId!), enabled: !!threadId, staleTime: 10_000 });

export const useThreadHtml = (id: string, threadId: string | null) =>
  useQuery({ queryKey: [...keys.thread(id, threadId ?? ""), "html"] as const, queryFn: () => api.threadHtml(id, threadId!), enabled: !!threadId, staleTime: 5 * 60_000 });

export const useGoals = (id: string) => useQuery({ queryKey: keys.goals(id), queryFn: () => api.goals(id) });
export const useVips = (id: string) => useQuery({ queryKey: keys.vips(id), queryFn: () => api.vips(id) });
export const useBrief = (id: string, date?: string) => useQuery({ queryKey: keys.brief(id, date), queryFn: () => api.brief(id, date), staleTime: 60_000 });
export const useAccess = (id: string) => useQuery({ queryKey: keys.access(id), queryFn: () => api.access(id), staleTime: 5_000 });
/**
 * What the sign-in really allows, for the few places that must say so before a click fails. Everything is
 * allowed unless the server read the live access (`scopesFrom: "grant"`) and found an action missing.
 */
export function useAllowed(id: string, enabled = true): { send: boolean; attachments: boolean; archive: boolean } {
  const grant = useQuery({ queryKey: keys.access(id), queryFn: () => api.access(id), enabled, staleTime: 60_000 }).data?.grant;
  const missing = (...names: string[]) => grant?.scopesFrom === "grant" && grant.scopes.some((s) => names.includes(s.action) && !s.granted);
  return {
    send: !missing("gmail.send-email", "outlook.send-draft", "outlook.create-message"),
    attachments: !missing("gmail.get-attachment", "outlook.get-attachment"),
    // Without it, Done and filing close a thread in Remail only.
    archive: !missing("gmail.modify-thread-labels", "outlook.move-message"),
  };
}

export const useSettings = (id: string) => useQuery({ queryKey: keys.settings(id), queryFn: () => api.settings(id) });
export const useSuggestions = (id: string) => useQuery({ queryKey: keys.suggestions(id), queryFn: () => api.onboardingSuggestions(id) });
export const useCompose = (id: string) => useMutation({ mutationFn: (input: ComposeInput) => api.compose(id, input) });
export const useComposeSend = (id: string) => useMutation({ mutationFn: (input: ComposeInput) => api.composeSend(id, input) });
/** Write today's brief again (the plain query only re-reads the stored copy). */
export function useBriefRefresh(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.brief(id, undefined, true),
    onSuccess: (b) => { qc.setQueryData(keys.brief(id), b); },
  });
}
export const usePalette = (id: string, q: string, enabled = true) =>
  useQuery({ queryKey: keys.palette(id, q), queryFn: () => api.palette(id, q), enabled, staleTime: 10_000, placeholderData: (prev) => prev });

/** Remove a row from every cached lane and keep counts in step. */
function removeRowEverywhere(qc: QueryClient, id: string, threadId: string) {
  for (const lane of LANES) {
    qc.setQueryData<InboxResponse>(keys.inbox(id, lane), (old) => {
      if (!old) return old;
      const had = old.rows.some((r) => r.threadId === threadId);
      if (!had) return old;
      return {
        ...old,
        rows: old.rows.filter((r) => r.threadId !== threadId),
        counts: { ...old.counts, [lane]: Math.max(0, old.counts[lane] - 1) },
      };
    });
  }
}

function removeRowFromAll(qc: QueryClient, threadId: string) {
  for (const lane of LANES) {
    qc.setQueryData<AllInboxResponse>(keys.allInbox(lane), (old) => {
      if (!old || !old.rows.some((r) => r.threadId === threadId)) return old;
      return { ...old, rows: old.rows.filter((r) => r.threadId !== threadId), counts: { ...old.counts, [lane]: Math.max(0, old.counts[lane] - 1) } };
    });
  }
}

function patchRowEverywhere(qc: QueryClient, id: string, threadId: string, patch: Partial<InboxRow>) {
  for (const lane of LANES) {
    qc.setQueryData<InboxResponse>(keys.inbox(id, lane), (old) => {
      if (!old) return old;
      if (!old.rows.some((r) => r.threadId === threadId)) return old;
      return { ...old, rows: old.rows.map((r) => (r.threadId === threadId ? { ...r, ...patch } : r)) };
    });
    qc.setQueryData<AllInboxResponse>(keys.allInbox(lane), (old) => {
      if (!old || !old.rows.some((r) => r.threadId === threadId)) return old;
      return { ...old, rows: old.rows.map((r) => (r.threadId === threadId ? { ...r, ...patch } : r)) };
    });
  }
  qc.setQueryData<ThreadResponse>(keys.thread(id, threadId), (old) => (old ? { ...old, state: { ...old.state, ...patch } } : old));
}

export function invalidateMailbox(qc: QueryClient, id: string) {
  qc.invalidateQueries({ queryKey: keys.inboxAll(id) });
  qc.invalidateQueries({ queryKey: keys.closing(id) });
  qc.invalidateQueries({ queryKey: ["mailbox", id, "brief"] });
  qc.invalidateQueries({ queryKey: keys.allInboxes });
  qc.invalidateQueries({ queryKey: keys.threads(id) });
  qc.invalidateQueries({ queryKey: keys.me });
}

/** Thread actions with optimistic cache edits. Rows leave their lane at once. */
export function useThreadAction(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ threadId, action }: { threadId: string; action: ThreadAction }) => api.threadAction(id, threadId, action),
    onMutate: async ({ threadId, action }) => {
      await qc.cancelQueries({ queryKey: keys.inboxAll(id) });
      await qc.cancelQueries({ queryKey: keys.allInboxes });
      const snapshot = LANES.map((lane) => [lane, qc.getQueryData<InboxResponse>(keys.inbox(id, lane))] as const);
      switch (action.action) {
        case "done":
        case "snooze":
        case "screen_out":
        case "let_in":
          removeRowFromAll(qc, threadId);
          break;
        case "move":
          if (action.lane !== null) removeRowFromAll(qc, threadId);
          break;
        default:
          break;
      }
      switch (action.action) {
        case "done":
        case "snooze":
        case "screen_out":
          removeRowEverywhere(qc, id, threadId);
          if (action.action === "snooze") patchRowEverywhere(qc, id, threadId, { snoozedUntil: action.until });
          break;
        case "let_in":
          removeRowEverywhere(qc, id, threadId);
          break;
        case "reply_later":
          patchRowEverywhere(qc, id, threadId, { replyLater: true });
          break;
        case "add_vip":
          patchRowEverywhere(qc, id, threadId, { lane: "vip" });
          break;
        case "pin":
          patchRowEverywhere(qc, id, threadId, { pinned: true });
          break;
        case "unpin":
          patchRowEverywhere(qc, id, threadId, { pinned: false });
          break;
        case "move":
          // Handing a thread back to the rules may leave it where it is, so the row stays until the server says.
          if (action.lane !== null) removeRowEverywhere(qc, id, threadId);
          break;
        default:
          break;
      }
      return { snapshot };
    },
    onError: (_e, _v, ctx) => {
      ctx?.snapshot.forEach(([lane, data]) => { if (data) qc.setQueryData(keys.inbox(id, lane), data); });
    },
    onSettled: (_d, _e, vars) => {
      qc.invalidateQueries({ queryKey: keys.inboxAll(id) });
      qc.invalidateQueries({ queryKey: keys.allInboxes });
      qc.invalidateQueries({ queryKey: keys.thread(id, vars.threadId) });
      qc.invalidateQueries({ queryKey: keys.me });
      qc.invalidateQueries({ queryKey: keys.closing(id) });
      qc.invalidateQueries({ queryKey: ["mailbox", id, "brief"] });
      // A move or an undo can make a sender rule ("Always"), and an unsubscribe screens the sender out.
      if (vars.action.action === "move" || vars.action.action === "undo" || vars.action.action === "unsubscribe") qc.invalidateQueries({ queryKey: keys.senderRules(id) });
      if (vars.action.action === "add_vip" || vars.action.action === "let_in" || vars.action.action === "screen_out") {
        qc.invalidateQueries({ queryKey: keys.vips(id) });
      }
    },
  });
}

function setThreadDraft(qc: QueryClient, id: string, threadId: string, draft: ApiDraft | null) {
  qc.setQueryData<ThreadResponse>(keys.thread(id, threadId), (old) => (old ? { ...old, draft } : old));
  patchRowEverywhere(qc, id, threadId, { hasDraft: !!draft && draft.status !== "sent" && draft.status !== "discarded" });
  // Next shows the draft on its card.
  qc.invalidateQueries({ queryKey: keys.next(id) });
  qc.invalidateQueries({ queryKey: keys.nextAll });
}

export function useDraftMutations(id: string, threadId: string) {
  const qc = useQueryClient();
  const write = useMutation({
    mutationFn: (instructions?: string) => api.writeDraft(id, threadId, instructions),
    onSuccess: (d) => setThreadDraft(qc, id, threadId, d),
  });
  const update = useMutation({
    mutationFn: ({ draftId, body }: { draftId: string; body: string }) => api.updateDraft(id, draftId, body),
    onMutate: ({ body }) => {
      qc.setQueryData<ThreadResponse>(keys.thread(id, threadId), (old) =>
        old?.draft ? { ...old, draft: { ...old.draft, body, status: "edited" } } : old);
    },
    onSuccess: (d) => setThreadDraft(qc, id, threadId, d),
  });
  const save = useMutation({
    mutationFn: (draftId: string) => api.saveDraft(id, draftId),
    onSuccess: (d) => { setThreadDraft(qc, id, threadId, d); qc.invalidateQueries({ queryKey: keys.access(id) }); },
  });
  const send = useMutation({
    mutationFn: (draftId: string) => api.sendDraft(id, draftId),
    onSuccess: (d) => {
      setThreadDraft(qc, id, threadId, d);
      removeRowEverywhere(qc, id, threadId);
      qc.invalidateQueries({ queryKey: keys.inboxAll(id) });
      qc.invalidateQueries({ queryKey: keys.access(id) });
      qc.invalidateQueries({ queryKey: keys.me });
    },
  });
  const discard = useMutation({
    mutationFn: (draftId: string) => api.discardDraft(id, draftId),
    onMutate: () => setThreadDraft(qc, id, threadId, null),
    onError: (e) => {
      qc.invalidateQueries({ queryKey: keys.thread(id, threadId) });
      toast({ title: "Draft not discarded", detail: e.message, tone: "destructive" });
    },
  });
  /** The recipients the person changed on a reply. */
  const recipients = useMutation({
    mutationFn: ({ draftId, to, cc, bcc }: { draftId: string; to?: string[]; cc?: string[]; bcc?: string[] }) => api.updateDraftRecipients(id, draftId, { to, cc, bcc }),
    onSuccess: (d) => setThreadDraft(qc, id, threadId, d),
  });
  /** Two ways to answer: show the other answer. Never writes to the mailbox. */
  const choose = useMutation({
    mutationFn: ({ draftId, option }: { draftId: string; option: number }) => api.chooseDraft(id, draftId, option),
    onSuccess: (r) => { setThreadDraft(qc, id, threadId, r.draft); qc.invalidateQueries({ queryKey: keys.next(id) }); qc.invalidateQueries({ queryKey: keys.nextAll }); },
  });
  return { write, update, save, send, discard, choose, recipients };
}

export function useGoalMutations(id: string) {
  const qc = useQueryClient();
  const refresh = () => {
    qc.invalidateQueries({ queryKey: keys.goals(id) });
    qc.invalidateQueries({ queryKey: keys.inboxAll(id) });
    qc.invalidateQueries({ queryKey: keys.me });
  };
  const create = useMutation({ mutationFn: (input: GoalInput) => api.createGoal(id, input), onSuccess: refresh });
  const update = useMutation({
    mutationFn: ({ goalId, patch }: { goalId: string; patch: Partial<GoalInput> }) => api.updateGoal(id, goalId, patch),
    onMutate: ({ goalId, patch }) => {
      qc.setQueryData<ApiGoal[]>(keys.goals(id), (old) => old?.map((g) => (g.id === goalId ? { ...g, ...patch } : g)));
    },
    onSettled: refresh,
  });
  const remove = useMutation({
    mutationFn: (goalId: string) => api.deleteGoal(id, goalId),
    onMutate: (goalId) => { qc.setQueryData<ApiGoal[]>(keys.goals(id), (old) => old?.filter((g) => g.id !== goalId)); },
    onSettled: refresh,
  });
  // Your goal order. The list moves at once; the lanes re-sort when the server answers.
  const reorder = useMutation({
    mutationFn: (ids: string[]) => api.reorderGoals(id, ids),
    onMutate: (ids) => {
      qc.setQueryData<ApiGoal[]>(keys.goals(id), (old) => {
        if (!old) return old;
        const at = new Map(ids.map((g, i) => [g, i]));
        return [...old].sort((a, b) => (at.get(a.id) ?? 0) - (at.get(b.id) ?? 0)).map((g, i) => ({ ...g, position: i }));
      });
    },
    onSettled: () => { refresh(); qc.invalidateQueries({ queryKey: keys.allInboxes }); qc.invalidateQueries({ queryKey: ["mailbox", id, "brief"] }); },
  });
  return { create, update, remove, reorder };
}

export function useVipMutations(id: string) {
  const qc = useQueryClient();
  const refresh = () => {
    qc.invalidateQueries({ queryKey: keys.vips(id) });
    qc.invalidateQueries({ queryKey: keys.inboxAll(id) });
    qc.invalidateQueries({ queryKey: keys.me });
  };
  const create = useMutation({ mutationFn: (input: VipInput) => api.createVip(id, input), onSuccess: refresh });
  const update = useMutation({
    mutationFn: ({ vipId, patch }: { vipId: string; patch: Partial<VipInput> }) => api.updateVip(id, vipId, patch),
    onMutate: ({ vipId, patch }) => {
      qc.setQueryData<ApiVip[]>(keys.vips(id), (old) => old?.map((v) => (v.id === vipId ? { ...v, ...patch } as ApiVip : v)));
    },
    onSettled: refresh,
  });
  const remove = useMutation({
    mutationFn: (vipId: string) => api.deleteVip(id, vipId),
    onMutate: (vipId) => { qc.setQueryData<ApiVip[]>(keys.vips(id), (old) => old?.filter((v) => v.id !== vipId)); },
    onSettled: refresh,
  });
  const suggest = useMutation({ mutationFn: () => api.suggestVips(id) });
  return { create, update, remove, suggest };
}

export function useSettingsMutation(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (patch: Partial<ApiSettings>) => api.updateSettings(id, patch),
    onMutate: (patch) => {
      qc.setQueryData<ApiSettings>(keys.settings(id), (old) => (old ? { ...old, ...patch } : old));
    },
    onSuccess: (s, patch) => {
      qc.setQueryData(keys.settings(id), s);
      qc.invalidateQueries({ queryKey: keys.engines });
      qc.invalidateQueries({ queryKey: keys.me });
      if (patch.mailCategories) qc.invalidateQueries({ queryKey: keys.inboxAll(id) });
    },
    onError: (e) => {
      qc.invalidateQueries({ queryKey: keys.settings(id) });
      toast({ title: "Setting not saved", detail: e.message, tone: "destructive" });
    },
  });
}

export function useReceiptDemo(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.receiptDemo(id),
    onSuccess: () => { qc.invalidateQueries({ queryKey: keys.access(id) }); qc.invalidateQueries({ queryKey: keys.ledger(id) }); },
  });
}

export function useCalendarReceiptDemo(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.calendarReceiptDemo(id),
    onSuccess: () => { qc.invalidateQueries({ queryKey: keys.access(id) }); qc.invalidateQueries({ queryKey: keys.ledger(id) }); },
  });
}

// ---- Calendar -------------------------------------------------------------------

export const useCalendar = (id: string, from: string, to: string) =>
  useQuery({ queryKey: keys.calendar(id, from, to), queryFn: () => api.calendar(id, from, to), staleTime: 30_000, placeholderData: (prev) => prev });

/** Meeting-link providers the grant has, and the default. */
export const useConferencing = (id: string, enabled = true) =>
  useQuery({ queryKey: ["mailbox", id, "conferencing"] as const, queryFn: () => api.conferencing(id), enabled, staleTime: 60_000 });

/** People to invite, ranked by the server from mail and recent events. Empty query = most frequent. */
export const useContacts = (id: string, q: string, enabled = true) =>
  useQuery({ queryKey: ["mailbox", id, "contacts", q] as const, queryFn: () => api.contacts(id, q), enabled, staleTime: 60_000, placeholderData: (prev) => prev });

export const useEvent = (id: string, eventId: string | null) =>
  useQuery({ queryKey: keys.event(id, eventId ?? ""), queryFn: () => api.event(id, eventId!), enabled: !!eventId, staleTime: 15_000 });

export const useEventPrep = (id: string, eventId: string | null) =>
  useQuery({ queryKey: [...keys.event(id, eventId ?? ""), "prep"] as const, queryFn: () => api.eventPrep(id, eventId!), enabled: !!eventId, staleTime: 10 * 60_000, retry: 0 });

export function usePatchEvent(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ eventId, input }: { eventId: string; input: EventPatchInput }) => api.patchEvent(id, eventId, input),
    onSuccess: (event) => {
      qc.setQueryData(keys.event(id, event.id), (prev: { event: unknown } | undefined) => (prev ? { ...prev, event } : prev));
      qc.invalidateQueries({ queryKey: ["mailbox", id, "calendar"] });
      qc.invalidateQueries({ queryKey: keys.event(id, event.id) });
      qc.invalidateQueries({ queryKey: keys.brief(id) });
    },
  });
}

export function useRsvp(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ eventId, action }: { eventId: string; action: RsvpAction }) => api.rsvp(id, eventId, action),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["mailbox", id, "calendar"] });
      qc.invalidateQueries({ queryKey: ["mailbox", id, "event"] });
      qc.invalidateQueries({ queryKey: keys.threads(id) });
      qc.invalidateQueries({ queryKey: keys.inboxAll(id) });
      qc.invalidateQueries({ queryKey: keys.brief(id) });
    },
  });
}

export function useOfferTimes(id: string) {
  return useMutation({ mutationFn: ({ threadId, input }: { threadId: string; input: OfferTimesInput }) => api.offerTimes(id, threadId, input) });
}

export function useCreateEvent(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: CreateEventInput) => api.createEvent(id, input),
    onSuccess: (_r, vars) => {
      qc.invalidateQueries({ queryKey: ["mailbox", id, "calendar"] });
      qc.invalidateQueries({ queryKey: keys.brief(id) });
      if (vars.fromThreadId) qc.invalidateQueries({ queryKey: keys.thread(id, vars.fromThreadId) });
    },
  });
}

export function useProposeTime(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ threadId, slots }: { threadId: string; slots: { start: string; end: string }[] }) => api.proposeTime(id, threadId, slots),
    onSuccess: (_r, { threadId }) => qc.invalidateQueries({ queryKey: keys.thread(id, threadId) }),
  });
}

export function useUpdateCalendar(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ calendarId, patch }: { calendarId: string; patch: import("@remail/core/api-types").CalendarPatchInput }) => api.updateCalendar(id, calendarId, patch),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["mailbox", id, "calendar"] }),
  });
}

// ---- Closing the loop: filing, clearing a lane, sender rules --------------------

/** What Remail would file right now. Empty unless the mailbox is on Suggest. */
export const useFilingSuggestions = (id: string, enabled = true) =>
  useQuery({ queryKey: keys.filing(id), queryFn: () => api.filingSuggestions(id), enabled, staleTime: 5_000 });

/** What was filed (by Remail, or from its suggestions) since `since`, newest first. */
export const useFiled = (id: string, since?: string, enabled = true) =>
  useQuery({ queryKey: keys.filed(id, since), queryFn: () => api.filed(id, since), enabled, staleTime: 5_000, placeholderData: (prev) => prev });

/** Every done thread, whoever closed it: the lanes read with their done rows, newest closed first. */
export const useClosed = (id: string, enabled = true) =>
  useQuery({
    queryKey: keys.closed(id),
    enabled,
    staleTime: 5_000,
    queryFn: async () => {
      const lanes = await Promise.all(LANES.map((lane) => api.inbox(id, lane, true)));
      const seen = new Set<string>();
      const rows = lanes.flatMap((l) => l.rows).filter((r) => r.done && !seen.has(r.threadId) && seen.add(r.threadId));
      return rows.sort((a, b) => (b.doneAt ?? "").localeCompare(a.doneAt ?? ""));
    },
  });

const FILE_BATCH = 25;

/** Filing and clearing act on many threads at once. Every one answers with the ids it changed, for Undo. */
export function useClosingMutations(id: string) {
  const qc = useQueryClient();
  const refresh = () => invalidateMailbox(qc, id);
  const dropRows = (ids: string[]) => { for (const t of ids) { removeRowEverywhere(qc, id, t); removeRowFromAll(qc, t); } };
  const file = useMutation({
    // The server files at most 25 a call, so a long list goes in turns. The answer is what was really filed.
    mutationFn: async (threadIds: string[]) => {
      const filed: string[] = [];
      for (let i = 0; i < threadIds.length; i += FILE_BATCH) filed.push(...(await api.fileSuggestions(id, threadIds.slice(i, i + FILE_BATCH))).threadIds);
      return { threadIds: filed };
    },
    onSuccess: (r) => dropRows(r.threadIds),
    onSettled: refresh,
  });
  const undoFiled = useMutation({
    mutationFn: (input: { threadIds?: string[]; since?: string; always?: boolean }) => api.undoFiled(id, input),
    onSettled: (_d, _e, input) => { refresh(); if (input.always) qc.invalidateQueries({ queryKey: keys.senderRules(id) }); },
  });
  const clearLane = useMutation({
    mutationFn: ({ lane, threadIds }: { lane: Lane; threadIds: string[] }) => api.clearLane(id, lane, threadIds),
    onSuccess: (r) => dropRows(r.threadIds),
    onSettled: refresh,
  });
  const undoThreads = useMutation({ mutationFn: (threadIds: string[]) => api.undoThreads(id, threadIds), onSettled: refresh });
  return { file, undoFiled, clearLane, undoThreads };
}

/** Every standing rule for a sender: "always in a lane" and "never file", newest first. */
export const useSenderRules = (id: string) => useQuery({ queryKey: keys.senderRules(id), queryFn: () => api.senderRules(id) });

export function useSenderRuleMutations(id: string) {
  const qc = useQueryClient();
  const refresh = () => { qc.invalidateQueries({ queryKey: keys.senderRules(id) }); invalidateMailbox(qc, id); };
  const set = useMutation({ mutationFn: ({ email, input }: { email: string; input: SenderRuleInput }) => api.setSenderRule(id, email, input), onSettled: refresh });
  const remove = useMutation({ mutationFn: ({ email, kind }: { email: string; kind: SenderRule["kind"] }) => api.removeSenderRule(id, email, kind), onSettled: refresh });
  return { set, remove };
}

// ---- Unsubscribe ----------------------------------------------------------------

/** One call that says what was done. The thread and the lanes are refreshed, since the sender is screened out and the thread closed. */
export function useUnsubscribe(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (threadId: string) => api.unsubscribe(id, threadId),
    onSettled: (_d, _e, threadId) => {
      invalidateMailbox(qc, id);
      qc.invalidateQueries({ queryKey: keys.thread(id, threadId) });
      qc.invalidateQueries({ queryKey: keys.senderRules(id) });
      qc.invalidateQueries({ queryKey: keys.access(id) });
    },
  });
}

// ---- Check Remail's work ----------------------------------------------------------

/** The threads waiting for a check. Read fresh whenever a screen opens, and never behind the reader's back while they answer. */
export const useReview = (id: string, enabled = true) =>
  useQuery({ queryKey: keys.review(id), queryFn: () => api.review(id), enabled, staleTime: 0, refetchOnMount: "always", refetchOnWindowFocus: false });
export const useAccuracy = (id: string) => useQuery({ queryKey: keys.accuracy(id), queryFn: () => api.accuracy(id), staleTime: 5_000 });
/** The safety tests' saved results, or `{ results: null }` when none exist. Read rarely: they change only when someone runs the tests. */
export const useInjections = (id: string) => useQuery({ queryKey: [...keys.accuracy(id), "injections"] as const, queryFn: () => api.injections(id), staleTime: 300_000 });

/** One answer: agree, or the right lane. A correction moves the thread, so the lanes refresh. */
export function useReviewSubmit(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: ReviewInput) => api.submitReview(id, input),
    onSuccess: (r, input) => {
      qc.setQueryData(keys.accuracy(id), r.accuracy);
      if (input.verdict === "wrong") { invalidateMailbox(qc, id); qc.invalidateQueries({ queryKey: keys.thread(id, input.threadId) }); }
    },
  });
}

// ---- Your voice -----------------------------------------------------------------

export const useVoice = (id: string) => useQuery({ queryKey: keys.voice(id), queryFn: () => api.voice(id) });

export function useVoiceMutations(id: string) {
  const qc = useQueryClient();
  const keep = (v: import("@remail/core/api-types").VoiceResponse) => qc.setQueryData(keys.voice(id), v);
  const save = useMutation({ mutationFn: (lines: string[]) => api.saveVoice(id, lines), onSuccess: keep });
  const relearn = useMutation({ mutationFn: () => api.relearnVoice(id), onSuccess: keep });
  return { save, relearn };
}

export function useAsk(id: string) {
  return useMutation({ mutationFn: (q: string) => api.ask(id, q) });
}

export function useSync(id: string) {
  const qc = useQueryClient();
  return useMutation({ mutationFn: () => api.sync(id), onSettled: () => invalidateMailbox(qc, id) });
}

// ---- Inbox assistant chat -----------------------------------------------------

export const useChats = (id: string) => useQuery({ queryKey: keys.chats(id), queryFn: () => api.chats(id), staleTime: 10_000 });
export const useChat = (id: string, chatId: string | null) =>
  useQuery({ queryKey: keys.chat(id, chatId ?? ""), queryFn: () => api.chat(id, chatId!), enabled: !!chatId, staleTime: 2_000 });

export function useCreateChat(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (title?: string) => api.createChat(id, title),
    onSuccess: () => qc.invalidateQueries({ queryKey: keys.chats(id) }),
  });
}

export function useDeleteChat(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (chatId: string) => api.deleteChat(id, chatId),
    onSuccess: () => qc.invalidateQueries({ queryKey: keys.chats(id) }),
  });
}

/** A "Use this draft" proposal: writes the assistant's drafted text into the thread's reply box. Creates the draft row first when the thread has none yet; never sends. */
export function useApplyDraftProposal(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ threadId, body }: { threadId: string; body: string }) => {
      const thread = await api.thread(id, threadId);
      const open = thread.draft && thread.draft.status !== "sent" && thread.draft.status !== "discarded" ? thread.draft : null;
      const draft = open ? await api.updateDraft(id, open.id, body) : await api.updateDraft(id, (await api.writeDraft(id, threadId)).id, body);
      return { draft, subject: thread.thread.subject };
    },
    onSuccess: (_r, { threadId }) => {
      qc.invalidateQueries({ queryKey: keys.thread(id, threadId) });
      qc.invalidateQueries({ queryKey: keys.inboxAll(id) });
    },
  });
}
