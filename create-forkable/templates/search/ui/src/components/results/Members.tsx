// One thing, many records (consolidation): the tools that hold it, as logos with counts, and
// the records behind it with the plain reason each one belongs. The row's expand and the
// preview's "Kept in" section both use this, so they never disagree.
import { ChevronDown, ChevronRight } from "lucide-react";
import { Link } from "react-router-dom";
import type { ResultRow, ThingMember } from "@/contract/api-types";
import { SourceLogo } from "@/components/SourceLogo";
import { cn, fmtRelative, KIND_LABEL, platformName } from "@/lib/utils";
import { plainReason } from "@/components/entity/Matches";

const ROLE_LABEL: Record<ThingMember["role"], string> = {
  record: "Shown here", copy: "Same thing", note: "Notes", invite: "Invite", recording: "Recording", instance: "Another time", mention: "Mentioned",
};

/** The other places a folded row lives: one logo per tool, a count when a tool holds it twice. */
export function ThingSources({ row, expanded, onToggle }: { row: ResultRow; expanded: boolean; onToggle: () => void }) {
  const members = row.members ?? [];
  const others = members.filter((m) => m.id !== row.best);
  const byPlatform = new Map<string, number>();
  for (const m of others) byPlatform.set(m.platform, (byPlatform.get(m.platform) ?? 0) + 1);
  const label = `Also in ${[...byPlatform].map(([p, n]) => (n > 1 ? `${platformName(p)} (${n})` : platformName(p))).join(", ")}`;
  return (
    <button
      type="button"
      data-testid="thing-sources"
      aria-expanded={expanded}
      aria-label={`${label}. ${expanded ? "Hide" : "Show"} the ${members.length} records`}
      title={`${label}. ${expanded ? "Hide" : "Show"} the ${members.length} records`}
      onMouseDown={(e) => e.stopPropagation()}
      onClick={(e) => { e.stopPropagation(); onToggle(); }}
      className="flex h-6 shrink-0 items-center gap-1 rounded-sm px-1 text-11 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
    >
      {[...byPlatform].map(([p, n]) => (
        <span key={p} className="flex items-center gap-0.5"><SourceLogo platform={p} size={12} />{n > 1 && <span className="tnum">{n}</span>}</span>
      ))}
      {expanded ? <ChevronDown className="size-3" /> : <ChevronRight className="size-3" />}
    </button>
  );
}

/** The records behind a thing, the shown one first, each with why it belongs. */
export function MemberList({ row, className, dense }: { row: ResultRow; className?: string; dense?: boolean }) {
  const members = row.members ?? [];
  if (members.length < 2) return null;
  return (
    <div data-testid="thing-members" className={cn("flex flex-col gap-0.5", className)}>
      {members.map((m) => {
        // the app first ("HubSpot"), then which account when it says more than "Acme sample"
        const where = m.account && !/sample/i.test(m.account) ? `${platformName(m.platform)}, ${m.account}` : platformName(m.platform);
        // the calendar side of a meeting reads as the calendar, whichever record the row shows
        const meeting = members.some((x) => x.role === "note");
        const role = m.id === row.best ? ROLE_LABEL.record : m.kind === "event" && meeting ? "Calendar" : ROLE_LABEL[m.role] ?? KIND_LABEL[m.kind as keyof typeof KIND_LABEL];
        return (
          <Link
            key={m.id}
            to={`/item/${m.id}`}
            title={`${m.sourceName}: ${m.title}`}
            onMouseDown={(e) => e.stopPropagation()}
            className={cn("flex min-w-0 rounded-md px-1.5 text-xs transition-colors hover:bg-card-hover", dense ? "h-7 items-center gap-2" : "flex-col justify-center gap-0.5 py-1.5")}
          >
            <span className="flex w-full min-w-0 items-center gap-2">
              <SourceLogo platform={m.platform} size={14} />
              <span className={cn("shrink-0 truncate text-11 text-muted-foreground", dense ? "w-32" : "max-w-[50%]")}>{where}</span>
              <span className="w-16 shrink-0 text-11 text-muted-foreground">{role}</span>
              {/* the reason rides in the title's own truncating cell, so it never draws over the date (critic 3) */}
              {dense && <span className="min-w-0 flex-1 truncate">{m.title}{m.mergedBecause && <span className="hidden text-11 text-muted-foreground md:inline" data-testid="merged-because"> · {plainReason(m.mergedBecause.detail)}</span>}</span>}
              {!dense && <span className="flex-1" />}
              <span className="tnum shrink-0 text-11 text-muted-foreground">{fmtRelative(m.occurredAt)}</span>
            </span>
            {!dense && m.mergedBecause && <span className="truncate pl-5.5 text-11 text-muted-foreground" data-testid="merged-because">{plainReason(m.mergedBecause.detail)}</span>}
          </Link>
        );
      })}
    </div>
  );
}
