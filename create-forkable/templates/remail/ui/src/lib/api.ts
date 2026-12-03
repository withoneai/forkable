// Typed fetch wrapper over docs/CONTRACT.md "Server API".
import type {
  ChooseDraftResponse, NextResponse,
  AccessResponse, AllInboxResponse, ApiCalendar, ApiChat, ApiChatMessage, ApiDraft, ApiEvent, ApiGoal, ApiMailbox, ApiSettings, ApiVip, AskResponse, BriefResponse,
  CalendarPatchInput, CalendarResponse, ComposeInput, ComposeResponse, ConferencingResponse, ContactsResponse, EventPatchInput, CreateEventInput, CreateEventResponse, EnginesResponse, EventResponse, FreeBusyResponse, GoalInput, InboxResponse,
  AccuracyResponse, BriefEmailResponse, ComposeSendResponse, FiledResponse, FilingSuggestionsResponse, ReviewInput, ReviewResponse, ReviewResult, SenderRule, SenderRuleInput, SenderRulesResponse,
  ThreadIdsInput, ThreadIdsResponse, UnsubscribeResponse, VoiceResponse,
  InboxRow, LedgerRow, MeetingPrep, MeResponse, OfferTimesInput, OfferTimesResponse, OnboardingSuggestions,
  PaletteResponse, ProposeTimeResponse, RsvpAction, SyncResponse, ThreadAction, ThreadHtmlResponse, ThreadResponse, VipInput, VipSuggestion,
} from "@remail/core/api-types";
import type { ConnectFieldName, ConnectSetupInput, ConnectSetupResponse } from "@remail/core/connect-setup";
import type { Lane } from "@remail/core/types";
import type { OnboardingChange, OnboardingView } from "@remail/core/onboarding";

export const API_BASE = "/api/v1";

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  /** The whole error body, for routes that say more (per-field messages). */
  readonly data: unknown;
  constructor(status: number, code: string, message: string, data: unknown = null) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.data = data;
  }
}

export async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, {
    method,
    headers: body === undefined ? {} : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
    credentials: "same-origin",
  });
  if (res.status === 204) return undefined as T;
  const text = await res.text();
  let data: unknown = null;
  if (text) {
    try { data = JSON.parse(text); } catch { data = null; }
  }
  if (!res.ok) {
    const err = (data as { error?: { code?: string; message?: string } } | null)?.error;
    throw new ApiError(res.status, err?.code ?? `http_${res.status}`, err?.message ?? res.statusText ?? "Request failed", data);
  }
  return data as T;
}

const q = (params: Record<string, string | number | boolean | undefined>) => {
  const s = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== "") s.set(k, String(v));
  const out = s.toString();
  return out ? `?${out}` : "";
};

