import { useRef, useState, type DragEvent, type KeyboardEvent } from "react";
import { GripVertical, Pause, Play, Plus, Trash2 } from "lucide-react";
import type { ApiGoal, GoalRejudge } from "@remail/core/api-types";
import { useMailboxId } from "@/lib/mailbox";
import { useGoalMutations, useGoals } from "@/lib/queries";
import { toast } from "@/lib/toast";
import { offerUndo } from "@/lib/undo";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { ConfirmButton } from "@/components/ui/ConfirmButton";
import { EmptyState, LoadError } from "@/components/ui/EmptyState";
import { Input, Textarea } from "@/components/ui/Input";
import { Slider } from "@/components/ui/Slider";
import { Skeleton } from "@/components/ui/Skeleton";
import { SectionTitle } from "./SettingsLayout";

/** The same words onboarding uses for the 0 to 10 weight. */
const priorityLabel = (w: number) => (w >= 8 ? "High" : w >= 5 ? "Medium" : "Low");
const AREA = "min-h-[3.25rem] resize-none bg-card [field-sizing:content]";

export function GoalsSettings() {
  const mailboxId = useMailboxId();
  const q = useGoals(mailboxId);
  const m = useGoalMutations(mailboxId);
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState({ title: "", detail: "" });
  // What the last change set in motion: how many open threads Remail is sorting again.
  const [resort, setResort] = useState<GoalRejudge | null>(null);
  const heard = (g: ApiGoal) => { if (g.rejudge && g.rejudge.queued > 0) setResort(g.rejudge); };
  // Your order. Drag a row by its handle, or focus the handle and press the arrow keys.
  const [dragging, setDragging] = useState<string | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const [said, setSaid] = useState("");
  const handles = useRef(new Map<string, HTMLButtonElement>());
  const ids = (q.data ?? []).map((g) => g.id);
  const titleOf = (id: string) => q.data?.find((g) => g.id === id)?.title ?? "Goal";
  const saveOrder = (next: string[], opts: { quiet?: boolean } = {}) => {
    const before = ids;
    if (next.join() === before.join()) return;
    m.reorder.mutate(next, { onError: (e) => toast({ title: "Could not save the order", detail: e.message, tone: "destructive" }) });
    if (opts.quiet) return;
    const undo = offerUndo(() => m.reorder.mutate(before));
    toast({ title: "Goal order saved", detail: "The Goals lane follows it.", actions: [{ label: "Undo", onClick: undo }] });
  };
  const move = (id: string, to: number) => {
    const from = ids.indexOf(id);
    if (from < 0 || to < 0 || to >= ids.length || to === from) return null;
    const next = [...ids];
    next.splice(from, 1);
    next.splice(to, 0, id);
    return next;
  };
  const onHandleKey = (e: KeyboardEvent<HTMLButtonElement>, id: string) => {
    const from = ids.indexOf(id);
    const to = e.key === "ArrowUp" ? from - 1 : e.key === "ArrowDown" ? from + 1 : e.key === "Home" ? 0 : e.key === "End" ? ids.length - 1 : null;
    if (to === null) return;
    e.preventDefault();
    const next = move(id, to);
    if (!next) return;
    saveOrder(next);
    setSaid(`${titleOf(id)} is now number ${next.indexOf(id) + 1} of ${next.length}.`);
    requestAnimationFrame(() => handles.current.get(id)?.focus());
  };
  const drop = (target: string) => {
    const from = dragging;
    setDragging(null);
    setOver(null);
    if (!from || from === target) return;
    const next = move(from, ids.indexOf(target));
    if (!next) return;
    saveOrder(next);
    setSaid(`${titleOf(from)} is now number ${next.indexOf(from) + 1} of ${next.length}.`);
  };

  const add = () => {
    if (!draft.title.trim()) return;
    m.create.mutate({ title: draft.title.trim(), detail: draft.detail.trim(), weight: 7 }, {
      onSuccess: (g) => { setDraft({ title: "", detail: "" }); setAdding(false); heard(g); toast({ title: "Goal added", detail: "New mail is sorted against it from now on." }); },
      onError: (e) => toast({ title: "Could not add the goal", detail: e.message, tone: "destructive" }),
    });
  };

  return (
    <div className="flex flex-col gap-2">
      <SectionTitle hint="A title and one line about what counts. Drag to put them in order, or focus a handle and use the arrow keys. Your first goal ranks first in the Goals lane.">
        <Button size="sm" icon={<Plus />} onClick={() => setAdding(true)} disabled={(q.data?.length ?? 0) >= 7}>Add goal</Button>
      </SectionTitle>

      {adding && (
        <form className="slide-up flex flex-col gap-2 rounded-lg border border-border bg-card p-3" onSubmit={(e) => { e.preventDefault(); add(); }}>
          <Input autoFocus placeholder="Title" value={draft.title} onChange={(e) => setDraft({ ...draft, title: e.target.value })} aria-label="Goal title" />
          <Textarea placeholder="What counts, and what does not." value={draft.detail} onChange={(e) => setDraft({ ...draft, detail: e.target.value })} aria-label="Goal detail" className={AREA} />
          <div className="flex justify-end gap-1.5">
            <Button size="sm" variant="ghost" onClick={() => setAdding(false)}>Cancel</Button>
            <Button size="sm" variant="primary" type="submit" loading={m.create.isPending} disabled={!draft.title.trim()}>Add</Button>
          </div>
        </form>
      )}

      {resort && (
        <p role="status" data-resort className="fade-in text-xs text-muted-foreground">
          Re-sorting <span className="tnum">{resort.queued}</span> open {resort.queued === 1 ? "thread" : "threads"}.
          {resort.skipped > 0 && <> <span className="tnum">{resort.skipped}</span> older or closed {resort.skipped === 1 ? "one keeps its" : "ones keep their"} place.</>}
        </p>
      )}

      {q.isPending && <Skeleton className="h-80 w-full rounded-lg" />}
      {q.isError && !q.data && <LoadError what="your goals" error={q.error} onRetry={() => void q.refetch()} retrying={q.isFetching} className="rounded-lg border border-border bg-card py-10" />}
      {q.data && q.data.length > 0 && (
        <ol aria-label="Your goals, most important first" data-goal-order className="divide-y divide-border rounded-lg border border-border bg-card">
          {q.data.map((g, i) => (
            <li
              key={g.id}
              data-goal-row={g.id}
              onDragOver={(e: DragEvent) => { if (dragging) { e.preventDefault(); if (over !== g.id) setOver(g.id); } }}
              onDragLeave={() => { if (over === g.id) setOver(null); }}
              onDrop={(e: DragEvent) => { e.preventDefault(); drop(g.id); }}
              className={cn("relative transition-colors", dragging === g.id && "opacity-50", over === g.id && dragging !== g.id && "bg-card-hover")}
            >
              <GoalRow
                g={g}
                rank={i + 1}
                count={q.data!.length}
                handleRef={(el) => { if (el) handles.current.set(g.id, el); else handles.current.delete(g.id); }}
                onHandleKey={(e) => onHandleKey(e, g.id)}
                onDragStart={(e) => { setDragging(g.id); e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", g.id); }}
                onDragEnd={() => { setDragging(null); setOver(null); }}
                onPatch={(patch) => m.update.mutate({ goalId: g.id, patch }, { onSuccess: heard })}
                onDelete={() => m.remove.mutate(g.id)}
              />
            </li>
          ))}
        </ol>
      )}
      <p aria-live="polite" className="sr-only" data-order-said>{said}</p>
      {q.data?.length === 0 && !adding && (
        <EmptyState title="No goals yet." detail="Add one and mail that moves it lands in the Goals lane." className="rounded-lg border border-border bg-card py-10" />
      )}
    </div>
  );
}

interface RowProps {
  g: ApiGoal;
  rank: number;
  count: number;
  handleRef: (el: HTMLButtonElement | null) => void;
  onHandleKey: (e: KeyboardEvent<HTMLButtonElement>) => void;
  onDragStart: (e: DragEvent<HTMLButtonElement>) => void;
  onDragEnd: () => void;
  onPatch: (p: Partial<ApiGoal>) => void;
  onDelete: () => void;
}

function GoalRow({ g, rank, count, handleRef, onHandleKey, onDragStart, onDragEnd, onPatch, onDelete }: RowProps) {
  const [detail, setDetail] = useState(g.detail);
  const [title, setTitle] = useState(g.title);
  return (
    <div className="flex flex-col gap-2 p-3">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <button
          ref={handleRef}
          type="button"
          draggable={count > 1}
          onDragStart={onDragStart}
          onDragEnd={onDragEnd}
          onKeyDown={onHandleKey}
          disabled={count < 2}
          data-goal-handle
          aria-label={`${g.title}, number ${rank} of ${count}. Press the up or down arrow to move it.`}
          title="Drag to reorder, or use the arrow keys"
          className="-ml-1 flex h-7 shrink-0 cursor-grab items-center gap-1 rounded-md px-1 text-muted-foreground transition-colors hover:bg-card-hover hover:text-foreground active:cursor-grabbing disabled:cursor-default disabled:opacity-60"
        >
          <GripVertical className="size-3.5" aria-hidden />
          <span className="tnum w-3 text-center text-11 font-semibold" aria-hidden>{rank}</span>
        </button>
        <input
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          onBlur={() => { if (title.trim() && title !== g.title) onPatch({ title: title.trim() }); }}
          aria-label="Goal title"
          className={cn("-mx-1.5 h-7 min-w-0 flex-1 basis-40 rounded-md bg-transparent px-1.5 text-13 font-semibold outline-none transition-colors hover:bg-card-hover focus:bg-card-hover", g.paused && "text-muted-foreground")}
        />
        {g.paused && <Badge tone="outline">Paused</Badge>}
        <span className="tnum text-11 text-muted-foreground">{g.matched7d} {g.matched7d === 1 ? "email" : "emails"} this week</span>
        <Button size="sm" variant="ghost" icon={g.paused ? <Play /> : <Pause />} onClick={() => onPatch({ paused: !g.paused })}>{g.paused ? "Resume" : "Pause"}</Button>
        <ConfirmButton size="sm" variant="ghost" icon={<Trash2 />} onConfirm={onDelete} confirmLabel="Delete this goal?">Delete</ConfirmButton>
      </div>
      <Textarea
        value={detail}
        onChange={(e) => setDetail(e.target.value)}
        onBlur={() => { if (detail !== g.detail) onPatch({ detail }); }}
        aria-label={`What counts for ${g.title}`}
        disabled={g.paused}
        className={AREA}
      />
      <div className="flex items-center gap-3">
        <span className="w-12 shrink-0 text-xs text-muted-foreground">Priority</span>
        <Slider label={`Priority for ${g.title}`} format={priorityLabel} value={g.weight} disabled={g.paused} onCommit={(w) => onPatch({ weight: w })} className="max-w-80 flex-1" />
      </div>
    </div>
  );
}
