import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/**
 * One quiet line under a list header: 32px, a sentence that truncates, one or
 * two text buttons on the right. A lane shows at most one. `tone="warning"` is
 * the line that says Remail is behind.
 */
export function QuietLine({ children, actions, tone = "neutral", className, ...rest }: {
  children: ReactNode;
  /** `hideOnPhone`: an action that changes many threads at once is not offered where a thumb can brush it. */
  actions?: { label: string; onClick: () => void; disabled?: boolean; hideOnPhone?: boolean }[];
  tone?: "neutral" | "warning"; className?: string;
} & Omit<React.HTMLAttributes<HTMLDivElement>, "children">) {
  return (
    <div
      role="status"
      className={cn(
        "flex h-8 shrink-0 items-center gap-3 border-b border-border px-4.5 text-11 max-sm:h-10",
        tone === "warning" ? "bg-warning-text/10 text-warning-text" : "bg-faint text-muted-foreground",
        className,
      )}
      {...rest}
    >
      <span className="min-w-0 flex-1 truncate" title={typeof children === "string" ? children : undefined}>{children}</span>
      {actions?.map((a) => (
        <button
          key={a.label}
          type="button"
          disabled={a.disabled}
          onClick={a.onClick}
          className={cn("shrink-0 font-medium underline-offset-2 hover:underline disabled:opacity-45 max-sm:-my-2 max-sm:px-1.5 max-sm:py-2 max-sm:text-xs", tone === "neutral" && "text-foreground", a.hideOnPhone && "max-sm:hidden")}
        >
          {a.label}
        </button>
      ))}
    </div>
  );
}

/** A 28px caps label inside a list: "Pinned" in a lane, a section title in a card. */
export function GroupLabel({ children, count, className, ...rest }: { children: ReactNode; count?: number; className?: string } & Omit<React.HTMLAttributes<HTMLParagraphElement>, "children">) {
  return (
    <p className={cn("label-caps flex h-7 items-center gap-1.5 px-4", className)} {...rest}>
      {children}
      {count !== undefined && count > 0 && <span className="tnum">{count}</span>}
    </p>
  );
}
