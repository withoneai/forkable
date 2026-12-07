// A source's problem in plain words, with the one button that fixes it (B-03, B-06).
// "Sign in again" and "Connect accounts" reopen One's consent in a popup; they never
// send a person to the owner's setup screen.
import { AlertTriangle } from "lucide-react";
import type { SourceError, SourceStatus } from "@/contract/api-types";
import { explainSourceError } from "@/lib/errors";
import { useConnectMore } from "@/lib/connectMore";
import { cn } from "@/lib/utils";
import { Button } from "./ui/Button";
import { ErrorDetails } from "./ui/EmptyState";

const stand = (status: SourceStatus): SourceError | null =>
  status === "auth_needed" ? { code: "reconnect_required", message: "", at: "" }
  : status === "grant_blocked" || status === "awaiting_grant" ? { code: "blocked_by_grant", message: "", at: "" } : null;

/** "3:15 PM" today, else "Thu 3:15 PM". */
function when(iso: string): string {
  const d = new Date(iso);
  const sameDay = d.toDateString() === new Date().toDateString();
  return d.toLocaleString(undefined, sameDay ? { hour: "numeric", minute: "2-digit" } : { weekday: "short", hour: "numeric", minute: "2-digit" });
}

export function SourceProblem({ error, status, name, onRetry, nextAt, sample, className }: {
  error: SourceError | null | undefined; status: SourceStatus; name: string; onRetry?: () => void; nextAt?: string | null; sample?: boolean; className?: string;
}) {
  const connect = useConnectMore();
  // The state wins over the last error's code: a source that needs sign-in says so, whatever the provider sent.
  const forced = stand(status);
  const p = explainSourceError(forced ? { ...forced, message: error?.message ?? "" } : error, name);
  const red = status === "auth_needed" || status === "grant_blocked";
  return (
    <div role="alert" data-testid="source-problem" className={cn("flex items-start gap-3 rounded-lg border px-3 py-2.5 text-13",
      red ? "border-destructive-text/30 bg-destructive-text/[0.06]" : status === "awaiting_grant" ? "border-border bg-card" : "border-warning-text/30 bg-warning-text/[0.07]", className)}>
      <AlertTriangle className={cn("mt-0.5 size-4 shrink-0", red ? "text-destructive-text" : "text-warning-text")} />
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="font-medium">{p.title}</span>
        {p.detail && <span className="text-muted-foreground">{p.detail}</span>}
        {red && nextAt && <span className="text-muted-foreground" data-testid="next-try">It tries again by itself {new Date(nextAt).getTime() <= Date.now() ? "in a moment" : `at ${when(nextAt)}`}, and as soon as something changes in One.</span>}
        <ErrorDetails technical={p.technical || undefined} />
      </div>
      <div className="flex shrink-0 items-center gap-1.5">
        {p.next?.href === "#connect" && <Button size="sm" variant="primary" disabled={sample || connect.open} title={sample ? "The sample has nothing to sign in to" : undefined} onClick={connect.start}>{connect.open ? "Waiting for One" : p.next.label}</Button>}
        {onRetry && <Button size="sm" onClick={onRetry}>Try again now</Button>}
      </div>
    </div>
  );
}
