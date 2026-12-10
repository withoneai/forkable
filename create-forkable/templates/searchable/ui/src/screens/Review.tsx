// /review: the pairs Searchable is not sure about, in one place (consolidation phase 4). Each card shows
// both sides (addresses, company, what they wrote lately) and why Searchable asks. M merges (or keeps a
// merge), N says not the same (or separates), S skips, U undoes the last merge. Every answer is
// remembered: a later update never asks again or undoes it.
import { useState } from "react";
import { Link } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { GitMerge, Undo2 } from "lucide-react";
import type { ReviewDecision, ReviewItem, ReviewSide } from "@/contract/api-types";
import { api } from "@/lib/api";
import { useKeys } from "@/lib/keys";
import { toast } from "@/lib/toast";
import { cn, fmtRelative } from "@/lib/utils";
import { Avatar } from "@/components/ui/Avatar";
import { Button } from "@/components/ui/Button";
import { Kbd } from "@/components/ui/Kbd";
import { Skeleton } from "@/components/ui/Skeleton";
import { EmptyState, LoadError } from "@/components/ui/EmptyState";
import { SourceLogo } from "@/components/SourceLogo";
import { ReviewGroups } from "@/components/entity/ReviewGroups";
import { errorToast } from "@/lib/errors";
import { plainReason } from "@/components/entity/Matches";

export const reviewKey = ["review"] as const;
export const useReview = () => useQuery({ queryKey: reviewKey, queryFn: () => api.review(), refetchInterval: 60_000 });

function Side({ s }: { s: ReviewSide }) {
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-2">
      <Link to={`/${s.type === "company" ? "companies" : "people"}/${s.id}`} className="flex min-w-0 items-center gap-2 rounded-md hover:underline">
        <Avatar name={s.name} src={s.avatarUrl ?? undefined} size="sm" />
        <span className="truncate text-13 font-medium text-foreground">{s.name}</span>
      </Link>
      <div className="flex flex-col gap-0.5 text-xs text-muted-foreground">
        {s.emails.slice(0, 3).map((e) => <span key={e} className="truncate">{e}</span>)}
        {s.company && <span className="truncate">{s.company}</span>}
      </div>
      <div className="flex flex-col gap-0.5">
        {s.recent.map((r) => (
          <Link key={r.id} to={`/item/${r.id}`} className="flex h-7 min-w-0 items-center gap-2 rounded-md px-1 text-xs transition-colors hover:bg-card-hover">
            <SourceLogo platform={r.platform} size={12} />
            <span className="min-w-0 flex-1 truncate">{r.title}</span>
            <span className="tnum shrink-0 text-11 text-muted-foreground">{fmtRelative(r.occurredAt)}</span>
          </Link>
        ))}
        {!s.recent.length && <span className="text-xs text-muted-foreground">Nothing written yet</span>}
      </div>
    </div>
  );
}

const LABELS: Record<ReviewItem["kind"], { yes: string; no: string; yesKey: ReviewDecision; noKey: ReviewDecision; title: string }> = {
  possible_match: { yes: "Merge", no: "Not the same", yesKey: "merge", noKey: "not_same", title: "Maybe the same" },
  merge_check: { yes: "Keep merged", no: "Separate them", yesKey: "keep", noKey: "separate", title: "Merged automatically, please check" },
};

