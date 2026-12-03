import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { ArrowRight, Check, CheckCheck, CornerDownLeft, ExternalLink, Inbox as InboxIcon, PenLine } from "lucide-react";
import type { NextCard, NextOption, ThreadAction } from "@remail/core/api-types";
import { useDraftMutations, useNext, useRsvp, useThreadAction } from "@/lib/queries";
import { useMailbox } from "@/lib/mailbox";
import { useKeys } from "@/lib/keys";
import { useLaneState } from "@/lib/lane";
import { handledSentence, markHandled, mergeOrder, nextSession, openFirstSession, setNextOnScreen, unmarkHandled, type Handled } from "@/lib/next";
import { useCoarsePointer, useOnboarding } from "@/lib/onboarding";
import { useLive } from "@/components/Live";
import { sortLine, useSortState } from "@/lib/sortState";
import { Tip, tipSpoken } from "@/components/onboarding/Tip";
import { tipFor, type Tip as TipKind } from "@remail/core/onboarding";
import { toast } from "@/lib/toast";
import { offerUndo, runUndo } from "@/lib/undo";
import { cn, fmtRelative, LANE_LABEL, MOD, snoozeTargets, useMedia } from "@/lib/utils";
import { reasonFor } from "@/components/inbox/Row";
import { Avatar } from "@/components/ui/Avatar";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { EmptyState, LoadError } from "@/components/ui/EmptyState";
import { Kbd } from "@/components/ui/Kbd";
import { Menu } from "@/components/ui/Menu";
import { Skeleton } from "@/components/ui/Skeleton";
import { Input } from "@/components/ui/Input";
import { OfferTimesPanel } from "@/components/calendar/OfferTimesPanel";
import { Segmented } from "@/components/ui/Segmented";
import type { Attendee } from "@/components/calendar/AttendeeInput";
import { ATTACH_NOTE, Composer, SaveStatus, toAttendees, toEmails } from "@/components/compose/Composer";
import { useDeferredDiscard } from "@/components/compose/useDeferredDiscard";
import { HandoffDialog } from "@/components/handoff/HandoffDialog";
import { HandoffLog } from "@/components/handoff/HandoffCard";
import { Logo } from "@/components/Logo";
import { useHandoffMutations, useHandoffs } from "@/lib/handoff";

/** Enter on an armed send is ignored this long after arming, so a double tap or a held key never sends. */
const ARM_GUARD_MS = 400;
/** While the send tip is on screen the guard is longer: the person is learning that the second key sends (docs/ONBOARDING.md). */
const ARM_GUARD_LEARNING_MS = 900;

