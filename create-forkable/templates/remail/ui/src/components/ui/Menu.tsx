import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { cn } from "@/lib/utils";

export interface MenuItem { key: string; label: ReactNode; hint?: ReactNode; onSelect: () => void; disabled?: boolean; tone?: "default" | "destructive" }

/** A hint that names a key ("E", "Shift M", "3"), not a fact ("Here", "Sample"). Keys are not shown on a phone. */
const isKeyHint = (hint: ReactNode) => typeof hint === "string" && /^((Shift|Ctrl|Alt|⌘|⌥) ?)*.$/.test(hint);

/**
 * A small dropdown menu. Controlled: the parent owns `open` so a keyboard
 * shortcut (H for snooze) can open it. Arrow keys move, Enter picks, Esc closes.
 */
export function Menu({ open, onClose, items, anchor, align = "start", className, rootClassName, title }: {
  open: boolean; onClose: () => void; items: MenuItem[]; anchor: ReactNode; align?: "start" | "end";
  /** A caps label above the items, for a menu that opens without a button that names it ("Move to"). */
  title?: string;
  /** The popover list. */
  className?: string;
  /** The wrapper around the anchor, for when the anchor has to flex or shrink (`min-w-0 flex-1`). */
  rootClassName?: string;
}) {
  const [i, setI] = useState(0);
  const ref = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  useEffect(() => { if (open) setI(0); }, [open]);
  useLayoutEffect(() => { if (open) listRef.current?.focus(); }, [open]);
  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) onClose(); };
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, [open, onClose]);

  const enabled = items.filter((it) => !it.disabled);
  return (
    <div ref={ref} className={cn("relative inline-flex", rootClassName)}>
      {anchor}
      {open && (
        <div
          ref={listRef}
          role="menu"
          tabIndex={-1}
          className={cn(
            "pop-in absolute top-full z-40 mt-1 min-w-[11.25rem] overflow-hidden rounded-lg border border-border bg-card p-1 shadow-pop outline-none dark:border-border-strong dark:bg-muted",
            align === "end" ? "right-0" : "left-0",
            className,
          )}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") { setI((v) => (v + 1) % enabled.length); e.preventDefault(); e.stopPropagation(); }
            else if (e.key === "ArrowUp") { setI((v) => (v - 1 + enabled.length) % enabled.length); e.preventDefault(); e.stopPropagation(); }
            else if (e.key === "Enter") { enabled[i]?.onSelect(); onClose(); e.preventDefault(); e.stopPropagation(); }
            else if (e.key === "Escape") { onClose(); e.preventDefault(); e.stopPropagation(); }
            else {
              // A digit is the item's place in the full list, so a greyed item never shifts the numbers under it.
              const it = items[Number(e.key) - 1];
              if (it && !it.disabled) { it.onSelect(); onClose(); e.preventDefault(); e.stopPropagation(); }
            }
          }}
        >
          {title && <p className="label-caps px-2 pb-1 pt-1.5">{title}</p>}
          {items.map((it) => {
            const idx = enabled.indexOf(it);
            return (
              <button
                key={it.key}
                type="button"
                role="menuitem"
                disabled={it.disabled}
                onMouseEnter={() => idx >= 0 && setI(idx)}
                onClick={() => { it.onSelect(); onClose(); }}
                className={cn(
                  "flex h-7 w-full items-center justify-between gap-4 rounded-md px-2 text-left text-13 max-sm:h-10",
                  idx === i && !it.disabled ? "bg-muted dark:bg-foreground/10" : "",
                  it.tone === "destructive" ? "text-destructive-text" : "text-foreground",
                  "disabled:opacity-40",
                )}
              >
                <span className="min-w-0 flex-1 truncate">{it.label}</span>
                {it.hint && <span className={cn("max-w-[40%] shrink-0 truncate text-11 text-muted-foreground", isKeyHint(it.hint) && "max-sm:hidden")}>{it.hint}</span>}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
