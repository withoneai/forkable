import { cn } from "@/lib/utils";

export function Switch({ checked, onChange, disabled, label, className }: {
  checked: boolean; onChange: (v: boolean) => void; disabled?: boolean; label: string; className?: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cn(
        "relative inline-flex h-5 w-[34px] shrink-0 items-center rounded-full border transition-colors duration-100",
        // On a phone the 20px switch answers a 40px tap.
        "max-sm:before:absolute max-sm:before:-inset-x-1 max-sm:before:-inset-y-2.5 max-sm:before:content-['']",
        // Off is a filled track, so the thumb never reads as a hole in the card (dark: card 0.205 on muted 0.245).
        checked ? "border-foreground bg-foreground" : "border-transparent bg-border-strong hover:bg-muted-foreground",
        "disabled:opacity-50",
        className,
      )}
    >
      <span
        className={cn(
          "absolute left-0.5 size-3.5 rounded-full shadow-xs transition-transform duration-100 ease-out-quart",
          checked ? "translate-x-[14px] bg-background" : "translate-x-0 bg-card dark:bg-muted-foreground",
        )}
      />
    </button>
  );
}
