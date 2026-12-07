import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import { explain } from "@/lib/errors";

export function EmptyState({ icon, title, detail, children, className }: {
  icon?: ReactNode; title: string; detail?: string; children?: ReactNode; className?: string;
}) {
  return (
    <div className={cn("fade-in flex flex-col items-center justify-center gap-1.5 px-6 py-16 text-center", className)}>
      {icon && (
        <span className="mb-2 flex size-9 items-center justify-center rounded-full bg-muted text-muted-foreground [&>svg]:size-4 [&>svg]:stroke-[1.5]">{icon}</span>
      )}
      <p className="text-13 font-medium text-foreground">{title}</p>
      {detail && <p className="max-w-[300px] text-xs leading-snug text-muted-foreground">{detail}</p>}
      {children}
    </div>
  );
}

/** The raw text behind an error, folded away for agents and builders (B-03). */
export function ErrorDetails({ technical, className }: { technical?: string; className?: string }) {
  if (!technical) return null;
  return (
    <details className={cn("group text-left text-11 text-muted-foreground", className)} data-copy="advanced">
      <summary className="cursor-pointer select-none underline-offset-2 hover:underline">Details</summary>
      <p className="mt-1 max-w-[420px] break-words font-mono text-11 leading-snug">{technical}</p>
    </details>
  );
}

/** A failed load in plain words, with what to do and Retry. Never prints the raw error. */
export function LoadError({ what, error, onRetry, retrying, className }: {
  what: string; error?: unknown; onRetry: () => void; retrying?: boolean; className?: string;
}) {
  const p = explain(error, what);
  return (
    <div role="alert" className={cn("fade-in flex flex-col items-center justify-center gap-1.5 px-6 py-16 text-center", className)}>
      <p className="text-13 font-medium text-foreground">{p.title}</p>
      {p.detail && <p className="max-w-[340px] text-xs leading-snug text-muted-foreground">{p.detail}</p>}
      <div className="mt-2 flex items-center gap-2">
        <button
          type="button"
          onClick={onRetry}
          disabled={retrying}
          className="inline-flex h-7 items-center rounded-md border border-border bg-card px-2.5 text-xs font-medium transition-colors hover:border-border-strong hover:bg-card-hover disabled:opacity-60"
        >
          {retrying ? "Retrying…" : "Retry"}
        </button>
        {p.next && <a href={p.next.href} className="inline-flex h-7 items-center rounded-md px-2.5 text-xs font-medium underline-offset-2 hover:underline">{p.next.label}</a>}
      </div>
      <ErrorDetails technical={p.technical} className="mt-1" />
    </div>
  );
}
