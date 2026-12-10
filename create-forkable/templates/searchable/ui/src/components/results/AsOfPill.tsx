import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Clock } from "lucide-react";
import type { Freshness, FreshnessState } from "@/contract/api-types";
import { SourceLogo } from "@/components/SourceLogo";
import { Button } from "@/components/ui/Button";
import { cn } from "@/lib/utils";
import { zoneLabel } from "@/lib/when";

const STATE: Record<FreshnessState, string> = {
  current: "Current",
  behind: "Behind",
  needs_sign_in: "Needs you to sign in again",
  failing: "Not updating",
  never_synced: "Not updated yet",
};
const TONE: Record<FreshnessState, string> = {
  current: "text-success-text",
  behind: "text-warning-text",
  needs_sign_in: "text-destructive-text",
  failing: "text-destructive-text",
  never_synced: "text-muted-foreground",
};

/**
 * What is not current, in plain words, worst first: "2 need you to sign in", "1 not updating",
 * "3 behind" (no finished update for a while), "4 not read yet" (still waiting for a first
 * read, nothing wrong). Only the first three are a warning.
 */
export function freshnessSummary(freshness: Freshness[]): { text: string; warn: boolean } {
  const n = (s: FreshnessState) => freshness.filter((f) => f.state === s).length;
  const parts = [
    n("needs_sign_in") && `${n("needs_sign_in")} ${n("needs_sign_in") === 1 ? "needs" : "need"} you to sign in`,
    n("failing") && `${n("failing")} not updating`,
    n("behind") && `${n("behind")} behind`,
    n("never_synced") && `${n("never_synced")} not read yet`,
  ].filter(Boolean) as string[];
  return { text: parts.slice(0, 2).join(", "), warn: n("needs_sign_in") + n("failing") + n("behind") > 0 };
}

/** "2:05 PM" or "14:05" in the reader's zone, as the person's own locale writes a time (one clock everywhere). */
function clock(asOf: string, tz: string): string {
  const t = Date.parse(asOf);
  if (Number.isNaN(t)) return "";
  try { return new Date(t).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit", timeZone: tz }); }
  catch { return new Date(t).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" }); }
}

/**
 * "As of 14:05": when these results were read. When a tool is behind or needs the person,
 * "As of 14:05 · 1 needs you to sign in, 1 behind" in a warning tone; the list says which and what to do.
 */
export function AsOfPill({ asOf, tz, freshness, className }: { asOf: string; tz: string; freshness: Freshness[]; className?: string }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const nav = useNavigate();
  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false); };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { setOpen(false); e.stopPropagation(); } };
    document.addEventListener("mousedown", onDoc);
    document.addEventListener("keydown", onKey, true);
    return () => { document.removeEventListener("mousedown", onDoc); document.removeEventListener("keydown", onKey, true); };
  }, [open]);
  if (!asOf) return null;
  const sum = freshnessSummary(freshness);
  const zone = zoneLabel(tz, Date.parse(asOf));
  return (
    <div ref={ref} className={cn("relative inline-flex", className)}>
      <button type="button" data-testid="as-of" aria-expanded={open} onClick={() => setOpen(!open)}
        title={`Results as of ${clock(asOf, tz)} ${zone}. See how fresh each tool is.`}
        className={cn("inline-flex h-6 items-center gap-1 rounded-full border px-2 text-11 transition-colors",
          sum.warn ? "border-warning-text/40 bg-warning-text/[0.08] text-warning-text hover:bg-warning-text/[0.14]" : "border-border text-muted-foreground hover:bg-card-hover hover:text-foreground")}>
        <Clock className="size-3" />
        <span className="tnum">As of {clock(asOf, tz)}{sum.text ? ` · ${sum.text}` : ""}</span>
      </button>
      {open && (
        <div role="dialog" aria-label="How fresh each tool is" data-testid="as-of-list"
          className="pop-in absolute right-0 top-full z-40 mt-1 flex max-h-[min(420px,60vh)] w-80 flex-col gap-1 overflow-y-auto rounded-lg border border-border bg-card p-2 text-left shadow-pop">
          <p className="px-1.5 pb-1 text-11 text-muted-foreground">Read at {clock(asOf, tz)} {zone}.</p>
          {freshness.length === 0 && <p className="px-1.5 pb-1 text-xs text-muted-foreground">Nothing is connected yet.</p>}
          {freshness.map((f) => (
            <div key={`${f.platform}|${f.account ?? ""}`} data-testid="as-of-row" data-state={f.state} className="flex items-start gap-2 rounded-md px-1.5 py-1">
              <SourceLogo platform={f.platform} size={14} className="mt-0.5" />
              <div className="flex min-w-0 flex-1 flex-col">
                <span className="truncate text-xs text-foreground">{f.source}</span>
                <span className={cn("text-11", TONE[f.state])}>{STATE[f.state]}{f.note ? <span className="text-muted-foreground">, {f.note}</span> : null}</span>
              </div>
              {f.state === "needs_sign_in" && <Button size="sm" variant="default" onClick={() => { setOpen(false); nav("/start"); }}>Sign in again</Button>}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
