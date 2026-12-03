import { NEVER_FILED_ITEMS, NEVER_FILED_VIP } from "@/lib/neverFiled";
import { cn } from "@/lib/utils";

/** The link that opens the list. Filed sets it inside a sentence, Settings on a line of its own. */
export function NeverFiledToggle({ open, onToggle, className }: { open: boolean; onToggle: () => void; className?: string }) {
  return (
    <button type="button" data-never-filed-toggle aria-expanded={open} onClick={onToggle} className={cn("font-medium text-foreground underline-offset-2 hover:underline", className)}>
      {open ? "Hide what Remail never files" : "What Remail never files"}
    </button>
  );
}

/** What Remail never files by itself: one short line a guard, then how VIP mail is treated. The same in Filed and in Settings. */
export function NeverFiledList({ className }: { className?: string }) {
  return (
    <div data-never-filed className={cn("fade-in flex flex-col gap-1.5 text-xs text-muted-foreground", className)}>
      <ul className="flex list-disc flex-col gap-0.5 pl-4">
        {NEVER_FILED_ITEMS.map((item) => <li key={item}>{item}</li>)}
      </ul>
      <p data-never-filed-vip>{NEVER_FILED_VIP}</p>
    </div>
  );
}