/** Next: one thread that needs you at a time, answered with one or two keys. docs/NEXT.md. */
export function Next({ all = false }: { all?: boolean }) {
  const { mailboxId: mbId, mailbox } = useMailbox();
  const mailboxId = mbId ?? "";
  const onboarding = useOnboarding();
  const nav = useNavigate();
  const { last: lastLane } = useLaneState();
  const q = useNext(mailboxId, all, all || !!mailboxId);
  const scope = all ? "all" : mailboxId;
  const session = nextSession(scope);
  const [, bump] = useState(0);
  const rerender = useCallback(() => bump((n) => n + 1), []);

  // Every card ever shown in this session, so the one on screen stays even after the server stops listing it.
  const known = useRef(new Map<string, NextCard>());
  const cards = q.data?.cards;
  const teach = onboarding.ready && !onboarding.view.tipsOff && !onboarding.has("pick");
  const order = useMemo(() => {
    if (!cards) return session.order;
    for (const c of cards) known.current.set(c.threadId, c);
    const merged = mergeOrder(session, cards);
    // A first session starts on a card that teaches the pick and the send at once.
    if (onboarding.ready) openFirstSession(session, cards, teach);
    return session.order === merged ? merged : session.order;
  }, [cards, session, onboarding.ready, teach]);
  const listed = useMemo(() => new Set((cards ?? []).map((c) => c.threadId)), [cards]);

  // The card on screen: where the session is, else the first one.
  if (!session.at || !order.includes(session.at)) session.at = order[0] ?? null;
  const at = session.at;
  const index = at ? order.indexOf(at) : -1;
  const card = at ? (cards?.find((c) => c.threadId === at) ?? known.current.get(at) ?? null) : null;
  const done = session.handled.length;
  const total = done + order.filter((id) => listed.has(id) || id === at).length;
  const position = done + Math.max(0, index) + 1;

  const goTo = useCallback((id: string | null) => { session.at = id; rerender(); }, [session, rerender]);
  const move = useCallback((d: 1 | -1) => {
    if (order.length === 0) return;
    const i = Math.max(0, Math.min(order.length - 1, index + d));
    goTo(order[i]!);
  }, [order, index, goTo]);
  /** The card was answered: drop it from the order and show the one after it. */
  const { mark } = onboarding;
  const live = !all && mailbox?.source !== "sample";
  const advance = useCallback((threadId: string, h: Handled | null) => {
    // First-run progress, marked only once the server said the action worked (docs/ONBOARDING.md).
    if (h) {
      mark({ learned: "pick" });
      if (h.what === "sent") { mark({ learned: "twoKey" }); if (live) mark({ learned: "liveSend" }); }
      if (h.what === "handed_off") mark({ learned: "handoff" });
    }
    const i = session.order.indexOf(threadId);
    const nextId = session.order[i + 1] ?? session.order[i - 1] ?? null;
    session.order = session.order.filter((id) => id !== threadId);
    if (h) markHandled(session, h);
    session.at = nextId;
    rerender();
  }, [session, rerender, mark, live]);
  /** Undo brought a card back: put it where the person is, and show it. */
  const restore = useCallback((threadId: string) => {
    unmarkHandled(session, threadId);
    session.restored.add(threadId);
    if (!session.order.includes(threadId)) {
      const i = session.at ? session.order.indexOf(session.at) : 0;
      session.order.splice(Math.max(0, i), 0, threadId);
    }
    session.at = threadId;
    rerender();
  }, [session, rerender]);

  // What Remail is still working on, for the end state ("3 with Remail").
  const withRemail = useHandoffs(mailboxId, !all && !!mailboxId).data?.working ?? 0;
  const leave = useCallback(() => { void nav(all ? `/all/${lastLane}` : `/inbox/${lastLane}`); }, [nav, all, lastLane]);
  const openReader = useCallback((c: NextCard) => {
    nav(all ? `/all/thread/${c.threadId}` : `/thread/${c.threadId}`, { state: { lane: c.row.lane, from: "next" } });
  }, [nav, all]);

  useKeys({
    j: () => move(1),
    k: () => move(-1),
    z: () => { runUndo(); },
    escape: () => { leave(); },
  }, { enabled: !card });

  const header = (
    <header className="flex h-11 shrink-0 items-center gap-2 border-b border-border px-4.5">
      <h1 className="flex min-w-0 items-baseline gap-1.5 text-13 font-semibold tracking-tight">
        <span>Next</span>
        {card && <span data-next-progress className="tnum text-xs font-normal text-muted-foreground">{position} of {total}</span>}
      </h1>
      {all && <span className="shrink-0 text-xs text-muted-foreground">All inboxes</span>}
      <span className="flex-1" />
      {card && <span className="flex items-center gap-1.5 text-11 text-muted-foreground max-sm:hidden">
        <Kbd>J</Kbd><Kbd>K</Kbd> move <span className="mx-1">·</span> <Kbd>Esc</Kbd> leave
      </span>}
    </header>
  );

  if (q.isPending) {
    return (
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        {header}
        <div className="mx-auto flex w-full max-w-[44rem] flex-col gap-3 px-4.5 py-6">
          <Skeleton className="h-4 w-40" /><Skeleton className="h-5 w-72" /><Skeleton className="h-3 w-full" /><Skeleton className="h-3 w-2/3" /><Skeleton className="mt-4 h-40 w-full" />
        </div>
      </div>
    );
  }
  if (q.isError) {
    return (
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        {header}
        <LoadError what="Next" error={q.error} onRetry={() => void q.refetch()} retrying={q.isFetching} className="flex-1" />
      </div>
    );
  }

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      {header}
      {card ? (
        <CardView
          key={card.threadId}
          card={card}
          gone={!listed.has(card.threadId) && !session.restored.has(card.threadId)}
          onMove={move}
          onLeave={leave}
          onOpen={() => openReader(card)}
          onAnswered={(h) => advance(card.threadId, h)}
          onRestore={restore}
          handledCount={session.handled.length}
          live={live}
        />
      ) : (
        <EndState handled={session.handled} hadAny={done > 0} onInbox={leave} withRemail={all ? 0 : withRemail} onWithRemail={() => nav("/with-remail")} all={all} />
      )}
    </div>
  );
}

/** "3 with Remail", a link to With Remail. Nothing when Remail holds nothing. */
function WithRemailLine({ n, onOpen }: { n: number; onOpen: () => void }) {
  if (n <= 0) return null;
  return (
    <button type="button" data-next-with-remail onClick={onOpen} className="mt-1 flex items-center gap-1.5 text-xs font-medium text-foreground underline-offset-2 hover:underline">
      <Logo size={12} className="shrink-0" /> {n} with Remail
    </button>
  );
}

function EndState({ handled, hadAny, onInbox, withRemail, onWithRemail, all }: { handled: Handled[]; hadAny: boolean; onInbox: () => void; withRemail: number; onWithRemail: () => void; all: boolean }) {
  useKeys({ enter: () => onInbox() });
  const { mailbox } = useMailbox();
  const sort = useSortState(all ? null : mailbox, useLive());
  if (!hadAny && !all && (sort.kind === "reading" || sort.kind === "sorting")) {
    // The first sort is still going: say so, with the real count. The first card shows by itself when it arrives.
    return (
      <div data-next-empty="sorting" className="flex flex-1 flex-col">
        <EmptyState icon={<InboxIcon />} title="Remail is still sorting your mail" detail="Cards show up here as they're ready." className="flex-1">
          <p className="tnum mt-1 text-xs text-muted-foreground" aria-live="polite">{sortLine(sort)}</p>
        </EmptyState>
      </div>
    );
  }
  if (!hadAny && !all && sort.kind === "sorted" && sort.emails > 0) {
    return (
      <div data-next-empty="clear" className="flex flex-1 flex-col">
        <EmptyState icon={<CheckCheck />} title="All clear. Nothing needs you right now." detail={`Remail sorted ${sort.emails === 1 ? "1 email" : `${sort.emails} emails`} into your lanes. Next fills up as mail arrives.`} className="flex-1">
          <WithRemailLine n={withRemail} onOpen={onWithRemail} />
          <Button size="sm" className="mt-3" icon={<InboxIcon />} onClick={onInbox} trailing={<Kbd className="max-sm:hidden">↵</Kbd>}>Open the inbox</Button>
        </EmptyState>
      </div>
    );
  }
  if (!hadAny) {
    return (
      <div data-next-empty className="flex flex-1 flex-col">
        <EmptyState icon={<CheckCheck />} title="Nothing needs you right now" detail="When a thread needs an answer from you, it shows up here first." className="flex-1">
          <WithRemailLine n={withRemail} onOpen={onWithRemail} />
          <Button size="sm" className="mt-3" icon={<InboxIcon />} onClick={onInbox}>Open the inbox</Button>
        </EmptyState>
      </div>
    );
  }
  return (
    <div data-next-end className="fade-in flex flex-1 flex-col items-center justify-center gap-1.5 px-6 py-16 text-center">
      <span className="mb-2 flex size-9 items-center justify-center rounded-full bg-muted text-muted-foreground [&>svg]:size-4 [&>svg]:stroke-[1.5]"><Check /></span>
      <p className="text-13 font-medium">That's everything that needed you</p>
      <p data-next-handled className="max-w-[22rem] text-xs leading-snug text-muted-foreground">{handledSentence(handled) || "Nothing was answered this time."}</p>
      <WithRemailLine n={withRemail} onOpen={onWithRemail} />
      <Button size="sm" variant="ghost" className="mt-3" icon={<InboxIcon />} onClick={onInbox} trailing={<Kbd className="max-sm:hidden">↵</Kbd>}>Back to the inbox</Button>
    </div>
  );
}

