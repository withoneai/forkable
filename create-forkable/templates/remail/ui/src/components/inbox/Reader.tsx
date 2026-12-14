import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle, ArrowLeft, CalendarClock, Check, ChevronDown, ChevronRight, Clock, LogIn, MailX, MoreHorizontal, PenLine, Pin, ShieldOff,
} from "lucide-react";
import type { ApiMessage, ThreadAction, ThreadResponse } from "@remail/core/api-types";
import type { Judgment } from "@remail/core/types";
import { useAllowed, useClosingMutations, useDraftMutations, useSenderRules, useSettings, useThread, useThreadHtml, useUnsubscribe } from "@/lib/queries";
import { offerUndo } from "@/lib/undo";
import { api } from "@/lib/api";
import { useKeys } from "@/lib/keys";
import { useMailbox } from "@/lib/mailbox";
import { toast } from "@/lib/toast";
import { cn, fmtDateTime, fmtMessageTime, fmtRelative, LANE_LABEL, MOD, pct, snoozeTargets } from "@/lib/utils";
import { checkText, splitChecks, whyLead, whyReasons, whySentence } from "@/lib/why";
import { closedSentence, longWhen, reasonSentence } from "@/lib/filing";
import { MONEY_TITLE, moneyLabel } from "./Row";
import { Attachments } from "./Attachments";
import { LoadError } from "../ui/EmptyState";
import { Avatar } from "../ui/Avatar";
import { EmailBody } from "./EmailBody";
import { Badge } from "../ui/Badge";
import { Button } from "../ui/Button";
import { IconButton } from "../ui/IconButton";
import { Menu, type MenuItem } from "../ui/Menu";
import { Skeleton } from "../ui/Skeleton";
import { Segmented } from "../ui/Segmented";
import { Kbd } from "../ui/Kbd";
import { PersonRail } from "./PersonRail";
import { HandoffCard } from "../handoff/HandoffCard";
import { InviteCard } from "../calendar/InviteCard";
import { OfferTimesPanel } from "../calendar/OfferTimesPanel";
import type { Attendee } from "../calendar/AttendeeInput";
import { ATTACH_NOTE, Composer, SaveStatus, toAttendees, toEmails } from "../compose/Composer";
import { useDeferredDiscard } from "../compose/useDeferredDiscard";

export interface ReaderProps {
  mailboxId: string;
  threadId: string;
  onBack: () => void;
  onAct: (action: ThreadAction, label: string) => void;
  onRetry?: () => void;
  snoozeOpen: boolean;
  setSnoozeOpen: (v: boolean) => void;
  /** The lane menu (Shift M), owned by the inbox so the key works from the list too. */
  moveOpen?: boolean;
  setMoveOpen?: (v: boolean) => void;
  moveItems?: MenuItem[];
  onPin?: () => void;
  /** Counts up each time U is pressed for this thread from the list: the reader asks once, in place. */
  unsubscribeAsk?: number;
  showPerson: boolean;
  /** The list is not beside the thread (a closed thread, or the assistant took its room): Back shows at every width. */
  standalone?: boolean;
  /** Opens Hand off to Remail for this thread (the inbox owns the dialog, so Shift H works from the list too). */
  onHandOff?: () => void;
}

// Stale-draft notices the reader waved off with "Keep mine", for this session.
const keptMine = new Set<string>();

