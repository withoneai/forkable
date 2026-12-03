import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate, useParams } from "react-router-dom";
import { CheckCheck, ChevronDown, Inbox as InboxIcon, Keyboard, PenSquare, RefreshCw } from "lucide-react";
import type { InboxResponse, InboxRow, ThreadAction } from "@remail/core/api-types";
import { LANES, type Lane } from "@remail/core/types";
import { useMailbox, useMailboxId } from "@/lib/mailbox";
import { useChatOpen } from "@/lib/chatPanel";
import { useGoals, useVips, useAllInbox, useAllowed, useClosingMutations, useInbox, useSenderRuleMutations, useSenderRules, useSettings, useSettingsMutation, useSync, useSyncAll, useThread, useThreadAction } from "@/lib/queries";
import { firstTime, offerUndo, runUndo } from "@/lib/undo";
import { TodayRail } from "@/components/calendar/TodayRail";
import { useKeys } from "@/lib/keys";
import { onComposeRequest, onInboxCommand, openCheatsheet, openLaneSheet, setActiveLane, setFiledOpen, setInboxTarget, takeComposeRequest, useLaneState } from "@/lib/lane";
import { partial } from "@/lib/filing";
import { toast, type ToastAction } from "@/lib/toast";
import { cn, LANE_LABEL, useMedia } from "@/lib/utils";
import { Row, rowDomId } from "@/components/inbox/Row";
import { Reader } from "@/components/inbox/Reader";
import { ComposeDialog } from "@/components/inbox/ComposeDialog";
import { RowSkeleton, Skeleton } from "@/components/ui/Skeleton";
import { EmptyState, LoadError } from "@/components/ui/EmptyState";
import { Button } from "@/components/ui/Button";
import { IconButton } from "@/components/ui/IconButton";
import { Menu } from "@/components/ui/Menu";
import { GroupLabel, QuietLine } from "@/components/ui/QuietLine";
import { HandoffDialog } from "@/components/handoff/HandoffDialog";

const LANE_HINT: Record<Lane, string> = {
  vip: "People on your VIP list, and any thread a VIP joined.",
  goals: "Emails that move one of your goals. The chip says which.",
  reply: "Needs a reply from you, no goal match. Drafts are ready.",
  other: "Newsletters, receipts, notifications. Nothing waits here.",
  screener: "First-time senders. Let in or screen out once, remembered.",
};

const LANE_EMPTY: Record<Lane, string> = {
  vip: "No VIP is waiting on you.",
  goals: "Nothing moved a goal today.",
  reply: "Nobody is waiting on a reply.",
  other: "No newsletters or receipts right now.",
  screener: "No first-time senders to decide on.",
};

const LANE_EMPTY_DETAIL: Record<Lane, string> = {
  vip: "Mail from your VIPs lands here.",
  goals: "Mail that moves a goal lands here.",
  reply: "You're caught up.",
  other: "Newsletters and receipts land here.",
  screener: "First-time senders wait here until you let them in.",
};

function isLane(v: string | undefined): v is Lane { return !!v && (LANES as readonly string[]).includes(v); }

/** Lanes a thread can be moved into. New senders is where strangers wait, not a place to put mail. */
export const MOVE_LANES: Lane[] = ["vip", "goals", "reply", "other"];
/** After the click or key that raised it has dismissed the old toast. */
const later = (fn: () => void) => setTimeout(fn, 0);

/**
 * One lane. `all` is All inboxes: the same lane across every live mailbox,
 * where each thread opens and acts in its own account (its mailbox comes on
 * the row, or from the thread id, which is `${mailboxId}:${providerThreadId}`).
 */