const firstName = (name: string, email: string) => (name.trim().split(/\s+/)[0] || email);

function CardView({ card, gone, onMove, onLeave, onOpen, onAnswered, onRestore, handledCount, live }: {
  card: NextCard;
  /** The server no longer lists it (answered elsewhere, or new mail moved it): it stays until the person moves on. */
  gone: boolean;
  onMove: (d: 1 | -1) => void;
  onLeave: () => void;
  onOpen: () => void;
  onAnswered: (h: Handled | null) => void;
  onRestore: (threadId: string) => void;
  /** Cards answered in this session, for when the hand-off tip may show. */
  handledCount: number;
  /** A real account, not the sample: the first real send shows the send tip once more. */
  live: boolean;
}) {
  const { row } = card;
  const mb = card.mailboxId;
  const act = useThreadAction(mb);
  const drafts = useDraftMutations(mb, card.threadId);
  // Discard with Undo, and the reply's recipients as chips: the same composer as the Reader's.
  const deferred = useDeferredDiscard((id) => drafts.discard.mutate(id));
  const [recips, setRecips] = useState<{ to: Attendee[]; cc: Attendee[]; bcc: Attendee[] }>({ to: [], cc: [], bcc: [] });
  useEffect(() => { if (card.draft) setRecips({ to: toAttendees(card.draft.to), cc: toAttendees(card.draft.cc), bcc: toAttendees(card.draft.bcc) }); }, [card.draft?.id, card.draft?.to.join(","), card.draft?.cc?.join(","), card.draft?.bcc?.join(",")]); // eslint-disable-line react-hooks/exhaustive-deps
  const rsvp = useRsvp(mb);
  const draft = card.draft;
  const who = row.from.name || row.from.email;
  const reason = reasonFor(row, undefined);

  // The option the person armed (a send or an RSVP waits for a second key), and when.
  const [armed, setArmed] = useState<{ index: number; at: number } | null>(null);
  const [editing, setEditing] = useState(false);
  const [body, setBody] = useState(draft?.body ?? "");
  const [snoozeOpen, setSnoozeOpen] = useState(false);
  const handoffMut = useHandoffMutations(mb);
  const [handoffOpen, setHandoffOpen] = useState(false);
  const [handoffAgain, setHandoffAgain] = useState(false);
  const [answer, setAnswer] = useState("");
  const answerRef = useRef<HTMLInputElement>(null);
  const back = card.handoff ?? null;
  const [offerOpen, setOfferOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const textarea = useRef<HTMLTextAreaElement>(null);
  const snooze = useMemo(() => snoozeTargets(), [card.threadId]); // eslint-disable-line react-hooks/exhaustive-deps

  // Ask answers about the card on screen (one mailbox only; All inboxes keeps it general).
  useEffect(() => { if (card.mailbox) return; setNextOnScreen(card.threadId); return () => setNextOnScreen(null); }, [card.threadId, card.mailbox]);

  // A stuck card's one job is the answer, so its box takes focus when the card comes on screen (Esc gives the keys back).
  useEffect(() => {
    if (back?.state !== "stuck") return;
    const t = setTimeout(() => answerRef.current?.focus(), 0);
    return () => clearTimeout(t);
  }, [card.threadId, back?.state]); // eslint-disable-line react-hooks/exhaustive-deps

  // The draft text follows the server unless the person is typing in it.
  useEffect(() => { if (!editing) setBody(draft?.body ?? ""); }, [draft?.id, draft?.body, draft?.shown, editing]);
  useEffect(() => () => { if (saveTimer.current) clearTimeout(saveTimer.current); }, []);

  const armedOption = armed ? card.options[armed.index] ?? null : null;
  // The one tip for this card (docs/ONBOARDING.md, section 3), from what is on screen and what the person learned.
  const onboarding = useOnboarding();
  const tip: TipKind | null = onboarding.ready ? tipFor({
    pickIsSend: card.pick !== null && card.options[card.pick]?.kind === "send",
    armedSend: armedOption?.kind === "send",
    canHandOff: card.options.some((o) => o.kind === "handoff"),
    live,
    handled: handledCount,
  }, onboarding.view) : null;
  const learning = tip === "armed" || tip === "armedLive";
  const guardMs = learning ? ARM_GUARD_LEARNING_MS : ARM_GUARD_MS;
  // An Enter the guard ignored while the send tip shows says so, instead of looking like a broken key.
  const [early, setEarly] = useState(false);
  useEffect(() => { if (!early) return; const t = setTimeout(() => setEarly(false), 1400); return () => clearTimeout(t); }, [early]);
  const tooSoon = () => { if (learning) setEarly(true); };
  /** The armed button: a click or tap inside the guard is held like an early Enter, and says so on the button. */
  const confirmGuarded = () => {
    if (armed && Date.now() - armed.at < guardMs) { setEarly(true); return; }
    void confirm();
  };
  /** The answer a send option would send: its own text, or the edited text when it is the one showing. */
  const answerBody = (o: NextOption | null) => {
    if (!draft || !o || o.kind !== "send") return body;
    if (o.option === draft.shown || !draft.options) return body;
    return draft.options[o.option]?.body ?? body;
  };
  // Which answer the draft box shows: the armed one, else the one the draft holds.
  const showing = armedOption?.kind === "send" ? armedOption.option : draft?.shown ?? 0;
  const shownText = armedOption?.kind === "send" ? answerBody(armedOption) : body;

  const flush = async () => {
    if (saveTimer.current) { clearTimeout(saveTimer.current); saveTimer.current = null; }
    if (draft && body !== draft.body) await drafts.update.mutateAsync({ draftId: draft.id, body });
  };
  const onBodyChange = (v: string) => {
    setBody(v);
    if (!draft) return;
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => { saveTimer.current = null; drafts.update.mutate({ draftId: draft.id, body: v }); }, 600);
  };

  const fail = (title: string) => (e: Error) => { setBusy(false); toast({ title, detail: e.message, tone: "destructive" }); };
  const subject = row.subject || "(no subject)";

  /** Done, snooze, let in, screen out: the inbox's own action, with Undo by its button or Z. */
  const quick = (action: ThreadAction, title: string, what: Handled["what"]) => {
    act.mutate({ threadId: card.threadId, action }, { onError: fail("That did not stick") });
    const undo = offerUndo(() => {
      act.mutate({ threadId: card.threadId, action: { action: "undo" } }, { onError: (e) => toast({ title: "Could not undo", detail: e.message, tone: "destructive" }) });
      onRestore(card.threadId);
      setTimeout(() => toast({ title: "Back in Next", detail: subject }), 0);
    });
    toast({ title, detail: subject, actions: [{ label: "Undo", onClick: undo }] });
    onAnswered({ threadId: card.threadId, subject, who, what });
  };

  /** The second, deliberate key on an armed send or RSVP. */
  const discarded = !!draft && deferred.hidden === draft.id;
  const confirm = async () => {
    if (!armedOption || busy) return;
    const o = armedOption;
    if (o.kind === "send" && discarded) { setArmed(null); return; }
    if (o.kind === "send" && draft) {
      setBusy(true);
      try {
        await flush();
        if (draft.options && o.option !== draft.shown) await drafts.choose.mutateAsync({ draftId: draft.id, option: o.option });
      } catch (e) { fail("Not sent. Your draft is unchanged")(e as Error); return; }
      drafts.send.mutate(draft.id, {
        onSuccess: () => { setBusy(false); toast({ title: "Sent", detail: `to ${draft.to.join(", ")}` }); onAnswered({ threadId: card.threadId, subject, who, what: "sent" }); },
        onError: fail("Not sent. Your draft is unchanged"),
      });
      return;
    }
    if (o.kind === "rsvp") {
      setBusy(true);
      rsvp.mutate({ eventId: o.eventId, action: { response: o.response } }, {
        onSuccess: () => { setBusy(false); toast({ title: o.response === "accepted" ? "Going" : o.response === "declined" ? "Not going" : "Maybe", detail: "The organizer sees your answer." }); onAnswered({ threadId: card.threadId, subject, who, what: "answered" }); },
        onError: fail("RSVP not sent"),
      });
    }
  };

  const pickOption = (i: number) => {
    const o = card.options[i];
    if (!o || busy) return;
    setSnoozeOpen(false);
    switch (o.kind) {
      case "send":
      case "rsvp":
        // A draft discarded a moment ago is not sent while its Undo is open.
        if (o.kind === "send" && discarded) { toast({ title: "That draft is discarded", detail: "Press Z to bring it back." }); return; }
        // Never on one key: the first press shows exactly what will go, the second sends it.
        if (armed?.index === i) { if (Date.now() - armed.at >= guardMs) void confirm(); else tooSoon(); return; }
        setEditing(false);
        setArmed({ index: i, at: Date.now() });
        return;
      case "write":
        setArmed(null);
        drafts.write.mutate(o.instructions, { onError: fail("Could not write a draft") });
        return;
      case "offer_times":
        setArmed(null);
        setOfferOpen(true);
        return;
      case "open":
        setArmed(null);
        onOpen();
        return;
      case "edit":
        startEditing();
        return;
      case "answer":
        setArmed(null);
        if (answer.trim()) sendAnswer(); else answerRef.current?.focus();
        return;
      case "take_back":
        setArmed(null);
        takeBack();
        return;
      case "handoff":
        setArmed(null);
        // Hand off again: the dialog starts the new one with `replace`, and the one that came back gives way only
        // then (one live hand-off per thread). Closing the dialog leaves the card as it was.
        setHandoffAgain(!!(o.again && back));
        setHandoffOpen(true);
        return;
      case "done":
        setArmed(null);
        quick({ action: "done" }, "Done", "done");
        return;
      case "let_in":
        setArmed(null);
        quick({ action: "let_in" }, `Let in ${who}`, "let_in");
        return;
      case "screen_out":
        setArmed(null);
        quick({ action: "screen_out" }, `Screened out ${who}`, "screened_out");
        return;
      case "snooze":
        setArmed(null);
        setSnoozeOpen(true);
        return;
    }
  };
  /** Take it back: the thread is the person's again, in its lane. Undo resumes the hand-off. */
  const takeBack = () => {
    if (!back) return;
    const h = { id: back.id, threadId: card.threadId };
    handoffMut.cancel.mutate(h, {
      onSuccess: () => {
        const undo = offerUndo(() => handoffMut.resume.mutate(h));
        toast({ title: "Taken back", detail: "The thread is yours again", actions: [{ label: "Undo", onClick: undo }] });
      },
      onError: fail("Could not take it back"),
    });
  };
  /** Answer a stuck hand-off: Remail works on it again, so the card moves on. */
  const sendAnswer = () => {
    const text = answer.trim();
    if (!back || !text || handoffMut.answer.isPending) return;
    handoffMut.answer.mutate({ handoff: { id: back.id, threadId: card.threadId }, text }, {
      onSuccess: () => { setAnswer(""); toast({ title: "Remail has your answer", detail: "It is working on it again" }); onAnswered({ threadId: card.threadId, subject, who, what: "answered_remail" }); },
      onError: fail("Answer not sent"),
    });
  };
  const optionOf = (kind: NextOption["kind"], extra?: (o: NextOption) => boolean) => card.options.findIndex((o) => o.kind === kind && (!extra || extra(o)));
  const isOutlook = useMailbox().mailboxes.find((m) => m.id === mb)?.mailProvider === "outlook-mail";
  /** The send option the composer's Send arms (like its number does): the armed one, else the answer that shows. */
  const sendIndex = armed && card.options[armed.index]?.kind === "send" ? armed.index : card.options.findIndex((o) => o.kind === "send" && (!draft || o.option === draft.shown));
  /** Rewrite with an instruction, on the answer that shows. */
  const rewrite = (instruction: string) => new Promise<boolean>((resolve) => {
    drafts.write.mutate(instruction || undefined, {
      onSuccess: () => { setEditing(false); resolve(true); },
      onError: (e) => { toast({ title: "Could not rewrite", detail: `${e.message} Your draft and instruction are kept.`, tone: "destructive" }); resolve(false); },
    });
  });
  const changeRecipients = (n: { to: Attendee[]; cc: Attendee[]; bcc: Attendee[] }) => {
    if (!draft) return;
    if (n.to.length === 0) { toast({ title: "A reply needs someone in To" }); return; }
    setRecips(n);
    drafts.recipients.mutate({ draftId: draft.id, to: toEmails(n.to), cc: toEmails(n.cc), bcc: toEmails(n.bcc) }, {
      onError: (e) => { setRecips({ to: toAttendees(draft.to), cc: toAttendees(draft.cc), bcc: toAttendees(draft.bcc) }); toast({ title: "Recipients not changed", detail: e.message, tone: "destructive" }); },
    });
  };
  const startEditing = () => {
    if (!draft) { if (!drafts.write.isPending) drafts.write.mutate(undefined, { onError: fail("Could not write a draft") }); return; }
    setArmed(null);
    setEditing(true);
    setTimeout(() => { const el = textarea.current; if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); } }, 0);
  };

  const digits = Object.fromEntries(card.options.map((_, i) => [String(i + 1), () => pickOption(i)]));
  useKeys({
    ...digits,
    enter: () => {
      if (armed) { if (Date.now() - armed.at >= guardMs) void confirm(); else tooSoon(); return; }
      if (card.pick !== null) pickOption(card.pick);
    },
    "mod+enter": () => {
      if (armed) { confirmGuarded(); return; }
      // In the reply box the send key sends what is written, after showing it once: it arms first, like everywhere here.
      const i = draft ? card.options.findIndex((o) => o.kind === "send" && o.option === draft.shown) : -1;
      if (i >= 0) { (document.activeElement as HTMLElement | null)?.blur?.(); setEditing(false); setArmed({ index: i, at: Date.now() }); }
      else return false;
    },
    e: () => { const i = optionOf("done"); if (i >= 0) pickOption(i); else return false; },
    h: () => { const i = optionOf("snooze"); if (i >= 0) pickOption(i); },
    r: () => { if (back?.state === "stuck") answerRef.current?.focus(); else startEditing(); },
    "shift+h": () => { const i = optionOf("handoff"); if (i >= 0) pickOption(i); else return false; },
    o: () => onOpen(),
    y: () => { const i = optionOf("rsvp", (o) => o.kind === "rsvp" && o.response === "accepted"); if (i >= 0) pickOption(i); else return false; },
    n: () => { const i = optionOf("rsvp", (o) => o.kind === "rsvp" && o.response === "declined"); if (i >= 0) pickOption(i); else return false; },
    m: () => { const i = optionOf("rsvp", (o) => o.kind === "rsvp" && o.response === "tentative"); if (i >= 0) pickOption(i); else return false; },
    j: () => onMove(1),
    k: () => onMove(-1),
    z: () => { runUndo(); },
    escape: () => {
      if (armed) { setArmed(null); return; }
      // Remail is writing a draft for this card: leaving now would lose it.
      if (drafts.write.isPending) return;
      if (editing) { setEditing(false); (document.activeElement as HTMLElement | null)?.blur?.(); void flush(); return; }
      // In the answer box, Esc gives the keys back to the card; a second Esc leaves Next as it always has.
      if (document.activeElement === answerRef.current) { answerRef.current?.blur(); return; }
      onLeave();
    },
  }, { priority: 4, enabled: !snoozeOpen && !offerOpen && !handoffOpen });
  // Typing in the reply box: only the send key and Esc reach the card.
  useKeys({
    "mod+enter": () => {
      if (!editing || !draft) return false;
      const i = card.options.findIndex((o) => o.kind === "send" && o.option === draft.shown);
      if (i < 0) return false;
      textarea.current?.blur();
      setEditing(false);
      void flush();
      setArmed({ index: i, at: Date.now() });
    },
  }, { priority: 5, whileTyping: true, enabled: editing });

  const snoozeItems = snooze.map((s, i) => ({
    key: s.key, label: s.label, hint: String(i + 1),
    onSelect: () => { setSnoozeOpen(false); quick({ action: "snooze", until: s.until }, `Snoozed until ${s.label.toLowerCase()}`, "snoozed"); },
  }));
  const twoAnswers = !!draft?.options && draft.options.length > 1;
  const phone = useMedia("(max-width: 639px)");
  const coarse = useCoarsePointer();
  /** The docked row on a phone: the composer draws its own action row into it. */
  const [phoneRow, setPhoneRow] = useState<HTMLDivElement | null>(null);
  const phoneBar = phone && !!draft && !discarded && back?.state !== "stuck" && sendIndex >= 0;
  const sendLabel = armedOption?.kind === "send" ? `Send to ${firstName(row.from.name, row.from.email)}?` : null;

  return (
    <div className="flex min-h-0 flex-1 overflow-y-auto" data-next-card={card.threadId}>
      <article aria-label={`${who}: ${subject}`} className="fade-in mx-auto flex w-full max-w-[44rem] flex-col gap-4 px-4.5 py-6 max-sm:px-3">
        {back && (
          <HandoffNote
            handoff={back}
            answer={answer}
            setAnswer={setAnswer}
            answerRef={answerRef}
            onAnswer={sendAnswer}
            answering={handoffMut.answer.isPending}
          />
        )}
        {gone && <p role="note" className="rounded-md border border-border bg-faint px-3 py-2 text-xs text-muted-foreground">This thread changed since it was shown. Press J for the next one, or O to read it.</p>}

        <div className="flex flex-col gap-1.5">
          <div className="flex min-w-0 items-center gap-2 text-13">
            <Avatar name={who} size="sm" />
            <span className="min-w-0 truncate font-semibold">{who}</span>
            {card.mailbox && <span className="shrink-0 truncate text-xs text-muted-foreground">in {card.mailbox.label}</span>}
            <span className="ml-auto shrink-0 text-xs text-muted-foreground">{fmtRelative(row.lastMessageAt)}</span>
          </div>
          <h2 className="text-15 font-semibold leading-snug tracking-tight">{subject}</h2>
          <div className="flex flex-wrap items-center gap-1.5">
            {reason && (reason.guarded
              ? <Badge data-reason data-money tone="outline" title={reason.title} className="border-border-strong text-foreground">{reason.label}</Badge>
              : <Badge data-reason title={reason.title}>{reason.label}</Badge>)}
            {/* The lane, unless the chip already says it. */}
            {!(reason && ((reason.label === "VIP" && row.lane === "vip") || (reason.label === "New sender" && row.lane === "screener"))) && (
              <span className="text-11 text-muted-foreground">{LANE_LABEL[row.lane]}</span>
            )}
          </div>
        </div>

        {(card.happened || card.wants) && (
          <div className="flex flex-col gap-1.5 text-sm leading-[1.6]">
            {card.happened && <p data-next-happened>{card.happened}</p>}
            {card.wants && <p data-next-wants><span className="font-medium">They want:</span> {card.wants}</p>}
          </div>
        )}

        {tip && <Tip kind={tip} who={firstName(row.from.name, row.from.email)} early={early && learning} />}
        <span className="sr-only" aria-live="polite">{early && learning ? "Read it first, then press Enter again." : tip ? tipSpoken(tip, firstName(row.from.name, row.from.email), coarse) : ""}</span>
        <ol aria-label="Your options" className="flex flex-col gap-px" data-next-options>
          {card.options.map((o, i) => {
            const isPick = card.pick === i;
            const isArmed = armed?.index === i;
            return (
              <li key={o.id}>
                <button
                  type="button"
                  data-option={o.id}
                  data-pick={isPick || undefined}
                  data-armed={isArmed || undefined}
                  onClick={() => pickOption(i)}
                  className={cn(
                    "flex h-9 w-full items-center gap-2.5 rounded-md px-2 text-left text-13 transition-colors hover:bg-card-hover",
                    isArmed && "bg-card-hover",
                  )}
                >
                  <Kbd className="w-5 justify-center">{i + 1}</Kbd>
                  <span className={cn("min-w-0 flex-1 truncate", isPick && "font-medium")}>{o.label}</span>
                  {isPick && !isArmed && <span className="flex shrink-0 items-center gap-1 text-11 text-muted-foreground">Remail's pick <Kbd className="max-sm:hidden"><CornerDownLeft className="size-3" /></Kbd></span>}
                  {isArmed && !tip && <span className="flex shrink-0 items-center gap-1 text-11 font-medium text-foreground"><Kbd className="max-sm:hidden">↵</Kbd><span className="max-sm:hidden">again sends it</span><span className="sm:hidden">Tap again to send</span></span>}
                </button>
              </li>
            );
          })}
        </ol>
        {snoozeOpen && <Menu open={snoozeOpen} onClose={() => setSnoozeOpen(false)} title="Snooze until" className="w-44" items={snoozeItems} anchor={<span className="-mt-4 block" />} />}

        {draft && back?.state !== "stuck" && !discarded && (
          <div data-next-draft>
            <Composer
              mailboxId={mb}
              label="Draft"
              // Armed, the band below names everyone it goes to, in place of the chips.
              recipients={sendLabel ? undefined : {
                ...recips,
                editable: !isOutlook,
                lockedNote: isOutlook ? "Outlook replies go to the people on the thread." : undefined,
                onChange: changeRecipients,
              }}
              above={(
                <>
                  {/* Armed: one tinted band in place of the recipients, saying who it goes to. */}
                  {sendLabel && (
                    <p data-next-ready className="border-b border-accent/40 bg-accent/10 px-3 py-2 text-13">
                      <span className="font-medium">Ready to send to {recips.to.map((a) => a.email).join(", ")}</span>
                      {recips.cc.length > 0 && <>, Cc {recips.cc.map((a) => a.email).join(", ")}</>}
                      {recips.bcc.length > 0 && <>, Bcc {recips.bcc.map((a) => a.email).join(", ")}</>}.
                      {!tip && <> <span className="text-muted-foreground max-sm:hidden">Enter sends. Esc takes it back.</span><span className="text-muted-foreground sm:hidden">Tap Send again.</span></>}
                    </p>
                  )}
                  {twoAnswers && !sendLabel && (
                    <div data-answers className="flex flex-wrap items-center gap-x-2 gap-y-1.5 border-b border-border px-3 py-2">
                      <span className="text-11 text-muted-foreground">Two ways to answer</span>
                      {/* Switching shows the other answer; it never arms a send. */}
                      <Segmented
                        label="Which answer"
                        value={String(draft.shown)}
                        options={draft.options!.map((o, i) => ({ value: String(i), label: o.label, title: i === 0 ? "Remail's pick" : undefined }))}
                        onChange={(v) => { if (Number(v) !== draft.shown) void flush().then(() => drafts.choose.mutate({ draftId: draft.id, option: Number(v) })); }}
                        className="max-w-full"
                      />
                    </div>
                  )}
                </>
              )}
              // Read only unless you are editing; an armed send shows exactly the words that go.
              readOnly={!editing || armedOption?.kind === "send"}
              onReadOnlyClick={startEditing}
              body={editing && armedOption?.kind !== "send" ? body : shownText}
              onBodyChange={onBodyChange}
              onBodyBlur={() => void flush()}
              bodyRef={textarea}
              bodyLabel="Draft reply"
              below={draft.validator && !draft.validator.ok && showing === draft.shown ? (
                <p role="note" data-checks className="border-t border-border bg-warning-text/[0.06] px-3 py-2 text-xs"><span className="font-medium">Check before sending.</span> {draft.validator.reasons.join(" ")}</p>
              ) : undefined}
              rewrite={armedOption ? undefined : { onSubmit: rewrite, pending: drafts.write.isPending }}
              tools={armedOption ? undefined : (
                <Button size="sm" variant="ghost" icon={<PenLine />} onClick={startEditing} trailing={<Kbd className="max-sm:hidden">R</Kbd>}>Edit</Button>
              )}
              status={drafts.update.isError ? <SaveStatus state="error" onRetry={() => drafts.update.mutate({ draftId: draft.id, body })} /> : drafts.update.isPending ? <SaveStatus state="saving" onRetry={() => undefined} /> : null}
              menu={armedOption ? undefined : [
                { key: "save", label: `Save to ${isOutlook ? "Outlook" : "Gmail"} Drafts`, onSelect: () => void flush().then(() => drafts.save.mutate(draft.id, { onSuccess: () => toast({ title: `Saved to ${isOutlook ? "Outlook" : "Gmail"} Drafts`, detail: subject }), onError: fail("Not saved") })) },
                { key: "discard", label: "Discard", tone: "destructive", onSelect: () => { setEditing(false); setArmed(null); deferred.discard(draft.id, subject); } },
              ]}
              attachNote={sendLabel ? undefined : ATTACH_NOTE}
              secondary={sendLabel ? <Button size="sm" variant="ghost" onClick={() => setArmed(null)} trailing={<Kbd className="max-sm:hidden">Esc</Kbd>}>Not yet</Button> : undefined}
              primary={sendLabel ? {
                // A click or tap gets the same guard as Enter: one too soon after arming says so and sends nothing.
                label: early ? "Read it first" : sendLabel, keyHint: "↵", armed: true, loading: busy, onClick: confirmGuarded,
                title: "Sends what is shown. Esc takes it back.",
                attrs: { "data-next-send": "armed" },
              } : sendIndex >= 0 ? {
                // The first press arms, the way the numbered option does; the second sends. On a phone the docked
                // row names what it sends, as the option does.
                label: phoneBar ? card.options[sendIndex]?.label ?? "Send" : "Send", keyHint: card.pick === sendIndex ? "↵" : `${MOD} ↵`, onClick: () => pickOption(sendIndex),
                title: "Shows what will go, then a second press sends it",
                attrs: phoneBar ? { "data-next-phone-send": "" } : undefined,
              } : undefined}
              // On a phone the action row docks to the bottom of the card, so send stays in reach under a long draft.
              actionsTarget={phoneBar ? phoneRow : null}
              // While a send tip is on screen it says this already.
              footnote={sendLabel || tip !== null ? undefined : "Nothing sends until you press send twice."}
            />
          </div>
        )}
        {!draft && armedOption?.kind === "rsvp" && (
          <div role="alertdialog" aria-label="Send your answer?" className="flex flex-wrap items-center gap-1.5 rounded-lg border border-border-strong bg-card px-3 py-2 shadow-xs">
            <span className="min-w-0 flex-1 text-13">Send "{armedOption.label}" to the organizer?</span>
            <Button variant="primary" size="sm" autoFocus loading={busy} data-next-send="armed" onClick={confirmGuarded}>Send answer</Button>
            <Button size="sm" variant="ghost" onClick={() => setArmed(null)}>Not yet</Button>
          </div>
        )}
        {drafts.write.isPending && <p className="text-xs text-muted-foreground" aria-live="polite">Remail is writing a draft…</p>}

        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-11 text-muted-foreground">
          <button type="button" onClick={onOpen} className="flex items-center gap-1 font-medium text-foreground underline-offset-2 hover:underline" data-next-open>
            <ExternalLink className="size-3" /> Read the whole thread
          </button>
          <Kbd>O</Kbd>
          <span className="flex-1" />
          <button type="button" onClick={() => onMove(1)} className="flex items-center gap-1 hover:text-foreground">Skip for now <ArrowRight className="size-3" /></button>
          <Kbd>J</Kbd>
        </div>
        {/* On a phone the send action stays on screen while a long draft scrolls above it. Same two steps: the first
            tap gets it ready, the second sends. */}
        {phoneBar && <div ref={setPhoneRow} data-next-phone-actions className={cn("sticky bottom-0 z-10 -mx-3 -mb-6 border-t bg-background px-3 py-2", sendLabel ? "border-accent" : "border-border")} />}
      </article>
      <HandoffDialog
        mailboxId={mb}
        threadId={handoffOpen ? card.threadId : null}
        subject={subject}
        open={handoffOpen}
        again={handoffAgain}
        onClose={() => setHandoffOpen(false)}
        onHandedOff={() => onAnswered({ threadId: card.threadId, subject, who, what: "handed_off" })}
      />
      {draft && <OfferTimesPanel mailboxId={mb} threadId={card.threadId} open={offerOpen} onClose={() => setOfferOpen(false)} mode="offer" onInsert={(text) => {
        const next = `${body.trimEnd()}\n\n${text}`.replace(/\n{3,}/g, "\n\n");
        setBody(next);
        drafts.update.mutate({ draftId: draft.id, body: next });
        setOfferOpen(false);
      }} />}
    </div>
  );
}

