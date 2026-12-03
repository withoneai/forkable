import { Link } from "react-router-dom";
import { AlertTriangle, Calendar, Check, ExternalLink, Video } from "lucide-react";
import type { EventSummary } from "@remail/core/types";
import { useBrief, useCalendar, useRsvp, useSettings } from "@/lib/queries";
import { toast } from "@/lib/toast";
import { addDays, fmtRange, fmtTime, localDay, utcDayToLocalWindow } from "@/lib/calendarLayout";
import { cn } from "@/lib/utils";
import { EmptyState, LoadError } from "../ui/EmptyState";
import { Button } from "../ui/Button";
import { Skeleton } from "../ui/Skeleton";

/**
 * Today beside the inbox, as one list in time order under one label: what is
 * over is muted, what is next is the card, what is later follows. When the
 * whole day is behind you it says so and shows tomorrow's first meeting.
 */
export function TodayRail({ mailboxId }: { mailboxId: string }) {
  const settingsQ = useSettings(mailboxId);
  const tz = settingsQ.data?.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  const briefQ = useBrief(mailboxId);
  const rsvp = useRsvp(mailboxId);
  const now = Date.now();
  const tomorrow = utcDayToLocalWindow(addDays(localDay(new Date(), tz), 1), tz);
  const tomorrowQ = useCalendar(mailboxId, tomorrow.from, tomorrow.to);

  if (briefQ.isPending) {
    return (
      <aside className="flex w-60 shrink-0 flex-col gap-3 border-l border-border bg-faint p-4" aria-label="Today">
        <Skeleton className="h-4 w-20" /><Skeleton className="h-16 w-full rounded-lg" /><Skeleton className="h-10 w-full rounded-lg" />
      </aside>
    );
  }

  // A failed load is not an empty day: say so, with a way to try again.
  if (briefQ.isError && !briefQ.data) {
    return (
      <aside className="flex w-60 shrink-0 flex-col border-l border-border bg-faint p-4" aria-label="Today">
        <LoadError what="today's meetings" error={briefQ.error} onRetry={() => void briefQ.refetch()} retrying={briefQ.isFetching} className="px-0 py-6" />
      </aside>
    );
  }

  const meetings = [...(briefQ.data?.today.meetings ?? [])].sort((a, b) => a.start.localeCompare(b.start));
  const next = meetings.find((m) => new Date(m.end).getTime() > now) ?? null;
  const past = meetings.filter((m) => new Date(m.end).getTime() <= now);
  const later = meetings.filter((m) => m.eventId !== next?.eventId && new Date(m.end).getTime() > now);
  const allDone = meetings.length > 0 && !next;
  const firstTomorrow = allDone
    ? (tomorrowQ.data?.events ?? [])
      .filter((e) => !e.allDay && e.status !== "cancelled" && e.myResponse !== "declined" && e.start >= tomorrow.from && e.start < tomorrow.to)
      .sort((a, b) => a.start.localeCompare(b.start))[0] ?? null
    : null;

  return (
    <aside className="flex w-60 shrink-0 flex-col gap-4 overflow-y-auto border-l border-border bg-faint p-4" aria-label="Today">
      <div className="flex items-center justify-between">
        <p className="label-caps">Today</p>
        <Link to="/calendar" className="text-11 text-muted-foreground transition-colors hover:text-foreground">Full calendar</Link>
      </div>

      {meetings.length === 0 ? (
        <EmptyState icon={<Calendar />} title="Nothing on the calendar" className="py-6" />
      ) : (
        <div className="flex flex-col gap-2">
          {past.length > 0 && (
            <ul className="flex flex-col">
              {past.map((m) => <MeetingRow key={m.eventId} m={m} tz={tz} past />)}
            </ul>
          )}
          {next && (
            <div className="flex flex-col gap-2 rounded-lg border border-border bg-card p-3">
              <p className="tnum text-11 text-muted-foreground">{new Date(next.start).getTime() <= now ? "Now · " : ""}{fmtRange(next.start, next.end, tz)}</p>
              <p className="text-13 font-medium leading-snug">{next.title}</p>
              {next.joinUrl && (
                <a href={next.joinUrl} target="_blank" rel="noreferrer" className="flex h-7 items-center justify-center gap-1.5 rounded-md border border-border bg-card text-xs font-medium transition-colors hover:bg-card-hover">
                  <Video className="size-3" /> Join <ExternalLink className="size-2.5" />
                </a>
              )}
              {next.needsRsvp && (
                <div className="flex gap-1">
                  <Button size="sm" variant="ghost" className="flex-1" icon={<Check />} loading={rsvp.isPending} onClick={() => rsvp.mutate({ eventId: next.eventId, action: { response: "accepted" } }, { onSuccess: () => toast({ title: "Going" }) })}>Yes</Button>
                </div>
              )}
            </div>
          )}
          {later.length > 0 && (
            <ul className="flex flex-col">
              {later.map((m) => <MeetingRow key={m.eventId} m={m} tz={tz} />)}
            </ul>
          )}
          {allDone && (
            <div className="flex flex-col gap-1 border-t border-border pt-3">
              <p className="text-13 font-medium">Done for today.</p>
              {firstTomorrow && (
                <p className="text-xs text-muted-foreground">
                  Tomorrow starts at <span className="tnum">{fmtTime(firstTomorrow.start, tz)}</span> with {firstTomorrow.title}.
                </p>
              )}
            </div>
          )}
        </div>
      )}

      {briefQ.data && briefQ.data.today.conflicts.length > 0 && (
        <div className="flex items-start gap-2 rounded-md border border-warning-text/30 bg-warning-text/[0.08] px-2.5 py-2 text-11 text-warning-text">
          <AlertTriangle className="mt-0.5 size-3 shrink-0" />
          <span>{briefQ.data.today.conflicts[0]!.a} overlaps {briefQ.data.today.conflicts[0]!.b}.</span>
        </div>
      )}
    </aside>
  );
}

function MeetingRow({ m, tz, past }: { m: EventSummary; tz: string; past?: boolean }) {
  return (
    <li className={cn("flex h-7 items-center gap-2 text-xs", past && "text-muted-foreground")}>
      <span className="tnum w-16 shrink-0 text-muted-foreground">{fmtTime(m.start, tz)}</span>
      <span className="min-w-0 flex-1 truncate">{m.title}</span>
      {m.needsRsvp && !past && <span className="shrink-0 text-11 text-muted-foreground">Reply</span>}
    </li>
  );
}
