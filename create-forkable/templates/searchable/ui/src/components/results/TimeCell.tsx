import { Hourglass } from "lucide-react";
import type { ResultRow } from "@/contract/api-types";
import { cn } from "@/lib/utils";
import { STALE_NOTE, whenText, whenTitle } from "@/lib/when";

/**
 * The time a row shows: what it is and how far from now ("sent 12h", "starts Mon", "due Dec 22"),
 * the whole time with its zone on hover. A row from a tool that stopped updating gets a quiet mark.
 */
export function TimeCell({ row, className }: { row: Pick<ResultRow, "when" | "stale">; className?: string }) {
  const w = row.when;
  if (!w?.at) return null;
  return (
    <span className={cn("inline-flex shrink-0 items-center gap-1", className)}>
      {row.stale && (
        <span data-testid="stale-mark" title={STALE_NOTE} aria-label={STALE_NOTE} className="inline-flex text-muted-foreground/70">
          <Hourglass className="size-3" />
        </span>
      )}
      <span className="tnum whitespace-nowrap" data-testid="time-cell" data-when-kind={w.kind} title={whenTitle(w)}>{whenText(w)}</span>
    </span>
  );
}
