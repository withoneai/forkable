import { cn } from "@/lib/utils";
import mark from "@/assets/brand/searchable-mark.png";
import mark2x from "@/assets/brand/searchable-mark@2x.png";

// The Searchable mark: two glossy pills fused into an S, with a red ball. It is a picture, so it
// looks the same in both themes and never sits on a tile. `tile` is kept so callers compile.
export function Logo({ size = 18, className }: { size?: number; className?: string; tile?: boolean }) {
  return (
    <img
      src={mark}
      srcSet={`${mark} 1x, ${mark2x} 2x`}
      alt=""
      aria-hidden
      draggable={false}
      className={cn("inline-block shrink-0 select-none object-contain", className)}
      style={{ width: size, height: size }}
    />
  );
}