export function Reader({ mailboxId, threadId, onBack, onAct, onRetry, snoozeOpen, setSnoozeOpen, moveOpen = false, setMoveOpen, moveItems = [], onPin, unsubscribeAsk = 0, showPerson, standalone = false, onHandOff }: ReaderProps) {
  const mailbox = useMailbox().mailboxes.find((m) => m.id === mailboxId);
  const mailName = mailbox?.mailProvider === "outlook-mail" ? "Outlook" : "Gmail";
  const q = useThread(mailboxId, threadId);
  const htmlQ = useThreadHtml(mailboxId, threadId);
  const settingsQ = useSettings(mailboxId);
  const showImages = settingsQ.data?.showImages ?? true;
  const tz = settingsQ.data?.timezone ?? undefined;
  const closing = useClosingMutations(mailboxId);
  const senderRules = useSenderRules(mailboxId);
  // Done archives in the mailbox only when the setting is on and the sign-in allows moving mail.
  const archivesOnDone = useAllowed(mailboxId, mailbox?.source === "live").archive && (settingsQ.data?.archiveOnDone ?? true);
  const drafts = useDraftMutations(mailboxId, threadId);
  const deferred = useDeferredDiscard((id) => drafts.discard.mutate(id));
  const [whyOpen, setWhyOpen] = useState(false);
  const [checksOpen, setChecksOpen] = useState(false);
  const [body, setBody] = useState("");
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const textarea = useRef<HTMLTextAreaElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const saveChain = useRef<Promise<unknown>>(Promise.resolve());
  const sentBodies = useRef<Set<string>>(new Set());
  const pendingSave = useRef<{ draftId: string; body: string } | null>(null);
  const [saveState, setSaveState] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const [sendFailed, setSendFailed] = useState<string | null>(null);
  const [offerOpen, setOfferOpen] = useState(false);
  const [hdrMore, setHdrMore] = useState(false);
  // A stale draft: what the reader chose to do about the newer message.
  const [mine, setMine] = useState<string | null>(null);
  const [rewriteFailed, setRewriteFailed] = useState(false);
  const [, bump] = useState(0);
  const [sendArmed, setSendArmed] = useState(false);
  // Unsubscribe cannot be undone, so it asks once in place: the button becomes the question.
  const unsub = useUnsubscribe(mailboxId);
  const [unsubArmed, setUnsubArmed] = useState(false);
  const [unsubNote, setUnsubNote] = useState<string | null>(null);
  const askSeen = useRef(0);
  const data = q.data;
  const draft = data?.draft ?? null;
  const draftLive = !!draft && draft.status !== "sent" && draft.status !== "discarded";
  // The reply's recipients as chips, following the server's draft.
  const [recips, setRecips] = useState<{ to: Attendee[]; cc: Attendee[]; bcc: Attendee[] }>({ to: [], cc: [], bcc: [] });
  useEffect(() => { if (draft) setRecips({ to: toAttendees(draft.to), cc: toAttendees(draft.cc), bcc: toAttendees(draft.bcc) }); }, [draft?.id, draft?.to.join(","), draft?.cc?.join(","), draft?.bcc?.join(",")]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { setWhyOpen(false); setChecksOpen(false); setExpanded(new Set()); setSaveState("idle"); setSendFailed(null); setHdrMore(false); setMine(null); setRewriteFailed(false); setSendArmed(false); setUnsubArmed(false); setUnsubNote(null); sentBodies.current.clear(); scroller.current?.scrollTo({ top: 0 }); }, [threadId]);
  // Adopt the server's body unless it is the echo of an edit we sent, so typing during a save is never overwritten.
  useEffect(() => {
    if (!draft) return;
    if (sentBodies.current.has(draft.body)) return;
    setBody(draft.body);
  }, [draft?.id, draft?.updatedAt, draft?.body]); // eslint-disable-line react-hooks/exhaustive-deps
  // Leaving the thread mid-edit still saves the last keystrokes.
  useEffect(() => () => {
    if (saveTimer.current) clearTimeout(saveTimer.current);
    const p = pendingSave.current;
    if (p) void api.updateDraft(mailboxId, p.draftId, p.body).catch(() => undefined);
  }, [mailboxId, threadId]);

  // Once you have unsubscribed from a sender the button gives way to the word, on this visit and every later one.
  const unsubscribed = unsubNote !== null || (!!data && (senderRules.data?.rules ?? []).some((r) => r.kind === "unsubscribed" && r.email.toLowerCase() === data.state.from.email.toLowerCase()));
  const canUnsub = !!data && data.state.threadId === threadId && data.unsubscribe.available && !data.state.done && !unsubscribed;
  const unsubSender = data ? data.state.from.name || data.state.from.email : "";
  const noUnsub = () => toast({ title: unsubscribed && data?.unsubscribe.available ? `You already unsubscribed from ${unsubSender}` : "No unsubscribe link in this email" });
  useEffect(() => {
    if (!unsubArmed) return;
    const t = setTimeout(() => setUnsubArmed(false), 6000);
    return () => clearTimeout(t);
  }, [unsubArmed]);
  // U pressed on this thread from the list: once the thread has loaded, ask here, or say there is nothing to do.
  useEffect(() => {
    if (!data || data.state.threadId !== threadId || unsubscribeAsk <= askSeen.current) return;
    askSeen.current = unsubscribeAsk;
    if (canUnsub) setUnsubArmed(true); else noUnsub();
  }, [unsubscribeAsk, data, threadId, canUnsub]); // eslint-disable-line react-hooks/exhaustive-deps
  const unsubscribe = () => {
    if (!data || unsub.isPending) return;
    setUnsubArmed(false);
    // A sender that only offers a page: the tab is opened by the click itself, so the browser allows it.
    const tab = data.unsubscribe.method === "link" ? window.open("", "_blank") : null;
    const openPage = (url: string) => { if (tab && !tab.closed) tab.location.href = url; else window.open(url, "_blank", "noopener"); };
    unsub.mutate(threadId, {
      onSuccess: (r) => {
        const who = r.sender.name || unsubSender || r.sender.email;
        if (r.method !== "link") tab?.close();
        if (r.method === "none") { toast({ title: "No unsubscribe link in this email", detail: r.message }); return; }
        // Someone you know: the request was made, and their mail still reaches you. The strip in the thread says so, where it stays readable.
        setUnsubNote(r.senderKept ? r.message : "");
        // Their other open threads can go the same way, in one press, and come back with Undo.
        const others = r.otherThreadIds ?? [];
        const fileOthers = others.length > 0 ? [{
          label: `File the other ${others.length}`,
          onClick: () => closing.clearLane.mutate({ lane: "other", threadIds: others }, {
            onSuccess: (done) => {
              const n = done.threadIds.length;
              if (n === 0) { toast({ title: "Nothing filed", detail: "new mail just arrived on them" }); return; }
              const undo = offerUndo(() => closing.undoThreads.mutate(done.threadIds));
              toast({ title: `Filed ${n} from ${who}`, ttl: 10_000, actions: [{ label: "Undo", onClick: undo }] });
            },
            onError: (e) => toast({ title: "Not filed", detail: e.message, tone: "destructive" }),
          }),
        }] : undefined;
        if (r.method === "one_click") toast({ title: `Unsubscribed from ${who}`, ttl: 10_000, actions: fileOthers });
        else if (r.method === "mailto") toast({ title: `An unsubscribe email to ${who} is in your ${mailName} Drafts`, detail: "send it to finish", ttl: 10_000 });
        else {
          const url = r.url;
          if (url && tab) { openPage(url); toast({ title: `Opened ${who}'s unsubscribe page`, ttl: 10_000, actions: fileOthers }); }
          else toast({ title: `${who} unsubscribes on their own page`, ttl: 10_000, actions: url ? [{ label: "Open their page", onClick: () => openPage(url) }] : undefined });
        }
        if (r.row.done) onBack();
      },
      onError: (e) => { tab?.close(); toast({ title: "Could not unsubscribe", detail: e.message, tone: "destructive" }); },
    });
  };

  const focusDraft = () => {
    const el = textarea.current;
    if (!el) return false;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
    el.scrollIntoView({ block: "nearest" });
    return true;
  };
  useKeys({
    r: () => { if (!focusDraft()) { if (!draftLive) drafts.write.mutate(undefined); } },
    // Send only from the reply box itself, never from another input or overlay.
    "mod+shift+a": () => {
      if (!draftLive) { toast({ title: "Write a draft first", detail: "Press R, then offer times into it." }); return; }
      setOfferOpen(true);
    },
    "mod+enter": () => {
      if (!draftLive || !draft || document.activeElement !== textarea.current) return false;
      void send();
    },
    // U asks, a second U or Enter confirms, Esc takes the question back.
    u: () => { if (!data) return false; if (!canUnsub) noUnsub(); else if (unsubArmed) unsubscribe(); else setUnsubArmed(true); },
    enter: () => { if (!unsubArmed) return false; unsubscribe(); },
    escape: () => { if (!unsubArmed) return false; setUnsubArmed(false); },
  }, { priority: 5 });

  /** Saves run one at a time, in order, so a slow save can never land after a newer one. */
  const persist = (draftId: string, v: string) => {
    pendingSave.current = null;
    sentBodies.current.add(v);
    setSaveState("saving");
    const run = saveChain.current.then(() => drafts.update.mutateAsync({ draftId, body: v }));
    saveChain.current = run.then(
      () => { setSaveState("saved"); },
      () => { setSaveState("error"); },
    );
    return run;
  };
  const onBodyChange = (v: string) => {
    setBody(v);
    setSendFailed(null);
    if (!draft) return;
    pendingSave.current = { draftId: draft.id, body: v };
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => { saveTimer.current = null; void persist(draft.id, v).catch(() => undefined); }, 600);
  };
  /** Puts offered times into the draft at the cursor, or at the end. */
  const insertIntoDraft = (text: string) => {
    const el = textarea.current;
    const at = el && document.activeElement === el ? el.selectionStart : body.length;
    const before = body.slice(0, at).replace(/\s*$/, "");
    const next = `${before}${before ? "\n\n" : ""}${text}\n\n${body.slice(at).replace(/^\s*/, "")}`.replace(/\n{3,}/g, "\n\n").trimEnd();
    onBodyChange(next);
    setTimeout(() => focusDraft(), 0);
  };
  const flush = async () => {
    if (saveTimer.current) { clearTimeout(saveTimer.current); saveTimer.current = null; }
    if (draft && pendingSave.current) await persist(draft.id, body);
    else await saveChain.current;
  };
  const send = async () => {
    if (!draft || drafts.send.isPending) return;
    // A newer message nobody opened yet: ask once, in place.
    if (staleUnread && !sendArmed) { setSendArmed(true); setTimeout(() => setSendArmed(false), 4000); return; }
    setSendArmed(false);
    try { await flush(); } catch (e) { setSendFailed(`Not sent. The edit could not be saved first: ${(e as Error).message}`); return; }
    drafts.send.mutate(draft.id, {
      onSuccess: () => { toast({ title: "Sent", detail: `to ${draft.to.join(", ")}` }); onBack(); },
      onError: (e) => setSendFailed(`Not sent. ${e.message} Your draft is unchanged.`),
    });
  };
  const save = async () => {
    if (!draft) return;
    try { await flush(); } catch { return; }
    drafts.save.mutate(draft.id, {
      onSuccess: () => toast({ title: `Saved to ${mailName} Drafts`, detail: data?.thread.subject }),
      onError: (e) => toast({ title: `Not saved to ${mailName}`, detail: e.message, tone: "destructive" }),
    });
  };
  /** Two ways to answer: show the other one. Edits to the one showing are kept in it first. */
  const chooseAnswer = async (option: number) => {
    if (!draft || option === draft.shown || drafts.choose.isPending) return;
    try { await flush(); } catch { return; }
    drafts.choose.mutate({ draftId: draft.id, option }, {
      onSuccess: (r) => { if (r.savedCopyOutdated) toast({ title: `Your ${mailName} Drafts still hold the other answer`, detail: "Save again from the menu to keep this one there too.", ttl: 10_000 }); },
      onError: (e) => toast({ title: "Could not switch answers", detail: e.message, tone: "destructive" }),
    });
  };
  /** Rewrite with an instruction: true when it came back, so the composer folds the field away. */
  const rewrite = (instruction: string) => new Promise<boolean>((resolve) => {
    drafts.write.mutate(instruction || undefined, {
      onSuccess: () => resolve(true),
      onError: (e) => { toast({ title: "Could not rewrite", detail: `${e.message} Your draft and instruction are kept.`, tone: "destructive" }); resolve(false); },
    });
  });
  /** Recipients the person changed: kept on the draft at once. */
  const changeRecipients = (n: { to: Attendee[]; cc: Attendee[]; bcc: Attendee[] }) => {
    if (!draft) return;
    if (n.to.length === 0) { toast({ title: "A reply needs someone in To" }); return; }
    setRecips(n);
    drafts.recipients.mutate({ draftId: draft.id, to: toEmails(n.to), cc: toEmails(n.cc), bcc: toEmails(n.bcc) }, {
      onError: (e) => { setRecips({ to: toAttendees(draft.to), cc: toAttendees(draft.cc), bcc: toAttendees(draft.bcc) }); toast({ title: "Recipients not changed", detail: e.message, tone: "destructive" }); },
    });
  };

  const messages = data?.messages ?? [];
  const latest = messages[messages.length - 1];
  // The message that overtook an edited draft, and whether the strip about it still shows.
  const staleMsg = draft?.stale ? messages.find((m) => m.id === draft.staleMessageId) ?? null : null;
  const staleKey = draft ? `${draft.id}:${draft.staleMessageId ?? ""}` : "";
  const staleShown = draftLive && !!draft?.stale && !keptMine.has(staleKey);
  const staleUnread = staleShown && !!staleMsg && staleMsg.id !== latest?.id && !expanded.has(staleMsg.id);
  const staleWho = staleMsg ? (staleMsg.isFromMe ? "You" : staleMsg.from.name.trim().split(/\s+/)[0] || staleMsg.from.name) : "Someone";
  const readStale = () => {
    if (!staleMsg) return;
    setExpanded((s) => new Set(s).add(staleMsg.id));
    setTimeout(() => document.getElementById(`msg-${staleMsg.id}`)?.scrollIntoView({ block: "start", behavior: "smooth" }), 0);
  };
  const rewriteWithIt = () => {
    const before = body;
    setRewriteFailed(false);
    drafts.write.mutate(undefined, { onSuccess: () => setMine(before), onError: () => setRewriteFailed(true) });
  };
  const snooze = useMemo(() => snoozeTargets(), [threadId]); // eslint-disable-line react-hooks/exhaustive-deps

  if (q.isPending) return <ReaderSkeleton />;
  if (q.isError || !data) {
    return (
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-11 shrink-0 items-center gap-1 border-b border-border px-3">
          <IconButton label="Back to the list" hint="Esc" size="sm" onClick={onBack}><ArrowLeft /></IconButton>
        </header>
        <LoadError what="this thread" error={q.error} onRetry={() => (onRetry ? onRetry() : void q.refetch())} retrying={q.isFetching} onBack={onBack} className="flex-1" />
      </div>
    );
  }
  const { state, thread, person } = data;
  const isScreener = state.lane === "screener";
  // "They want" is for mail that asks something of you. On a newsletter it would sit above "nothing here needs you".
  const showAsk = !!data.ask && !data.invite && state.needsReply;
  const hasSummary = !!(state.summary || showAsk);
  const snoozeItems = [
    ...snooze.map((s, i) => ({ key: s.key, label: s.label, hint: String(i + 1), onSelect: () => onAct({ action: "snooze", until: s.until }, `Snoozed until ${s.label.toLowerCase()}`) })),
    // A thread marked for later before this pass can still be taken off that list.
    ...(state.replyLater ? [{ key: "later", label: "Remove from reply later", hint: String(snooze.length + 1), onSelect: () => onAct({ action: "reply_later" }, "Removed from reply later") }] : []),
  ];
  const me = mailbox?.address?.toLowerCase() ?? "";
  // Discard leaves at once; Undo (the toast, or Z) brings it back. The discard itself waits a few seconds.
  const discard = () => { if (!draft) return; pendingSave.current = null; if (saveTimer.current) clearTimeout(saveTimer.current); deferred.discard(draft.id, data.thread.subject); };

  return (
    <div className="flex min-w-0 flex-1 overflow-hidden">
      <section className="fade-in flex min-w-0 flex-1 flex-col" aria-label="Thread">
        <header className="flex h-11 shrink-0 items-center gap-1 border-b border-border px-3 max-sm:px-1.5">
          <IconButton label={state.done ? "Back to Filed" : "Back to the list"} hint="Esc" size="sm" onClick={onBack} className={cn(!standalone && "lg:hidden")}><ArrowLeft /></IconButton>
          <span className="min-w-0 flex-1 truncate whitespace-nowrap pl-1 text-xs font-medium text-muted-foreground">{state.done ? "Filed" : LANE_LABEL[state.lane]}</span>
          <div className="flex min-w-0 shrink-0 items-center gap-0.5">
            {unsubArmed && canUnsub ? (
              // The question takes over the header: nothing else can be pressed by mistake while it is asked.
              <>
                <Button size="sm" icon={<MailX />} data-unsubscribe="armed" autoFocus aria-live="polite" aria-label={`Unsubscribe from ${unsubSender}?`} title="Enter or U confirms. Esc cancels." onClick={unsubscribe}>
                  <span className="block max-w-[20rem] truncate max-sm:hidden">Unsubscribe from {unsubSender}?</span>
                  <span className="sm:hidden">Unsubscribe?</span>
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setUnsubArmed(false)}>Cancel</Button>
              </>
            ) : isScreener ? (
              <>
                <Button size="sm" icon={<LogIn />} onClick={() => onAct({ action: "let_in" }, `Let in ${person.name}`)}>Let in</Button>
                <Button size="sm" variant="ghost" icon={<ShieldOff />} onClick={() => onAct({ action: "screen_out" }, `Screened out ${person.name}`)}>Screen out</Button>
              </>
            ) : state.done ? (
              // Already closed: the way back takes the place of Done.
              <Button size="sm" onClick={() => onAct({ action: "undo" }, "Brought back")}>Bring back</Button>
            ) : (
              <>
                {canUnsub && (
                  <Button
                    size="sm"
                    variant="ghost"
                    icon={<MailX />}
                    data-unsubscribe="idle"
                    loading={unsub.isPending}
                    aria-label="Unsubscribe"
                    title={data.unsubscribe.method === "link" ? "Open the sender's unsubscribe page (U)" : "Unsubscribe from this sender (U)"}
                    onClick={() => setUnsubArmed(true)}
                  >
                    {unsub.isPending ? "Unsubscribing" : <span className="max-md:hidden">{data.unsubscribe.method === "link" ? "Open unsubscribe page" : "Unsubscribe"}</span>}
                  </Button>
                )}
                {unsubscribed && data.unsubscribe.available && <span data-unsubscribed className="px-2 text-xs text-muted-foreground">Unsubscribed</span>}
                <Button size="sm" icon={<Check />} trailing={<Kbd className="max-sm:hidden">E</Kbd>} onClick={() => onAct({ action: "done" }, "Done")} title={archivesOnDone ? `Done · archives in ${mailName}` : "Done"}>Done</Button>
              </>
            )}
            {!(unsubArmed && canUnsub) && (<>
            {/* A closed thread has nothing to snooze or pin; a first-time sender is let in or screened out first. */}
            {!state.done && !isScreener && <Menu
              open={snoozeOpen}
              onClose={() => setSnoozeOpen(false)}
              align="end"
              items={snoozeItems}
              anchor={<IconButton label="Snooze" hint="H" active={snoozeOpen} onClick={() => setSnoozeOpen(!snoozeOpen)} aria-haspopup="menu" aria-expanded={snoozeOpen}><Clock /></IconButton>}
            />}
            {onPin && !state.done && !isScreener && (
              <IconButton data-pin-thread label={state.pinned ? "Unpin" : "Pin"} hint="P" active={state.pinned} onClick={onPin}>
                <Pin className={cn(state.pinned && "fill-current")} />
              </IconButton>
            )}
            {/* Move and Add VIP sit behind one overflow. Shift M opens the same menu on its list of lanes. */}
            <Menu
              open={moveOpen || hdrMore}
              onClose={() => { setMoveOpen?.(false); setHdrMore(false); }}
              align="end"
              className="w-48"
              title={moveOpen ? "Move to" : undefined}
              items={moveOpen ? moveItems : [
                ...(isScreener ? [{ key: "done", label: "Done", hint: "E", onSelect: () => onAct({ action: "done" }, "Done") }] : []),
                ...(isScreener && onPin ? [{ key: "pin", label: state.pinned ? "Unpin" : "Pin", hint: "P", onSelect: onPin }] : []),
                ...(setMoveOpen && moveItems.length > 0 ? [{ key: "move", label: "Move to a lane", hint: "Shift M", onSelect: () => setTimeout(() => setMoveOpen(true), 0) }] : []),
                ...(!state.vip && !isScreener ? [{ key: "vip", label: "Add as a VIP", hint: "V", onSelect: () => onAct({ action: "add_vip", tier: "key" }, `${person.name} is a VIP`) }] : []),
                ...(onHandOff && !data.handoff && !isScreener && state.screen !== "quarantine" ? [{ key: "handoff", label: "Hand off to Remail", hint: "Shift H", onSelect: () => setTimeout(onHandOff, 0) }] : []),
              ]}
              anchor={
                <IconButton label="More actions" tooltip={!(moveOpen || hdrMore)} active={moveOpen || hdrMore} aria-haspopup="menu" aria-expanded={moveOpen || hdrMore}
                  onClick={() => { if (moveOpen || hdrMore) { setMoveOpen?.(false); setHdrMore(false); } else setHdrMore(true); }}>
                  <MoreHorizontal />
                </IconButton>
              }
            />
            </>)}
          </div>
        </header>

        <div ref={scroller} className="min-h-0 flex-1 overflow-y-auto">
          <div data-reader-column className="mx-auto flex w-full max-w-[45rem] flex-col gap-5 px-4 pb-10 pt-5 sm:px-6">
            <div className="flex flex-col gap-1.5">
              <h1 className="text-xl font-semibold leading-tight tracking-tight">{thread.subject}</h1>
              <p className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
                {state.moneyOpen && <Badge data-money tone="outline" title={MONEY_TITLE} className="border-border-strong text-foreground">{moneyLabel(state)}</Badge>}
                {state.goal && <Badge title={`Moves your goal: ${state.goal.title}`}>{state.goal.title}</Badge>}
                {state.replyLater && <Badge tone="outline">Reply later</Badge>}
                <span className="min-w-0 truncate">{thread.participants.map((p) => (me && p.email.toLowerCase() === me ? "you" : p.name || p.email)).filter(Boolean).join(", ")}</span>
                {messages.length > 1 && <span className="tnum shrink-0">· {messages.length} messages</span>}
              </p>
            </div>

            <div className="@container overflow-hidden rounded-lg border border-border bg-card">
              {state.done && (
                <p data-closed className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 border-b border-border px-4 py-2 text-11 text-muted-foreground">
                  <span className="min-w-0">{state.filedBy ? "Filed" : "Closed"}{state.doneAt ? ` ${longWhen(state.doneAt, tz)}` : ""}. {closedSentence(state, mailName)}</span>
                </p>
              )}
              {unsubNote && (
                <p role="status" data-unsub-note className="border-b border-border px-4 py-2 text-11 text-muted-foreground">{unsubNote}</p>
              )}
              {!state.done && state.autoFile && state.fileHold && (
                <p data-held className="flex flex-wrap items-baseline gap-x-2 border-b border-border px-4 py-2 text-11 text-muted-foreground">
                  <span>{reasonSentence(state.autoFile)} Remail left it here because {state.fileHold}.</span>
                  <button type="button" className="font-medium text-foreground underline-offset-2 hover:underline" onClick={() => onAct({ action: "done" }, "Done")}>Done</button>
                </p>
              )}
              {hasSummary && (
                <div className="flex flex-col gap-2 px-4 py-3.5">
                  {state.summary && <p className="text-sm leading-[1.6]">{state.summary}</p>}
                  {showAsk && (
                    <p className="text-sm leading-[1.6]"><span className="font-medium">They want:</span> {data.ask}</p>
                  )}
                </div>
              )}
              <WhyPanel data={data} open={whyOpen} onToggle={() => setWhyOpen((v) => !v)} checksOpen={checksOpen} onToggleChecks={() => setChecksOpen((v) => !v)} divided={hasSummary}
                onHandBack={state.manualLane ? () => onAct({ action: "move", lane: null }, "") : undefined} />
            </div>

            {data.handoff && <HandoffCard mailboxId={mailboxId} handoff={data.handoff} onDone={() => onAct({ action: "done" }, "Done")} />}

            {data.invite && <InviteCard mailboxId={mailboxId} threadId={threadId} invite={data.invite} />}

            <div className="flex flex-col">
              {messages.map((m) => (
                <Message
                  key={m.id}
                  m={m}
                  mailboxId={mailboxId}
                  html={htmlQ.data?.html[m.id] ?? null}
                  showImages={showImages}
                  locked={m.screen === "quarantine" || (!m.isFromMe && person.senderStatus !== "let_in" && state.lane === "screener")}
                  expanded={m.id === latest?.id || expanded.has(m.id)}
                  onToggle={() => setExpanded((s) => { const n = new Set(s); n.has(m.id) ? n.delete(m.id) : n.add(m.id); return n; })}
                />
              ))}
            </div>

            {/* The reply, in the shared composer (docs/COMPOSER.md). */}
            {draftLive && draft && deferred.hidden !== draft.id ? (
              <Composer
                mailboxId={mailboxId}
                label="Draft"
                recipients={{
                  ...recips,
                  // Outlook's reply action answers the thread's people as they are, so the chips cannot change there.
                  editable: mailbox?.mailProvider !== "outlook-mail",
                  lockedNote: mailbox?.mailProvider === "outlook-mail" ? "Outlook replies go to the people on the thread." : undefined,
                  onChange: changeRecipients,
                }}
                above={(
                  <>
                    {draft.options && draft.options.length > 1 && (
                      <div data-answers className="flex flex-wrap items-center gap-x-2 gap-y-1.5 border-b border-border px-3 py-2">
                        <span className="text-11 text-muted-foreground">Two ways to answer</span>
                        <Segmented
                          label="Which answer"
                          value={String(draft.shown)}
                          options={draft.options.map((o, i) => ({ value: String(i), label: o.label, title: i === 0 ? "Remail's pick" : undefined }))}
                          onChange={(v) => void chooseAnswer(Number(v))}
                          className="max-w-full"
                        />
                      </div>
                    )}
                    {staleShown && (
                      <div role="note" data-stale className="flex flex-col gap-1.5 border-b border-border bg-warning-text/[0.06] px-3 py-2 text-xs">
                        <p className="flex items-start gap-2">
                          <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-warning-text" />
                          <span>{staleMsg?.isFromMe ? `You replied from ${mailName} after you edited this draft.` : `${staleWho} wrote again after you edited this draft.`}{rewriteFailed && " Could not rewrite. Your draft is unchanged."}</span>
                        </p>
                        <div className="flex flex-wrap items-center gap-1.5 pl-5.5">
                          {staleMsg && <Button size="sm" onClick={readStale}>Read it</Button>}
                          {!staleMsg?.isFromMe && <Button size="sm" loading={drafts.write.isPending} onClick={rewriteWithIt}>Rewrite with it</Button>}
                          <Button size="sm" variant="ghost" onClick={() => { keptMine.add(staleKey); bump((n) => n + 1); }}>Keep mine</Button>
                        </div>
                      </div>
                    )}
                    {mine !== null && !draft.stale && (
                      <div role="note" data-rewritten className="flex flex-wrap items-center gap-x-2 gap-y-1 border-b border-border bg-faint px-3 py-2 text-xs text-muted-foreground">
                        <span>Rewritten with the new message.</span>
                        <button type="button" className="font-medium text-foreground underline-offset-2 hover:underline" onClick={() => { onBodyChange(mine); setMine(null); }}>Restore my version</button>
                      </div>
                    )}
                  </>
                )}
                body={body}
                onBodyChange={onBodyChange}
                onBodyBlur={() => void flush()}
                bodyRef={textarea}
                bodyLabel="Draft reply"
                below={(
                  <>
                    {draft.validator && !draft.validator.ok && (
                      <div role="note" data-checks className="flex items-start gap-2 border-t border-border bg-warning-text/[0.06] px-3 py-2 text-xs">
                        <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-warning-text" />
                        <span><span className="font-medium">Check before sending.</span> {draft.validator.reasons.join(" ")}</span>
                      </div>
                    )}
                    {sendFailed && (
                      <div role="alert" className="flex items-start gap-2 border-t border-border bg-destructive-text/[0.06] px-3 py-2 text-xs text-destructive-text">
                        <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
                        <span>{sendFailed}</span>
                      </div>
                    )}
                  </>
                )}
                rewrite={{ onSubmit: rewrite, pending: drafts.write.isPending }}
                tools={<Button size="sm" variant="ghost" icon={<CalendarClock />} onClick={() => setOfferOpen(true)} title={`Offer times (${MOD} Shift A)`}><span className="max-sm:hidden">Offer times</span></Button>}
                status={saveState !== "idle"
                  ? <SaveStatus state={saveState} onRetry={() => { void persist(draft.id, body).catch(() => undefined); }} />
                  : null}
                menu={[
                  { key: "save", label: `Save to ${mailName} Drafts`, onSelect: () => void save() },
                  { key: "discard", label: "Discard", tone: "destructive", onSelect: discard },
                ]}
                attachNote={ATTACH_NOTE}
                primary={{
                  label: sendArmed ? "Send without reading it?" : "Send",
                  keyHint: sendArmed ? undefined : `${MOD} ↵`,
                  onClick: () => void send(),
                  loading: drafts.send.isPending,
                  title: `Send (${MOD} Enter)`,
                  armed: sendArmed,
                }}
                footnote="Nothing sends until you press Send."
              />
            ) : (
              <section aria-label="Draft" className="rounded-xl border border-border bg-card shadow-xs">
                <div className="flex min-h-9 flex-wrap items-center gap-2 px-3.5 py-1.5 text-xs">
                  <PenLine className="size-3.5 shrink-0 text-muted-foreground" />
                  <span className="shrink-0 font-medium">Reply</span>
                  <span className="min-w-0 flex-1 truncate text-muted-foreground">
                    {draft?.status === "sent" ? "Sent." : (draft && draftLive) || state.needsReply ? "Nothing written yet. Press R and a draft appears." : "No reply needed"}
                  </span>
                  {draft?.status !== "sent" && <Button size="sm" variant={state.needsReply ? "default" : "ghost"} icon={<PenLine />} loading={drafts.write.isPending} onClick={() => drafts.write.mutate(undefined)}>{state.needsReply ? "Write a draft" : "Write one"}</Button>}
                </div>
              </section>
            )}
          </div>
        </div>
      </section>
      {showPerson && <PersonRail person={person} currentThreadId={threadId} />}
      <OfferTimesPanel mailboxId={mailboxId} threadId={threadId} open={offerOpen} onClose={() => setOfferOpen(false)} mode="offer" onInsert={insertIntoDraft} />
    </div>
  );
}