/**
 * A thread that came back from Remail, in its own voice: the draft it wrote, the one question it has (answered right
 * here), or what it did. What it did step by step folds below, as in the Reader.
 */
function HandoffNote({ handoff, answer, setAnswer, answerRef, onAnswer, answering }: {
  handoff: NonNullable<NextCard["handoff"]>;
  answer: string; setAnswer: (v: string) => void; answerRef: React.RefObject<HTMLInputElement | null>; onAnswer: () => void; answering: boolean;
}) {
  const [logOpen, setLogOpen] = useState(false);
  const [focused, setFocused] = useState(false);
  const head = handoff.state === "ready_to_send" ? "Ready to send" : handoff.state === "stuck" ? "Remail needs you" : "Remail handed this back";
  const line = handoff.state === "stuck" ? handoff.question ?? handoff.note : handoff.state === "done" ? handoff.summary ?? handoff.note : handoff.note;
  return (
    <section data-next-handoff={handoff.state} aria-label="Back from Remail" className="flex flex-col gap-3 rounded-lg border border-border bg-card px-4 py-3.5">
      <div className="flex items-start gap-2.5">
        <Logo size={16} className="mt-0.5 shrink-0 text-foreground" />
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <p className="flex flex-wrap items-baseline gap-x-2 text-13">
            <span className="font-medium">{head}</span>
            <span className="min-w-0 truncate text-xs text-muted-foreground" title={handoff.goal}>{handoff.goal}</span>
          </p>
          {line && <p data-next-handoff-line className="text-sm leading-[1.55]">{line}</p>}
        </div>
      </div>
      {handoff.state === "stuck" && (
        <div className="flex flex-col gap-1.5">
          <form className="flex items-center gap-1.5" onSubmit={(e) => { e.preventDefault(); onAnswer(); }}>
            <Input ref={answerRef} data-next-answer value={answer} maxLength={300} onChange={(e) => setAnswer(e.target.value)} onFocus={() => setFocused(true)} onBlur={() => setFocused(false)} placeholder="Your answer" aria-label="Your answer to Remail" aria-describedby="next-answer-keys" className="h-8 min-w-0 flex-1" />
            <Button size="sm" variant="primary" type="submit" disabled={!answer.trim()} loading={answering} trailing={<Kbd className="max-sm:hidden">↵</Kbd>}>Answer</Button>
          </form>
          {/* Which keys are live right now: the box's, or the card's. */}
          <p id="next-answer-keys" data-next-answer-keys={focused ? "typing" : "card"} className="flex items-center gap-1 text-11 text-muted-foreground max-sm:hidden">
            {focused ? <><Kbd>Esc</Kbd> for keys</> : <><Kbd>R</Kbd> to answer</>}
          </p>
        </div>
      )}
      {handoff.log.length > 0 && <HandoffLog log={handoff.log} open={logOpen} onToggle={() => setLogOpen((v) => !v)} />}
    </section>
  );
}
