import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { ArrowLeft, Search as SearchIcon } from "lucide-react";
import type { ResultRow } from "@/contract/api-types";
import { useEntity } from "@/lib/queries";
import { cn, KIND_LABEL, platformName } from "@/lib/utils";
import { TimeCell } from "@/components/results/TimeCell";
import { AsOfPill } from "@/components/results/AsOfPill";

const pctOf = (n: number, total: number) => (total ? Math.round((n / total) * 100) : 0);
import { SourceLogo } from "@/components/SourceLogo";
import { Avatar } from "@/components/ui/Avatar";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Skeleton } from "@/components/ui/Skeleton";
import { LoadError } from "@/components/ui/EmptyState";
import { Matches } from "@/components/entity/Matches";
import { WorkHistory } from "@/components/entity/WorkHistory";
import { markDone } from "@/lib/onboarding";

/**
 * One timeline line. A chat message is titled by its channel ("#acme-globex"), which says
 * nothing on its own, so it shows what was said first, then who said it and where.
 */
function TimelineText({ r }: { r: ResultRow }) {
  const chat = r.kind === "message" && !!r.snippet && (r.platform === "slack" || r.platform === "teams" || r.title.startsWith("#"));
  if (chat) {
    const who = r.people.find((p) => p.role === "author")?.name ?? r.context?.split(" · ").slice(-1)[0] ?? null;
    const ch = (r.facets as { channel?: string }).channel;
    const where = r.title || (ch ? `#${ch}` : null);
    return (
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="line-clamp-2 break-words sm:truncate" title={r.snippet ?? undefined}>{r.snippet}</span>
        <span className="truncate text-11 text-muted-foreground">{[who, where && `in ${where}`].filter(Boolean).join(" ")}</span>
      </span>
    );
  }
  return (
    <>
      <span className="line-clamp-2 min-w-0 flex-1 break-words sm:truncate">{r.title}</span>
      {r.context && <span className="hidden max-w-[30%] truncate text-xs text-muted-foreground md:inline">{r.context}</span>}
    </>
  );
}

