import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import type { HandoffKind } from "@remail/core/api-types";
import { useHandoffMutations, useHandoffSuggestions } from "@/lib/handoff";
import { useKeys } from "@/lib/keys";
import { toast } from "@/lib/toast";
import { offerUndo } from "@/lib/undo";
import { cn } from "@/lib/utils";
import { Logo } from "../Logo";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { Kbd } from "../ui/Kbd";
import { Textarea } from "../ui/Input";
import { Skeleton } from "../ui/Skeleton";

const GOAL_MAX = 200;

/**
 * Hand off to Remail. The person picks a job code suggested from the thread, or writes one sentence, and the
 * thread leaves the lanes for With Remail. Remail drafts and waits; it never sends.
 */
export function HandoffDialog({ mailboxId, threadId, subject, open, onClose, onHandedOff, again = false }: {
  mailboxId: string; threadId: string | null; subject?: string; open: boolean; onClose: () => void;
  /** Hand off again: the hand-off that came back gives way to the new one when it starts (and only then). */
  again?: boolean;
  /** After the hand-off started: the thread left the lane, so an open reader goes back to the list. */
  onHandedOff?: () => void;
}) {
  const nav = useNavigate();
  const sug = useHandoffSuggestions(mailboxId, open ? threadId : null);
  const mut = useHandoffMutations(mailboxId);
  const suggestions = sug.data?.suggestions ?? [];
  const [picked, setPicked] = useState<number | null>(null);
  const [goal, setGoal] = useState("");
  const [kind, setKind] = useState<HandoffKind>("custom");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setPicked(null); setGoal(""); setKind("custom"); setError(null);
  }, [open, threadId]);

  const choose = (i: number) => {
    const s = suggestions[i];
    if (!s) return;
    setPicked(i); setGoal(s.goal); setKind(s.kind); setError(null);
  };
  // 1 to 4 pick a suggestion, the way a menu's numbers do, also from the sentence field while it is empty (focus
  // starts there). Once the person has typed something, a digit is just a digit.
  const typing = () => { const el = document.activeElement as HTMLTextAreaElement | null; return (el?.tagName === "TEXTAREA" || el?.tagName === "INPUT") && el.value.trim() !== "" && picked === null; };
  useKeys(Object.fromEntries(suggestions.map((_, i) => [String(i + 1), () => (typing() ? false : choose(i))])), { enabled: open, priority: 30, whileTyping: true });

  const trimmed = goal.replace(/\s+/g, " ").trim();
  const submit = () => {
    if (!threadId || trimmed.length < 3 || mut.start.isPending) return;
    mut.start.mutate({ threadId, kind: picked === null ? "custom" : kind, goal: trimmed, ...(again ? { replace: true } : {}) }, {
      onSuccess: (h) => {
        onClose();
        onHandedOff?.();
        const undo = offerUndo(() => mut.cancel.mutate(h, { onSuccess: () => toast({ title: "Taken back", detail: "It is in its lane again" }) }));
        toast({ title: "With Remail now", ttl: 10_000, actions: [{ label: "Show me  G W", onClick: () => nav("/with-remail") }, { label: "Undo", onClick: undo }] });
      },
      onError: (e) => setError(e.message),
    });
  };

  // A returned hand-off does not block handing off again; one Remail is still working on does.
  const existing = again && sug.data?.existing && sug.data.existing.state !== "working" ? null : sug.data?.existing;
  return (
    <Dialog open={open} onClose={onClose} title="Hand off to Remail" size="md">
      <div data-handoff-dialog className="flex flex-col gap-4 p-4">
        <div className="flex items-start gap-2.5">
          <Logo size={18} className="mt-0.5 shrink-0 text-foreground" />
          <p className="text-13 leading-[1.55] text-muted-foreground">
            Remail works on {subject ? <span className="text-foreground">&ldquo;{subject}&rdquo;</span> : "this thread"} over the next days and brings it back when a draft is ready, when it is done, or when it needs you. It never sends. You do.
          </p>
        </div>

        {existing ? (
          <p className="rounded-md border border-border bg-card px-3 py-2.5 text-13">Remail is already on this one: {existing.line}</p>
        ) : (
          <>
            <div className="flex flex-col gap-1.5" role="radiogroup" aria-label="Suggested jobs">
              {sug.isPending ? (
                <>
                  <Skeleton className="h-9 w-full" />
                  <Skeleton className="h-9 w-full" />
                </>
              ) : suggestions.map((s, i) => (
                <button
                  key={s.kind + i}
                  type="button"
                  role="radio"
                  aria-checked={picked === i}
                  data-suggestion={s.kind}
                  onClick={() => choose(i)}
                  className={cn(
                    "flex min-h-9 items-center gap-2.5 rounded-md border px-3 py-2 text-left text-13 transition-colors duration-75",
                    picked === i ? "border-border-strong bg-muted" : "border-border hover:bg-card-hover",
                  )}
                >
                  <Kbd className="shrink-0">{i + 1}</Kbd>
                  <span className="shrink-0 font-medium">{s.label}</span>
                  <span className="min-w-0 truncate text-muted-foreground max-sm:line-clamp-2 max-sm:whitespace-normal">{s.goal}</span>
                </button>
              ))}
            </div>

            {sug.data?.held && (
              <p data-handoff-held className="text-xs text-muted-foreground">{sug.data.held} is new to you and pushed for urgency. Remail can look into it, but writes nothing until you let them in.</p>
            )}
            <label className="flex flex-col gap-1.5">
              <span className="text-11 font-medium text-muted-foreground">{suggestions.length ? "Or say it in one sentence" : "Say it in one sentence"}</span>
              <Textarea
                data-handoff-goal
                rows={2}
                maxLength={GOAL_MAX}
                value={goal}
                placeholder="What you want done, in one sentence."
                onChange={(e) => { setGoal(e.target.value); setPicked(null); setKind("custom"); setError(null); }}
                onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); submit(); } }}
                className="resize-none"
              />
            </label>
            {error && <p role="alert" className="text-xs text-destructive-text">{error}</p>}
          </>
        )}

        <div className="flex items-center justify-end gap-1.5">
          <Button size="sm" variant="ghost" onClick={onClose}>Cancel</Button>
          {!existing && (
            <Button size="sm" variant="primary" data-handoff-submit disabled={trimmed.length < 3} loading={mut.start.isPending} onClick={submit}>
              Hand off
            </Button>
          )}
        </div>
      </div>
    </Dialog>
  );
}