export function Review() {
  const q = useReview();
  const qc = useQueryClient();
  const [skipped, setSkipped] = useState<string[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [last, setLast] = useState<{ name: string; undo: () => Promise<unknown> } | null>(null);
  const items = (q.data?.items ?? []).filter((x) => !skipped.includes(x.id));
  const current = items[0] ?? null;

  const refresh = () => Promise.all([qc.invalidateQueries({ queryKey: reviewKey }), qc.invalidateQueries({ queryKey: ["entity"] }), qc.invalidateQueries({ queryKey: ["search"] })]);
  const decide = async (it: ReviewItem, d: ReviewDecision) => {
    setBusy(it.id);
    try {
      await api.decideReview(it.id, d);
      // undo a merge you just made: separate the one that was merged in
      if (d === "merge") setLast({ name: it.b.name, undo: () => api.unmergeEntity(it.b.id, { undo: true }) });
      else setLast(null);
      await refresh();
      toast({ title: d === "merge" ? `Merged ${it.b.name} into ${it.a.name}` : d === "keep" ? "Kept as one person" : d === "separate" ? `${it.b.name} is separate again` : "Kept as two people" });
    } catch (err) {
      errorToast("That did not save", err);
    } finally { setBusy(null); }
  };
  const undo = async () => {
    if (!last) return;
    try { await last.undo(); setLast(null); await refresh(); toast({ title: `Undone. ${last.name} is back in the list` }); }
    catch (err) { errorToast("That did not save", err); }
  };
  useKeys({
    m: () => { if (current && !busy) void decide(current, LABELS[current.kind].yesKey); },
    n: () => { if (current && !busy) void decide(current, LABELS[current.kind].noKey); },
    s: () => { if (current) setSkipped((x) => [...x, current.id]); },
    u: () => { void undo(); },
  }, { priority: 10 });

  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
    <div className="mx-auto flex w-full max-w-4xl flex-col gap-4 p-6" data-testid="review">
      <header className="flex flex-col gap-1.5">
        <h1 className="text-xl font-display font-normal tracking-[-0.01em] text-foreground">Review</h1>
        <p className="text-13 text-muted-foreground">Records Searchable is not sure about. Your answer is remembered, so it never asks twice and an update never undoes it.</p>
        <p className="flex items-center gap-2 text-11 text-muted-foreground"><Kbd>M</Kbd> merge or keep <Kbd>N</Kbd> not the same <Kbd>S</Kbd> skip <Kbd>U</Kbd> undo the last merge</p>
      </header>
      {q.isLoading && <div className="flex flex-col gap-3">{[0, 1].map((i) => <Skeleton key={i} className="h-40 w-full rounded-lg" />)}</div>}
      {q.error && <LoadError what="The pairs to check" error={q.error} onRetry={() => void q.refetch()} retrying={q.isFetching} className="rounded-lg border border-border" />}
      {q.data?.groups && <ReviewGroups groups={q.data.groups} onChange={refresh} />}
      {last && (
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <span>Merged {last.name}.</span>
          <Button size="sm" variant="ghost" icon={<Undo2 />} onClick={() => void undo()}>Undo</Button>
        </div>
      )}
      {q.data && !items.length && (
        <EmptyState icon={<GitMerge />} title="Nothing to check" detail="When Searchable is not sure two records are one person, it asks here." className="rounded-lg border border-dashed border-border" />
      )}
      {items.map((it, i) => {
        const L = LABELS[it.kind];
        return (
          <section key={it.id} data-testid="review-item" data-kind={it.kind} aria-label={L.title}
            className={cn("flex flex-col gap-3 rounded-lg border bg-card p-3", i === 0 ? "border-border-strong" : "border-border")}>
            <div className="flex items-center gap-2">
              <GitMerge className="size-3.5 shrink-0 text-muted-foreground" />
              <span className="text-13 font-medium text-foreground">{L.title}</span>
              <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground" data-testid="review-reason" title={it.reason}>{plainReason(it.reason)}</span>
            </div>
            <div className="flex flex-col gap-4 sm:flex-row">
              <Side s={it.a} />
              <div aria-hidden className="hidden w-px bg-border sm:block" />
              <Side s={it.b} />
            </div>
            <div className="flex items-center gap-1.5">
              <Button size="sm" variant="primary" loading={busy === it.id} disabled={!!busy && busy !== it.id} onClick={() => void decide(it, L.yesKey)}>{L.yes}{i === 0 && <Kbd className="ml-1.5">M</Kbd>}</Button>
              <Button size="sm" variant="ghost" disabled={!!busy} onClick={() => void decide(it, L.noKey)}>{L.no}{i === 0 && <Kbd className="ml-1.5">N</Kbd>}</Button>
              <Button size="sm" variant="ghost" disabled={!!busy} onClick={() => setSkipped((x) => [...x, it.id])}>Skip</Button>
            </div>
          </section>
        );
      })}
      {q.data && q.data.total > (q.data.items.length) && <p className="text-xs text-muted-foreground">{q.data.total - q.data.items.length} more after these.</p>}
    </div>
    </div>
  );
}