/** Why it's here: one plain sentence, then the same reasons spelled out, then every check for whoever wants it. */
function WhyPanel({ data, open, onToggle, checksOpen, onToggleChecks, divided, onHandBack }: {
  data: ThreadResponse; open: boolean; onToggle: () => void; checksOpen: boolean; onToggleChecks: () => void; divided: boolean;
  /** Set on a thread the reader moved by hand: gives it back to the rules. */
  onHandBack?: () => void;
}) {
  const { state } = data;
  const { reasons, safety, safetyPassed } = splitChecks(data.why);
  const lead = whyLead(data);
  // Open, the panel starts with the very sentence it showed closed, then adds what that sentence left out.
  const said = lead.length > 0 ? whyReasons(data) : [whySentence(data), ...whyReasons(data).slice(2)];
  return (
    <>
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        className={cn("flex min-h-8 w-full flex-wrap items-baseline gap-x-2 px-3 py-1.5 text-left text-xs transition-colors hover:bg-card-hover", divided && "border-t border-border")}
      >
        <span className="shrink-0 self-center text-muted-foreground [&>svg]:size-3.5">{open ? <ChevronDown /> : <ChevronRight />}</span>
        <span className="shrink-0 whitespace-nowrap font-medium">Why it's here</span>
        {state.check && <span className="shrink-0 font-medium text-warning-text @min-[30rem]:order-last @min-[30rem]:ml-auto">Check</span>}
        {/* The whole sentence, wrapped: under 480px of card it takes its own line. */}
        {!open && <span data-why="sentence" className="min-w-0 basis-full pl-5.5 leading-snug text-muted-foreground @min-[30rem]:flex-1 @min-[30rem]:basis-0 @min-[30rem]:pl-0">{whySentence(data)}</span>}
      </button>
      {open && (
        <div className="fade-in flex flex-col gap-2 border-t border-border px-4 py-3">
          {lead.map((line) => (
            <p key={line} data-why="lead" className="text-13 leading-relaxed">
              {line}
              {onHandBack && line.startsWith("You moved") && <> <button type="button" data-hand-back onClick={onHandBack} className="font-medium text-foreground underline-offset-2 hover:underline">Let Remail decide again</button></>}
            </p>
          ))}
          {/* The reasons in plain sentences. The server's own rule text is the tooltip, for whoever wants the exact rule.
              A thread the reader moved has no rule to explain: the line above says it all, and nobody was "sure". */}
          {!state.manualLane && (
            <p data-why="rule" className="text-13 leading-relaxed" title={data.ruleText || undefined}>
              {said.join(" ")}
              {/* On a thread marked Check the line below says what Remail doubted, so "sure" is not claimed above it. */}
              {data.why.length > 0 && !state.check && <span data-why="sure"> Remail is <span className="tnum">{pct(state.confidence)}</span> sure.</span>}
            </p>
          )}
          {state.check && <p className="text-xs font-medium text-warning-text">{checkText(state.checkReason)}</p>}
          {data.why.length > 0 && (
            <div>
              <button type="button" onClick={onToggleChecks} aria-expanded={checksOpen} className="text-xs font-medium text-foreground underline-offset-2 hover:underline">
                {checksOpen ? "Hide the checks" : "Show every check"}
              </button>
              {checksOpen && (
                <div className="fade-in mt-1.5 flex flex-col">
                  {reasons.map((j) => <JudgmentLine key={j.question} j={j} />)}
                  {safety.length > 0 && safetyPassed && (
                    <p className="flex items-center gap-1.5 pt-1.5 text-xs text-muted-foreground"><Check className="size-3" /> Safety checks passed</p>
                  )}
                  {safety.length > 0 && !safetyPassed && safety.map((j) => <JudgmentLine key={j.question} j={j} />)}
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </>
  );
}

/** One check: the question, the answer, how sure. Stacks the answer under the question in a narrow card. */
function JudgmentLine({ j }: { j: Judgment }) {
  return (
    <div className="grid grid-cols-[minmax(0,1fr)_2.5rem] items-baseline gap-x-3 py-1 text-xs @min-[30rem]:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_2.5rem]">
      <span className="text-muted-foreground">{j.label}</span>
      <span className="order-3 col-span-2 @min-[30rem]:order-none @min-[30rem]:col-span-1">{j.answer}</span>
      <span className="tnum text-right text-muted-foreground">{pct(j.probability)}</span>
    </div>
  );
}

function Message({ m, html, showImages, expanded, onToggle, locked, mailboxId }: { m: ApiMessage; html: string | null; showImages: boolean; expanded: boolean; onToggle: () => void; locked: boolean; mailboxId: string }) {
  const name = m.isFromMe ? "You" : m.from.name;
  return (
    <article id={`msg-${m.id}`} className={cn("scroll-mt-4 border-t border-border first:border-t-0", m.screen === "quarantine" && "rounded-md border border-destructive-text/40 bg-destructive-text/[0.04] px-3 first:border-t")}>
      <button type="button" onClick={onToggle} aria-expanded={expanded} className="-mx-2 flex w-[calc(100%+1rem)] items-center gap-3 rounded-md px-2 py-2.5 text-left transition-colors hover:bg-faint">
        <Avatar name={m.from.name} size="md" />
        <span className="flex min-w-0 flex-1 flex-col leading-tight">
          <span className="flex min-w-0 items-center gap-2">
            <span className="truncate text-13 font-medium">{name}</span>
            <span className="hidden truncate text-11 text-muted-foreground sm:inline">{m.from.email}</span>
            {m.screen !== "pass" && <Badge tone={m.screen === "quarantine" ? "destructive" : "warning"}>{m.screen === "quarantine" ? "Quarantined" : "Stripped"}</Badge>}
          </span>
          {expanded
            ? (m.to.length > 0 || m.cc.length > 0) && <span className="truncate text-11 text-muted-foreground">to {m.to.join(", ")}{m.cc.length ? ` · cc ${m.cc.join(", ")}` : ""}</span>
            : <span className="truncate text-xs text-muted-foreground">{m.body.replace(/\s+/g, " ").slice(0, 140)}</span>}
        </span>
        <time dateTime={m.date} title={fmtDateTime(m.date)} className="tnum shrink-0 whitespace-nowrap text-11 text-muted-foreground">{fmtMessageTime(m.date)}</time>
      </button>
      {expanded && (
        <div className="fade-in pb-4 pt-0.5 sm:pl-9">
          <EmailBody text={m.body} html={html} showImages={showImages} source={{ mailboxId, messageId: m.id }} />
          <Attachments items={m.attachments ?? []} locked={locked} mailboxId={mailboxId} />
        </div>
      )}
    </article>
  );
}

function ReaderSkeleton() {
  return (
    <div className="flex flex-1 flex-col" aria-busy>
      <div className="flex h-11 items-center border-b border-border px-4"><Skeleton className="h-2.5 w-32" /></div>
      <div className="mx-auto flex w-full max-w-[45rem] flex-col gap-5 px-4 py-5 sm:px-6">
        <Skeleton className="h-4 w-80" />
        <Skeleton className="h-2.5 w-48" />
        {/* The summary card and the first message, in outline: lines where the words will be, not grey slabs. */}
        <div className="flex flex-col gap-2.5 rounded-lg border border-border bg-card px-4 py-4">
          <Skeleton className="h-2.5 w-full" />
          <Skeleton className="h-2.5 w-11/12" />
          <Skeleton className="h-2.5 w-2/3" />
        </div>
        <div className="flex items-center gap-3">
          <Skeleton className="size-6 rounded-full" />
          <Skeleton className="h-2.5 w-40" />
        </div>
        <div className="flex flex-col gap-2.5 sm:pl-9">
          <Skeleton className="h-2.5 w-full" />
          <Skeleton className="h-2.5 w-10/12" />
          <Skeleton className="h-2.5 w-1/2" />
        </div>
      </div>
    </div>
  );
}
