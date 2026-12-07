// The first "aha" on Home: what is next on the calendar, with who is in it, from
// whichever calendars are connected. One click opens the meeting with its related mail.
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { api } from "@/lib/api";
import { SourceLogo } from "@/components/SourceLogo";
import { shortWhen, whenTitle } from "@/lib/when";

export function ComingUp() {
  const q = useQuery({
    queryKey: ["home", "coming-up"],
    queryFn: () => api.search({ q: "is:upcoming", sort: "upcoming", scope: "all", limit: 4, recent: false }),
    staleTime: 60_000,
    retry: false,
  });
  const rows = (q.data?.results ?? []).filter((r) => r.kind === "event").slice(0, 3);
  if (!rows.length) return null;
  return (
    <section aria-label="Coming up" data-testid="coming-up" className="flex flex-col gap-1">
      <p className="label-caps px-1">Coming up</p>
      {rows.map((r) => (
        <Link key={r.id} to={`/item/${r.id}?q=${encodeURIComponent(r.title)}`} className="group flex items-center gap-2.5 rounded-md px-2 py-1.5 text-13 transition-colors hover:bg-card-hover">
          <SourceLogo platform={r.platform} size={14} />
          <span className="min-w-0 flex-1 truncate font-medium">{r.title}</span>
          <span className="shrink-0 text-11 text-muted-foreground" title={r.when ? whenTitle(r.when) : undefined}>{r.when ? comingWhen(r.when) : ""}</span>
        </Link>
      ))}
    </section>
  );
}


/** "tomorrow, 3:00 AM", "Fri, 10:00 AM": the day in words and her own clock; the other city's time stays in the tooltip. */
function comingWhen(w: NonNullable<import("@/contract/api-types").ResultRow["when"]>): string {
  const t = Date.parse(w.at);
  const clock = w.dateOnly ? "all day" : new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit", timeZone: w.tz }).format(t);
  const day = shortWhen(w);
  return `${day}, ${clock}`;
}
