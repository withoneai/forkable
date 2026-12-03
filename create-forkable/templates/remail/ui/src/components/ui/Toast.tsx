import { X } from "lucide-react";
import { dismissToast, useToasts, type Toast, type ToastAction } from "@/lib/toast";
import { cn } from "@/lib/utils";
import { Kbd } from "./Kbd";

const acts = (t: Toast): ToastAction[] => (t.actions ?? (t.action ? [t.action] : [])).slice(0, 2);

export function Toaster() {
  const toasts = useToasts();
  if (toasts.length === 0) return null;
  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-4 z-50 flex flex-col items-center gap-2 px-3 max-sm:bottom-[4.25rem]" role="region" aria-label="Notifications">
      {toasts.map((t) => (
        <div
          key={t.id}
          role="status"
          className={cn(
            "slide-up pointer-events-auto flex h-9 max-w-[min(32.5rem,100%)] items-center gap-3 rounded-lg border border-border bg-card pl-3 pr-1.5 text-13 shadow-float max-sm:h-11 dark:border-border-strong dark:bg-muted",
            t.tone === "destructive" && "text-destructive-text",
          )}
        >
          <span className="min-w-0 truncate">
            <span className="font-medium">{t.title}</span>
            {t.detail && <span className="text-muted-foreground"> · {t.detail}</span>}
          </span>
          {acts(t).length > 0 && (
            <span className="ml-auto flex shrink-0 items-center gap-0.5">
              {acts(t).map((a) => (
                <button
                  key={a.label}
                  type="button"
                  className="inline-flex h-6 shrink-0 items-center gap-1.5 rounded-md px-2 text-xs font-medium text-foreground hover:bg-card-hover max-sm:h-9 max-sm:px-3 dark:hover:bg-foreground/10"
                  // A toast that lands under the pointer in the middle of a double click does nothing for a moment.
                  onClick={() => { if (Date.now() - t.at < 350) return; a.onClick(); dismissToast(t.id); }}
                >
                  {a.label}
                  {a.label === "Undo" && <Kbd className="max-sm:hidden">Z</Kbd>}
                </button>
              ))}
            </span>
          )}
          <button type="button" aria-label="Dismiss" onClick={() => { if (Date.now() - t.at < 350) return; dismissToast(t.id); }} className={cn("inline-flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-card-hover hover:text-foreground max-sm:size-9 dark:hover:bg-foreground/10", acts(t).length === 0 && "ml-auto")}>
            <X className="size-3.5" />
          </button>
        </div>
      ))}
    </div>
  );
}
