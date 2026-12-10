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
