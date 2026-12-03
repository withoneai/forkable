import { cn } from "@/lib/utils";

export function Kbd({ children, className }: { children: React.ReactNode; className?: string }) {
  return (
    <kbd
      className={cn(
        // A phone has no keys to press, so no key cap shows there.
        "inline-flex h-[1.125rem] min-w-[1.125rem] items-center justify-center rounded-sm border border-border bg-card px-1 font-sans text-11 font-medium leading-none text-muted-foreground shadow-xs max-sm:hidden",
        className,
      )}
    >
      {children}
    </kbd>
  );
}

/** "G V" rendered as two keys, 2px apart. */
export function Keys({ combo, className }: { combo: string; className?: string }) {
  const parts = combo.split(" ");
  return (
    <span className={cn("inline-flex items-center gap-0.5", className)}>
      {parts.map((p, i) => <Kbd key={i}>{p}</Kbd>)}
    </span>
  );
}
