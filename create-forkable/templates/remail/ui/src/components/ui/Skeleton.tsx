import { cn } from "@/lib/utils";

export function Skeleton({ className, style }: { className?: string; style?: React.CSSProperties }) {
  return <div aria-hidden style={style} className={cn("shimmer rounded-sm", className)} />;
}

/**
 * Mail rows while they load. Same heights and columns as `inbox/Row`: one 44px
 * line from a 720px list, two lines under it. Lives inside the list's own
 * container, so it follows the same container query.
 */
export function RowSkeleton({ count = 8 }: { count?: number }) {
  return (
    <div role="status" aria-label="Loading" className="flex flex-col">
      {Array.from({ length: count }).map((_, i) => (
        <div key={i} className="mx-1.5" style={{ opacity: Math.max(0.25, 1 - i * 0.09) }}>
          {/* Two 20px lines, the same 62px as a real two-line row. */}
          <div className="flex flex-col gap-0.5 px-3 py-2.5 @min-[45rem]:hidden">
            <div className="flex h-5 items-center gap-2">
              <span className="size-1.5 shrink-0" />
              <Skeleton className="h-2.5 w-32" />
              <Skeleton className="ml-auto h-2.5 w-6" />
            </div>
            <div className="flex h-5 items-center"><Skeleton className="ml-3.5 h-2.5" style={{ width: `${78 - (i % 4) * 11}%` }} /></div>
          </div>
          <div className="hidden h-11 items-center gap-2 px-3 @min-[45rem]:flex">
            <span className="size-1.5 shrink-0" />
            <span className="w-40 shrink-0"><Skeleton className="h-2.5 w-28" /></span>
            <span className="w-28 shrink-0">{i % 3 !== 2 && <Skeleton className="h-2.5 w-16" />}</span>
            <span className="min-w-0 flex-1"><Skeleton className="h-2.5" style={{ width: `${82 - (i % 4) * 13}%` }} /></span>
            <span className="flex w-10 shrink-0 justify-end"><Skeleton className="h-2.5 w-6" /></span>
            <span className="w-4 shrink-0" />
          </div>
        </div>
      ))}
    </div>
  );
}

/** A settings-style list of rows: label on the left, control on the right. */
export function ListSkeleton({ rows = 4 }: { rows?: number }) {
  return (
    <div role="status" aria-label="Loading" className="overflow-hidden rounded-lg border border-border bg-card">
      {Array.from({ length: rows }).map((_, i) => (
        <div key={i} className="flex h-12 items-center gap-3 border-b border-border px-4 last:border-b-0">
          <Skeleton className="size-4 rounded-full" />
          <Skeleton className="h-2.5 w-36" />
          <Skeleton className="h-2.5 w-56 opacity-60" />
          <Skeleton className="ml-auto h-2.5 w-14" />
        </div>
      ))}
    </div>
  );
}
