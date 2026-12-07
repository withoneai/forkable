// Many at once (the review queue at real size): each group of pairs with a count, a short reason,
// the first pairs to look at before pressing, one button per answer, and Undo for the whole batch.
import { useState } from "react";
import { ChevronDown, ChevronRight, Undo2 } from "lucide-react";
import type { ReviewDecision, ReviewGroup } from "@/contract/api-types";
import { api } from "@/lib/api";
import { toast } from "@/lib/toast";
import { errorToast } from "@/lib/errors";
import { Button } from "@/components/ui/Button";
import { likely } from "@/components/entity/Matches";

const WORD: Record<ReviewDecision, string> = { merge: "Merge all", not_same: "Not the same, all", keep: "Keep all merged", separate: "Separate all" };

export function ReviewGroups({ groups, onChange }: { groups: ReviewGroup[]; onChange: () => Promise<unknown> }) {
  const [open, setOpen] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [last, setLast] = useState<{ batchId: string; label: string; done: number } | null>(null);
  if (!groups.length && !last) return null;
  const run = async (g: ReviewGroup, d: ReviewDecision) => {
    setBusy(`${g.id}:${d}`);
    try {
      const r = await api.decideGroup(g.id, d);
      setLast({ batchId: r.batchId, label: `${WORD[d]}: ${r.done} ${r.done === 1 ? "pair" : "pairs"}`, done: r.done });
      await onChange();
      toast({ title: `Answered ${r.done} ${r.done === 1 ? "pair" : "pairs"}` });
    } catch (err) { errorToast("That did not save", err); }
    finally { setBusy(null); }
  };
  const undo = async () => {
    if (!last) return;
    setBusy("undo");
    try { const r = await api.undoBatch(last.batchId); setLast(null); await onChange(); toast({ title: `Undone. ${r.undone} ${r.undone === 1 ? "pair is" : "pairs are"} back in the list` }); }
    catch (err) { errorToast("That did not save", err); }
    finally { setBusy(null); }
  };
  return (
    <section aria-label="Answer many at once" data-testid="review-groups" className="flex flex-col gap-2 rounded-lg border border-border bg-card p-3">
      <p className="label-caps">Answer many at once</p>
      {last && (
        <div className="flex items-center gap-2 text-xs text-muted-foreground" data-testid="batch-done">
          <span>{last.label}.</span>
          <Button size="sm" variant="ghost" icon={<Undo2 />} loading={busy === "undo"} onClick={() => void undo()}>Undo all of it</Button>
        </div>
      )}
      {groups.map((g) => {
        const answers: ReviewDecision[] = g.id === "merge_checks" ? ["keep", "separate"] : ["merge", "not_same"];
        const ordered = g.suggested ? [g.suggested, ...answers.filter((a) => a !== g.suggested)] : answers;
        return (
          <div key={g.id} data-testid={`review-group-${g.id}`} className="flex flex-col gap-1.5 border-t border-border pt-2 first-of-type:border-t-0">
            <div className="flex items-center gap-2">
              <button type="button" aria-expanded={open === g.id} onClick={() => setOpen(open === g.id ? null : g.id)} className="flex min-w-0 flex-1 items-center gap-1.5 text-left text-13 text-foreground">
                {open === g.id ? <ChevronDown className="size-3.5 shrink-0" /> : <ChevronRight className="size-3.5 shrink-0" />}
                <span className="truncate">{g.label}</span>
                <span className="tnum shrink-0 text-xs text-muted-foreground">{g.count}</span>
              </button>
              {ordered.map((d, i) => (
                <Button key={d} size="sm" variant={i === 0 && g.suggested ? "primary" : "ghost"} loading={busy === `${g.id}:${d}`} disabled={!!busy && busy !== `${g.id}:${d}`} onClick={() => void run(g, d)}>{WORD[d]}</Button>
              ))}
            </div>
            <p className="pl-5 text-xs text-muted-foreground">{g.detail}{g.suggested ? "" : " Look at a few before answering."}</p>
            {open === g.id && (
              <div className="flex flex-col gap-1 pl-5" data-testid="group-preview">
                {g.preview.map((p) => (
                  <div key={p.id} className="flex min-w-0 items-center gap-2 text-xs">
                    <span className="min-w-0 flex-1 truncate">{p.a.name} <span className="text-muted-foreground">{p.a.emails[0] ?? p.a.subtitle ?? ""}</span></span>
                    <span className="text-muted-foreground">and</span>
                    <span className="min-w-0 flex-1 truncate">{p.b.name} <span className="text-muted-foreground">{p.b.emails[0] ?? p.b.subtitle ?? ""}</span></span>
                    <span className="shrink-0 text-11 text-muted-foreground" title={`${Math.round(p.confidence * 100)} in 100`}>{likely(p.confidence)}</span>
                  </div>
                ))}
                {g.count > g.preview.length && <p className="text-11 text-muted-foreground">and {g.count - g.preview.length} more like these</p>}
              </div>
            )}
          </div>
        );
      })}
    </section>
  );
}
