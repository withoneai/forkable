// The glossy shapes from the brand, as plain decoration where a screen has empty room.
// Nothing to press, nothing that reacts: a very slow drift at most, still under reduced motion.
import ball from "@/assets/shapes/ball.webp";
import duo from "@/assets/shapes/duo.webp";
import half from "@/assets/shapes/half.webp";
import pill from "@/assets/shapes/pill.webp";
import ring from "@/assets/shapes/ring.webp";
import tube from "@/assets/shapes/tube.webp";
import { cn } from "@/lib/utils";

const SRC = { ball, duo, half, pill, ring, tube };
export type ShapeName = keyof typeof SRC;

export function Shape({ name, size, rotate = 0, delay = 0, className }: { name: ShapeName; size: number; rotate?: number; delay?: number; className?: string }) {
  return (
    <span aria-hidden className={cn("shape-drift pointer-events-none absolute select-none", className)} style={{ width: size, height: size, animationDelay: `${delay}s` }}>
      <img src={SRC[name]} alt="" draggable={false} width={size} height={size} className="size-full object-contain" style={{ transform: `rotate(${rotate}deg)` }} />
    </span>
  );
}

/** Beside the home column, only when the page is wide enough that they never touch it. */
export function HomeShapes() {
  return (
    <div aria-hidden className="pointer-events-none absolute inset-x-0 top-0 hidden h-[640px] overflow-hidden @min-[1010px]:block">
      <Shape name="pill" size={132} rotate={-24} className="left-[26px] top-[84px]" />
      <Shape name="ball" size={64} delay={-9} className="left-[96px] top-[262px]" />
      <Shape name="ring" size={118} rotate={14} delay={-5} className="right-[30px] top-[150px]" />
      <Shape name="half" size={84} rotate={-12} delay={-14} className="right-[84px] top-[328px]" />
    </div>
  );
}