export const api = {
  health: () => fetch("/api/health").then((r) => r.json() as Promise<{ ok: boolean; version: string }>),
  me: () => request<MeResponse>("GET", "/me"),
  signout: () => request<void>("POST", "/signout"),
  disconnect: () => request<void>("POST", "/connect/disconnect"),

  connectSetup: () => request<ConnectSetupResponse>("GET", "/setup/connect"),
  saveConnectSetup: (input: ConnectSetupInput) => request<ConnectSetupResponse>("POST", "/setup/connect", input),
  removeConnectSetup: (name: ConnectFieldName) => request<ConnectSetupResponse>("DELETE", `/setup/connect/${name}`),
  createConnectApp: () => request<ConnectSetupResponse>("POST", "/setup/connect/create"),
  cancelConnectApp: () => request<ConnectSetupResponse>("DELETE", "/setup/connect/create"),

  createSampleMailbox: () => request<ApiMailbox>("POST", "/mailboxes/sample"),

  inbox: (id: string, lane: Lane, includeDone = false) =>
    request<InboxResponse>("GET", `/mailboxes/${id}/inbox${q({ lane, includeDone: includeDone ? 1 : 0 })}`),
  allInbox: (lane: Lane) => request<AllInboxResponse>("GET", `/inbox/all${q({ lane })}`),
  thread: (id: string, threadId: string) => request<ThreadResponse>("GET", `/mailboxes/${id}/threads/${threadId}`),
  threadHtml: (id: string, threadId: string) => request<ThreadHtmlResponse>("GET", `/mailboxes/${id}/threads/${threadId}/html`),
  threadAction: (id: string, threadId: string, action: ThreadAction) =>
    request<InboxRow>("POST", `/mailboxes/${id}/threads/${threadId}/actions`, action),
  writeDraft: (id: string, threadId: string, instructions?: string) =>
    request<ApiDraft>("POST", `/mailboxes/${id}/threads/${threadId}/draft`, instructions ? { instructions } : {}),
  updateDraft: (id: string, draftId: string, body: string) => request<ApiDraft>("PUT", `/mailboxes/${id}/drafts/${draftId}`, { body }),
  /** The recipients the person changed on a reply (To, Cc, Bcc). The body saves through `updateDraft`. */
  updateDraftRecipients: (id: string, draftId: string, r: { to?: string[]; cc?: string[]; bcc?: string[] }) => request<ApiDraft>("PUT", `/mailboxes/${id}/drafts/${draftId}`, r),
  saveDraft: (id: string, draftId: string) => request<ApiDraft>("POST", `/mailboxes/${id}/drafts/${draftId}/save`),
  sendDraft: (id: string, draftId: string) => request<ApiDraft>("POST", `/mailboxes/${id}/drafts/${draftId}/send`),
  chooseDraft: (id: string, draftId: string, option: number) => request<ChooseDraftResponse>("POST", `/mailboxes/${id}/drafts/${draftId}/choose`, { option }),
  next: (id: string) => request<NextResponse>("GET", `/mailboxes/${id}/next`),
  nextAll: () => request<NextResponse>("GET", "/next/all"),
  discardDraft: (id: string, draftId: string) => request<void>("POST", `/mailboxes/${id}/drafts/${draftId}/discard`),
  compose: (id: string, input: ComposeInput) => request<ComposeResponse>("POST", `/mailboxes/${id}/compose`, input),
  /** A new message, sent. Only ever called from the Send button in Compose. */
  composeSend: (id: string, input: ComposeInput) => request<ComposeSendResponse>("POST", `/mailboxes/${id}/compose/send`, input),
  /** Unsubscribes from the sender of the thread's latest message and says what was done: one click, a draft to send, a page to open, or nothing. */
  unsubscribe: (id: string, threadId: string) => request<UnsubscribeResponse>("POST", `/mailboxes/${id}/threads/${threadId}/unsubscribe`),

  // Closing the loop: what Remail would file, what it filed, clearing a lane, undo for many.
  filingSuggestions: (id: string) => request<FilingSuggestionsResponse>("GET", `/mailboxes/${id}/filing/suggestions`),
  /** Always names the threads: the answer is what was really filed, and can be shorter than what was sent. */
  fileSuggestions: (id: string, threadIds: string[]) => request<ThreadIdsResponse>("POST", `/mailboxes/${id}/filing/file`, { threadIds }),
  filed: (id: string, since?: string) => request<FiledResponse>("GET", `/mailboxes/${id}/filed${q({ since })}`),
  /** `always` also tells Remail never to file mail from each thread's sender again. */
  undoFiled: (id: string, input: ThreadIdsInput & { since?: string }) => request<ThreadIdsResponse>("POST", `/mailboxes/${id}/filed/undo`, input),
  /** Always names the threads: the answer is what was really cleared, and can be shorter than what was sent. */
  clearLane: (id: string, lane: Lane, threadIds: string[]) => request<ThreadIdsResponse>("POST", `/mailboxes/${id}/lanes/${lane}/done`, { threadIds }),
  undoThreads: (id: string, threadIds: string[], always = false) => request<ThreadIdsResponse>("POST", `/mailboxes/${id}/threads/undo`, always ? { threadIds, always } : { threadIds }),
  /** Every standing rule for a sender, of both kinds: "always in a lane" and "never file". */
  senderRules: (id: string) => request<SenderRulesResponse>("GET", `/mailboxes/${id}/sender-rules`),
  setSenderRule: (id: string, email: string, input: SenderRuleInput) => request<SenderRule>("PUT", `/mailboxes/${id}/sender-rules/${encodeURIComponent(email)}`, input),
  removeSenderRule: (id: string, email: string, kind: SenderRule["kind"]) => request<void>("DELETE", `/mailboxes/${id}/sender-rules/${encodeURIComponent(email)}${q({ kind })}`),

  // Check Remail's work.
  review: (id: string) => request<ReviewResponse>("GET", `/mailboxes/${id}/review`),
  submitReview: (id: string, input: ReviewInput) => request<ReviewResult>("POST", `/mailboxes/${id}/review`, input),
  accuracy: (id: string) => request<AccuracyResponse>("GET", `/mailboxes/${id}/accuracy`),
  /** The recorded safety tests. `results` is null until they have been run and saved. */
  injections: (id: string) => request<import("@remail/core/api-types").InjectionsResponse>("GET", `/mailboxes/${id}/accuracy/injections`),

  voice: (id: string) => request<VoiceResponse>("GET", `/mailboxes/${id}/voice`),
  saveVoice: (id: string, lines: string[]) => request<VoiceResponse>("PUT", `/mailboxes/${id}/voice`, { lines }),
  relearnVoice: (id: string) => request<VoiceResponse>("POST", `/mailboxes/${id}/voice/relearn`),
  emailBrief: (id: string) => request<BriefEmailResponse>("POST", `/mailboxes/${id}/brief/email`, {}),

  goals: (id: string) => request<ApiGoal[]>("GET", `/mailboxes/${id}/goals`),
  createGoal: (id: string, input: GoalInput) => request<ApiGoal>("POST", `/mailboxes/${id}/goals`, input),
  updateGoal: (id: string, goalId: string, input: Partial<GoalInput>) => request<ApiGoal>("PUT", `/mailboxes/${id}/goals/${goalId}`, input),
  deleteGoal: (id: string, goalId: string) => request<void>("DELETE", `/mailboxes/${id}/goals/${goalId}`),
  /** Your goal order, the whole list: first is most important. */
  reorderGoals: (id: string, ids: string[]) => request<ApiGoal[]>("PUT", `/mailboxes/${id}/goals/order`, { ids }),

  vips: (id: string) => request<ApiVip[]>("GET", `/mailboxes/${id}/vips`),
  createVip: (id: string, input: VipInput) => request<ApiVip>("POST", `/mailboxes/${id}/vips`, input),
  updateVip: (id: string, vipId: string, input: Partial<VipInput>) => request<ApiVip>("PUT", `/mailboxes/${id}/vips/${vipId}`, input),
  deleteVip: (id: string, vipId: string) => request<void>("DELETE", `/mailboxes/${id}/vips/${vipId}`),
  suggestVips: (id: string) => request<VipSuggestion[]>("POST", `/mailboxes/${id}/vips/suggest`),

  onboardingSuggestions: (id: string) => request<OnboardingSuggestions>("GET", `/mailboxes/${id}/onboarding/suggestions`),
  /** The setup screen's Start (or Skip, with nothing in it): VIPs, goals in the order ticked, the browser's time zone. docs/ONBOARDING.md. */
  onboardingSetup: (id: string, input: { vips: { name: string; email: string }[]; goals: { title: string; detail: string }[]; timezone?: string }) =>
    request<{ vips: number; goals: number }>("POST", `/mailboxes/${id}/onboarding/setup`, input),
  /** One mark on the person's first run: a tip learned, a checklist item done, tips or the checklist off. */
  onboardingMark: (change: OnboardingChange) => request<OnboardingView>("POST", "/onboarding", change),
  onboardingReset: (id: string) => request<OnboardingView>("POST", `/mailboxes/${id}/onboarding/reset`),
  /** `refresh` writes today's brief again instead of returning the stored copy. */
  brief: (id: string, date?: string, refresh = false) => request<BriefResponse>("GET", `/mailboxes/${id}/brief${q({ date, refresh: refresh ? 1 : undefined })}`),
  ask: (id: string, question: string) => request<AskResponse>("POST", `/mailboxes/${id}/ask`, { q: question }),
  access: (id: string) => request<AccessResponse>("GET", `/mailboxes/${id}/access`),
  receiptDemo: (id: string) => request<LedgerRow>("POST", `/mailboxes/${id}/access/receipt-demo`),
  calendarReceiptDemo: (id: string) => request<LedgerRow>("POST", `/mailboxes/${id}/access/calendar-receipt-demo`),
  ledger: (id: string, limit = 100) => request<LedgerRow[]>("GET", `/mailboxes/${id}/ledger${q({ limit })}`),
  sync: (id: string) => request<SyncResponse>("POST", `/mailboxes/${id}/sync`),
  palette: (id: string, query: string) => request<PaletteResponse>("GET", `/mailboxes/${id}/palette${q({ q: query })}`),
  settings: (id: string) => request<ApiSettings>("GET", `/mailboxes/${id}/settings`),
  updateSettings: (id: string, patch: Partial<ApiSettings>) => request<ApiSettings>("PUT", `/mailboxes/${id}/settings`, patch),
  engines: () => request<EnginesResponse>("GET", "/engines"),

  calendar: (id: string, from: string, to: string) => request<CalendarResponse>("GET", `/mailboxes/${id}/calendar${q({ from, to })}`),
  event: (id: string, eventId: string) => request<EventResponse>("GET", `/mailboxes/${id}/events/${eventId}`),
  eventPrep: (id: string, eventId: string) => request<MeetingPrep | null>("GET", `/mailboxes/${id}/events/${eventId}/prep`),
  patchEvent: (id: string, eventId: string, input: EventPatchInput) => request<ApiEvent>("PATCH", `/mailboxes/${id}/events/${eventId}`, input),
  rsvp: (id: string, eventId: string, action: RsvpAction) => request<ApiEvent>("POST", `/mailboxes/${id}/events/${eventId}/rsvp`, action),
  freeBusy: (id: string, from: string, to: string) => request<FreeBusyResponse>("POST", `/mailboxes/${id}/freebusy`, { from, to }),
  offerTimes: (id: string, threadId: string, input: OfferTimesInput) => request<OfferTimesResponse>("POST", `/mailboxes/${id}/threads/${threadId}/offer-times`, input),
  conferencing: (id: string) => request<ConferencingResponse>("GET", `/mailboxes/${id}/conferencing`),
  contacts: (id: string, query: string, limit = 8) => request<ContactsResponse>("GET", `/mailboxes/${id}/contacts${q({ q: query, limit: String(limit) })}`),
  createEvent: (id: string, input: CreateEventInput) => request<CreateEventResponse>("POST", `/mailboxes/${id}/events`, input),
  proposeTime: (id: string, threadId: string, slots: { start: string; end: string }[]) => request<ProposeTimeResponse>("POST", `/mailboxes/${id}/threads/${threadId}/propose-time`, { threadId, slots }),
  updateCalendar: (id: string, calendarId: string, patch: CalendarPatchInput) => request<ApiCalendar>("PUT", `/mailboxes/${id}/calendars/${calendarId}`, patch),

  chats: (id: string) => request<ApiChat[]>("GET", `/mailboxes/${id}/chats`),
  createChat: (id: string, title?: string) => request<ApiChat>("POST", `/mailboxes/${id}/chats`, title ? { title } : {}),
  chat: (id: string, chatId: string) => request<{ chat: ApiChat; messages: ApiChatMessage[] }>("GET", `/mailboxes/${id}/chats/${chatId}`),
  deleteChat: (id: string, chatId: string) => request<void>("DELETE", `/mailboxes/${id}/chats/${chatId}`),
};

export type Api = typeof api;
