import type { ReactNode } from "react";
import { CloudOff } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "./Button";

/** The one empty state: icon circle, one line, one muted line, at most one button. */
export function EmptyState({ icon, title, detail, children, className, role }: {
  icon?: ReactNode; title: string; detail?: string; children?: ReactNode; className?: string; role?: "alert" | "status";
}) {
  return (
    <div role={role} className={cn("fade-in flex flex-col items-center justify-center gap-1.5 px-6 py-16 text-center", className)}>
      {icon && (
        <span className="mb-2 flex size-9 items-center justify-center rounded-full bg-muted text-muted-foreground [&>svg]:size-4 [&>svg]:stroke-[1.5]">{icon}</span>
      )}
      <p className="text-13 font-medium text-foreground">{title}</p>
      {detail && <p className="max-w-[18.75rem] text-xs leading-snug text-muted-foreground">{detail}</p>}
      {children}
    </div>
  );
}

/**
 * The one error state. Fixed plain copy: the raw server message is only in the
 * tooltip, for whoever is debugging. `what` names the thing ("this lane").
 */
export function LoadError({ what, error, onRetry, retrying, onBack, className }: {
  what: string; error?: Error | null; onRetry: () => void; retrying?: boolean; onBack?: () => void; className?: string;
}) {
  return (
    <div title={error?.message || undefined} className="contents">
      <EmptyState
        role="alert"
        icon={<CloudOff />}
        title={`Remail could not load ${what}.`}
        detail="Your mail is safe. Try again in a moment."
        className={className}
      >
        <div className="mt-2 flex items-center gap-1.5">
          <Button size="sm" onClick={onRetry} loading={retrying}>Retry</Button>
          {onBack && <Button size="sm" variant="ghost" onClick={onBack}>Back</Button>}
        </div>
      </EmptyState>
    </div>
  );
}