export function Inbox({ all = false }: { all?: boolean }) {
  const mailboxId = useMailboxId();
  const { mailbox, mailboxes } = useMailbox();
  const mailName = mailbox?.mailProvider === "outlook-mail" ? "Outlook" : "Gmail";
  const nav = useNavigate();
  // An empty Goals or VIPs lane with nothing set up says how to set it up (docs/ONBOARDING.md, section 5).
  const goalCount = useGoals(mailboxId).data?.length;
  const vipCount = useVips(mailboxId).data?.length;
  const params = useParams<{ lane?: string; threadId?: string }>();
  const openId = params.threadId ?? null;
  const laneParam: Lane | null = isLane(params.lane) ? params.lane : null;
  const loc = useLocation();
  // A thread opened from this list carries its lane along; one opened from the palette, the brief or a link does not.
  const laneHint = isLane((loc.state as { lane?: string } | null)?.lane) ? (loc.state as { lane: Lane }).lane : null;
  const { last: storedLane } = useLaneState();

  // The mailbox of an open thread comes from its id (`${mailboxId}:${providerThreadId}`), so it is known before any list is.
  const openMailboxId = !all || !openId ? mailboxId : (mailboxes.some((m) => m.id === openId.split(":")[0]) ? openId.split(":")[0]! : mailboxId);
  const openThread = useThread(openMailboxId, openId);
  // One lane for the header, the rows and the sidebar. With a thread open and no lane in the URL it is the thread's own
  // lane, and until that is known nothing pretends: the list shows a skeleton, never whatever lane was open before.
  const lane: Lane | null = laneParam ?? openThread.data?.state.lane ?? laneHint ?? (openId && !openThread.isError ? null : storedLane);
  const listLane = lane ?? storedLane;
  // A closed thread is in no lane: it is read on its own, the sidebar points at Filed, and Back goes there.
  const openDone = !!openId && openThread.data?.state.threadId === openId && openThread.data.state.done;
  useEffect(() => { setActiveLane(openDone ? null : lane); setFiledOpen(openDone); }, [lane, openDone]);
  useEffect(() => () => setFiledOpen(false), []);

  const single = useInbox(mailboxId, listLane, !all && lane !== null);
  const allQ = useAllInbox(listLane, all && lane !== null);
  const inbox = all ? allQ : single;
  const raw = lane === null ? [] : inbox.data?.rows ?? [];
  // Pinned threads lead the lane. The server sorts them first; this keeps a pin made a moment ago in step.
  const rows = useMemo(() => [...raw.filter((r) => r.pinned), ...raw.filter((r) => !r.pinned)], [raw]);
  const pinnedCount = rows.filter((r) => r.pinned).length;
  const mailboxOf = useCallback((threadId: string | null): string => {
    if (!all || !threadId) return mailboxId;
    const row = rows.find((r) => r.threadId === threadId);
    if (row?.mailbox) return row.mailbox.id;
    const prefix = threadId.split(":")[0]!;
    return mailboxes.some((m) => m.id === prefix) ? prefix : mailboxId;
  }, [all, rows, mailboxId, mailboxes]);
  const sync = useSync(mailboxId);
  const syncAll = useSyncAll();
  const liveIds = mailboxes.filter((m) => m.source === "live" && m.status === "active").map((m) => m.id);

  const [selected, setSelected] = useState<string | null>(null);
  const [snoozeOpen, setSnoozeOpen] = useState(false);
  const [moveOpen, setMoveOpen] = useState(false);
  const [leaving, setLeaving] = useState<string[]>([]);
  const [clearing, setClearing] = useState(false);
  const [composeOpen, setComposeOpen] = useState(false);
  // Hand off to Remail (Shift H, the reader's menu, the palette): which thread the dialog is for.
  const [handoffFor, setHandoffFor] = useState<string | null>(null);
  // The palette's Compose command, from this screen or any other.
  useEffect(() => {
    const check = () => { if (takeComposeRequest()) setComposeOpen(true); };
    check();
    return onComposeRequest(check);
  }, []);
  const wide = useMedia("(min-width: 1280px)");
  // The person rail needs a screen with room to spare: under 1440px the mail itself gets the width.
  const roomy = useMedia("(min-width: 1440px)");
  const xxl = useMedia("(min-width: 1536px)");
  const chatOpen = useChatOpen();
  const settingsQ = useSettings(mailboxId);
  const settingsMut = useSettingsMutation(mailboxId);
  const showTodayRail = wide && !chatOpen && (settingsQ.data?.todayRail ?? true);
  const listRef = useRef<HTMLDivElement>(null);
  const closing = useClosingMutations(mailboxId);
  const senderRules = useSenderRules(mailboxId);
  const senderMut = useSenderRuleMutations(mailboxId);
  // U from the list opens the thread and asks there. The reader takes the request once.
  const [unsubAsk, setUnsubAsk] = useState<{ threadId: string; n: number } | null>(null);
  const filingMode = all ? "off" : settingsQ.data?.autoFile ?? "off";
  // A sign-in that cannot move mail: Done closes the thread here and says nothing about the mailbox.
  const canArchive = useAllowed(mailboxId, mailbox?.source === "live").archive;

  // With a thread open, the selection is that thread or nothing: a thread that is not in this list (done, snoozed)
  // never lights up somebody else's row.
  const selId = openId ? (rows.some((r) => r.threadId === openId) ? openId : null)
    : (selected && rows.some((r) => r.threadId === selected)) ? selected
    : rows[0]?.threadId ?? null;
  const selIndex = rows.findIndex((r) => r.threadId === selId);
  // Keys act on the open thread, else on the selected row.
  const target = openId ?? selId;
  // Actions run on the thread's own mailbox.
  const act = useThreadAction(mailboxOf(target));

  useEffect(() => {
    if (!selId) return;
    listRef.current?.querySelector<HTMLElement>(`[data-thread="${selId}"]`)?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [selId]);

  const open = useCallback((id: string) => nav(all ? `/all/thread/${id}` : `/thread/${id}`, { state: { lane: listLane } }), [nav, all, listLane]);
  // A thread opened from Next goes back to the same card there.
  const fromNext = (loc.state as { from?: string } | null)?.from === "next";
  const back = useCallback(() => nav(fromNext ? (all ? "/all/next" : "/next") : openDone ? "/filed" : all ? `/all/${listLane}` : `/inbox/${listLane}`), [nav, listLane, all, openDone, fromNext]);

  const move = useCallback((d: 1 | -1) => {
    if (rows.length === 0) return;
    const next = selIndex < 0 ? 0 : Math.max(0, Math.min(rows.length - 1, selIndex + d));
    const id = rows[next]!.threadId;
    // Moving by key puts the keyboard in the list, so the row shows its accent bar.
    if (document.activeElement === document.body || document.activeElement === null) listRef.current?.focus({ preventScroll: true });
    setSelected(id);
    if (openId) open(id);
  }, [rows, selIndex, openId, open]);

  /** A toast that can be taken back, by its button or by Z. */
  const undoable = useCallback((title: string, detail: string | undefined, undo: () => void, opts: { ttl?: number; before?: ToastAction } = {}) => {
    const run = offerUndo(undo);
    toast({ title, detail, ttl: opts.ttl, actions: [...(opts.before ? [opts.before] : []), { label: "Undo", onClick: run }] });
  }, []);

  const perform = useCallback((threadId: string, action: ThreadAction, label: string) => {
    const row = rows.find((r) => r.threadId === threadId) ?? openThread.data?.state;
    const subject = row?.subject ?? "";
    const from = row?.lane ?? listLane;
    const fail = (e: Error) => toast({ title: "That did not stick", detail: e.message, tone: "destructive" });
    /** The reverse action, then a word on where the thread went. */
    const reverse = (a: ThreadAction, said: string, then?: ThreadAction) => () => {
      act.mutate({ threadId, action: a }, {
        onSuccess: () => { if (then) act.mutate({ threadId, action: then }); },
        onError: (e) => toast({ title: "Could not undo", detail: e.message, tone: "destructive" }),
      });
      later(() => toast({ title: said }));
    };
    /** The row left the list: the selection, or the open thread, moves to its neighbour. */
    const stepOff = () => {
      const i = rows.findIndex((r) => r.threadId === threadId);
      const next = rows[i + 1] ?? rows[i - 1];
      if (openId === threadId) { if (next) { setSelected(next.threadId); open(next.threadId); } else back(); }
      else setSelected(next?.threadId ?? null);
    };

    /** The row folds away over 140ms, then the action runs. The selection has already moved on. */
    const leave = (run: () => void) => {
      if (!rows.some((r) => r.threadId === threadId)) { run(); return; }
      setLeaving((l) => [...l, threadId]);
      setTimeout(() => { run(); setLeaving((l) => l.filter((id) => id !== threadId)); }, 140);
    };
    if (leaving.includes(threadId)) return;

    switch (action.action) {
      case "pin":
      case "unpin": {
        const pinning = action.action === "pin";
        act.mutate({ threadId, action }, { onError: () => toast({ title: pinning ? "Not pinned" : "Not unpinned", detail: "Try again.", tone: "destructive" }) });
        undoable(pinning ? "Pinned" : "Unpinned", pinning && firstTime("pin") ? "stays on top and in your brief" : undefined, reverse({ action: pinning ? "unpin" : "pin" }, pinning ? "Unpinned" : "Pinned"));
        return;
      }
      case "move": {
        const prev = row?.manualLane ?? null;
        const back = reverse({ action: "move", lane: prev }, `Back in ${LANE_LABEL[from]}`);
        if (action.lane === null) {
          // Handed back to the rules: the server says where it lands.
          act.mutate({ threadId, action }, { onSuccess: (r) => undoable(`Remail sorted it into ${LANE_LABEL[r.lane]}`, undefined, back), onError: fail });
          return;
        }
        const to = action.lane;
        const who = row?.from.name || row?.from.email || "this sender";
        const email = row?.from.email.toLowerCase() ?? "";
        const hasRule = !email || (senderRules.data?.rules ?? []).some((o) => o.kind === "lane" && o.email.toLowerCase() === email);
        act.mutate({ threadId, action }, { onError: fail });
        const undo = offerUndo(back);
        const always = () => {
          act.mutate({ threadId, action: { action: "move", lane: to, always: true } }, { onError: fail });
          const undoRule = offerUndo(() => { senderMut.remove.mutate({ email, kind: "lane" }); back(); });
          later(() => toast({ title: `Mail from ${who} now goes to ${LANE_LABEL[to]}`, ttl: 10_000, actions: [{ label: "Manage", onClick: () => nav("/settings/filing") }, { label: "Undo", onClick: undoRule }] }));
        };
        toast(hasRule
          ? { title: `Moved to ${LANE_LABEL[to]}`, actions: [{ label: "Undo", onClick: undo }] }
          : { title: `Moved to ${LANE_LABEL[to]}`, detail: `Always for ${who}?`, ttl: 10_000, actions: [{ label: "Always", onClick: always }, { label: "Undo", onClick: undo }] });
        if (openId !== threadId && to !== from) stepOff();
        return;
      }
      case "done": {
        const archives = (settingsQ.data?.archiveOnDone ?? true) && !all && canArchive;
        const wasPinned = !!row?.pinned;
        leave(() => {
          act.mutate({ threadId, action }, {
            // Done on a pinned thread closes it and takes the pin off, so it leaves the brief too.
            onSuccess: (r) => {
              // New mail was on the thread that nobody had seen: Remail brought it in and left the thread open.
              if (!r.done) { toast({ title: "Still open", detail: "new mail just arrived on it", ttl: 10_000 }); return; }
              if (wasPinned) act.mutate({ threadId, action: { action: "unpin" } });
              if (archives && mailbox?.source === "live" && !r.archived) toast({ title: "Not archived", detail: `${mailName} did not answer. It is done here.`, tone: "destructive" });
            },
            onError: fail,
          });
          const first = archives && firstTime("done-archives");
          undoable("Done", wasPinned ? "unpinned" : first ? `Also archived in ${mailName}.` : subject,
            reverse({ action: "undo" }, `Back in ${LANE_LABEL[from]}`, wasPinned ? { action: "pin" } : undefined),
            first && !wasPinned ? { ttl: 10_000, before: { label: "Change", onClick: () => nav("/settings/general") } } : {});
        });
        stepOff();
        return;
      }
      case "undo": {
        // Brought back from the thread itself. When Remail had filed it, the sender can be kept out of filing for good.
        const who = row?.from.name || row?.from.email || "this sender";
        const email = row?.from.email.toLowerCase() ?? "";
        const ruled = !email || (senderRules.data?.rules ?? []).some((o) => o.kind === "neverFile" && o.email.toLowerCase() === email);
        const never = () => {
          act.mutate({ threadId, action: { action: "undo", always: true } }, { onError: fail });
          const undoRule = offerUndo(() => senderMut.remove.mutate({ email, kind: "neverFile" }));
          later(() => toast({ title: `Remail will never file mail from ${who}`, ttl: 10_000, actions: [{ label: "Manage", onClick: () => nav("/settings/filing") }, { label: "Undo", onClick: undoRule }] }));
        };
        act.mutate({ threadId, action }, { onError: fail });
        toast(row?.filedBy && !ruled
          ? { title: `Back in ${LANE_LABEL[from]}`, detail: `Always keep mail from ${who}?`, ttl: 10_000, actions: [{ label: "Always", onClick: never }] }
          : { title: label || `Back in ${LANE_LABEL[from]}`, detail: subject });
        return;
      }
      case "snooze":
      case "screen_out":
      case "let_in":
        leave(() => {
          act.mutate({ threadId, action }, { onError: fail });
          undoable(label, subject, reverse({ action: "undo" }, `Back in ${LANE_LABEL[from]}`));
        });
        stepOff();
        return;
      default:
        act.mutate({ threadId, action }, { onError: fail });
        toast({ title: label, detail: subject });
    }
  }, [rows, openThread.data, act, openId, open, back, listLane, undoable, senderRules.data, senderMut.remove, settingsQ.data, all, mailbox, mailName, nav, canArchive, leaving]);

  const togglePin = useCallback((threadId: string) => {
    const row = rows.find((r) => r.threadId === threadId) ?? openThread.data?.state;
    if (row) perform(threadId, { action: row.pinned ? "unpin" : "pin" }, "");
  }, [rows, openThread.data, perform]);

  // ---- Clear lane: Other only. Pinned threads and open money stay. -------------------
  const canClear = !all && lane === "other" && rows.length >= 2;
  const clearLane = useCallback(() => {
    if (!canClear || clearing) return;
    // A paid receipt or a signed notice is finished business and clears with the rest. Money that is still open stays.
    const ids = rows.filter((r) => !r.pinned && !r.moneyOpen).map((r) => r.threadId);
    const kept = rows.length - ids.length;
    if (ids.length === 0) { toast({ title: "Nothing to clear", detail: "What is left is pinned or has money still open." }); return; }
    setClearing(true);
    setLeaving(ids);
    // Rows fold away top to bottom, then the lane is cleared in one call.
    setTimeout(() => {
      closing.clearLane.mutate({ lane: "other", threadIds: ids }, {
        onSuccess: (r) => {
          const n = r.threadIds.length;
          const undo = () => {
            closing.undoThreads.mutate(r.threadIds, { onError: (e) => toast({ title: "Could not undo", detail: e.message, tone: "destructive" }) });
            later(() => toast({ title: "Back in Other" }));
          };
          const archived = (settingsQ.data?.archiveOnDone ?? true) ? `archived in ${mailName}` : undefined;
          // The answer can be shorter than what was sent: a thread with mail nobody has seen stays. Undo covers what was cleared.
          if (n < ids.length) {
            const said = partial(n, ids.length, "cleared");
            if (n === 0) toast({ ...said, ttl: 10_000 }); else undoable(said.title, said.detail, undo, { ttl: 10_000 });
            return;
          }
          undoable(`Cleared ${n} from Other`, kept > 0 ? `kept ${kept} that ${kept === 1 ? "is" : "are"} pinned or ${kept === 1 ? "has" : "have"} money still open` : archived, undo, { ttl: 10_000 });
        },
        onError: (e) => toast({ title: "Lane not cleared", detail: e.message, tone: "destructive" }),
        onSettled: () => { setClearing(false); setLeaving([]); },
      });
    }, Math.min(400, 140 + ids.length * 20));
  }, [canClear, clearing, rows, closing.clearLane, closing.undoThreads, undoable, settingsQ.data, mailName]);

  // ---- Suggest mode: one quiet line in a lane that holds candidates ------------------
  // A held suggestion (`fileHold`) is one Remail will never act on by itself, in any mode: it is left out of File all.
  const candidates = filingMode === "suggest" ? rows.filter((r) => r.autoFile && !r.fileHold) : [];
  const held = filingMode === "off" ? [] : rows.filter((r) => r.autoFile && r.fileHold);
  const fileAll = () => {
    const ids = candidates.map((r) => r.threadId);
    closing.file.mutate(ids, {
      onSuccess: (r) => {
        const n = r.threadIds.length;
        const said = n < ids.length ? partial(n, ids.length, "filed") : { title: `Filed ${n}`, detail: "see them in Filed" };
        if (n === 0) { toast({ ...said, ttl: 10_000 }); return; }
        undoable(said.title, said.detail, () => {
          closing.undoFiled.mutate({ threadIds: r.threadIds });
          later(() => toast({ title: `Back in ${LANE_LABEL[listLane]}` }));
        }, { ttl: 10_000 });
      },
      onError: (e) => toast({ title: "Not filed", detail: e.message, tone: "destructive" }),
    });
  };

  const askUnsubscribe = useCallback((threadId: string) => {
    setUnsubAsk((a) => ({ threadId, n: (a?.n ?? 0) + 1 }));
    if (openId !== threadId) open(threadId);
  }, [openId, open]);

  // The palette's commands for the thread the keyboard is on.
  const targetRow = rows.find((r) => r.threadId === target) ?? (openId && openThread.data?.state.threadId === openId ? openThread.data.state : undefined);
  // Not offered twice: a sender you unsubscribed from has a rule, and the thread says "Unsubscribed" instead.
  const unsubscribedFrom = (email: string) => (senderRules.data?.rules ?? []).some((r) => r.kind === "unsubscribed" && r.email.toLowerCase() === email.toLowerCase());
  const canUnsub = openId && openThread.data?.state.threadId === openId
    ? openThread.data.unsubscribe.available && !openThread.data.state.done && !unsubscribedFrom(openThread.data.state.from.email)
    : !!targetRow?.canUnsubscribe;
  useEffect(() => {
    setInboxTarget(targetRow && !all ? { threadId: targetRow.threadId, sender: targetRow.from.name || targetRow.from.email, pinned: targetRow.pinned, canUnsubscribe: !!canUnsub, lane: targetRow.lane } : null);
  }, [targetRow?.threadId, targetRow?.pinned, targetRow?.from.name, targetRow?.from.email, targetRow?.lane, canUnsub, all]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => setInboxTarget(null), []);

  // The lane the thread is in is listed, greyed, so the digits never shift: 1 is always VIPs.
  const rowLane = targetRow?.lane ?? null;
  const moveItems = [
    ...MOVE_LANES.map((l, i) => ({ key: l, label: LANE_LABEL[l], disabled: l === rowLane, hint: l === rowLane ? "Here" : String(i + 1), onSelect: () => { if (target) perform(target, { action: "move", lane: l }, ""); } })),
    ...((rows.find((r) => r.threadId === target) ?? openThread.data?.state)?.manualLane
      ? [{ key: "rules", label: "Let Remail decide", hint: "5", onSelect: () => { if (target) perform(target, { action: "move", lane: null }, ""); } }]
      : []),
  ];
  // The lane menu sits on the selected row when no thread is open; an open thread carries it in its header.
  const [moveAt, setMoveAt] = useState<{ top: number; left: number } | null>(null);
  const openMove = () => {
    if (!target) return;
    if (!openId) {
      const el = listRef.current?.querySelector<HTMLElement>(`[data-thread="${target}"]`);
      const r = el?.getBoundingClientRect();
      setMoveAt(r ? { top: r.bottom - 6, left: Math.min(r.left + 176, window.innerWidth - 200) } : null);
    }
    setMoveOpen(true);
  };

  useEffect(() => onInboxCommand((c) => {
    if (!target) return;
    if (c.kind === "pin") togglePin(target);
    else if (c.kind === "unsubscribe") askUnsubscribe(target);
    else if (c.kind === "handoff") setHandoffFor(target);
    else if (c.lane) perform(target, { action: "move", lane: c.lane }, "");
    else setTimeout(openMove, 0);
  }));

  useKeys({
    j: () => move(1),
    arrowdown: () => move(1),
    k: () => move(-1),
    arrowup: () => move(-1),
    enter: () => { if (selId && !openId) open(selId); },
    escape: () => { if (moveOpen) setMoveOpen(false); else if (snoozeOpen) setSnoozeOpen(false); else if (openId) back(); },
    e: () => { if (target) perform(target, { action: "done" }, "Done"); },
    h: () => { if (target) { if (!openId) open(target); setSnoozeOpen(true); } },
    v: () => { if (target) perform(target, { action: "add_vip", tier: "key" }, "Added as a VIP"); },
    "shift+e": () => clearLane(),
    p: () => { if (target) togglePin(target); },
    "shift+m": () => openMove(),
    z: () => { runUndo(); },
    "shift+u": () => { if (target) perform(target, { action: "move", lane: "other" }, "Moved to Other"); },
    // Unsubscribe asks once, in the thread. From the list it opens the thread first. An open thread answers U itself.
    u: () => { if (openId || !target || all) return false; askUnsubscribe(target); },
    "\\": () => settingsMut.mutate({ todayRail: !(settingsQ.data?.todayRail ?? true) }),
    // "C" is Calendar's New event; Compose uses W (Write) so the two never share a letter.
    w: () => setComposeOpen(true),
    // Hand off to Remail. H alone is Snooze; Shift H hands the thread to Remail to work over the next days.
    "shift+h": () => { if (target) setHandoffFor(target); },
  });

  const count = lane === null ? 0 : inbox.data?.counts?.[lane] ?? rows.length;
  const title = lane === null ? "Loading" : LANE_LABEL[lane];
  const syncing = all ? syncAll.isPending : sync.isPending;
  const busy = syncing || !!inbox.data?.syncing;
  const runSync = () => (all ? syncAll.mutate(liveIds) : sync.mutate());

  return (
    <div className="flex min-h-0 min-w-0 flex-1 overflow-hidden">
      <section
        aria-label={`${title} lane`}
        className={cn(
          "@container flex min-h-0 min-w-0 flex-col",
          // With a thread open the list is a column beside it. With the assistant docked too, it waits for a wide screen:
          // the mail keeps a readable measure before the list keeps its place. A closed thread is read on its own.
          openDone ? "hidden"
            : openId ? cn("hidden w-85 shrink-0 border-r border-border", chatOpen ? "2xl:flex 2xl:w-95" : "lg:flex xl:w-95")
            : "flex flex-1",
        )}
      >
        <header className="flex h-11 shrink-0 items-center gap-2 border-b border-border px-4.5 max-sm:pr-3">
          {lane === null ? (
            <Skeleton className="h-2.5 w-20" />
          ) : (
            <h1 className="flex min-w-0 items-baseline gap-1.5 text-13 font-semibold tracking-tight" title={LANE_HINT[lane]}>
              {/* On a phone the title is how you change lanes: it opens the same sheet as the Inbox tab. */}
              <button type="button" onClick={openLaneSheet} aria-haspopup="dialog" aria-label={`${LANE_LABEL[lane]}. Change lane`} className="-mx-1.5 flex h-9 min-w-0 items-center gap-1 rounded-md px-1.5 active:bg-card-hover sm:hidden">
                <span className="truncate">{LANE_LABEL[lane]}</span>
                <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" />
              </button>
              <span className="truncate max-sm:hidden">{LANE_LABEL[lane]}</span>
              {count > 0 && <span className="tnum text-xs font-normal text-muted-foreground">{count}</span>}
            </h1>
          )}
          {all && <span className="shrink-0 text-xs text-muted-foreground">All inboxes</span>}
          <span className="flex-1" />
          {canClear && !openId && (
            <Button variant="ghost" size="sm" icon={<CheckCheck />} loading={clearing} onClick={clearLane} title="Clear lane (Shift E). Pinned threads and open money stay." data-clear-lane>
              {clearing ? "Clearing" : "Clear lane"}
            </Button>
          )}
          {!openId && <IconButton label="Shortcuts" hint="?" size="sm" className="max-sm:hidden" onClick={openCheatsheet}><Keyboard /></IconButton>}
          <IconButton label={busy ? "Syncing" : "Sync now"} size="sm" onClick={runSync} disabled={syncing}>
            <RefreshCw className={cn(busy && "animate-spin")} />
          </IconButton>
          {!openId && (
            <Button variant="primary" size="sm" icon={<PenSquare />} onClick={() => setComposeOpen(true)} title="Compose (W)">
              Compose
            </Button>
          )}
        </header>
        {!all && healthText(single.data?.health)
          ? <QuietLine tone="warning" actions={[{ label: "Details", onClick: () => nav("/settings/advanced") }]}>{healthText(single.data?.health)}</QuietLine>
          : candidates.length > 0 ? (
            <QuietLine data-filing-line actions={[{ label: "Review", onClick: () => nav("/filed/suggested") }, { label: candidates.length === 1 ? "File it" : "File all", onClick: fileAll, disabled: closing.file.isPending, hideOnPhone: true }]}>
              Remail would file {candidates.length === rows.length ? (rows.length === 1 ? "this one" : `all ${rows.length} of these`) : `${candidates.length} of these`}.
            </QuietLine>
          ) : held.length > 0 && (
            <QuietLine data-filing-line="held" actions={[{ label: "Review", onClick: () => nav("/filed/suggested") }]}>
              {held.length === 1 ? `Remail thinks "${held[0]!.subject}" is finished.` : `Remail thinks ${held.length} of these are finished.`}
            </QuietLine>
          )}
        {inbox.isError && rows.length > 0 && (
          <QuietLine actions={[{ label: "Retry", onClick: () => void inbox.refetch() }]}>Could not refresh. Showing what was loaded before.</QuietLine>
        )}
        <div
          ref={listRef}
          role="listbox"
          tabIndex={0}
          aria-label={`${title} threads. J and K to move, Enter to open.`}
          aria-activedescendant={selId ? rowDomId(selId) : undefined}
          className="min-h-0 flex-1 overflow-y-auto py-1.5 outline-none"
        >
          {lane === null || inbox.isPending ? (
            <RowSkeleton count={10} />
          ) : inbox.isError && rows.length === 0 ? (
            <LoadError what="this lane" error={inbox.error} onRetry={() => void inbox.refetch()} retrying={inbox.isFetching} />
          ) : rows.length === 0 && !all && !inbox.data?.judging && ((lane === "goals" && goalCount === 0) || (lane === "vip" && vipCount === 0)) ? (
            lane === "goals" ? (
              <div data-lane-empty="no-goals"><EmptyState icon={<InboxIcon />} title="No goals yet" detail="Mail that moves a goal goes on top. Add your first one.">
                <Button size="sm" className="mt-3" onClick={() => nav("/settings/goals")}>Add a goal</Button>
              </EmptyState></div>
            ) : (
              <div data-lane-empty="no-vips"><EmptyState icon={<InboxIcon />} title="No VIPs yet" detail="Mail from the people you pick always goes here.">
                <Button size="sm" className="mt-3" onClick={() => nav("/settings/vips")}>Add a VIP</Button>
              </EmptyState></div>
            )
          ) : rows.length === 0 ? (
            <EmptyState
              icon={<InboxIcon />}
              title={inbox.data?.judging ? `Sorting ${inbox.data.judging} more` : lane === "other" && closing.clearLane.isSuccess ? "Other is clear." : LANE_EMPTY[lane]}
              detail={inbox.data?.judging ? "Rows land here as Remail sorts them." : LANE_EMPTY_DETAIL[lane]}
            />
          ) : (
            // Keyed by lane: a new lane's rows fade in over 120ms, the list itself does not move.
            <div key={listLane} className="fade-in">
              {pinnedCount > 0 && <GroupLabel data-group="pinned" className="px-4.5">Pinned</GroupLabel>}
              {rows.map((r: InboxRow, i) => {
                const at = leaving.indexOf(r.threadId);
                return (
                  <div key={r.threadId} className={at >= 0 ? "row-leave" : undefined} style={at >= 0 ? { animationDelay: `${Math.min(at * 20, 260)}ms` } : undefined}>
                    {/* A hairline closes the pinned group. The rest carries no label of its own. */}
                    {pinnedCount > 0 && i === pinnedCount && <div aria-hidden className="mx-4.5 my-1.5 h-px bg-border" />}
                    <Row
                      row={r}
                      lane={lane}
                      selected={r.threadId === selId}
                      open={r.threadId === openId}
                      onSelect={() => setSelected(r.threadId)}
                      onOpen={() => open(r.threadId)}
                      onPin={all ? undefined : () => togglePin(r.threadId)}
                      account={all ? r.mailbox?.address ?? r.mailbox?.label : undefined}
                    />
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </section>

      {openId ? (
        <Reader
          key={openMailboxId}
          mailboxId={openMailboxId}
          threadId={openId}
          onBack={back}
          onAct={(action, label) => perform(openId, action, label)}
          onRetry={() => void openThread.refetch()}
          snoozeOpen={snoozeOpen}
          setSnoozeOpen={setSnoozeOpen}
          moveOpen={moveOpen}
          setMoveOpen={(v) => (v ? openMove() : setMoveOpen(false))}
          moveItems={moveItems}
          onPin={() => togglePin(openId)}
          onHandOff={() => setHandoffFor(openId)}
          unsubscribeAsk={unsubAsk?.threadId === openId ? unsubAsk.n : 0}
          showPerson={roomy && !chatOpen}
          standalone={openDone || (chatOpen && !xxl)}
        />
      ) : showTodayRail ? (
        <TodayRail mailboxId={mailboxId} />
      ) : null}
      {!openId && moveAt && (
        <div className="fixed z-40" style={{ top: moveAt.top, left: moveAt.left }}>
          <Menu open={moveOpen} onClose={() => setMoveOpen(false)} items={moveItems} title="Move to" className="mt-0 w-44" anchor={<span aria-hidden />} />
        </div>
      )}
      <ComposeDialog mailboxId={mailboxId} open={composeOpen} onClose={() => setComposeOpen(false)} />
      <HandoffDialog
        mailboxId={handoffFor && handoffFor === openId ? openMailboxId : (rows.find((r) => r.threadId === handoffFor) as { mailbox?: { id: string } } | undefined)?.mailbox?.id ?? mailboxId}
        threadId={handoffFor}
        subject={(rows.find((r) => r.threadId === handoffFor) ?? (openThread.data?.state.threadId === handoffFor ? openThread.data.state : undefined))?.subject}
        open={handoffFor !== null}
        onClose={() => setHandoffFor(null)}
        onHandedOff={() => { if (handoffFor === openId) back(); }}
      />
    </div>
  );
}

/** What to say when Remail is behind: no sync in two hours, sorting down, or the last check found a gap. Null when all is well. */
function healthText(health: InboxResponse["health"] | undefined): string | null {
  if (!health) return null;
  const r = health.reconcile;
  const behind = (r?.missing ?? 0) + (r?.stuck ?? 0);
  return health.jevDownSince
    ? health.jevFallback
      ? "Sorting is running in a backup mode. New mail gets no drafts and is marked Check."
      : `Sorting is paused. ${health.held ? `${health.held} new ${health.held === 1 ? "email waits" : "emails wait"}` : "New mail waits"} unsorted instead of being guessed.`
    : health.stale
      ? "Remail has not checked for new mail in over two hours. Some may be missing."
      : behind > 0
        ? `Remail is catching up on ${behind} ${behind === 1 ? "email" : "emails"}.`
        : null;
}
