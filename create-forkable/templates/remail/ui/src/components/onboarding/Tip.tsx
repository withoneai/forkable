import type { ReactNode } from "react";
import type { Tip as TipKind } from "@remail/core/onboarding";
import { useCoarsePointer, useOnboarding } from "@/lib/onboarding";
import { offerUndo } from "@/lib/undo";
import { toast } from "@/lib/toast";
import { Kbd } from "@/components/ui/Kbd";
import { Logo } from "@/components/Logo";
import { cn } from "@/lib/utils";

/** What each tip says: on a keyboard (with key caps), on a touch screen, and spoken (keys as words). docs/ONBOARDING.md, section 3. */
function copy(kind: TipKind, who: string): { keys: ReactNode; touch: string; spoken: string } {
  switch (kind) {
    case "armed":
      return {
        keys: <>Ready. <Kbd>↵</Kbd> again sends it to {who}. <Kbd>Esc</Kbd> takes it back.</>,
        touch: `Ready. Tap Send to ${who} to send it.`,
        spoken: `Ready. Press Enter again to send it to ${who}, or Escape to take it back.`,
      };
    case "armedLive":
      return {
        keys: <>This one goes to a real person. <Kbd>↵</Kbd> again sends it. <Kbd>Esc</Kbd> takes it back.</>,
        touch: "This one goes to a real person. Tap Send to send it.",
        spoken: "This one goes to a real person. Press Enter to send it, or Escape to take it back.",
      };
    case "pickSend":
      return {
        keys: <>Remail wrote the reply below. Read it. <Kbd>↵</Kbd> gets it ready, <Kbd>↵</Kbd> again sends.</>,
        touch: "Remail wrote the reply below. Read it, then tap Send Remail's draft. Nothing sends until you confirm.",
        spoken: "Remail wrote the reply below. Read it. Enter gets it ready, Enter again sends.",
      };
    case "pick":
      return {
        keys: <>One email at a time. <Kbd>↵</Kbd> takes Remail's pick, a number picks another.</>,
        touch: "One email at a time. Tap Remail's pick, or another option.",
        spoken: "One email at a time. Press Enter for Remail's pick, or a number for another option.",
      };
    case "handoff":
      return {
        keys: <>Want Remail to work on this one? <Kbd>Shift</Kbd><Kbd>H</Kbd> hands it off. Nothing sends.</>,
        touch: "Want Remail to work on this one? Tap Hand off. Nothing sends.",
        spoken: "Want Remail to work on this one? Press Shift H to hand it off. Nothing sends.",
      };
  }
}

/** The words a screen reader hears for a tip. */
export function tipSpoken(kind: TipKind, who: string, touch = false): string { const c = copy(kind, who); return touch ? c.touch : c.spoken; }

/** One tip, one line, in the card's own flow. Goes away when the person does what it names. */
export function Tip({ kind, who, early = false }: { kind: TipKind; who: string; early?: boolean }) {
  const touch = useCoarsePointer();
  const { mark } = useOnboarding();
  const c = copy(kind, who);
  const hide = () => {
    mark({ tipsOff: true });
    const undo = offerUndo(() => mark({ tipsOff: false }));
    toast({ title: "Tips are off", detail: "Turn them back on in Settings, General.", actions: [{ label: "Undo", onClick: undo }] });
  };
  return (
    <div role="note" aria-label={touch ? c.touch : c.spoken} data-tip={kind} className={cn("fade-in flex items-start gap-2 rounded-md border border-border bg-faint px-3 py-2 text-xs leading-relaxed", touch && "min-h-16")}>
      <Logo size={12} className="mt-0.5 shrink-0 text-foreground" />
      <p className="min-w-0 flex-1 [&_kbd]:mx-px [&_kbd]:align-[1px] max-sm:[&_kbd]:inline-flex" aria-hidden data-tip-early={early || undefined}>
        {early ? <span className="font-medium">Read it first, then <Kbd>↵</Kbd> again.</span> : touch ? c.touch : c.keys}
      </p>
      <button type="button" onClick={hide} onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") e.stopPropagation(); }} data-tips-hide className="shrink-0 text-muted-foreground underline-offset-2 hover:text-foreground hover:underline">Hide tips</button>
    </div>
  );
}