/** /people/:id and /companies/:id: the relationship card and a timeline by source (SPEC 15.1). */
export function EntityPage() {
  const { entityId } = useParams();
  const q = useEntity(entityId ?? null);
  const nav = useNavigate();
  const [src, setSrc] = useState<string | null>(null);
  const d = q.data;
  useEffect(() => { if (d) markDone("person"); }, [d]);
  // a row kept in two tools (a person in Slack, Attio and HubSpot) counts for each tool it is in
  const inSrc = (r: ResultRow) => !src || r.platform === src || (r.alsoIn ?? []).includes(src) || (r.sources ?? []).some((x) => x.platform === src);
  const timeline = useMemo(() => (d?.timeline ?? []).filter(inSrc), [d, src]); // eslint-disable-line react-hooks/exhaustive-deps
  // still ahead, soonest first; the server sends the next 3 and how many there are
  const upcoming = useMemo(() => (d?.upcoming ?? []).filter(inSrc), [d, src]); // eslint-disable-line react-hooks/exhaustive-deps

  if (q.isError) return <LoadError what="This person" error={q.error} onRetry={() => void q.refetch()} retrying={q.isFetching} />;
  if (!d) return <div className="mx-auto flex w-full max-w-[880px] flex-col gap-4 px-6 pt-7"><Skeleton className="h-20 w-full rounded-lg" /><Skeleton className="h-64 w-full rounded-lg" /></div>;
  const e = d.entity;
  const total = e.sources.reduce((n, s) => n + s.count, 0);
  // The header says the number every card that opens this page shows (e.itemCount). The
  // timeline counts its own rows and says what makes them differ, when they do.
  const rows = d.timeline.length;
  // the header's number already has a company's people's items; the reasons below are why the rows are fewer
  const timelineNote = [
    rows >= 50 && "only the newest 50",
    "copies in two tools appear as one line",
    e.type === "person" ? "their own contact records left out" : "its own records left out",
  ].filter(Boolean).join(", ");

  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto flex w-full max-w-[880px] flex-col gap-6 px-4 pb-12 pt-4 sm:px-6 sm:pt-6">
        <button type="button" onClick={() => nav(-1)} className="flex w-fit items-center gap-1 text-xs text-muted-foreground hover:text-foreground"><ArrowLeft className="size-3" />Back</button>
        {/* on a phone it stacks: avatar, name, role, one email a line, then the button full width (B-20c) */}
        <header className="flex flex-col items-start gap-3 sm:flex-row sm:gap-4" data-testid="entity-header">
          <Avatar name={e.name} src={e.avatarUrl} size="lg" className={cn("size-12 text-13", e.type === "company" && "rounded-lg")} />
          <div className="flex w-full min-w-0 flex-1 flex-col gap-1">
            <div className="flex items-center gap-2"><h1 className="break-words text-xl font-display font-normal tracking-[-0.01em]">{e.name}</h1>{e.isSelf && <Badge tone="outline">You</Badge>}</div>
            <p className="text-13 text-muted-foreground">
              {[e.title, e.company?.name].filter(Boolean).join(" at ")}{e.domain && e.type === "company" ? e.domain : ""}
            </p>
            {e.emails.length > 0 && (
              <p className="flex flex-col text-xs text-muted-foreground sm:block" data-testid="entity-emails">
                {e.emails.map((m, i) => <span key={m} className="break-all sm:break-normal">{i > 0 && <span className="hidden sm:inline"> · </span>}{m}</span>)}
              </p>
            )}
          </div>
          <Button variant="default" icon={<SearchIcon />} className="w-full justify-center sm:w-auto" data-testid="entity-search" onClick={() => nav(`/?q=${encodeURIComponent(`with:"${e.name}"`)}`)}>Search everything about {e.name.split(" ")[0]}</Button>
        </header>

        <section className="flex flex-col gap-2">
          <div className="flex items-center gap-2">
            <p className="label-caps" data-testid="entity-count">Found in {e.sources.length} {e.sources.length === 1 ? "tool" : "tools"} · {e.itemCount} {e.itemCount === 1 ? "item" : "items"}</p>
            {d.asOf && <AsOfPill asOf={d.asOf} tz={d.tz} freshness={d.freshness ?? []} className="ml-auto" />}
          </div>
          <div className="flex flex-wrap gap-1.5">
            <button type="button" onClick={() => setSrc(null)} className={cn("inline-flex h-7 items-center rounded-md px-2.5 text-xs transition-colors", !src ? "bg-muted font-medium" : "text-muted-foreground hover:bg-card-hover")}>All</button>
            {e.sources.map((s) => (
              <button key={s.platform} type="button" onClick={() => setSrc(src === s.platform ? null : s.platform)}
                className={cn("inline-flex h-7 items-center gap-1.5 rounded-md border px-2.5 text-xs transition-colors", src === s.platform ? "border-transparent bg-muted font-medium" : "border-border hover:bg-card-hover")}>
                <SourceLogo platform={s.platform} size={14} />{platformName(s.platform)}<span className="tnum text-muted-foreground">{s.count}</span>
                <span className="relative h-1 w-8 overflow-hidden rounded-full bg-border"><span className="absolute inset-y-0 left-0 bg-accent" style={{ width: `${pctOf(s.count, total)}%` }} /></span>
              </button>
            ))}
          </div>
        </section>

        <Matches detail={d} />
        <WorkHistory detail={d} />

        {(d.upcomingTotal ?? 0) > 0 && (
          <section className="flex flex-col" aria-label="Coming up" data-testid="coming-up">
            <p className="label-caps mb-1.5">Coming up</p>
            <TimelineList rows={upcoming} name={e.name} />
            {d.upcomingTotal > (d.upcoming?.length ?? 0) && (
              <Link to={`/?q=${encodeURIComponent(`with:"${e.name}"`)}&sort=upcoming`} data-testid="coming-up-more" className="mt-1 w-fit pl-6 text-11 text-muted-foreground hover:text-foreground">
                and {d.upcomingTotal - (d.upcoming?.length ?? 0)} more
              </Link>
            )}
          </section>
        )}

        <section className="flex flex-col" aria-label="Earlier" data-testid="earlier">
          <p className="label-caps mb-1.5" data-testid="timeline-count">Earlier · {rows >= 50 ? "newest 50" : rows}</p>
          {rows + (d.upcomingTotal ?? 0) !== e.itemCount && <p className="-mt-1 mb-1.5 text-11 text-muted-foreground" data-testid="timeline-note">{e.itemCount} items in your tools, each thing shown once: {timelineNote}.</p>}
          <TimelineList rows={timeline} name={e.name} />
        </section>
      </div>
    </div>
  );
}

/** Timeline lines, each with its time named ("sent 3d", "starts Mon"). */
function TimelineList({ rows, name }: { rows: ResultRow[]; name: string }) {
  return (
    <ol className="relative flex flex-col border-l border-border pl-4">
      {rows.map((r) => (
        <li key={r.id} className="relative" data-testid="timeline-row" data-kind={r.kind} data-title={r.title} data-upcoming={r.upcoming ? "1" : "0"}>
          <span aria-hidden className={cn("absolute -left-[calc(1rem+3.5px)] top-3.5 size-1.5 rounded-full", r.upcoming ? "bg-accent" : "bg-border-strong")} />
          <Link to={`/item/${r.id}?q=${encodeURIComponent(`with:"${name}"`)}`} className="flex min-h-9 items-start gap-2.5 rounded-md px-2 py-1.5 text-13 transition-colors hover:bg-card-hover sm:items-center">
            <SourceLogo platform={r.platform} size={14} className="mt-0.5 sm:mt-0" />
            {/* on a phone the logo says the type; the title gets the width (B-20c) */}
            <span className="hidden w-16 shrink-0 text-11 text-muted-foreground sm:block">{KIND_LABEL[r.kind]}</span>
            <TimelineText r={r} />
            <TimeCell row={r} className="justify-end text-11 text-muted-foreground" />
          </Link>
        </li>
      ))}
    </ol>
  );
}
