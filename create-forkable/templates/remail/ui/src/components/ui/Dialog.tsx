import { useEffect, useRef, useState, type ReactNode } from "react";
import { X } from "lucide-react";
import { cn } from "@/lib/utils";
import { IconButton } from "./IconButton";

/** Keeps a closing surface mounted for its 100ms exit, then lets it go. */
export function useExit(open: boolean, ms = 100): { mounted: boolean; closing: boolean } {
  const [mounted, setMounted] = useState(open);
  useEffect(() => {
    if (open) { setMounted(true); return; }
    const t = setTimeout(() => setMounted(false), ms);
    return () => clearTimeout(t);
  }, [open, ms]);
  return { mounted: open || mounted, closing: !open && mounted };
}

export function Dialog({ open, onClose, title, children, className, size = "md", sheet = false }: {
  open: boolean; onClose: () => void; title?: string; children: ReactNode; className?: string; size?: "sm" | "md" | "lg";
  /** On a phone, fill the screen like a page instead of floating over a scrim (Compose). The title row then carries a Close button that calls `onClose`. */
  sheet?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const { mounted, closing } = useExit(open);
  // Read through a ref so a parent re-render (a new inline onClose) never re-runs the
  // effect below, which would move focus back to the first field mid-typing.
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    if (!open) return;
    const prev = document.activeElement as HTMLElement | null;
    // A dialog that knows where typing should go marks that field `data-autofocus` (Compose: the first empty one).
    // Otherwise the first control gets focus, never the sheet's own Close button.
    const marked = ref.current?.querySelector<HTMLElement>("[data-autofocus]");
    const first = marked ?? ref.current?.querySelector<HTMLElement>("input,textarea,button:not([data-dialog-close]),[tabindex]:not([tabindex='-1'])");
    (first ?? ref.current)?.focus();
    // Back in a field that already holds words, the caret goes after them.
    if (marked instanceof HTMLTextAreaElement || marked instanceof HTMLInputElement) {
      try { marked.setSelectionRange(marked.value.length, marked.value.length); } catch { /* not a text field */ }
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        // An open combobox (the attendee suggestions) closes itself first.
        if ((e.target as HTMLElement | null)?.getAttribute?.("aria-expanded") === "true" || (e.target as HTMLElement | null)?.closest?.("[data-select-menu]")) return;
        e.stopPropagation(); closeRef.current(); return;
      }
      if (e.key !== "Tab" || !ref.current) return;
      const els = [...ref.current.querySelectorAll<HTMLElement>("a[href],button:not([disabled]),input:not([disabled]),textarea:not([disabled]),select:not([disabled]),[tabindex]:not([tabindex='-1'])")];
      if (els.length === 0) { e.preventDefault(); return; }
      const first = els[0]!, last = els[els.length - 1]!;
      const active = document.activeElement;
      if (e.shiftKey && (active === first || !ref.current.contains(active))) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && (active === last || !ref.current.contains(active))) { e.preventDefault(); first.focus(); }
    };
    document.addEventListener("keydown", onKey, true);
    return () => { document.removeEventListener("keydown", onKey, true); prev?.focus?.(); };
  }, [open]);
  if (!mounted) return null;
  return (
    <div
      className={cn("fixed inset-0 z-50 flex items-start justify-center bg-foreground/15 px-4 pt-[12vh] max-sm:px-2 max-sm:pt-[6vh] dark:bg-background/70", sheet && "max-sm:p-0", closing ? "fade-out pointer-events-none" : "fade-in")}
      onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}
    >
      <div
        ref={ref}
        role="dialog"
        aria-modal={closing ? undefined : "true"}
        aria-label={title}
        tabIndex={-1}
        className={cn(
          "flex max-h-[min(80vh,45rem)] w-full flex-col overflow-hidden rounded-xl border border-border bg-card shadow-float outline-none max-sm:max-h-[88vh]",
          closing ? "pop-out" : "pop-in",
          size === "sm" ? "max-w-[23.75rem]" : size === "lg" ? "max-w-[45rem]" : "max-w-[32.5rem]",
          sheet && "max-sm:h-dvh max-sm:max-h-none max-sm:rounded-none max-sm:border-0",
          className,
        )}
      >
        {title && !sheet && <div className="shrink-0 border-b border-border px-4 py-3 text-13 font-semibold">{title}</div>}
        {/* A full-screen sheet has no scrim to tap and no Esc key: Close hides it, exactly as those do, and keeps what was typed. */}
        {title && sheet && (
          <div className="flex shrink-0 items-center border-b border-border px-4 py-3 text-13 font-semibold max-sm:py-1 max-sm:pr-1">
            <span className="min-w-0 flex-1 truncate">{title}</span>
            <IconButton label="Close" tooltip={false} data-dialog-close className="sm:hidden" onClick={onClose}><X /></IconButton>
          </div>
        )}
        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">{children}</div>
      </div>
    </div>
  );
}
