import { Check } from "lucide-react";
import { cn } from "@/lib/utils";

export interface SegmentedOption<K extends string> { value: K; label: string; disabled?: boolean; title?: string }

/**
 * The one control for "pick one" of two to five choices that fit on a line
 * (Theme, Size, Match, Tier, Meeting link, RSVP). More choices, times and time
 * zones use `Select`. Switching views uses `Tabs`.
 *
 * `value` may be null: nothing is picked yet (an unanswered invite), so no
 * option is filled. `multiple` turns it into a set of toggles (Working days).
 */
export function Segmented<K extends string>({ value, onChange, options, label, className, size = "sm", check, full }: {
  value: K | null; onChange: (v: K) => void; options: SegmentedOption<K>[]; label: string; className?: string;
  size?: "sm" | "md";
  /** Show a check on the picked option (RSVP: it reads as answered). */
  check?: boolean;
  /** Stretch to the container, options share the width. */
  full?: boolean;
}) {
  return (
    <div
      role="radiogroup"
      aria-label={label}
      className={cn("inline-flex max-w-full items-center gap-0.5 rounded-md border border-border bg-card p-0.5", full && "flex w-full", className)}
      onKeyDown={(e) => {
        if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
        const live = options.filter((o) => !o.disabled);
        const i = live.findIndex((o) => o.value === value);
        const next = live[(i + (e.key === "ArrowRight" ? 1 : -1) + live.length) % live.length];
        if (next) { onChange(next.value); e.preventDefault(); }
      }}
    >
      {options.map((o, i) => {
        const on = o.value === value;
        return (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={on}
            tabIndex={on || (value === null && i === 0) ? 0 : -1}
            disabled={o.disabled}
            title={o.title}
            onClick={() => onChange(o.value)}
            className={cn(
              "inline-flex min-w-0 items-center justify-center gap-1 whitespace-nowrap rounded-sm font-medium transition-colors duration-100",
              size === "md" ? "h-7 px-2.5 text-xs" : "h-6 px-2 text-xs",
              "max-sm:h-9",
              full && "flex-1",
              // Nothing picked yet (an unanswered invite): every option reads as live, not as disabled.
              on ? "bg-foreground/10 text-foreground" : value === null ? "text-foreground hover:bg-card-hover" : "text-muted-foreground hover:bg-card-hover hover:text-foreground",
              "disabled:pointer-events-none disabled:opacity-45",
            )}
          >
            {check && on && <Check className="size-3 shrink-0 stroke-2" />}
            <span className="truncate">{o.label}</span>
          </button>
        );
      })}
    </div>
  );
}

/** The same look for picking several (Working days). */
export function SegmentedMulti<K extends string>({ value, onChange, options, label, className }: {
  value: K[]; onChange: (v: K[]) => void; options: SegmentedOption<K>[]; label: string; className?: string;
}) {
  return (
    <div role="group" aria-label={label} className={cn("inline-flex max-w-full items-center gap-0.5 rounded-md border border-border bg-card p-0.5", className)}>
      {options.map((o) => {
        const on = value.includes(o.value);
        return (
          <button
            key={o.value}
            type="button"
            aria-pressed={on}
            disabled={o.disabled}
            title={o.title}
            onClick={() => onChange(on ? value.filter((v) => v !== o.value) : [...value, o.value])}
            className={cn(
              "inline-flex h-6 min-w-0 items-center justify-center whitespace-nowrap rounded-sm px-2 text-xs font-medium transition-colors duration-100 max-sm:h-9",
              on ? "bg-foreground/10 text-foreground" : "text-muted-foreground hover:bg-card-hover hover:text-foreground",
              "disabled:pointer-events-none disabled:opacity-45",
            )}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}
