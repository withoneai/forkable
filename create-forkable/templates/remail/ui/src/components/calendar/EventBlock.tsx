import type { ApiEvent } from "@remail/core/api-types";
import { fmtRange, fmtTimeShort } from "@/lib/calendarLayout";
import { cn } from "@/lib/utils";

/**
 * Tinted fill, a straight edge bar, title left and start time right on one line
 * ("4 PM", never a bare digit); the time gives way to the title when the block
 * is narrow. The location is a second line only when the block is tall enough.
 * A dashed outline with no fill means "waiting on your reply", amber means a
 * conflict and nothing else, and the selected block is the one place the
 * accent shows.
 */
export function EventBlock({ event, tz, style, onClick, dense, tall, selected, ghost, onGrab, wide }: {
  event: ApiEvent; tz: string; style?: React.CSSProperties; onClick: () => void; dense?: boolean; tall?: boolean; selected?: boolean;
  /** Faded copy left behind while the block is being dragged. */
  ghost?: boolean;
  /** Set for events you can move or resize: mousedown on the body moves, on the bottom edge resizes. */
  onGrab?: (mode: "move" | "resize", e: React.MouseEvent) => void;
  /** Day view: the column is the whole screen, so the title and the full time sit together. */
  wide?: boolean;
}) {
  const cancelled = event.status === "cancelled";
  const declined = event.myResponse === "declined";
  const faded = cancelled || declined;
  const pending = !faded && (event.myResponse === "needsAction" || event.myResponse === "tentative" || event.status === "tentative");
  return (
    <button
      type="button"
      onClick={onClick}
      style={style}
      data-event={event.id}
      aria-pressed={selected}
      onMouseDown={onGrab ? (e) => { if (e.button === 0) onGrab((e.target as HTMLElement).dataset.resize ? "resize" : "move", e); } : undefined}
      title={`${event.title}, ${fmtRange(event.start, event.end, tz)}${event.myResponse === "needsAction" ? ", waiting on your reply" : ""}`}
      className={cn(
        // The edge is its own straight bar, not a border: a border on a rounded box bends into a "(".
        "group @container absolute flex flex-col overflow-hidden rounded-sm pl-2 pr-1.5 text-left transition-colors duration-100 before:absolute before:inset-y-0 before:left-0 before:w-0.5",
        dense ? "justify-center" : "gap-0.5 py-1",
        selected
          ? "bg-accent/15 text-foreground ring-1 ring-inset ring-accent before:bg-accent"
          : faded
            ? "bg-muted/40 text-muted-foreground before:bg-muted-foreground/40"
            : pending
              ? "border border-dashed border-foreground/45 bg-transparent before:hidden hover:bg-muted/60 dark:border-foreground/55 dark:hover:bg-foreground/[0.06]"
              : event.conflict
                ? "bg-warning-text/[0.09] before:bg-warning-text hover:bg-warning-text/[0.14] dark:bg-warning-text/[0.12]"
                : "bg-muted/80 before:bg-foreground/45 hover:bg-muted dark:bg-foreground/[0.09] dark:before:bg-foreground/55 dark:hover:bg-foreground/[0.13]",
        onGrab && "cursor-grab active:cursor-grabbing",
        ghost && "opacity-40",
      )}
    >
      {wide ? (
        <span className="flex min-w-0 items-baseline gap-1.5 text-11 leading-4">
          <span className={cn("min-w-0 truncate font-medium", cancelled && "line-through")}>{event.title}</span>
          <span className="tnum shrink-0 text-muted-foreground">· {fmtRange(event.start, event.end, tz)}</span>
        </span>
      ) : (
        <span className="flex min-w-0 items-baseline gap-1 text-11 leading-4">
          <span className={cn("min-w-0 flex-1 truncate font-medium", cancelled && "line-through")}>{event.title}</span>
          <span className="tnum hidden shrink-0 text-10 text-muted-foreground @[7.5rem]:inline">{fmtTimeShort(event.start, tz)}</span>
        </span>
      )}
      {tall && event.location && (
        <span className="truncate text-10 leading-3 text-muted-foreground">{event.location}</span>
      )}
      {onGrab && <span data-resize aria-hidden className="absolute inset-x-0 bottom-0 h-1.5 cursor-ns-resize" />}
    </button>
  );
}
