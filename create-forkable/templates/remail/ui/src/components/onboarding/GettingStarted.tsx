import { useEffect, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { Check } from "lucide-react";
import type { ChecklistKey } from "@remail/core/onboarding";
import { useOnboarding } from "@/lib/onboarding";
import { offerUndo } from "@/lib/undo";
import { toast } from "@/lib/toast";
import { cn, MOD } from "@/lib/utils";
import { Menu } from "@/components/ui/Menu";

/** The five items, in words and keys. Nothing here sends mail (docs/ONBOARDING.md, section 4). */
export const CHECKLIST_COPY: Record<ChecklistKey, { label: string; hint?: string }> = {
  next: { label: "Answer a card in Next", hint: "G N" },
  handoff: { label: "Hand a thread to Remail", hint: "Shift H" },
  goal: { label: "Pick a goal" },
  ask: { label: "Ask your inbox a question", hint: `${MOD} J` },
  brief: { label: "Read your morning brief", hint: "G B" },
};

/** Where each item takes the person. */
export function useChecklistGo(openAsk: () => void) {
  const nav = useNavigate();
  return (key: ChecklistKey) => {
    switch (key) {
      case "next": case "handoff": nav("/next"); return;
      case "goal": nav("/settings/goals"); return;
      case "ask": openAsk(); return;
      case "brief": nav("/brief"); return;
    }
  };
}

/**
 * Getting started, in the sidebar: real progress from real state, a list behind it, gone for good once done
 * or hidden. On the icon rail it is a ring with the count.
 */
export function GettingStarted({ rail, openAsk }: { rail: boolean; openAsk: () => void }) {
  const { view, mark, ready } = useOnboarding();
  const go = useChecklistGo(openAsk);
  const loc = useLocation();
  const [open, setOpen] = useState(false);
  const c = view.checklist;
  // All five done: "You're set" until the next page, then gone for good.
  const completeAt = useRef<string | null>(null);
  const [gone, setGone] = useState(false);
  useEffect(() => {
    if (!c.complete || c.hidden) return;
    if (completeAt.current === null) { completeAt.current = loc.pathname; return; }
    if (loc.pathname !== completeAt.current) { setGone(true); mark({ checklistHidden: true }); }
  }, [c.complete, c.hidden, loc.pathname, mark]);
  if (!ready || c.hidden || gone || c.total === 0) return null;

  const hide = () => {
    mark({ checklistHidden: true });
    const undo = offerUndo(() => mark({ checklistHidden: false }));
    toast({ title: "Getting started is hidden", detail: "Show it again from Settings, General.", actions: [{ label: "Undo", onClick: undo }] });
  };
  const label = c.complete ? "You're set" : `${c.done} of ${c.total}`;
  const items = [
    ...c.items.map((it) => ({
      key: it.key,
      label: (
        <span className={cn("flex items-center gap-2", it.done && "text-muted-foreground")} data-checklist-item={it.key} data-done={it.done || undefined}>
          <span aria-hidden className={cn("flex size-3.5 shrink-0 items-center justify-center rounded-full border", it.done ? "border-foreground bg-foreground text-background" : "border-border-strong")}>
            {it.done && <Check className="size-2.5 stroke-[3]" />}
          </span>
          <span>{CHECKLIST_COPY[it.key].label}<span className="sr-only">{it.done ? ", done" : ", not done yet"}</span></span>
        </span>
      ),
      hint: CHECKLIST_COPY[it.key].hint,
      onSelect: () => go(it.key),
    })),
    { key: "hide", label: <span className="text-muted-foreground">Hide getting started</span>, onSelect: hide },
  ];

  const bar = (
    <span role="progressbar" aria-label="Getting started" aria-valuemin={0} aria-valuemax={c.total} aria-valuenow={c.done} className="block h-1 w-full overflow-hidden rounded-full bg-muted">
      <span className="block h-full rounded-full bg-foreground transition-[width] duration-150 ease-out" style={{ width: `${(c.done / c.total) * 100}%` }} />
    </span>
  );

  return (
    <div data-getting-started>
      <Menu
        open={open}
        onClose={() => setOpen(false)}
        title="Getting started"
        className="bottom-full top-auto mb-1 w-64"
        items={items}
        anchor={rail ? (
          <button
            type="button"
            onClick={() => setOpen((v) => !v)}
            onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") e.stopPropagation(); }}
            aria-haspopup="menu"
            aria-expanded={open}
            aria-label={`Getting started, ${label}`}
            title={`Getting started, ${label}`}
            className="flex size-10 items-center justify-center rounded-md transition-colors hover:bg-card-hover"
          >
            <Ring done={c.done} total={c.total} />
          </button>
        ) : (
          <button
            type="button"
            onClick={() => setOpen((v) => !v)}
            onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") e.stopPropagation(); }}
            aria-haspopup="menu"
            aria-expanded={open}
            className="flex w-51 flex-col gap-1.5 rounded-md border border-border bg-card px-2.5 py-2 text-left transition-colors duration-100 hover:border-border-strong"
          >
            <span className="flex items-baseline justify-between gap-2 text-xs">
              <span className="font-medium">Getting started</span>
              <span className="tnum text-11 text-muted-foreground" data-checklist-count>{label}</span>
            </span>
            {!c.complete && bar}
            <span className="text-11 text-muted-foreground max-sm:hidden">Press ? for every key</span>
          </button>
        )}
      />
    </div>
  );
}

function Ring({ done, total }: { done: number; total: number }) {
  const r = 7;
  const len = 2 * Math.PI * r;
  return (
    <span className="relative flex size-5 items-center justify-center" data-checklist-count>
      <svg viewBox="0 0 18 18" className="absolute inset-0 size-5 -rotate-90" aria-hidden>
        <circle cx="9" cy="9" r={r} fill="none" strokeWidth="1.5" className="stroke-border-strong" />
        <circle cx="9" cy="9" r={r} fill="none" strokeWidth="1.5" strokeLinecap="round" className="stroke-foreground" strokeDasharray={`${(done / total) * len} ${len}`} />
      </svg>
      <span className="tnum text-9 font-semibold leading-none">{done}</span>
    </span>
  );
}
