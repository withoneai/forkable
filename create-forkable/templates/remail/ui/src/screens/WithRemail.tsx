import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import type { HandoffListItem } from "@remail/core/api-types";
import { useMailboxId } from "@/lib/mailbox";
import { fmtNextCheck, useHandoffMutations, useHandoffs } from "@/lib/handoff";
import { useKeys } from "@/lib/keys";
import { toast } from "@/lib/toast";
import { offerUndo, runUndo } from "@/lib/undo";
import { cn, fmtRelative } from "@/lib/utils";
import { HandoffLog } from "@/components/handoff/HandoffCard";
import { Logo } from "@/components/Logo";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { EmptyState, LoadError } from "@/components/ui/EmptyState";
import { GroupLabel } from "@/components/ui/QuietLine";
import { Skeleton } from "@/components/ui/Skeleton";
import { Kbd } from "@/components/ui/Kbd";
import { useOnboarding } from "@/lib/onboarding";

/**
 * With Remail: every thread the person handed off. Working ones first, each with its job, what Remail waits for,
 * when it looks again, and what it did so far. Below them, the ones back in a lane and waiting on the person.
 * Take it back is one click, with Undo.
 */
export function WithRemail() {
  const mailboxId = useMailboxId();
  const nav = useNavigate();
  const q = useHandoffs(mailboxId);
  const mut = useHandoffMutations(mailboxId);
  const rows = q.data?.handoffs ?? [];
  const working = useMemo(() => rows.filter((r) => r.state === "working"), [rows]);
  const back = useMemo(() => rows.filter((r) => r.state !== "working"), [rows]);
  const ordered = useMemo(() => [...working, ...back], [working, back]);
  const [selId, setSelId] = useState<string | null>(null);
  const [openLogs, setOpenLogs] = useState<Set<string>>(new Set());
  const listRef = useRef<HTMLDivElement>(null);
  useEffect(() => { if (!selId || !ordered.some((r) => r.id === selId)) setSelId(ordered[0]?.id ?? null); }, [ordered, selId]);

  const step = (d: number) => {
    const i = ordered.findIndex((r) => r.id === selId);
    const next = ordered[Math.max(0, Math.min(ordered.length - 1, (i < 0 ? 0 : i) + d))];
    if (next) {
      setSelId(next.id);
      document.querySelector(`[data-handoff="${next.id}"]`)?.scrollIntoView({ block: "nearest" });
    }
  };
  const open = (r: HandoffListItem) => nav(`/thread/${encodeURIComponent(r.threadId)}`);
  const takeBack = (r: HandoffListItem) => mut.cancel.mutate(r, {
    onSuccess: () => {
      const undo = offerUndo(() => mut.resume.mutate(r));
      toast({ title: "Taken back", detail: `${r.subject} is in its lane again`, actions: [{ label: "Undo", onClick: undo }] });
    },
    onError: (e) => toast({ title: "Could not take it back", detail: e.message, tone: "destructive" }),
  });
  const checkNow = (r: HandoffListItem) => mut.check.mutate(r, {
    onSuccess: (h) => toast({ title: h.state === "working" ? "Remail looked again" : "Remail handed it back", detail: h.line }),
    onError: (e) => toast({ title: "Could not check now", detail: e.message, tone: "destructive" }),
  });
  const toggleLog = (id: string) => setOpenLogs((s) => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n; });

  // First visit: one line on what this place is, for the whole visit. Learned when the person leaves (docs/ONBOARDING.md).
  const onboarding = useOnboarding();
  const [firstVisit] = useState(() => onboarding.ready && !onboarding.has("withRemail") && !onboarding.view.tipsOff);
  const markRef = useRef(onboarding.mark);
  markRef.current = onboarding.mark;
  useEffect(() => () => { if (firstVisit) markRef.current({ learned: "withRemail" }); }, [firstVisit]);

  const sel = ordered.find((r) => r.id === selId);
  useKeys({
    j: () => step(1), arrowdown: () => step(1),
    k: () => step(-1), arrowup: () => step(-1),
    enter: () => { if (sel) open(sel); },
    z: () => { runUndo(); },
  });

  const press = (fn: () => void) => (e: React.MouseEvent) => { e.stopPropagation(); fn(); };
  const item = (r: HandoffListItem) => {
    const isSel = r.id === selId;
    const status = r.state === "working"
      ? `${r.line}${r.nextCheckAt ? ` · checks again ${fmtNextCheck(r.nextCheckAt)}` : ""}`
      : r.line;
    return (
      <div
        key={r.id}
        role="option"
        aria-selected={isSel}
        data-handoff={r.id}
        data-state={r.state}
        onMouseDown={() => setSelId(r.id)}
        onDoubleClick={() => open(r)}
        className={cn("group relative mx-1.5 flex cursor-default select-none items-start gap-3 rounded-md px-3 py-3 text-13 transition-colors duration-75", isSel ? "sm:bg-card-hover" : "sm:hover:bg-card-hover/60")}
      >
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <div className="flex min-w-0 items-baseline gap-x-3 @max-[720px]:flex-wrap @max-[720px]:gap-x-2">
            <span className="w-40 shrink-0 truncate font-medium @max-[720px]:w-auto">{r.from.name || r.from.email}</span>
            <button type="button" onClick={press(() => open(r))} className="min-w-0 flex-1 truncate text-left underline-offset-2 hover:underline @max-[720px]:basis-full">{r.subject}</button>
            {r.chip && <Badge data-reason className="shrink-0">{r.chip}</Badge>}
            <time className="tnum w-12 shrink-0 text-right text-11 text-muted-foreground" dateTime={r.lastMessageAt}>{fmtRelative(r.lastMessageAt)}</time>
          </div>
          <div className="flex flex-col gap-1.5 pl-[10.75rem] @max-[720px]:pl-0">
            <p className="text-xs text-muted-foreground"><span className="text-foreground">{r.goal}</span></p>
            <p data-handoff-status className="text-xs text-muted-foreground">{status}</p>
            <HandoffLog log={r.log} open={openLogs.has(r.id)} onToggle={() => toggleLog(r.id)} />
          </div>
        </div>
        <div className="-my-1 flex shrink-0 items-center gap-1">
          {r.state === "working" && (
            <Button size="sm" variant="ghost" data-check-now loading={mut.check.isPending && mut.check.variables?.id === r.id} onClick={press(() => checkNow(r))} className={cn(!isSel && "sm:opacity-0 sm:focus-visible:opacity-100 sm:group-hover:opacity-100")}>Check now</Button>
          )}
          <Button size="sm" data-take-back loading={mut.cancel.isPending && mut.cancel.variables?.id === r.id} onClick={press(() => takeBack(r))}>Take it back</Button>
        </div>
      </div>
    );
  };

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col" data-screen="with-remail">
      <header className="flex h-11 shrink-0 items-center gap-2 border-b border-border px-4.5">
        <h1 className="flex items-baseline gap-1.5 text-13 font-semibold tracking-tight">
          With Remail
          {working.length > 0 && <span className="tnum text-xs font-normal text-muted-foreground">{working.length}</span>}
        </h1>
      </header>
      {firstVisit && (
        <p role="note" data-tip="withRemail" className="fade-in flex items-start gap-2 border-b border-border bg-faint px-4.5 py-2 text-xs leading-relaxed">
          <Logo size={12} className="mt-0.5 shrink-0 text-foreground" />
          <span className="min-w-0 flex-1">Remail works on these and puts each one back in Next when it's done or needs you. <span className="whitespace-nowrap"><Kbd>G</Kbd> <Kbd>N</Kbd> goes back to Next.</span></span>
        </p>
      )}
      {q.isPending ? (
        <div role="status" aria-label="Loading" className="flex max-w-[60rem] flex-col py-1.5">
          {Array.from({ length: 3 }).map((_, i) => (
            <div key={i} className="mx-1.5 flex flex-col gap-2.5 px-3 py-3.5">
              <div className="flex items-center gap-3"><Skeleton className="h-2.5 w-32" /><Skeleton className="h-2.5 w-[40%]" /></div>
              <Skeleton className="h-2.5 w-[30%]" />
            </div>
          ))}
        </div>
      ) : q.isError && rows.length === 0 ? (
        <LoadError what="this list" error={q.error} onRetry={() => void q.refetch()} retrying={q.isFetching} className="flex-1" />
      ) : rows.length === 0 ? (
        <EmptyState
          icon={<Logo size={20} />}
          title="Nothing handed off."
          detail="Open a thread and press Shift H. Remail works it over the next days, drafts what is needed, and brings it back to you to send."
        />
      ) : (
        <div ref={listRef} role="listbox" tabIndex={0} aria-label="Handed off to Remail. J and K to move, Enter to open." className="@container min-h-0 flex-1 overflow-y-auto pb-6 outline-none">
          <div className="w-full max-w-[60rem]">
            {working.length > 0 && <GroupLabel count={working.length} className="px-4.5 pt-1">Remail is working on</GroupLabel>}
            {working.map(item)}
            {back.length > 0 && <GroupLabel count={back.length} className="px-4.5 pt-3">Back with you</GroupLabel>}
            {back.map(item)}
          </div>
        </div>
      )}
    </div>
  );
}
